use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

fn clean_win_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p.to_path_buf()
    }
}

pub const DEFAULT_ENGINE_PORT: u16 = 38421;

#[cfg(target_os = "windows")]
struct WinJob(windows::Win32::Foundation::HANDLE);

#[cfg(target_os = "windows")]
unsafe impl Send for WinJob {}
#[cfg(target_os = "windows")]
unsafe impl Sync for WinJob {}

#[cfg(target_os = "windows")]
impl Drop for WinJob {
    fn drop(&mut self) {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::JobObjects::TerminateJobObject;
        if !self.0.is_invalid() {
            unsafe {
                let _ = TerminateJobObject(self.0, 1);
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn assign_to_kill_job(pid: u32) -> Option<WinJob> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        if job.is_invalid() {
            return None;
        }

        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok.is_err() {
            let _ = CloseHandle(job);
            return None;
        }

        let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid).ok();
        if let Some(proc_handle) = proc {
            let assigned = AssignProcessToJobObject(job, proc_handle);
            let _ = CloseHandle(proc_handle);
            if assigned.is_err() {
                let _ = CloseHandle(job);
                return None;
            }
            return Some(WinJob(job));
        }

        let _ = CloseHandle(job);
        None
    }
}

fn is_nexus_engine_alive(port: u16) -> bool {
    let addr: SocketAddr = match format!("127.0.0.1:{}", port).parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    let req = format!(
        "GET /api/desktop/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        port
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    let n = stream.read(&mut buf).unwrap_or(0);
    if n == 0 {
        return false;
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    head.contains("200 OK") && head.contains("desktop-local")
}

fn pick_available_port(preferred: u16) -> u16 {
    if TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return preferred;
    }
    if let Ok(listener) = TcpListener::bind("127.0.0.1:0") {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    preferred
}

pub struct SidecarState {
    child: Mutex<Option<Child>>,
    #[cfg(target_os = "windows")]
    job: Mutex<Option<WinJob>>,
    port: AtomicU16,
}

impl Default for SidecarState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            #[cfg(target_os = "windows")]
            job: Mutex::new(None),
            port: AtomicU16::new(DEFAULT_ENGINE_PORT),
        }
    }
}

impl Drop for SidecarState {
    fn drop(&mut self) {
        self.stop();
    }
}

impl SidecarState {
    pub fn port(&self) -> u16 {
        self.port.load(Ordering::Acquire)
    }

    pub fn start_if_needed(&self, app: &AppHandle) {
        let current_port = self.port();
        if is_nexus_engine_alive(current_port) {
            // Engine already running externally (e.g. via `npm run dev:desktop`)
            return;
        }

        // If a previous child exited unexpectedly, clear the stale handle before spawning
        if let Ok(mut guard) = self.child.lock() {
            if let Some(child) = guard.as_mut() {
                if child.try_wait().ok().flatten().is_some() {
                    *guard = None;
                } else {
                    // Child still running (maybe still booting); don't spawn a duplicate
                    return;
                }
            }
        }

        // If preferred port is held by a non-Nexus process, fall back to a free local port
        let target_port = pick_available_port(current_port);
        self.port.store(target_port, Ordering::Release);

        let Some(mut command) = build_engine_command(app, target_port) else {
            eprintln!("[Sidecar] Could not locate local desktop-engine script or Node runtime.");
            return;
        };

        // Log engine stdout/stderr to %LOCALAPPDATA%\NexusNights\logs\engine.log for diagnostics
        let log_dir = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("NexusNights")
            .join("logs");
        let _ = fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("engine.log");
        if log_path.exists() {
            let _ = fs::rename(&log_path, log_dir.join("engine.prev.log"));
        }
        command.env("NEXUS_DESKTOP_LOG_DIR", &log_dir);

        if let Ok(out_file) = OpenOptions::new().create(true).write(true).truncate(true).open(&log_path) {
            if let Ok(err_file) = out_file.try_clone() {
                command
                    .stdin(Stdio::null())
                    .stdout(Stdio::from(out_file))
                    .stderr(Stdio::from(err_file));
            } else {
                command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            }
        } else {
            command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        if let Ok(child) = command.spawn() {
            #[cfg(target_os = "windows")]
            {
                let pid = child.id();
                if let Ok(mut job_guard) = self.job.lock() {
                    *job_guard = assign_to_kill_job(pid);
                }
            }
            if let Ok(mut guard) = self.child.lock() {
                *guard = Some(child);
            }
        }
    }

    pub fn stop(&self) {
        #[cfg(target_os = "windows")]
        {
            // Dropping WinJob terminates the entire process tree (node + Playwright Chromium + FFmpeg)
            if let Ok(mut job_guard) = self.job.lock() {
                *job_guard = None;
            }
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }

        // Wait briefly for the TCP port to release so an immediate restart_engine binds cleanly
        let deadline = Instant::now() + Duration::from_millis(1500);
        let addr: Option<SocketAddr> = format!("127.0.0.1:{}", self.port()).parse().ok();
        if let Some(sock) = addr {
            while Instant::now() < deadline {
                if TcpStream::connect_timeout(&sock, Duration::from_millis(80)).is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(60));
            }
        }
    }
}

fn build_engine_command(app: &AppHandle, port: u16) -> Option<Command> {
    // 1. Packaged release layout: <res_dir>/engine/dist/desktop-engine.js
    if let Ok(raw_res_dir) = app.path().resource_dir() {
        let res_dir = clean_win_path(&raw_res_dir);
        let engine_dir = res_dir.join("engine");
        let packaged_dist = engine_dir.join("dist").join("desktop-engine.js");
        let packaged_flat = engine_dir.join("desktop-engine.js");
        let entry = if packaged_dist.exists() {
            Some(packaged_dist)
        } else if packaged_flat.exists() {
            Some(packaged_flat)
        } else {
            None
        };

        if let Some(entry_path) = entry {
            let bundled_node = engine_dir.join("node.exe");
            let node_bin = if bundled_node.exists() {
                bundled_node.to_string_lossy().to_string()
            } else {
                "node".to_string()
            };

            let mut cmd = Command::new(node_bin);
            cmd.arg(&entry_path)
                .current_dir(&engine_dir)
                .env("LOCAL_ENGINE_PORT", port.to_string())
                .env("NEXUS_DESKTOP_PACKAGED", "1");

            let defaults_file = engine_dir.join("default-bootstrap.json");
            if defaults_file.exists() {
                cmd.env("NEXUS_DESKTOP_BOOTSTRAP_DEFAULTS", defaults_file);
            }

            let bundled_browsers = engine_dir.join("ms-playwright");
            if bundled_browsers.exists() {
                cmd.env("PLAYWRIGHT_BROWSERS_PATH", bundled_browsers);
            }

            return Some(cmd);
        }
    }

    // 2. Development fallback: locate repo root `server/dist/desktop-engine.js` or `server/src/desktop-engine.ts`
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        if let Some(p) = cwd.parent() {
            candidates.push(p.to_path_buf());
            if let Some(gp) = p.parent() {
                candidates.push(gp.to_path_buf());
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for ancestor in exe.ancestors().take(6) {
            candidates.push(ancestor.to_path_buf());
        }
    }

    for root in candidates {
        let dist_entry = root.join("server").join("dist").join("desktop-engine.js");
        if dist_entry.exists() {
            let mut cmd = Command::new("node");
            cmd.arg(&dist_entry)
                .current_dir(root.join("server"))
                .env("LOCAL_ENGINE_PORT", port.to_string());
            return Some(cmd);
        }

        let ts_entry = root.join("server").join("src").join("desktop-engine.ts");
        if ts_entry.exists() {
            let tsx_bin = if cfg!(target_os = "windows") {
                root.join("node_modules").join(".bin").join("tsx.cmd")
            } else {
                root.join("node_modules").join(".bin").join("tsx")
            };
            if tsx_bin.exists() {
                let mut cmd = Command::new(tsx_bin);
                cmd.arg(&ts_entry)
                    .current_dir(root.join("server"))
                    .env("LOCAL_ENGINE_PORT", port.to_string());
                return Some(cmd);
            }
        }
    }

    None
}

use std::fs::{self, OpenOptions};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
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

pub struct SidecarState {
    child: Mutex<Option<Child>>,
    port: u16,
}

impl Default for SidecarState {
    fn default() -> Self {
        Self {
            child: Mutex::new(None),
            port: DEFAULT_ENGINE_PORT,
        }
    }
}

impl SidecarState {
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn start_if_needed(&self, app: &AppHandle) {
        let addr = format!("127.0.0.1:{}", self.port);
        if TcpStream::connect_timeout(&addr.parse().unwrap(), Duration::from_millis(250)).is_ok() {
            // Engine already running externally (e.g. via `npm run dev:desktop`)
            return;
        }

        let Some(mut command) = build_engine_command(app, self.port) else {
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
            if let Ok(mut guard) = self.child.lock() {
                *guard = Some(child);
            }
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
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

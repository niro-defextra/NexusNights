use serde::{Deserialize, Serialize};
use std::ffi::{c_char, c_double, c_int, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MpvEnhancerConfig {
    pub enabled: bool,
    pub upscaler: String, // "off" | "rtx-vsr" | "artcnn" | "fsrcnnx" | "anime4k"
    pub sharpness: f64,   // 0..100
    pub deband: bool,
    pub motion_mode: String, // "off" | "cadence" | "smooth" | "rife"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvTrackInfo {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub lang: String,
    pub width: i64,
    pub height: i64,
    pub bitrate: i64,
    pub channels: i64,
    pub selected: bool,
}

    #[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvStatePayload {
    pub active: bool,
    pub paused: bool,
    pub buffering: bool,
    pub time: f64,
    pub duration: f64,
    pub buffered_ahead: f64,
    pub video_width: i64,
    pub video_height: i64,
    pub source_fps: f64,
    pub display_fps: f64,
    pub hwdec: String,
    pub gpu_name: String,
    pub frame_drops: i64,
    pub active_upscaler: String,
    pub active_motion_mode: String,
    pub tracks: Vec<MpvTrackInfo>,
}

enum MpvCmd {
    Load {
        session_id: u64,
        url: String,
        start_at: f64,
        volume: f64,
        muted: bool,
        rate: f64,
        enhancer: MpvEnhancerConfig,
        disable_governor: bool,
    },
    SetPaused(bool),
    Seek(f64),
    SetVolume(f64),
    SetMuted(bool),
    SetRate(f64),
    SetAudioTrack(i64),
    SetVideoTrack(String),
    ApplyEnhancer(MpvEnhancerConfig),
    Stop {
        session_id: Option<u64>,
    },
    Shutdown(SyncSender<()>),
}

#[derive(Default)]
pub struct MpvState {
    inner: Mutex<Option<MpvController>>,
}

/// Global monotonic load session ID so stale Stop/cleanup calls from an earlier
/// player mount or GPU calibration cannot hide/stop a newer Load.
static CURRENT_LOAD_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Serializes one-time controller creation. Only held by async command workers,
/// never by the UI thread, so waiting for main-thread work here cannot deadlock.
static CONTROLLER_CREATION: Mutex<()> = Mutex::new(());

struct MpvController {
    tx: Sender<MpvCmd>,
    alive: Arc<AtomicBool>,
}

struct AliveGuard(Arc<AtomicBool>);
impl Drop for AliveGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

// ── Win32 video surface ───────────────────────────────────────────────────────
//
// WebView2 is hosted by Tauri as a windowed child HWND. A windowed child owns its
// rectangle, so making the webview transparent only reveals whatever is behind the
// *top-level* window (usually the desktop) — never a sibling HWND below it. That is
// why the old `wid`-into-a-child-window approach showed a see-through player.
//
// Instead we create a real top-level, borderless, non-activating surface window and
// keep it pinned directly below the Tauri window in the Z order. mpv renders into
// that surface while the transparent WebView2 acts as the HTML control/subtitle
// overlay on top. This also survives DWM composition and per-monitor DPI changes.
#[cfg(target_os = "windows")]
mod win_host {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, Ordering};
    use tauri::WebviewWindow;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    use windows::Win32::Graphics::Gdi::{ClientToScreen, CreateSolidBrush, DeleteObject};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindow, GetWindowLongPtrW,
        IsIconic, IsWindowVisible, RegisterClassExW, SetWindowPos, ShowWindow, CS_HREDRAW,
        CS_VREDRAW, GWL_EXSTYLE, GW_HWNDNEXT, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, WNDCLASSEXW, WS_CLIPCHILDREN,
        WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    static UI_HWND: AtomicIsize = AtomicIsize::new(0);
    static SURFACE_HWND: AtomicIsize = AtomicIsize::new(0);
    static SURFACE_ACTIVE: AtomicBool = AtomicBool::new(false);
    static CLASS_REGISTERED: AtomicBool = AtomicBool::new(false);
    static SUBCLASS_INSTALLED: AtomicBool = AtomicBool::new(false);
    static LAST_X: AtomicI32 = AtomicI32::new(i32::MIN);
    static LAST_Y: AtomicI32 = AtomicI32::new(i32::MIN);
    static LAST_W: AtomicI32 = AtomicI32::new(-1);
    static LAST_H: AtomicI32 = AtomicI32::new(-1);
    static LAST_VISIBLE: AtomicBool = AtomicBool::new(false);
    static LAST_TOPMOST: AtomicBool = AtomicBool::new(false);
    const SUBCLASS_ID: usize = 0x4E58_4D50; // "NXMP"

    pub fn get_parent_hwnd(window: &WebviewWindow) -> Option<isize> {
        let handle = window.window_handle().ok()?;
        match handle.as_raw() {
            RawWindowHandle::Win32(w) => Some(w.hwnd.get()),
            _ => None,
        }
    }

    /// Pick the discrete/high-performance DXGI adapter. Hybrid laptops often
    /// default D3D11 to the integrated GPU, which makes heavy shaders and RTX VSR
    /// crawl (or fail outright). Prefer the adapter with the most dedicated VRAM.
    pub fn preferred_adapter() -> Option<(String, u32)> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
            let mut best: Option<(usize, u32, String)> = None;
            let mut index = 0u32;
            loop {
                let adapter = match factory.EnumAdapters1(index) {
                    Ok(a) => a,
                    Err(_) => break,
                };
                index += 1;

                let Ok(desc) = adapter.GetDesc1() else { continue };
                if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) != 0 {
                    continue;
                }
                let name = String::from_utf16_lossy(&desc.Description)
                    .trim_end_matches('\0')
                    .trim()
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let vram = desc.DedicatedVideoMemory;
                if best.as_ref().map_or(true, |(best_vram, _, _)| vram > *best_vram) {
                    best = Some((vram, desc.VendorId, name));
                }
            }
            best.map(|(_, vendor, name)| (name, vendor))
        }
    }

    pub fn is_rtx_adapter(name: &str, vendor_id: u32) -> bool {
        vendor_id == 0x10DE && name.to_ascii_uppercase().contains("RTX")
    }

    fn client_rect_screen(hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        unsafe {
            let mut rc = RECT::default();
            GetClientRect(hwnd, &mut rc).ok()?;
            let mut origin = POINT { x: 0, y: 0 };
            if ClientToScreen(hwnd, &mut origin).as_bool() == false {
                return None;
            }
            Some((
                origin.x,
                origin.y,
                (rc.right - rc.left).max(1),
                (rc.bottom - rc.top).max(1),
            ))
        }
    }

    unsafe extern "system" fn surface_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    unsafe extern "system" fn ui_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        const WM_NCDESTROY: u32 = 0x0082;
        const WM_SHOWWINDOW: u32 = 0x0018;
        const WM_SIZE: u32 = 0x0005;
        const WM_MOVE: u32 = 0x0003;
        const WM_ACTIVATE: u32 = 0x0006;
        const WM_ACTIVATEAPP: u32 = 0x001C;
        const WM_WINDOWPOSCHANGED: u32 = 0x0047;
        const WM_DPICHANGED: u32 = 0x02E0;

        let result = DefSubclassProc(hwnd, msg, wparam, lparam);

        match msg {
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(hwnd, Some(ui_subclass_proc), SUBCLASS_ID);
                SUBCLASS_INSTALLED.store(false, Ordering::SeqCst);
            }
            WM_SHOWWINDOW => {
                if wparam.0 == 0 {
                    hide_surface();
                } else {
                    sync_surface();
                }
            }
            WM_SIZE | WM_MOVE | WM_ACTIVATE | WM_ACTIVATEAPP | WM_WINDOWPOSCHANGED | WM_DPICHANGED => {
                sync_surface();
            }
            _ => {}
        }

        result
    }

    fn hide_surface() {
        unsafe {
            LAST_VISIBLE.store(false, Ordering::SeqCst);
            let surface = HWND(SURFACE_HWND.load(Ordering::SeqCst) as *mut _);
            if !surface.0.is_null() && IsWindowVisible(surface).as_bool() {
                let _ = ShowWindow(surface, SW_HIDE);
            }
        }
    }

    /// Re-align the native surface with the main window's client area, skipping
    /// redundant SetWindowPos calls on unchanged drag frames to keep UI drags silky smooth.
    pub fn sync_surface() {
        unsafe {
            let ui = HWND(UI_HWND.load(Ordering::SeqCst) as *mut _);
            let surface = HWND(SURFACE_HWND.load(Ordering::SeqCst) as *mut _);
            if ui.0.is_null() || surface.0.is_null() {
                return;
            }

            if !SURFACE_ACTIVE.load(Ordering::SeqCst)
                || !IsWindowVisible(ui).as_bool()
                || IsIconic(ui).as_bool()
            {
                hide_surface();
                return;
            }

            let Some((x, y, w, h)) = client_rect_screen(ui) else {
                return;
            };

            let ui_topmost =
                (GetWindowLongPtrW(ui, GWL_EXSTYLE) & WS_EX_TOPMOST.0 as isize) != 0;
            let surface_topmost =
                (GetWindowLongPtrW(surface, GWL_EXSTYLE) & WS_EX_TOPMOST.0 as isize) != 0;

            if ui_topmost && !surface_topmost {
                let _ = SetWindowPos(
                    surface,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            } else if !ui_topmost && surface_topmost {
                let _ = SetWindowPos(
                    surface,
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }

            let prev_visible = LAST_VISIBLE.load(Ordering::SeqCst);
            let prev_topmost = LAST_TOPMOST.load(Ordering::SeqCst);
            let z_ok = GetWindow(ui, GW_HWNDNEXT).map_or(false, |next| next == surface);
            let same_rect = prev_visible
                && z_ok
                && prev_topmost == ui_topmost
                && LAST_X.load(Ordering::SeqCst) == x
                && LAST_Y.load(Ordering::SeqCst) == y
                && LAST_W.load(Ordering::SeqCst) == w
                && LAST_H.load(Ordering::SeqCst) == h;
            if same_rect {
                return;
            }

            LAST_X.store(x, Ordering::SeqCst);
            LAST_Y.store(y, Ordering::SeqCst);
            LAST_W.store(w, Ordering::SeqCst);
            LAST_H.store(h, Ordering::SeqCst);
            LAST_VISIBLE.store(true, Ordering::SeqCst);
            LAST_TOPMOST.store(ui_topmost, Ordering::SeqCst);

            let _ = SetWindowPos(
                surface,
                ui,
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn destroy_surface(app: &tauri::AppHandle) {
        SURFACE_ACTIVE.store(false, Ordering::SeqCst);
        LAST_VISIBLE.store(false, Ordering::SeqCst);
        let _ = app.run_on_main_thread(|| unsafe {
            let ui = HWND(UI_HWND.load(Ordering::SeqCst) as *mut _);
            if !ui.0.is_null() && SUBCLASS_INSTALLED.swap(false, Ordering::SeqCst) {
                let _ = RemoveWindowSubclass(ui, Some(ui_subclass_proc), SUBCLASS_ID);
            }
            let surface_raw = SURFACE_HWND.swap(0, Ordering::SeqCst);
            if surface_raw != 0 {
                let _ = DestroyWindow(HWND(surface_raw as *mut _));
            }
        });
    }

    pub fn ensure_surface(ui: isize) -> Option<isize> {
        if ui == 0 {
            return None;
        }
        UI_HWND.store(ui, Ordering::SeqCst);

        let existing = SURFACE_HWND.load(Ordering::SeqCst);
        if existing != 0 {
            return Some(existing);
        }

        unsafe {
            let hinst = GetModuleHandleW(PCWSTR::null()).ok()?;

            if !CLASS_REGISTERED.load(Ordering::SeqCst) {
                let brush = CreateSolidBrush(COLORREF(0));
                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: CS_HREDRAW | CS_VREDRAW,
                    lpfnWndProc: Some(surface_proc),
                    hInstance: hinst.into(),
                    hbrBackground: brush,
                    lpszClassName: w!("NexusMpvSurface"),
                    ..Default::default()
                };
                if RegisterClassExW(&wc) == 0 {
                    if !brush.is_invalid() {
                        let _ = DeleteObject(brush);
                    }
                    return None;
                }
                CLASS_REGISTERED.store(true, Ordering::SeqCst);
            }

            let ui_hwnd = HWND(ui as *mut _);
            let (x, y, w, h) = client_rect_screen(ui_hwnd).unwrap_or((0, 0, 1280, 720));

            let surface = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("NexusMpvSurface"),
                w!("NexusNights Video Surface"),
                WS_POPUP | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                x,
                y,
                w,
                h,
                None,
                None,
                hinst,
                None,
            )
            .ok()?;

            SURFACE_HWND.store(surface.0 as isize, Ordering::SeqCst);

            if !SUBCLASS_INSTALLED.swap(true, Ordering::SeqCst) {
                let _ = SetWindowSubclass(ui_hwnd, Some(ui_subclass_proc), SUBCLASS_ID, 0);
            }

            Some(surface.0 as isize)
        }
    }

    /// Record the desired visibility and apply it on the UI thread. Store the flag
    /// before posting so interleaved calls converge on the most recent request.
    pub fn request_active(app: &tauri::AppHandle, active: bool) {
        SURFACE_ACTIVE.store(active, Ordering::SeqCst);
        let app = app.clone();
        let _ = app.run_on_main_thread(apply_requested_state);
    }

    fn apply_requested_state() {
        if SURFACE_ACTIVE.load(Ordering::SeqCst) {
            sync_surface();
        } else {
            hide_surface();
        }
    }
}

// ── libmpv C ABI bindings (loaded dynamically via libloading) ──────────────────
const MPV_FORMAT_STRING: c_int = 1;
const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_LOG_MESSAGE: c_int = 2;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_FILE_LOADED: c_int = 8;

const MPV_END_FILE_REASON_EOF: c_int = 0;
const MPV_END_FILE_REASON_ERROR: c_int = 4;

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventLogMessage {
    prefix: *const c_char,
    level: *const c_char,
    text: *const c_char,
    log_level: c_int,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
    playlist_entry_id: i64,
    playlist_insert_id: i64,
    playlist_insert_num_entries: c_int,
}

struct LibMpvApi {
    _lib: libloading::Library,
    mpv_create: unsafe extern "C" fn() -> *mut c_void,
    mpv_initialize: unsafe extern "C" fn(*mut c_void) -> c_int,
    mpv_terminate_destroy: unsafe extern "C" fn(*mut c_void),
    mpv_set_option: unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int,
    mpv_set_option_string: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int,
    mpv_command: unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int,
    mpv_set_property: unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int,
    mpv_set_property_string: unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int,
    mpv_get_property: unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int,
    mpv_request_log_messages: unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int,
    mpv_free: unsafe extern "C" fn(*mut c_void),
    mpv_wait_event: unsafe extern "C" fn(*mut c_void, c_double) -> *const MpvEvent,
}

impl LibMpvApi {
    unsafe fn load(path: &Path) -> Result<Self, String> {
        let lib = libloading::Library::new(path).map_err(|e| format!("Load libmpv failed: {}", e))?;
        macro_rules! sym {
            ($name:ident, $ty:ty) => {
                *lib.get::<$ty>(concat!(stringify!($name), "\0").as_bytes())
                    .map_err(|e| format!("Missing symbol {}: {}", stringify!($name), e))?
            };
        }
        Ok(Self {
            mpv_create: sym!(mpv_create, unsafe extern "C" fn() -> *mut c_void),
            mpv_initialize: sym!(mpv_initialize, unsafe extern "C" fn(*mut c_void) -> c_int),
            mpv_terminate_destroy: sym!(mpv_terminate_destroy, unsafe extern "C" fn(*mut c_void)),
            mpv_set_option: sym!(mpv_set_option, unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int),
            mpv_set_option_string: sym!(mpv_set_option_string, unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int),
            mpv_command: sym!(mpv_command, unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int),
            mpv_set_property: sym!(mpv_set_property, unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int),
            mpv_set_property_string: sym!(mpv_set_property_string, unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int),
            mpv_get_property: sym!(mpv_get_property, unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut c_void) -> c_int),
            mpv_request_log_messages: sym!(mpv_request_log_messages, unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int),
            mpv_free: sym!(mpv_free, unsafe extern "C" fn(*mut c_void)),
            mpv_wait_event: sym!(mpv_wait_event, unsafe extern "C" fn(*mut c_void, c_double) -> *const MpvEvent),
            _lib: lib,
        })
    }

    unsafe fn set_opt_str(&self, ctx: *mut c_void, k: &str, v: &str) {
        if let (Ok(ck), Ok(cv)) = (CString::new(k), CString::new(v)) {
            (self.mpv_set_option_string)(ctx, ck.as_ptr(), cv.as_ptr());
        }
    }

    unsafe fn request_log_messages(&self, ctx: *mut c_void, level: &str) {
        if let Ok(cv) = CString::new(level) {
            (self.mpv_request_log_messages)(ctx, cv.as_ptr());
        }
    }

    unsafe fn set_prop_str(&self, ctx: *mut c_void, k: &str, v: &str) {
        if let (Ok(ck), Ok(cv)) = (CString::new(k), CString::new(v)) {
            (self.mpv_set_property_string)(ctx, ck.as_ptr(), cv.as_ptr());
        }
    }

    unsafe fn set_prop_flag(&self, ctx: *mut c_void, k: &str, v: bool) {
        if let Ok(ck) = CString::new(k) {
            let mut flag: c_int = if v { 1 } else { 0 };
            (self.mpv_set_property)(ctx, ck.as_ptr(), MPV_FORMAT_FLAG, &mut flag as *mut _ as *mut c_void);
        }
    }

    unsafe fn set_prop_double(&self, ctx: *mut c_void, k: &str, mut v: f64) {
        if let Ok(ck) = CString::new(k) {
            (self.mpv_set_property)(ctx, ck.as_ptr(), MPV_FORMAT_DOUBLE, &mut v as *mut _ as *mut c_void);
        }
    }

    unsafe fn get_prop_double(&self, ctx: *mut c_void, k: &str) -> Option<f64> {
        let ck = CString::new(k).ok()?;
        let mut out: c_double = 0.0;
        let rc = (self.mpv_get_property)(ctx, ck.as_ptr(), MPV_FORMAT_DOUBLE, &mut out as *mut _ as *mut c_void);
        if rc >= 0 { Some(out) } else { None }
    }

    unsafe fn get_prop_int64(&self, ctx: *mut c_void, k: &str) -> Option<i64> {
        let ck = CString::new(k).ok()?;
        let mut out: i64 = 0;
        let rc = (self.mpv_get_property)(ctx, ck.as_ptr(), MPV_FORMAT_INT64, &mut out as *mut _ as *mut c_void);
        if rc >= 0 { Some(out) } else { None }
    }

    unsafe fn get_prop_flag(&self, ctx: *mut c_void, k: &str) -> Option<bool> {
        let ck = CString::new(k).ok()?;
        let mut out: c_int = 0;
        let rc = (self.mpv_get_property)(ctx, ck.as_ptr(), MPV_FORMAT_FLAG, &mut out as *mut _ as *mut c_void);
        if rc >= 0 { Some(out != 0) } else { None }
    }

    unsafe fn get_prop_string(&self, ctx: *mut c_void, k: &str) -> Option<String> {
        let ck = CString::new(k).ok()?;
        let mut ptr: *mut c_char = std::ptr::null_mut();
        let rc = (self.mpv_get_property)(ctx, ck.as_ptr(), MPV_FORMAT_STRING, &mut ptr as *mut _ as *mut c_void);
        if rc >= 0 && !ptr.is_null() {
            let s = CStr::from_ptr(ptr).to_string_lossy().to_string();
            (self.mpv_free)(ptr as *mut c_void);
            Some(s)
        } else {
            None
        }
    }

    unsafe fn command(&self, ctx: *mut c_void, args: &[&str]) {
        let cstrings: Vec<CString> = args.iter().filter_map(|s| CString::new(*s).ok()).collect();
        if cstrings.len() != args.len() {
            return;
        }
        let mut ptrs: Vec<*const c_char> = cstrings.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        (self.mpv_command)(ctx, ptrs.as_ptr());
    }
}

fn resolve_libmpv_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("libmpv-2.dll"));
        candidates.push(res_dir.join("resources").join("libmpv-2.dll"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("libmpv-2.dll"));
            candidates.push(dir.join("resources").join("libmpv-2.dll"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("libmpv-2.dll"));
    candidates.push(manifest_dir.join("libmpv-2.dll"));

    candidates.into_iter().find(|p| p.is_file())
}

fn resolve_shaders_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("shaders"));
        candidates.push(res_dir.join("resources").join("shaders"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("shaders"));
            candidates.push(dir.join("resources").join("shaders"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("shaders"));

    candidates.into_iter().find(|p| p.is_dir())
}

fn shader_path(dir: &Option<PathBuf>, rel: &str) -> Option<String> {
    let base = dir.as_ref()?;
    let full = base.join(rel);
    if full.is_file() {
        Some(full.to_string_lossy().replace('\\', "/"))
    } else {
        None
    }
}

fn mpv_cache_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("NexusNights")
        .join("cache")
}

fn open_mpv_log() -> Option<std::fs::File> {
    use std::io::Write;
    let dir = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("NexusNights")
        .join("logs");
    std::fs::create_dir_all(&dir).ok()?;
    let log_path = dir.join("mpv.log");
    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() > 5 * 1024 * 1024 {
            let prev_path = dir.join("mpv.prev.log");
            let _ = std::fs::rename(&log_path, prev_path);
        }
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .ok()?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = writeln!(file, "\n===== NexusNights mpv session @ {now} =====");
    Some(file)
}

fn log_line(file: &mut Option<std::fs::File>, msg: &str) {
    use std::io::Write;
    if let Some(f) = file.as_mut() {
        let _ = writeln!(f, "{msg}");
    }
}

fn detect_rife_installed() -> bool {
    static RIFE_AVAILABLE: OnceLock<bool> = OnceLock::new();
    *RIFE_AVAILABLE.get_or_init(|| {
        let mut has_vs = false;
        let mut has_rife_plugin = false;

        let mut roots: Vec<PathBuf> = Vec::new();
        if let Some(p) = std::env::var_os("LOCALAPPDATA") {
            roots.push(PathBuf::from(&p).join("Programs").join("VapourSynth"));
            roots.push(PathBuf::from(&p).join("Programs").join("Python"));
        }
        if let Some(p) = std::env::var_os("ProgramFiles") {
            roots.push(PathBuf::from(p).join("VapourSynth"));
        }
        if let Some(p) = std::env::var_os("APPDATA") {
            roots.push(PathBuf::from(p).join("VapourSynth"));
        }

        if let Some(path_env) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_env) {
                if dir.join("vspipe.exe").is_file() || dir.join("vapoursynth.dll").is_file() {
                    has_vs = true;
                    if let Some(parent) = dir.parent() {
                        roots.push(parent.to_path_buf());
                    }
                    roots.push(dir);
                }
            }
        }

        for root in &roots {
            if !root.exists() {
                continue;
            }
            if root.join("core").join("vapoursynth.dll").is_file()
                || root.join("vapoursynth.dll").is_file()
                || root.join("core").join("vspipe.exe").is_file()
            {
                has_vs = true;
            }
            let plugin_dirs = [
                root.join("plugins"),
                root.join("core").join("plugins"),
                root.join("vs-plugins"),
                root.join("plugins64"),
            ];
            for pd in &plugin_dirs {
                if let Ok(entries) = std::fs::read_dir(pd) {
                    for e in entries.flatten() {
                        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                        if name.contains("rife") || name.contains("vsmlrt") || name.contains("ort") {
                            has_rife_plugin = true;
                        }
                    }
                }
            }
            // Also check Python site-packages for vsmlrt / vsrife packages
            let py_libs = [
                root.join("Lib").join("site-packages"),
                root.join("Python").join("Lib").join("site-packages"),
            ];
            for pl in &py_libs {
                if pl.join("vsmlrt.py").is_file() || pl.join("vsrife").is_dir() {
                    has_rife_plugin = true;
                }
            }
        }

        has_vs && has_rife_plugin
    })
}

#[derive(PartialEq, Eq)]
struct PipelineSignature {
    enabled: bool,
    upscaler: String,
    use_rife: bool,
    artcnn_deband: bool,
}

fn compute_pipeline_signature(
    cfg: &MpvEnhancerConfig,
    adapter_is_rtx: bool,
    rife_script_ready: bool,
) -> PipelineSignature {
    if !cfg.enabled {
        return PipelineSignature {
            enabled: false,
            upscaler: "off".into(),
            use_rife: false,
            artcnn_deband: false,
        };
    }
    let mut mode = cfg.upscaler.as_str();
    if mode == "rtx-vsr" && !adapter_is_rtx {
        mode = "artcnn";
    }
    let use_rife = cfg.motion_mode == "rife" && rife_script_ready;
    PipelineSignature {
        enabled: true,
        upscaler: mode.to_string(),
        use_rife,
        artcnn_deband: mode == "artcnn" && cfg.deband,
    }
}

fn adapt_enhancer_for_content(
    cfg: &MpvEnhancerConfig,
    disable_governor: bool,
    video_height: i64,
    source_fps: f64,
) -> MpvEnhancerConfig {
    if disable_governor || !cfg.enabled {
        return cfg.clone();
    }
    let mut out = cfg.clone();
    // Native 4K sources gain nothing from 2x shader upscaling (4K->8K tanks frame times).
    if video_height >= 2100 && out.upscaler != "off" {
        out.upscaler = "off".to_string();
    }
    // Native >=48fps streams (50/60fps sports, modern releases) are already fluid.
    if source_fps >= 48.0 && out.motion_mode != "off" {
        out.motion_mode = "off".to_string();
    }
    out
}

unsafe fn apply_enhancer_to_mpv(
    api: &LibMpvApi,
    ctx: *mut c_void,
    shaders_dir: &Option<PathBuf>,
    adapter_name: &str,
    adapter_is_rtx: bool,
    prev: Option<&MpvEnhancerConfig>,
    cfg: &MpvEnhancerConfig,
) -> Option<String> {
    let rife_vpy = shader_path(shaders_dir, "rife_flow.vpy");
    let rife_ready = rife_vpy.is_some() && detect_rife_installed();
    let next_sig = compute_pipeline_signature(cfg, adapter_is_rtx, rife_ready);
    let prev_sig = prev.map(|p| compute_pipeline_signature(p, adapter_is_rtx, rife_ready));
    let pipeline_changed = prev_sig.as_ref() != Some(&next_sig);

    let mut warning: Option<String> = None;

    if !cfg.enabled {
        if pipeline_changed {
            api.set_prop_str(ctx, "interpolation", "no");
            api.set_prop_str(ctx, "video-sync", "audio");
            api.set_prop_str(ctx, "glsl-shaders", "");
            api.set_prop_str(ctx, "vf", "");
            api.set_prop_str(ctx, "hwdec", "d3d11va");
            api.set_prop_str(ctx, "deband", "no");
            api.set_prop_str(ctx, "sharpen", "0");
            api.set_prop_str(ctx, "dscale", "mitchell");
            api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
        }
        return None;
    }

    let mut mode = cfg.upscaler.as_str();
    if mode == "rtx-vsr" && !adapter_is_rtx {
        mode = "artcnn";
        warning = Some(format!(
            "RTX VSR needs an NVIDIA RTX GPU (detected: {}). Switched to ArtCNN.",
            if adapter_name.is_empty() { "unknown GPU" } else { adapter_name }
        ));
    }

    let mut motion_mode = cfg.motion_mode.as_str();
    if motion_mode == "rife" && !rife_ready {
        motion_mode = "smooth";
        if warning.is_none() {
            warning = Some(
                "AI RIFE requires VapourSynth + vs-mlrt/vsrife. Using Smooth GPU Motion.".to_string(),
            );
        }
    }

    // Only teardown & rebuild heavy shader/filter graph when upscaler or filter mode actually changed.
    // Slider tweaks (sharpness, deband toggle on non-ArtCNN, smooth/cadence) apply in-place with 0 flicker!
    if pipeline_changed {
        api.set_prop_str(ctx, "glsl-shaders", "");
        api.set_prop_str(ctx, "vf", "");
        api.set_prop_str(ctx, "dscale", "mitchell");

        let mut vf_parts: Vec<String> = Vec::new();
        if motion_mode == "rife" {
            if let Some(ref vpy) = rife_vpy {
                api.set_prop_str(ctx, "hwdec", "d3d11va-copy");
                vf_parts.push(format!("vapoursynth=\"{}\"", vpy));
            }
        } else {
            api.set_prop_str(ctx, "hwdec", "d3d11va");
        }

        let mut shaders: Vec<String> = Vec::new();
        match mode {
            "rtx-vsr" => {
                vf_parts.push("d3d11vpp=scale=2:scaling-mode=nvidia".to_string());
                api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
            }
            "fsrcnnx" => {
                if let Some(s) = shader_path(shaders_dir, "FSRCNNX_x2_16-0-4-1.glsl") {
                    shaders.push(s);
                }
                if let Some(s) = shader_path(shaders_dir, "KrigBilateral.glsl") {
                    shaders.push(s);
                }
                api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
            }
            "anime4k" => {
                let chain = [
                    "anime4k/Anime4K_Clamp_Highlights.glsl",
                    "anime4k/Anime4K_Restore_CNN_S.glsl",
                    "anime4k/Anime4K_Upscale_CNN_x2_S.glsl",
                    "anime4k/Anime4K_AutoDownscalePre_x2.glsl",
                ];
                for rel in chain {
                    if let Some(p) = shader_path(shaders_dir, rel) {
                        shaders.push(p);
                    }
                }
                api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
            }
            "off" => {
                api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
            }
            _ => {
                let rel = if cfg.deband {
                    "ArtCNN_C4F16_DN.glsl"
                } else {
                    "ArtCNN_C4F16.glsl"
                };
                if let Some(s) = shader_path(shaders_dir, rel) {
                    shaders.push(s);
                } else if let Some(s) = shader_path(shaders_dir, "ArtCNN_C4F32.glsl") {
                    shaders.push(s);
                }
                if let Some(s) = shader_path(shaders_dir, "KrigBilateral.glsl") {
                    shaders.push(s);
                }
                api.set_prop_str(ctx, "scale", "ewa_lanczossharp");
            }
        }

        if !vf_parts.is_empty() {
            api.set_prop_str(ctx, "vf", &vf_parts.join(","));
        }
        if !shaders.is_empty() {
            api.set_prop_str(ctx, "glsl-shaders", &shaders.join(";"));
        } else if mode != "rtx-vsr" && mode != "off" && warning.is_none() {
            warning = Some("Enhancer shader files are missing; using standard scaling.".to_string());
        }
    }

    // ArtCNN_C4F16_DN already includes denoising/debanding; avoid double-debanding detail loss.
    let uses_artcnn_dn = mode == "artcnn" && cfg.deband;
    if cfg.deband && !uses_artcnn_dn {
        api.set_prop_str(ctx, "deband", "yes");
        api.set_prop_str(ctx, "deband-iterations", "1");
        api.set_prop_str(ctx, "deband-threshold", "40");
        api.set_prop_str(ctx, "deband-range", "12");
    } else {
        api.set_prop_str(ctx, "deband", "no");
    }

    let sharp_ceiling = if mode == "rtx-vsr" { 0.20 } else { 0.30 };
    let sharp_val = (cfg.sharpness.clamp(0.0, 100.0) / 100.0) * sharp_ceiling;
    if sharp_val > 0.001 {
        api.set_prop_str(ctx, "sharpen", &format!("{:.3}", sharp_val));
    } else {
        api.set_prop_str(ctx, "sharpen", "0");
    }

    match motion_mode {
        "cadence" => {
            api.set_prop_str(ctx, "interpolation", "yes");
            api.set_prop_str(ctx, "video-sync", "display-resample");
            api.set_prop_str(ctx, "tscale", "oversample");
        }
        "smooth" => {
            api.set_prop_str(ctx, "interpolation", "yes");
            api.set_prop_str(ctx, "video-sync", "display-resample");
            api.set_prop_str(ctx, "tscale", "mitchell");
            api.set_prop_str(ctx, "tscale-clamp", "0.0");
        }
        _ => {
            // "off" and "rife" (RIFE outputs full doubled frames via VapourSynth directly)
            api.set_prop_str(ctx, "interpolation", "no");
            api.set_prop_str(ctx, "video-sync", "audio");
        }
    }

    warning
}

unsafe fn read_track_list(api: &LibMpvApi, ctx: *mut c_void) -> Vec<MpvTrackInfo> {
    let mut tracks = Vec::new();
    let count = api.get_prop_int64(ctx, "track-list/count").unwrap_or(0);
    for i in 0..count {
        let p = format!("track-list/{}", i);
        let id = api.get_prop_int64(ctx, &format!("{}/id", p)).unwrap_or(i + 1);
        let kind = api.get_prop_string(ctx, &format!("{}/type", p)).unwrap_or_default();
        if kind != "audio" && kind != "video" {
            continue;
        }
        let title = api.get_prop_string(ctx, &format!("{}/title", p)).unwrap_or_default();
        let lang = api.get_prop_string(ctx, &format!("{}/lang", p)).unwrap_or_default();
        let width = api.get_prop_int64(ctx, &format!("{}/demux-w", p)).unwrap_or(0);
        let height = api.get_prop_int64(ctx, &format!("{}/demux-h", p)).unwrap_or(0);
        let bitrate = api.get_prop_int64(ctx, &format!("{}/hls-bitrate", p))
            .or_else(|| api.get_prop_int64(ctx, &format!("{}/demux-bitrate", p)))
            .unwrap_or(0);
        let channels = api.get_prop_int64(ctx, &format!("{}/demux-channel-count", p)).unwrap_or(0);
        let selected = api.get_prop_flag(ctx, &format!("{}/selected", p)).unwrap_or(false);
        tracks.push(MpvTrackInfo {
            id,
            kind,
            title,
            lang,
            width,
            height,
            bitrate,
            channels,
            selected,
        });
    }
    tracks
}

fn existing_controller(state: &MpvState) -> Result<Option<Sender<MpvCmd>>, String> {
    let mut guard = state.inner.lock().map_err(|_| "MpvState lock error".to_string())?;
    if let Some(ctrl) = guard.as_ref() {
        if ctrl.alive.load(Ordering::Acquire) {
            return Ok(Some(ctrl.tx.clone()));
        }
        *guard = None;
    }
    Ok(None)
}

fn ensure_controller(state: &MpvState, app: &AppHandle, window: &WebviewWindow) -> Result<Sender<MpvCmd>, String> {
    if let Some(tx) = existing_controller(state)? {
        return Ok(tx);
    }

    let _creating = CONTROLLER_CREATION
        .lock()
        .map_err(|_| "Mpv controller creation lock error".to_string())?;
    if let Some(tx) = existing_controller(state)? {
        return Ok(tx);
    }

    let dll_path = resolve_libmpv_path(app).ok_or_else(|| "libmpv-2.dll not found".to_string())?;
    let shaders_dir = resolve_shaders_dir(app);

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (dll_path, shaders_dir);
        return Err("Embedded libmpv is Windows-only".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let parent_hwnd = win_host::get_parent_hwnd(window)
            .ok_or_else(|| "Parent HWND unavailable".to_string())?;

        let (surface_tx, surface_rx) = mpsc::channel();
        window
            .run_on_main_thread(move || {
                let surface = win_host::ensure_surface(parent_hwnd).unwrap_or(0);
                let _ = surface_tx.send(surface);
            })
            .map_err(|e| format!("Main thread dispatch failed: {}", e))?;
        let surface_hwnd = surface_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "Video surface creation timed out".to_string())?;
        if surface_hwnd == 0 {
            return Err("Failed to create native video surface".to_string());
        }

        let (tx, rx) = mpsc::channel::<MpvCmd>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let alive = Arc::new(AtomicBool::new(true));
        let aborted = Arc::new(AtomicBool::new(false));
        let alive_worker = alive.clone();
        let aborted_worker = aborted.clone();
        let app_clone = app.clone();

        std::thread::spawn(move || unsafe {
            let _alive_guard = AliveGuard(alive_worker);
            let mut log_file = open_mpv_log();
            log_line(&mut log_file, "--- mpv controller starting ---");

            let api = match LibMpvApi::load(&dll_path) {
                Ok(a) => a,
                Err(e) => {
                    log_line(&mut log_file, &format!("load failed: {e}"));
                    let _ = ready_tx.send(Err(e.clone()));
                    let _ = app_clone.emit("mpv://error", e);
                    return;
                }
            };

            let ctx = (api.mpv_create)();
            if ctx.is_null() {
                log_line(&mut log_file, "mpv_create failed");
                let _ = ready_tx.send(Err("mpv_create failed".to_string()));
                let _ = app_clone.emit("mpv://error", "mpv_create failed");
                return;
            }

            // Hybrid laptops frequently default D3D11 to the integrated GPU.
            // Explicitly select the discrete adapter so CNN shaders and RTX VSR
            // actually run on the NVIDIA card.
            let (adapter_name, adapter_is_rtx) = match win_host::preferred_adapter() {
                Some((name, vendor)) => {
                    let rtx = win_host::is_rtx_adapter(&name, vendor);
                    log_line(
                        &mut log_file,
                        &format!("render adapter: {name} (vendor 0x{vendor:04X}, rtx={rtx})"),
                    );
                    (name, rtx)
                }
                None => {
                    log_line(&mut log_file, "render adapter: DXGI enumeration failed");
                    (String::new(), false)
                }
            };
            if !adapter_name.is_empty() {
                api.set_opt_str(ctx, "d3d11-adapter", &adapter_name);
            }

            let mut wid_val = surface_hwnd as i64;
            if let Ok(ck) = CString::new("wid") {
                (api.mpv_set_option)(ctx, ck.as_ptr(), MPV_FORMAT_INT64, &mut wid_val as *mut _ as *mut c_void);
            }

            // Native D3D11 + libplacebo gpu-next backend with DXGI flip-model swapchain.
            api.set_opt_str(ctx, "vo", "gpu-next");
            api.set_opt_str(ctx, "gpu-api", "d3d11");
            api.set_opt_str(ctx, "gpu-context", "d3d11");
            api.set_opt_str(ctx, "d3d11-flip", "yes");
            api.set_opt_str(ctx, "swapchain-depth", "3");
            api.set_opt_str(ctx, "fbo-format", "rgba16hf");
            api.set_opt_str(ctx, "dither-depth", "auto");
            api.set_opt_str(ctx, "temporal-dither", "yes");
            api.set_opt_str(ctx, "tone-mapping", "spline");
            api.set_opt_str(ctx, "hdr-compute-peak", "auto");
            api.set_opt_str(ctx, "target-colorspace-hint", "auto");
            api.set_opt_str(ctx, "hwdec", "d3d11va");
            api.set_opt_str(ctx, "vd-lavc-threads", "0");
            api.set_opt_str(ctx, "scale", "ewa_lanczossharp");
            api.set_opt_str(ctx, "cscale", "mitchell");
            api.set_opt_str(ctx, "dscale", "mitchell");
            api.set_opt_str(ctx, "scale-antiring", "0.7");
            api.set_opt_str(ctx, "cscale-antiring", "0.7");
            api.set_opt_str(ctx, "dscale-antiring", "0.7");
            api.set_opt_str(ctx, "sigmoid-upscaling", "yes");
            api.set_opt_str(ctx, "correct-downscaling", "yes");
            api.set_opt_str(ctx, "audio-pitch-correction", "yes");
            api.set_opt_str(ctx, "alang", "en,eng,ar,ara");
            api.set_opt_str(ctx, "slang", "ar,ara,en,eng");
            api.set_opt_str(ctx, "idle", "yes");
            api.set_opt_str(ctx, "force-window", "yes");
            api.set_opt_str(ctx, "keep-open", "yes");
            api.set_opt_str(ctx, "osc", "no");
            api.set_opt_str(ctx, "osd-level", "0");
            api.set_opt_str(ctx, "sid", "no");
            api.set_opt_str(ctx, "sub-visibility", "no");
            api.set_opt_str(ctx, "ytdl", "no");
            api.set_opt_str(ctx, "audio-display", "no");
            api.set_opt_str(ctx, "hls-bitrate", "max");
            api.set_opt_str(ctx, "network-timeout", "20");
            api.set_opt_str(ctx, "cache", "yes");
            api.set_opt_str(ctx, "cache-pause", "yes");
            api.set_opt_str(ctx, "cache-pause-wait", "1");
            api.set_opt_str(ctx, "demuxer-readahead-secs", "30");
            api.set_opt_str(ctx, "demuxer-max-bytes", "256MiB");
            api.set_opt_str(ctx, "demuxer-max-back-bytes", "96MiB");
            api.set_opt_str(ctx, "background-color", "#000000");
            api.set_opt_str(ctx, "input-default-bindings", "no");
            api.set_opt_str(ctx, "input-vo-keyboard", "no");
            api.set_opt_str(ctx, "cursor-autohide", "no");

            // libplacebo compiles the CNN HLSL to DXBC at runtime, which costs
            // 3+ seconds for ArtCNN. Cache the compiled shaders so only the very
            // first playback pays that cost; later launches and preset switches
            // reuse them.
            let shader_cache = mpv_cache_dir().join("shaders");
            if std::fs::create_dir_all(&shader_cache).is_ok() {
                if let Some(path) = shader_cache.to_str() {
                    api.set_opt_str(ctx, "gpu-shader-cache-dir", path);
                }
                api.set_opt_str(ctx, "gpu-shader-cache", "yes");
            }

            api.request_log_messages(ctx, "warn");

            if (api.mpv_initialize)(ctx) < 0 {
                log_line(&mut log_file, "mpv_initialize failed");
                (api.mpv_terminate_destroy)(ctx);
                let _ = ready_tx.send(Err("mpv_initialize failed".to_string()));
                let _ = app_clone.emit("mpv://error", "mpv_initialize failed");
                return;
            }
            if aborted_worker.load(Ordering::Acquire) {
                log_line(&mut log_file, "mpv_initialize completed after caller timeout; aborting");
                (api.mpv_terminate_destroy)(ctx);
                return;
            }
            log_line(&mut log_file, "mpv_initialize ok");

            let _ = ready_tx.send(Ok(()));

            let mut is_active = false;
            let mut active_session_id: u64 = 0;
            let mut is_paused_cached = false;
            let mut last_emit = std::time::Instant::now();
            let mut pending_seek: Option<f64> = None;
            let mut tracks_cache: Vec<MpvTrackInfo> = Vec::new();
            let mut requested_enhancer: Option<MpvEnhancerConfig> = None;
            let mut last_applied_enhancer: Option<MpvEnhancerConfig> = None;
            let mut content_adapted = false;
            let mut last_video_height: i64 = 0;
            let mut last_source_fps: f64 = 0.0;
            let mut disable_governor = false;
            let mut governor_warmup_until = std::time::Instant::now();
            let mut governor_window_start = std::time::Instant::now();
            let mut governor_window_drops: i64 = 0;
            let mut governor_warned_motion = false;
            let mut governor_warned_upscaler = false;
            let mut last_track_poll =
                std::time::Instant::now() - Duration::from_secs(30);

            loop {
                let mut queued_enhancer: Option<MpvEnhancerConfig> = None;
                let mut shutdown_ack: Option<SyncSender<()>> = None;

                while let Ok(cmd) = rx.try_recv() {
                    match cmd {
                        MpvCmd::Load {
                            session_id,
                            url,
                            start_at,
                            volume,
                            muted,
                            rate,
                            enhancer,
                            disable_governor: no_gov,
                        } => {
                            active_session_id = session_id;
                            queued_enhancer = None;
                            disable_governor = no_gov;
                            content_adapted = false;
                            last_video_height = 0;
                            last_source_fps = 0.0;
                            governor_warned_motion = false;
                            governor_warned_upscaler = false;
                            governor_warmup_until = std::time::Instant::now() + Duration::from_millis(3500);
                            governor_window_start = governor_warmup_until;
                            governor_window_drops = 0;

                            log_line(
                                &mut log_file,
                                &format!(
                                    "load enhancer: upscaler={} sharp={} deband={} motion={} gov={}",
                                    enhancer.upscaler, enhancer.sharpness, enhancer.deband, enhancer.motion_mode, !no_gov
                                ),
                            );
                            requested_enhancer = Some(enhancer.clone());
                            if let Some(w) = apply_enhancer_to_mpv(
                                &api,
                                ctx,
                                &shaders_dir,
                                &adapter_name,
                                adapter_is_rtx,
                                last_applied_enhancer.as_ref(),
                                &enhancer,
                            ) {
                                log_line(&mut log_file, &format!("enhancer warning: {w}"));
                                let _ = app_clone.emit("mpv://enhancer-warning", w);
                            }
                            last_applied_enhancer = Some(enhancer);
                            api.set_prop_double(ctx, "volume", (volume * 100.0).clamp(0.0, 100.0));
                            api.set_prop_flag(ctx, "mute", muted);
                            api.set_prop_double(ctx, "speed", rate.clamp(0.25, 4.0));
                            api.set_prop_flag(ctx, "pause", false);
                            is_paused_cached = false;
                            if start_at > 1.0 {
                                api.set_prop_str(ctx, "start", &format!("+{:.3}", start_at));
                                pending_seek = None;
                            } else {
                                api.set_prop_str(ctx, "start", "none");
                                pending_seek = None;
                            }
                            tracks_cache.clear();
                            last_track_poll =
                                std::time::Instant::now() - Duration::from_secs(30);
                            api.command(ctx, &["loadfile", &url, "replace"]);
                            is_active = true;
                            if CURRENT_LOAD_SESSION.load(Ordering::Acquire) == session_id {
                                win_host::request_active(&app_clone, true);
                            }
                        }
                        MpvCmd::SetPaused(p) => {
                            is_paused_cached = p;
                            api.set_prop_flag(ctx, "pause", p);
                            if !p {
                                governor_warmup_until = std::time::Instant::now() + Duration::from_secs(2);
                            }
                        }
                        MpvCmd::Seek(t) => {
                            let ts = format!("{:.3}", t.max(0.0));
                            api.command(ctx, &["seek", &ts, "absolute"]);
                            governor_warmup_until = std::time::Instant::now() + Duration::from_secs(3);
                        }
                        MpvCmd::SetVolume(v) => api.set_prop_double(ctx, "volume", (v * 100.0).clamp(0.0, 100.0)),
                        MpvCmd::SetMuted(m) => api.set_prop_flag(ctx, "mute", m),
                        MpvCmd::SetRate(r) => api.set_prop_double(ctx, "speed", r.clamp(0.25, 4.0)),
                        MpvCmd::SetAudioTrack(id) => api.set_prop_str(ctx, "aid", &id.to_string()),
                        MpvCmd::SetVideoTrack(v) => api.set_prop_str(ctx, "vid", &v),
                        MpvCmd::ApplyEnhancer(cfg) => {
                            // Coalesce bursts (e.g. sharpness slider drag) so only the final state runs
                            queued_enhancer = Some(cfg);
                        }
                        MpvCmd::Stop { session_id } => {
                            let latest = CURRENT_LOAD_SESSION.load(Ordering::Acquire);
                            if session_id.map_or(true, |sid| sid == latest) && active_session_id <= latest {
                                is_active = false;
                                is_paused_cached = false;
                                pending_seek = None;
                                queued_enhancer = None;
                                api.command(ctx, &["stop"]);
                                if CURRENT_LOAD_SESSION.load(Ordering::Acquire) == latest {
                                    win_host::request_active(&app_clone, false);
                                }
                            }
                        }
                        MpvCmd::Shutdown(ack) => {
                            is_active = false;
                            pending_seek = None;
                            queued_enhancer = None;
                            shutdown_ack = Some(ack);
                            break;
                        }
                    }
                }

                if let Some(ack) = shutdown_ack {
                    api.command(ctx, &["stop"]);
                    (api.mpv_terminate_destroy)(ctx);
                    let _ = ack.send(());
                    return;
                }

                if let Some(cfg) = queued_enhancer {
                    if requested_enhancer.as_ref() == Some(&cfg) {
                        log_line(&mut log_file, "apply enhancer: unchanged (skip)");
                    } else {
                        requested_enhancer = Some(cfg.clone());
                        let effective_cfg = adapt_enhancer_for_content(
                            &cfg,
                            disable_governor,
                            last_video_height,
                            last_source_fps,
                        );
                        governor_warned_motion = false;
                        governor_warned_upscaler = false;
                        governor_warmup_until = std::time::Instant::now() + Duration::from_millis(3500);
                        governor_window_start = governor_warmup_until;
                        governor_window_drops = 0;

                        log_line(
                            &mut log_file,
                            &format!(
                                "apply enhancer: upscaler={} sharp={} deband={} motion={}",
                                effective_cfg.upscaler, effective_cfg.sharpness, effective_cfg.deband, effective_cfg.motion_mode
                            ),
                        );
                        if let Some(w) = apply_enhancer_to_mpv(
                            &api,
                            ctx,
                            &shaders_dir,
                            &adapter_name,
                            adapter_is_rtx,
                            last_applied_enhancer.as_ref(),
                            &effective_cfg,
                        ) {
                            log_line(&mut log_file, &format!("enhancer warning: {w}"));
                            let _ = app_clone.emit("mpv://enhancer-warning", w);
                        }
                        last_applied_enhancer = Some(effective_cfg);
                    }
                }

                // Poll mpv event queue with short 30ms timeout
                loop {
                    let ev_ptr = (api.mpv_wait_event)(ctx, 0.03);
                    if ev_ptr.is_null() {
                        break;
                    }
                    let ev = &*ev_ptr;
                    match ev.event_id {
                        MPV_EVENT_NONE => break,
                        MPV_EVENT_SHUTDOWN => {
                            (api.mpv_terminate_destroy)(ctx);
                            return;
                        }
                        MPV_EVENT_FILE_LOADED => {
                            if let Some(seek_t) = pending_seek.take() {
                                let ts = format!("{:.3}", seek_t);
                                api.command(ctx, &["seek", &ts, "absolute"]);
                            }
                            last_track_poll =
                                std::time::Instant::now() - Duration::from_secs(30);
                            let _ = app_clone.emit("mpv://loaded", true);
                        }
                        MPV_EVENT_LOG_MESSAGE => {
                            if !ev.data.is_null() {
                                let msg = &*(ev.data as *const MpvEventLogMessage);
                                let level = if msg.level.is_null() {
                                    String::new()
                                } else {
                                    CStr::from_ptr(msg.level).to_string_lossy().into_owned()
                                };
                                let prefix = if msg.prefix.is_null() {
                                    String::new()
                                } else {
                                    CStr::from_ptr(msg.prefix).to_string_lossy().into_owned()
                                };
                                let text = if msg.text.is_null() {
                                    String::new()
                                } else {
                                    CStr::from_ptr(msg.text).to_string_lossy().into_owned()
                                };
                                log_line(&mut log_file, &format!("[{level}] {prefix}: {text}"));

                                // Surface actionable enhancer failures in the UI
                                // instead of silently dropping the shader chain.
                                if msg.log_level <= 20 {
                                    let lower = text.to_ascii_lowercase();
                                    if lower.contains("shader")
                                        || lower.contains("d3d11vpp")
                                        || lower.contains("error parsing option")
                                        || lower.contains("failed to load")
                                    {
                                        let _ =
                                            app_clone.emit("mpv://enhancer-warning", text.clone());
                                    }
                                }
                            }
                        }
                        MPV_EVENT_END_FILE => {
                            if !ev.data.is_null() {
                                let end = &*(ev.data as *const MpvEventEndFile);
                                if end.reason == MPV_END_FILE_REASON_EOF {
                                    let _ = app_clone.emit("mpv://ended", true);
                                } else if end.reason == MPV_END_FILE_REASON_ERROR {
                                    is_active = false;
                                    if CURRENT_LOAD_SESSION.load(Ordering::Acquire) == active_session_id {
                                        win_host::request_active(&app_clone, false);
                                    }
                                    let _ = app_clone.emit("mpv://error", format!("mpv error {}", end.error));
                                }
                            }
                        }
                        _ => {}
                    }
                }

                let emit_interval_ms = if is_paused_cached { 500 } else { 200 };
                if is_active && last_emit.elapsed().as_millis() >= emit_interval_ms {
                    last_emit = std::time::Instant::now();
                    let paused = api.get_prop_flag(ctx, "pause").unwrap_or(false);
                    is_paused_cached = paused;
                    let buffering = api.get_prop_flag(ctx, "paused-for-cache").unwrap_or(false);
                    let time = api.get_prop_double(ctx, "time-pos").unwrap_or(0.0);
                    let duration = api.get_prop_double(ctx, "duration").unwrap_or(0.0);
                    let buffered_ahead = api.get_prop_double(ctx, "demuxer-cache-duration").unwrap_or(0.0);
                    let video_width = api.get_prop_int64(ctx, "video-params/w").unwrap_or(0);
                    let video_height = api.get_prop_int64(ctx, "video-params/h").unwrap_or(0);
                    let source_fps = api.get_prop_double(ctx, "container-fps").unwrap_or(0.0);
                    let display_fps = api.get_prop_double(ctx, "display-fps").unwrap_or(0.0);
                    let hwdec = api.get_prop_string(ctx, "hwdec-current").unwrap_or_default();
                    if last_track_poll.elapsed() >= Duration::from_secs(2) {
                        tracks_cache = read_track_list(&api, ctx);
                        last_track_poll = std::time::Instant::now();
                    }
                    let frame_drops = api.get_prop_int64(ctx, "frame-drop-count").unwrap_or(0);
                    if video_height > 0 {
                        last_video_height = video_height;
                    }
                    if source_fps > 0.0 {
                        last_source_fps = source_fps;
                    }

                    // Once stream resolution & FPS are known on normal playback, skip
                    // redundant 4K->8K shader upscaling or >=48fps frame interpolation.
                    if !disable_governor && !content_adapted && last_video_height > 0 && last_source_fps > 0.0 {
                        content_adapted = true;
                        if let Some(ref req) = requested_enhancer {
                            let adapted = adapt_enhancer_for_content(
                                req,
                                false,
                                last_video_height,
                                last_source_fps,
                            );
                            if last_applied_enhancer.as_ref() != Some(&adapted) {
                                log_line(
                                    &mut log_file,
                                    &format!(
                                        "content adapt ({}p @ {:.1}fps): upscaler={} motion={}",
                                        last_video_height, last_source_fps, adapted.upscaler, adapted.motion_mode
                                    ),
                                );
                                let _ = apply_enhancer_to_mpv(
                                    &api,
                                    ctx,
                                    &shaders_dir,
                                    &adapter_name,
                                    adapter_is_rtx,
                                    last_applied_enhancer.as_ref(),
                                    &adapted,
                                );
                                last_applied_enhancer = Some(adapted);
                            }
                        }
                    }

                    // Dynamic Anti-Stutter GPU Governor: protects playback fluidity without user intervention.
                    if !disable_governor && !paused && !buffering && std::time::Instant::now() >= governor_warmup_until {
                        if let Some(ref cur_cfg) = last_applied_enhancer.clone() {
                            if cur_cfg.enabled {
                                let now = std::time::Instant::now();
                                if now.duration_since(governor_window_start) >= Duration::from_millis(2500) {
                                    let delta_drops = frame_drops.saturating_sub(governor_window_drops);
                                    governor_window_start = now;
                                    governor_window_drops = frame_drops;

                                    if delta_drops >= 6 {
                                        if cur_cfg.motion_mode != "off" && !governor_warned_motion {
                                            governor_warned_motion = true;
                                            let mut next_cfg = cur_cfg.clone();
                                            next_cfg.motion_mode = "off".into();
                                            let _ = apply_enhancer_to_mpv(
                                                &api,
                                                ctx,
                                                &shaders_dir,
                                                &adapter_name,
                                                adapter_is_rtx,
                                                Some(cur_cfg),
                                                &next_cfg,
                                            );
                                            last_applied_enhancer = Some(next_cfg.clone());
                                            requested_enhancer = Some(next_cfg);
                                            governor_warmup_until = now + Duration::from_secs(3);
                                            let msg = "Paused motion smoothing automatically to eliminate frame drops.".to_string();
                                            log_line(&mut log_file, &format!("governor: {msg} (drops={delta_drops})"));
                                            let _ = app_clone.emit("mpv://enhancer-warning", msg);
                                        } else if cur_cfg.upscaler != "off" && !governor_warned_upscaler {
                                            governor_warned_upscaler = true;
                                            let mut next_cfg = cur_cfg.clone();
                                            next_cfg.upscaler = "off".into();
                                            next_cfg.deband = false;
                                            let _ = apply_enhancer_to_mpv(
                                                &api,
                                                ctx,
                                                &shaders_dir,
                                                &adapter_name,
                                                adapter_is_rtx,
                                                Some(cur_cfg),
                                                &next_cfg,
                                            );
                                            last_applied_enhancer = Some(next_cfg.clone());
                                            requested_enhancer = Some(next_cfg);
                                            governor_warmup_until = now + Duration::from_secs(3);
                                            let msg = "Stepped down GPU shader load automatically to keep playback smooth.".to_string();
                                            log_line(&mut log_file, &format!("governor: {msg} (drops={delta_drops})"));
                                            let _ = app_clone.emit("mpv://enhancer-warning", msg);
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        governor_window_start = std::time::Instant::now();
                        governor_window_drops = frame_drops;
                    }

                    let (active_upscaler, active_motion_mode) = match last_applied_enhancer.as_ref() {
                        Some(cfg) if cfg.enabled => (cfg.upscaler.clone(), cfg.motion_mode.clone()),
                        _ => ("off".to_string(), "off".to_string()),
                    };

                    let _ = app_clone.emit(
                        "mpv://state",
                        MpvStatePayload {
                            active: true,
                            paused,
                            buffering,
                            time,
                            duration,
                            buffered_ahead,
                            video_width,
                            video_height,
                            source_fps,
                            display_fps,
                            hwdec,
                            gpu_name: adapter_name.clone(),
                            frame_drops,
                            active_upscaler,
                            active_motion_mode,
                            tracks: tracks_cache.clone(),
                        },
                    );
                }
            }
        });

        match ready_rx.recv_timeout(Duration::from_secs(15)) {
            Ok(Ok(())) => {}
            Ok(Err(e)) => return Err(e),
            Err(_) => {
                aborted.store(true, Ordering::Release);
                return Err("mpv initialization timed out".to_string());
            }
        }

        let mut guard = state.inner.lock().map_err(|_| "MpvState lock error".to_string())?;
        if let Some(ctrl) = guard.as_ref() {
            if ctrl.alive.load(Ordering::Acquire) {
                return Ok(ctrl.tx.clone());
            }
        }
        *guard = Some(MpvController { tx: tx.clone(), alive });
        Ok(tx)
    }
}

pub fn sync_window_resize(_state: &MpvState, _window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    win_host::sync_surface();
}

pub fn stop_on_exit(app: &AppHandle, state: &MpvState) {
    let tx_opt = if let Ok(mut guard) = state.inner.lock() {
        guard.take().filter(|c| c.alive.load(Ordering::Acquire)).map(|c| c.tx)
    } else {
        None
    };
    if let Some(tx) = tx_opt {
        let (ack_tx, ack_rx) = mpsc::sync_channel(1);
        if tx.send(MpvCmd::Shutdown(ack_tx)).is_ok() {
            let _ = ack_rx.recv_timeout(Duration::from_millis(600));
        }
    }
    #[cfg(target_os = "windows")]
    win_host::destroy_surface(app);
}

#[tauri::command]
pub fn mpv_is_available(app: AppHandle) -> bool {
    resolve_libmpv_path(&app).is_some()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvGpuInfo {
    pub name: String,
    pub is_rtx: bool,
    pub has_rife: bool,
}

/// Reports the discrete adapter mpv will use and whether VapourSynth + RIFE is detected.
#[tauri::command]
pub fn mpv_gpu_info() -> MpvGpuInfo {
    let has_rife = detect_rife_installed();
    #[cfg(target_os = "windows")]
    {
        if let Some((name, vendor)) = win_host::preferred_adapter() {
            return MpvGpuInfo {
                is_rtx: win_host::is_rtx_adapter(&name, vendor),
                name,
                has_rife,
            };
        }
    }
    MpvGpuInfo {
        name: String::new(),
        is_rtx: false,
        has_rife,
    }
}

#[tauri::command]
pub async fn mpv_load(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, MpvState>,
    url: String,
    start_at: Option<f64>,
    volume: Option<f64>,
    muted: Option<bool>,
    rate: Option<f64>,
    enhancer: Option<MpvEnhancerConfig>,
    disable_governor: Option<bool>,
) -> Result<bool, String> {
    let session_id = CURRENT_LOAD_SESSION.fetch_add(1, Ordering::AcqRel) + 1;
    let mut tx = ensure_controller(&state, &app, &window)?;
    let cmd = MpvCmd::Load {
        session_id,
        url: url.clone(),
        start_at: start_at.unwrap_or(0.0),
        volume: volume.unwrap_or(1.0),
        muted: muted.unwrap_or(false),
        rate: rate.unwrap_or(1.0),
        enhancer: enhancer.clone().unwrap_or_default(),
        disable_governor: disable_governor.unwrap_or(false),
    };
    if tx.send(cmd).is_err() {
        if let Ok(mut guard) = state.inner.lock() {
            *guard = None;
        }
        tx = ensure_controller(&state, &app, &window)?;
        tx.send(MpvCmd::Load {
            session_id,
            url,
            start_at: start_at.unwrap_or(0.0),
            volume: volume.unwrap_or(1.0),
            muted: muted.unwrap_or(false),
            rate: rate.unwrap_or(1.0),
            enhancer: enhancer.unwrap_or_default(),
            disable_governor: disable_governor.unwrap_or(false),
        })
        .map_err(|_| "Mpv thread disconnected".to_string())?;
    }
    Ok(true)
}

#[tauri::command]
pub fn mpv_set_paused(state: tauri::State<MpvState>, paused: bool) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetPaused(paused));
        }
    }
}

#[tauri::command]
pub fn mpv_seek(state: tauri::State<MpvState>, time_sec: f64) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::Seek(time_sec));
        }
    }
}

#[tauri::command]
pub fn mpv_set_volume(state: tauri::State<MpvState>, volume: f64) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetVolume(volume));
        }
    }
}

#[tauri::command]
pub fn mpv_set_muted(state: tauri::State<MpvState>, muted: bool) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetMuted(muted));
        }
    }
}

#[tauri::command]
pub fn mpv_set_rate(state: tauri::State<MpvState>, rate: f64) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetRate(rate));
        }
    }
}

#[tauri::command]
pub fn mpv_set_audio_track(state: tauri::State<MpvState>, track_id: i64) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetAudioTrack(track_id));
        }
    }
}

#[tauri::command]
pub fn mpv_set_video_track(state: tauri::State<MpvState>, vid: String) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::SetVideoTrack(vid));
        }
    }
}

#[tauri::command]
pub fn mpv_apply_enhancer(state: tauri::State<MpvState>, enhancer: MpvEnhancerConfig) {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::ApplyEnhancer(enhancer));
        }
    }
}

#[tauri::command]
pub fn mpv_stop(app: AppHandle, state: tauri::State<MpvState>) {
    // Keep the libmpv controller alive between titles for instant shader reuse; only stop active playback and hide surface.
    let latest = CURRENT_LOAD_SESSION.load(Ordering::Acquire);
    if let Ok(guard) = state.inner.lock() {
        if let Some(ctrl) = guard.as_ref() {
            let _ = ctrl.tx.send(MpvCmd::Stop { session_id: Some(latest) });
        }
    }
    #[cfg(target_os = "windows")]
    if CURRENT_LOAD_SESSION.load(Ordering::Acquire) == latest {
        win_host::request_active(&app, false);
    }
}

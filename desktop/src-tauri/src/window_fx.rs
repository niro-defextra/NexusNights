use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, Position, Size, WebviewWindow};

const DEFAULT_WIDTH: f64 = 1340.0;
const DEFAULT_HEIGHT: f64 = 840.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedWindowState {
    x: i32,
    y: i32,
    width: f64,
    height: f64,
    maximized: bool,
}

pub struct WindowFxState {
    mini_active: Mutex<bool>,
    saved_bounds: Mutex<Option<(LogicalSize<f64>, LogicalPosition<f64>)>>,
    saved_maximized: Mutex<bool>,
    pre_fullscreen: Mutex<Option<(Option<(LogicalSize<f64>, LogicalPosition<f64>)>, bool)>>,
    wake_lock_enabled: Mutex<bool>,
    minimize_to_tray: Mutex<bool>,
}

impl Default for WindowFxState {
    fn default() -> Self {
        Self {
            mini_active: Mutex::new(false),
            saved_bounds: Mutex::new(None),
            saved_maximized: Mutex::new(false),
            pre_fullscreen: Mutex::new(None),
            wake_lock_enabled: Mutex::new(true),
            minimize_to_tray: Mutex::new(true),
        }
    }
}

impl WindowFxState {
    pub fn set_preferences(&self, wake_lock_enabled: bool, minimize_to_tray: bool) {
        if let Ok(mut w) = self.wake_lock_enabled.lock() {
            *w = wake_lock_enabled;
        }
        if let Ok(mut m) = self.minimize_to_tray.lock() {
            *m = minimize_to_tray;
        }
        if !wake_lock_enabled {
            set_wake_lock(false);
        }
    }

    pub fn is_wake_lock_allowed(&self) -> bool {
        self.wake_lock_enabled.lock().map(|g| *g).unwrap_or(true)
    }

    pub fn should_minimize_to_tray(&self) -> bool {
        self.minimize_to_tray.lock().map(|g| *g).unwrap_or(true)
    }

    pub fn is_mini_active(&self) -> bool {
        self.mini_active.lock().map(|g| *g).unwrap_or(false)
    }

    /// Remember the normal window geometry before the player goes fullscreen.
    /// Mini-player can be enabled straight from fullscreen (tray hotkey), and
    /// fullscreen itself does not expose the previous bounds afterwards.
    pub fn capture_pre_fullscreen(&self, window: &WebviewWindow) {
        if window.is_fullscreen().unwrap_or(false) {
            return;
        }
        let maximized = window.is_maximized().unwrap_or(false);
        let bounds = if maximized {
            None
        } else {
            window
                .inner_size()
                .ok()
                .zip(window.outer_position().ok())
                .and_then(|(size, pos)| {
                    window.scale_factor().ok().map(|scale| {
                        (
                            size.to_logical::<f64>(scale),
                            pos.to_logical::<f64>(scale),
                        )
                    })
                })
        };
        if let Ok(mut pre) = self.pre_fullscreen.lock() {
            *pre = Some((bounds, maximized));
        }
    }
}

pub fn apply_windows_chrome(window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_ROUND,
        };


        if let Ok(raw) = window.hwnd() {
            let hwnd = HWND(raw.0 as _);
            unsafe {
                let dark: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    &dark as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
                let round = DWMWCP_ROUND.0;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &round as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }
}

pub fn set_wake_lock(enabled: bool) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Power::{
            SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
        };
        unsafe {
            if enabled {
                SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
            } else {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

pub fn toggle_mini_player(window: &WebviewWindow, state: &WindowFxState, enabled: bool) -> bool {
    let Ok(mut active) = state.mini_active.lock() else {
        return false;
    };
    if *active == enabled {
        return enabled;
    }

    if enabled {
        let was_fullscreen = window.is_fullscreen().unwrap_or(false);
        let _ = window.set_fullscreen(false);
        if was_fullscreen {
            // Restore exactly what the window looked like before fullscreen.
            // `set_window_fullscreen` captures this on the way in; if it is
            // missing, maximizing beats leaving a near-fullscreen float.
            let pre = state.pre_fullscreen.lock().ok().and_then(|mut g| g.take());
            if let Some((bounds, maximized)) = pre {
                if let Ok(mut m) = state.saved_maximized.lock() {
                    *m = maximized;
                }
                if let Ok(mut saved) = state.saved_bounds.lock() {
                    *saved = bounds;
                }
            } else {
                if let Ok(mut m) = state.saved_maximized.lock() {
                    *m = true;
                }
                if let Ok(mut saved) = state.saved_bounds.lock() {
                    *saved = None;
                }
            }
        } else {
            let maximized = window.is_maximized().unwrap_or(false);
            if let Ok(mut m) = state.saved_maximized.lock() {
                *m = maximized;
            }
            if maximized {
                if let Ok(mut saved) = state.saved_bounds.lock() {
                    *saved = None;
                }
            } else if let (Ok(size), Ok(pos), Ok(scale)) = (
                window.inner_size(),
                window.outer_position(),
                window.scale_factor(),
            ) {
                let logical_size = size.to_logical::<f64>(scale);
                let logical_pos = pos.to_logical::<f64>(scale);
                if let Ok(mut saved) = state.saved_bounds.lock() {
                    *saved = Some((logical_size, logical_pos));
                }
            }
        }
        let _ = window.unmaximize();
        let _ = window.set_size(Size::Logical(LogicalSize::new(460.0, 270.0)));
        let _ = window.set_always_on_top(true);
        *active = true;
        true
    } else {
        let _ = window.set_always_on_top(false);
        let maximize = state
            .saved_maximized
            .lock()
            .map(|g| *g)
            .unwrap_or(false);
        let saved = state.saved_bounds.lock().ok().and_then(|mut g| g.take());
        if maximize {
            let _ = window.maximize();
        } else if let Some((size, pos)) = saved {
            let _ = window.set_size(Size::Logical(size));
            let _ = window.set_position(Position::Logical(pos));
        } else {
            let _ = window.set_size(Size::Logical(LogicalSize::new(1340.0, 840.0)));
            let _ = window.center();
        }
        *active = false;
        false
    }
}

fn window_state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window-state.json"))
}

fn position_visible_on_any_monitor(window: &WebviewWindow, x: i32, y: i32, w_px: i32, h_px: i32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        return false;
    };
    if monitors.is_empty() {
        return false;
    }
    let min_overlap = 100;
    monitors.iter().any(|m| {
        let mp = m.position();
        let ms = m.size();
        let right = mp.x + ms.width as i32;
        let bottom = mp.y + ms.height as i32;
        let win_right = x + w_px.max(200);
        let win_bottom = y + h_px.max(150);
        win_right > mp.x + min_overlap
            && x < right - min_overlap
            && win_bottom > mp.y + min_overlap
            && y < bottom - min_overlap
    })
}

pub fn restore_window_state(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Some(path) = window_state_path(app) else {
        let _ = window.center();
        return;
    };
    let Ok(bytes) = std::fs::read(&path) else {
        let _ = window.center();
        return;
    };
    let Ok(saved) = serde_json::from_slice::<SavedWindowState>(&bytes) else {
        let _ = window.center();
        return;
    };

    let w = saved.width.clamp(420.0, 7680.0);
    let h = saved.height.clamp(260.0, 4320.0);
    // Estimate physical size for visibility check using current scale, then move to
    // the target monitor FIRST so `set_size` uses the destination monitor's DPI scale factor.
    let initial_scale = window.scale_factor().unwrap_or(1.0);
    let est_w_px = (w * initial_scale) as i32;
    let est_h_px = (h * initial_scale) as i32;
    if position_visible_on_any_monitor(&window, saved.x, saved.y, est_w_px, est_h_px) {
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(saved.x, saved.y)));
        let _ = window.set_size(Size::Logical(LogicalSize::new(w, h)));
    } else {
        let _ = window.set_size(Size::Logical(LogicalSize::new(w, h)));
        let _ = window.center();
    }

    if saved.maximized {
        let _ = window.maximize();
    }
}

pub fn save_window_state(app: &AppHandle, state: &WindowFxState) {
    if state.is_mini_active() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_fullscreen().unwrap_or(false)
        || window.is_minimized().unwrap_or(false)
        || !window.is_visible().unwrap_or(true)
    {
        return;
    }
    let Some(path) = window_state_path(app) else {
        return;
    };

    let prev = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<SavedWindowState>(&b).ok());

    let maximized = window.is_maximized().unwrap_or(false);
    let saved = if maximized {
        SavedWindowState {
            x: prev.as_ref().map(|p| p.x).unwrap_or(100),
            y: prev.as_ref().map(|p| p.y).unwrap_or(100),
            width: prev.as_ref().map(|p| p.width).unwrap_or(DEFAULT_WIDTH),
            height: prev.as_ref().map(|p| p.height).unwrap_or(DEFAULT_HEIGHT),
            maximized: true,
        }
    } else {
        let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        let scale = window.scale_factor().unwrap_or(1.0);
        let width = (size.width as f64 / scale).round();
        let height = (size.height as f64 / scale).round();
        if width < 420.0 || height < 260.0 || pos.x < -10000 || pos.y < -10000 {
            return;
        }
        SavedWindowState {
            x: pos.x,
            y: pos.y,
            width,
            height,
            maximized: false,
        }
    };

    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(&saved) {
        let _ = std::fs::write(path, bytes);
    }
}

pub fn reset_window_state(app: &AppHandle, state: &WindowFxState) {
    if let Some(path) = window_state_path(app) {
        let _ = std::fs::remove_file(path);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_fullscreen(false);
        let _ = window.set_always_on_top(false);
        let _ = window.unmaximize();
        if let Ok(mut active) = state.mini_active.lock() {
            *active = false;
        }
        let _ = window.set_size(Size::Logical(LogicalSize::new(DEFAULT_WIDTH, DEFAULT_HEIGHT)));
        let _ = window.center();
    }
}

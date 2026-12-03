use std::sync::Mutex;
use tauri::{LogicalPosition, LogicalSize, Position, Size, WebviewWindow};

pub struct WindowFxState {
    mini_active: Mutex<bool>,
    saved_bounds: Mutex<Option<(LogicalSize<f64>, LogicalPosition<f64>)>>,
    wake_lock_enabled: Mutex<bool>,
    minimize_to_tray: Mutex<bool>,
}

impl Default for WindowFxState {
    fn default() -> Self {
        Self {
            mini_active: Mutex::new(false),
            saved_bounds: Mutex::new(None),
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
}

pub fn apply_windows_chrome(window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_ROUND,
        };

        let _ = window_vibrancy::apply_mica(window, Some(true));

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
        if let (Ok(size), Ok(pos), Ok(scale)) = (
            window.outer_size(),
            window.outer_position(),
            window.scale_factor(),
        ) {
            let logical_size = size.to_logical::<f64>(scale);
            let logical_pos = pos.to_logical::<f64>(scale);
            if let Ok(mut saved) = state.saved_bounds.lock() {
                *saved = Some((logical_size, logical_pos));
            }
        }
        let _ = window.unmaximize();
        let _ = window.set_size(Size::Logical(LogicalSize::new(460.0, 270.0)));
        let _ = window.set_always_on_top(true);
        *active = true;
        true
    } else {
        let _ = window.set_always_on_top(false);
        if let Ok(mut saved) = state.saved_bounds.lock() {
            if let Some((size, pos)) = saved.take() {
                let _ = window.set_size(Size::Logical(size));
                let _ = window.set_position(Position::Logical(pos));
            } else {
                let _ = window.set_size(Size::Logical(LogicalSize::new(1340.0, 840.0)));
            }
        }
        *active = false;
        false
    }
}

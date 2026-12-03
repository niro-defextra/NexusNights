mod discord_rpc;
mod sidecar;
mod tray;
mod window_fx;

use discord_rpc::{DiscordPresencePayload, DiscordRpcState};
use sidecar::SidecarState;
use std::process::Command;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;
use window_fx::{apply_windows_chrome, set_wake_lock as apply_wake_lock, toggle_mini_player, WindowFxState};

#[tauri::command]
fn get_engine_port(sidecar: State<SidecarState>) -> u16 {
    sidecar.port()
}

#[tauri::command]
fn window_start_dragging(window: WebviewWindow) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn window_minimize(window: WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_toggle_maximize(window: WebviewWindow) -> bool {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}

#[tauri::command]
fn window_is_maximized(window: WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn window_close(
    app: AppHandle,
    window: WebviewWindow,
    fx: State<WindowFxState>,
    minimize_to_tray: Option<bool>,
) {
    if minimize_to_tray.unwrap_or_else(|| fx.should_minimize_to_tray()) {
        let _ = window.hide();
    } else {
        app.state::<SidecarState>().stop();
        app.exit(0);
    }
}

#[tauri::command]
fn set_mini_player(window: WebviewWindow, fx: State<WindowFxState>, enabled: bool) -> bool {
    toggle_mini_player(&window, &fx, enabled)
}

#[tauri::command]
fn set_wake_lock(fx: State<WindowFxState>, enabled: bool) {
    apply_wake_lock(enabled && fx.is_wake_lock_allowed());
}

#[tauri::command]
fn sync_desktop_preferences(
    rpc: State<DiscordRpcState>,
    fx: State<WindowFxState>,
    discord_enabled: bool,
    discord_privacy: bool,
    wake_lock_enabled: bool,
    minimize_to_tray: bool,
) {
    rpc.set_preferences(discord_enabled, discord_privacy);
    fx.set_preferences(wake_lock_enabled, minimize_to_tray);
}

#[tauri::command]
fn update_discord_presence(rpc: State<DiscordRpcState>, payload: DiscordPresencePayload) {
    rpc.update(payload);
}

#[tauri::command]
fn clear_discord_presence(rpc: State<DiscordRpcState>) {
    rpc.clear();
}

#[tauri::command]
fn set_discord_enabled(rpc: State<DiscordRpcState>, enabled: bool) {
    rpc.set_enabled(enabled);
}

#[tauri::command]
fn launch_external_player(url: String, title: Option<String>, player_path: Option<String>) -> bool {
    let exe = player_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mpv".to_string());

    let mut cmd = Command::new(&exe);
    if exe.to_lowercase().contains("mpv") {
        if let Some(t) = title {
            cmd.arg(format!("--force-media-title={}", t));
        }
    }
    cmd.arg(&url);
    cmd.spawn().is_ok()
}

#[tauri::command]
fn pick_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

fn route_deep_link(window: &WebviewWindow, raw_url: &str) {
    // nexusnights://watch/streaming-movie-123  or  nexusnights://movie/603  or  nexusnights://settings
    let trimmed = raw_url.trim();
    if let Some(rest) = trimmed.strip_prefix("nexusnights://") {
        let clean = rest.trim_start_matches('/');
        if !clean.is_empty() {
            let escaped = serde_json::to_string(&format!("#/{}", clean)).unwrap_or_else(|_| "\"#/\"".into());
            let _ = window.eval(&format!("window.location.hash = {};", escaped));
        }
    }
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SidecarState::default())
        .manage(DiscordRpcState::default())
        .manage(WindowFxState::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                if let Some(link) = argv.iter().find(|a| a.starts_with("nexusnights://")) {
                    route_deep_link(&w, link);
                } else {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let handle = app.handle();
            app.state::<SidecarState>().start_if_needed(handle);

            if let Some(window) = app.get_webview_window("main") {
                apply_windows_chrome(&window);
            }

            let _ = tray::setup_tray(handle);

            let app_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                if let Some(url) = event.urls().first() {
                    if let Some(w) = app_handle.get_webview_window("main") {
                        route_deep_link(&w, url.as_str());
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.app_handle().state::<SidecarState>().stop();
                apply_wake_lock(false);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_port,
            window_start_dragging,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            set_mini_player,
            set_wake_lock,
            sync_desktop_preferences,
            update_discord_presence,
            clear_discord_presence,
            set_discord_enabled,
            launch_external_player,
            pick_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running NexusNights Desktop");
}

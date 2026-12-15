mod discord_rpc;
mod mpv_player;
mod sidecar;
mod tray;
mod window_fx;

use discord_rpc::{DiscordPresencePayload, DiscordRpcState};
use sidecar::SidecarState;
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use window_fx::{
    apply_windows_chrome, reset_window_state, restore_window_state, save_window_state,
    set_wake_lock as apply_wake_lock, toggle_mini_player, WindowFxState,
};

#[tauri::command]
fn get_engine_port(sidecar: State<SidecarState>) -> u16 {
    sidecar.port()
}

#[tauri::command]
fn restart_engine(app: AppHandle, sidecar: State<SidecarState>) -> u16 {
    sidecar.stop();
    sidecar.start_if_needed(&app);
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

/// Native fullscreen for the libmpv player. WebView2's DOM fullscreen is flaky
/// with the separate mpv surface window; the top-level window owns fullscreen so
/// the surface stays pinned to the client area while entering/exiting.
#[tauri::command]
fn set_window_fullscreen(window: WebviewWindow, fx: State<WindowFxState>, fullscreen: bool) -> bool {
    if fullscreen {
        fx.capture_pre_fullscreen(&window);
    }
    let _ = window.set_fullscreen(fullscreen);
    window.is_fullscreen().unwrap_or(fullscreen)
}

#[tauri::command]
fn window_close(
    app: AppHandle,
    window: WebviewWindow,
    fx: State<WindowFxState>,
    minimize_to_tray: Option<bool>,
) {
    save_window_state(&app, &fx);
    if minimize_to_tray.unwrap_or_else(|| fx.should_minimize_to_tray()) {
        let _ = window.hide();
    } else {
        mpv_player::stop_on_exit(&app, &app.state::<mpv_player::MpvState>());
        app.state::<SidecarState>().stop();
        apply_wake_lock(false);
        app.state::<DiscordRpcState>().clear();
        app.exit(0);
    }
}

#[tauri::command]
fn reset_window(app: AppHandle, fx: State<WindowFxState>) {
    reset_window_state(&app, &fx);
    let _ = app.emit("window://mini-player", false);
}

#[tauri::command]
fn set_mini_player(
    app: AppHandle,
    window: WebviewWindow,
    fx: State<WindowFxState>,
    enabled: bool,
) -> bool {
    let active = toggle_mini_player(&window, &fx, enabled);
    let _ = app.emit("window://mini-player", active);
    active
}

#[tauri::command]
fn get_mini_player(fx: State<WindowFxState>) -> bool {
    fx.is_mini_active()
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
fn launch_external_player(
    url: String,
    title: Option<String>,
    player_path: Option<String>,
    enhancer_enabled: Option<bool>,
    mpv_rtx_vsr: Option<bool>,
    mpv_interpolation: Option<bool>,
    mpv_deband: Option<bool>,
) -> bool {
    let exe = player_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mpv".to_string());

    let mut cmd = Command::new(&exe);
    if exe.to_lowercase().contains("mpv") {
        if let Some(t) = title {
            cmd.arg(format!("--force-media-title={}", t));
        }
        if enhancer_enabled.unwrap_or(false) {
            cmd.arg("--hwdec=d3d11va");
            if mpv_rtx_vsr.unwrap_or(false) {
                cmd.arg("--gpu-api=d3d11");
                cmd.arg("--vf=d3d11vpp=scale=2:scaling-mode=nvidia");
            }
            if mpv_interpolation.unwrap_or(false) {
                cmd.arg("--video-sync=display-resample");
                cmd.arg("--interpolation=yes");
                cmd.arg("--tscale=oversample");
            }
            if mpv_deband.unwrap_or(false) {
                cmd.arg("--deband=yes");
            }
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

#[tauri::command]
fn open_windows_graphics_settings() -> bool {
    #[cfg(target_os = "windows")]
    {
        return Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:display-advancedgraphics"])
            .spawn()
            .is_ok();
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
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
        .manage(mpv_player::MpvState::default())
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
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let handle = app.handle();
            app.state::<SidecarState>().start_if_needed(handle);

            restore_window_state(handle);
            if let Some(window) = app.get_webview_window("main") {
                apply_windows_chrome(&window);
            }

            // Global Windows hardware media keys (work even while window is unfocused)
            for (shortcut, event_name) in [
                ("MediaPlayPause", "media://play-pause"),
                ("MediaNextTrack", "media://next"),
                ("MediaPrevTrack", "media://prev"),
            ] {
                let h = handle.clone();
                let ev = event_name.to_string();
                let _ = handle.global_shortcut().on_shortcut(shortcut, move |_app, _s, state| {
                    if state.state == ShortcutState::Pressed {
                        let _ = h.emit(&ev, ());
                    }
                });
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
            match event {
                tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::Moved(_)
                | tauri::WindowEvent::Focused(true)
                | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                    if let Some(wv) = window.app_handle().get_webview_window(window.label()) {
                        mpv_player::sync_window_resize(
                            &window.app_handle().state::<mpv_player::MpvState>(),
                            &wv,
                        );
                    }
                }
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    let app = window.app_handle();
                    let fx = app.state::<WindowFxState>();
                    save_window_state(app, &fx);
                    if fx.should_minimize_to_tray() {
                        api.prevent_close();
                        if let Some(wv) = app.get_webview_window(window.label()) {
                            let _ = wv.hide();
                        }
                    } else {
                        mpv_player::stop_on_exit(app, &app.state::<mpv_player::MpvState>());
                        app.state::<SidecarState>().stop();
                        apply_wake_lock(false);
                        app.state::<DiscordRpcState>().clear();
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_port,
            restart_engine,
            window_start_dragging,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            set_window_fullscreen,
            window_close,
            reset_window,
            set_mini_player,
            get_mini_player,
            set_wake_lock,
            sync_desktop_preferences,
            update_discord_presence,
            clear_discord_presence,
            set_discord_enabled,
            launch_external_player,
            pick_folder,
            open_windows_graphics_settings,
            mpv_player::mpv_is_available,
            mpv_player::mpv_gpu_info,
            mpv_player::mpv_load,
            mpv_player::mpv_set_paused,
            mpv_player::mpv_seek,
            mpv_player::mpv_set_volume,
            mpv_player::mpv_set_muted,
            mpv_player::mpv_set_rate,
            mpv_player::mpv_set_audio_track,
            mpv_player::mpv_set_video_track,
            mpv_player::mpv_apply_enhancer,
            mpv_player::mpv_stop
        ])
        .run(tauri::generate_context!())
        .expect("error while running NexusNights Desktop");
}

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};

use crate::discord_rpc::DiscordRpcState;
use crate::mpv_player::{self, MpvState};
use crate::sidecar::SidecarState;
use crate::window_fx::{save_window_state, set_wake_lock, toggle_mini_player, WindowFxState};

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_i = MenuItem::with_id(app, "show", "Open NexusNights", true, None::<&str>)?;
    let mini_i = MenuItem::with_id(app, "mini", "Toggle Mini Player", true, None::<&str>)?;
    let settings_i = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit_i = MenuItem::with_id(app, "quit", "Quit NexusNights", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_i, &mini_i, &settings_i, &quit_i])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("NexusNights — Solo Cinema")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
            "mini" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let fx = app.state::<WindowFxState>();
                    let next = !fx.is_mini_active();
                    let _ = toggle_mini_player(&w, &fx, next);
                    let _ = app.emit("window://mini-player", next);
                }
            }
            "settings" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                    let _ = w.eval("window.location.hash = '#/settings';");
                }
            }
            "quit" => {
                save_window_state(app, &app.state::<WindowFxState>());
                mpv_player::stop_on_exit(app, &app.state::<MpvState>());
                app.state::<SidecarState>().stop();
                set_wake_lock(false);
                app.state::<DiscordRpcState>().clear();
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

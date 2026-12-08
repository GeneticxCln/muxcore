use std::net::TcpStream;
use std::process::Command;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

fn ensure_addon_running() {
    if TcpStream::connect_timeout(
        &"127.0.0.1:7000".parse().unwrap(),
        Duration::from_millis(350),
    )
    .is_ok()
    {
        return;
    }

    // Best-effort auto-start of the local user systemd service if stopped
    let _ = Command::new("systemctl")
        .args(["--user", "start", "stremio-doc-addon.service"])
        .status();

    for _ in 0..16 {
        if TcpStream::connect_timeout(
            &"127.0.0.1:7000".parse().unwrap(),
            Duration::from_millis(250),
        )
        .is_ok()
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_addon_running();

    tauri::Builder::default()
        .setup(|app| {
            let show_i = MenuItem::with_id(app, "show", "Open Control Center", true, None::<&str>)?;
            let restart_i = MenuItem::with_id(app, "restart_svc", "Restart Addon Service", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &restart_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Doc M3U IPTV — Control Center")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "restart_svc" => {
                        let _ = Command::new("systemctl")
                            .args(["--user", "restart", "stremio-doc-addon.service"])
                            .spawn();
                    }
                    "quit" => {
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
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Doc IPTV Control Center");
}

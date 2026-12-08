use std::net::{SocketAddr, TcpStream};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, RunEvent,
};

static STOPPED_ONCE: AtomicBool = AtomicBool::new(false);

fn configured_port() -> u16 {
    std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|&p| p >= 1)
        .unwrap_or(7000)
}

fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn wait_for_port(port: u16) {
    for _ in 0..32 {
        if port_open(port) {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn start_backend_services() {
    let port = configured_port();
    if !port_open(port) {
        let _ = Command::new("systemctl")
            .args(["--user", "start", "stremio-doc-addon.service"])
            .status();
        wait_for_port(port);
    }
}

fn stop_backend_services() {
    if STOPPED_ONCE.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = Command::new("systemctl")
        .args([
            "--user",
            "stop",
            "stremio-doc-addon.service",
            "stremio-doc-proxy.service",
            "stremio-doc-tunnel.service",
        ])
        .status();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Server starts ONLY when the user opens the Control Center app
    start_backend_services();

    let app = tauri::Builder::default()
        .setup(|app| {
            let show_i = MenuItem::with_id(app, "show", "Open Control Center", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "Hide to Tray (Keep Running)", true, None::<&str>)?;
            let restart_i = MenuItem::with_id(app, "restart_svc", "Restart Server", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit & Stop Server", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &hide_i, &restart_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Doc M3U IPTV — Control Center")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "restart_svc" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let _ = Command::new("systemctl")
                                .args(["--user", "restart", "stremio-doc-addon.service"])
                                .status();
                            wait_for_port(configured_port());
                            if let Some(window) = app_handle.get_webview_window("main") {
                                let _ = window.eval("window.location.reload()");
                            }
                        });
                    }
                    "quit" => {
                        stop_backend_services();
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
                            let _ = window.unminimize();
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
        .build(tauri::generate_context!())
        .expect("error while building Doc IPTV Control Center");

    app.run(|_app_handle, event| {
        if let RunEvent::Exit = event {
            stop_backend_services();
        }
    });
}

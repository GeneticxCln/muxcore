use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    LogicalSize, Manager, RunEvent, Size, WindowEvent,
};

static STOPPED_ONCE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DesktopState {
    width: u32,
    height: u32,
    close_to_tray: bool,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            width: 1440,
            height: 920,
            close_to_tray: false,
        }
    }
}

fn config_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.trim().is_empty() {
            return PathBuf::from(xdg).join("doc-iptv-control-center");
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home)
        .join(".config")
        .join("doc-iptv-control-center")
}

fn state_file_path() -> PathBuf {
    config_dir().join("state.json")
}

fn instance_sock_path() -> PathBuf {
    let runtime_dir = std::env::var("XDG_RUNTIME_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(config_dir);
    runtime_dir.join("doc-iptv-control-center.sock")
}

fn load_desktop_state() -> DesktopState {
    let path = state_file_path();
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DesktopState>(&s).ok())
        .map(|mut st| {
            st.width = st.width.clamp(1024, 3840);
            st.height = st.height.clamp(680, 2160);
            st
        })
        .unwrap_or_default()
}

fn save_desktop_state(state: &DesktopState) {
    let path = state_file_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = fs::write(path, json);
    }
}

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

fn wait_for_port(port: u16, attempts: u32) -> bool {
    for _ in 0..attempts {
        if port_open(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    port_open(port)
}

fn start_backend_async(port: u16) -> Result<(), String> {
    if port_open(port) {
        return Ok(());
    }
    let output = Command::new("systemctl")
        .args(["--user", "start", "stremio-doc-addon.service"])
        .output();
    match output {
        Ok(out) if !out.status.success() => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            if wait_for_port(port, 8) {
                return Ok(());
            }
            return Err(if err.is_empty() {
                "systemctl --user start stremio-doc-addon.service failed".to_string()
            } else {
                err
            });
        }
        Err(e) => {
            if wait_for_port(port, 8) {
                return Ok(());
            }
            return Err(format!("Could not invoke systemctl: {}", e));
        }
        Ok(_) => {}
    }

    if wait_for_port(port, 48) {
        Ok(())
    } else {
        Err(format!(
            "Server did not start listening on 127.0.0.1:{} within 12s",
            port
        ))
    }
}

fn stop_backend_services() {
    if STOPPED_ONCE.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = fs::remove_file(instance_sock_path());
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

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn render_boot_splash_js(status_msg: &str, err_msg: Option<&str>, port: u16) -> String {
    let status_json = serde_json::to_string(status_msg).unwrap_or_else(|_| "\"Starting...\"".into());
    let err_json = serde_json::to_string(err_msg.unwrap_or("")).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(function() {{
          var statusText = {status_json};
          var errText = {err_json};
          document.documentElement.style.background = '#000';
          document.body.style.cssText = 'margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#000;color:#e4e4e7;font-family:system-ui,-apple-system,sans-serif;';
          document.body.innerHTML =
            '<div style="max-width:440px;width:90%;border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:28px;background:linear-gradient(180deg,#0c0d12,#06070a);text-align:center;box-shadow:0 24px 60px rgba(0,0,0,0.8)">' +
              '<div style="width:44px;height:44px;margin:0 auto 14px;border-radius:12px;border:1px solid rgba(56,189,248,0.35);background:rgba(56,189,248,0.12);display:flex;align-items:center;justify-content:center;color:#38bdf8;font-weight:700;font-size:18px;">D</div>' +
              '<div style="font-size:15px;font-weight:700;color:#f4f4f5;margin-bottom:6px;">Doc M3U IPTV Control Center</div>' +
              '<div style="font-size:12px;color:#a1a1aa;margin-bottom:14px;">' + statusText + '</div>' +
              (errText
                ? '<div style="font-size:11px;font-family:monospace;color:#fda4af;background:rgba(244,63,94,0.1);border:1px solid rgba(244,63,94,0.3);border-radius:10px;padding:10px;margin-bottom:16px;word-break:break-word;">' + errText + '</div>' +
                  '<button onclick="window.location.replace(\'http://127.0.0.1:{port}/\')" style="background:#38bdf8;color:#000;border:none;border-radius:8px;padding:8px 18px;font-size:12px;font-weight:700;cursor:pointer;">Retry Connection</button>'
                : '<div style="height:3px;width:100%;background:#18181b;border-radius:999px;overflow:hidden;"><div style="height:100%;width:45%;background:linear-gradient(90deg,#38bdf8,#10b981);border-radius:999px;"></div></div>') +
            '</div>';
        }})();"#
    )
}

/// Pure-Rust single-instance lock using a per-user Unix domain socket.
/// Returns `None` if an existing instance was signaled to come to front (caller should exit).
fn acquire_single_instance() -> Option<UnixListener> {
    let sock = instance_sock_path();
    if let Ok(mut stream) = UnixStream::connect(&sock) {
        let _ = stream.write_all(b"SHOW\n");
        let _ = stream.flush();
        return None;
    }
    let _ = fs::remove_file(&sock);
    if let Some(parent) = sock.parent() {
        let _ = fs::create_dir_all(parent);
    }
    UnixListener::bind(&sock).ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Enforce single instance so launching twice focuses the existing window instead of killing the backend
    let instance_listener = match acquire_single_instance() {
        Some(listener) => Some(listener),
        None => return,
    };

    let state = Arc::new(Mutex::new(load_desktop_state()));
    let port = configured_port();

    let state_for_setup = Arc::clone(&state);
    let state_for_win = Arc::clone(&state);
    let state_for_exit = Arc::clone(&state);

    let app = tauri::Builder::default()
        .setup(move |app| {
            // Apply persisted window geometry
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(st) = state_for_setup.lock() {
                    let _ = window.set_size(Size::Logical(LogicalSize::new(
                        st.width as f64,
                        st.height as f64,
                    )));
                }
                let _ = window.eval(&render_boot_splash_js(
                    &format!("Starting local IPTV gateway on 127.0.0.1:{}…", port),
                    None,
                    port,
                ));
            }

            // Start backend on background thread (non-blocking) and navigate dynamically to configured PORT
            let boot_handle = app.handle().clone();
            std::thread::spawn(move || {
                match start_backend_async(port) {
                    Ok(()) => {
                        if let Some(window) = boot_handle.get_webview_window("main") {
                            let nav = format!("window.location.replace('http://127.0.0.1:{}/');", port);
                            let _ = window.eval(&nav);
                        }
                    }
                    Err(err_msg) => {
                        if let Some(window) = boot_handle.get_webview_window("main") {
                            let _ = window.eval(&render_boot_splash_js(
                                "Could not reach the local Doc M3U IPTV backend.",
                                Some(&err_msg),
                                port,
                            ));
                        }
                    }
                }
            });

            // Listen for second-instance focus requests
            if let Some(listener) = instance_listener {
                let ipc_handle = app.handle().clone();
                std::thread::spawn(move || {
                    for conn in listener.incoming().flatten() {
                        let mut buf = [0u8; 32];
                        let mut s = conn;
                        if s.read(&mut buf).is_ok() {
                            focus_main_window(&ipc_handle);
                        }
                    }
                });
            }

            let close_to_tray_initial = state_for_setup
                .lock()
                .map(|s| s.close_to_tray)
                .unwrap_or(false);

            let show_i = MenuItem::with_id(app, "show", "Open Control Center", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "Hide to Tray (Keep Running)", true, None::<&str>)?;
            let close_tray_i = CheckMenuItem::with_id(
                app,
                "toggle_close_tray",
                "Close Window Hides to Tray",
                true,
                close_to_tray_initial,
                None::<&str>,
            )?;
            let restart_i = MenuItem::with_id(app, "restart_svc", "Restart Server", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit & Stop Server", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &hide_i, &close_tray_i, &restart_i, &quit_i])?;

            let tray_state = Arc::clone(&state_for_setup);
            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Doc M3U IPTV — Control Center")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => focus_main_window(app),
                    "hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "toggle_close_tray" => {
                        if let Ok(mut st) = tray_state.lock() {
                            st.close_to_tray = !st.close_to_tray;
                            save_desktop_state(&st);
                        }
                    }
                    "restart_svc" => {
                        let app_handle = app.clone();
                        std::thread::spawn(move || {
                            let _ = Command::new("systemctl")
                                .args(["--user", "restart", "stremio-doc-addon.service"])
                                .status();
                            if wait_for_port(port, 32) {
                                if let Some(window) = app_handle.get_webview_window("main") {
                                    let _ = window.eval(&format!(
                                        "window.location.replace('http://127.0.0.1:{}/');",
                                        port
                                    ));
                                }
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
                        focus_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(move |window, event| match event {
            WindowEvent::Resized(size) => {
                if size.width >= 1024 && size.height >= 680 {
                    if let Ok(mut st) = state_for_win.lock() {
                        st.width = size.width;
                        st.height = size.height;
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                let hide = state_for_win
                    .lock()
                    .map(|st| st.close_to_tray)
                    .unwrap_or(false);
                if hide {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Doc IPTV Control Center");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            if let Ok(st) = state_for_exit.lock() {
                save_desktop_state(&st);
            }
            stop_backend_services();
        }
    });
}

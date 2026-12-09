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
    LogicalSize, Manager, RunEvent, Size, Url, WindowEvent,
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

fn systemd_user_unit_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.trim().is_empty() {
            return PathBuf::from(xdg).join("systemd").join("user");
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    PathBuf::from(home)
        .join(".config")
        .join("systemd")
        .join("user")
}

fn unit_file(unit: &str) -> PathBuf {
    systemd_user_unit_dir().join(unit)
}

/// Reads `Environment="PORT=…"` from the unit rendered by `npm run services:install`, so the
/// desktop app probes the same port the installed service listens on (a custom PORT was ignored).
fn port_from_unit(unit: &str) -> Option<u16> {
    let text = fs::read_to_string(unit_file(unit)).ok()?;
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(raw) = trimmed.strip_prefix("Environment=") else {
            continue;
        };
        for token in raw.split_whitespace() {
            let token = token.trim_matches('"');
            if let Some(value) = token.strip_prefix("PORT=") {
                if let Ok(port) = value.trim_matches('"').parse::<u16>() {
                    if port >= 1 {
                        return Some(port);
                    }
                }
            }
        }
    }
    None
}

fn configured_port() -> u16 {
    std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|&p| p >= 1)
        .or_else(|| port_from_unit("stremio-doc-addon.service"))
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

/// Quitting stops the companion units too, so a relaunch has to bring back only the ones the user
/// explicitly enabled (never force-starting unconfigured proxy/tunnel units on local-only installs).
fn start_optional_services() {
    for unit in ["stremio-doc-proxy.service", "stremio-doc-tunnel.service"] {
        let enabled = Command::new("systemctl")
            .args(["--user", "is-enabled", "--quiet", unit])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !enabled {
            continue;
        }
        let _ = Command::new("systemctl")
            .args(["--user", "start", "--no-block", unit])
            .status();
    }
}

/// Exposes the compiled Tauri desktop binary version so the Control Center UI can detect
/// when the desktop shell itself is older than the backend server or latest GitHub Release.
#[tauri::command]
fn get_desktop_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Invoked by the boot splash "Retry Connection" button (see ui/public/boot.html).
/// Runs off the GTK main thread so the window never freezes while systemctl restarts.
#[tauri::command]
async fn restart_backend() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let port = configured_port();
        let _ = Command::new("systemctl")
            .args(["--user", "restart", "stremio-doc-addon.service"])
            .status();
        if wait_for_port(port, 48) {
            start_optional_services();
            Ok(())
        } else {
            Err(format!(
                "Server is still not listening on 127.0.0.1:{} after restart",
                port
            ))
        }
    })
    .await
    .map_err(|e| format!("Restart task failed: {}", e))?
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

fn navigate_to_backend(app: &tauri::AppHandle, port: u16) {
    if let Some(window) = app.get_webview_window("main") {
        let target = format!("http://127.0.0.1:{}/", port);
        if let Ok(url) = Url::parse(&target) {
            let _ = window.navigate(url);
        }
    }
}

enum InstanceLock {
    /// We are the primary instance (listener may be None if the socket could not be bound).
    Primary(Option<UnixListener>),
    /// An existing instance was signaled to come to front; caller should exit quietly.
    Secondary,
}

/// Pure-Rust single-instance lock using a per-user Unix domain socket.
/// A bind failure (unwritable runtime dir, over-long socket path, sandbox) must NOT silently
/// exit: we log it and still launch as the primary instance without focus-IPC.
fn acquire_single_instance() -> InstanceLock {
    let sock = instance_sock_path();
    if let Ok(mut stream) = UnixStream::connect(&sock) {
        let _ = stream.write_all(b"SHOW\n");
        let _ = stream.flush();
        return InstanceLock::Secondary;
    }
    let _ = fs::remove_file(&sock);
    if let Some(parent) = sock.parent() {
        let _ = fs::create_dir_all(parent);
    }
    match UnixListener::bind(&sock) {
        Ok(listener) => InstanceLock::Primary(Some(listener)),
        Err(err) => {
            eprintln!(
                "single-instance socket unavailable ({}): {} — continuing without second-launch focus",
                sock.display(),
                err
            );
            InstanceLock::Primary(None)
        }
    }
}

/// NVIDIA proprietary drivers < 555 lack Wayland explicit sync, causing WebKitGTK's
/// DMA-BUF renderer to paint blank/black frames. Only guard old NVIDIA drivers so
/// modern GPUs keep hardware-accelerated compositing.
#[cfg(target_os = "linux")]
fn nvidia_driver_predates_explicit_sync(version: Option<&str>) -> bool {
    version
        .and_then(|v| v.trim().split('.').next()?.parse::<u32>().ok())
        .is_some_and(|major| major < 555)
}

#[cfg(target_os = "linux")]
fn is_tiling_wm() -> bool {
    const TILERS: &[&str] = &[
        "hyprland", "sway", "swayfx", "i3", "i3wm", "river", "niri",
        "bspwm", "dwm", "dwl", "qtile", "awesome", "xmonad", "herbstluftwm",
    ];
    ["XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP", "DESKTOP_SESSION"]
        .iter()
        .filter_map(|var| std::env::var(var).ok())
        .any(|val| {
            val.split(':')
                .map(|seg| seg.trim().to_ascii_lowercase())
                .any(|seg| TILERS.contains(&seg.as_str()))
        })
}

#[cfg(target_os = "linux")]
fn apply_linux_webkit_workarounds() {
    if std::env::var_os("WAYLAND_DISPLAY").is_some()
        && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && nvidia_driver_predates_explicit_sync(
            fs::read_to_string("/sys/module/nvidia/version")
                .ok()
                .as_deref(),
        )
    {
        // SAFETY: invoked at process startup in `run()` before spawning threads or GTK init.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    apply_linux_webkit_workarounds();

    // Enforce single instance so launching twice focuses the existing window instead of killing the backend
    let instance_listener = match acquire_single_instance() {
        InstanceLock::Primary(listener) => listener,
        InstanceLock::Secondary => return,
    };

    let state = Arc::new(Mutex::new(load_desktop_state()));
    let tray_available = Arc::new(AtomicBool::new(false));
    let port = configured_port();

    let state_for_setup = Arc::clone(&state);
    let state_for_win = Arc::clone(&state);
    let state_for_exit = Arc::clone(&state);
    let tray_for_setup = Arc::clone(&tray_available);
    let tray_for_win = Arc::clone(&tray_available);

    let app = tauri::Builder::default()
        .setup(move |app| {
            // Apply persisted window geometry (bundled boot.html renders OLED splash immediately)
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(st) = state_for_setup.lock() {
                    let _ = window.set_size(Size::Logical(LogicalSize::new(
                        st.width as f64,
                        st.height as f64,
                    )));
                }
                #[cfg(target_os = "linux")]
                {
                    let pref = std::env::var("DOC_IPTV_TITLEBAR")
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    let hide_decorations = match pref.as_str() {
                        "hide" | "0" | "false" => true,
                        "show" | "1" | "true" => false,
                        _ => is_tiling_wm(),
                    };
                    if hide_decorations {
                        let _ = window.set_decorations(false);
                    }
                }
            }

            // Start backend on background thread (non-blocking) and navigate natively via WebviewWindow::navigate
            let boot_handle = app.handle().clone();
            std::thread::spawn(move || {
                // Brief pause so initial WebView mount settles cleanly before navigation
                std::thread::sleep(Duration::from_millis(150));
                match start_backend_async(port) {
                    Ok(()) => {
                        navigate_to_backend(&boot_handle, port);
                        start_optional_services();
                    }
                    Err(err_msg) => {
                        if let Some(window) = boot_handle.get_webview_window("main") {
                            let msg_json = serde_json::to_string(&err_msg).unwrap_or_else(|_| "\"Failed to start backend\"".into());
                            let target = format!("http://127.0.0.1:{}/", port);
                            let url_json = serde_json::to_string(&target).unwrap_or_else(|_| "\"http://127.0.0.1:7000/\"".into());
                            let js = format!("window.__setBootError && window.__setBootError({msg_json}, {url_json});");
                            let _ = window.eval(&js);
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
                        let _ = s.set_read_timeout(Some(Duration::from_millis(500)));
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
                                navigate_to_backend(&app_handle, port);
                                start_optional_services();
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
            // A missing tray/StatusNotifier host (common with the portable build or minimal desktops)
            // must never abort startup — the window itself is fully usable without it.
            match tray_builder.build(app) {
                Ok(_) => tray_for_setup.store(true, Ordering::SeqCst),
                Err(err) => eprintln!("System tray unavailable, continuing without it: {err}"),
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![restart_backend, get_desktop_version])
        .on_window_event(move |window, event| match event {
            WindowEvent::Resized(size) => {
                // `size` is PHYSICAL pixels but we restore it as LOGICAL on launch, so persist logical
                // pixels or the window grows by the HiDPI scale factor on every restart.
                let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
                let logical = size.to_logical::<f64>(scale);
                let (lw, lh) = (logical.width.round() as u32, logical.height.round() as u32);
                if lw >= 1024 && lh >= 680 {
                    if let Ok(mut st) = state_for_win.lock() {
                        st.width = lw;
                        st.height = lh;
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                let hide = tray_for_win.load(Ordering::SeqCst)
                    && state_for_win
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

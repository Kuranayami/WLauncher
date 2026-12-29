use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

const SERVER_PORT: u16 = 4000;
const PROWLARR_PORT: u16 = 9696;

struct ServerProcessState {
    child: Mutex<Option<Child>>,
}

fn is_port_listening(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", port).parse().unwrap(),
        Duration::from_millis(250),
    )
    .is_ok()
}

fn is_server_listening() -> bool {
    is_port_listening(SERVER_PORT)
}

fn ensure_prowlarr_started() {
    if is_port_listening(PROWLARR_PORT) {
        return;
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        // 1. Try starting the Windows service if installed (no-op if not installed)
        let sc_ok = Command::new("sc")
            .args(["start", "Prowlarr"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if sc_ok {
            return;
        }

        // 2. Fall back to standard standalone Prowlarr.exe locations if not running as a service
        let candidates = [
            PathBuf::from(r"C:\ProgramData\Prowlarr\bin\Prowlarr.exe"),
            PathBuf::from(r"C:\Program Files\Prowlarr\Prowlarr.exe"),
        ];
        for exe in candidates {
            if exe.exists() && !is_port_listening(PROWLARR_PORT) {
                let _ = Command::new(&exe)
                    .arg("/nobrowser")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn();
                break;
            }
        }
    }
}

struct ServerLaunchConfig {
    node_bin: PathBuf,
    entry_script: PathBuf,
    work_dir: PathBuf,
    web_dir: Option<PathBuf>,
    data_dir: Option<PathBuf>,
}

fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let s = p.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    p
}

fn locate_server_launch(app: &tauri::App) -> Option<ServerLaunchConfig> {
    let app_data_dir = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|p| strip_verbatim_prefix(p).join("data"));

    // 1. Check bundled Tauri resources first (works in installed .exe / .msi on ANY Windows 11 PC!)
    if let Ok(raw_res_dir) = app.path().resource_dir() {
        let res_dir = strip_verbatim_prefix(raw_res_dir);
        for base in [res_dir.join("resources"), res_dir.clone()] {
            let bundled_entry = base.join("server").join("index.mjs");
            if bundled_entry.exists() {
                let bundled_node = base.join(if cfg!(target_os = "windows") { "node.exe" } else { "node" });
                let node_bin = if bundled_node.exists() {
                    bundled_node
                } else {
                    PathBuf::from("node")
                };
                let web_dir = base.join("web");
                return Some(ServerLaunchConfig {
                    node_bin,
                    entry_script: bundled_entry,
                    work_dir: base,
                    web_dir: if web_dir.exists() { Some(web_dir) } else { None },
                    data_dir: app_data_dir,
                });
            }
        }
    }

    // 2. Fallback: look for repo apps/server/dist/index.js (dev mode)
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(p) = exe_path.parent() {
            roots.push(p.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }

    for start in roots {
        let mut cursor = Some(start);
        for _ in 0..6 {
            if let Some(dir) = cursor.clone() {
                let candidate = dir.join("apps").join("server").join("dist").join("index.js");
                if candidate.exists() {
                    return Some(ServerLaunchConfig {
                        node_bin: PathBuf::from("node"),
                        entry_script: candidate,
                        work_dir: dir,
                        web_dir: None,
                        data_dir: None,
                    });
                }
                cursor = dir.parent().map(|p| p.to_path_buf());
            } else {
                break;
            }
        }
    }

    None
}

fn spawn_localhost_server(app: &tauri::App) -> Option<Child> {
    if is_server_listening() {
        return None;
    }

    let cfg = locate_server_launch(app)?;

    let mut cmd = Command::new(&cfg.node_bin);
    cmd.arg(&cfg.entry_script)
        .current_dir(&cfg.work_dir)
        .env("PORT", SERVER_PORT.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Ok(exe_path) = std::env::current_exe() {
        cmd.env("WLAUNCHER_DESKTOP_EXE", strip_verbatim_prefix(exe_path));
    }
    if let Some(web_dir) = &cfg.web_dir {
        cmd.env("WLAUNCHER_WEB_DIR", web_dir);
    }
    let mut stderr_cfg = Stdio::null();
    if let Some(data_dir) = &cfg.data_dir {
        let _ = std::fs::create_dir_all(data_dir);
        cmd.env("WLAUNCHER_DATA_DIR", data_dir);
        if let Ok(log_file) = std::fs::File::create(data_dir.join("server.log")) {
            stderr_cfg = Stdio::from(log_file);
        }
    }
    cmd.stderr(stderr_cfg);

    // Prevent black terminal console window from flashing on Windows 11
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().ok()
}

fn stop_server(state: &ServerProcessState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                // Terminate the entire process tree (Node + ffmpeg + cloudflared + ssh children)
                let _ = Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
fn get_server_url() -> String {
    format!("http://127.0.0.1:{}", SERVER_PORT)
}

#[tauri::command]
fn check_server_ready() -> bool {
    is_server_listening()
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> bool {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) {
    // Hide to Windows 11 system tray so host server stays live for friends
    let _ = window.hide();
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) {
    let _ = window.start_dragging();
}

fn is_valid_update_url(url: &str) -> bool {
    const ALLOWED_PREFIX: &str = "https://github.com/Kuranayami/WLauncher/releases/download/";
    let Some(rest) = url.strip_prefix(ALLOWED_PREFIX) else {
        return false;
    };
    let lower = rest.to_ascii_lowercase();
    if rest.is_empty()
        || rest.contains("..")
        || rest.contains('?')
        || rest.contains('#')
        || rest.contains('\\')
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        return false;
    }
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() != 2 || parts[0].is_empty() || !parts[1].ends_with(".exe") {
        return false;
    }
    let valid_seg = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    };
    valid_seg(parts[0]) && valid_seg(parts[1])
}

#[tauri::command]
async fn download_and_install_update(app: tauri::AppHandle, url: String) -> Result<String, String> {
    if !is_valid_update_url(&url) {
        return Err("Invalid update URL".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::io::Read;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let dest = std::env::temp_dir().join("WLauncher-update-setup.exe");
        let dest_clone = dest.clone();
        let url_clone = url.clone();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let _ = std::fs::remove_file(&dest_clone);
            let status = Command::new("curl.exe")
                .args([
                    "-fSL",
                    "--retry",
                    "2",
                    "--connect-timeout",
                    "15",
                    "-o",
                    dest_clone.to_string_lossy().as_ref(),
                    &url_clone,
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Failed to start downloader: {}", e))?;

            if !status.success() {
                let _ = std::fs::remove_file(&dest_clone);
                return Err("Download failed. Check your internet connection and try again.".to_string());
            }

            let meta = std::fs::metadata(&dest_clone)
                .map_err(|_| "Downloaded installer not found.".to_string())?;
            if meta.len() < 5 * 1024 * 1024 {
                let _ = std::fs::remove_file(&dest_clone);
                return Err("Downloaded file was incomplete. Please try again.".to_string());
            }

            // Verify valid Windows PE executable ('MZ' magic bytes)
            let mut header = [0u8; 2];
            let mut file = std::fs::File::open(&dest_clone)
                .map_err(|_| "Could not verify downloaded installer.".to_string())?;
            if file.read_exact(&mut header).is_err() || &header != b"MZ" {
                let _ = std::fs::remove_file(&dest_clone);
                return Err("Downloaded file is not a valid Windows installer.".to_string());
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Update task error: {}", e))??;

        let current_exe = std::env::current_exe()
            .ok()
            .map(strip_verbatim_prefix)
            .unwrap_or_else(|| {
                std::env::var("LOCALAPPDATA")
                    .map(|d| PathBuf::from(d).join("WLauncher").join("wlauncher-desktop.exe"))
                    .unwrap_or_default()
            });

        let ps_script = std::env::temp_dir().join("wlauncher-update.ps1");
        let script_body = concat!(
            "param([string]$SetupExe, [string]$AppExe)\r\n",
            "Start-Sleep -Seconds 2\r\n",
            "if ($SetupExe -and (Test-Path -LiteralPath $SetupExe)) {\r\n",
            "  Start-Process -FilePath $SetupExe -ArgumentList '/S' -Wait\r\n",
            "}\r\n",
            "Start-Sleep -Seconds 1\r\n",
            "if ($AppExe -and (Test-Path -LiteralPath $AppExe)) {\r\n",
            "  Start-Process -FilePath $AppExe\r\n",
            "}\r\n"
        );
        std::fs::write(&ps_script, script_body)
            .map_err(|e| format!("Failed to prepare update helper: {}", e))?;

        let mut ps_cmd = Command::new("powershell.exe");
        ps_cmd
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(&ps_script)
            .arg("-SetupExe")
            .arg(&dest)
            .arg("-AppExe")
            .arg(&current_exe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);

        ps_cmd
            .spawn()
            .map_err(|e| format!("Failed to launch installer: {}", e))?;

        let state = app.state::<ServerProcessState>();
        stop_server(&state);
        app.exit(0);
        Ok("Launching installer...".to_string())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("In-app installer is only supported on Windows 11.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(ServerProcessState {
            child: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            get_server_url,
            check_server_ready,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            download_and_install_update
        ])
        .setup(|app| {
            // Explicitly enforce frameless window on Windows 11 (custom SKlauncher-style titlebar)
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_decorations(false);
            }

            // Auto-start Prowlarr (if installed) in a background thread so startup never blocks
            std::thread::spawn(ensure_prowlarr_started);
            let spawned = spawn_localhost_server(app);
            if let Some(child) = spawned {
                let state = app.state::<ServerProcessState>();
                if let Ok(mut guard) = state.child.lock() {
                    *guard = Some(child);
                };
            }

            // Build Windows 11 System Tray menu
            let open_item = MenuItem::with_id(app, "open", "Open WLauncher", true, None::<&str>)?;
            let browser_item = MenuItem::with_id(
                app,
                "open_browser",
                "Open in Browser (localhost:4000)",
                true,
                None::<&str>,
            )?;
            let quit_item = MenuItem::with_id(
                app,
                "quit",
                "Quit WLauncher & Stop Server",
                true,
                None::<&str>,
            )?;

            let tray_menu = Menu::with_items(app, &[&open_item, &browser_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("WLauncher — Localhost Watch Server Running (:4000)")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }
                    "open_browser" => {
                        #[cfg(target_os = "windows")]
                        {
                            use std::os::windows::process::CommandExt;
                            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                            let _ = Command::new("cmd")
                                .args(["/C", "start", "", &format!("http://localhost:{}", SERVER_PORT)])
                                .stdin(Stdio::null())
                                .stdout(Stdio::null())
                                .stderr(Stdio::null())
                                .creation_flags(CREATE_NO_WINDOW)
                                .spawn();
                        }
                    }
                    "quit" => {
                        let state = app.state::<ServerProcessState>();
                        stop_server(&state);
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
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize to Windows 11 system tray on close so friends stay connected to your host server
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building WLauncher desktop application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<ServerProcessState>();
            stop_server(&state);
        }
    });
}

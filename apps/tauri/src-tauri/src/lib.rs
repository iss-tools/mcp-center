mod approval_watcher;
mod prefs;
mod server_manager;

use approval_watcher::{start_approval_watcher, ApprovalChangeEvent, ApprovalWatcherHandle};
use prefs::{
    load_prefs, save_prefs, supports_launch_at_login, DesktopPrefs, DesktopSettingsPatch,
    DesktopSettingsState, WindowBounds,
};
use serde::Serialize;
use server_manager::{resolve_runtime_paths, stop_child_process, ServerManager};
use std::path::PathBuf;
use std::process::Child;
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, RunEvent, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex as AsyncMutex;
use url::Url;

const BRIDGE_SCRIPT: &str = include_str!("bridge.js");
const MAIN_LABEL: &str = "main";
const POPUP_LABEL: &str = "approval-popup";
const TRAY_ID: &str = "mcp-center-tray";

const POPUP_WIDTH: f64 = 416.0;
const POPUP_MIN_HEIGHT: f64 = 156.0;
const POPUP_MAX_HEIGHT: f64 = 560.0;
const POPUP_DEFAULT_HEIGHT: f64 = 280.0;
const POPUP_MARGIN: f64 = 16.0;

struct SharedState {
    prefs_file: PathBuf,
    prefs: DesktopPrefs,
    server_url: String,
    pending_count: usize,
    popup_dismissed: bool,
    popup_height: f64,
    quitting: bool,
    watcher: Option<ApprovalWatcherHandle>,
}

struct AppState {
    inner: Arc<Mutex<SharedState>>,
    server: Arc<AsyncMutex<ServerManager>>,
    server_child: Arc<Mutex<Option<Child>>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopInfo {
    version: String,
    platform: &'static str,
    server_url: String,
}

fn node_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn active_ui_url(server_url: &str) -> String {
    if let Ok(custom) = std::env::var("MCP_CENTER_TAURI_URL") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    server_url.to_string()
}

fn build_popup_url(base: &str) -> Option<Url> {
    let mut parsed = Url::parse(base).ok()?;
    parsed.query_pairs_mut().append_pair("overlay", "approval");
    parsed.set_fragment(None);
    Some(parsed)
}

fn is_main_window_active(app: &AppHandle) -> bool {
    let Some(win) = app.get_webview_window(MAIN_LABEL) else {
        return false;
    };
    let visible = win.is_visible().unwrap_or(false);
    let minimized = win.is_minimized().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    visible && !minimized && focused
}

fn apply_autostart(app: &AppHandle, enabled: bool) {
    if !supports_launch_at_login() || cfg!(debug_assertions) {
        return;
    }
    let autolaunch = app.autolaunch();
    let _ = if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
}

fn position_approval_popup(win: &WebviewWindow, height: f64) {
    let clamped = height.round().clamp(POPUP_MIN_HEIGHT, POPUP_MAX_HEIGHT);
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };
    let scale = monitor.scale_factor();
    let work = monitor.work_area();
    let width_px = (POPUP_WIDTH * scale).round() as u32;
    let height_px = (clamped * scale).round() as u32;
    let margin_px = (POPUP_MARGIN * scale).round() as i32;

    let max_x = work.position.x + work.size.width as i32 - width_px as i32 - margin_px;
    let max_y = work.position.y + work.size.height as i32 - height_px as i32 - margin_px;
    let x = max_x.max(work.position.x + margin_px);
    let y = max_y.max(work.position.y + margin_px);

    let _ = win.set_size(Size::Physical(PhysicalSize::new(width_px, height_px)));
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
}

fn hide_approval_popup(app: &AppHandle) {
    if let Some(popup) = app.get_webview_window(POPUP_LABEL) {
        let _ = popup.hide();
    }
}

fn show_approval_popup(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (should_show, base_url, height) = {
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.prefs.approval_popup && guard.pending_count > 0 && !guard.popup_dismissed,
            active_ui_url(&guard.server_url),
            guard.popup_height,
        )
    };
    if !should_show || is_main_window_active(app) {
        return;
    }

    if let Some(existing) = app.get_webview_window(POPUP_LABEL) {
        position_approval_popup(&existing, height);
        let _ = existing.show();
        return;
    }

    let Some(target_url) = build_popup_url(&base_url) else {
        return;
    };
    let allowed_origin = target_url.origin();
    let app_nav = app.clone();

    let builder = WebviewWindowBuilder::new(app, POPUP_LABEL, WebviewUrl::External(target_url))
        .title("MCP Center Approval")
        .inner_size(POPUP_WIDTH, height)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .initialization_script(BRIDGE_SCRIPT)
        .on_navigation(move |nav_url| {
            if nav_url.origin() == allowed_origin {
                return true;
            }
            if nav_url.scheme() == "http" || nav_url.scheme() == "https" {
                let _ = app_nav.opener().open_url(nav_url.as_str(), None::<&str>);
            }
            false
        });

    if let Ok(popup) = builder.build() {
        position_approval_popup(&popup, height);
        let _ = popup.show();
    }
}

fn is_bounds_visible_on_any_monitor(app: &AppHandle, bounds: &WindowBounds) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return false;
    };
    monitors.iter().any(|monitor| {
        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        let mx = (work.position.x as f64 / scale).round() as i32;
        let my = (work.position.y as f64 / scale).round() as i32;
        let mw = (work.size.width as f64 / scale).round() as i32;
        let mh = (work.size.height as f64 / scale).round() as i32;
        let overlap_x = (bounds.x + bounds.width as i32).min(mx + mw) - bounds.x.max(mx);
        let overlap_y = (bounds.y + bounds.height as i32).min(my + mh) - bounds.y.max(my);
        overlap_x > 0 && overlap_y > 0
    })
}

fn create_main_window(app: &AppHandle, target_url: &str, start_hidden: bool) {
    let Ok(parsed) = Url::parse(target_url) else {
        return;
    };
    let allowed_origin = parsed.origin();
    let bounds = {
        let state = app.state::<AppState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.prefs.window_bounds.clone()
    };

    let width = bounds.as_ref().map(|b| b.width as f64).unwrap_or(1280.0);
    let height = bounds.as_ref().map(|b| b.height as f64).unwrap_or(820.0);
    let app_nav = app.clone();

    let mut builder = WebviewWindowBuilder::new(app, MAIN_LABEL, WebviewUrl::External(parsed))
        .title("MCP Center")
        .inner_size(width, height)
        .min_inner_size(960.0, 640.0)
        .visible(!start_hidden)
        .initialization_script(BRIDGE_SCRIPT)
        .on_navigation(move |nav_url| {
            if nav_url.origin() == allowed_origin {
                return true;
            }
            if nav_url.scheme() == "http" || nav_url.scheme() == "https" {
                let _ = app_nav.opener().open_url(nav_url.as_str(), None::<&str>);
            }
            false
        });

    if let Some(b) = bounds {
        if is_bounds_visible_on_any_monitor(app, &b) {
            builder = builder.position(b.x as f64, b.y as f64);
        }
    }

    if let Ok(win) = builder.build() {
        let app_handle = app.clone();
        let win_clone = win.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let state = app_handle.state::<AppState>();
                let (quitting, minimize) = {
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    save_prefs(&guard.prefs_file, &guard.prefs);
                    (guard.quitting, guard.prefs.minimize_to_tray)
                };
                if !quitting && minimize {
                    api.prevent_close();
                    let _ = win_clone.hide();
                    show_approval_popup(&app_handle);
                }
            }
            WindowEvent::Focused(true) => {
                hide_approval_popup(&app_handle);
            }
            WindowEvent::Focused(false) => {
                {
                    let state = app_handle.state::<AppState>();
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    save_prefs(&guard.prefs_file, &guard.prefs);
                }
                show_approval_popup(&app_handle);
            }
            WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                if !win_clone.is_minimized().unwrap_or(false) {
                    if let (Ok(pos), Ok(size)) =
                        (win_clone.outer_position(), win_clone.inner_size())
                    {
                        let scale = win_clone.scale_factor().unwrap_or(1.0);
                        let next_bounds = WindowBounds {
                            x: (pos.x as f64 / scale).round() as i32,
                            y: (pos.y as f64 / scale).round() as i32,
                            width: (size.width as f64 / scale).round().max(960.0) as u32,
                            height: (size.height as f64 / scale).round().max(640.0) as u32,
                        };
                        let state = app_handle.state::<AppState>();
                        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                        guard.prefs.window_bounds = Some(next_bounds);
                    }
                }
            }
            _ => {}
        });
    }
}

fn show_main_window(app: &AppHandle, hash: Option<&str>) {
    hide_approval_popup(app);
    if let Some(win) = app.get_webview_window(MAIN_LABEL) {
        if let Some(target_hash) = hash {
            if let Ok(encoded) = serde_json::to_string(target_hash) {
                let _ = win.eval(&format!("window.location.hash = {encoded}"));
            }
        }
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    let target = {
        let state = app.state::<AppState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.server_url.is_empty() {
            return;
        }
        let base = active_ui_url(&guard.server_url);
        match hash {
            Some(h) => format!("{}#{}", base.split('#').next().unwrap_or(&base), h),
            None => base,
        }
    };
    create_main_window(app, &target, false);
}

fn handle_approval_change(app: &AppHandle, event: ApprovalChangeEvent) {
    {
        let state = app.state::<AppState>();
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if event.is_new {
            guard.popup_dismissed = false;
        }
        guard.pending_count = event.count;
        if event.count == 0 {
            guard.popup_dismissed = false;
        }
    }

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = if event.count > 0 {
            format!("MCP Center ({} pending)", event.count)
        } else {
            "MCP Center".to_string()
        };
        let _ = tray.set_tooltip(Some(&tooltip));
    }

    if event.count == 0 {
        hide_approval_popup(app);
    } else {
        show_approval_popup(app);
    }
}

fn start_watcher_for_origin(app: &AppHandle, origin: String) {
    let app_cb = app.clone();
    let handle = start_approval_watcher(origin, move |event| {
        let app_main = app_cb.clone();
        let _ = app_cb.run_on_main_thread(move || {
            handle_approval_change(&app_main, event);
        });
    });

    let state = app.state::<AppState>();
    let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = guard.watcher.replace(handle) {
        prev.stop();
    }
}

fn build_tray_menu(app: &AppHandle, prefs: &DesktopPrefs) -> tauri::Result<Menu<tauri::Wry>> {
    let show = MenuItem::with_id(app, "show", "打开控制台", true, None::<&str>)?;
    let open_browser = MenuItem::with_id(app, "open-browser", "在浏览器中打开", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let min_tray = CheckMenuItem::with_id(
        app,
        "toggle-minimize",
        "关闭窗口时最小化到托盘",
        true,
        prefs.minimize_to_tray,
        None::<&str>,
    )?;
    let popup = CheckMenuItem::with_id(
        app,
        "toggle-popup",
        "待审批时弹出悬浮提示",
        true,
        prefs.approval_popup,
        None::<&str>,
    )?;
    let autostart = CheckMenuItem::with_id(
        app,
        "toggle-autostart",
        "开机自动启动",
        supports_launch_at_login(),
        prefs.launch_at_login,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let restart = MenuItem::with_id(app, "restart-server", "重启本地服务", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 MCP Center", true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &show,
            &open_browser,
            &sep1,
            &min_tray,
            &popup,
            &autostart,
            &sep2,
            &restart,
            &quit,
        ],
    )
}

fn refresh_tray_menu(app: &AppHandle) {
    let prefs = {
        let state = app.state::<AppState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.prefs.clone()
    };
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, &prefs) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn update_prefs_internal(app: &AppHandle, patch: DesktopSettingsPatch) -> DesktopSettingsState {
    let (settings, should_hide_popup, autostart_change) = {
        let state = app.state::<AppState>();
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut hide_popup = false;
        let mut auto_next = None;

        if let Some(v) = patch.minimize_to_tray {
            guard.prefs.minimize_to_tray = v;
        }
        if let Some(v) = patch.approval_popup {
            guard.prefs.approval_popup = v;
            if !v {
                hide_popup = true;
            }
        }
        if let Some(v) = patch.launch_at_login {
            if supports_launch_at_login() {
                guard.prefs.launch_at_login = v;
                auto_next = Some(v);
            }
        }
        save_prefs(&guard.prefs_file, &guard.prefs);
        (guard.prefs.to_settings_state(), hide_popup, auto_next)
    };

    if should_hide_popup {
        hide_approval_popup(app);
    }
    if let Some(enabled) = autostart_change {
        apply_autostart(app, enabled);
    }
    refresh_tray_menu(app);
    settings
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let prefs = {
        let state = app.state::<AppState>();
        let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.prefs.clone()
    };
    let menu = build_tray_menu(app, &prefs)?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("MCP Center")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle(), None);
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main_window(app, None),
            "open-browser" => {
                let url = {
                    let state = app.state::<AppState>();
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    guard.server_url.clone()
                };
                if !url.is_empty() {
                    let _ = app.opener().open_url(&url, None::<&str>);
                }
            }
            "toggle-minimize" => {
                let next = {
                    let state = app.state::<AppState>();
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    !guard.prefs.minimize_to_tray
                };
                update_prefs_internal(
                    app,
                    DesktopSettingsPatch {
                        minimize_to_tray: Some(next),
                        ..Default::default()
                    },
                );
            }
            "toggle-popup" => {
                let next = {
                    let state = app.state::<AppState>();
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    !guard.prefs.approval_popup
                };
                update_prefs_internal(
                    app,
                    DesktopSettingsPatch {
                        approval_popup: Some(next),
                        ..Default::default()
                    },
                );
            }
            "toggle-autostart" => {
                let next = {
                    let state = app.state::<AppState>();
                    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    !guard.prefs.launch_at_login
                };
                update_prefs_internal(
                    app,
                    DesktopSettingsPatch {
                        launch_at_login: Some(next),
                        ..Default::default()
                    },
                );
            }
            "restart-server" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let server = app_handle.state::<AppState>().server.clone();
                    let result = {
                        let mut guard = server.lock().await;
                        guard.restart().await
                    };
                    match result {
                        Ok(url) => {
                            {
                                let state = app_handle.state::<AppState>();
                                let mut guard =
                                    state.inner.lock().unwrap_or_else(|e| e.into_inner());
                                guard.server_url = url.clone();
                            }
                            start_watcher_for_origin(&app_handle, url.clone());
                            let next_url = active_ui_url(&url);
                            if let Ok(parsed) = Url::parse(&next_url) {
                                if let Some(win) = app_handle.get_webview_window(MAIN_LABEL) {
                                    let _ = win.navigate(parsed);
                                }
                            }
                            if let Some(popup_url) = build_popup_url(&next_url) {
                                if let Some(popup) = app_handle.get_webview_window(POPUP_LABEL) {
                                    let _ = popup.navigate(popup_url);
                                }
                            }
                        }
                        Err(err) => {
                            app_handle
                                .dialog()
                                .message(err)
                                .title("重启 MCP Center 失败")
                                .kind(MessageDialogKind::Error)
                                .show(|_| {});
                        }
                    }
                });
            }
            "quit" => {
                {
                    let state = app.state::<AppState>();
                    let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                    guard.quitting = true;
                }
                app.exit(0);
            }
            _ => {}
        });

    #[cfg(target_os = "macos")]
    {
        let template_bytes = include_bytes!("../icons/trayTemplate.png");
        if let Ok(icon) = Image::from_bytes(template_bytes) {
            builder = builder.icon_templated(icon);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        }
    }

    builder.build(app)?;
    Ok(())
}

#[tauri::command]
fn desktop_info(app: AppHandle, state: State<'_, AppState>) -> DesktopInfo {
    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    DesktopInfo {
        version: app.package_info().version.to_string(),
        platform: node_platform(),
        server_url: guard.server_url.clone(),
    }
}

#[tauri::command]
fn desktop_get_prefs(state: State<'_, AppState>) -> DesktopSettingsState {
    let guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    guard.prefs.to_settings_state()
}

#[tauri::command]
fn desktop_set_prefs(app: AppHandle, patch: DesktopSettingsPatch) -> DesktopSettingsState {
    update_prefs_internal(&app, patch)
}

#[tauri::command]
fn desktop_open_external(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http/https URLs are allowed".to_string());
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn desktop_pick_directory(
    app: AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    if let Some(dir) = default_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_folder(move |folder| {
        let selected = folder
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(selected);
    });
    rx.await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn desktop_pick_file(
    app: AppHandle,
    default_path: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    if let Some(dir) = default_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        dialog = dialog.set_directory(dir);
    }
    if let Some(exts) = extensions {
        let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).filter(|s| !s.is_empty()).collect();
        if !refs.is_empty() {
            dialog = dialog.add_filter("Files", &refs);
        }
    }
    dialog.pick_file(move |file| {
        let selected = file
            .and_then(|fp| fp.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(selected);
    });
    rx.await.map_err(|e| e.to_string())
}

#[tauri::command]
fn desktop_open_approvals(app: AppHandle) {
    show_main_window(&app, Some("security"));
}

#[tauri::command]
fn desktop_dismiss_approval_popup(app: AppHandle, state: State<'_, AppState>) {
    {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.popup_dismissed = true;
    }
    hide_approval_popup(&app);
}

#[tauri::command]
fn desktop_resize_approval_popup(app: AppHandle, state: State<'_, AppState>, height: f64) {
    if !height.is_finite() {
        return;
    }
    let clamped = height.round().clamp(POPUP_MIN_HEIGHT, POPUP_MAX_HEIGHT);
    {
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.popup_height = clamped;
    }
    if let Some(popup) = app.get_webview_window(POPUP_LABEL) {
        position_approval_popup(&popup, clamped);
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app, None);
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            desktop_get_prefs,
            desktop_set_prefs,
            desktop_open_external,
            desktop_pick_directory,
            desktop_pick_file,
            desktop_open_approvals,
            desktop_dismiss_approval_popup,
            desktop_resize_approval_popup,
        ])
        .setup(|app| {
            let prefs_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| dirs::home_dir().unwrap_or_default().join(".mcp-center"));
            let prefs_file = prefs_dir.join("desktop-prefs.json");
            let prefs = load_prefs(&prefs_file);

            let resource_dir = app.path().resource_dir().ok();
            let paths = resolve_runtime_paths(resource_dir.as_deref(), cfg!(debug_assertions));
            let server_manager = ServerManager::new(paths);
            let server_child = server_manager.child_slot();

            app.manage(AppState {
                inner: Arc::new(Mutex::new(SharedState {
                    prefs_file,
                    prefs: prefs.clone(),
                    server_url: String::new(),
                    pending_count: 0,
                    popup_dismissed: false,
                    popup_height: POPUP_DEFAULT_HEIGHT,
                    quitting: false,
                    watcher: None,
                })),
                server: Arc::new(AsyncMutex::new(server_manager)),
                server_child,
            });

            apply_autostart(app.handle(), prefs.launch_at_login);
            setup_tray(app.handle())?;

            let start_hidden = std::env::args().any(|arg| arg == "--hidden");
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let server = app_handle.state::<AppState>().server.clone();
                let started = {
                    let mut guard = server.lock().await;
                    guard.ensure_started().await
                };
                match started {
                    Ok(url) => {
                        {
                            let state = app_handle.state::<AppState>();
                            let mut guard =
                                state.inner.lock().unwrap_or_else(|e| e.into_inner());
                            guard.server_url = url.clone();
                        }
                        start_watcher_for_origin(&app_handle, url.clone());
                        let ui_url = active_ui_url(&url);
                        let app_main = app_handle.clone();
                        let _ = app_handle.run_on_main_thread(move || {
                            create_main_window(&app_main, &ui_url, start_hidden);
                        });
                    }
                    Err(err) => {
                        let app_err = app_handle.clone();
                        app_handle
                            .dialog()
                            .message(err)
                            .title("MCP Center 启动失败")
                            .kind(MessageDialogKind::Error)
                            .show(move |_| {
                                app_err.exit(1);
                            });
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building MCP Center Tauri application");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            show_main_window(app_handle, None);
        }
        RunEvent::Exit => {
            let state = app_handle.state::<AppState>();
            {
                let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                save_prefs(&guard.prefs_file, &guard.prefs);
                if let Some(watcher) = guard.watcher.take() {
                    watcher.stop();
                }
            }
            stop_child_process(&state.server_child);
        }
        _ => {}
    });
}

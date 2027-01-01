#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod web_preview;
#[cfg(windows)]
mod display_native;

#[tauri::command]
fn display_restarted(app: tauri::AppHandle) -> bool {
    static TAKEN: AtomicBool = AtomicBool::new(false);
    #[cfg(windows)] { return display_native::notice(&app) && !TAKEN.swap(true, Ordering::AcqRel); }
    #[cfg(not(windows))] { let _ = (&TAKEN, app); false }
}

mod agent_commands;
use lean_ide::wsl;
use lean_ide::{
    language::LanguageSession,
    services::{self, ImageData, WatchHandle},
    settings::{self, Recovery, SettingsFile},
    terminal::{Output, Sessions, Stopped},
    windows::{self, requested_folder, Slot},
    workspace::Workspace,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, Emitter, Manager, State};

#[derive(Default)]
struct AppState {
    workspace: Mutex<Option<Workspace>>,
    remote: Mutex<Option<Arc<Remote>>>,
    switch: Mutex<()>,
    cleaning: AtomicBool,
    /// Locked after `workspace` when both are needed.
    watch: Mutex<Option<WatchHandle>>,
    sessions: Sessions,
    language: Mutex<Option<LanguageSession>>,
}

struct Startup(Mutex<Option<String>>);

struct Remote {
    client: Arc<wsl::Client>,
    root: String,
    public: String,
    events: Arc<Mutex<RemoteEvents>>,
}
#[derive(Default)]
struct RemoteEvents {
    terminals: HashMap<u64, (Channel<tauri::ipc::Response>, Channel<Lifecycle>)>,
    language: Option<Channel<String>>,
    watch: Option<Channel<WorkspaceChanges>>,
    disconnected: bool,
    public_root: String,
    starting: HashSet<u64>,
    cancelled: HashSet<u64>,
}
#[derive(Clone, serde::Serialize)]
struct WslDisconnected {
    root: String,
    message: String,
}
impl RemoteEvents {
    fn disconnect(&mut self, message: String) -> Option<WslDisconnected> {
        if self.disconnected {
            return None;
        }
        self.disconnected = true;
        for (_, (_, life)) in self.terminals.drain() {
            let _ = life.send(Lifecycle::Error {
                message: message.clone(),
            });
        }
        self.starting.clear();
        self.cancelled.clear();
        if let Some(ch) = self.language.take() {
            let _ = ch.send(lean_ide::language::EXITED.into());
        }
        self.watch.take();
        Some(WslDisconnected {
            root: self.public_root.clone(),
            message,
        })
    }
}
fn remote(state: &AppState) -> Option<Arc<Remote>> {
    state.remote.lock().unwrap().clone()
}
fn forward(events: &Mutex<RemoteEvents>, distro: &str, event: wsl::Event, app: &tauri::AppHandle) {
    let mut slots = events.lock().unwrap();
    match event {
        wsl::Event::Terminal { session, output } => {
            if let Some((out, life)) = slots.terminals.get(&session) {
                match output {
                    Output::Data(bytes) => {
                        let _ = out.send(tauri::ipc::Response::new(bytes));
                    }
                    Output::Closed { exit_code } => {
                        let _ = life.send(Lifecycle::Closed { exit_code });
                    }
                    Output::Error(message) => {
                        let _ = life.send(Lifecycle::Error { message });
                    }
                }
            }
        }
        wsl::Event::WorkspaceChanged { root, paths } => {
            if let Some(ch) = &slots.watch {
                let _ = ch.send(WorkspaceChanges {
                    root: wsl::public_root(distro, &root),
                    paths,
                });
            }
        }
        wsl::Event::Language { message } => {
            if let Some(ch) = &slots.language {
                let _ = ch.send(message);
            }
        }
        wsl::Event::Disconnected { message } => {
            agent_commands::forget_all(&app.clone());
            let payload = slots.disconnect(message);
            drop(slots);
            if let Some(payload) = payload {
                let _ = app.emit_to("main", "wsl-disconnected", payload);
            }
        }
    }
}
async fn remote_call<T: serde::de::DeserializeOwned + Send + 'static>(
    remote: Arc<Remote>,
    method: &'static str,
    args: Value,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        serde_json::from_value(remote.client.call(method, args)?).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn list_wsl_distributions() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(wsl::distributions)
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Clone, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Lifecycle {
    Closed { exit_code: u32 },
    Error { message: String },
}

#[derive(serde::Serialize)]
#[serde(rename_all="camelCase")]
struct StopReply {
    cleanup_confirmed: bool,
    state: &'static str,
    warning: Option<String>,
}

fn workspace(state: &AppState) -> Result<Workspace, String> {
    state
        .workspace
        .lock()
        .map_err(|_| "Workspace lock failed")?
        .clone()
        .ok_or("Open a workspace first.".into())
}

#[tauri::command]
fn windows_build_number() -> Result<Option<u32>, String> {
    lean_ide::platform::windows_build_number()
}

#[tauri::command]
async fn open_workspace(path: String, app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        remote_left(&app)?;
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }
        if agent_commands::active(&app) { return Err("Pause or stop workflows before switching workspace.".into()); }
        state.sessions.if_idle(|| ())?;
        if remote(&state).is_some_and(|r| !r.events.lock().unwrap().terminals.is_empty()) {
            return Err("Stop all terminals before switching workspace.".into());
        }
        let old;
        let root;
        if let Ok(ws)=workspace(&state){lean_ide::task_records::stop_owned(&data_dir(&app)?,ws.root())?;}
        if let Some((distro, path)) =
            wsl::parse_public_root(&path).or_else(|| wsl::parse_unc(&path))
        {
            let helper = std::fs::read(
                app.path()
                    .resource_dir()
                    .map_err(|e| e.to_string())?
                    .join("lean-ide-bridge"),
            )
            .map_err(|e| format!("WSL helper unavailable: {e}"))?;
            let events = Arc::new(Mutex::new(RemoteEvents {
                public_root: wsl::public_root(&distro, &path),
                ..Default::default()
            }));
            let sink = events.clone();
            let name = distro.clone();
            let event_app = app.clone();
            let client = Arc::new(wsl::Client::launch(&distro, &helper, move |event| {
                forward(&sink, &name, event, &event_app)
            })?);
            let linux: String =
                serde_json::from_value(client.call("open_workspace", json!({"path":path}))?)
                    .map_err(|e| e.to_string())?;
            root = wsl::public_root(&distro, &linux);
            {
                let mut slots = events.lock().unwrap();
                if slots.disconnected {
                    return Err(
                        "WSL disconnected while opening the folder. Reconnect to try again.".into(),
                    );
                }
                slots.public_root = root.clone();
            }
            old = state.remote.lock().unwrap().replace(Arc::new(Remote {
                client,
                root: linux,
                public: root.clone(),
                events,
            }));
            state.workspace.lock().unwrap().take();
        } else {
            let ws = Workspace::open(&path)?;
            root = ws.root().to_string_lossy().into_owned();
            *state.workspace.lock().unwrap() = Some(ws);
            old = state.remote.lock().unwrap().take();
        }
        state.watch.lock().unwrap().take();
        state.language.lock().unwrap().take();
        drop(old);
        Ok(root)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_directory(path: String, state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "list_directory", json!({"path":path})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.list(&path).map(|v| json!(v)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn read_file(path: String, state: State<'_, AppState>) -> Result<String, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "read_file", json!({"path":path})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.read(&path))
        .await
        .map_err(|e| e.to_string())?
}
#[derive(serde::Serialize)]
struct Document {
    path: String,
    text: String,
}
#[tauri::command]
async fn read_document(path: String, state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "read_document", json!({"path":path})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (path, text) = ws.document(&path)?;
        Ok(json!(Document { path, text }))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn save_file(
    workspace_root: String,
    path: String,
    expected: String,
    text: String,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            Some(workspace_root.clone()),
            "save_file",
            json!({"path":path,"expected":expected,"text":text}),
        )
        .await;
    }
    change(app, Some(workspace_root), move |ws| {
        ws.save(&path, &expected, &text)
    })
    .await
}

async fn remote_change<T: serde::de::DeserializeOwned + Send + 'static>(
    app: tauri::AppHandle,
    expected: Option<String>,
    method: &'static str,
    mut args: Value,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }
        let r = remote(&state).ok_or("Workspace changed.")?;
        if expected.is_some_and(|v| v != r.public) {
            return Err("Workspace changed; nothing was modified.".into());
        }
        args["workspaceRoot"] = json!(r.root);
        // A commit or merge can wait for the project's own hooks. Giving up early would leave it running unseen.
        let value = if matches!(method, "copies" | "copy_entry") { r.client.call_timeout(method, args, 900)? } else { r.client.call(method, args)? };
        serde_json::from_value(value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Modify the workspace while holding its lock, so a switch cannot redirect the operation.
async fn change<T: Send + 'static>(
    app: tauri::AppHandle,
    workspace_root: Option<String>,
    action: impl FnOnce(&Workspace) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }
        let guard = state
            .workspace
            .lock()
            .map_err(|_| "Workspace lock failed")?;
        let ws = guard.as_ref().ok_or("Open a workspace first.")?;
        if workspace_root.is_some_and(|root| ws.root().to_string_lossy() != root) {
            return Err("Workspace changed; nothing was modified.".into());
        }
        action(ws)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_entry(
    workspace_root: Option<String>,
    path: String,
    directory: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            workspace_root.clone(),
            "create_entry",
            json!({"path":path,"directory":directory}),
        )
        .await;
    }
    change(app, workspace_root, move |ws| {
        services::create(ws, &path, directory)
    })
    .await
}
#[tauri::command]
async fn rename_entry(
    workspace_root: Option<String>,
    from: String,
    to: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            workspace_root.clone(),
            "rename_entry",
            json!({"from":from,"to":to}),
        )
        .await;
    }
    change(app, workspace_root, move |ws| {
        services::rename(ws, &from, &to)
    })
    .await
}
#[tauri::command]
fn build_label() -> String { lean_ide::build::label() }
#[tauri::command]
async fn copy_entry(workspace_root: Option<String>, from: String, to: String, app: tauri::AppHandle) -> Result<String, String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(app, workspace_root, "copy_entry", json!({"from":from,"to":to})).await;
    }
    change(app, workspace_root, move |ws| services::copy(ws, &from, &to)).await
}
/// Show an entry in the file manager. Nothing is opened or run: the file is only selected.
#[tauri::command]
async fn reveal_entry(workspace_root: String, path: String, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let place = if let Some(r) = remote(&state) {
            if r.public != workspace_root {return Err("Workspace changed.".into());}
            // Answers only for something that exists inside the project.
            r.client.call("entry_exists", json!({"path":path}))?;
            let (distro, root) = wsl::parse_public_root(&r.public).ok_or("Workspace changed.")?;
            let inside = if path.is_empty() {root} else {format!("{}/{path}", root.trim_end_matches('/'))};
            format!(r"\\wsl.localhost\{distro}{}", inside.replace('/', "\\"))
        } else {
            let ws = workspace(&state)?;
            if ws.root().to_string_lossy() != workspace_root {return Err("Workspace changed.".into());}
            dunce::simplified(&services::entry(&ws, &path)?.0).to_string_lossy().into_owned()
        };
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            if place.contains('"') {return Err("This path cannot be shown in File Explorer.".into());}
            let windows = std::env::var_os("SystemRoot").ok_or("Windows folder unavailable.")?;
            // Explorer reads its command line itself, and answers with 1 also when it worked.
            std::process::Command::new(std::path::Path::new(&windows).join("explorer.exe")).raw_arg(format!("/select,\"{place}\"")).creation_flags(0x08000000).spawn().map(drop).map_err(|e| e.to_string())
        }
        #[cfg(not(windows))] {let _ = place; Err("File Explorer is only available on Windows.".into())}
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn trash_entry(
    workspace_root: Option<String>,
    path: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            workspace_root.clone(),
            "trash_entry",
            json!({"path":path}),
        )
        .await;
    }
    change(app, workspace_root, move |ws| services::trash(ws, &path)).await
}
#[tauri::command]
async fn git_branch(state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "git_branch", json!({})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.branch().map(|v| json!(v)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn git_compare(path: String, state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "git_compare", json!({"path":path})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.compare(&path).map(|v| json!(v)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn git_revert(
    workspace_root: String,
    path: String,
    expected: String,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            Some(workspace_root),
            "git_revert",
            json!({"path":path,"expected":expected}),
        )
        .await;
    }
    change(app, Some(workspace_root), move |ws| {
        services::git_revert(ws, &path, &expected)
    })
    .await
}
/// Close the project but keep the window. The page stops its terminals first.
#[tauri::command]
async fn close_workspace(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        remote_left(&app)?;
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }
        if agent_commands::active(&app) {
            return Err("Pause or stop workflows before closing the project.".into());
        }
        state.sessions.if_idle(|| ())?;
        if remote(&state).is_some_and(|r| !r.events.lock().unwrap().terminals.is_empty()) {
            return Err("Stop all terminals before closing the project.".into());
        }
        let old = state.remote.lock().unwrap().take();
        if let Ok(ws)=workspace(&state){lean_ide::task_records::stop_owned(&data_dir(&app)?,ws.root())?;}
        state.workspace.lock().unwrap().take();
        state.watch.lock().unwrap().take();
        state.language.lock().unwrap().take();
        if let Some(remote) = old {
            let _ = remote.client.stop();
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn announce_project(path: String, app: tauri::AppHandle, window: tauri::Webview) -> Result<(), String> {
    #[cfg(windows)]
    let handle = window.window().hwnd().map_err(|e| e.to_string())?.0 as isize;
    #[cfg(not(windows))]
    let handle = { let _ = &window; 0 };
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    app.state::<Slot>().announce(&base, &path, handle)
}
/// Bring the window that already shows this project to the front. False when there is none.
#[tauri::command]
async fn focus_project(path: String, app: tauri::AppHandle) -> Result<bool, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let own = app.state::<Slot>().index();
    tauri::async_runtime::spawn_blocking(move || windows::showing(&base, own, &path).is_some_and(|w| windows::front(&base, &w)))
        .await
        .map_err(|e| e.to_string())
}
const TRAY: &str = "background";
/// Hide this window but keep its terminals and AIs running. A tray icon, or starting TX again, brings it back.
#[tauri::command]
async fn hide_window(label: String, app: tauri::AppHandle, window: tauri::Webview) -> Result<(), String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    #[cfg(not(windows))]
    { let _ = (label, app); return Err("Keeping TX in the background needs Windows.".into()); }
    #[cfg(windows)]
    {
        use tauri::{menu::{Menu, MenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}};
        let base = data_dir(&app)?;
        app.state::<Slot>().set_hidden(&base, true)?;
        let build = || -> tauri::Result<()> {
            let open = MenuItem::with_id(&app, "background-open", "Open", true, None::<&str>)?;
            let close = MenuItem::with_id(&app, "background-close", "Stop and close…", true, None::<&str>)?;
            let mut tray = TrayIconBuilder::with_id(TRAY)
                .menu(&Menu::with_items(&app, &[&open, &close])?)
                .show_menu_on_left_click(false)
                .tooltip(label.chars().filter(|c| !c.is_control()).take(100).collect::<String>())
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "background-open" => { show_window(app, false); }
                    "background-close" => { show_window(app, true); }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) { show_window(tray.app_handle(), false); }
                });
            if let Some(icon) = app.default_window_icon() { tray = tray.icon(icon.clone()); }
            tray.build(&app)?;
            // The window, not only its page.
            window.window().hide()?;
            rest(&window, true);
            let _ = window.emit("tx-hidden", ());
            Ok(())
        };
        if let Err(e) = build() {
            // Hiding is the last step, so the window is normally still there.
            if show_window(&app, false) || window.window().is_visible().unwrap_or(false) { let _ = app.remove_tray_by_id(TRAY); }
            return Err(format!("TX could not move to the background: {e}"));
        }
        let app = app.clone();
        std::thread::spawn(move || while app.tray_by_id(TRAY).is_some() {
            if app.state::<Slot>().asked_to_show(&base) && show_window(&app, false) { return; }
            std::thread::sleep(std::time::Duration::from_millis(200));
        });
        Ok(())
    }
}
/// Paste in the terminal menu reads the clipboard, which WebView2 otherwise asks about each time. Only TX's own page
/// gets this: the site preview is another web view, and a frame inside the page has another address.
#[cfg(windows)]
fn allow_paste(page: &tauri::Webview) {
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler, Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_STATE_ALLOW}};
    let _ = page.with_webview(|view| {
        // SAFETY: Tauri runs this on the thread that owns the web view; the handler lives as long as the view.
        let _ = unsafe { view.controller().CoreWebView2() }.and_then(|core| unsafe {
            let mut token = 0;
            core.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut kind, mut uri) = (COREWEBVIEW2_PERMISSION_KIND::default(), windows_core::PWSTR::null());
                args.PermissionKind(&mut kind)?;
                args.Uri(&mut uri)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ && own_page(&take_pwstr(uri)) { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?; }
                Ok(())
            })), &mut token)
        });
    });
}
#[cfg(any(windows, test))]
fn own_page(uri: &str) -> bool {
    ["http://tauri.localhost", "https://tauri.localhost"].iter().any(|own| uri.strip_prefix(own).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
}
/// While nobody can see the window, WebView2 may give its memory back. The page keeps running, so messages between
/// AIs, their status and notifications go on. A WebView2 that is too old for this just stays as it is.
#[cfg(windows)]
fn rest(window: &tauri::Webview, unseen: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
    use windows_core::Interface;
    static LOW: AtomicBool = AtomicBool::new(false);
    if LOW.swap(unseen, Ordering::AcqRel) == unseen { return; }
    let _ = window.with_webview(move |view| unsafe {
        // SAFETY: Tauri runs this on the thread that owns the web view.
        if let Ok(core) = view.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_19>()) {
            let _ = core.SetMemoryUsageTargetLevel(if unseen { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL });
        }
    });
}
/// Bring a hidden window back. With `close` the page then asks about its running terminals.
#[cfg(windows)]
fn show_window(app: &tauri::AppHandle, close: bool) -> bool {
    if let Some(page) = app.get_webview("main") {
        let window = page.window();
        // Until it is really visible, the tray icon and the request file remain the ways back.
        if window.show().is_err() || !window.is_visible().unwrap_or(false) { return false; }
        rest(&page, false);
        let _ = app.remove_tray_by_id(TRAY);
        if let Ok(base) = data_dir(app) { let _ = app.state::<Slot>().set_hidden(&base, false); }
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = page.emit("tx-shown", ());
        if close { let _ = window.close(); }
        return true;
    }
    false
}
/// Checkpoints of the project's files.
#[tauri::command]
async fn checkpoints(given: Value, app: tauri::AppHandle) -> Result<Value, String> {
    if let Some(r) = remote(&app.state::<AppState>()) { return remote_call(r, "checkpoints", given).await; }
    tauri::async_runtime::spawn_blocking(move || lean_ide::snapshots::run(&data_dir(&app)?, &workspace(&app.state::<AppState>())?, &given))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_look(app: tauri::AppHandle) -> Result<Value, String> {
    if let Some(r) = remote(&app.state::<AppState>()) { return remote_call(r, "project_look", json!({})).await; }
    tauri::async_runtime::spawn_blocking(move || Ok(lean_ide::project::look(&workspace(&app.state::<AppState>())?))).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn project_apply(workspace_root: String, git: bool, brief: bool, app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let given = json!({"git": git, "brief": brief});
    if remote(&app.state::<AppState>()).is_some() { return remote_change(app, Some(workspace_root), "project_apply", given).await; }
    change(app, Some(workspace_root), move |ws| lean_ide::project::apply(ws, &given)).await
}
// Easy setup has no process/URL/environment arguments supplied by the webview.
#[tauri::command]
async fn easy_setup_begin(id:String,app:tauri::AppHandle,window:tauri::Webview)->Result<(),String>{
    if window.label()!="main" || !cfg!(windows){return Err("Easy setup is available in the Windows main window.".into());}
    tauri::async_runtime::spawn_blocking(move||app.state::<lean_ide::easy_setup::Sessions>().begin(id)).await.map_err(|_|"Could not restart setup.".to_owned())?
}
#[tauri::command]
async fn easy_setup_step(id:String,account_id:String,action:String,confirmed:bool,app:tauri::AppHandle,window:tauri::Webview)->Result<lean_ide::easy_setup::Reply,String>{
    if window.label()!="main" || !cfg!(windows){return Err("Easy setup is available in the Windows main window.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        app.state::<lean_ide::easy_setup::Sessions>().run(&id,|cancel|{
            let (account,apart)=agent_commands::terminal_account(&app,&account_id,"native")?;
            lean_ide::agent_cli::separate_logins(&account.provider,&apart)?;
            lean_ide::easy_setup::run(&account,&action,confirmed,cancel)
        })
    }).await.map_err(|_|"Could not finish this setup step.".to_owned())?
}
#[tauri::command]
async fn easy_setup_cancel(id:String,app:tauri::AppHandle,window:tauri::Webview)->Result<(),String>{
    if window.label()!="main"{return Err("Setup belongs to the main window.".into());}
    tauri::async_runtime::spawn_blocking(move||app.state::<lean_ide::easy_setup::Sessions>().cancel(Some(&id))).await.map_err(|_|"Could not finish stopping setup.".to_owned())
}
#[tauri::command]
async fn easy_setup_folder(parent:String,name:String,window:tauri::Webview)->Result<String,String>{
    if window.label()!="main" || !cfg!(windows){return Err("Choose a Windows folder.".into());}
    tauri::async_runtime::spawn_blocking(move||lean_ide::project::create_plain(&parent,&name).map(|p|dunce::simplified(&p).to_string_lossy().into_owned())).await.map_err(|_|"Could not create the folder.".to_owned())?
}

/// Make a new project. With a distribution, `parent` is a Linux folder there. Returns what "Open" takes.
#[tauri::command]
async fn project_create(distro: Option<String>, parent: String, name: String, goal: String, app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(distro) = distro else { return lean_ide::project::create(&parent, &name, &goal).map(|(p, note)| json!({"path": dunce::simplified(&p).to_string_lossy(), "note": note})); };
        let helper = std::fs::read(app.path().resource_dir().map_err(|e| e.to_string())?.join("lean-ide-bridge")).map_err(|e| format!("WSL helper unavailable: {e}"))?;
        let client = wsl::Client::launch(&distro, &helper, |_| {})?;
        let made = client.call_timeout("project_create", json!({"parent": parent, "name": name, "goal": goal}), 900)?;
        Ok(json!({"path": wsl::public_root(&distro, made["path"].as_str().ok_or("Invalid answer from WSL.")?), "note": made["note"]}))
    }).await.map_err(|e| e.to_string())?
}
/// Separate copies of the project, each with its own branch.
#[tauri::command]
async fn copies(given: Value, app: tauri::AppHandle) -> Result<Value, String> {
    let root = given["workspaceRoot"].as_str().map(str::to_owned);
    if given["action"] == "list" || given["action"] == "diff" {
        if let Some(r) = remote(&app.state::<AppState>()) { return remote_call(r, "copies", given).await; }
        return tauri::async_runtime::spawn_blocking(move || lean_ide::copies::run(&data_dir(&app)?, &workspace(&app.state::<AppState>())?, &given)).await.map_err(|e| e.to_string())?;
    }
    if remote(&app.state::<AppState>()).is_some() { return remote_change(app, root, "copies", given).await; }
    let base = data_dir(&app)?;
    change(app, root, move |ws| lean_ide::copies::run(&base, ws, &given)).await
}
/// Builds of the open branch on GitHub. Only reads.
#[tauri::command]
async fn builds(given: Value, app: tauri::AppHandle) -> Result<Value, String> {
    if let Some(r) = remote(&app.state::<AppState>()) { return remote_call(r, "builds", given).await; }
    tauri::async_runtime::spawn_blocking(move || lean_ide::builds::run(&workspace(&app.state::<AppState>())?, &given)).await.map_err(|e| e.to_string())?
}
/// Pull requests and their checks. Creating one needs the user's click. TX never merges.
#[tauri::command]
async fn pull_requests(given: Value, app: tauri::AppHandle, window: tauri::Webview) -> Result<Value, String> {
    if window.label() != "main" { return Err("Propose a change from the main TX window.".into()); }
    if given["action"] == "create" && given["confirmed"] != true { return Err("Creating a pull request needs your click.".into()); }
    if let Some(r) = remote(&app.state::<AppState>()) { return remote_call(r, "pull_requests", given).await; }
    tauri::async_runtime::spawn_blocking(move || lean_ide::pull_requests::run(&data_dir(&app)?, &workspace(&app.state::<AppState>())?, &given)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn prompt_undo(given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Use prompt undo from the main TX window.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();if let Some(r)=remote(&state){return r.client.call("prompt_undo",given);}lean_ide::prompt_undo::run(&data_dir(&app)?,&workspace(&state)?,&given)}).await.map_err(|_|"Prompt undo could not finish.".to_owned())?
}
/// Git plans can only be confirmed by the main project window.
#[tauri::command]
async fn git_control(mut given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Use Git from the main TX window.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();let far=remote(&state);
        if let Some(r)=far{
            if given["workspaceRoot"].as_str()!=Some(&r.public){return Err("Another project is open.".into());}
            given["workspaceRoot"]=json!(r.root);return r.client.call("git_control",given);
        }
        let ws=workspace(&state)?;
        if given["workspaceRoot"].as_str()!=ws.root().to_str(){return Err("Another project is open.".into());}
        lean_ide::git_control::run(&data_dir(&app)?,&ws,&given)
    }).await.map_err(|_|"Git could not finish this request.".to_string())?
}
/// Local-only captured tasks and bounded automation. The frontend cannot fabricate a finished turn.
#[tauri::command]
async fn task_records(mut given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    given["localDay"]=json!(lean_ide::task_records::calendar_day());
    if window.label()!="main"{return Err(lean_ide::task_text::plain("Task capture belongs to the main window only"));}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();
        let far=remote(&state);
        let near=if far.is_none(){Some(workspace(&state)?)}else{None};
        let public=far.as_ref().map(|r|r.public.clone()).or_else(||near.as_ref().map(|w|w.root().to_string_lossy().into_owned())).ok_or("No project open")?;
        if given["workspaceRoot"].as_str()!=Some(&public){return Err("Another project is open".into());}
        let runtime=far.as_ref().and_then(|r|wsl::parse_public_root(&r.public)).map(|(d,_)|format!("wsl:{d}")).unwrap_or_else(||"native".into());
        let accounts:Vec<_>=agent_commands::core(&app)?.registry.list()?.accounts.into_iter().map(|v|v.account).filter(|a|a.runtime==runtime).collect();
        if let Some(r)=far {given["accounts"]=serde_json::to_value(accounts).map_err(|e|e.to_string())?;return r.client.call("task_records",given);}
        let own=app.clone();
        let stop:lean_ide::task_records::StopBuilder=std::sync::Arc::new(move|id|{
            match own.state::<AppState>().sessions.stop(id,false)? {
                Stopped::Cancelling=>Err("Builder stop has not completed".into()),
                Stopped::Done{warning}=>{lean_ide::terminal_bridge::release(id);own.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&own,id);if let Some(w)=warning{Err(w)}else{Ok(())}}
            }
        });
        lean_ide::task_records::run(&data_dir(&app)?,&near.ok_or("No project")?,&given,accounts,stop)
    }).await.map_err(|e|lean_ide::task_text::plain(&e.to_string()))?.map_err(|e|lean_ide::task_text::plain(&e))
}

/// Another account tries to break a change, or reviews it. Starting returns at once; "view" tells how far it is.
#[tauri::command]
async fn challenge(mut given: Value, app: tauri::AppHandle) -> Result<Value, String> {
    let adopt = given["action"] == "adopt";
    // Taken before anything waits: approval for one project must never act on the next one.
    let far = remote(&app.state::<AppState>());
    let near = if far.is_none() { Some(workspace(&app.state::<AppState>())?) } else { None };
    if ["start", "continue", "again", "stop"].iter().any(|a| given["action"] == *a) {
        let open = far.as_ref().map(|r| r.public.clone()).or_else(|| near.as_ref().map(|w| w.root().to_string_lossy().into_owned()));
        if given["workspaceRoot"].as_str() != open.as_deref() { return Err("Another project is open now.".into()); }
    }
    if given["action"] == "start" || given["action"] == "continue" {
        let runtime = far.as_ref().and_then(|r| wsl::parse_public_root(&r.public)).map(|(d, _)| format!("wsl:{d}")).unwrap_or_else(|| "native".into());
        let id = given["accountId"].as_str().ok_or("Choose an account.")?.to_owned();
        let own = app.clone();
        let account = tauri::async_runtime::spawn_blocking(move || agent_commands::terminal_account(&own, &id, &runtime)).await.map_err(|e| e.to_string())??.0;
        given["account"] = serde_json::to_value(account).map_err(|e| e.to_string())?;
    }
    if let Some(r) = far {
        if adopt { let root = given["workspaceRoot"].as_str().map(str::to_owned); return remote_change(app, root, "challenge", given).await; }
        return remote_call(r, "challenge", given).await;
    }
    let base = data_dir(&app)?;
    if adopt { let root = given["workspaceRoot"].as_str().map(str::to_owned); return change(app, root, move |ws| lean_ide::challenge::adopt(&base, ws, &given)).await; }
    tauri::async_runtime::spawn_blocking(move || lean_ide::challenge::run(&base, &near.ok_or("No project is open.")?, &given)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn checkpoint_restore(workspace_root: String, tree: String, path: String, expected: String, app: tauri::AppHandle) -> Result<Option<String>, String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(app, Some(workspace_root), "checkpoint_restore", json!({"tree":tree,"path":path,"expected":expected})).await;
    }
    let base = data_dir(&app)?;
    change(app, Some(workspace_root), move |ws| lean_ide::snapshots::restore(&base, ws, &tree, &path, &expected)).await
}
#[tauri::command]
async fn notify_user(title: String, body: String, id: Option<u32>, app: tauri::AppHandle) -> Result<(), String> {
    let short = |text: String| text.chars().filter(|c| !c.is_control()).take(120).collect::<String>();
    // A click brings this window to the front, and the page then shows the AI it was about.
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        // Windows knows the name of an installed TX only. A build folder borrows another one, as the plugin does.
        let built = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.ends_with("target/debug") || d.ends_with("target/release"))).unwrap_or(false);
        let name = if built { Toast::POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
        let shown = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            Toast::new(&name).title(&short(title)).text1(&short(body)).sound(None).on_activated(move |_| {
                let app = shown.clone();
                let _ = shown.run_on_main_thread(move || {
                    if show_window(&app, false) { if let (Some(id), Some(page)) = (id, app.get_webview("main")) { let _ = page.emit("tx-notice", id); } }
                });
                Ok(())
            }).show().map_err(|e| e.to_string())
        }).await.map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
    use tauri_plugin_notification::NotificationExt;
    let _ = id;
    app.notification().builder().title(short(title)).body(short(body)).show().map_err(|e| e.to_string())
    }
}
/// Whether Windows has to stay awake for work in this window.
#[tauri::command]
fn keep_awake(on: bool) -> Result<(), String> { lean_ide::awake::set(on) }
/// Start another TX window as its own process, so projects cannot affect each other.
#[tauri::command]
async fn open_window(path: Option<String>, recover: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let program = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut command = std::process::Command::new(program);
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        if let Some(path) = path {
            if path.is_empty() || path.len() > 4096 {
                return Err("Choose a folder to open.".into());
            }
            command.args(["--open", &path]);
        } else if recover == Some(true) {
            command.arg("--recover");
        } else {
            command.arg("--new");
        }
        command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Could not open a new window: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}
/// How many closed windows still hold unsaved drafts.
#[tauri::command]
async fn abandoned_drafts(app: tauri::AppHandle) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let own = app.state::<Slot>().index();
        Ok(windows::abandoned_drafts(&data_dir(&app)?, own))
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Whether TX starts with Windows, as the registry says.
#[tauri::command]
fn autostart_state(app: tauri::AppHandle, window: tauri::Webview) -> Result<lean_ide::autostart::Status, String> { if window.label() != "main" { return Err("Main window only.".into()); } lean_ide::autostart::get(&app) }
#[tauri::command]
fn autostart_set(app: tauri::AppHandle, window: tauri::Webview, on: bool, expected: Option<String>) -> Result<lean_ide::autostart::Status, String> { if window.label() != "main" { return Err("Main window only.".into()); } lean_ide::autostart::set(&app, on, expected) }
/// The folder this window was asked to open. Consumed once, so a reload does not repeat it.
#[tauri::command]
fn startup_folder(state: State<'_, Startup>) -> Option<String> {
    state.0.lock().unwrap().take()
}
#[tauri::command]
async fn git_stage(
    workspace_root: Option<String>,
    path: String,
    staged: bool,
    reviewed: Option<String>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if remote(&app.state::<AppState>()).is_some() {
        return remote_change(
            app,
            workspace_root.clone(),
            "git_stage",
            json!({"path":path,"staged":staged,"reviewed":reviewed}),
        )
        .await;
    }
    change(app, workspace_root, move |ws| {
        match &reviewed {
            Some(seen) if staged => services::git_accept(ws, &path, seen),
            _ => services::git_stage(ws, &path, staged),
        }
    })
    .await
}
#[tauri::command]
async fn search_workspace(query: String, state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "search_workspace", json!({"query":query})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || services::search(&ws, &query).map(|v| json!(v)))
        .await
        .map_err(|e| e.to_string())?
}
/// The folder of the open project, as its terminals know it.
fn workspace_of(state: &AppState) -> Option<PathBuf> { std::fs::canonicalize(workspace(state).ok()?.root()).ok() }
/// Native Machines IPC is kept separate from browser remote access.
#[derive(Default)]
struct Machines {
    coordinator: Mutex<Option<Arc<lean_ide::machines::Coordinator>>>,
    listener: Mutex<Option<lean_ide::machines_net::Listener>>,
    #[cfg(feature="link")]
    link: Mutex<Option<Arc<lean_ide::machines_link::Link>>>,
    turn: Mutex<()>,
    ended: std::sync::atomic::AtomicU64,
}
fn machines_left(app: &tauri::AppHandle) {
    let Some(state)=app.try_state::<Machines>() else{return};
    state.ended.fetch_add(1,Ordering::AcqRel);
    let own=state.coordinator.lock().ok().and_then(|own|own.clone());
    if let Some(own)=own {own.stop();}
}
fn machines_close(app:&tauri::AppHandle)->Result<(),String>{
    let Some(state)=app.try_state::<Machines>() else{return Ok(())};
    let _turn=state.turn.lock().map_err(|_|"Machines lock failed".to_string())?;
    let own=state.coordinator.lock().map_err(|_|"Machines lock failed".to_string())?.clone();
    #[cfg(feature="link")]
    if let Some(link)=state.link.lock().map_err(|_|"Machines lock failed".to_string())?.take(){link.close();}
    if let Some(own)=own {if own.owns_host(){
        state.listener.lock().map_err(|_|"Machines lock failed".to_string())?.take();
        lean_ide::machines_transport::Transport::new(&data_dir(app)?).close(&lean_ide::machines_net::run).map_err(|e|e.message)?;
        own.release_host();
    }}Ok(())
}
#[tauri::command]
async fn machines(given:Value,window:tauri::Webview,app:tauri::AppHandle)->Result<Value,String> {
    if window.label()!="main" {return Err("Main window only.".into());}
    // Invalidate before waiting for network or coordinator work.
    if given["action"]=="host_off" {machines_left(&app);}
    if given["action"]=="link_off" {
        let state=app.state::<Machines>();state.ended.fetch_add(1,Ordering::AcqRel);
        if let Some(own)=state.coordinator.lock().ok().and_then(|c|c.clone()){let _=own.disable_link();}
    }
    if given["action"]=="link_on" || given["action"]=="host_on" || given["action"]=="restore" {app.state::<Machines>().ended.fetch_add(1,Ordering::AcqRel);}
    let epoch=app.state::<Machines>().ended.load(Ordering::Acquire);
    tauri::async_runtime::spawn_blocking(move||{
        use lean_ide::{machines::{envelope,fail},machines_net};
        let result=(||{
            let state=app.state::<Machines>();
            let own={
                let mut slot=state.coordinator.lock().map_err(|_|fail("internal"))?;
                if slot.is_none(){
                    let emit=app.clone();let base=data_dir(&app).map_err(|_|fail("storage"))?;
                    let reader=app.clone();let rich_reader=app.clone();
                    let coordinator=lean_ide::machines::Coordinator::with_rich(
                        Arc::new(lean_ide::machines_store::Store::open(&base)?),Arc::new(lean_ide::machines::SystemClock::default()),
                        Arc::new(move|event,value|{let _=emit.emit_to("main",event,value);}),
                        Arc::new(move|project,id,seen|{
                            let state=reader.state::<AppState>();if remote(&state).is_some(){return None;}
                            let root=workspace_of(&state)?;if root!=std::fs::canonicalize(project).ok()?{return None;}
                            lean_ide::terminal_chat::read(&data_dir(&reader).ok()?.join("terminal-sessions"),&root,id,seen).and_then(|chat|serde_json::to_value(chat).ok())
                        }),Arc::new(move|project,id,given,control|{
                            let state=rich_reader.state::<AppState>();
                            if let Some(r)=remote(&state){
                                if r.public!=project{return None;}
                                let answer=r.client.call("terminal_rich_remote",json!({"id":id,"given":given,"control":control})).ok()?;
                                return remote(&state).filter(|now|now.public==r.public&&Arc::ptr_eq(&now.client,&r.client)).map(|_|answer);
                            }
                            let root=workspace_of(&state)?;if root!=std::fs::canonicalize(project).ok()?{return None;}
                            let answer=lean_ide::terminal_conversation::remote_read(&data_dir(&rich_reader).ok()?.join("terminal-sessions"),&root,id,given,control)?;
                            (remote(&state).is_none()&&workspace_of(&state).as_ref()==Some(&root)).then_some(answer)
                        }))?;
                    *slot=Some(coordinator);
                }
                slot.as_ref().unwrap().clone()
            };
            let action=given["action"].as_str().unwrap_or("");
            if action=="view" || action=="restore" {
                let current=match remote(&app.state::<AppState>()){Some(r)=>Some(r.public.clone()),None=>workspace(&app.state::<AppState>()).ok().map(|w|w.root().to_string_lossy().into_owned())};own.current_project(current.as_deref())?;
            }
            #[cfg(feature="link")]
            {
                if action=="link_on"{
                    let _turn=state.turn.lock().map_err(|_|fail("internal"))?;
                    if state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("expired"));}
                    let folder=workspace(&app.state::<AppState>()).map(|w|w.root().to_string_lossy().into_owned()).unwrap_or_else(|_|"TX".into());
                    let mut slot=state.link.lock().map_err(|_|fail("internal"))?;
                    if slot.as_ref().is_some_and(|link|link.is_closed() || !own.link_enabled()){
                        if let Some(link)=slot.take(){link.close();}
                    }
                    if slot.is_none(){
                        let was_host=own.owns_host();own.claim_host(&folder)?;
                        match lean_ide::machines_link::Link::start_guarded(&data_dir(&app).map_err(|_|fail("storage"))?,own.clone(),||state.ended.load(Ordering::Acquire)==epoch){
                            Ok(link)=>{if state.ended.load(Ordering::Acquire)!=epoch{link.close();let _=own.disable_link();if !was_host{own.release_host();}return Err(fail("expired"));}*slot=Some(Arc::new(link));},
                            Err(e)=>{if !was_host{own.release_host();}return Err(e);}
                        }
                    }return own.view();
                }
                if action=="link_off"{
                    let _turn=state.turn.lock().map_err(|_|fail("internal"))?;
                    if state.ended.load(Ordering::Acquire)!=epoch{return own.view();}
                    if let Some(link)=state.link.lock().map_err(|_|fail("internal"))?.take(){link.close();}
                    if own.network().is_err(){own.release_host();}
                    return own.view();
                }
                if action=="link_code"||action=="link_pair"||(["pair_poll","list","session","chat","conversation","step","picture","prompt","answer","stop"].contains(&action)&&own.uses_link(&given)?){
                    let link=state.link.lock().map_err(|_|fail("internal"))?.clone().ok_or_else(||fail("not_shared"))?;
                    if action=="link_code"{return link.invitation();}
                    let mut request=given.clone();
                    if action=="link_pair"{let(address,code)=lean_ide::machines_link::decode_invitation(given["code"].as_str().ok_or_else(||fail("invalid_request"))?)?;request["action"]="pair_request".into();request["address"]=address.into();request["code"]=code.into();}
                    if state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("expired"));}
                    return own.client_link(&request,|address,key,body|link.request(address,key,body));
                }
            }
            if action=="network" {return serde_json::to_value(machines_net::look()?.identity).map_err(|_|fail("internal"));}
            if ["pair_request","pair_poll","list","session","chat","conversation","step","picture","prompt","answer","stop"].contains(&action) {
                let network=if ["pair_request","pair_poll","prompt","answer","stop"].contains(&action){machines_net::look()?}else{machines_net::cached()?};
                if state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("expired"));}
                return own.client(&given,&network);
            }
            let restore=if action=="restore" {
                let current=match remote(&app.state::<AppState>()){Some(r)=>r.public.clone(),None=>workspace(&app.state::<AppState>()).map_err(|_|fail("not_shared"))?.root().to_string_lossy().into_owned()};
                if given["project"]!=current{return Err(fail("not_shared"));}
                let Some(network)=own.remembered_network(&current)? else{return own.view()};Some((current,network))
            }else{None};
            if action=="host_on" || restore.is_some() {
                let _turn=state.turn.lock().map_err(|_|fail("internal"))?;
                let net=machines_net::look()?;
                let expected=restore.as_ref().map(|(_,n)|n.0.as_str()).or_else(||given["network_id"].as_str());
                if expected!=Some(net.identity.id.as_str()) || restore.as_ref().is_some_and(|(_,n)|n.1!=net.identity.owner) || state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("network_changed"));}
                let folder=match remote(&app.state::<AppState>()){Some(r)=>r.public.clone(),None=>workspace(&app.state::<AppState>()).map_err(|_|fail("not_shared"))?.root().to_string_lossy().into_owned()};
                let transport=lean_ide::machines_transport::Transport::new(&data_dir(&app).map_err(|_|fail("storage"))?);
                let result=own.start_host(folder.rsplit(['/', '\\']).find(|s|!s.is_empty()).unwrap_or("TX"),||{
                    let mut listener=state.listener.lock().map_err(|_|fail("internal"))?;
                    if listener.is_none(){
                        transport.close(&machines_net::run)?;
                        *listener=Some(machines_net::listen(own.clone())?);
                        transport.open(&machines_net::run)?;
                    }
                    let result=own.enable(net.identity)?;
                    if state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("expired"));}
                    Ok(result)
                },||{
                    state.listener.lock().map_err(|_|fail("internal"))?.take();
                    transport.close(&machines_net::run)
                });
                #[cfg(feature="link")]
                if result.is_err(){if let Some(link)=state.link.lock().map_err(|_|fail("internal"))?.take(){link.close();}}
                let result=result?;
                if let Some((project,_))=restore{return own.restore_project(&project,||state.ended.load(Ordering::Acquire)==epoch);}
                return Ok(result);
            }
            if action=="host_off" {
                let _turn=state.turn.lock().map_err(|_|fail("internal"))?;
                if state.ended.load(Ordering::Acquire)!=epoch{return own.view();}
                #[cfg(feature="link")]
                if let Some(link)=state.link.lock().map_err(|_|fail("internal"))?.take(){link.close();}
                state.listener.lock().map_err(|_|fail("internal"))?.take();
                if own.owns_host(){lean_ide::machines_transport::Transport::new(&data_dir(&app).map_err(|_|fail("storage"))?).close(&machines_net::run)?;own.release_host();}
                return own.local(&given);
            }
            if ["project","publish"].contains(&action) {
                let current=match remote(&app.state::<AppState>()){Some(r)=>r.public.clone(),None=>workspace(&app.state::<AppState>()).map_err(|_|fail("not_shared"))?.root().to_string_lossy().into_owned()};
                let correct=if action=="project"{given["project"]==current}else{own.owns_project(given["project_id"].as_str().unwrap_or(""),&current)};
                if !correct || state.ended.load(Ordering::Acquire)!=epoch{return Err(fail("not_shared"));}
            }
            let result=own.local_guarded(&given,||state.ended.load(Ordering::Acquire)==epoch);
            #[cfg(feature="link")]
            if action=="revoke"||action=="forget" {if let Some(link)=state.link.lock().map_err(|_|fail("internal"))?.as_ref(){if action=="revoke"{link.prune_removed();}else{link.prune_clients();}}}
            result
        })();
        #[cfg(feature="link")]
        let result=result.map(|mut value|{
            if value.get("on").is_some(){
                if let Some(link)=app.state::<Machines>().link.lock().ok().and_then(|l|l.clone()){value=link.view(value);}else{lean_ide::machines_link::decorate(&mut value);}
            }value
        });
        envelope(result)
    }).await.map_err(|_|"Machines request ended.".to_string())
}
/// The way in for the user's own phone or laptop, while it is on.
#[derive(Default)]
struct RemoteAccess { running: Mutex<Option<(Arc<lean_ide::remote_access::Door>, std::thread::JoinHandle<()>)>>, answers: Arc<Mutex<HashMap<u64, std::sync::mpsc::SyncSender<Value>>>>, /** One switch at a time. */ turn: Mutex<()>, /** Grows when the page or its project ends. What was being switched on then goes off again. */ ended: std::sync::atomic::AtomicU64 }
/// The project ends here, so its way in ends first, also one that is just being opened.
fn remote_left(app: &tauri::AppHandle) -> Result<(), String> { machines_left(app); machines_close(app)?; app.state::<RemoteAccess>().ended.fetch_add(1, Ordering::AcqRel); remote_close(app) }
/// Waits for a switch that is under way, so that nothing is left on behind it.
fn remote_close(app: &tauri::AppHandle) -> Result<(), String> { let state = app.state::<RemoteAccess>(); let _turn = state.turn.lock().map_err(|e| e.to_string())?; remote_off(app) }
/// Nothing is reachable any more when this returns. Says so when Tailscale's own entry could not be removed.
fn remote_off(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<RemoteAccess>();
    let was = state.running.lock().map_err(|e| e.to_string())?.take();
    if let Some((door, thread)) = was { door.stop.store(true, Ordering::Release); state.answers.lock().map_err(|e| e.to_string())?.clear(); let _ = thread.join(); }
    lean_ide::remote_access::close(&data_dir(app)?, app.state::<Slot>().index()).map_err(|e| format!("TX is closed to other devices, but Tailscale kept its entry. {e}"))
}
#[tauri::command]
async fn remote_access(given: Value, window: tauri::Webview, app: tauri::AppHandle) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    use lean_ide::remote_access as access;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RemoteAccess>();
        let door = || state.running.lock().ok().and_then(|r| r.as_ref().map(|r| r.0.clone()));
        let base = data_dir(&app)?;
        let known = base.join("remote").join("network.json");
        match given["action"].as_str().unwrap_or("") {
            "answer" => { if let Some(to) = given["token"].as_u64().and_then(|t| state.answers.lock().ok()?.remove(&t)) { let _ = to.send(given["result"].clone()); } Ok(Value::Null) }
            "network" => { let net = access::look()?; let confirmed = std::fs::read_to_string(&known).is_ok_and(|id| id == net.id); Ok(json!({"network": net, "confirmed": confirmed})) }
            "off" => { let _turn = state.turn.lock().map_err(|e| e.to_string())?; remote_off(&app)?; Ok(Value::Null) }
            "on" => {
                let ended = state.ended.load(Ordering::Acquire);
                let _turn = state.turn.lock().map_err(|e| e.to_string())?;
                if door().is_some() { return Ok(json!({"on": true})); }
                let workspace = match remote(&app.state::<AppState>()) { Some(r) => r.public.clone(), None => workspace(&app.state::<AppState>())?.root().to_string_lossy().into_owned() };
                if given["workspace"] != workspace.as_str() { return Err("Another project is open now.".into()); }
                let net = access::look()?;
                // The user saw this very network and said yes to it.
                if given["network"] != net.id.as_str() { return Err("The Tailscale network changed. Look at it again.".into()); }
                let slot = app.state::<Slot>().index();
                let (own, answers) = (app.clone(), state.answers.clone());
                let ask = move |wish: Value| {
                    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
                    let token = NEXT.fetch_add(1, Ordering::Relaxed);
                    let (sender, answer) = std::sync::mpsc::sync_channel(1);
                    answers.lock().map_err(|e| e.to_string())?.insert(token, sender);
                    own.emit_to("main", "remote-ask", json!({"token": token, "wish": wish})).map_err(|e| e.to_string())?;
                    let got = answer.recv_timeout(std::time::Duration::from_secs(45));
                    if let Ok(mut all) = answers.lock() { all.remove(&token); }
                    got.map_err(|_| "The window on the PC did not answer. Look at the screen before you send it again.".into())
                };
                let reader = app.clone();
                let chat = move |id: u64, seen: &str| {
                    let state = reader.state::<AppState>();
                    // The CLIs of a project in WSL keep their files there, so the page shows their screen.
                    if remote(&state).is_some() { return None; }
                    let root = workspace_of(&state)?;
                    lean_ide::terminal_chat::read(&data_dir(&reader).ok()?.join("terminal-sessions"), &root, id, seen).and_then(|c| serde_json::to_value(c).ok())
                };
                let new = Arc::new(access::Door::new(&base, slot, &workspace, net.clone(), Box::new(ask), Box::new(chat))?);
                let thread = access::listen(new.clone())?;
                *state.running.lock().map_err(|e| e.to_string())? = Some((new.clone(), thread));
                if let Err(e) = std::fs::write(&known, &net.id).map_err(|e| e.to_string()).and_then(|()| access::open(&base, slot)) { let _ = remote_off(&app); return Err(e); }
                // Tailscale took a moment. Meanwhile the page may have been closed or loaded again, or another project opened.
                if state.ended.load(Ordering::Acquire) != ended { let _ = remote_off(&app); return Err("The project was closed meanwhile.".into()); }
                let app = app.clone();
                std::thread::spawn(move || {
                    let mut last = std::time::Instant::now();
                    while !new.stop.load(Ordering::Acquire) {
                        std::thread::sleep(std::time::Duration::from_millis(500));
                        if last.elapsed() < std::time::Duration::from_secs(60) { continue; }
                        last = std::time::Instant::now();
                        if let Err(why) = new.check(access::look()) {
                            if !new.stop.load(Ordering::Acquire) { let _ = remote_close(&app); let _ = app.emit_to("main", "remote-closed", why); }
                            return;
                        }
                    }
                });
                Ok(json!({"on": true}))
            }
            _ => match door() { Some(d) => { let mut v = d.window(&given)?; if v.is_object() { v["on"] = true.into(); } Ok(v) } None => Ok(json!({"on": false})) },
        }
    }).await.map_err(|e| e.to_string())?
}
/// What the user keeps to read. On the Windows side, also for a project in WSL.
#[tauri::command]
async fn library(project: String, given: Value, window: tauri::Webview, app: tauri::AppHandle) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let open = match remote(&app.state::<AppState>()) { Some(r) => r.public.clone(), None => workspace(&app.state::<AppState>())?.root().to_string_lossy().into_owned() };
        if open != project { return Err("Another project is open now.".into()); }
        lean_ide::library::change(&data_dir(&app)?, &project, &given)
    }).await.map_err(|e| e.to_string())?
}
/// A web page the user clicked, in their own browser.
#[tauri::command]
fn open_link(url: String, window: tauri::Webview) -> Result<(), String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    lean_ide::library::open(&url)
}
/// Small AIs on this PC. Always on the Windows side, also for a project in WSL.
#[tauri::command]
async fn local_ai(given: Value, window: tauri::Webview, app: tauri::AppHandle) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    tauri::async_runtime::spawn_blocking(move || lean_ide::local_ai::change(&data_dir(&app)?, &given)).await.map_err(|e| e.to_string())?
}
/// Live dictation for Codex and Grok. The Deepgram key never leaves this command.
#[tauri::command]
async fn live_speech(given: Value, window: tauri::Webview, app: tauri::AppHandle) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    tauri::async_runtime::spawn_blocking(move || lean_ide::live_speech::change(&data_dir(&app)?, &given)).await.map_err(|e| e.to_string())?
}
/// A private file for a secret, on the side where the AIs of this very project run.
#[tauri::command]
async fn secret(project: String, given: Value, app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        const OTHER: &str = "Another project is open now.";
        if let Some(r) = remote(&app.state::<AppState>()) {
            if r.public != project { return Err(OTHER.into()); }
            return r.client.call("secret", json!({"project": project, "given": given}));
        }
        if workspace(&app.state::<AppState>())?.root().to_string_lossy() != project { return Err(OTHER.into()); }
        let mut done = lean_ide::secrets::change(&data_dir(&app)?, &project, &given)?;
        if let Some(path) = done["path"].as_str() { done["path"] = json!(dunce::simplified(std::path::Path::new(path)).to_string_lossy()); }
        Ok(done)
    }).await.map_err(|e| e.to_string())?
}
/// In the data folder of the side where the AIs of this very project run. Returns the path as they see it.
fn store_picture(app: &tauri::AppHandle, project: &str, bytes: &[u8]) -> Result<String, String> {
    const OTHER: &str = "Another project is open now.";
    if let Some(r) = remote(&app.state::<AppState>()) {
        if r.public != project { return Err(OTHER.into()); }
        return serde_json::from_value(r.client.call("save_picture", json!({"data": wsl::encode(bytes)}))?).map_err(|e| e.to_string());
    }
    if workspace(&app.state::<AppState>())?.root().to_string_lossy() != project { return Err(OTHER.into()); }
    lean_ide::images::save(&data_dir(app)?.join("pictures"), bytes).map(|p| dunce::simplified(&p).to_string_lossy().into_owned())
}
#[tauri::command]
async fn read_image(path: String, state: State<'_, AppState>) -> Result<ImageData, String> {
    if let Some(r) = remote(&state) {
        return tauri::async_runtime::spawn_blocking(move || {
            r.client.read_image(json!({"path":path}))
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || services::image(&ws, &path))
        .await
        .map_err(|e| e.to_string())?
}
#[derive(Clone, serde::Serialize)]
struct WorkspaceChanges {
    root: String,
    paths: Vec<String>,
}
/// Empty paths signal an unknown change and require a complete refresh.
#[tauri::command]
async fn watch_workspace(
    changed: Channel<WorkspaceChanges>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }

        if let Some(r) = remote(&state) {
            r.events.lock().unwrap().watch = Some(changed);
            r.client.call("watch_workspace", json!({}))?;
            return Ok(());
        }
        let ws = workspace(&state)?;
        let root = ws.root().to_string_lossy().into_owned();
        // Registering can take a while on a large tree, so no lock is held.
        let handle = services::watch_paths(&ws, move |paths| {
            let _ = changed.send(WorkspaceChanges {
                root: root.clone(),
                paths,
            });
        })?;
        let current = state
            .workspace
            .lock()
            .map_err(|_| "Workspace lock failed")?;
        if current.as_ref().map(|c| c.root()) != Some(ws.root()) {
            return Err("Workspace changed; the watch was not started.".into());
        }
        *state.watch.lock().map_err(|_| "Watch lock failed")? = Some(handle);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn git_changes(state: State<'_, AppState>) -> Result<Value, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "git_changes", json!({})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.changes().map(|v| json!(v)))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn git_diff(path: String, state: State<'_, AppState>) -> Result<String, String> {
    if let Some(r) = remote(&state) {
        return remote_call(r, "git_diff", json!({"path":path})).await;
    }
    let ws = workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || ws.diff(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_terminal(
    id: u64,
    account_id: Option<String>,
    login: Option<bool>,
    mcp_login: Option<String>,
    profile: String,
    args: Option<Vec<String>>,
    resume: Option<u64>,
    strict_resume: Option<bool>,
    copy: Option<String>,
    at: Option<String>,
    work: Option<String>,
    rows: u16,
    cols: u16,
    output: Channel<tauri::ipc::Response>,
    lifecycle: Channel<Lifecycle>,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if mcp_login.is_some() && (!login.unwrap_or(false)||account_id.is_none()||copy.is_some()||work.is_some()||resume.is_some()){return Err("Open connection sign-in in its own account terminal.".into());}
        let switching=state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire){return Err("Workspace is closing. Try again shortly.".into());}
        let mut tools_warning:Option<String>=None;
        // Before an account is allowed to be used twice for it.
        if let (Some(work),None)=(&work,remote(&state)) {lean_ide::services::folder(&workspace(&state)?,work).map_err(|_|"This project folder is not there any more.")?;}
        let mut lease:Option<agent_commands::AccountLease>=None;let mut environment=None;let mut apart=vec![];let mut args=args.unwrap_or_default();let mut profile=profile;
        let account=if let Some(account_id)=account_id {
          let runtime=remote(&state).and_then(|r|wsl::parse_public_root(&r.public)).map(|(d,_)|format!("wsl:{d}")).unwrap_or_else(||"native".into());
          let (account,folders)=agent_commands::terminal_account(&app,&account_id,&runtime)?;apart=folders;
          lease=Some(agent_commands::AccountLease::reserve(&app,id,&account_id,mcp_login.is_some()||((copy.is_some()||work.is_some())&&!login.unwrap_or(false)))?);profile=account.provider.clone();Some(account)
        }else{None};
        if at.is_some()&&(account.is_some()||copy.is_some()||lean_ide::agent_cli::is_cli(&profile)){return Err(lean_ide::terminal::SHELL_ONLY.into());}
        let runtime=remote(&state).and_then(|r|wsl::parse_public_root(&r.public)).map(|(d,_)|format!("wsl:{d}")).unwrap_or_else(||"native".into());
        let peers=if lean_ide::agent_cli::is_cli(&profile)&&!login.unwrap_or(false){
            agent_commands::core(&app).and_then(|core|core.registry.list()).map(|list|list.accounts).unwrap_or_else(|e|{tools_warning=Some(format!("Peer accounts unavailable: {e}"));vec![]}).into_iter().map(|v|v.account).filter(|a|a.runtime==runtime&&matches!(a.provider.as_str(),"claude"|"codex")&&account.as_ref().is_none_or(|primary|primary.id!=a.id)).take(8).collect::<Vec<_>>()
        }else{vec![]};
        let mut peer_references=agent_commands::PeerReferences::reserve(&app,id,&peers)?;
        // An AI that cannot get the user's rules says so, and still starts.
        let shared=if mcp_login.is_some(){lean_ide::shared_setup::load(&data_dir(&app)?)?}else if lean_ide::agent_cli::is_cli(&profile)&&!login.unwrap_or(false){data_dir(&app).and_then(|d|lean_ide::shared_setup::load(&d)).unwrap_or_else(|e|{tools_warning=Some(e);Default::default()})}else{Default::default()};
        if let Some(name)=&mcp_login{lean_ide::shared_setup::connection_login(&shared,&profile,name)?;}
        let resume=resume.filter(|_|!login.unwrap_or(false)&&lean_ide::agent_cli::is_cli(&profile));
        if let Some(r)=remote(&state){
          {let mut slots=r.events.lock().unwrap();if slots.disconnected{return Err("WSL disconnected. Reopen the folder.".into());}if slots.terminals.contains_key(&id){return Err("Terminal id already exists.".into());}slots.terminals.insert(id,(output,lifecycle));slots.starting.insert(id);}
          drop(switching);
          let result=r.client.call("start_terminal",json!({"id":id,"profile":profile,"args":args,"rows":rows,"cols":cols,"account":account,"login":login.unwrap_or(false),"mcpLogin":mcp_login,"peers":peers,"resume":resume,"strictResume":strict_resume.unwrap_or(false),"apart":apart,"copy":copy,"at":at,"work":work,"shared":shared}));
          let cancelled={let mut slots=r.events.lock().unwrap();slots.starting.remove(&id);slots.cancelled.remove(&id)};
          if cancelled && result.is_ok(){
            let stopped=r.client.call("stop_terminal",json!({"id":id,"drain":false}));
            if let Ok(reply)=&stopped{if reply["cleanupConfirmed"]!=true{app.state::<agent_commands::AgentState>().failed_cleanup.lock().unwrap().insert(id,reply["warning"].as_str().unwrap_or("WSL startup cleanup could not be confirmed.").into());}}
            if let Err(error)=stopped {
              app.state::<agent_commands::AgentState>().failed_cleanup.lock().unwrap().insert(id,format!("WSL cancellation cleanup could not be confirmed: {error}"));
              peer_references.retain();if let Some(lease)=lease.as_mut(){lease.retain();}
              let _=r.client.stop();
              forward(&r.events,"",wsl::Event::Disconnected{message:format!("WSL cancellation could not be confirmed; helper stopped. Reopen the folder. {error}")},&app);
              r.events.lock().unwrap().terminals.remove(&id);
              return Err(error);
            }
            if app.state::<agent_commands::AgentState>().failed_cleanup.lock().unwrap().contains_key(&id){peer_references.retain();if let Some(lease)=lease.as_mut(){lease.retain();}}
            else{r.events.lock().unwrap().terminals.remove(&id);}
          }
          if result.as_ref().err().is_some_and(|e|e.starts_with("WSL did not answer")) {
            let _=r.client.stop();
            forward(&r.events,"",wsl::Event::Disconnected{message:"WSL startup timed out. The helper was stopped; reopen the folder.".into()},&app);
          }
          if result.is_err(){r.events.lock().unwrap().terminals.remove(&id);app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);}
          if result.is_ok()&&!cancelled{peer_references.retain();if let Some(lease)=lease.as_mut(){lease.retain();}}
          return result.map(|value|value.as_str().map(str::to_owned).or(tools_warning));
        }
        let folder=match &copy{None=>None,Some(name)=>match data_dir(&app).and_then(|base|lean_ide::copies::folder(&base,&workspace(&state)?,name)){Ok(at)=>Some(at),Err(e)=>{app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);return Err(e);}}};
        let account_ref=account.clone();
        if let Some(account)=account {match agent_commands::native_terminal(&account,&apart,workspace(&state)?.root(),login.unwrap_or(false)){Ok((given,env))=>{args=given;environment=Some(env);},Err(e)=>{app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);return Err(e);}}}
        if let Some(name)=&mcp_login{args=lean_ide::shared_setup::connection_login(&shared,&profile,name)?;}
        if profile=="claude" && !login.unwrap_or(false){lean_ide::terminal_live::local_environment(&mut environment);}
        if !login.unwrap_or(false){
            lean_ide::agent_cli::ask_first(&profile,&mut args);
            let attached=data_dir(&app).and_then(|directory|lean_ide::terminal_bridge::attach_checked(&directory.join("terminal-sessions"),id,workspace(&state)?.root(),folder.as_deref(),work.as_deref(),&profile,account_ref.as_ref(),peers,resume,&mut args,&shared,strict_resume.unwrap_or(false)));
            match attached{
                Ok(note)=>tools_warning=note.or(tools_warning),
                // Starting anyway would open an unrelated new conversation.
                Err(error) if resume.is_some()=>{app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);return Err(format!("The conversation could not be reopened: {error}"));}
                // Without its project's instructions the AI would work on something else than its title says.
                Err(error) if copy.is_some()||work.is_some()=>{app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);return Err(error);}
                Err(error)=>tools_warning=Some(format!("TX checkpoint tools unavailable: {error}")),
            }
        }
        let result=state.sessions.start_with_environment(
            id,
            &profile,
            &args,
            rows,
            cols,
            environment.as_ref(),
            || { let ws=workspace(&state)?; let cwd=match &at{Some(at)=>services::folder(&ws,at)?,None=>ws.root().to_path_buf()}; drop(switching); Ok(folder.unwrap_or(cwd)) },
            move |event| match event {
                Output::Data(bytes) => output.send(tauri::ipc::Response::new(bytes)).is_ok(),
                Output::Closed { exit_code } => {
                    lifecycle.send(Lifecycle::Closed { exit_code }).is_ok()
                }
                Output::Error(message) => lifecycle.send(Lifecycle::Error { message }).is_ok(),
            },
        );
        if result.is_err(){lean_ide::terminal_bridge::release(id);app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);}
        if result.is_ok(){peer_references.retain();if let Some(lease)=lease.as_mut(){lease.retain();}}
        if let (Ok(_),Some(from))=(&result,resume.filter(|_|!login.unwrap_or(false))){
            if let Err(e)=data_dir(&app).and_then(|d|lean_ide::terminal_board::resumed(&d.join("terminal-sessions"),from,id)){tools_warning=tools_warning.or(Some(e));}
        }
        result.map(|_|tools_warning)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn terminal_write(id: u64, data: String, app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(r) = remote(&app.state::<AppState>()) {
            let answer = r.client.call("terminal_write", json!({"id":id,"data":data}))?;
            return Ok(answer.as_str().map(str::to_owned));
        }
        // Input is registered before process spawn, so terminal queries can be answered during startup.
        lean_ide::prompt_undo::terminal_input(&data_dir(&app)?,&workspace(&app.state::<AppState>())?,id,&data,|data|app.state::<AppState>().sessions.write(id,data))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn terminal_ack(id: u64, bytes: usize, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(r) = remote(&state) {
        return r
            .client
            .notify("terminal_ack", json!({"id":id,"bytes":bytes}));
    }
    state.sessions.ack(id, bytes)
}
#[tauri::command]
async fn terminal_resize(
    id: u64,
    rows: u16,
    cols: u16,
    app: tauri::AppHandle,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(r) = remote(&app.state::<AppState>()) {
            r.client
                .call("terminal_resize", json!({"id":id,"rows":rows,"cols":cols}))?;
            return Ok(());
        }
        app.state::<AppState>().sessions.resize(id, rows, cols)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn stop_terminal(id: u64, drain: bool, app: tauri::AppHandle) -> Result<StopReply, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(warning)=app.state::<agent_commands::AgentState>().failed_cleanup.lock().unwrap().get(&id).cloned(){
            return Ok(StopReply{state:"stopped".into(),warning:Some(warning),cleanup_confirmed:false});
        }
        if let Some(r) = remote(&app.state::<AppState>()) {
            if r.events.lock().unwrap().disconnected {
                r.events.lock().unwrap().terminals.remove(&id);
                app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);
                return Ok(StopReply {
                    cleanup_confirmed:false,
                    state: "stopped",
                    warning: Some("WSL helper disconnected.".into()),
                });
            }
            let starting = {
                let mut slots = r.events.lock().unwrap();
                let starting = slots.starting.contains(&id);
                if starting {
                    slots.cancelled.insert(id);
                }
                starting
            };
            let reply = r
                .client
                .call("stop_terminal", json!({"id":id,"drain":drain}))?;
            let cancelling = starting || reply["state"] == "cancelling";
            let cleanup_confirmed=!cancelling && reply["cleanupConfirmed"]==true;
            if reply["state"]=="stopped"&&reply["cleanupConfirmed"]!=true {app.state::<agent_commands::AgentState>().failed_cleanup.lock().unwrap().insert(id,reply["warning"].as_str().unwrap_or("WSL cleanup could not be confirmed. Check source processes and restart TX.").into());}
            if cleanup_confirmed {
                r.events.lock().unwrap().terminals.remove(&id);
                app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);
            }
            return Ok(StopReply {
                cleanup_confirmed,
                state: if cancelling { "cancelling" } else { "stopped" },
                warning: reply["warning"].as_str().map(str::to_owned),
            });
        }
        Ok(match app.state::<AppState>().sessions.stop(id, drain)? {
            Stopped::Cancelling => StopReply {
                cleanup_confirmed:false,
                state: "cancelling",
                warning: None,
            },
            Stopped::Done { warning } => { lean_ide::terminal_bridge::release(id); app.state::<agent_commands::AgentState>().terminals.lock().unwrap().remove(&id);agent_commands::forget_peers(&app.clone(),id);StopReply {
                cleanup_confirmed:true,
                state: "stopped",
                warning,
            }},
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_language(output: Channel<String>, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let settings = settings::load(&config_dir(&app)?)?.language;
        if !settings.enabled {
            return Err("Enable language support in Settings first.".into());
        }
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        if state.cleaning.load(Ordering::Acquire) {
            return Err("Workspace is closing. Try again shortly.".into());
        }
        if let Some(r) = remote(&state) {
            r.events.lock().unwrap().language = Some(output);
            r.client.call(
                "start_language",
                json!({"command":settings.command,"args":settings.args}),
            )?;
            return Ok(());
        }
        let ws = state
            .workspace
            .lock()
            .map_err(|_| "Workspace lock failed")?;
        let ws = ws.as_ref().ok_or("Open a workspace first.")?;
        let mut slot = state.language.lock().map_err(|_| "Language lock failed")?;
        if slot.is_some() {
            return Err("A language server is already running.".into());
        }
        *slot = Some(LanguageSession::start(
            ws.root(),
            &settings.command,
            &settings.args,
            move |message| {
                let _ = output.send(message);
            },
        )?);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn language_write(data: String, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(r) = remote(&app.state::<AppState>()) {
            r.client.call("language_write", json!({"data":data}))?;
            return Ok(());
        }
        let input = app
            .state::<AppState>()
            .language
            .lock()
            .map_err(|_| "Language lock failed")?
            .as_ref()
            .ok_or("Language server is not running")?
            .input();
        input.write(&data)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn stop_language(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(r) = remote(&app.state::<AppState>()) {
            if r.events.lock().unwrap().disconnected {
                r.events.lock().unwrap().language.take();
                return Ok(());
            }
            if let Err(error) = r.client.call("stop_language", json!({})) {
                if !r.events.lock().unwrap().disconnected {
                    return Err(error);
                }
            }
            r.events.lock().unwrap().language.take();
            return Ok(());
        }
        let old = app
            .state::<AppState>()
            .language
            .lock()
            .map_err(|_| "Language lock failed")?
            .take();
        if let Some(mut server) = old {
            server.stop()?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}
fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}
/// Drafts and workflow history belong to one window; accounts, settings and checkpoints are shared.
pub(crate) fn window_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.try_state::<Slot>()
        .map(|slot| slot.directory().to_path_buf())
        .ok_or("Window storage is not ready.".into())
}
#[tauri::command]
async fn read_settings(app: tauri::AppHandle) -> Result<SettingsFile, String> {
    tauri::async_runtime::spawn_blocking(move || settings::read_settings(&config_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn write_settings(
    text: String,
    expected: String,
    app: tauri::AppHandle,
) -> Result<SettingsFile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        settings::write_settings_checked(&config_dir(&app)?, &text, &expected)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn archive_terminal_checkpoints(reset:bool,app:tauri::AppHandle,window:tauri::Webview)->Result<String,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    let directory=data_dir(&app)?.join("terminal-checkpoints");
    if reset{return settings::archive(&directory,true).map(|path|path.unwrap_or_else(||"No checkpoint file remained.".into()));}
    let text=settings::read_recovery(&directory)?.text;
    let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let archive=directory.join(format!("recovery-{stamp}.json"));
    std::fs::create_dir_all(&directory).map_err(|e|e.to_string())?;
    use std::io::Write;
    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(&archive).map_err(|e|e.to_string())?;
    file.write_all(text.as_bytes()).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?;
    if reset{settings::write_recovery(&directory,"[]")?;}
    Ok(archive.to_string_lossy().into_owned())
}
#[tauri::command]
async fn read_terminal_checkpoints(app:tauri::AppHandle,window:tauri::Webview)->Result<Recovery,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    settings::read_recovery(&data_dir(&app)?.join("terminal-checkpoints"))
}
#[tauri::command]
async fn write_terminal_checkpoints(text:String,touched:Vec<u64>,removed:Vec<u64>,app:tauri::AppHandle,window:tauri::Webview)->Result<(),String>{
    if window.label()!="main"||text.len()>2*1024*1024{return Err("Terminal checkpoint exceeds its limit or window scope.".into());}
    tauri::async_runtime::spawn_blocking(move||windows::write_checkpoints(&data_dir(&app)?.join("terminal-checkpoints"),&text,&touched,&removed)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn terminal_continue(given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("terminal_continue",given);}
    lean_ide::terminal_bridge::continue_info(&data_dir(&app)?.join("terminal-sessions"),workspace(&state)?.root(),&given)}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn terminal_tools_state(id:u64,hint:Option<String>,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("terminal_tools_state",json!({"id":id,"hint":hint}));}
    lean_ide::terminal_bridge::state(&data_dir(&app)?.join("terminal-sessions"),id,workspace(&state)?.root(),hint.as_deref())}).await.map_err(|e|e.to_string())?
}
/// The "AIs can talk" switch and what the window knows about its AI terminals. Returns the message log.
#[tauri::command]
async fn terminal_talk(given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("terminal_talk",given);}
    let given=serde_json::from_value(given).map_err(|e|e.to_string())?;
    lean_ide::terminal_talk::sync(&data_dir(&app)?.join("terminal-sessions"),workspace(&state)?.root(),given)}).await.map_err(|e|e.to_string())?
}
/// Saved messages between the AIs of the open project. Display only; never a delivery queue.
#[tauri::command]
async fn terminal_talk_history(mut given: Value, app: tauri::AppHandle, window: tauri::Webview) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    let far = remote(&app.state::<AppState>());
    let near = if far.is_none() { Some(workspace(&app.state::<AppState>())?) } else { None };
    let expected = given["project"].as_str().ok_or("Missing project.")?;
    let actual = far.as_ref().map(|r| r.public.clone())
        .or_else(|| near.as_ref().map(|w| w.root().to_string_lossy().into_owned()));
    if actual.as_deref() != Some(expected) { return Err("Another project is open now.".into()); }
    if let Some(r) = far {
        given["project"] = json!(r.root);
        return remote_call(r, "terminal_talk_history", given).await;
    }
    let base = data_dir(&app)?.join("terminal-sessions");
    let root = near.ok_or("No project is open.")?.root().to_path_buf();
    let request = serde_json::from_value(given).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || lean_ide::terminal_talk::history(&base, &root, request)).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn terminal_talk_export(app: tauri::AppHandle, window: tauri::Webview, text: String) -> Result<bool, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    lean_ide::terminal_talk::export_markdown(app, text).await
}
/// One question to several accounts, and tasks at a planned time, for the project that `project` names.
#[tauri::command]
async fn asks(project: String, mut given: Value, app: tauri::AppHandle, window: tauri::Webview) -> Result<Value, String> {
    given["started"] = json!(lean_ide::asks::process_started());
    if window.label() != "main" { return Err("Main window only.".into()); }
    let far = remote(&app.state::<AppState>());
    let near = if far.is_none() { Some(workspace(&app.state::<AppState>())?) } else { None };
    if far.as_ref().map(|r| r.public.clone()).or_else(|| near.as_ref().map(|w| w.root().to_string_lossy().into_owned())).as_deref() != Some(&project) { return Err("Another project is open now.".into()); }
    if let Some(ids) = given.get("accountIds").and_then(Value::as_array).cloned() {
        let runtime = far.as_ref().and_then(|r| wsl::parse_public_root(&r.public)).map(|(d, _)| format!("wsl:{d}")).unwrap_or_else(|| "native".into());
        // A planned task whose account is gone says so. A question needs every account that was chosen.
        let optional = given["action"] == "due" || given["action"] == "now";
        let own = app.clone();
        given["accounts"] = tauri::async_runtime::spawn_blocking(move || {
            let mut out = vec![];
            for id in ids { match agent_commands::terminal_account(&own, id.as_str().ok_or("Choose an account.")?, &runtime) { Ok(a) => out.push(serde_json::to_value(a.0).map_err(|e| e.to_string())?), Err(e) if optional && e == "Account not found." => {}, Err(e) => return Err(e) } }
            Ok::<_, String>(json!(out))
        }).await.map_err(|e| e.to_string())??;
    }
    // Measured here and now, by the clock that the planned time belongs to. WSL may have another one after a sleep.
    if let Some(at) = given["at"].as_u64() {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        // The clock was set back meanwhile, so it is not time yet.
        if now < at { given["action"] = json!("view"); }
        given["late"] = json!(now.saturating_sub(at).div_ceil(1000));
    }
    if let Some(r) = far { return remote_call(r, "asks", given).await; }
    let base = data_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || lean_ide::asks::run(&base, &near.ok_or("No project is open.")?, &given)).await.map_err(|e| e.to_string())?
}
/// The team board of the project that `project` names. Never of another one that was opened meanwhile.
#[tauri::command]
async fn terminal_board(project:String,given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    const OTHER:&str="Another project is open now.";
    if let Some(r)=remote(&state){if r.public!=project{return Err(OTHER.into());}return r.client.call("terminal_board",given);}
    let ws=workspace(&state)?;if ws.root().to_string_lossy()!=project{return Err(OTHER.into());}
    lean_ide::terminal_board::user(&data_dir(&app)?.join("terminal-sessions"),ws.root(),&given)}).await.map_err(|e|e.to_string())?
}
/// Files that one AI has taken and another one wants. Only the user's click lets the second one through.
#[tauri::command]
async fn file_guard(project:String,given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    const OTHER:&str="Another project is open now.";
    if let Some(r)=remote(&state){if r.public!=project{return Err(OTHER.into());}return r.client.call("file_guard",given);}
    let ws=workspace(&state)?;if ws.root().to_string_lossy()!=project{return Err(OTHER.into());}
    lean_ide::file_guard::run(&data_dir(&app)?.join("terminal-sessions"),ws.root(),&given)}).await.map_err(|e|e.to_string())?
}
/// What the AIs may do in TX. `given.project` names the project that `publish` and `take` are for.
#[tauri::command]
async fn terminal_control(given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    const OTHER:&str="Another project is open now.";
    let scoped=given["action"]=="publish"||given["action"]=="take";
    if let Some(r)=remote(&state){if scoped&&given["project"].as_str()!=Some(r.public.as_str()){return Err(OTHER.into());}return r.client.call("terminal_control",given);}
    let ws=if scoped{Some(workspace(&state)?)}else{None};
    if ws.as_ref().is_some_and(|w|given["project"].as_str()!=Some(&*w.root().to_string_lossy())){return Err(OTHER.into());}
    lean_ide::terminal_control::window(&data_dir(&app)?.join("terminal-sessions"),ws.as_ref().map(|w|w.root()),&given)}).await.map_err(|e|e.to_string())?
}
/// What the CLIs last reported about the subscriptions of these terminals.
#[tauri::command]
async fn terminal_usage(ids:Vec<u64>,app:tauri::AppHandle)->Result<Value,String>{
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("terminal_usage",json!({"ids":ids}));}
    lean_ide::terminal_usage::view(&data_dir(&app)?.join("terminal-sessions"),workspace(&state)?.root(),&ids,lean_ide::terminal_talk::now())}).await.map_err(|e|e.to_string())?
}
/// Rules and connections for every AI. They belong to the user, not to a project, so they are always on this computer.
#[tauri::command]
async fn shared_setup(given: Value, app: tauri::AppHandle) -> Result<lean_ide::shared_setup::Shared, String> {
    tauri::async_runtime::spawn_blocking(move || lean_ide::shared_setup::run(&data_dir(&app)?, &given)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
async fn shared_connection_status(name:String,account_id:String,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();let shared=lean_ide::shared_setup::load(&data_dir(&app)?)?;
        let runtime=remote(&state).and_then(|r|wsl::parse_public_root(&r.public)).map(|(d,_)|format!("wsl:{d}")).unwrap_or_else(||"native".into());
        let (account,_)=agent_commands::terminal_account(&app,&account_id,&runtime)?;
        if let Some(r)=remote(&state){return r.client.call("shared_connection_status",json!({"name":name,"account":account,"shared":shared}));}
        lean_ide::shared_setup::connection_status(&shared,&account,workspace(&state)?.root(),&name)
    }).await.map_err(|_|"TX could not check this connection.".to_string())?
}
/// Cost of a long run, learned from finished tasks on this PC. Never money.
#[tauri::command]
async fn usage_cost(given:Value,app:tauri::AppHandle)->Result<Value,String>{
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("usage_cost",json!({"given":given}));}
    lean_ide::usage_cost::view(&data_dir(&app)?.join("orchestration").join("accounts"),&given)}).await.map_err(|e|e.to_string())?
}
/// Token history already saved by the CLIs on this computer. Numbers only.
#[tauri::command]
async fn usage_history(days:Option<u32>,today:Option<String>,account:Option<String>,project:Option<String>,provider:Option<String>,app:tauri::AppHandle)->Result<Value,String>{
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    let accounts=lean_ide::account_homes::accounts_of(&data_dir(&app)?);
    if let Some(r)=remote(&state){return r.client.call("usage_history",json!({"accounts":accounts,"days":days,"today":today,"account":account,"project":project,"provider":provider}));}
    lean_ide::usage_history::view(&data_dir(&app)?.join("orchestration").join("accounts"),&accounts,lean_ide::usage_history::Ask{days,today,account,project,provider})}).await.map_err(|e|e.to_string())?
}
/// Search what the user and the AIs wrote. Nothing is sent to an AI.
#[tauri::command]
async fn search_all(project:String,mut given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();
        // Only the starting search needs the accounts, always from TX's own list.
        if let Some(asked)=given.as_object_mut(){asked.remove("accounts");if !matches!(asked.get("action").and_then(Value::as_str),Some("more"|"open"|"stop")){asked.insert("accounts".into(),lean_ide::account_homes::accounts_of(&data_dir(&app)?).into());}}
        if let Some(r)=remote(&state){if r.public!=project{return Err("Another project is open now.".into());}return r.client.call("search_all",json!({"project":project,"given":given}));}
        let open=workspace(&state)?.root().to_string_lossy().into_owned();
        if open!=project && !project.is_empty(){return Err("Another project is open now.".into());}
        lean_ide::search_all::request(&data_dir(&app)?,&open,&given)
    }).await.map_err(|e|e.to_string())?
}
/// Unrestricted local projection is main-window-only. Machines uses the separate limited remote projection.
#[tauri::command]
async fn terminal_conversation(id:u64,seen:String,app:tauri::AppHandle,window:tauri::Webview)->Result<Option<lean_ide::terminal_conversation::Conversation>,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();
        if remote(&state).is_some(){return Ok(None);}
        let ws=workspace(&state)?; let root=ws.root().to_path_buf();
        let answer=lean_ide::terminal_conversation::read(&data_dir(&app)?.join("terminal-sessions"),&root,id,&seen);
        if remote(&state).is_some() || workspace(&state)?.root()!=root{return Ok(None);}
        Ok(answer)
    }).await.map_err(|_|"Could not read this conversation.".to_string())?
}
#[tauri::command]
async fn terminal_picture(id:u64,key:String,app:tauri::AppHandle,window:tauri::Webview)->Result<tauri::ipc::Response,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{
        let state=app.state::<AppState>();
        if remote(&state).is_some(){return Err("Chat pictures are not available in WSL yet.".into());}
        let ws=workspace(&state)?;let root=ws.root().to_path_buf();
        let bytes=lean_ide::terminal_conversation::picture(&data_dir(&app)?.join("terminal-sessions"),&root,id,&key).ok_or("This picture is no longer available.")?;
        if remote(&state).is_some() || workspace(&state)?.root()!=root{return Err("Another project is open now.".into());}
        Ok(tauri::ipc::Response::new(bytes))
    }).await.map_err(|_|"Could not read this picture.".to_string())?
}
/// How full the chats are, and the handoff to a fresh session.
#[tauri::command]
async fn terminal_fresh(given:Value,app:tauri::AppHandle,window:tauri::Webview)->Result<Value,String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();
    if let Some(r)=remote(&state){return r.client.call("terminal_fresh",given);}
    lean_ide::terminal_fresh::run(&data_dir(&app)?.join("terminal-sessions"),workspace(&state)?.root(),&given,lean_ide::terminal_talk::now())}).await.map_err(|e|e.to_string())?
}
#[tauri::command]
async fn terminal_peer_authorize(id:u64,account_id:String,allow:bool,app:tauri::AppHandle,window:tauri::Webview)->Result<(),String>{
    if window.label()!="main"{return Err("Main window only.".into());}
    tauri::async_runtime::spawn_blocking(move||{let state=app.state::<AppState>();if let Some(r)=remote(&state){r.client.call("terminal_peer_authorize",json!({"id":id,"accountId":account_id,"allow":allow}))?;return Ok(());}
    lean_ide::terminal_bridge::authorize(&data_dir(&app)?.join("terminal-sessions"),id,workspace(&state)?.root(),&account_id,allow)}).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn read_recovery(app: tauri::AppHandle) -> Result<Recovery, String> {
    tauri::async_runtime::spawn_blocking(move || settings::read_recovery(&window_dir(&app)?))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn write_recovery(text: String, app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || settings::write_recovery(&window_dir(&app)?, &text))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn archive_user_file(
    recovery: bool,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = if recovery {
            window_dir(&app)?
        } else {
            config_dir(&app)?
        };
        settings::archive(&directory, recovery)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Detach at once, so terminals of a reloaded page are unaffected, then stop on a worker.
#[tauri::command]
async fn updates(app: tauri::AppHandle, window: tauri::Webview, state: State<'_, lean_ide::updates::desktop::Updates>, action: String) -> Result<Value,String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    lean_ide::updates::desktop::action(app,state,action,cleanup).await
}

fn cleanup(app: &tauri::AppHandle) {
    lean_ide::live_speech::shutdown();
    if let (Ok(base),Ok(ws))=(data_dir(app),workspace(&app.state::<AppState>())){let _=lean_ide::task_records::stop_owned(&base,ws.root());}
    if let Some(setup)=app.try_state::<lean_ide::easy_setup::Sessions>(){setup.cancel(None);}
    machines_left(app);
    let (machine_app,(sender,closed))=(app.clone(),std::sync::mpsc::sync_channel(1));
    std::thread::spawn(move||{
        let _=machines_close(&machine_app);
        let _=sender.send(());
    });
    let _=closed.recv_timeout(std::time::Duration::from_secs(4));
    // Whatever ends this page also closes the way in from other devices.
    // TX waits a moment for Tailscale, because after the last window nobody is left to finish it.
    if let Some(state) = app.try_state::<RemoteAccess>() {
        state.ended.fetch_add(1, Ordering::AcqRel);
        if let Ok(running) = state.running.lock() { if let Some((door, _)) = running.as_ref() { door.stop.store(true, Ordering::Release); } }
        let (own, (sender, done)) = (app.clone(), std::sync::mpsc::sync_channel(1));
        std::thread::spawn(move || { let _ = remote_close(&own); let _ = sender.send(()); });
        let _ = done.recv_timeout(std::time::Duration::from_secs(4));
    }
    agent_commands::stop_all(app);
    agent_commands::forget_all(&app.clone());
    lean_ide::terminal_talk::off();
    let state = app.state::<AppState>();
    if state.cleaning.swap(true, Ordering::AcqRel) {
        return;
    }
    // These locks protect only small slots. Never wait for language spawn or watcher teardown here.
    let remote = state.remote.lock().unwrap().take();
    let detached = state.sessions.detach_all();
    let app = app.clone();
    std::thread::spawn(move || {
        // Explicit stop breaks pending calls even when their Arc keeps the client alive.
        if let Some(remote) = remote {
            let _ = remote.client.stop();
        }
        // Another window can continue a conversation only once its terminal is confirmed stopped.
        // WSL terminals are owned by their helper.
        detached.stop().into_iter().for_each(lean_ide::terminal_bridge::release);
        let state = app.state::<AppState>();
        let _switch = state.switch.lock().unwrap();
        // An operation already inside the switch lock may have installed a resource after detachment.
        let late_remote = { state.remote.lock().unwrap().take() };
        if let Some(remote) = late_remote {
            let _ = remote.client.stop();
        }
        state.sessions.detach_all().stop().into_iter().for_each(lean_ide::terminal_bridge::release);
        let watch = state.watch.lock().unwrap().take();
        let language = state.language.lock().unwrap().take();
        drop(watch);
        drop(language);
        state.cleaning.store(false, Ordering::Release);
    });
}

fn main() {
    #[cfg(windows)] display_native::wait_for_parent();
    lean_ide::asks::process_started();
    if lean_ide::terminal_bridge::main_if_requested() { return; }
    if lean_ide::agent_process::worker_main_if_requested() { return; }
    let context = tauri::generate_context!();
    // Starting TX again returns to the window that keeps running in the background.
    #[cfg(windows)]
    if std::env::args().len() == 1 {
        let base = std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join(&context.config().identifier));
        if base.is_some_and(|base| windows::last_hidden(&base).is_some_and(|w| windows::front(&base, &w))) { return; }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(lean_ide::updates::desktop::Updates::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let base = app.path().app_data_dir()?;
            lean_ide::terminal_talk::prune_history(&base.join("terminal-sessions"));
            let live=app.handle().clone();
            lean_ide::terminal_live::install(Arc::new(move|project,event|{
                let state=live.state::<AppState>();
                if !state.cleaning.load(Ordering::Acquire) && remote(&state).is_none() && workspace(&state).is_ok_and(|ws|ws.root()==project) {
                    let _=live.emit_to("main","conversation-live",event);
                }
            }));
            let display_slot = { #[cfg(windows)] { display_native::slot() } #[cfg(not(windows))] { None::<usize> } };
            let slot = if let Some(index) = display_slot {
                Slot::acquire_index(&base, index)
            } else if std::env::args().any(|a| a == "--recover") {
                Slot::recover(&base)
            } else if requested_folder(std::env::args()).is_some_and(|p| !p.is_empty()) {
                Slot::acquire_clean(&base)
            } else {
                Slot::acquire(&base)
            }?;
            // A crash may have left the way in open in Tailscale. This window holds that number now.
            app.manage(slot);
            app.manage(RemoteAccess::default());
            app.manage(Machines::default());
            // It has its turn before the page can switch anything on.
            let (own, (sender, begun)) = (app.handle().clone(), std::sync::mpsc::sync_channel(1));
            std::thread::spawn(move || {
                let state = own.state::<RemoteAccess>();
                let Ok(_turn) = state.turn.lock() else { return };
                let _ = sender.send(());
                let _ = remote_off(&own);
            });
            let _ = begun.recv_timeout(std::time::Duration::from_secs(2));
            // Tauri would shrink the page with a minimized window, and every terminal in it to a few columns.
            #[cfg(windows)]
            if let Some(view) = app.get_webview("main") { view.set_auto_resize(false)?; allow_paste(&view); display_native::install(&view, app.handle().clone(), base.clone(), app.state::<Slot>().index())?; }
            Ok(())
        })
        .manage(Startup(Mutex::new(requested_folder(std::env::args()))))
        .manage(AppState::default())
        .manage(lean_ide::easy_setup::Sessions::default())
        .manage(agent_commands::AgentState::default())
        .manage(agent_commands::chat::ChatState::default())
        .invoke_handler(tauri::generate_handler![
            display_restarted,
            git_control,
            prompt_undo,
            usage_history,
            shared_setup,
            shared_connection_status,
            usage_cost,
            updates, autostart_state, autostart_set,
            agent_commands::agent_accounts_list,
            agent_commands::agent_accounts_save,
            agent_commands::agent_accounts_delete,
            agent_commands::agent_secret_put,
            agent_commands::agent_models,
            agent_commands::agent_runs_list,
            agent_commands::agent_run_get,
            agent_commands::agent_run_check,
            agent_commands::chat::chat_turn,
            agent_commands::chat::chat_stop,
            agent_commands::agent_run_start,
            agent_commands::agent_run_control,
            list_wsl_distributions,
            web_preview::site_preview,
            web_preview::save_picture,
            web_preview::dictate,
            start_language,
            language_write,
            stop_language,
            windows_build_number,
            open_workspace,
            list_directory,
            read_file,
            read_document,
            save_file,
            git_changes,
            git_diff,
            local_ai,
            live_speech,
            library,
            open_link,
            remote_access,
            machines,
            git_stage,
            git_branch,
            git_compare,
            git_revert,
            close_workspace,
            open_window,
            announce_project,
            focus_project,
            hide_window,
            checkpoints,
            checkpoint_restore,
            notify_user,
            keep_awake,
            secret,
            builds,
            pull_requests,
            startup_folder,
            abandoned_drafts,
            create_entry,
            rename_entry,
            trash_entry,
            copy_entry,
            build_label,
            reveal_entry,
            search_workspace,
            read_image,
            watch_workspace,
            start_terminal,
            terminal_write,
            terminal_ack,
            terminal_resize,
            stop_terminal,
            archive_user_file,
            read_settings,
            write_settings,
            archive_terminal_checkpoints,
            read_terminal_checkpoints,
            write_terminal_checkpoints,
            terminal_tools_state,
            terminal_continue,
            terminal_peer_authorize,
            terminal_talk,
            terminal_talk_history,
            terminal_talk_export,
            asks,
            terminal_board,
            file_guard,
            terminal_control,
            terminal_usage,
            search_all,
            terminal_conversation,
            task_records,
            terminal_picture,
            terminal_fresh,
            challenge,
            project_look,
            copies,
            project_apply,
            project_create,
            easy_setup_begin, easy_setup_step, easy_setup_cancel, easy_setup_folder,
            read_recovery,
            write_recovery
        ])
        .on_window_event(|window, event| {
            #[cfg(windows)] if display_native::active() { return; }
            #[cfg(windows)]
            if let (tauri::WindowEvent::Resized(size), Some(view), "main") = (event, window.app_handle().get_webview("main"), window.label()) {
                // Minimizing and restoring both arrive as a new size.
                let minimized = window.is_minimized().unwrap_or(false);
                if !minimized && size.width > 0 && size.height > 0 {
                    let _ = view.set_bounds(tauri::Rect { position: tauri::PhysicalPosition::new(0, 0).into(), size: (*size).into() });
                }
                rest(&view, minimized || !window.is_visible().unwrap_or(true));
                if minimized { let _ = view.emit("tx-minimized", ()); }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                web_preview::close(window.app_handle(), None);
                cleanup(window.app_handle());
            }
        })
        .on_page_load(|webview, payload| {
            #[cfg(windows)] if display_native::active() { return; }
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                web_preview::close(webview.app_handle(), None);
                cleanup(webview.app_handle());
            }
        })
        .run(context)
        .expect("Could not start TX");
}

#[cfg(test)]
mod routing_tests {
    #[test]
    fn only_the_own_page_may_read_the_clipboard() {
        assert!(super::own_page("http://tauri.localhost/") && super::own_page("https://tauri.localhost"));
        for other in ["http://tauri.localhost.evil.test/", "http://localhost:5173/", "null", ""] { assert!(!super::own_page(other), "{other}"); }
    }
    use super::*;
    #[test]
    fn disconnect_reports_root_once_releases_sessions_and_language() {
        use std::sync::atomic::AtomicUsize;
        let notices = Arc::new(AtomicUsize::new(0));
        let life_count = notices.clone();
        let language_count = notices.clone();
        let mut events = RemoteEvents {
            public_root: "wsl://archlinux/home/me/project".into(),
            ..Default::default()
        };
        events.terminals.insert(
            7,
            (
                Channel::new(|_| Ok(())),
                Channel::new(move |_| {
                    life_count.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                }),
            ),
        );
        events.language = Some(Channel::new(move |_| {
            language_count.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }));
        events.starting.insert(7);
        events.cancelled.insert(7);
        let payload = events.disconnect("connection closed".into()).unwrap();
        assert_eq!(payload.root, "wsl://archlinux/home/me/project");
        assert_eq!(payload.message, "connection closed");
        assert!(
            events.terminals.is_empty()
                && events.starting.is_empty()
                && events.cancelled.is_empty()
        );
        assert!(events.language.is_none());
        assert_eq!(notices.load(Ordering::SeqCst), 2);
        assert!(events.disconnect("duplicate".into()).is_none());
        assert_eq!(notices.load(Ordering::SeqCst), 2);
    }
}

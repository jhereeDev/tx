//! A local development website beside the code: a second web view inside TX's window, without any app rights.
//! Capabilities name the web view `main`, never the window, so this page gets none of them. What TX learns from the
//! page comes from the browser engine's own inspection, not from code in the page. It is still untrusted text.
use lean_ide::wsl;
use serde_json::{json, Value};
use std::{sync::{mpsc, Mutex}, time::Duration};
use tauri::{webview::{NewWindowResponse, WebviewBuilder}, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl};

pub const LABEL: &str = "site-preview";
/// Which opening the page belongs to, and the newest one that was closed. Late requests of an older one do nothing.
struct Turn { open: u64, closed: u64 }
static TURN: Mutex<Turn> = Mutex::new(Turn { open: 0, closed: 0 });
const GONE: &str = "This preview was closed.";
/// The element the user points at next is sent here. Dropping the sender cancels.
static PICK: Mutex<Option<(u64, mpsc::Sender<i64>)>> = Mutex::new(None);

fn local_url(text: &str) -> Result<Url, String> {
    let url = Url::parse(text)
        .map_err(|_| "Enter a full local URL, such as http://localhost:3000.".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Preview requires HTTP or HTTPS without credentials.".into());
    }
    // Inspect the original authority too: URL parsing normalizes numeric host aliases and removes
    // explicit default ports. Accept only the three literal loopback spellings with a named port.
    let authority = text
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or(""))
        .unwrap_or("");
    let (host, port) = authority
        .rsplit_once(':')
        .ok_or("Include the development server's port.")?;
    if !matches!(host, "localhost" | "127.0.0.1" | "[::1]")
        || port.is_empty()
        || !port.bytes().all(|c| c.is_ascii_digit())
        || port.parse::<u16>().ok().filter(|p| *p > 0).is_none()
    {
        return Err("Use localhost, 127.0.0.1 or [::1] with a port from 1 to 65535.".into());
    }
    Ok(url)
}

fn same_origin(candidate: &Url, original: &Url) -> bool {
    candidate.origin() == original.origin()
        && candidate.username().is_empty()
        && candidate.password().is_none()
}

fn place(given: &Value) -> Result<Rect, String> {
    let n = |name: &str| given[name].as_f64().filter(|v| v.is_finite() && (0.0..=20_000.0).contains(v)).ok_or("Invalid preview size.");
    Ok(Rect { position: PhysicalPosition::new(n("x")?, n("y")?).into(), size: PhysicalSize::new(n("width")?.max(1.0), n("height")?.max(1.0)).into() })
}
#[cfg(windows)]
fn core(view: &tauri::webview::PlatformWebview) -> windows_core::Result<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2> { unsafe { view.controller().CoreWebView2() } }
/// One request to the browser engine's inspection interface.
#[cfg(windows)]
fn ask(view: &Webview, method: &str, given: Value) -> Result<Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler as Done;
    use windows_core::HSTRING;
    let (send, receive) = mpsc::channel::<Result<String, String>>();
    let (name, text) = (HSTRING::from(method), HSTRING::from(given.to_string()));
    view.with_webview(move |view| {
        let failed = send.clone();
        // SAFETY: Tauri runs this on the thread that owns the web view.
        let asked = core(&view).and_then(|core| unsafe {
            core.CallDevToolsProtocolMethod(&name, &text, &Done::create(Box::new(move |code, text| { let _ = send.send(code.map(|_| text).map_err(|e| e.to_string())); Ok(()) })))
        });
        if let Err(e) = asked { let _ = failed.send(Err(e.to_string())); }
    }).map_err(|e| e.to_string())?;
    let text = receive.recv_timeout(Duration::from_secs(10)).map_err(|_| "The preview did not answer.")??;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}
#[cfg(not(windows))]
fn ask(_: &Webview, _: &str, _: Value) -> Result<Value, String> { Err("The preview needs Windows.".into()) }
/// The engine reports a clicked element here while picking is on.
#[cfg(windows)]
fn listen(view: &Webview) -> Result<(), String> {
    use webview2_com::{take_pwstr, DevToolsProtocolEventReceivedEventHandler as Received};
    view.with_webview(|view| {
        // SAFETY: Tauri runs this on the thread that owns the web view; the handler lives as long as the view.
        let _ = core(&view).and_then(|core| unsafe {
            let mut token = 0;
            core.GetDevToolsProtocolEventReceiver(windows_core::w!("Overlay.inspectNodeRequested"))?.add_DevToolsProtocolEventReceived(&Received::create(Box::new(|_, args| {
                let mut text = windows_core::PWSTR::null();
                if let Some(args) = args { args.ParameterObjectAsJson(&mut text)?; }
                let node = serde_json::from_str::<Value>(&take_pwstr(text)).ok().and_then(|v| v["backendNodeId"].as_i64());
                if let (Some(node), Ok(mut pick)) = (node, PICK.lock()) { if let Some((_, send)) = pick.take() { let _ = send.send(node); } }
                Ok(())
            })), &mut token)
        });
    }).map_err(|e| e.to_string())
}
#[cfg(not(windows))]
fn listen(_: &Webview) -> Result<(), String> { Ok(()) }

/// Page text as one short line, without control or invisible formatting characters.
fn line(text: &str, most: usize) -> String {
    let text: String = text.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !c.is_control() && !matches!(*c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')).collect();
    let text = text.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    if text.chars().count() > most { text.chars().take(most).collect::<String>() + "…" } else { text }
}
fn words(node: &Value, out: &mut String) {
    if out.len() > 2000 || ["SCRIPT", "STYLE", "TEXTAREA", "NOSCRIPT", "TEMPLATE"].contains(&node["nodeName"].as_str().unwrap_or("")) { return; }
    if node["nodeType"] == 3 { out.push(' '); out.push_str(node["nodeValue"].as_str().unwrap_or("")); }
    for child in node["children"].as_array().into_iter().flatten() { words(child, out); }
}
fn attr(node: &Value, name: &str) -> Option<String> {
    let list: Vec<&str> = node["attributes"].as_array().into_iter().flatten().map(|v| v.as_str().unwrap_or("")).collect();
    list.chunks_exact(2).find(|pair| pair[0] == name).map(|pair| line(pair[1], 160)).filter(|text| !text.is_empty())
}
fn quoted_attr(text: &str) -> String { text.replace('\\', "\\\\").replace('"', "\\\"") }
/// A selector built only from attributes the engine already read. Never a field value.
fn selector(node: &Value) -> String {
    let tag = line(&node["nodeName"].as_str().unwrap_or("element").to_lowercase(), 40);
    if let Some(id) = attr(node, "id") {
        let safe = !id.starts_with(|c: char| c.is_ascii_digit()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        return if safe { format!("#{id}") } else { format!("[id=\"{}\"]", quoted_attr(&id)) };
    }
    if let Some(test) = attr(node, "data-testid") { return format!("[data-testid=\"{}\"]", quoted_attr(&test)); }
    tag
}
fn role_of(node: &Value) -> String {
    if let Some(role) = attr(node, "role") { return line(&role, 40); }
    match node["nodeName"].as_str().unwrap_or("").to_ascii_lowercase().as_str() {
        "button" => "button".into(),
        "a" => "link".into(),
        "img" => "img".into(),
        "nav" => "navigation".into(),
        "main" => "main".into(),
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => "heading".into(),
        "textarea" => "textbox".into(),
        "select" => "combobox".into(),
        "input" => match attr(node, "type").unwrap_or_default().as_str() {
            "checkbox" => "checkbox".into(),
            "radio" => "radio".into(),
            "submit" | "button" | "reset" => "button".into(),
            _ => "textbox".into(),
        },
        _ => String::new(),
    }
}
/// What helps an AI find the element in the code. Never the value of a field.
fn describe(node: &Value) -> Value {
    let list: Vec<&str> = node["attributes"].as_array().into_iter().flatten().map(|v| v.as_str().unwrap_or("")).collect();
    let mut tag = format!("<{}", line(&node["nodeName"].as_str().unwrap_or("element").to_lowercase(), 40));
    for pair in list.chunks_exact(2).filter(|p| ["id", "class", "name", "type", "role", "aria-label", "alt", "placeholder", "data-testid"].contains(&p[0])) { tag += &format!(" {}=\"{}\"", pair[0], line(pair[1], 160).replace('"', "'")); }
    let mut text = String::new();
    words(node, &mut text);
    json!({"tag": tag + ">", "text": line(&text, 200), "role": role_of(node), "selector": selector(node)})
}
/// Where the part sits on the visible page, in CSS pixels.
fn place_of(quad: &Value) -> Option<Value> {
    let points: Vec<f64> = quad.as_array()?.iter().filter_map(Value::as_f64).collect();
    if points.len() != 8 { return None; }
    let edge = |start: usize| { let all = [points[start], points[start + 2], points[start + 4], points[start + 6]]; (all.iter().copied().fold(f64::MAX, f64::min), all.iter().copied().fold(f64::MIN, f64::max)) };
    let ((left, right), (top, bottom)) = (edge(0), edge(1));
    if right - left < 1.0 || bottom - top < 1.0 { return None; }
    Some(json!({"x": left.round(), "y": top.round(), "width": (right - left).round(), "height": (bottom - top).round()}))
}
/// The document that is shown now: its load and its address.
fn document(view: &Webview) -> Result<(String, String), String> {
    let frame = ask(view, "Page.getFrameTree", json!({}))?;
    let text = |name: &str| frame["frameTree"]["frame"][name].as_str().unwrap_or("").to_owned();
    Ok((text("loaderId"), text("url")))
}
/// What `look` finds, with the address it is from. All of it is from one document, or nothing is given.
fn same(view: &Webview, look: impl FnOnce() -> Result<Value, String>) -> Result<Value, String> {
    let before = document(view)?;
    let mut found = look()?;
    if document(view)? != before { return Err("The page changed at that moment. Try again.".into()); }
    found["url"] = json!(line(&before.1, 500));
    found["load"] = json!(before.0);
    Ok(found)
}
fn picture(view: &Webview, clip: Option<Value>) -> Result<Value, String> {
    let mut given = json!({"format": "png"});
    if let Some(clip) = clip { given["clip"] = clip; }
    let shot = ask(view, "Page.captureScreenshot", given)?;
    Ok(shot["data"].clone())
}
/// The rectangle of an element with a little room around it, inside what is visible.
fn clip(quad: &Value, view: &Value) -> Option<Value> {
    let points: Vec<f64> = quad.as_array()?.iter().filter_map(Value::as_f64).collect();
    if points.len() != 8 { return None; }
    let (width, height) = (view["clientWidth"].as_f64()?, view["clientHeight"].as_f64()?);
    let edge = |start: usize, most: f64| { let all = [points[start], points[start + 2], points[start + 4], points[start + 6]]; ((all.iter().copied().fold(f64::MAX, f64::min) - 12.0).clamp(0.0, most), (all.iter().copied().fold(f64::MIN, f64::max) + 12.0).clamp(0.0, most)) };
    let ((left, right), (top, bottom)) = (edge(0, width), edge(1, height));
    if right - left < 1.0 || bottom - top < 1.0 { return None; }
    Some(json!({"x": left + view["pageX"].as_f64()?, "y": top + view["pageY"].as_f64()?, "width": right - left, "height": bottom - top, "scale": 1}))
}
/// One pick at a time: a new one ends the one before it and waits until its highlight is gone.
static PICKING: Mutex<()> = Mutex::new(());
/// The newest pick the user stopped. Changed only while PICK is locked.
static STOPPED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// `own` numbers this pick, so Stop reaches it even before it is known here.
fn pick(app: &tauri::AppHandle, number: u64, own: u64) -> Result<Value, String> {
    let (send, receive) = mpsc::channel();
    // Known before it waits, so stopping it or leaving the page reaches it there too.
    let view = {
        // Opening and closing hold the same lock, so this pick belongs to the page that is here now.
        let turn = TURN.lock().map_err(|_| "Preview lock failed.")?;
        let mut pick = PICK.lock().map_err(|e| e.to_string())?;
        if turn.open != number || turn.closed >= number || own <= STOPPED.load(std::sync::atomic::Ordering::Relaxed) { return Ok(Value::Null); }
        *pick = Some((own, send));
        app.get_webview(LABEL).ok_or(GONE)?
    };
    let view = &view;
    let _one = PICKING.lock().map_err(|e| e.to_string())?;
    let waiting = || PICK.lock().is_ok_and(|p| p.as_ref().is_some_and(|p| p.0 == own));
    if !waiting() { return Ok(Value::Null); }
    let color = json!({"r": 203, "g": 166, "b": 247, "a": 0.35});
    let mode = |mode: &str| ask(view, "Overlay.setInspectMode", json!({"mode": mode, "highlightConfig": {"showInfo": true, "contentColor": color, "borderColor": {"r": 203, "g": 166, "b": 247, "a": 0.9}}}));
    let started = ask(view, "DOM.enable", json!({})).and_then(|_| ask(view, "Overlay.enable", json!({}))).and_then(|_| ask(view, "DOM.getDocument", json!({"depth": 0}))).and_then(|_| mode("searchForNode"));
    let node = started.and_then(|_| receive.recv_timeout(Duration::from_secs(120)).map_err(|_| String::new()));
    if let Ok(mut pick) = PICK.lock() { if pick.as_ref().is_some_and(|p| p.0 == own) { *pick = None; } }
    // Also takes the highlight away, so it is not in the picture.
    let stopped = mode("none").and_then(|_| ask(view, "Overlay.disable", json!({})));
    let found = node.and_then(|node| {
        stopped?;
        same(view, || {
        let id = json!({"backendNodeId": node});
        let mut found = describe(&ask(view, "DOM.describeNode", json!({"backendNodeId": node, "depth": 12}))?["node"]);
        let model = ask(view, "DOM.getBoxModel", id).ok();
        if let Some(place) = model.as_ref().and_then(|b| place_of(&b["model"]["border"])) { found["box"] = place; }
        let area = model.and_then(|b| ask(view, "Page.getLayoutMetrics", json!({})).ok().and_then(|m| clip(&b["model"]["border"], &m["cssVisualViewport"])));
        if let Some(area) = area { found["image"] = picture(view, Some(area))?; }
        Ok(found)
        })
    });
    let _ = ask(view, "DOM.disable", json!({}));
    match found { Err(e) if e.is_empty() => Ok(Value::Null), other => other }
}
fn open(app: &tauri::AppHandle, given: &Value) -> Result<(), String> {
    let url = local_url(given["url"].as_str().unwrap_or(""))?;
    let number = given["view"].as_u64().ok_or("Invalid preview.")?;
    let mut turn = TURN.lock().map_err(|_| "Preview lock failed.")?;
    if number <= turn.closed || number < turn.open { return Err(GONE.into()); }
    turn.open = number;
    if let Ok(mut pick) = PICK.lock() { *pick = None; }
    let main = app.get_webview("main").ok_or("Main window unavailable.")?;
    // A dev build's main app is also served from loopback. It must never be previewed.
    if same_origin(&url, &main.url().map_err(|e| e.to_string())?) { return Err("The IDE's own origin cannot be opened as a website preview.".into()); }
    if let Some(view) = app.get_webview(LABEL) {
        if view.url().is_ok_and(|now| same_origin(&url, &now)) { return view.navigate(url).map_err(|e| e.to_string()); }
        // The view stays on the address it was made for, so another one needs a new view.
        view.close().map_err(|e| e.to_string())?;
    }
    let bounds = place(given)?;
    let origin = url.clone();
    // Web views that share browser data must be started with the same browser arguments.
    let arguments = app.config().app.windows.first().and_then(|w| w.additional_browser_args.clone()).unwrap_or_default();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url)).additional_browser_args(&arguments).incognito(true).focused(false).disable_drag_drop_handler()
        .on_navigation(move |next| same_origin(next, &origin)).on_new_window(|_, _| NewWindowResponse::Deny).on_download(|_, _| false);
    let view = main.window().add_child(builder, bounds.position, bounds.size).map_err(|e| e.to_string())?;
    listen(&view)
}
/// Closes the page of this opening or an older one; without a number, whatever is open.
pub fn close(app: &tauri::AppHandle, number: Option<u64>) {
    let Ok(mut turn) = TURN.lock() else { return };
    if number.is_some_and(|n| n < turn.open) { return; }
    turn.closed = turn.closed.max(number.unwrap_or(turn.open));
    if let Ok(mut pick) = PICK.lock() { *pick = None; }
    if let Some(view) = app.get_webview(LABEL) { let _ = view.close(); }
}

#[tauri::command]
pub async fn site_preview(given: Value, app: tauri::AppHandle, window: Webview) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let number = given["view"].as_u64().ok_or("Invalid preview.")?;
        let view = || {
            let turn = TURN.lock().map_err(|_| "Preview lock failed.")?;
            if turn.open != number || turn.closed >= number { return Err(GONE.to_string()); }
            app.get_webview(LABEL).ok_or(GONE.to_string())
        };
        let failed = |e: tauri::Error| e.to_string();
        match given["action"].as_str().unwrap_or("") {
            "open" => { open(&app, &given)?; Ok(Value::Null) }
            "place" => {
                let view = view()?;
                if given["visible"] == true { view.set_bounds(place(&given)?).map_err(failed)?; view.show().map_err(failed)?; } else { view.hide().map_err(failed)?; }
                Ok(Value::Null)
            }
            "reload" => { view()?.reload().map_err(failed)?; Ok(Value::Null) }
            "document" => { let view = view()?; let (load, url) = document(&view)?; Ok(json!({"load": load, "url": line(&url, 500)})) }
            "picture" => { let view = view()?; same(&view, || Ok(json!({"image": picture(&view, None)?}))) }
            "pick" => pick(&app, number, given["pick"].as_u64().ok_or("Invalid pick.")?),
            "stop" => {
                let own = given["pick"].as_u64().ok_or("Invalid pick.")?;
                if let Ok(mut pick) = PICK.lock() { STOPPED.fetch_max(own, std::sync::atomic::Ordering::Relaxed); if pick.as_ref().is_some_and(|p| p.0 <= own) { *pick = None; } }
                Ok(Value::Null)
            }
            "close" => { close(&app, Some(number)); Ok(Value::Null) }
            _ => Err("Invalid request.".into()),
        }
    }).await.map_err(|e| e.to_string())?
}
/// Press Win+H, which opens Windows voice typing for the text box that has the focus.
#[tauri::command]
pub fn dictate(window: Webview) -> Result<(), String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    #[cfg(not(windows))]
    { Err("Dictation needs Windows.".into()) }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_LWIN};
        if !window.window().is_focused().unwrap_or(false) { return Err("Click the text box first.".into()); }
        let key = |code: u16, up: bool| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: code, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } } };
        let keys = [key(VK_LWIN, false), key(0x48, false), key(0x48, true), key(VK_LWIN, true)];
        // SAFETY: the array holds four complete keyboard inputs and lives through the call.
        let sent = unsafe { SendInput(keys.len() as u32, keys.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
        if sent == keys.len() as u32 { Ok(()) } else { Err("Windows did not open voice typing. Press Win+H yourself.".into()) }
    }
}
/// A picture from the clipboard, a dropped file or the preview, stored where the AIs of this project can read it.
#[tauri::command]
pub async fn save_picture(project: String, data: Option<String>, file: Option<String>, app: tauri::AppHandle, window: Webview) -> Result<Value, String> {
    if window.label() != "main" { return Err("Main window only.".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match (data, file) {
            (Some(data), None) if data.len() <= lean_ide::images::MOST / 3 * 4 + 8 => wsl::decode(&data).ok_or("This picture is damaged.")?,
            (None, Some(file)) => {
                if std::fs::metadata(&file).map_err(|e| e.to_string())?.len() > lean_ide::images::MOST as u64 { return Err("Pictures can be up to 10 MB.".into()); }
                std::fs::read(&file).map_err(|e| e.to_string())?
            }
            _ => return Err("Pictures can be up to 10 MB.".into()),
        };
        let path = crate::store_picture(&app, &project, &bytes)?;
        Ok(json!({"path": path, "image": wsl::encode(&bytes)}))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_loopback_ports_and_paths_are_accepted() {
        for url in [
            "http://localhost:3000/page?q=1#x",
            "https://127.0.0.1:443/",
            "http://[::1]:8080/",
        ] {
            assert!(local_url(url).is_ok(), "{url}");
        }
    }
    #[test]
    fn remote_credentials_aliases_and_non_web_urls_are_refused() {
        for url in [
            "http://localhost/",
            "http://localhost:0/",
            "http://localhost:65536/",
            "https://example.com:443/",
            "http://localhost.example.com:3000",
            "http://127.1:3000",
            "http://2130706433:3000",
            "http://user@localhost:3000",
            "http://localhost:3000@evil.test",
            "http://tauri.localhost:3000",
            "tauri://localhost:3000",
            "file:///tmp/index.html",
            "javascript:alert(1)",
            "http://localhost:3000\\@evil.test/",
        ] {
            assert!(local_url(url).is_err(), "{url}");
        }
    }
    #[test]
    fn navigation_stays_on_exact_origin() {
        let original = local_url("http://localhost:3000").unwrap();
        assert!(same_origin(
            &Url::parse("http://localhost:3000/next").unwrap(),
            &original
        ));
        for url in [
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "https://localhost:3000",
            "http://x@localhost:3000",
            "about:blank",
            "file:///tmp/a",
        ] {
            assert!(!same_origin(&Url::parse(url).unwrap(), &original), "{url}");
        }
    }
    #[test]
    fn page_text_is_short_plain_and_without_field_values() {
        let node = json!({"nodeName": "FORM", "nodeType": 1, "attributes": ["class", "pay\u{1b}[31m \"x\"", "value", "secret", "onclick", "x()", "id", "a\nb"], "children": [
            {"nodeType": 3, "nodeValue": " Pay\n now\u{202e} "}, {"nodeName": "INPUT", "nodeType": 1, "attributes": ["value", "4111"]},
            {"nodeName": "SCRIPT", "nodeType": 1, "children": [{"nodeType": 3, "nodeValue": "steal()"}]}, {"nodeName": "TEXTAREA", "nodeType": 1, "children": [{"nodeType": 3, "nodeValue": "private"}]}]});
        assert_eq!(describe(&node), json!({"tag": "<form class=\"pay[31m 'x'\" id=\"a b\">", "text": "Pay now", "role": "", "selector": "[id=\"a b\"]"}));
        assert_eq!(line(&"x".repeat(50), 10), "x".repeat(10) + "…");
    }
    #[test]
    fn a_comment_names_the_part_without_a_field_value() {
        let node = json!({"nodeName": "BUTTON", "nodeType": 1, "attributes": ["id", "buy", "role", "button", "value", "secret"], "children": [
            {"nodeType": 3, "nodeValue": "Buy now"}]});
        let seen = describe(&node);
        assert_eq!(seen["role"], "button");
        assert_eq!(seen["selector"], "#buy");
        assert_eq!(seen["text"], "Buy now");
        assert!(!seen.to_string().contains("secret"));
        let spaced = json!({"nodeName": "DIV", "nodeType": 1, "attributes": ["id", "a b"], "children": []});
        assert_eq!(describe(&spaced)["selector"], "[id=\"a b\"]");
    }
    #[test]
    fn the_preview_page_gets_no_app_rights() {
        let caps: Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        assert_eq!(caps["webviews"], json!(["main"]));
        assert!(!caps.to_string().contains("site-preview"));
    }
    #[test]
    fn an_element_is_cut_out_inside_the_visible_page() {
        let view = json!({"clientWidth": 300, "clientHeight": 200, "pageX": 0, "pageY": 1000});
        assert_eq!(clip(&json!([5, 50, 100, 50, 100, 190, 5, 190]), &view), Some(json!({"x": 0.0, "y": 1038.0, "width": 112.0, "height": 162.0, "scale": 1})));
        assert_eq!(clip(&json!([5, 500, 9, 500, 9, 600, 5, 600]), &view), None);
        assert_eq!(place_of(&json!([5, 50, 100, 50, 100, 190, 5, 190])), Some(json!({"x": 5.0, "y": 50.0, "width": 95.0, "height": 140.0})));
    }
}

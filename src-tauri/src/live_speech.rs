//! Live dictation for Codex and Grok. The Deepgram key stays in TX's Windows secret storage.
//! The window never sees the key. Sound goes out only after the user entered a key.
use futures_util::{SinkExt, StreamExt};
use http::{header::AUTHORIZATION, HeaderValue};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tokio_websockets::{ClientBuilder, Message};

const MOST: usize = 120;
static LIMIT: AtomicU64 = AtomicU64::new(MOST as u64);
const QUERY: &str = "model=nova-3&language=en&interim_results=true&encoding=linear16&sample_rate=16000&channels=1&punctuate=true";
const REAL: &str = "wss://api.deepgram.com/v1/listen";
const QUEUE: usize = 64;
const OWNER_SILENCE: Duration = Duration::from_secs(3);
const SEND_LIMIT: Duration = Duration::from_secs(2);
const MOST_SOUND: usize = 64 * 1024;
const MOST_B64: usize = MOST_SOUND * 4 / 3 + 16;
const TOO_SLOW: &str = "The net is too slow, so dictation stopped.";

static SESSIONS: Mutex<Option<HashMap<String, Arc<Session>>>> = Mutex::new(None);
#[cfg(not(windows))]
static UNIX_KEYS: Mutex<Option<HashMap<std::path::PathBuf, String>>> = Mutex::new(None);

enum Cmd {
    Audio(Vec<u8>),
    Finalize,
    Close,
}

struct Session {
    tx: Mutex<SyncSender<Cmd>>,
    heard: Arc<Mutex<Heard>>,
    beat: Arc<Mutex<Instant>>,
    started: Instant,
    key: String,
}
#[derive(Default)]
struct Heard {
    interim: String,
    finals: Vec<String>,
    error: String,
    closed: bool,
}

pub fn shutdown() {
    end_sessions();
}

pub fn change(base: &Path, given: &Value) -> Result<Value, String> {
    match given["action"].as_str().unwrap_or("") {
        "state" => Ok(json!({"hasKey": has_key(base)?, "warned": base.join("deepgram.warned").is_file()})),
        "put" => {
            put_key(base, given["key"].as_str().unwrap_or(""))?;
            Ok(json!({"hasKey": true}))
        }
        "forget" => {
            end_sessions();
            forget_key(base)?;
            if has_key(base)? {
                return Err("The Deepgram key is still on this PC.".into());
            }
            Ok(json!({"hasKey": false}))
        }
        "warn" => {
            fs::create_dir_all(base).map_err(|_| "TX could not save that the warning was shown.")?;
            fs::write(base.join("deepgram.warned"), b"1").map_err(|_| "TX could not save that the warning was shown.")?;
            Ok(json!({"warned": true}))
        }
        "start" => start(base, given),
        "audio" => audio(given),
        "poll" => poll(given),
        "stop" => stop(given, true),
        "cancel" => stop(given, false),
        _ => Err("Unknown live dictation action.".into()),
    }
}

fn limit() -> u64 {
    LIMIT.load(Ordering::SeqCst)
}

#[cfg(test)]
fn set_test_limit(secs: usize) {
    LIMIT.store(secs as u64, Ordering::SeqCst);
}

fn listen_url(given: &Value) -> Result<String, String> {
    #[cfg(test)]
    {
        if given["test"] == true {
            let url = given["url"].as_str().unwrap_or("");
            if !(url.starts_with("ws://127.0.0.1:") || url.starts_with("ws://localhost:")) {
                return Err("A test address must stay on this PC.".into());
            }
            return Ok(url.to_string());
        }
    }
    if given.get("url").is_some() || given.get("test").is_some() {
        return Err("The Deepgram address is fixed.".into());
    }
    Ok(REAL.to_string())
}

fn start(base: &Path, given: &Value) -> Result<Value, String> {
    let key = get_key(base)?.ok_or("Enter a Deepgram key first.")?;
    let url = listen_url(given)?;
    let full = if url.contains('?') { url } else { format!("{url}?{QUERY}") };
    let (tx, rx) = mpsc::sync_channel(QUEUE);
    let (ready_tx, ready_rx) = mpsc::channel();
    let heard = Arc::new(Mutex::new(Heard::default()));
    let beat = Arc::new(Mutex::new(Instant::now()));
    let heard_thread = heard.clone();
    let beat_thread = beat.clone();
    let key_thread = key.clone();
    thread::spawn(move || run_session(full, key_thread, rx, heard_thread, beat_thread, ready_tx));
    match ready_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(())) => {}
        Ok(Err(err)) => return Err(err),
        Err(_) => return Err(clean("TX cannot reach Deepgram. Check the internet.", &key)),
    }
    let id = new_id()?;
    with_map(|map| {
        map.insert(
            id.clone(),
            Arc::new(Session {
                tx: Mutex::new(tx),
                heard,
                beat,
                started: Instant::now(),
                key,
            }),
        );
    });
    Ok(json!({"id": id}))
}

async fn send_ws(ws: &mut tokio_websockets::WebSocketStream<tokio_websockets::MaybeTlsStream<tokio::net::TcpStream>>, msg: Message) -> bool {
    matches!(tokio::time::timeout(SEND_LIMIT, ws.send(msg)).await, Ok(Ok(())))
}

async fn close_ws(ws: &mut tokio_websockets::WebSocketStream<tokio_websockets::MaybeTlsStream<tokio::net::TcpStream>>) {
    let _ = tokio::time::timeout(SEND_LIMIT, ws.send(Message::text(r#"{"type":"CloseStream"}"#))).await;
    let _ = tokio::time::timeout(SEND_LIMIT, ws.close()).await;
}

fn run_session(
    url: String,
    key: String,
    rx: mpsc::Receiver<Cmd>,
    heard: Arc<Mutex<Heard>>,
    beat: Arc<Mutex<Instant>>,
    ready: mpsc::Sender<Result<(), String>>,
) {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(_) => {
            let _ = ready.send(Err("TX could not start dictation.".into()));
            return;
        }
    };
    rt.block_on(async move {
        let auth = match HeaderValue::from_str(&format!("Token {key}")) {
            Ok(v) => v,
            Err(_) => {
                let _ = ready.send(Err("Enter a Deepgram key.".into()));
                return;
            }
        };
        let builder = match ClientBuilder::new().uri(&url) {
            Ok(b) => b,
            Err(_) => {
                let _ = ready.send(Err(clean("TX cannot reach Deepgram. Check the internet.", &key)));
                return;
            }
        };
        let builder = match builder.add_header(AUTHORIZATION, auth) {
            Ok(b) => b,
            Err(_) => {
                let _ = ready.send(Err("TX could not start dictation.".into()));
                return;
            }
        };
        let connected = tokio::time::timeout(Duration::from_secs(8), builder.connect()).await;
        let mut ws = match connected {
            Ok(Ok((ws, _))) => {
                let _ = ready.send(Ok(()));
                ws
            }
            Ok(Err(err)) => {
                let _ = ready.send(Err(name_connect(&err, &key)));
                return;
            }
            Err(_) => {
                let _ = ready.send(Err(clean("TX cannot reach Deepgram. Check the internet.", &key)));
                return;
            }
        };
        let mut last_audio = Instant::now();
        let deadline = Instant::now() + Duration::from_secs(limit());
        let lost = clean("TX cannot reach Deepgram. Check the internet.", &key);
        loop {
            if Instant::now() >= deadline {
                set_error(&heard, "Dictation stopped after 2 minutes.".into());
                close_ws(&mut ws).await;
                return;
            }
            let quiet = beat.lock().map(|at| at.elapsed() > OWNER_SILENCE).unwrap_or(true);
            if quiet {
                set_error(&heard, "Dictation stopped because the window went quiet.".into());
                close_ws(&mut ws).await;
                return;
            }
            match rx.try_recv() {
                Ok(Cmd::Audio(bytes)) => {
                    last_audio = Instant::now();
                    if !send_ws(&mut ws, Message::binary(bytes)).await {
                        set_error(&heard, TOO_SLOW.into());
                        close_ws(&mut ws).await;
                        return;
                    }
                }
                Ok(Cmd::Finalize) => {
                    if !send_ws(&mut ws, Message::text(r#"{"type":"Finalize"}"#)).await {
                        set_error(&heard, TOO_SLOW.into());
                        close_ws(&mut ws).await;
                        return;
                    }
                }
                Ok(Cmd::Close) => {
                    close_ws(&mut ws).await;
                    mark_closed(&heard);
                    return;
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => {
                    close_ws(&mut ws).await;
                    mark_closed(&heard);
                    return;
                }
            }
            if last_audio.elapsed() > Duration::from_secs(4) {
                if !send_ws(&mut ws, Message::text(r#"{"type":"KeepAlive"}"#)).await {
                    set_error(&heard, TOO_SLOW.into());
                    close_ws(&mut ws).await;
                    return;
                }
                last_audio = Instant::now();
            }
            match tokio::time::timeout(Duration::from_millis(40), ws.next()).await {
                Ok(Some(Ok(msg))) => {
                    if let Some(text) = msg.as_text() {
                        if let Ok(v) = serde_json::from_str::<Value>(text) {
                            take_result(&heard, &v);
                        }
                    } else if msg.is_close() {
                        set_error(&heard, lost.clone());
                        return;
                    }
                }
                Ok(Some(Err(_))) | Ok(None) => {
                    set_error(&heard, lost.clone());
                    return;
                }
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
}

fn name_connect(err: &tokio_websockets::Error, key: &str) -> String {
    let text = err.to_string();
    if text.contains("401") {
        "The Deepgram key is wrong.".into()
    } else if text.contains("402") {
        "The Deepgram account has no credit.".into()
    } else {
        clean("TX cannot reach Deepgram. Check the internet.", key)
    }
}

fn touch(session: &Session) {
    if let Ok(mut at) = session.beat.lock() {
        *at = Instant::now();
    }
}

fn audio(given: &Value) -> Result<Value, String> {
    let session = session(given)?;
    touch(&session);
    if session.started.elapsed() > Duration::from_secs(limit()) {
        let _ = stop(given, true);
        return Err("Dictation stopped after 2 minutes.".into());
    }
    let raw = given["sound"].as_str().unwrap_or("");
    if raw.len() > MOST_B64 {
        return Err("That sound piece is too large.".into());
    }
    let sound = decode_b64(raw)?;
    if sound.len() > MOST_SOUND {
        return Err("That sound piece is too large.".into());
    }
    let sent = session.tx.lock().map_err(|_| "Dictation lock failed.")?.try_send(Cmd::Audio(sound));
    match sent {
        Ok(()) => {}
        Err(TrySendError::Full(_)) => {
            let id = given["id"].as_str().unwrap_or("").to_string();
            if let Some(session) = with_map(|map| map.remove(&id)) {
                if let Ok(tx) = session.tx.lock() {
                    let _ = tx.try_send(Cmd::Close);
                }
            }
            return Err(TOO_SLOW.into());
        }
        Err(TrySendError::Disconnected(_)) => {
            return Err(clean("TX cannot reach Deepgram. Check the internet.", &session.key));
        }
    }
    wait_heard(&session, Duration::from_millis(80));
    let heard = session.heard.lock().map_err(|_| "Dictation lock failed.")?;
    if !heard.error.is_empty() {
        return Err(heard.error.clone());
    }
    Ok(json!({}))
}

fn poll(given: &Value) -> Result<Value, String> {
    let session = session(given)?;
    touch(&session);
    if session.started.elapsed() > Duration::from_secs(limit()) {
        let _ = stop(given, true);
        return Err("Dictation stopped after 2 minutes.".into());
    }
    wait_heard(&session, Duration::from_millis(40));
    let heard = session.heard.lock().map_err(|_| "Dictation lock failed.")?;
    if !heard.error.is_empty() {
        return Err(heard.error.clone());
    }
    Ok(json!({"interim": heard.interim, "text": heard.finals.join(" ")}))
}

fn stop(given: &Value, keep: bool) -> Result<Value, String> {
    let id = given["id"].as_str().unwrap_or("").to_string();
    let session = with_map(|map| map.remove(&id)).ok_or("That dictation is already finished.")?;
    {
        let tx = session.tx.lock().map_err(|_| "Dictation lock failed.")?;
        let _ = tx.try_send(Cmd::Finalize);
    }
    let until = Instant::now() + Duration::from_secs(3);
    while Instant::now() < until {
        touch(&session);
        wait_heard(&session, Duration::from_millis(40));
        let heard = session.heard.lock().map_err(|_| "Dictation lock failed.")?;
        if heard.closed || (!heard.finals.is_empty() && heard.interim.is_empty()) {
            break;
        }
    }
    {
        let tx = session.tx.lock().map_err(|_| "Dictation lock failed.")?;
        let _ = tx.try_send(Cmd::Close);
    }
    let until = Instant::now() + Duration::from_secs(2);
    while Instant::now() < until {
        touch(&session);
        wait_heard(&session, Duration::from_millis(40));
        if session.heard.lock().map(|h| h.closed).unwrap_or(true) {
            break;
        }
    }
    let heard = session.heard.lock().map_err(|_| "Dictation lock failed.")?;
    if !heard.error.is_empty() {
        return Err(heard.error.clone());
    }
    if !keep {
        return Ok(json!({"text": ""}));
    }
    let mut text = heard.finals.join(" ");
    if text.trim().is_empty() {
        text = heard.interim.clone();
    }
    Ok(json!({"text": text.trim()}))
}

fn wait_heard(session: &Session, wait: Duration) {
    thread::sleep(wait);
    let _ = session;
}

fn session(given: &Value) -> Result<Arc<Session>, String> {
    let id = given["id"].as_str().unwrap_or("");
    with_map(|map| map.get(id).cloned()).ok_or_else(|| "That dictation is already finished.".into())
}
fn with_map<T>(f: impl FnOnce(&mut HashMap<String, Arc<Session>>) -> T) -> T {
    let mut slot = SESSIONS.lock().unwrap();
    f(slot.get_or_insert_with(HashMap::new))
}
fn end_sessions() {
    let sessions: Vec<Arc<Session>> = with_map(|map| map.drain().map(|(_, session)| session).collect());
    for session in sessions {
        if let Ok(tx) = session.tx.lock() {
            let _ = tx.try_send(Cmd::Close);
        }
    }
}

fn take_result(heard: &Arc<Mutex<Heard>>, v: &Value) {
    let Ok(mut h) = heard.lock() else { return };
    if v["type"] == "Results" {
        let text = v["channel"]["alternatives"][0]["transcript"].as_str().unwrap_or("").trim().to_string();
        if v["is_final"] == true {
            if !text.is_empty() {
                h.finals.push(text);
            }
            h.interim.clear();
        } else {
            h.interim = text;
        }
    } else if v["type"] == "Metadata" {
        h.closed = true;
    }
}
fn set_error(heard: &Arc<Mutex<Heard>>, error: String) {
    if let Ok(mut h) = heard.lock() {
        h.error = error;
        h.closed = true;
    }
}
fn mark_closed(heard: &Arc<Mutex<Heard>>) {
    if let Ok(mut h) = heard.lock() {
        h.closed = true;
    }
}

fn has_key(base: &Path) -> Result<bool, String> {
    Ok(get_key(base)?.is_some())
}
fn put_key(base: &Path, key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 512 || key.chars().any(char::is_control) {
        return Err("Enter a Deepgram key.".into());
    }
    fs::create_dir_all(base).map_err(|_| "TX could not save the Deepgram key.")?;
    #[cfg(windows)]
    {
        let sealed = protect(key.as_bytes(), true)?;
        fs::write(base.join("deepgram.dpapi"), sealed).map_err(|_| "TX could not save the Deepgram key.")?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        with_unix(|keys| {
            keys.insert(base.to_path_buf(), key.to_string());
        });
        fs::write(base.join("deepgram.session"), b"1").ok();
        Ok(())
    }
}
fn get_key(base: &Path) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let path = base.join("deepgram.dpapi");
        if !path.is_file() {
            return Ok(None);
        }
        let data = fs::read(path).map_err(|_| "TX could not read the Deepgram key.")?;
        let plain = protect(&data, false)?;
        String::from_utf8(plain).map(Some).map_err(|_| "TX could not read the Deepgram key.".into())
    }
    #[cfg(not(windows))]
    {
        Ok(with_unix(|keys| keys.get(base).cloned()))
    }
}
fn forget_key(base: &Path) -> Result<(), String> {
    for name in ["deepgram.dpapi", "deepgram.session"] {
        let path = base.join(name);
        if path.exists() {
            fs::remove_file(&path).map_err(|_| "TX could not remove the Deepgram key.")?;
        }
        if path.exists() {
            return Err("The Deepgram key is still on this PC.".into());
        }
    }
    #[cfg(not(windows))]
    {
        with_unix(|keys| {
            keys.remove(base);
        });
    }
    if has_key(base)? {
        return Err("The Deepgram key is still on this PC.".into());
    }
    Ok(())
}
#[cfg(not(windows))]
fn with_unix<T>(f: impl FnOnce(&mut HashMap<std::path::PathBuf, String>) -> T) -> T {
    let mut slot = UNIX_KEYS.lock().unwrap();
    f(slot.get_or_insert_with(HashMap::new))
}

#[cfg(windows)]
fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB},
    };
    let input = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let ok = unsafe {
        if encrypt {
            CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 {
        return Err("Windows could not access the Deepgram key.".into());
    }
    let data = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as _);
    }
    Ok(data)
}

fn new_id() -> Result<String, String> {
    let mut b = [0u8; 8];
    getrandom::fill(&mut b).map_err(|_| "TX could not start dictation.")?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}
fn clean(msg: &str, key: &str) -> String {
    if key.is_empty() { msg.to_string() } else { msg.replace(key, "") }
}
fn decode_b64(text: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u8> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        })
    }
    let bytes: Vec<u8> = text.bytes().filter(|c| *c != b'=' && !c.is_ascii_whitespace()).collect();
    let mut out = Vec::new();
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= (val(*c).ok_or("That sound piece is damaged.")? as u32) << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if chunk.len() > 2 { out.push((n >> 8) as u8); }
        if chunk.len() > 3 { out.push(n as u8); }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        fs,
        net::TcpListener as StdListener,
        path::{Path, PathBuf},
        sync::{Arc, Mutex},
        thread,
        time::Duration,
    };

    // The sessions and the time limit belong to the whole program. A test that ends or shortens them runs alone.
    static ROOM: std::sync::RwLock<()> = std::sync::RwLock::new(());
    fn together() -> std::sync::RwLockReadGuard<'static, ()> { ROOM.read().unwrap_or_else(|e| e.into_inner()) }
    fn alone() -> std::sync::RwLockWriteGuard<'static, ()> { ROOM.write().unwrap_or_else(|e| e.into_inner()) }
    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tx-live-speech-{}-{}", std::process::id(), now()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn now() -> u128 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    }
    fn put(dir: &Path, key: &str) {
        change(dir, &json!({"action":"put","key": key})).unwrap();
    }
    fn b64(data: &[u8]) -> String {
        const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in data.chunks(3) {
            let n = ((chunk[0] as u32) << 16) | ((chunk.get(1).copied().unwrap_or(0) as u32) << 8) | chunk.get(2).copied().unwrap_or(0) as u32;
            out.push(T[((n >> 18) & 63) as usize] as char);
            out.push(T[((n >> 12) & 63) as usize] as char);
            out.push(if chunk.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
            out.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
        }
        out
    }

    struct Fake {
        url: String,
        seen: Arc<Mutex<FakeSeen>>,
    }
    #[derive(Default)]
    struct FakeSeen {
        auth: String,
        query: String,
        audio: usize,
        texts: Vec<String>,
        status: u16,
    }

    fn fake(status: u16, replies: Vec<&'static str>) -> Fake {
        let listener = StdListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(FakeSeen { status, ..FakeSeen::default() }));
        let copy = seen.clone();
        thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(serve(listener, status, replies, copy));
        });
        Fake { url: format!("ws://{addr}/v1/listen"), seen }
    }

    async fn serve(listener: StdListener, status: u16, replies: Vec<&'static str>, seen: Arc<Mutex<FakeSeen>>) {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        let (mut stream, _) = match listener.accept().await {
            Ok(pair) => pair,
            Err(_) => return,
        };
        if status != 101 {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let mut buf = vec![0u8; 2048];
            let n = stream.read(&mut buf).await.unwrap_or(0);
            let head = String::from_utf8_lossy(&buf[..n]);
            {
                let mut s = seen.lock().unwrap();
                s.auth = head.lines().find(|l| l.to_ascii_lowercase().starts_with("authorization:")).unwrap_or("").to_string();
                s.query = head.lines().next().unwrap_or("").to_string();
            }
            let body = if status == 401 {
                r#"{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}"#
            } else {
                r#"{"err_code":"ASR_PAYMENT_REQUIRED","err_msg":"Project does not have enough credits."}"#
            };
            let reply = format!("HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(reply.as_bytes()).await;
            return;
        }
        let (req, mut ws) = match tokio_websockets::ServerBuilder::new().accept(stream).await {
            Ok(pair) => pair,
            Err(_) => return,
        };
        {
            let mut s = seen.lock().unwrap();
            s.auth = req.headers().get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            if !s.auth.to_ascii_lowercase().starts_with("authorization:") && !s.auth.is_empty() {
                s.auth = format!("authorization: {}", s.auth);
            }
            s.query = req.uri().to_string();
        }
        let mut sent = 0usize;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(6) {
            match tokio::time::timeout(Duration::from_millis(50), ws.next()).await {
                Ok(Some(Ok(msg))) => {
                    if msg.is_binary() {
                        seen.lock().unwrap().audio += msg.as_payload().len();
                    } else if let Some(text) = msg.as_text() {
                        seen.lock().unwrap().texts.push(text.to_string());
                        if text.contains("Finalize") && sent < replies.len() {
                            let _ = ws.send(Message::text(replies[sent])).await;
                            sent += 1;
                        }
                        if text.contains("CloseStream") {
                            let _ = ws.send(Message::text(r#"{"type":"Metadata","request_id":"r","duration":0.1,"channels":1}"#)).await;
                            break;
                        }
                    } else if msg.is_close() {
                        break;
                    }
                }
                Ok(Some(Err(_))) | Ok(None) => break,
                Err(_) => {}
            }
            if seen.lock().unwrap().audio > 0 && sent == 0 && !replies.is_empty() {
                let _ = ws.send(Message::text(replies[0])).await;
                sent = 1;
            }
        }
    }

    #[test]
    fn without_a_key_nothing_is_opened() {
        let _room = together();
        let dir = folder();
        let listener = StdListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("ws://{}/v1/listen", listener.local_addr().unwrap());
        let err = change(&dir, &json!({"action":"start","url": url, "test": true})).unwrap_err();
        assert!(err.to_lowercase().contains("key"), "{err}");
        thread::sleep(Duration::from_millis(80));
        assert!(listener.accept().is_err(), "no socket without a key");
        let state = change(&dir, &json!({"action":"state"})).unwrap();
        assert_eq!(state["hasKey"], false);
        assert!(state.get("key").is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_key_is_kept_and_never_returned() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let state = change(&dir, &json!({"action":"state"})).unwrap();
        let text = state.to_string();
        assert_eq!(state["hasKey"], true);
        assert!(!text.contains("dg_test_key_never_echo"), "{text}");
        assert!(state.get("key").is_none());
        let stored: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(stored.iter().any(|n| n.contains("deepgram")), "{stored:?}");
        for name in &stored {
            let bytes = fs::read(dir.join(name)).unwrap();
            let as_text = String::from_utf8_lossy(&bytes);
            assert!(!as_text.contains("dg_test_key_never_echo"), "plain key in {name}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn fake_server_hears_audio_and_returns_interim_then_final() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let server = fake(101, vec![
            r#"{"type":"Results","is_final":false,"channel":{"alternatives":[{"transcript":"rename the"}]}}"#,
            r#"{"type":"Results","is_final":true,"channel":{"alternatives":[{"transcript":"rename the cart file"}]}}"#,
        ]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        let pcm = b64(&[0u8; 320]);
        change(&dir, &json!({"action":"audio","id": id, "sound": pcm})).unwrap();
        let mut interim = String::new();
        for _ in 0..40 {
            let poll = change(&dir, &json!({"action":"poll","id": id})).unwrap();
            if let Some(text) = poll["interim"].as_str() { if !text.is_empty() { interim = text.to_string(); break; } }
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(interim, "rename the");
        let done = change(&dir, &json!({"action":"stop","id": id})).unwrap();
        assert_eq!(done["text"], "rename the cart file");
        thread::sleep(Duration::from_millis(80));
        let seen = server.seen.lock().unwrap();
        assert!(seen.auth.to_ascii_lowercase().contains("token dg_test_key_never_echo"), "{}", seen.auth);
        assert!(seen.query.contains("interim_results=true"), "{}", seen.query);
        assert!(seen.query.contains("language=en"), "{}", seen.query);
        assert!(seen.query.contains("encoding=linear16"), "{}", seen.query);
        assert!(seen.audio >= 320, "audio {}", seen.audio);
        assert!(seen.texts.iter().any(|t| t.contains("Finalize")), "{:?}", seen.texts);
        assert!(seen.texts.iter().any(|t| t.contains("CloseStream")), "{:?}", seen.texts);
        let dumped = format!("{started}{done}");
        assert!(!dumped.contains("dg_test_key_never_echo"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_wrong_key_and_no_credit_are_named() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_bad");
        let bad = fake(401, vec![]);
        let err = change(&dir, &json!({"action":"start","url": bad.url, "test": true})).unwrap_err();
        assert!(err.to_lowercase().contains("key"), "{err}");
        assert!(!err.contains("dg_bad"), "{err}");
        let broke = fake(402, vec![]);
        let err = change(&dir, &json!({"action":"start","url": broke.url, "test": true})).unwrap_err();
        assert!(err.to_lowercase().contains("credit"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn no_internet_is_named() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test");
        let err = change(&dir, &json!({"action":"start","url":"ws://127.0.0.1:1/v1/listen","test": true})).unwrap_err();
        let low = err.to_lowercase();
        assert!(low.contains("internet") || low.contains("reach"), "{err}");
        assert!(!err.contains("dg_test"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_test_url_is_refused_unless_the_test_flag_is_set() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test");
        let err = change(&dir, &json!({"action":"start","url":"ws://127.0.0.1:9/v1/listen"})).unwrap_err();
        assert!(err.to_lowercase().contains("test") || err.to_lowercase().contains("address"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cancel_ends_the_session() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let server = fake(101, vec![
            r#"{"type":"Results","is_final":false,"channel":{"alternatives":[{"transcript":"rename the"}]}}"#,
        ]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        change(&dir, &json!({"action":"cancel","id": id})).unwrap();
        let err = change(&dir, &json!({"action":"audio","id": id, "sound": b64(&[0u8; 320])})).unwrap_err();
        assert!(err.to_lowercase().contains("finished"), "{err}");
        assert!(!started.to_string().contains("dg_test_key_never_echo"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_lost_connection_is_named_and_ends_the_session() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        thread::sleep(Duration::from_millis(200));
        // Keep the owner alive so a dropped socket, not silence, is what ends it.
        let mut err = String::new();
        for _ in 0..40 {
            thread::sleep(Duration::from_millis(200));
            match change(&dir, &json!({"action":"poll","id": id})) {
                Ok(_) => {}
                Err(e) => { err = e; break; }
            }
        }
        assert!(!err.is_empty(), "lost connection was not named");
        let low = err.to_lowercase();
        assert!(low.contains("internet") || low.contains("reach") || low.contains("finished"), "{err}");
        assert!(!err.contains("dg_test_key_never_echo"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_time_limit_ends_the_session() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![
            r#"{"type":"Results","is_final":true,"channel":{"alternatives":[{"transcript":"done"}]}}"#,
        ]);
        set_test_limit(1);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        thread::sleep(Duration::from_millis(1200));
        let got = change(&dir, &json!({"action":"poll","id": id}));
        set_test_limit(MOST);
        let err = got.unwrap_err();
        assert!(err.to_lowercase().contains("2 minutes") || err.to_lowercase().contains("stopped"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn english_is_requested_and_the_key_stays_out_of_every_reply() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let server = fake(101, vec![
            r#"{"type":"Results","is_final":false,"channel":{"alternatives":[{"transcript":"hello"}]}}"#,
            r#"{"type":"Results","is_final":true,"channel":{"alternatives":[{"transcript":"hello there"}]}}"#,
        ]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        change(&dir, &json!({"action":"audio","id": id, "sound": b64(&[0u8; 320])})).unwrap();
        let poll = change(&dir, &json!({"action":"poll","id": id})).unwrap();
        let done = change(&dir, &json!({"action":"stop","id": id})).unwrap();
        thread::sleep(Duration::from_millis(80));
        let seen = server.seen.lock().unwrap();
        assert!(seen.query.contains("language=en"), "{}", seen.query);
        for reply in [started.to_string(), poll.to_string(), done.to_string()] {
            assert!(!reply.contains("dg_test_key_never_echo"), "{reply}");
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_module_does_not_print_or_log_the_key() {
        let src = include_str!("live_speech.rs");
        let prod = src.split("#[cfg(test)]").next().unwrap();
        for bad in ["println!", "eprintln!", "dbg!", "log::", "tracing::"] {
            assert!(!prod.contains(bad), "{bad}");
        }
    }

    fn stall() -> Fake {
        let listener = StdListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(FakeSeen { status: 101, ..FakeSeen::default() }));
        let copy = seen.clone();
        thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                let (stream, _) = match listener.accept().await {
                    Ok(pair) => pair,
                    Err(_) => return,
                };
                let (req, mut ws) = match tokio_websockets::ServerBuilder::new().accept(stream).await {
                    Ok(pair) => pair,
                    Err(_) => return,
                };
                {
                    let mut s = copy.lock().unwrap();
                    s.auth = req.headers().get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                    s.query = req.uri().to_string();
                }
                // Hold the socket open and never read, so a send can stall.
                thread::sleep(Duration::from_secs(20));
                let _ = ws.close().await;
            });
        });
        Fake { url: format!("ws://{addr}/v1/listen"), seen }
    }

    #[test]
    fn a_silent_owner_ends_the_session() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        thread::sleep(Duration::from_millis(4200));
        let err = change(&dir, &json!({"action":"poll","id": id})).unwrap_err();
        let low = err.to_lowercase();
        assert!(low.contains("finished") || low.contains("quiet") || low.contains("stopped"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_worker_ends_at_the_deadline_without_a_poll() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![]);
        set_test_limit(1);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        thread::sleep(Duration::from_millis(1600));
        set_test_limit(MOST);
        thread::sleep(Duration::from_millis(120));
        let seen = server.seen.lock().unwrap();
        assert!(seen.texts.iter().any(|t| t.contains("CloseStream")), "worker must close itself at the deadline: {:?}", seen.texts);
        drop(seen);
        let err = change(&dir, &json!({"action":"poll","id": id})).unwrap_err();
        let low = err.to_lowercase();
        assert!(low.contains("finished") || low.contains("2 minutes") || low.contains("stopped"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_disconnected_channel_ends_the_worker() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        shutdown();
        thread::sleep(Duration::from_millis(200));
        let err = change(&dir, &json!({"action":"poll","id": id})).unwrap_err();
        assert!(err.to_lowercase().contains("finished"), "{err}");
        thread::sleep(Duration::from_millis(80));
        let seen = server.seen.lock().unwrap();
        assert!(seen.texts.iter().any(|t| t.contains("CloseStream")), "{:?}", seen.texts);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn shutdown_cleans_up_when_the_window_closes() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        shutdown();
        let err = change(&dir, &json!({"action":"audio","id": id, "sound": b64(&[0u8; 320])})).unwrap_err();
        assert!(err.to_lowercase().contains("finished"), "{err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn production_code_never_takes_a_test_address() {
        let src = include_str!("live_speech.rs");
        let start = src.split("fn start(").nth(1).expect("start");
        let start = start.split("fn run_session").next().unwrap();
        assert!(!start.contains("given[\"test\"]"), "production start still reads the test flag");
        assert!(!start.contains("ws://127.0.0.1"), "production start still names a test host");
        assert!(!start.contains("localhost"), "production start still names localhost");
        let prod_head = src.split("#[cfg(test)]\nmod tests").next().unwrap();
        assert!(prod_head.contains("wss://api.deepgram.com/v1/listen"), "fixed Deepgram address missing");
        // A test address may exist only in a cfg(test) helper, never in the ordinary command path.
        if let Some(at) = prod_head.find("ws://127.0.0.1") {
            let before = &prod_head[..at];
            assert!(before.rfind("#[cfg(test)]").is_some(), "test address compiled into production");
        }
    }

    #[test]
    fn a_stored_key_is_refused_for_any_address_but_deepgram() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let listener = StdListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("ws://{}/v1/listen", listener.local_addr().unwrap());
        let err = change(&dir, &json!({"action":"start","url": url})).unwrap_err();
        assert!(err.to_lowercase().contains("address") || err.to_lowercase().contains("fixed") || err.to_lowercase().contains("test"), "{err}");
        thread::sleep(Duration::from_millis(80));
        assert!(listener.accept().is_err(), "stored key must not reach a test listener");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn forget_says_so_when_the_key_file_stays() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test");
        let marker = dir.join("deepgram.session");
        let sealed = dir.join("deepgram.dpapi");
        let path = if sealed.is_file() { sealed } else { marker };
        let _ = fs::remove_file(&path);
        fs::create_dir(&path).unwrap();
        let err = change(&dir, &json!({"action":"forget"})).unwrap_err();
        let low = err.to_lowercase();
        assert!(low.contains("could not") || low.contains("still") || low.contains("remove"), "{err}");
        assert!(path.exists(), "the leftover must still be reported as present");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn forget_ends_running_dictation() {
        let _room = alone();
        let dir = folder();
        put(&dir, "dg_test_key_never_echo");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        let gone = change(&dir, &json!({"action":"forget"})).unwrap();
        assert_eq!(gone["hasKey"], false);
        let err = change(&dir, &json!({"action":"audio","id": id, "sound": b64(&[0u8; 320])})).unwrap_err();
        assert!(err.to_lowercase().contains("finished"), "{err}");
        let state = change(&dir, &json!({"action":"state"})).unwrap();
        assert_eq!(state["hasKey"], false);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn oversized_sound_is_refused_before_decoding() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test");
        let server = fake(101, vec![]);
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        let huge = "!".repeat(200_000);
        let err = change(&dir, &json!({"action":"audio","id": id, "sound": huge})).unwrap_err();
        assert!(err.to_lowercase().contains("too large"), "{err}");
        let _ = change(&dir, &json!({"action":"cancel","id": id}));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_full_queue_stops_with_one_sentence_when_the_net_is_too_slow() {
        let _room = together();
        let dir = folder();
        put(&dir, "dg_test");
        let server = stall();
        let started = change(&dir, &json!({"action":"start","url": server.url, "test": true})).unwrap();
        let id = started["id"].as_str().unwrap().to_string();
        let pcm = b64(&vec![0u8; 64 * 1024]);
        let mut last = Ok(json!({}));
        for _ in 0..80 {
            last = change(&dir, &json!({"action":"audio","id": id, "sound": pcm}));
            if last.is_err() { break; }
        }
        let err = last.unwrap_err();
        let low = err.to_lowercase();
        assert!(low.contains("too slow") || low.contains("net"), "{err}");
        assert_eq!(err.matches('.').count() + err.matches('!').count(), 1, "one sentence: {err}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn every_send_and_close_has_a_time_limit() {
        let src = include_str!("live_speech.rs");
        let worker = src.split("fn run_session").nth(1).unwrap().split("fn name_connect").next().unwrap();
        assert!(worker.contains("timeout"), "sends and close need a time limit");
        assert!(worker.contains("Disconnected") || worker.contains("recv_timeout") || worker.contains("TryRecvError"), "a disconnected channel must end the worker");
        assert!(worker.contains("deadline") || worker.contains("limit()"), "the worker needs its own deadline");
    }
}

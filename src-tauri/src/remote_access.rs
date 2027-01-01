//! The AIs of this window from the user's own phone or laptop, over Tailscale. The AIs may run anything, so every request
//! passes all checks in [`Door::answer`], and nothing here is reachable until the user switches it on. TX listens on this
//! PC only; `tailscale serve` brings requests in and says who sent them.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{HashMap, VecDeque}, fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};

pub const FIRST_PORT: u16 = 47800;
const BODY: usize = 64 * 1024;
const TEXT: usize = 32 * 1024;
const CODE_LIVES: Duration = Duration::from_secs(120);
const TRIES: u32 = 5;
const UNUSED: u64 = 30 * 24 * 3600;
const KEYS: [&str; 15] = ["enter", "esc", "up", "down", "1", "2", "3", "4", "5", "6", "7", "8", "9", "y", "n"];
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PAGE: [(&str, &str, &str); 7] = [
    ("/", "text/html; charset=utf-8", include_str!("../remote/index.html")),
    ("/app.js", "text/javascript; charset=utf-8", include_str!("../remote/app.js")),
    ("/link.js", "text/javascript; charset=utf-8", include_str!("../remote/link.js")),
    ("/marks.js", "text/javascript; charset=utf-8", include_str!("../remote/marks.js")),
    ("/app.css", "text/css; charset=utf-8", include_str!("../remote/app.css")),
    ("/sw.js", "text/javascript; charset=utf-8", include_str!("../remote/sw.js")),
    ("/manifest.webmanifest", "application/manifest+json", include_str!("../remote/manifest.webmanifest")),
];

/// For the Home Screen of a phone.
const ICON: &[u8] = include_bytes!("../remote/icon.png");
const ICON_192: &[u8] = include_bytes!("../remote/icon-192.png");
const ICON_512: &[u8] = include_bytes!("../remote/icon-512.png");
fn error(e: impl std::fmt::Display) -> String { e.to_string() }
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() }
fn random(bytes: usize) -> Result<String, String> { let mut b = vec![0_u8; bytes]; getrandom::fill(&mut b).map_err(error)?; Ok(b.iter().map(|b| format!("{b:02x}")).collect()) }
fn hash(text: &str) -> String { use sha2::Digest; sha2::Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect() }
/// Takes as long for a wrong value as for the right one.
fn same(a: &str, b: &str) -> bool { a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |n, (a, b)| n | (a ^ b)) == 0 }
/// Without letters and digits that look alike.
fn new_code() -> Result<String, String> {
    const SIGNS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut b = [0_u8; 8]; getrandom::fill(&mut b).map_err(error)?;
    Ok(b.iter().map(|b| SIGNS[usize::from(b & 31)] as char).collect())
}
fn plain(text: &str, most: usize) -> String { text.chars().filter(|c| !c.is_control()).take(most).collect::<String>().trim().to_owned() }


fn phone_title(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").replace('`', " ");
    let mut out = String::new();
    for word in line.split_whitespace() {
        let path = word.contains('/') || word.contains('\\') || word.starts_with("./");
        if path { continue; }
        if !out.is_empty() { out.push(' '); }
        out.push_str(word);
    }
    plain(&out, 70)
}
fn phone_tasks(given: &Value) -> Vec<Value> {
    given["tasks"].as_array().into_iter().flatten().take(40).filter_map(|task| {
        let state = task["state"].as_str()?;
        if !["Waiting", "Doing", "Needs you", "Done"].contains(&state) { return None; }
        let title = phone_title(task["title"].as_str().unwrap_or(""));
        if title.is_empty() { return None; }
        Some(json!({"title": title, "state": state}))
    }).collect()
}
fn phone_usage(given: &Value) -> Vec<Value> {
    given["usage"].as_array().into_iter().flatten().take(40).filter_map(|row| {
        let name = plain(row["name"].as_str().unwrap_or(""), 60);
        if name.is_empty() || name.contains('/') || name.contains('\\') { return None; }
        let used = row.get("used").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).map(|n| json!(n.round() as i64)).unwrap_or(Value::Null);
        let reset = row.get("reset").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).map(|n| json!(n.round() as i64)).unwrap_or(Value::Null);
        Some(json!({"name": name, "used": used, "reset": reset}))
    }).collect()
}
/// This PC inside a network that belongs to its user alone.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Network { pub host: String, pub owner: String, pub name: String, /** Stays the same when the network is renamed. */ pub id: String }
/// Reads `tailscale status --json`. Refuses any network with a device that is not surely the same user's. Tailscale may
/// leave out devices that cannot reach this PC, so this alone is no proof: the user also confirms the network by name.
pub fn network(status: &Value) -> Result<Network, String> {
    if status["BackendState"] != "Running" { return Err("Tailscale is not connected on this PC. Open Tailscale and sign in.".into()); }
    let own = &status["Self"];
    let user = own["UserID"].as_u64().filter(|u| *u != 0).ok_or("Tailscale did not say who this PC belongs to.")?;
    let tagged = |d: &Value| d["Tags"].as_array().is_some_and(|t| !t.is_empty());
    let owner = status["User"][user.to_string()]["LoginName"].as_str().filter(|n| !n.is_empty() && *n != "tagged-devices").ok_or("Tailscale did not say who this PC belongs to.")?;
    if tagged(own) { return Err("This PC is signed in to Tailscale as a server of an organization, not as you.".into()); }
    let peers = match &status["Peer"] { Value::Null => 0, Value::Object(all) => all.values().filter(|d| tagged(d) || d["ShareeNode"] == true || d["UserID"].as_u64() != Some(user)).count(), _ => return Err("Tailscale gave an answer TX does not understand.".into()) };
    if peers > 0 { return Err(format!("This PC is in a Tailscale network with {peers} device{} that {} not yours, for example of an organization. TX stays closed there, because whoever reaches your AIs can run commands on this PC. Sign in to Tailscale with a personal account that holds only your own devices.", if peers == 1 { "" } else { "s" }, if peers == 1 { "is" } else { "are" })); }
    let host = own["DNSName"].as_str().map(|n| n.trim_end_matches('.').to_ascii_lowercase()).filter(|n| n.contains('.')).ok_or("Switch on MagicDNS in your Tailscale network, so that this PC has a name there.")?;
    Ok(Network { host, owner: owner.to_ascii_lowercase(), name: status["CurrentTailnet"]["Name"].as_str().unwrap_or("").into(), id: status["CurrentTailnet"]["StableID"].as_str().filter(|i| !i.is_empty()).ok_or("Tailscale did not say which network this is. Update Tailscale.")?.into() })
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum May { Look, Type }
#[derive(Clone, Serialize, Deserialize)]
struct Device { id: String, name: String, /** Hash of the cookie. Browsers send cookies to every port of this PC. */ key: String, /** Hash of the second secret, which the page keeps for its own address, port included. */ page: String, may: May, /** Hash of the folder whose window it was let into. */ workspace: String, added: u64, last: u64 }
struct Asking { /** Shown to TX's window, so that a yes is for this device and no later one. */ id: String, name: String, since: Instant, /** Set by the user on the PC. */ answer: Option<Option<May>> }
#[derive(Default)]
struct Inner {
    devices: Vec<Device>, code: Option<(String, Instant)>, wrong: u32, asking: HashMap<String, Asking>,
    ais: Vec<Value>, screens: HashMap<String, (u64, String)>, rev: u64, log: VecDeque<Value>, used: HashMap<String, VecDeque<Instant>>, seen: HashMap<String, Instant>, /** Ids of commands that came already. */ once: VecDeque<String>,
    tasks: Vec<Value>, usage: Vec<Value>, sessions: HashMap<String, String>,
}
pub struct Request<'a> { pub method: &'a str, pub path: &'a str, pub query: &'a str, pub header: &'a dyn Fn(&str) -> Option<String>, pub body: &'a [u8] }
#[derive(Debug)]
pub struct Reply { pub status: u16, pub kind: &'static str, pub body: Vec<u8>, pub cookie: Option<String> }
fn say(status: u16, value: Value) -> Reply { Reply { status, kind: "application/json", body: value.to_string().into_bytes(), cookie: None } }
fn no(status: u16, why: &str) -> Reply { say(status, json!({ "error": why })) }
/// What a device wants typed. The window answers, because only it knows the prompt and the screen.
pub type Ask = dyn Fn(Value) -> Result<Value, String> + Send + Sync;
/// The words of one AI's conversation, by its id and the state the page has already.
pub type Chat = dyn Fn(u64, &str) -> Option<Value> + Send + Sync;
/// One window that is switched on.
pub struct Door { port: u16, slot: usize, file: PathBuf, workspace: String, /** Its last part, for people. */ title: String, net: Mutex<Option<Network>>, inner: Mutex<Inner>, ask: Box<Ask>, chat: Box<Chat>, pub stop: AtomicBool }
impl Door {
    pub fn new(base: &Path, slot: usize, workspace: &str, net: Network, ask: Box<Ask>, chat: Box<Chat>) -> Result<Self, String> {
        let file = base.join("remote").join("devices.json");
        fs::create_dir_all(base.join("remote")).map_err(error)?;
        let door = Self { port: FIRST_PORT + slot as u16, slot, file, workspace: hash(workspace), title: plain(workspace.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(""), 60), net: Mutex::new(Some(net)), inner: Mutex::default(), ask, chat, stop: AtomicBool::new(false) };
        door.inner.lock().map_err(error)?.devices = door.read()?;
        Ok(door)
    }
    pub fn port(&self) -> u16 { self.port }
    fn lock_file(&self) -> Result<fs::File, String> { let f = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(self.file.with_extension("lock")).map_err(error)?; fs2::FileExt::lock_exclusive(&f).map_err(error)?; Ok(f) }
    /// All windows share the file. One that cannot be read lets nobody in.
    fn read(&self) -> Result<Vec<Device>, String> {
        match fs::read(&self.file) { Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("The list of devices is damaged: {}. {e}", self.file.display())), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]), Err(e) => Err(error(e)) }
    }
    fn change(&self, inner: &mut Inner, run: impl FnOnce(&mut Vec<Device>)) -> Result<(), String> {
        let _lock = self.lock_file()?;
        let mut all = self.read()?;
        run(&mut all);
        let new = self.file.with_extension("new");
        fs::write(&new, serde_json::to_vec_pretty(&all).map_err(error)?).and_then(|()| fs::rename(&new, &self.file)).map_err(error)?;
        inner.devices = all;
        Ok(())
    }
    fn note(inner: &mut Inner, what: &str, device: &str) { inner.log.push_front(json!({"at": now(), "what": what, "device": device})); inner.log.truncate(200); }
    /// At most `most` in a minute.
    fn often(inner: &mut Inner, who: String, most: usize) -> bool {
        let times = inner.used.entry(who).or_default();
        while times.front().is_some_and(|t| t.elapsed() > Duration::from_secs(60)) { times.pop_front(); }
        if times.len() >= most { return true; }
        times.push_back(Instant::now()); false
    }
    fn cookie_name(&self) -> String { format!("tx{}", self.slot) }
    /// The one way in.
    pub fn answer(&self, r: &Request) -> Reply {
        let header = |n: &str| (r.header)(n);
        let Some(net) = self.net.lock().ok().and_then(|n| n.clone()).filter(|_| !self.stop.load(Ordering::Acquire)) else { return no(409, "TX switched this off on the PC.") };
        if header("tailscale-funnel-request").is_some() { return no(403, "Not from the public internet."); }
        let host = header("host").unwrap_or_default().to_ascii_lowercase();
        let short = net.host.split('.').next().unwrap_or("");
        if ![net.host.as_str(), short].iter().any(|n| host == format!("{n}:{}", self.port)) { return no(403, "Unknown address."); }
        if header("tailscale-user-login").map(|n| n.to_ascii_lowercase()).as_deref() != Some(net.owner.as_str()) { return no(403, "This PC only answers its owner."); }
        // A page of another site may link here, but not load, frame or call anything.
        if header("sec-fetch-site").is_some_and(|s| !["same-origin", "none"].contains(&s.as_str()) && r.path != "/") { return no(403, "Not from another page."); }
        if r.method == "GET" { if let Some((_, kind, text)) = PAGE.iter().find(|p| p.0 == r.path) { return Reply { status: 200, kind, body: text.as_bytes().to_vec(), cookie: None }; }
            if r.path == "/icon.png" { return Reply { status: 200, kind: "image/png", body: ICON.to_vec(), cookie: None }; }
            if r.path == "/icon-192.png" { return Reply { status: 200, kind: "image/png", body: ICON_192.to_vec(), cookie: None }; }
            if r.path == "/icon-512.png" { return Reply { status: 200, kind: "image/png", body: ICON_512.to_vec(), cookie: None }; } }
        let given = match r.method {
            "GET" => Value::Null,
            "POST" => {
                if header("origin").map(|o| o.to_ascii_lowercase()) != Some(format!("http://{host}")) || header("x-tx").as_deref() != Some("1") { return no(403, "Not from this page."); }
                if !header("content-type").is_some_and(|c| c.split(';').next().is_some_and(|c| c.trim() == "application/json")) { return no(415, "Send JSON."); }
                if r.body.len() > BODY { return no(413, "Too long."); }
                match serde_json::from_slice(r.body) { Ok(v @ Value::Object(_)) => v, _ => return no(400, "Send JSON.") }
            }
            _ => return no(405, "Unknown."),
        };
        let Ok(mut inner) = self.inner.lock() else { return no(500, "TX has a problem on the PC.") };
        match (r.method, r.path) {
            ("POST", "/api/pair") => return self.pair(&mut inner, &given),
            ("POST", "/api/pair-wait") => return self.pair_wait(&mut inner, &given),
            _ => {}
        }
        let key = header("cookie").unwrap_or_default().split(';').filter_map(|c| c.trim().split_once('=')).find(|(n, _)| *n == self.cookie_name()).map(|(_, v)| hash(v)).unwrap_or_default();
        let page = header("x-tx-key").map(|k| hash(&k)).unwrap_or_default();
        let time = now();
        // Another window may have removed the device a moment ago. Without the list nobody gets in.
        inner.devices = match self.read() { Ok(all) => all, Err(_) => return no(500, "TX has a problem on the PC.") };
        let Some(device) = inner.devices.iter().find(|d| same(&d.key, &key) && same(&d.page, &page) && d.workspace == self.workspace && d.last + UNUSED > time).cloned() else { return no(401, "This device is not paired with this window.") };
        inner.seen.insert(device.id.clone(), Instant::now());
        // Written seldom: this runs with every look.
        if device.last + 3600 < time { let id = device.id.clone(); let _ = self.change(&mut inner, |all| for d in all { if d.id == id { d.last = time; } }); }
        match (r.method, r.path) {
            ("GET", "/api/state") => say(200, json!({"pc": short, "workspace": self.title, "may": device.may, "rev": inner.rev, "at": time, "ais": inner.ais})),
            ("GET", "/api/tasks") => say(200, json!({"tasks": inner.tasks})),
            ("GET", "/api/usage") => say(200, json!({"usage": inner.usage})),
            ("GET", "/api/screen") => {
                let id = r.query.split('&').find_map(|p| p.strip_prefix("id=")).unwrap_or("");
                match (inner.screens.get(id), inner.ais.iter().find(|a| a["id"] == id)) { (Some((screen, text)), Some(ai)) => say(200, json!({"id": id, "screen": screen, "text": text, "status": ai["status"]})), _ => no(404, "This AI is not open any more.") }
            }
            // Like the screen, for every paired device. Null when TX cannot read this AI's conversation; the page then shows the screen.
            ("GET", "/api/chat") => {
                let part = |name: &str| r.query.split('&').find_map(|p| p.strip_prefix(name)).unwrap_or("");
                let (id, seen) = (part("id="), part("seen=").to_owned());
                if !inner.ais.iter().any(|a| a["id"] == id) { return no(404, "This AI is not open any more."); }
                let Ok(id) = id.parse::<u64>() else { return no(404, "This AI is not open any more.") };
                // Reading a file takes a moment, and nobody else should wait for it.
                drop(inner);
                say(200, json!({"id": id.to_string(), "chat": (self.chat)(id, &seen)}))
            }
            ("POST", "/api/stop") => {
                if device.may != May::Type { return no(403, "This device may only look."); }
                let id = given["id"].as_str().unwrap_or("").to_owned();
                if !inner.ais.iter().any(|a| a["id"] == id.as_str()) { return no(404, "This AI is not open any more."); }
                let session = given["session"].as_str().unwrap_or("");
                if session.is_empty() || inner.sessions.get(&id).map(String::as_str) != Some(session) { return say(200, json!({"state": "refused", "why": "The session changed. Look again."})); }
                let at = given["at"].as_u64().unwrap_or(0);
                let clock = now();
                if at == 0 || at > clock + 5 || clock.saturating_sub(at) > 30 { return say(200, json!({"state": "refused", "why": "That stop is too old. Look again."})); }
                let Some(once) = given["once"].as_str().filter(|o| (16..=64).contains(&o.len()) && o.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).map(|o| format!("{} {o}", device.id)) else { return no(400, "This page is too old. Load it again.") };
                if inner.once.contains(&once) { return say(200, json!({"state": "refused", "why": "TX already got this. Look at the screen."})); }
                if Self::often(&mut inner, format!("{} stop", device.id), 20) { return no(429, "Too many at once. Wait a minute."); }
                inner.once.push_back(once); while inner.once.len() > 500 { inner.once.pop_front(); }
                Self::note(&mut inner, "stop", &device.name);
                drop(inner);
                match (self.ask)(json!({"kind": "stop", "id": id, "session": session, "device": device.id})) {
                    Ok(v) if matches!(v["state"].as_str(), Some("stopped" | "asked" | "refused")) => say(200, v),
                    Ok(_) => say(200, json!({"state": "refused", "why": "The PC did not answer that stop."})),
                    Err(e) => say(200, json!({"state": "refused", "why": plain(&e, 300)})),
                }
            }
            ("POST", path @ ("/api/send" | "/api/key")) => {
                if device.may != May::Type { return no(403, "This device may only look."); }
                let id = given["id"].as_str().unwrap_or("").to_owned();
                if !inner.ais.iter().any(|a| a["id"] == id.as_str()) { return no(404, "This AI is not open any more."); }
                let (wish, what) = if path == "/api/send" {
                    let text = given["text"].as_str().unwrap_or("");
                    if text.trim().is_empty() { return no(400, "Write something first."); }
                    if text.len() > TEXT { return no(413, "Too long."); }
                    (json!({"kind": "send", "id": id, "text": text}), "prompt")
                } else {
                    let key = given["key"].as_str().unwrap_or("").to_ascii_lowercase();
                    let (Some(key), Some(screen)) = (KEYS.iter().find(|k| **k == key), given["screen"].as_u64()) else { return no(400, "Unknown key.") };
                    if inner.screens.get(&id).map(|s| s.0) != Some(screen) { return say(200, json!({"state": "refused", "why": "The screen changed. Look again."})); }
                    (json!({"kind": "key", "id": id, "key": key, "screen": screen}), "key")
                };
                // A request that is sent again, by the page or on the way, types nothing again.
                let Some(once) = given["once"].as_str().filter(|o| (16..=64).contains(&o.len()) && o.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).map(|o| format!("{} {o}", device.id)) else { return no(400, "This page is too old. Load it again.") };
                if inner.once.contains(&once) { return say(200, json!({"state": "refused", "why": "TX already got this. Look at the screen."})); }
                if Self::often(&mut inner, format!("{} {what}", device.id), if what == "key" { 120 } else { 20 }) { return no(429, "Too many at once. Wait a minute."); }
                inner.once.push_back(once); while inner.once.len() > 500 { inner.once.pop_front(); }
                Self::note(&mut inner, what, &device.name);
                drop(inner);
                let mut wish = wish; wish["device"] = device.id.clone().into();
                match (self.ask)(wish) { Ok(v) => say(200, v), Err(e) => say(200, json!({"state": "refused", "why": plain(&e, 300)})) }
            }
            _ => no(404, "Unknown."),
        }
    }
    fn pair(&self, inner: &mut Inner, given: &Value) -> Reply {
        let live = inner.code.as_ref().filter(|(_, since)| since.elapsed() < CODE_LIVES && inner.wrong < TRIES).map(|(c, _)| c.clone());
        let Some(code) = live else { inner.code = None; return no(403, "There is no open code. Make a new one in TX on the PC."); };
        let asked: String = given["code"].as_str().unwrap_or("").chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_uppercase();
        if !same(&asked, &code) {
            inner.wrong += 1; Self::note(inner, "wrong code", "");
            if inner.wrong >= TRIES { inner.code = None; }
            return no(403, "That code is wrong.");
        }
        let name = plain(given["name"].as_str().unwrap_or(""), 40);
        if name.is_empty() { return no(400, "Give this device a name."); }
        inner.code = None;
        let (Ok(ticket), Ok(id)) = (random(32), random(8)) else { return no(500, "TX has a problem on the PC.") };
        // Only one at a time, so that the question on the PC is never about another device.
        inner.asking.clear();
        inner.asking.insert(ticket.clone(), Asking { id, name, since: Instant::now(), answer: None });
        say(200, json!({"state": "asked", "ticket": ticket}))
    }
    fn pair_wait(&self, inner: &mut Inner, given: &Value) -> Reply {
        let ticket = given["ticket"].as_str().unwrap_or("").to_owned();
        let Some(a) = inner.asking.get(&ticket).filter(|a| a.since.elapsed() < CODE_LIVES) else { inner.asking.remove(&ticket); return say(200, json!({"state": "no"})) };
        let Some(answer) = a.answer else { return say(200, json!({"state": "asked"})) };
        let name = a.name.clone();
        inner.asking.remove(&ticket);
        let Some(may) = answer else { return say(200, json!({"state": "no"})) };
        let (Ok(key), Ok(page), Ok(id)) = (random(32), random(32), random(8)) else { return no(500, "TX has a problem on the PC.") };
        let device = Device { id, name: name.clone(), key: hash(&key), page: hash(&page), may, workspace: self.workspace.clone(), added: now(), last: now() };
        if let Err(e) = self.change(inner, |all| { all.retain(|d| d.last + UNUSED > now()); all.push(device); }) { return no(500, &e); }
        Self::note(inner, "paired", &name);
        Reply { cookie: Some(format!("{}={key}; HttpOnly; SameSite=Strict; Path=/; Max-Age={UNUSED}", self.cookie_name())), ..say(200, json!({"state": "yes", "key": page})) }
    }
    /// What TX's own window asks and tells.
    pub fn window(&self, given: &Value) -> Result<Value, String> {
        let mut inner = self.inner.lock().map_err(error)?;
        match given["action"].as_str().unwrap_or("") {
            "publish" => {
                // The terminals of another project never come through this door.
                if given["workspace"].as_str().map(hash).as_deref() != Some(self.workspace.as_str()) { self.stop.store(true, Ordering::Release); return Err("Another project is open now, so TX closed the way in.".into()); }
                let ais: Vec<Value> = given["ais"].as_array().ok_or("Nothing to show.")?.iter().take(40).cloned().collect();
                let mut screens = HashMap::new();
                for ai in &ais {
                    let id = ai["id"].as_str().ok_or("An AI has no id.")?;
                    let (screen, text) = (given["screens"][id]["screen"].as_u64().unwrap_or(0), given["screens"][id]["text"].as_str().unwrap_or(""));
                    screens.insert(id.to_owned(), (screen, text.chars().take(24_000).collect()));
                }
                let mut sessions = HashMap::new();
                for ai in &ais {
                    let id = ai["id"].as_str().ok_or("An AI has no id.")?;
                    if let Some(session) = ai["session"].as_str().filter(|s| !s.is_empty() && s.len() <= 120) { sessions.insert(id.to_owned(), session.to_owned()); }
                }
                let tasks = phone_tasks(given);
                let usage = phone_usage(given);
                if ais != inner.ais || tasks != inner.tasks || usage != inner.usage { inner.rev += 1; }
                inner.ais = ais; inner.screens = screens; inner.sessions = sessions; inner.tasks = tasks; inner.usage = usage;
            }
            "code" => { let code = new_code()?; inner.wrong = 0; inner.asking.clear(); inner.code = Some((code.clone(), Instant::now())); return Ok(json!({"code": code, "seconds": CODE_LIVES.as_secs()})); }
            "allow" => {
                let may = match given["may"].as_str() { Some("look") => Some(May::Look), Some("type") => Some(May::Type), _ => None };
                let id = given["id"].as_str().unwrap_or("");
                inner.asking.values_mut().find(|a| a.id == id && a.answer.is_none() && a.since.elapsed() < CODE_LIVES).ok_or("That device does not ask any more.")?.answer = Some(may);
            }
            "remove" => { let id = given["id"].as_str().unwrap_or("").to_owned(); self.change(&mut inner, |all| all.retain(|d| d.id != id))?; Self::note(&mut inner, "removed", ""); }
            // Asked right before something is typed: is that device still allowed to, and is this still switched on?
            "still" => {
                inner.devices = self.read()?;
                let id = given["device"].as_str().unwrap_or("");
                let open = !self.stop.load(Ordering::Acquire) && self.net.lock().map_err(error)?.is_some();
                return Ok(json!({"may": open && inner.devices.iter().any(|d| d.id == id && d.may == May::Type && d.workspace == self.workspace)}));
            }
            "view" => {}
            _ => return Err("Unknown action.".into()),
        }
        // Another window may have removed a device.
        inner.devices = self.read()?;
        let asking = inner.asking.values().find(|a| a.answer.is_none() && a.since.elapsed() < CODE_LIVES).map(|a| json!({"id": a.id, "name": a.name}));
        let net = self.net.lock().map_err(error)?.clone();
        Ok(json!({"address": net.as_ref().map(|n| format!("http://{}:{}", n.host, self.port)), "network": net.map(|n| n.name), "asking": asking,
            "code": inner.code.as_ref().filter(|c| c.1.elapsed() < CODE_LIVES).map(|c| c.0.clone()), "log": inner.log,
            "devices": inner.devices.iter().filter(|d| d.workspace == self.workspace).map(|d| json!({"id": d.id, "name": d.name, "may": d.may, "added": d.added, "last": d.last, "here": inner.seen.get(&d.id).is_some_and(|t| t.elapsed() < Duration::from_secs(10))})).collect::<Vec<_>>()}))
    }
    /// The network is looked at again and again. A device of somebody else closes the door.
    pub fn check(&self, found: Result<Network, String>) -> Result<(), String> {
        let mut net = self.net.lock().map_err(error)?;
        match found { Ok(n) if net.as_ref() == Some(&n) => Ok(()), Ok(_) => { *net = None; Err("The Tailscale network of this PC changed, so TX closed the way in.".into()) } Err(e) => { *net = None; Err(e) } }
    }
}

/// One request after the other for each connection, and few connections: this serves one person.
pub fn listen(door: Arc<Door>) -> Result<std::thread::JoinHandle<()>, String> {
    use http_body_util::{BodyExt, Full, Limited};
    use hyper::{body::{Bytes, Incoming}, service::service_fn};
    // The address of this PC to itself. Never another one.
    let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, door.port)).map_err(|e| format!("Port {} on this PC is taken: {e}", door.port))?;
    socket.set_nonblocking(true).map_err(error)?;
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).max_blocking_threads(16).enable_io().enable_time().build().map_err(error)?;
    Ok(std::thread::spawn(move || {
        runtime.block_on(async {
            let Ok(socket) = tokio::net::TcpListener::from_std(socket) else { return };
            let places = Arc::new(tokio::sync::Semaphore::new(24));
            while !door.stop.load(Ordering::Acquire) {
                let Ok(Ok((stream, from))) = tokio::time::timeout(Duration::from_millis(300), socket.accept()).await else { continue };
                if !from.ip().is_loopback() { continue; }
                let (Ok(place), door) = (places.clone().try_acquire_owned(), door.clone()) else { continue };
                tokio::spawn(async move {
                    let _place = place;
                    let service = service_fn(move |r: hyper::Request<Incoming>| {
                        let door = door.clone();
                        async move {
                            let (head, body) = r.into_parts();
                            let reply = match tokio::time::timeout(Duration::from_secs(10), Limited::new(body, BODY).collect()).await {
                                Ok(Ok(body)) => {
                                    let body = body.to_bytes();
                                    tokio::task::spawn_blocking(move || {
                                        // Twice the same header is a trick, not a browser.
                                        let header = |n: &str| { let mut all = head.headers.get_all(n).iter(); let one = all.next()?; if all.next().is_some() { return Some(String::new()); } one.to_str().ok().map(str::to_owned).or(Some(String::new())) };
                                        door.answer(&Request { method: head.method.as_str(), path: head.uri.path(), query: head.uri.query().unwrap_or(""), header: &header, body: &body })
                                    }).await.unwrap_or_else(|_| no(500, "TX has a problem on the PC."))
                                }
                                _ => no(413, "Too long."),
                            };
                            let mut out = hyper::Response::builder().status(reply.status).header("content-type", reply.kind).header("cache-control", "no-store").header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("content-security-policy", POLICY).header("cross-origin-resource-policy", "same-origin").header("cross-origin-opener-policy", "same-origin");
                            if let Some(c) = &reply.cookie { out = out.header("set-cookie", c); }
                            out.body(Full::new(Bytes::from(reply.body)))
                        }
                    });
                    let _ = tokio::time::timeout(Duration::from_secs(120), hyper::server::conn::http1::Builder::new().max_buf_size(32 * 1024).serve_connection(hyper_util::rt::TokioIo::new(stream), service)).await;
                });
            }
        });
        runtime.shutdown_timeout(Duration::from_millis(500));
    }))
}

// --- Tailscale's own program ---
fn program() -> Option<PathBuf> {
    #[cfg(windows)]
    { std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Tailscale").join("tailscale.exe")).filter(|p| p.is_file()) }
    #[cfg(not(windows))]
    { ["/usr/bin/tailscale", "/usr/local/bin/tailscale"].iter().map(PathBuf::from).find(|p| p.is_file()) }
}
fn tailscale(args: &[&str]) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut c = Command::new(program().ok_or("Tailscale is not installed on this PC. Install it from tailscale.com.")?);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    let mut child = c.spawn().map_err(|e| format!("Tailscale did not start. {e}"))?;
    let (Some(mut out), Some(mut err)) = (child.stdout.take(), child.stderr.take()) else { return Err("Tailscale gave no answer.".into()) };
    let read = std::thread::spawn(move || { let mut all = vec![]; let _ = out.read_to_end(&mut all); all });
    let bad = std::thread::spawn(move || { let mut all = String::new(); let _ = err.read_to_string(&mut all); all });
    let end = Instant::now() + Duration::from_secs(15);
    let status = loop { match child.try_wait().map_err(error)? { Some(s) => break s, None if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)), None => { let _ = child.kill(); let _ = child.wait(); return Err("Tailscale did not answer.".into()); } } };
    let (all, bad) = (read.join().unwrap_or_default(), bad.join().unwrap_or_default());
    if status.success() { Ok(all) } else { Err(format!("Tailscale: {}", plain(&bad, 300))) }
}
pub fn look() -> Result<Network, String> { network(&serde_json::from_slice(&tailscale(&["status", "--json"])?).map_err(|_| "Tailscale gave an answer TX does not understand.")?) }
/// What Tailscale does with a port now: nothing, or what stands there.
fn holder(serve: &Value, port: u16) -> Option<String> {
    let end = format!(":{port}");
    let configs = std::iter::once(serve).chain(serve["Foreground"].as_object().into_iter().flat_map(|f| f.values()));
    for c in configs {
        for (name, web) in c["Web"].as_object().into_iter().flatten() {
            if !name.ends_with(&end) { continue; }
            let all = web["Handlers"].as_object();
            // Ours is one entry for the whole address and nothing beside it.
            return Some(match all { Some(h) if h.len() == 1 => h.get("/").and_then(|h| h["Proxy"].as_str()).unwrap_or("another program").to_owned(), _ => "another program".into() });
        }
        if !c["TCP"][port.to_string()].is_null() { return Some("another program".into()); }
    }
    None
}
fn target(port: u16) -> String { format!("http://127.0.0.1:{port}") }
fn held(port: u16) -> Result<Option<String>, String> {
    let text = tailscale(&["serve", "status", "--json"])?;
    Ok(holder(&serde_json::from_slice(if text.iter().all(u8::is_ascii_whitespace) { b"{}" } else { &text }).map_err(|_| "Tailscale gave an answer TX does not understand.")?, port))
}
fn mark(base: &Path, slot: usize) -> PathBuf { base.join("remote").join(format!("open-{slot}")) }
/// Lets the user's own devices reach the port. Remembered first, so that a crash does not leave it open for good.
pub fn open(base: &Path, slot: usize) -> Result<(), String> {
    let number = FIRST_PORT + slot as u16;
    if held(number)?.is_some_and(|h| h != target(number)) { return Err(format!("Another program already uses port {number} in Tailscale, so TX leaves it alone.")); }
    let port = number.to_string();
    fs::create_dir_all(base.join("remote")).and_then(|()| fs::write(mark(base, slot), "")).map_err(error)?;
    let done = tailscale(&["serve", "--bg", "--yes", &format!("--http={port}"), &target(number)]);
    if let Err(e) = done { let _ = close(base, slot); return Err(e); }
    Ok(())
}
/// Takes away exactly the entry of this window. Others in Tailscale are the user's.
pub fn close(base: &Path, slot: usize) -> Result<(), String> {
    let file = mark(base, slot);
    if !file.is_file() { return Ok(()); }
    let number = FIRST_PORT + slot as u16;
    // Since then the user may have given the port to something else.
    if held(number)?.as_deref() != Some(target(number).as_str()) { return fs::remove_file(file).map_err(error); }
    let port = format!("--http={number}");
    match tailscale(&["serve", &port, "off"]) { Ok(_) => {} Err(e) if e.contains("does not exist") || e.contains("not found") => {} Err(e) => return Err(e) }
    fs::remove_file(file).map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    const HOST: &str = "pc.tail1.ts.net:47800";
    fn net() -> Network { Network { host: "pc.tail1.ts.net".into(), owner: "me@example.com".into(), name: "me@example.com".into(), id: "T1".into() } }
    fn status() -> Value { json!({"BackendState": "Running", "Self": {"UserID": 7, "DNSName": "PC.tail1.ts.net."}, "User": {"7": {"LoginName": "Me@example.com"}}, "CurrentTailnet": {"Name": "me@example.com", "StableID": "T1"}, "Peer": {"a": {"UserID": 7}, "b": {"UserID": 7, "Tags": []}}}) }
    fn place(name: &str) -> PathBuf { let p = std::env::temp_dir().join(format!("tx-remote-{name}-{}", std::process::id())); let _ = fs::remove_dir_all(&p); p }
    struct Case { door: Door, asked: Arc<Mutex<Vec<Value>>> }
    fn door(name: &str) -> Case { at(&place(name), 0, "/shop") }
    fn at(base: &Path, slot: usize, workspace: &str) -> Case {
        let asked = Arc::new(Mutex::new(vec![])); let seen = asked.clone();
        let door = Door::new(base, slot, workspace, net(), Box::new(move |v| { seen.lock().unwrap().push(v.clone()); Ok(if v["kind"] == "stop" { json!({"state": "stopped"}) } else { json!({"state": "sent"}) }) }), Box::new(|id, seen| (id == 5).then(|| json!({"rev": "r1", "messages": if seen == "r1" { vec![] } else { vec![json!({"who": "ai", "text": "Hello"})] }})))).unwrap();
        door.window(&json!({"action": "publish", "workspace": workspace, "ais": [{"id": "5", "name": "Claude", "status": "waiting"}], "screens": {"5": {"screen": 3, "text": "Proceed?"}}})).unwrap();
        Case { door, asked }
    }
    type Headers = Vec<(&'static str, String)>;
    fn good() -> Headers { vec![("host", HOST.into()), ("tailscale-user-login", "me@example.com".into()), ("origin", format!("http://{HOST}")), ("x-tx", "1".into()), ("content-type", "application/json".into())] }
    fn with(mut h: Headers, name: &'static str, value: Option<&str>) -> Headers { h.retain(|x| x.0 != name); if let Some(v) = value { h.push((name, v.into())); } h }
    fn call(d: &Door, h: &Headers, method: &str, path: &str, body: Value) -> (u16, Value, Option<String>) {
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let r = d.answer(&Request { method, path, query, header: &|n| h.iter().find(|x| x.0 == n).map(|x| x.1.clone()), body: { let mut b = body; if path.starts_with("/api/send") || path.starts_with("/api/key") { if b["once"].is_null() { b["once"] = random(16).unwrap().into(); } } b.to_string() }.as_bytes() });
        (r.status, serde_json::from_slice(&r.body).unwrap_or(Value::Null), r.cookie)
    }
    fn code(d: &Door) -> String { d.window(&json!({"action": "code"})).unwrap()["code"].as_str().unwrap().into() }
    fn paired(d: &Door, may: &str) -> Headers {
        let (s, v, _) = call(d, &good(), "POST", "/api/pair", json!({"code": code(d), "name": "Phone"})); assert_eq!((s, v["state"].as_str()), (200, Some("asked")));
        let ticket = json!({"ticket": v["ticket"]});
        assert_eq!(call(d, &good(), "POST", "/api/pair-wait", ticket.clone()).1["state"], "asked");
        let asks = d.window(&json!({"action": "view"})).unwrap()["asking"].clone(); assert_eq!(asks["name"], "Phone");
        assert!(d.window(&json!({"action": "allow", "id": "other", "may": may})).is_err());
        d.window(&json!({"action": "allow", "id": asks["id"], "may": may})).unwrap();
        let (_, v, cookie) = call(d, &good(), "POST", "/api/pair-wait", ticket.clone()); assert_eq!(v["state"], "yes");
        let page = v["key"].as_str().unwrap().to_owned(); let cookie = cookie.unwrap(); assert!(cookie.contains("HttpOnly; SameSite=Strict"));
        assert_eq!(call(d, &good(), "POST", "/api/pair-wait", ticket).1["state"], "no", "a ticket works once");
        with(with(good(), "cookie", Some(&format!("other=1; {}", cookie.split(';').next().unwrap()))), "x-tx-key", Some(&page))
    }
    #[test]
    fn a_conversation_is_for_paired_devices_and_open_ais_only() {
        let c = door("chat"); assert_eq!(call(&c.door, &good(), "GET", "/api/chat?id=5", Value::Null).0, 401); assert_eq!(call(&c.door, &good(), "GET", "/icon.png", Value::Null).0, 200); assert_eq!(call(&c.door, &vec![], "GET", "/icon.png", Value::Null).0, 403);
        let look = paired(&c.door, "look"); let got = call(&c.door, &look, "GET", "/api/chat?id=5&seen=", Value::Null); assert_eq!((got.0, &got.1["chat"]["messages"][0]["text"]), (200, &json!("Hello")));
        assert_eq!(call(&c.door, &look, "GET", "/api/chat?id=5&seen=r1", Value::Null).1["chat"]["messages"], json!([]));
        for id in ["6", "", "x", "../5"] { assert_eq!(call(&c.door, &look, "GET", &format!("/api/chat?id={id}"), Value::Null).0, 404); }
        c.door.window(&json!({"action": "publish", "workspace": "/shop", "ais": [{"id": "7"}], "screens": {}})).unwrap(); assert_eq!(call(&c.door, &look, "GET", "/api/chat?id=7", Value::Null).1["chat"], Value::Null);
        c.door.stop.store(true, Ordering::Release); assert_eq!(call(&c.door, &look, "GET", "/api/chat?id=7", Value::Null).0, 409);
    }
    #[test]
    fn only_a_network_of_the_user_alone_is_accepted() {
        assert_eq!(network(&status()).unwrap(), net());
        let bad = |path: &str, value: Value| { let mut s = status(); *s.pointer_mut(path).unwrap() = value; network(&s).is_err() };
        assert!(bad("/BackendState", json!("Stopped"))); assert!(bad("/Peer/a", json!({"UserID": 8}))); assert!(bad("/Peer/a", json!({"UserID": 7, "Tags": ["tag:server"]})));
        assert!(bad("/Peer/a", json!({"UserID": 7, "ShareeNode": true}))); assert!(bad("/Peer/a", json!({}))); assert!(bad("/Peer", json!([1]))); assert!(bad("/User", json!({}))); assert!(bad("/Self", json!({"UserID": 7, "DNSName": "pc.x.", "Tags": ["tag:a"]}))); assert!(bad("/Self/DNSName", json!("")));
        let c = door("changed"); assert!(c.door.check(Ok(net())).is_ok()); assert!(c.door.check(Err("other".into())).is_err()); assert_eq!(call(&c.door, &good(), "GET", "/", Value::Null).0, 409);
        assert!(c.door.check(Ok(net())).is_err(), "it does not open again by itself");
    }
    #[test]
    fn an_entry_of_another_program_is_recognized() {
        let web = |handlers: Value| json!({"TCP": {"47800": {"HTTP": true}}, "Web": {"pc.tail1.ts.net:47800": {"Handlers": handlers}}});
        assert_eq!(holder(&json!({}), 47800), None); assert_eq!(holder(&web(json!({"/": {"Proxy": target(47800)}})), 47800), Some(target(47800))); assert_eq!(holder(&web(json!({"/": {"Proxy": target(47800)}})), 47801), None);
        for other in [json!({"/": {"Proxy": "http://127.0.0.1:3000"}}), json!({"/": {"Proxy": target(47800)}, "/app": {"Path": "/x"}}), json!({"/": {"Text": "hi"}}), json!({})] { assert_ne!(holder(&web(other), 47800), Some(target(47800))); }
        assert!(holder(&json!({"TCP": {"47800": {"TCPForward": "x"}}}), 47800).is_some()); assert_eq!(holder(&json!({"Foreground": {"a": web(json!({"/": {"Proxy": target(47800)}}))}}), 47800), Some(target(47800)));
    }
    #[test]
    fn a_device_removed_in_another_window_sees_nothing_more() {
        let base = place("two"); let (a, b) = (at(&base, 0, "/shop"), at(&base, 1, "/work")); let ok = paired(&a.door, "look"); assert_eq!(call(&a.door, &ok, "GET", "/api/screen?id=5", Value::Null).0, 200);
        let id = a.door.window(&json!({"action": "view"})).unwrap()["devices"][0]["id"].clone(); b.door.window(&json!({"action": "remove", "id": id})).unwrap(); assert_eq!(call(&a.door, &ok, "GET", "/api/screen?id=5", Value::Null).0, 401);
        fs::write(base.join("remote/devices.json"), "{").unwrap(); assert_eq!(call(&a.door, &ok, "GET", "/api/state", Value::Null).0, 500);
    }
    #[test]
    fn the_terminals_of_another_project_close_the_door() {
        let c = door("project"); let ok = paired(&c.door, "type"); assert!(c.door.window(&json!({"action": "publish", "workspace": "/work", "ais": [], "screens": {}})).is_err());
        assert_eq!(call(&c.door, &ok, "GET", "/api/state", Value::Null).0, 409); assert!(c.door.window(&json!({"action": "publish", "ais": []})).is_err());
    }
    #[test]
    fn every_check_alone_keeps_a_stranger_out() {
        let c = door("checks"); let ok = paired(&c.door, "type"); let send = json!({"id": "5", "text": "hi"});
        assert_eq!(call(&c.door, &ok, "POST", "/api/send", send.clone()).0, 200); assert_eq!(c.asked.lock().unwrap().len(), 1);
        for (name, value) in [("tailscale-user-login", None), ("tailscale-user-login", Some("you@example.com")), ("host", Some("evil.example:47800")), ("host", Some("pc.tail1.ts.net")), ("host", Some("127.0.0.1:47800")), ("tailscale-funnel-request", Some("?1")),
            ("origin", None), ("origin", Some("http://evil.example")), ("origin", Some("null")), ("x-tx", None), ("content-type", Some("text/plain")), ("sec-fetch-site", Some("cross-site")), ("sec-fetch-site", Some("same-site")), ("cookie", None), ("cookie", Some("tx0=")), ("cookie", Some("tx0=00")), ("cookie", Some("tx1=1")), ("x-tx-key", None), ("x-tx-key", Some("00"))] {
            let status = call(&c.door, &with(ok.clone(), name, value), "POST", "/api/send", send.clone()).0; assert!((401..=415).contains(&status), "{name} {value:?}: {status}");
        }
        assert_eq!(call(&c.door, &ok, "PUT", "/api/send", send.clone()).0, 405);
        let again = json!({"id": "5", "text": "hi", "once": "aaaaaaaaaaaaaaaaaaaa"}); assert_eq!(call(&c.door, &ok, "POST", "/api/send", again.clone()).1["state"], "sent"); assert_eq!(call(&c.door, &ok, "POST", "/api/send", again).1["state"], "refused");
        c.door.stop.store(true, Ordering::Release); assert_eq!(call(&c.door, &ok, "POST", "/api/send", send).0, 409);
        assert_eq!(c.asked.lock().unwrap().len(), 2, "nothing else reached the window");
    }
    #[test]
    fn a_code_works_once_and_not_after_five_wrong_tries() {
        let c = door("code"); let pair = |code: &str| call(&c.door, &good(), "POST", "/api/pair", json!({"code": code, "name": "Phone"}));
        assert_eq!(pair("ABCDEFGH").0, 403, "no code is open");
        let real = code(&c.door); for _ in 0..5 { assert_eq!(pair("00000000").0, 403); } assert_eq!(pair(&real).0, 403);
        let real = code(&c.door); let (a, b) = real.split_at(4); assert_eq!(pair(&format!("{} {}", a.to_lowercase(), b)).0, 200); assert_eq!(pair(&real).0, 403);
        let id = c.door.window(&json!({"action": "view"})).unwrap()["asking"]["id"].clone(); c.door.window(&json!({"action": "allow", "id": id, "may": "no"})).unwrap(); assert!(c.door.window(&json!({"action": "view"})).unwrap()["devices"].as_array().unwrap().is_empty());
        let real = code(&c.door); c.door.inner.lock().unwrap().code.as_mut().unwrap().1 = Instant::now().checked_sub(CODE_LIVES).unwrap(); assert_eq!(pair(&real).0, 403);
    }
    #[test]
    fn a_device_does_only_what_it_may_only_here_and_only_until_removed() {
        let base = place("devices"); let c = at(&base, 0, "/shop"); let look = paired(&c.door, "look");
        assert_eq!(call(&c.door, &look, "GET", "/api/state", Value::Null).1["may"], "look"); assert_eq!(call(&c.door, &look, "GET", "/api/state", Value::Null).1["workspace"], "shop"); assert_eq!(call(&c.door, &look, "GET", "/api/screen?id=5", Value::Null).1["text"], "Proceed?"); assert_eq!(call(&c.door, &look, "GET", "/api/screen?id=6", Value::Null).0, 404);
        assert_eq!(call(&c.door, &look, "POST", "/api/send", json!({"id": "5", "text": "x"})).0, 403); assert_eq!(call(&c.door, &look, "POST", "/api/key", json!({"id": "5", "key": "1", "screen": 3})).0, 403);
        // The same window number with another folder is another place.
        let other = at(&base, 0, "/work"); assert_eq!(call(&other.door, &look, "GET", "/api/state", Value::Null).0, 401);
        let text = fs::read_to_string(base.join("remote/devices.json")).unwrap(); let cookie = look.iter().find(|h| h.0 == "cookie").unwrap().1.split("tx0=").nth(1).unwrap().to_owned(); assert!(!text.contains(&cookie));
        let id = c.door.window(&json!({"action": "view"})).unwrap()["devices"][0]["id"].clone(); let typing = paired(&c.door, "type"); assert_eq!(call(&c.door, &typing, "GET", "/api/state", Value::Null).0, 200); let other_id = c.door.window(&json!({"action": "view"})).unwrap()["devices"][1]["id"].clone();
        let still = |id: &Value| c.door.window(&json!({"action": "still", "device": id})).unwrap()["may"] == true; assert!(!still(&id) && still(&other_id)); c.door.window(&json!({"action": "remove", "id": other_id})).unwrap(); assert!(!still(&other_id));
        c.door.window(&json!({"action": "remove", "id": id})).unwrap(); assert_eq!(call(&c.door, &look, "GET", "/api/state", Value::Null).0, 401);
        assert!(c.asked.lock().unwrap().is_empty());
        fs::write(base.join("remote/devices.json"), "{").unwrap(); assert!(Door::new(&base, 0, "/shop", net(), Box::new(|_| Err(String::new())), Box::new(|_, _| None)).is_err());
    }
    #[test]
    fn keys_are_from_a_list_and_for_the_screen_that_was_seen() {
        let c = door("keys"); let ok = paired(&c.door, "type"); let key = |k: &str, s: u64| call(&c.door, &ok, "POST", "/api/key", json!({"id": "5", "key": k, "screen": s}));
        assert_eq!(key("1", 3).1["state"], "sent"); assert_eq!(key("1", 2).1["state"], "refused"); assert_eq!(key("ctrl+c", 3).0, 400); assert_eq!(call(&c.door, &ok, "POST", "/api/key", json!({"id": "9", "key": "1", "screen": 3})).0, 404);
        assert_eq!(c.asked.lock().unwrap().len(), 1);
        let many = (0..30).filter(|_| call(&c.door, &ok, "POST", "/api/send", json!({"id": "5", "text": "x"})).0 == 429).count(); assert_eq!(many, 10);
        assert_eq!(call(&c.door, &ok, "POST", "/api/send", json!({"id": "5", "text": "x".repeat(TEXT + 1)})).0, 413);
    }
    #[test]
    fn tasks_usage_and_stop_stay_closed_until_the_door_serves_them() {
        let c = door("phone-calls");
        let look = paired(&c.door, "look");
        let typing = paired(&c.door, "type");
        c.door.window(&json!({"action": "publish", "workspace": "/shop", "ais": [{"id": "5", "name": "Claude", "status": "working", "session": "5:one"}], "screens": {"5": {"screen": 3, "text": "Proceed?"}},
            "tasks": [{"title": "Show a greeting", "state": "Doing", "path": "/secret/app.ts", "code": "fn main(){}", "screen": "terminal text"}],
            "usage": [{"name": "Claude", "used": 40, "reset": 12}, {"name": "Grok", "used": null, "reset": null}]})).unwrap();
        let tasks = call(&c.door, &look, "GET", "/api/tasks", Value::Null);
        assert_eq!(tasks.0, 200, "tasks");
        assert_eq!(tasks.1["tasks"], json!([{"title": "Show a greeting", "state": "Doing"}]));
        let dumped = tasks.1.to_string();
        assert!(!dumped.contains("/secret") && !dumped.contains("fn main") && !dumped.contains("terminal text"));
        let usage = call(&c.door, &look, "GET", "/api/usage", Value::Null);
        assert_eq!(usage.0, 200, "usage");
        assert_eq!(usage.1["usage"], json!([{"name": "Claude", "used": 40, "reset": 12}, {"name": "Grok", "used": null, "reset": null}]));
        assert_eq!(usage.1["usage"][1]["used"], Value::Null);
        let state = call(&c.door, &typing, "GET", "/api/state", Value::Null).1;
        let pc_at = state["at"].as_u64().expect("the PC gives its own time with the state");
        let stop = json!({"id": "5", "once": "bbbbbbbbbbbbbbbb", "session": "5:one", "at": pc_at});
        assert_eq!(call(&c.door, &look, "POST", "/api/stop", stop.clone()).0, 403);
        assert_eq!(call(&c.door, &typing, "POST", "/api/stop", stop.clone()).1["state"], "stopped");
        assert_eq!(call(&c.door, &typing, "POST", "/api/stop", stop).1["state"], "refused");
        let changed = json!({"id": "5", "once": "cccccccccccccccc", "session": "5:old", "at": pc_at});
        assert_eq!(call(&c.door, &typing, "POST", "/api/stop", changed).1["state"], "refused");
        let old = json!({"id": "5", "once": "dddddddddddddddd", "session": "5:one", "at": pc_at.saturating_sub(31)});
        assert_eq!(call(&c.door, &typing, "POST", "/api/stop", old).1["state"], "refused");
        // A phone clock five minutes off is not what the door compares.
        let skewed = json!({"id": "5", "once": "eeeeeeeeeeeeeeee", "session": "5:one", "at": pc_at});
        assert_eq!(call(&c.door, &typing, "POST", "/api/stop", skewed).1["state"], "stopped");
        assert_eq!(c.asked.lock().unwrap().iter().filter(|w| w["kind"] == "stop").count(), 2);
    }
    #[test]
    fn it_answers_on_this_pc_only_and_stops() {
        use std::io::{Read, Write};
        let base = place("listen");
        // Linux gives these numbers to other programs too, for a moment. So the test takes one that is free.
        let (door, thread) = (0..16).find_map(|slot| { let door = Arc::new(at(&base, slot, "/shop").door); listen(door.clone()).ok().map(|thread| (door, thread)) }).unwrap();
        let get = |head: &str| { let mut s = std::net::TcpStream::connect(("127.0.0.1", door.port())).unwrap(); s.set_read_timeout(Some(Duration::from_secs(5))).unwrap(); write!(s, "GET / HTTP/1.1\r\n{head}connection: close\r\n\r\n").unwrap(); let mut t = String::new(); let _ = s.read_to_string(&mut t); t };
        let host = &format!("host: pc.tail1.ts.net:{}\r\n", door.port()); let me = "Tailscale-User-Login: me@example.com\r\n";
        let page = get(&format!("{host}{me}")); assert!(page.starts_with("HTTP/1.1 200") && page.contains("frame-ancestors 'none'") && page.contains("no-store"), "{page}");
        assert!(get(host).starts_with("HTTP/1.1 403")); assert!(get(&format!("{host}{me}Tailscale-User-Login: other\r\n")).starts_with("HTTP/1.1 403")); assert!(!page.to_lowercase().contains("access-control"));
        door.stop.store(true, Ordering::Release); thread.join().unwrap();
        // The listener is gone with its thread: the number can be taken again.
        assert!((0..100).any(|_| { let free = std::net::TcpListener::bind(("127.0.0.1", door.port())).is_ok(); if !free { std::thread::sleep(Duration::from_millis(50)); } free }));
    }
}

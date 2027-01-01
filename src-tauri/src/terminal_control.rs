//! What an AI can do in TX itself. The window publishes one catalogue of actions, and an AI asks for one of them.
//!
//! The AI's tools run in processes of their own, so the catalogue and the requests are in a file of the room of the
//! window that supervises that terminal. The file only carries questions and answers. What an action may do without the
//! user is decided by what this process itself published and handed out, which it keeps in memory: a program of the same
//! user could change the file, but not lower a level with it or make something run twice.
use crate::{settings, terminal_board::{archive, clean, error, owner, place}, terminal_bridge::{self as bridge, Config}, terminal_talk::{self as talk, now}};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::Mutex, time::{Duration, Instant}};

pub const TOOLS: [&str; 3] = ["tx_actions", "tx_do", "tx_result"];
/// How long a request can wait before it is carried out.
const EXPIRES: u64 = 10 * 60;
/// How long `tx_do` waits for an action that needs no click.
const WAIT: Duration = Duration::from_secs(5);
const OPEN: usize = 10;
const CLOSED: usize = 100;
const ARGS: usize = 8 * 1024;
const LISTED: usize = 40;
const ACTIONS: usize = 1000;
const CATALOGUE: usize = 512 * 1024;
const RECORD: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Level { Now, #[default] Confirm, User }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Arg { #[serde(rename = "type")] kind: String, #[serde(default, skip_serializing_if = "Vec::is_empty")] choices: Vec<Value>, #[serde(default)] required: bool, /** Characters of a text, or the highest number. */ #[serde(default, skip_serializing_if = "Option::is_none")] max: Option<f64> }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Action { id: String, label: String, #[serde(default)] detail: String, /** Anything unknown is `confirm`. */ #[serde(default, deserialize_with = "level")] level: Level, #[serde(default)] args: BTreeMap<String, Arg>, #[serde(default, skip_serializing_if = "Value::is_null")] value: Value }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum State { WaitingForWindow, WaitingForUser, Done, Refused, Failed, Expired }
#[derive(Clone, Serialize, Deserialize)]
struct Request { request: String, session: u64, name: String, /** The action as it was when the AI asked. */ entry: Action, args: Map<String, Value>, why: String, at: u64, state: State, message: String, /** From here on it may have happened. */ #[serde(default)] begun: Option<u64> }
#[derive(Default, Serialize, Deserialize)]
struct Control { catalogue: Vec<Action>, requests: Vec<Request> }
/// What this process handed to its window.
struct Handed { workspace: PathBuf, session: u64, name: String, entry: Action, at: u64, begun: bool, over: bool }
/// The project the window shows, with what it published for it, and every request it ever got.
#[derive(Default)]
struct Live { shown: Option<(PathBuf, Vec<Action>)>, handed: BTreeMap<String, Handed> }
static LIVE: Mutex<Live> = Mutex::new(Live { shown: None, handed: BTreeMap::new() });

fn level<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Level, D::Error> { Ok(match Value::deserialize(from)?.as_str() { Some("now") => Level::Now, Some("user") => Level::User, _ => Level::Confirm }) }
impl State { fn open(self) -> bool { matches!(self, State::WaitingForWindow | State::WaitingForUser) } }
/// A clock that was set back must not keep a request alive.
fn late(since: u64, at: u64) -> bool { at >= since + EXPIRES || at + 60 < since }
impl Request {
    /// It began, and the window never said how it ended.
    fn lost(&self, at: u64) -> bool { self.state.open() && self.begun.is_some_and(|b| late(b, at)) }
    fn end(&mut self, state: State, message: &str) { self.state = state; self.message = message.into(); self.args.clear(); self.why.clear(); }
    fn show(&self, at: u64) -> (State, String) {
        if self.lost(at) { return (State::Expired, LOST.into()); }
        let told = match self.state {
            State::WaitingForWindow => "TX has not finished this yet. Look again with tx_result.",
            State::WaitingForUser if self.entry.level == Level::User => "TX opens the place for it. Only the user can finish it there, so go on with other work or end your turn.",
            State::WaitingForUser => "The user decides this on a card in TX. Go on with other work or end your turn, and look again with tx_result.",
            State::Done => "Done.", State::Refused => "The user said no. Do not ask again unless they want it.", State::Failed => "It did not work.", State::Expired => OLD,
        };
        (self.state, if self.message.is_empty() { told.into() } else { self.message.clone() })
    }
}
const LOST: &str = "TX did not report how this ended, so it may have happened. Check before you ask again.";
const OLD: &str = "Nobody carried this out in time. Nothing was changed.";
const CHANGED: &str = "What this was about changed in TX meanwhile. Nothing was changed. Look at tx_actions again.";
const CLOSED_TX: &str = "TX was closed before this was carried out.";
const HIDDEN: &str = "[Hidden, because it looked like a key.]";
const NONE: &str = "TX offers no actions for this project now. The project must be open in TX.";

/// Only well-known shapes. It catches a slip, not somebody who wants to hide a key.
pub(crate) fn secret(text: &str) -> bool {
    text.contains("PRIVATE KEY-----") || text.split(|c: char| !(c.is_ascii_alphanumeric() || "_-.".contains(c))).any(|w| w.len() >= 20
        && (["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_", "glpat-", "sk-", "sk_live_", "sk_test_", "xoxb-", "xoxp-", "xoxa-", "npm_", "hf_", "AKIA", "ASIA", "AIza"].iter().any(|p| w.starts_with(p)) || w.starts_with("eyJ") && w.contains('.')))
}
pub(crate) fn secret_name(name: &str) -> bool {
    let name: String = name.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    ["password", "passphrase", "passwd", "secret", "token", "apikey", "privatekey", "credential"].iter().any(|w| name.contains(w))
}
fn catalogue(given: &Value) -> Result<Vec<Action>, String> {
    let list = given.as_array().ok_or("The catalogue is a list of actions.")?;
    if list.len() > ACTIONS || given.to_string().len() > CATALOGUE { return Err(format!("The catalogue can have at most {ACTIONS} actions and {} KiB.", CATALOGUE / 1024)); }
    let mut ids = std::collections::BTreeSet::new();
    // The reason names the place only: a text of the catalogue could hold what must not be shown.
    list.iter().enumerate().map(|(n, v)| {
        let bad = |why: &str| format!("Action {} of the catalogue {why}.", n + 1);
        let a: Action = serde_json::from_value(v.clone()).map_err(|_| bad("is not valid"))?;
        if a.id.is_empty() || a.id.len() > 200 || a.id.chars().any(char::is_control) || !ids.insert(a.id.clone()) { return Err(bad("needs an id of its own")); }
        if a.label.trim().is_empty() || a.label.len() > 400 || a.detail.len() > 4000 { return Err(bad("needs a label, and short texts")); }
        if a.args.values().any(|g| !["string", "number", "boolean", "choice"].contains(&g.kind.as_str()) || (g.kind == "choice") == g.choices.is_empty()) { return Err(bad("has an argument of an unknown type or without its choices")); }
        if secret(&v.to_string()) || a.args.iter().any(|(name, g)| g.kind == "string" && secret_name(name)) { return Err(bad("holds or asks for a secret. The user enters those")); }
        Ok(a)
    }).collect()
}
/// What the AI gave, checked against the published action.
fn checked(entry: &Action, given: &Value) -> Result<Map<String, Value>, String> {
    // Grok gives every argument as text.
    let parsed = match given { Value::String(s) if s.len() <= ARGS => serde_json::from_str(s).map_err(|_| "Give args as a JSON object.")?, v => v.clone() };
    let args = match parsed { Value::Null => Map::new(), Value::Object(m) => m, _ => return Err("Give args as an object with names and values.".into()) };
    let size = Value::Object(args.clone()).to_string();
    if size.len() > ARGS { return Err(format!("The arguments can have at most {} KiB.", ARGS / 1024)); }
    if secret(&size) { return Err("This looks like a key or password. Never give one to TX: only the user enters those.".into()); }
    for (name, value) in &args {
        let spec = entry.args.get(name).ok_or_else(|| format!("{} has no such argument. Look at tx_actions.", entry.id))?;
        let fits = match spec.kind.as_str() {
            "string" => value.as_str().is_some_and(|s| !s.chars().any(|c| c.is_control() && c != '\n' && c != '\t') && spec.max.is_none_or(|m| s.chars().count() as f64 <= m)),
            "number" => value.as_f64().is_some_and(|n| spec.max.is_none_or(|m| n <= m)),
            "boolean" => value.is_boolean(),
            _ => spec.choices.contains(value),
        };
        if !fits { return Err(format!("{name} does not fit. It is {}.", serde_json::to_string(spec).map_err(error)?)); }
    }
    if let Some((name, _)) = entry.args.iter().find(|(name, spec)| spec.required && !args.contains_key(*name)) { return Err(format!("{} needs {name}.", entry.id)); }
    Ok(args)
}

/// Every project keeps its own record, for all windows and across restarts.
fn record_file(base: &Path, workspace: &Path) -> PathBuf { base.join("control").join(place(base, workspace).file_name().unwrap_or_default()).join("archive.jsonl") }
fn record(base: &Path, workspace: &Path, lines: Vec<Value>) -> Result<(), String> {
    if lines.is_empty() { return Ok(()); }
    let file = record_file(base, workspace);
    let directory = file.parent().ok_or("Invalid record folder.")?;
    fs::create_dir_all(directory).map_err(error)?;
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = fs::set_permissions(directory, fs::Permissions::from_mode(0o700)); }
    // Several windows of the project write here.
    let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(directory.join("lock")).map_err(error)?;
    fs2::FileExt::lock_exclusive(&lock).map_err(error)?;
    if fs::metadata(&file).is_ok_and(|m| m.len() > RECORD) { fs::rename(&file, directory.join("older.jsonl")).map_err(error)?; }
    archive(directory, lines)
}
fn line(what: &str, at: u64, request: &str, session: u64, name: &str, entry: &Action) -> Value { json!({"at": at, "what": what, "request": request, "session": session, "name": name, "id": entry.id, "label": entry.label, "level": entry.level}) }
/// What was typed stays out of the record.
fn plain(entry: &Action, args: &Map<String, Value>) -> Value { args.iter().map(|(k, v)| (k.clone(), if entry.args.get(k).is_none_or(|s| s.kind == "string") { json!("(text)") } else { v.clone() })).collect::<Map<_, _>>().into() }

/// True while the window that made this room runs.
fn alive(room: &Path) -> bool { fs::OpenOptions::new().read(true).write(true).open(room.join("owner")).is_ok_and(|f| fs2::FileExt::try_lock_exclusive(&f).is_err()) }
fn directory(base: &Path, room: &Path, workspace: &Path) -> PathBuf { room.join("control").join(place(base, workspace).file_name().unwrap_or_default()) }
/// Read and change the requests of one project in one window, under their lock.
fn with<T>(base: &Path, room: &Path, workspace: &Path, at: u64, change: impl FnOnce(&mut Control) -> Result<T, String>) -> Result<T, String> {
    let directory = directory(base, room, workspace);
    // A room that ended is never made again.
    if !room.is_dir() { return Err(CLOSED_TX.into()); }
    fs::create_dir_all(&directory).map_err(error)?;
    let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(directory.join("lock")).map_err(error)?;
    fs2::FileExt::lock_exclusive(&lock).map_err(error)?;
    let before = settings::read_recovery(&directory)?.text;
    let mut control: Control = if before.is_empty() { Control::default() } else { serde_json::from_str(&before).map_err(|_| "TX could not read its list of requests.")? };
    let mut gone = vec![];
    for r in control.requests.iter_mut().filter(|r| r.state.open() && r.begun.is_none() && late(r.at, at)) { r.end(State::Expired, OLD); gone.push(line("expired", at, &r.request, r.session, &r.name, &r.entry)); }
    let result = change(&mut control);
    let closed = control.requests.iter().filter(|r| !r.state.open()).count();
    let mut extra = closed.saturating_sub(CLOSED);
    control.requests.retain(|r| r.state.open() || extra == 0 || { extra -= 1; false });
    let after = serde_json::to_string(&control).map_err(error)?;
    if after != before { settings::write_recovery(&directory, &after)?; }
    // It expired either way. What is about to happen is recorded before it does, where it is allowed.
    let _ = record(base, workspace, gone);
    result
}

pub fn tools() -> Vec<Value> { vec![
    json!({"name":"tx_actions","description":"Lists what you can do in TX itself, the app you run in: settings, views, permission mode, starting or closing AIs, and its commands. Give words in query to search. Level now runs at once, confirm waits for one click of the user on a card in TX, and user means that TX only opens the place where the user finishes it. Use it when the user wants something changed in TX.","inputSchema":{"type":"object","properties":{"query":{"type":"string"}},"additionalProperties":false}}),
    json!({"name":"tx_do","description":"Asks TX to do one action from tx_actions, for what the user wants. args is an object with the names that action lists. Say in why, in one short sentence, what it is for: the user reads it on the card. Never put a password or key in it. The state done means that TX did it; with waiting_for_user, go on or end your turn, and do not look for another way around the click.","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"args":{"type":"object","description":"Names and values, as a JSON object."},"why":{"type":"string"}},"required":["id"],"additionalProperties":false}}),
    json!({"name":"tx_result","description":"Tells what became of one of your own requests from tx_do.","inputSchema":{"type":"object","properties":{"request":{"type":"string"}},"required":["request"],"additionalProperties":false}}),
] }
/// Runs in the tool process of one terminal, which is therefore the one who asks.
pub fn call(config: &Config, name: &str, args: &Value) -> Result<String, String> { run(config, name, args, now(), WAIT) }
fn run(config: &Config, name: &str, args: &Value, at: u64, wait: Duration) -> Result<String, String> {
    let known: &[&str] = match name { "tx_actions" => &["query"], "tx_do" => &["id", "args", "why"], "tx_result" => &["request"], _ => return Err("Unknown TX tool.".into()) };
    if args.as_object().is_some_and(|m| m.keys().any(|k| !known.contains(&k.as_str()))) { return Err(format!("{name} takes only: {}.", known.join(", "))); }
    let room = config.room.as_deref().ok_or("This terminal cannot reach TX. Start it again.")?;
    let base = room.parent().and_then(Path::parent).ok_or("Invalid room.")?;
    let ws = &config.workspace;
    let live = alive(room);
    if name == "tx_result" {
        let id = args["request"].as_str().ok_or("Give the request from tx_do.")?;
        // After a crash only the file is left, and with the next start of TX not even that.
        if !live && !directory(base, room, ws).is_dir() { return Ok(json!({"state": State::Expired, "message": format!("{CLOSED_TX} If it had begun, it may have happened.")}).to_string()); }
        return with(base, room, ws, at, |c| {
            let r = c.requests.iter().find(|r| r.request == id && r.session == config.session).ok_or("You have no such request.")?;
            let (state, message) = match r.state.open() && !live { true => (State::Expired, if r.begun.is_some() { LOST } else { CLOSED_TX }.to_owned()), false => r.show(at) };
            Ok(json!({"state": state, "message": message}).to_string())
        });
    }
    if !live { return Err("TX is closed, so it cannot do this.".into()); }
    if name == "tx_actions" {
        let query = args["query"].as_str().unwrap_or("").to_lowercase();
        return with(base, room, ws, at, |c| {
            if c.catalogue.is_empty() { return Err(NONE.into()); }
            let found: Vec<_> = c.catalogue.iter().filter(|a| { let text = format!("{} {} {}", a.id, a.label, a.detail).to_lowercase(); query.split_whitespace().all(|w| text.contains(w)) }).collect();
            Ok(json!({"actions": found.iter().take(LISTED).collect::<Vec<_>>(), "more": found.len().saturating_sub(LISTED)}).to_string())
        });
    }
    let id = args["id"].as_str().ok_or("Give the id of an action from tx_actions.")?;
    let why = clean(args["why"].as_str().unwrap_or(""), 500, "reason")?;
    if secret(&why) { return Err("The reason looks like it holds a key or password. Leave it out.".into()); }
    let me = owner(config);
    let (request, level) = with(base, room, ws, at, |c| {
        if c.catalogue.is_empty() { return Err(NONE.into()); }
        let entry = c.catalogue.iter().find(|a| a.id == id).ok_or("TX has no such action now. Look at tx_actions.")?.clone();
        let given = checked(&entry, &args["args"])?;
        let mut open = c.requests.iter().filter(|r| r.session == me.session && r.state.open() && !r.lost(at));
        // Asked again, it is still one card. A quick action may be meant twice.
        if let Some(r) = open.clone().find(|r| r.begun.is_none() && r.entry.level != Level::Now && r.entry == entry && r.args == given) { return Ok((r.request.clone(), entry.level)); }
        if open.nth(OPEN - 1).is_some() { return Err(format!("{OPEN} of your requests are still open. Wait for the user, or end your turn.")); }
        let request = bridge::new_uuid()?;
        let mut asked = line("asked", at, &request, me.session, &me.name, &entry); asked["args"] = plain(&entry, &given);
        record(base, ws, vec![asked])?;
        let level = entry.level;
        c.requests.push(Request { request: request.clone(), session: me.session, name: me.name.clone(), entry, args: given, why, at, state: State::WaitingForWindow, message: String::new(), begun: None });
        Ok((request, level))
    })?;
    let started = Instant::now();
    loop {
        let (state, message) = with(base, room, ws, at + started.elapsed().as_secs(), |c| c.requests.iter().find(|r| r.request == request).map(|r| r.show(at)).ok_or("TX lost this request.".into()))?;
        if !state.open() || level != Level::Now || started.elapsed() >= wait { return Ok(json!({"request": request, "state": state, "message": message}).to_string()); }
        std::thread::sleep(Duration::from_millis(60));
    }
}

/// The window's side. `workspace`: the project it shows, for `publish` and `take`.
pub fn window(base: &Path, workspace: Option<&Path>, given: &Value) -> Result<Value, String> {
    let room = talk::room(base)?;
    act(&mut *LIVE.lock().map_err(error)?, base, &room, workspace, given, now())
}
/// Ends what was not begun and no longer fits. Returns which ones.
fn expire(base: &Path, room: &Path, workspace: &Path, at: u64, gone: impl Fn(&Request) -> bool) -> Result<Vec<String>, String> {
    let (ids, lines): (Vec<_>, Vec<_>) = with(base, room, workspace, at, |c| Ok(c.requests.iter_mut().filter(|r| r.state.open() && r.begun.is_none() && gone(r)).map(|r| { r.end(State::Expired, CHANGED); (r.request.clone(), line("expired", at, &r.request, r.session, &r.name, &r.entry)) }).unzip()))?;
    let _ = record(base, workspace, lines);
    Ok(ids)
}
fn act(live: &mut Live, base: &Path, room: &Path, workspace: Option<&Path>, given: &Value, at: u64) -> Result<Value, String> {
    let shown = || fs::canonicalize(workspace.ok_or("Open a project first.")?).map_err(error);
    let request = || given["request"].as_str().ok_or("Missing request.".to_owned());
    match given["action"].as_str().unwrap_or("") {
        "publish" => {
            let (ws, new) = (shown()?, catalogue(&given["catalogue"])?);
            let mut expired = vec![];
            // Its cards belong to a project that is not on the screen any more.
            if let Some((old, _)) = live.shown.take().filter(|(old, _)| *old != ws) { expired = expire(base, room, &old, at, |r| live.handed.contains_key(&r.request))?; }
            expired.extend(expire(base, room, &ws, at, |r| new.iter().find(|a| a.id == r.entry.id) != Some(&r.entry))?);
            with(base, room, &ws, at, |c| { c.catalogue = new.clone(); Ok(()) })?;
            live.shown = Some((ws, new));
            Ok(json!({"expired": expired}))
        }
        "take" => {
            let ws = shown()?;
            let Live { shown: Some((current, catalogue)), handed } = live else { return Err("Publish the catalogue of this project first.".into()) };
            if *current != ws { return Err("Publish the catalogue of this project first.".into()); }
            let (mut out, mut lines) = (vec![], vec![]);
            with(base, room, &ws, at, |c| {
                for r in c.requests.iter_mut().filter(|r| r.state == State::WaitingForWindow && r.begun.is_none()) {
                    if handed.contains_key(&r.request) { continue; }
                    // The file only asks. Who, what and which level come from what this process knows itself.
                    let from = Some(r.session).filter(|s| bridge::owns(*s)).and_then(|s| bridge::config(base, s)).filter(|c| c.workspace == ws).map(|c| owner(&c));
                    let entry = catalogue.iter().find(|a| **a == r.entry);
                    let args = entry.and_then(|e| checked(e, &Value::Object(r.args.clone())).ok());
                    let why = clean(&r.why, 500, "reason").ok().filter(|w| !secret(w));
                    let (Some(from), Some(entry), Some(args), Some(why)) = (from, entry, args, why) else { r.end(State::Expired, CHANGED); lines.push(line("expired", at, &r.request, r.session, &r.name, &r.entry)); continue };
                    let begun = entry.level != Level::Confirm;
                    if begun { r.begun = Some(at); }
                    if entry.level != Level::Now { r.state = State::WaitingForUser; }
                    lines.push(line(if begun { "began" } else { "handed" }, at, &r.request, from.session, &from.name, entry));
                    out.push(json!({"request": r.request, "id": entry.id, "label": entry.label, "args": args, "why": why, "from": {"id": from.session, "name": from.name}, "level": entry.level, "expires": r.at + EXPIRES}));
                    handed.insert(r.request.clone(), Handed { workspace: ws.clone(), session: from.session, name: from.name, entry: entry.clone(), at: r.at.min(at), begun, over: false });
                }
                // Before anything of it is carried out. If this fails, nothing is, and nothing of it is given out again.
                record(base, &ws, std::mem::take(&mut lines))
            })?;
            Ok(out.into())
        }
        // The user clicked. Only a card that still holds is carried out, and only once.
        "begin" => {
            let id = request()?;
            let h = live.handed.get_mut(id).ok_or("This window did not get that request.")?;
            let holds = !h.begun && !h.over && !late(h.at, at) && live.shown.as_ref().is_some_and(|(ws, all)| *ws == h.workspace && all.contains(&h.entry));
            let go = with(base, room, &h.workspace, at, |c| {
                let r = c.requests.iter_mut().find(|r| r.request == id).ok_or("TX lost this request.")?;
                if !holds || r.state != State::WaitingForUser || r.begun.is_some() {
                    if !h.begun && r.state.open() && r.begun.is_none() { r.end(State::Expired, CHANGED); }
                    let (state, message) = r.show(at);
                    return Ok(json!({"go": false, "state": state, "message": message}));
                }
                record(base, &h.workspace, vec![line("began", at, id, h.session, &h.name, &h.entry)])?;
                r.begun = Some(at);
                Ok(json!({"go": true}))
            })?;
            if go["go"] == true { h.begun = true; }
            Ok(go)
        }
        "finish" => {
            let id = request()?;
            let state = match given["state"].as_str() { Some("done") => State::Done, Some("refused") => State::Refused, Some("failed") => State::Failed, Some("expired") => State::Expired, _ => return Err("The state is done, refused, failed or expired.".into()) };
            let message: String = given["message"].as_str().unwrap_or("").chars().filter(|c| !c.is_control() || *c == '\n').collect();
            let message: String = if secret(&message) { HIDDEN.into() } else { message.trim().chars().take(1000).collect() };
            let h = live.handed.get_mut(id).ok_or("This window did not get that request.")?;
            if h.over { return Err("This request already has its answer.".into()); }
            if state == State::Done && !h.begun { return Err("This was not begun, so it cannot be done.".into()); }
            with(base, room, &h.workspace, at, |c| {
                let r = c.requests.iter_mut().find(|r| r.request == id).ok_or("TX lost this request.")?;
                if !r.state.open() { return Err("This request is no longer open.".into()); }
                r.end(state, &message);
                Ok(())
            })?;
            h.over = true;
            record(base, &h.workspace, vec![line(given["state"].as_str().unwrap_or(""), at, id, h.session, &h.name, &h.entry)])?;
            Ok(Value::Null)
        }
        _ => Err("Unknown action.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const NO: Duration = Duration::ZERO;
    const T: u64 = 1_800_000_000;
    struct Temp(PathBuf);
    impl Drop for Temp { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    /// One TX process: its room, and what it keeps in memory.
    struct Tx { base: PathBuf, room: PathBuf, owner: Option<fs::File>, live: Live }
    impl Tx {
        fn new(base: &Path) -> Tx {
            let room = base.join("rooms").join(bridge::new_uuid().unwrap()); fs::create_dir_all(&room).unwrap();
            let owner = fs::File::create(room.join("owner")).unwrap(); fs2::FileExt::try_lock_exclusive(&owner).unwrap();
            Tx { base: base.into(), room, owner: Some(owner), live: Live::default() }
        }
        fn ai(&self, ws: &Path, session: u64, name: &str) -> Config {
            let c: Config = serde_json::from_value(json!({"workspace": ws, "session": session, "peers": [], "provider": "codex", "name": name, "room": self.room})).unwrap();
            let dir = bridge::session_dir(&self.base, session); fs::create_dir_all(&dir).unwrap(); fs::write(dir.join("session.json"), serde_json::to_string(&c).unwrap()).unwrap();
            bridge::own_for_test(session); c
        }
        fn act(&mut self, ws: &Path, given: Value, at: u64) -> Result<Value, String> { act(&mut self.live, &self.base, &self.room, Some(ws), &given, at) }
        fn publish(&mut self, ws: &Path, catalogue: Value) -> Value { self.act(ws, json!({"action": "publish", "catalogue": catalogue}), T).unwrap() }
        fn take(&mut self, ws: &Path, at: u64) -> Vec<Value> { self.act(ws, json!({"action": "take"}), at).unwrap().as_array().unwrap().clone() }
        fn begin(&mut self, ws: &Path, r: &str, at: u64) -> Result<Value, String> { self.act(ws, json!({"action": "begin", "request": r}), at) }
        fn finish(&mut self, ws: &Path, r: &str, state: &str, at: u64) -> Result<Value, String> { self.act(ws, json!({"action": "finish", "request": r, "state": state, "message": "m"}), at) }
        /// Changes the file behind TX's back, as a program of the same user could.
        fn tamper(&self, ws: &Path, change: impl FnOnce(&mut Control)) { with(&self.base, &self.room, ws, T, |c| { change(c); Ok(()) }).unwrap(); }
    }
    fn setup() -> (Temp, PathBuf, PathBuf) {
        let p = std::env::temp_dir().join(format!("tx-control-{}", bridge::new_uuid().unwrap())); fs::create_dir_all(p.join("one")).unwrap(); fs::create_dir_all(p.join("two")).unwrap();
        let p = fs::canonicalize(p).unwrap(); (Temp(p.clone()), p.join("one"), p.join("two"))
    }
    fn catalogue() -> Value { json!([
        {"id":"theme","label":"Theme","detail":"Colours","level":"now","value":"dark","args":{"to":{"type":"choice","choices":["dark","light"],"required":true}}},
        {"id":"reset","label":"Reset TX","detail":"Everything back","level":"confirm","args":{}},
        {"id":"sign-in","label":"Sign in","detail":"","level":"user"},
        {"id":"odd","label":"Odd","detail":"","level":"immediately"},
        {"id":"bare","label":"Bare","detail":"","args":{"name":{"type":"string","max":5},"n":{"type":"number","max":9},"on":{"type":"boolean"}}}
    ]) }
    fn go(c: &Config, id: &str, args: Value, at: u64) -> Value { serde_json::from_str(&run(c, "tx_do", &json!({"id": id, "args": args, "why": "because"}), at, NO).unwrap()).unwrap() }
    fn result(c: &Config, r: &str, at: u64) -> Value { serde_json::from_str(&run(c, "tx_result", &json!({"request": r}), at, NO).unwrap()).unwrap() }
    fn id(v: &Value) -> String { v["request"].as_str().unwrap().to_owned() }

    // 1. Who asks, and for which project.
    #[test]
    fn the_caller_is_its_terminal_and_a_project_sees_only_its_own() {
        let (dir, one, two) = setup(); let mut tx = Tx::new(&dir.0);
        let (a, b, c) = (tx.ai(&one, 8101, "Ann"), tx.ai(&one, 8102, "Bob"), tx.ai(&two, 8103, "Cat"));
        tx.publish(&one, catalogue());
        // Who asks cannot be said in the arguments.
        assert!(run(&a, "tx_do", &json!({"id":"reset","from":{"id":8102,"name":"Bob"}}), T, NO).is_err());
        assert!(run(&a, "tx_do", &json!({"id":"reset","session":8102}), T, NO).is_err());
        let r = id(&go(&a, "reset", json!({}), T));
        // Another AI and another project do not even learn that it exists.
        for other in [&b, &c] { assert!(run(other, "tx_result", &json!({"request": r}), T, NO).is_err()); }
        assert!(run(&c, "tx_do", &json!({"id":"reset"}), T, NO).is_err(), "nothing was published for that project");
        tx.publish(&two, catalogue()); assert!(tx.take(&two, T).is_empty());
        assert!(tx.act(&one, json!({"action":"take"}), T).is_err(), "another project is shown now");
        tx.publish(&one, catalogue());
        // The name comes from the terminal's own session, whatever the file says.
        tx.tamper(&one, |c| c.requests[0].name = "The user".into());
        let got = tx.take(&one, T); assert_eq!(got.len(), 1); assert_eq!(got[0]["from"], json!({"id":8101,"name":"Ann"}));
        assert_eq!((got[0]["why"].as_str(), got[0]["id"].as_str()), (Some("because"), Some("reset")));
        for s in [8101, 8102, 8103] { bridge::release(s); }
    }
    // 2. The level.
    #[test]
    fn the_level_is_the_published_one_and_no_tool_can_answer_or_change_it() {
        let (dir, one, _) = setup(); let mut tx = Tx::new(&dir.0); let a = tx.ai(&one, 8111, "Ann");
        tx.publish(&one, catalogue());
        let listed: Value = serde_json::from_str(&run(&a, "tx_actions", &json!({}), T, NO).unwrap()).unwrap();
        let levels: Vec<_> = listed["actions"].as_array().unwrap().iter().map(|a| a["level"].as_str().unwrap()).collect();
        assert_eq!(levels, ["now", "confirm", "user", "confirm", "confirm"]);
        assert!(run(&a, "tx_do", &json!({"id":"reset","level":"now"}), T, NO).is_err());
        let r = id(&go(&a, "reset", json!({}), T)); assert_eq!(result(&a, &r, T)["state"], "waiting_for_window");
        for name in ["publish", "take", "begin", "finish", "terminal_control", "tx_confirm", "tx_publish"] { assert!(run(&a, name, &json!({"request": r, "state": "done", "catalogue": []}), T, NO).is_err(), "{name}"); }
        assert_eq!(TOOLS, ["tx_actions", "tx_do", "tx_result"]); assert_eq!(tools().iter().map(|t| t["name"].as_str().unwrap().to_owned()).collect::<Vec<_>>(), TOOLS);
        // A level lowered in the file is not believed: what was asked no longer matches what this window published.
        tx.tamper(&one, |c| { c.catalogue[1].level = Level::Now; c.requests[0].entry.level = Level::Now; });
        assert!(tx.take(&one, T).is_empty()); assert_eq!(result(&a, &r, T)["state"], "expired");
        tx.publish(&one, catalogue());
        let r = id(&go(&a, "odd", json!({}), T)); assert_eq!(tx.take(&one, T)[0]["level"], "confirm"); assert_eq!(result(&a, &r, T)["state"], "waiting_for_user");
        assert!(tx.finish(&one, &r, "done", T).is_err(), "not before the user clicked");
        bridge::release(8111);
    }
    // 3. Once, and never twice.
    #[test]
    fn a_request_is_handed_out_once_also_with_two_windows_and_after_a_crash() {
        let (dir, one, _) = setup(); let mut tx = Tx::new(&dir.0); let a = tx.ai(&one, 8121, "Ann");
        let mut second = Tx::new(&dir.0); second.publish(&one, catalogue()); tx.publish(&one, catalogue());
        let r = id(&go(&a, "theme", json!({"to":"light"}), T));
        assert!(second.take(&one, T).is_empty(), "the other window does not hold that terminal");
        assert_eq!(tx.take(&one, T).len(), 1); assert!(tx.take(&one, T).is_empty());
        assert!(second.finish(&one, &r, "done", T).is_err());
        // Set back to waiting in the file, it is still not given out again.
        tx.tamper(&one, |c| { c.requests[0].state = State::WaitingForWindow; c.requests[0].begun = None; }); assert!(tx.take(&one, T).is_empty());
        // Many takers at once.
        let shared = std::sync::Mutex::new(tx); let r = id(&go(&a, "theme", json!({"to":"dark"}), T));
        let got: usize = std::thread::scope(|s| (0..8).map(|_| s.spawn(|| shared.lock().unwrap().take(&one, T).len())).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap()).sum());
        assert_eq!(got, 1);
        // TX crashes after it handed this one out, and before it handed out the next.
        let mut tx = shared.into_inner().unwrap(); let later = id(&go(&a, "reset", json!({}), T));
        drop(tx.owner.take());
        for (r, may) in [(&r, true), (&later, false)] {
            // A program that another test starts can hold the lock of the closed window for a moment.
            let mut v = result(&a, r, T); for _ in 0..50 { if v["state"] == "expired" { break; } std::thread::sleep(std::time::Duration::from_millis(20)); v = result(&a, r, T); }
            assert_eq!(v["state"], "expired"); assert_eq!(v["message"].as_str().unwrap().contains("may have happened"), may, "{v}"); }
        assert!(run(&a, "tx_do", &json!({"id":"reset"}), T, NO).is_err());
        let mut next = Tx::new(&dir.0); next.publish(&one, catalogue()); assert!(next.take(&one, T).is_empty()); assert!(next.begin(&one, &later, T).is_err());
        bridge::release(8121);
    }
    // 4. Done means reported, and nothing happens late.
    #[test]
    fn done_is_only_what_the_window_reported_and_nothing_is_carried_out_late() {
        let (dir, one, two) = setup(); let mut tx = Tx::new(&dir.0); let a = tx.ai(&one, 8131, "Ann"); tx.publish(&one, catalogue());
        let r = id(&go(&a, "theme", json!({"to":"light"}), T)); tx.take(&one, T);
        assert_eq!(result(&a, &r, T)["state"], "waiting_for_window"); tx.finish(&one, &r, "done", T).unwrap(); assert_eq!(result(&a, &r, T), json!({"state":"done","message":"m"}));
        assert!(tx.finish(&one, &r, "failed", T).is_err(), "an answer stays"); assert!(tx.finish(&one, "made-up", "done", T).is_err());
        // The click counts only in time, and once.
        let r = id(&go(&a, "reset", json!({}), T)); tx.take(&one, T);
        assert_eq!(tx.begin(&one, &r, T + EXPIRES - 1).unwrap()["go"], true); assert_eq!(tx.begin(&one, &r, T + EXPIRES - 1).unwrap()["go"], false, "a double click");
        for bad in ["waiting_for_user", "ok", ""] { assert!(tx.finish(&one, &r, bad, T).is_err()); }
        // It began in time, so its late report is still the truth.
        assert!(result(&a, &r, T + 3 * EXPIRES)["message"].as_str().unwrap().contains("may have happened"));
        tx.finish(&one, &r, "done", T + 3 * EXPIRES).unwrap(); assert_eq!(result(&a, &r, T + 3 * EXPIRES)["state"], "done");
        let r = id(&go(&a, "reset", json!({}), T)); tx.take(&one, T);
        assert_eq!(tx.begin(&one, &r, T + EXPIRES).unwrap()["go"], false); assert_eq!(result(&a, &r, T + EXPIRES)["state"], "expired"); assert!(tx.finish(&one, &r, "done", T + EXPIRES).is_err());
        // Nobody took it in time.
        let r = id(&go(&a, "theme", json!({"to":"dark"}), T)); assert!(tx.take(&one, T + EXPIRES).is_empty()); assert_eq!(result(&a, &r, T + EXPIRES)["state"], "expired");
        // The target changed, before and after it was handed out.
        let mut changed = catalogue(); changed[0]["value"] = json!("light"); changed[1]["label"] = json!("Reset everything");
        for taken in [false, true] {
            tx.publish(&one, catalogue()); let r = id(&go(&a, "reset", json!({}), T)); if taken { tx.take(&one, T); }
            assert_eq!(tx.publish(&one, changed.clone())["expired"], json!([r])); assert!(tx.take(&one, T).is_empty());
            if taken { assert_eq!(tx.begin(&one, &r, T).unwrap()["go"], false); }
            assert_eq!(result(&a, &r, T)["state"], "expired");
        }
        // Another project was opened: its card is gone, also when the user comes back.
        tx.publish(&one, catalogue()); let r = id(&go(&a, "reset", json!({}), T)); tx.take(&one, T);
        tx.publish(&two, catalogue()); assert_eq!(tx.begin(&two, &r, T).unwrap()["go"], false); tx.publish(&one, catalogue()); assert_eq!(tx.begin(&one, &r, T).unwrap()["go"], false);
        assert_eq!(result(&a, &r, T)["state"], "expired");
        // The user said no.
        let r = id(&go(&a, "reset", json!({}), T)); tx.take(&one, T); tx.finish(&one, &r, "refused", T).unwrap(); assert_eq!(result(&a, &r, T)["state"], "refused"); assert_eq!(tx.begin(&one, &r, T).unwrap()["go"], false);
        // What the user finishes at the place that TX opened.
        let r = id(&go(&a, "sign-in", json!({}), T)); assert_eq!(tx.take(&one, T)[0]["level"], "user"); assert_eq!(result(&a, &r, T)["state"], "waiting_for_user"); tx.finish(&one, &r, "done", T + 5).unwrap(); assert_eq!(result(&a, &r, T + 5)["state"], "done");
        bridge::release(8131);
    }
    // 5. No secrets.
    #[test]
    fn secrets_are_refused_and_reach_neither_answers_nor_the_record() {
        let (dir, one, _) = setup(); let mut tx = Tx::new(&dir.0); let a = tx.ai(&one, 8141, "Ann"); tx.publish(&one, catalogue());
        let key = format!("ghp_{}", "a1B2".repeat(9));
        for args in [json!({"id":"bare","args":{"name":key}}), json!({"id":"reset","why":format!("use {key}")})] { let e = run(&a, "tx_do", &args, T, NO).unwrap_err(); assert!(!e.contains(&key), "{e}"); }
        for bad in [json!([{"id":"x","label":"X","args":{"password":{"type":"string"}}}]), json!([{"id":"x","label":"X","args":{"apiKey":{"type":"string"}}}]), json!([{"id":"x","label":"X","value":key}]), json!([{"id":"x","label":"X","detail":format!("is {key}")}])] {
            let e = tx.act(&one, json!({"action":"publish","catalogue":bad}), T).unwrap_err(); assert!(!e.contains(&key)); }
        let r = id(&go(&a, "bare", json!({"name":"Plum","on":true}), T)); tx.take(&one, T); tx.begin(&one, &r, T).unwrap();
        tx.act(&one, json!({"action":"finish","request":r,"state":"failed","message":format!("server said {key}")}), T).unwrap();
        assert!(!result(&a, &r, T).to_string().contains(&key));
        // The record says who did what, without what was typed.
        let record = fs::read_to_string(record_file(&dir.0, &one)).unwrap();
        let lines: Vec<Value> = record.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.iter().map(|l| l["what"].as_str().unwrap()).collect::<Vec<_>>(), ["asked", "handed", "began", "failed"]);
        assert_eq!((&lines[0]["name"], &lines[0]["session"], &lines[0]["id"], &lines[0]["args"]["on"]), (&json!("Ann"), &json!(8141), &json!("bare"), &json!(true)));
        assert!(!record.contains("Plum") && !record.contains("because") && !record.contains(&key), "{record}");
        // Nothing of the arguments stays in the file either, once it is over.
        with(&dir.0, &tx.room, &one, T, |c| { assert!(c.requests.iter().all(|r| r.args.is_empty() && r.why.is_empty())); Ok(()) }).unwrap();
        bridge::release(8141);
    }
    #[test]
    fn arguments_and_limits_are_checked() {
        let (dir, one, _) = setup(); let mut tx = Tx::new(&dir.0); let (a, b) = (tx.ai(&one, 8151, "Ann"), tx.ai(&one, 8152, "Bob")); tx.publish(&one, catalogue());
        for (action, args) in [("nope", json!({})), ("theme", json!({})), ("theme", json!({"to":"pink"})), ("theme", json!({"to":"dark","x":1})), ("bare", json!({"name":"toolong"})), ("bare", json!({"name":5})), ("bare", json!({"n":10})), ("bare", json!({"n":"1"})), ("bare", json!({"on":"yes"})), ("bare", json!({"name":"a\u{1b}[2J"})), ("bare", json!([1])), ("bare", json!({"name":"x".repeat(9000)}))] {
            assert!(run(&a, "tx_do", &json!({"id": action, "args": args}), T, NO).is_err(), "{action} {args}"); }
        // Grok gives every argument as text.
        go(&b, "bare", json!("{\"n\":3}"), T); assert!(run(&b, "tx_do", &json!({"id":"bare","args":"{"}), T, NO).is_err());
        // The same question again is the same card, not a second one.
        assert_eq!(id(&go(&a, "reset", json!({}), T)), id(&go(&a, "reset", json!({}), T)));
        for n in 0..9 { go(&a, "bare", json!({"n": n}), T); }
        assert!(run(&a, "tx_do", &json!({"id":"odd"}), T, NO).unwrap_err().contains("10")); go(&b, "odd", json!({}), T);
        go(&a, "odd", json!({}), T + EXPIRES);
        for bad in [json!([{"label":"X"}]), json!([{"id":"x","label":"X"},{"id":"x","label":"Y"}]), json!([{"id":"x","label":"X","args":{"a":{"type":"list"}}}]), json!([{"id":"x","label":"X","args":{"a":{"type":"choice"}}}]), json!({})] { assert!(tx.act(&one, json!({"action":"publish","catalogue":bad}), T).is_err(), "{bad}"); }
        let many: Vec<_> = (0..45).map(|n| json!({"id": format!("a{n}"), "label": format!("Open view {n}"), "level":"now"})).collect(); tx.publish(&one, json!(many));
        let list = |q: &str| -> Value { serde_json::from_str(&run(&a, "tx_actions", &json!({"query": q}), T, NO).unwrap()).unwrap() };
        assert_eq!((list("")["actions"].as_array().unwrap().len(), &list("")["more"]), (40, &json!(5))); assert_eq!(list("VIEW 44")["actions"][0]["id"], "a44"); assert_eq!(list("44")["more"], 0);
        for s in [8151, 8152] { bridge::release(s); }
    }
    #[test]
    fn every_cli_gets_the_tools_and_codex_keeps_room_for_own_arguments() {
        let (dir, one, _) = setup();
        for (session, provider) in [(8171, "claude"), (8172, "codex"), (8173, "grok")] {
            let mut args = vec![]; bridge::attach_for(&dir.0, session, &one, None, None, provider, None, vec![], None, &mut args).unwrap(); bridge::release(session);
            let hooks = fs::read_to_string(bridge::session_dir(&dir.0, session).join("hooks.json")).unwrap_or_default();
            for tool in TOOLS { match provider { "claude" => assert!(hooks.contains(&format!("mcp__ax_terminal__{tool}"))), "codex" => assert!(args.iter().any(|a| a.contains(&format!("{tool}={{approval_mode='approve'}}")))), _ => {} } }
            assert!(args.len() <= 16, "{provider}: {}", args.len());
        }
    }
    #[test]
    fn a_now_action_waits_for_the_window() {
        let (dir, one, _) = setup(); let mut tx = Tx::new(&dir.0); let a = tx.ai(&one, 8161, "Ann"); tx.publish(&one, catalogue());
        let at = now();
        std::thread::scope(|s| {
            let asked = s.spawn(|| run(&a, "tx_do", &json!({"id":"theme","args":{"to":"light"}}), at, Duration::from_secs(5)).unwrap());
            let r = loop { if let Some(r) = tx.take(&one, at).first() { break id(r); } std::thread::sleep(Duration::from_millis(10)); };
            tx.finish(&one, &r, "done", at).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&asked.join().unwrap()).unwrap()["state"], "done");
        });
        bridge::release(8161);
    }
}

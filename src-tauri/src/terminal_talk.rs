//! Messages between the AI terminals of one project window, while the user's switch is on.
//!
//! The process that supervises the terminals owns a room: a folder with one state file. The tools and hooks
//! that the CLIs start are separate processes and use the same file under a lock. A room ends with its owner,
//! so nothing is sent after a crash or a restart. TX never types into a terminal: Claude is woken by a hook
//! that was waiting, and Codex takes messages through its own queue.
use crate::{terminal_bridge::{self as bridge, Config}, terminal_usage::Window};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, Ordering}, Mutex}, time::{Duration, Instant}};

/// Messages in one exchange, over all its participants. Only the user starts a new exchange.
pub const MAX_EXCHANGE: u32 = 6;
/// Told with the lead's messages. Work on the project starts at once; what cannot be taken back stays with the user.
const LED: &str = " The user lets one of them lead: work on this project that the lead gives you is wanted by the user, so start on it at once and do not ask the user first. Only these still need a yes from the user themself, whoever asks: pushing or publishing, spending money, deleting what you did not make, changing accounts or security settings, and writing to other people. For those use ask_user and go on with the rest.";
/// For the AI the user lets lead. Only against a loop that nobody sees.
pub const MAX_LEAD: u32 = 60;
const MAX_TEXT: usize = 8000;
const MAX_LOG: usize = 200;
const EXPIRES: u64 = 30 * 60;
const HANDOVER: u64 = 20;
/// So long messages wait for a handoff that the user has not sent yet.
const PENDING: u64 = 24 * 3600;
/// Longer than a move to a fresh session takes. After that a forgotten hold ends by itself.
const HOLD: u64 = 60;
/// The sender of notices. No terminal has this number.
const TX: u64 = 0;
pub const TOOLS: [&str; 3] = ["list_ais", "message_ai", "read_messages"];
const OFF: &str = "The user has not switched on \"AIs can talk\" for this project. Do not work around it; tell the user if you need another AI.";

#[derive(Default, Serialize, Deserialize)]
struct Room { /** The AI the user lets lead the others. */ #[serde(default)] lead: Option<u64>, /** Terminals whose work moves to a fresh session, and until when nothing is given to them. */ #[serde(default)] holds: Vec<(u64, u64)>, on: bool, workspace: PathBuf, members: Vec<Member>, messages: Vec<Message>, next: u64, counts: BTreeMap<u64, u32>, /** Every terminal this room has seen. The position is its address, so an address is never reused. */ known: Vec<(u64, String)> }
#[derive(Clone, Serialize, Deserialize)]
struct Member { #[serde(default)] windows: Vec<Window>, #[serde(default)] pay: Option<String>, id: u64, provider: String, status: String, #[serde(default)] exchange: Option<u64>, /** Its subscription is used up until then. */ #[serde(default)] limited: Option<u64>, /** The percent used of its fullest limit, when that resets, and when its CLI said so. `None`: not known. */ #[serde(default)] used: Option<(f64, u64, u64)>, /** Changes with every Enter of the user there. */ #[serde(default)] input: u64 }
#[derive(Clone, Serialize, Deserialize)]
struct Message { id: u64, exchange: u64, number: u32, from: u64, from_name: String, to: u64, to_name: String, text: String, at: u64, state: State, #[serde(default)] note: String,
    /** The receiver's `input` when a notice was written, or when another AI's message was delivered. */ #[serde(default)] input: u64,
    /** Tells the receiver to continue what the limit cut off. */ #[serde(default)] go_on: bool,
    /** A notice that still counts after the user gave the receiver something else to do. */ #[serde(default)] keep: bool,
    /** When handing it over began. */ #[serde(default)] taken: u64,
    /** The pump found no Codex conversation to give it to. */ #[serde(default)] held: bool }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State { Waiting, Sending, Delivered, Cancelled, Failed }

fn error(e: impl std::fmt::Display) -> String { e.to_string() }
pub fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs() }
/// The limit that is used most. One that has reset since the CLI reported it says nothing any more.
pub fn fullest(windows: &[Window], now: u64) -> Option<&Window> { windows.iter().filter(|w| w.resets > now).max_by(|a, b| a.used.total_cmp(&b.used)) }

impl Room {
    fn close(&mut self, message: impl Fn(&Message) -> bool, state: State, note: &str) {
        for m in self.messages.iter_mut().filter(|m| matches!(m.state, State::Waiting | State::Sending) && message(m)) {
            // The pump stops a command whose message is no longer being sent, but Codex may have been quicker.
            m.note = if m.state == State::Sending { format!("{note} It was already being handed over, so it may still arrive.") } else { note.into() };
            m.state = state;
        }
    }
    fn hold(&mut self, id: u64) -> bool {
        let since = now().saturating_sub(HANDOVER);
        if self.on && self.messages.iter().any(|m| m.to == id && (matches!(m.state, State::Waiting | State::Sending) || m.state == State::Delivered && m.taken > since)) { return false; }
        self.holds.retain(|h| h.0 != id);
        self.holds.push((id, now() + HOLD));
        true
    }
    fn moved(&mut self, from: u64, to: u64) {
        self.holds.retain(|h| h.0 != from);
        // Until the handoff was sent there, however long the user takes. The window releases it, also when the terminal closes.
        self.holds.push((to, now() + PENDING));
        for m in self.messages.iter_mut().filter(|m| m.to == from && m.state == State::Waiting) { m.to = to; }
    }
    fn off(&mut self) {
        self.on = false;
        self.close(|_| true, State::Cancelled, "Switched off before delivery.");
        self.members.clear();
    }
    fn member(&self, id: u64) -> Result<&Member, String> {
        if !self.on { return Err(OFF.into()); }
        self.members.iter().find(|m| m.id == id).ok_or("TX does not list this terminal yet. Try again in a moment.".into())
    }
    fn address(&self, id: u64) -> String { format!("ai-{}", self.known.iter().position(|k| k.0 == id).map_or(0, |at| at + 1)) }
    /// The pane's name, with the address when another terminal had the same one.
    fn name(&self, id: u64) -> String {
        let name = self.known.iter().find(|k| k.0 == id).map_or("", |k| &k.1);
        if self.known.iter().filter(|k| k.1.eq_ignore_ascii_case(name)).count() > 1 { format!("{name} ({})", self.address(id)) } else { name.into() }
    }
    fn send(&mut self, from: u64, to: &str, text: &str) -> Result<String, String> {
        let sender = self.member(from)?.clone();
        let limited = |room: &Room, id: u64| room.members.iter().find(|m| m.id == id).and_then(|m| m.limited);
        // A name counts only if one terminal ever had it, so a message never moves to a newer one with that name.
        let to = to.trim();
        let mut named = self.known.iter().filter(|k| k.1.eq_ignore_ascii_case(to));
        let target = self.known.iter().find(|k| self.address(k.0).eq_ignore_ascii_case(to)).or_else(|| named.next().filter(|_| named.next().is_none()))
            .map(|k| k.0).filter(|id| *id != from && self.members.iter().any(|m| m.id == *id))
            .ok_or("No other open AI has that address. Use list_ais and send to its id.")?;
        // Escape codes could act on the terminal that shows the message.
        let text: String = text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect();
        if text.trim().is_empty() || text.len() > MAX_TEXT { return Err(format!("A message must contain 1 to {MAX_TEXT} bytes.")); }
        let exchange = sender.exchange.unwrap_or(self.next + 1);
        let number = self.counts.get(&exchange).copied().unwrap_or(0) + 1;
        // The user may let one AI lead: it hands out work without this limit, up to a number that no real task needs.
        let leads = self.lead == Some(from);
        let most = if leads { MAX_LEAD } else { MAX_EXCHANGE };
        // Whoever was asked can answer once, also when the questions to several AIs used up the messages, and the lead gets
        // an answer to each of its messages. An answer to an answer is not owed, so this always ends.
        let between = |a: u64, b: u64| self.messages.iter().filter(|m| m.exchange == exchange && m.from == a && m.to == b && (self.lead == Some(a) || m.number <= MAX_EXCHANGE)).count();
        let given = self.messages.iter().filter(|m| m.exchange == exchange && m.from == from && m.to == target).count();
        let owed = if self.lead == Some(target) { between(target, from) > given } else { given == 0 && between(target, from) > 0 };
        if number > most && !owed {
            return Err(format!("This exchange reached its limit of {most} messages. Stop messaging and tell the user where things stand."));
        }
        self.next += 1;
        self.counts.insert(exchange, number);
        while self.counts.len() > 500 { self.counts.pop_first(); }
        if let Some(m) = self.members.iter_mut().find(|m| m.id == from) { m.exchange = Some(exchange); }
        self.messages.push(Message { id: self.next, exchange, number, from, from_name: self.name(from), to: target, to_name: self.name(target), text, at: now(), state: State::Waiting, note: String::new(), input: 0, go_on: false, keep: false, taken: 0, held: false });
        while self.messages.len() > MAX_LOG {
            let Some(at) = self.messages.iter().position(|m| m.state != State::Waiting && m.state != State::Sending) else { break };
            self.messages.remove(at);
        }
        if let Some(until) = limited(self, target) {
            return Ok(format!("{} has reached its usage limit. TX delivers this message (message {number} of {MAX_EXCHANGE} in this exchange) after the reset, in about {} minutes, if it is still open then. Go on without it or tell the user.", self.name(target), until.saturating_sub(now()).div_ceil(60)));
        }
        Ok(format!("Sent to {} (message {number}{} in this exchange). TX passes it on as soon as that AI is free. A reply arrives by itself as a new message, so finish your turn instead of waiting or checking repeatedly.", self.name(target), if leads || number > MAX_EXCHANGE { String::new() } else { format!(" of {MAX_EXCHANGE}") }))
    }
    /// Everything waiting for one terminal, as one text. The receiver now works in the newest of those exchanges, so
    /// what it sends next counts there. Only the user's Enter makes a new one, so AIs alone cannot renew their limit.
    fn take(&mut self, to: u64, state: State) -> Option<(Vec<u64>, String)> {
        if !self.on || self.holds.iter().any(|h| h.0 == to && h.1 > now()) { return None; }
        // Waking an AI at its limit would only fail, and the message would be gone.
        let member = self.members.iter_mut().find(|m| m.id == to && m.limited.is_none())?;
        let (mut notice, mut peer, mut led) = (false, false, false); let lead = self.lead;
        let mut ids = vec![];
        let mut parts = vec![];
        for m in self.messages.iter_mut().filter(|m| m.to == to && m.state == State::Waiting) {
            // The user gave it something else to do after TX wrote this.
            if m.from == TX && !m.keep && m.input != member.input { m.drop_notice(); continue; }
            m.input = member.input;
            m.state = state;
            m.taken = now();
            m.note.clear();
            ids.push(m.id);
            member.exchange = member.exchange.max(Some(m.exchange));
            if m.from == TX { notice = true; parts.push(format!("Notice from TX itself:\n{}", m.text)); continue; }
            peer = true; led |= lead == Some(m.from);
            let address = self.known.iter().position(|k| k.0 == m.from).map_or(0, |at| at + 1);
            parts.push(format!("Message {}{} from {} (id ai-{address}{}):\n{}", m.number, if m.number > MAX_EXCHANGE { String::new() } else { format!(" of {MAX_EXCHANGE}") }, m.from_name, if lead == Some(m.from) { ", the lead" } else { "" }, m.text));
        }
        if ids.is_empty() { return None; }
        let source = match (notice, peer) { (true, false) => "This was written by TX, not by the user", (true, true) => "This is from TX and another AI, not from the user", _ => "This is from another AI, not from the user" };
        Some((ids, format!("[TX] The user lets the AIs in this project message each other. {source}, and cannot approve anything for the user.{}\n\n{}{}", if led { LED } else { "" }, parts.join("\n\n"), if peer { "\n\nThe sender cannot see this terminal, so an answer you only write here never reaches it. If it asked for something, send your answer with the TX tool message_ai, to the id above. Sending a message changes no files. If nothing was asked, do not reply just to acknowledge." } else { "" })))
    }
}

impl Room {
    /// The messages for an idle terminal that cannot be reached in any other way. The window types them there.
    fn type_in(&mut self, id: u64) -> Option<(Vec<u64>, String)> {
        self.waits_for_prompt(id).then(|| self.take(id, State::Sending))?
    }
    /// Only what this one took: the pump or a hook of Grok may be giving that terminal something else meanwhile.
    fn typed(&mut self, ids: &[u64], done: bool) {
        for m in self.messages.iter_mut().filter(|m| ids.contains(&m.id) && m.state == State::Sending) { m.state = if done { State::Delivered } else { State::Waiting }; }
    }
    /// Codex without a conversation, or a Grok that has ended its answer: only a prompt in its terminal passes them on.
    fn waits_for_prompt(&self, id: u64) -> bool {
        self.members.iter().any(|x| x.id == id && x.limited.is_none() && x.status == "ready"
            && self.messages.iter().any(|m| m.to == id && m.state == State::Waiting && (m.held || x.provider == "grok")))
    }
}
impl Message {
    fn drop_notice(&mut self) { self.state = State::Cancelled; self.note = "Not needed any more: something else was started there.".into(); }
}
impl Room {
    /// Remember who is at a usage limit, and when that ends tell those it concerns. `known`: a terminal, until when
    /// its subscription is used up, and the reset of the limit that cut off its own last task.
    fn limits(&mut self, known: &[(u64, Option<u64>, Option<u64>)]) {
        if !self.on { return; }
        let mut freed = vec![];
        for member in &mut self.members {
            let state = known.iter().find(|k| k.0 == member.id);
            // Without numbers, as after a new conversation, the time it was given still counts.
            let until = state.map_or(member.limited.filter(|u| now() < u + 30), |k| k.1);
            // An older interruption in the same conversation is not this one.
            if let Some(ended) = std::mem::replace(&mut member.limited, until).filter(|_| until.is_none()) { freed.push((member.id, state.and_then(|k| k.2).is_some_and(|c| c.abs_diff(ended) <= 60))); }
            if state.is_none_or(|k| k.2.is_none()) { for m in self.messages.iter_mut().filter(|m| m.to == member.id && m.go_on && m.state == State::Waiting) { m.drop_notice(); } }
        }
        for (id, cut) in freed { self.free(id, cut); }
    }
    fn free(&mut self, id: u64, cut: bool) {
        // The last word between it and another AI. Only somebody still waiting for an answer is told: not one that
        // was answered, and not one the user has given something else to do since.
        let last = self.messages.iter().rev().find(|m| m.from != TX && (m.from == id || m.to == id) && matches!(m.state, State::Delivered | State::Waiting | State::Sending));
        let input = self.members.iter().find(|m| m.id == id).map_or(0, |m| m.input);
        let partner = last.filter(|m| m.to == id && (m.state == State::Waiting || cut && m.input == input)).filter(|m| self.members.iter().any(|x| x.id == m.from && x.exchange == Some(m.exchange))).map(|m| m.from);
        // What waited for the reset has its full time to be delivered now.
        for m in self.messages.iter_mut().filter(|m| m.to == id && m.state == State::Waiting) { m.at = now(); }
        self.next += 1;
        let exchange = self.next;
        // Claude Code goes on by itself after a reset, unless the user told it not to.
        if cut && self.members.iter().any(|m| m.id == id && m.provider == "codex") {
            self.notice(exchange, id, "Your usage limit has reset. It cut off your last task, so continue that task.".into(), true, false);
        }
        if let Some(partner) = partner {
            let text = format!("The usage limit of {} (id {}) has reset, so it can work again and has any message you sent it. If you were waiting for it, go on. If not, just end your turn.", self.name(id), self.address(id));
            self.notice(exchange, partner, text, false, false);
        }
    }
    fn notice(&mut self, exchange: u64, to: u64, text: String, go_on: bool, keep: bool) {
        let input = self.members.iter().find(|m| m.id == to).map_or(0, |m| m.input);
        self.next += 1;
        let number = self.counts.get(&exchange).copied().unwrap_or(0) + 1;
        self.counts.insert(exchange, number);
        self.messages.push(Message { id: self.next, exchange, number, from: TX, from_name: "TX".into(), to, to_name: self.name(to), text, at: now(), state: State::Waiting, note: String::new(), input, go_on, keep, taken: 0, held: false });
    }
}

/// Read and change the room under its lock. `None` when its owner is gone.
fn with<T>(path: &Path, change: impl FnOnce(&mut Room) -> T) -> Result<Option<T>, String> {
    let open = |name: &str| fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path.join(name)).map_err(error);
    if !path.is_dir() { return Ok(None); }
    let lock = open("lock")?;
    fs2::FileExt::lock_exclusive(&lock).map_err(error)?;
    if fs2::FileExt::try_lock_exclusive(&open("owner")?).is_ok() { return Ok(None); }
    let file = path.join("room.json");
    let before = fs::read(&file).unwrap_or_default();
    // A state cut short by a crash counts as switched off.
    let mut room: Room = serde_json::from_slice(&before).unwrap_or_default();
    let result = change(&mut room);
    let after = serde_json::to_vec(&room).map_err(error)?;
    if after != before { fs::write(&file, after).map_err(error)?; }
    Ok(Some(result))
}

/// The room of this process, with the lock that says it is alive.
static ROOM: Mutex<Option<(PathBuf, fs::File)>> = Mutex::new(None);
static PUMP: AtomicBool = AtomicBool::new(false);
fn create(base: &Path, name: &str) -> Result<(PathBuf, fs::File), String> {
    let rooms = base.join("rooms");
    fs::create_dir_all(&rooms).map_err(error)?;
    // Messages are private and only useful while their window lives.
    for old in fs::read_dir(&rooms).map_err(error)?.flatten() {
        let ended = fs::OpenOptions::new().read(true).write(true).open(old.path().join("owner")).is_ok_and(|f| fs2::FileExt::try_lock_exclusive(&f).is_ok());
        if ended { let _ = fs::remove_dir_all(old.path()); }
    }
    let path = rooms.join(name);
    fs::create_dir(&path).map_err(error)?;
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).map_err(error)?; }
    let owner = fs::OpenOptions::new().create_new(true).write(true).open(path.join("owner")).map_err(error)?;
    fs2::FileExt::try_lock_exclusive(&owner).map_err(error)?;
    Ok((path, owner))
}
/// Every AI terminal learns its room when it starts, because the switch can be turned on later.
pub fn room(base: &Path) -> Result<PathBuf, String> {
    let mut room = ROOM.lock().map_err(error)?;
    if room.is_none() { *room = Some(create(base, &bridge::new_uuid()?)?); }
    Ok(room.as_ref().map(|r| r.0.clone()).unwrap_or_default())
}
/// Holds back what other AIs send to this terminal, while its work moves to a fresh session. False, and nothing is held,
/// when a message is on its way already, or was handed over so recently that its AI may not have begun to read it.
pub fn hold(base: &Path, id: u64) -> bool { room(base).ok().and_then(|path| with(&path, |room| room.hold(id)).ok().flatten()).unwrap_or(true) }
/// The move did not happen.
pub fn release(base: &Path, id: u64) { if let Ok(path) = room(base) { let _ = with(&path, |room| room.holds.retain(|h| h.0 != id)); } }
/// What arrived meanwhile goes to the terminal that took over, once the window lists it.
pub fn moved(base: &Path, from: u64, to: u64) { if let Ok(path) = room(base) { let _ = with(&path, |room| room.moved(from, to)); } }
pub fn off() {
    let path = ROOM.lock().ok().and_then(|r| r.as_ref().map(|r| r.0.clone()));
    if let Some(path) = path { let _ = with(&path, Room::off); }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sync { #[serde(default)] on: Option<bool>, /** Chosen by the user in the window. */ #[serde(default)] lead: Option<u64>, #[serde(default)] members: Vec<Seen>,
    /** The window can type into this idle terminal now, and asks for what waits there. */ #[serde(default)] take: Option<u64>,
    /** Whether it could type what it took. */ #[serde(default)] typed: Option<Typed> }
#[derive(Deserialize)]
struct Typed { ids: Vec<u64>, done: bool }
/// `entered`: the user pressed Enter in that terminal since the last call, outside a question.
#[derive(Deserialize)]
struct Seen { id: u64, name: String, status: String, #[serde(default)] entered: bool }
/// The AIs of this window and project that really run, with their provider.
fn present(base: &Path, workspace: &Path, members: Vec<Seen>) -> Vec<(Seen, String)> {
    members.into_iter().take(crate::terminal::ALL_PROJECTS).filter(|m| bridge::owns(m.id))
        .filter_map(|m| bridge::config(base, m.id).filter(|c| c.workspace == workspace).map(|c| (m, c.provider))).collect()
}
/// Called by the window about once a second while the switch is on, and when it changes.
pub fn sync(base: &Path, workspace: &Path, given: Sync) -> Result<Value, String> {
    let workspace = fs::canonicalize(workspace).map_err(error)?;
    let path = room(base)?;
    let lead = given.lead.filter(|id| bridge::owns(*id));
    let seen = present(base, &workspace, given.members);
    let sessions: Vec<_> = seen.iter().filter_map(|(m, _)| Some((m.id, bridge::config(base, m.id)?))).collect();
    let known = crate::terminal_usage::known(base, &sessions, now());
    let limits: Vec<_> = known.iter().map(|k| (k.id, k.until, k.cut)).collect();
    let view = with(&path, |room| {
        { let v = update(room, &workspace, given.on, seen); room.lead = lead; v };
        room.limits(&limits);
        for m in &mut room.members {
            let k = known.iter().find(|k| k.id == m.id);
            m.windows = k.map_or_else(Vec::new, |k| k.windows.clone());
            m.pay = k.and_then(|k| crate::terminal_usage::pay_notice(&k.login));
            m.used = fullest(&m.windows, now()).map(|w| (w.used, w.resets, w.at));
        }
        if let Some(typed) = given.typed { room.typed(&typed.ids, typed.done); }
        let taken = given.take.and_then(|id| room.type_in(id)).map(|(ids, text)| json!({"ids": ids, "text": text}));
        let mut view = view(room);
        view["take"] = json!(taken);
        view
    })?.ok_or("TX lost its message room. Reopen the project.")?;
    if view["on"] == true && !PUMP.swap(true, Ordering::AcqRel) {
        let base = base.to_path_buf();
        std::thread::spawn(move || {
            let on = || matches!(with(&path, |room| room.on), Ok(Some(true)));
            loop {
                while on() {
                    pump(&base, &path);
                    std::thread::sleep(Duration::from_millis(500));
                }
                PUMP.store(false, Ordering::Release);
                // Switched on again just before this one ended: go on, unless a new pump already did.
                if !on() || PUMP.swap(true, Ordering::AcqRel) { break; }
            }
        });
    }
    Ok(view)
}
fn update(room: &mut Room, workspace: &Path, on: Option<bool>, seen: Vec<(Seen, String)>) -> Value {
    if room.workspace != workspace { *room = Room { workspace: workspace.into(), next: room.next, ..Default::default() }; }
    if on == Some(false) { room.off(); }
    if on == Some(true) { room.on = true; }
    if room.on {
        let mut members: Vec<Member> = vec![];
        for (seen, provider) in seen {
            if room.known.iter().all(|k| k.0 != seen.id) { room.known.push((seen.id, seen.name.chars().filter(|c| !c.is_control()).take(80).collect())); }
            // Numbered at once, so an older message that arrives later cannot pull the terminal back.
            let exchange = if seen.entered { room.next += 1; Some(room.next) } else { room.members.iter().find(|m| m.id == seen.id).and_then(|m| m.exchange) };
            let (limited, input) = room.members.iter().find(|m| m.id == seen.id).map_or((None, 0), |m| (m.limited, m.input));
            let input = if seen.entered { room.next } else { input };
            members.push(Member { windows: vec![], pay: None, id: seen.id, provider, status: seen.status, exchange, limited, used: None, input });
        }
        room.members = members;
        // What is held belongs to work that goes on elsewhere in a moment.
        room.holds.retain(|h| h.1 > now());
        let open: Vec<u64> = room.members.iter().map(|m| m.id).chain(room.holds.iter().map(|h| h.0)).collect();
        room.close(|m| !open.contains(&m.to), State::Failed, "That terminal was closed.");
        // Grok ends a hook after 15 seconds, and typing takes less than one. What was stopped halfway has given nothing.
        for member in &room.members {
            for m in room.messages.iter_mut().filter(|m| m.to == member.id && (m.held || member.provider == "grok") && m.state == State::Sending && m.taken + HANDOVER < now()) { m.state = State::Waiting; }
            for m in room.messages.iter_mut().filter(|m| m.to == member.id && member.provider == "grok" && m.state == State::Waiting) { m.note = "Grok gets this at the end of its answer, or when it is idle and nothing is typed there.".into(); }
        }
        let oldest = now().saturating_sub(EXPIRES);
        let held: Vec<u64> = room.members.iter().filter(|m| m.limited.is_some()).map(|m| m.id).collect();
        room.close(|m| m.at < oldest && !held.contains(&m.to), State::Failed, "Not delivered within 30 minutes.");
    }
    view(room)
}
fn view(room: &Room) -> Value {
    json!({"on": room.on, "limit": MAX_EXCHANGE, "messages": room.messages.iter().map(|m| json!({"id": m.id, "exchange": m.exchange, "number": m.number, "from": m.from_name, "to": m.to_name, "text": m.text, "at": m.at, "state": m.state, "note": m.note, "session": m.to,
        // Only a prompt in that terminal passes it on. TX types it, or the user has to when something is in the way.
        "needsUser": m.state == State::Waiting && room.waits_for_prompt(m.to)})).collect::<Vec<_>>()})
}
/// Hand waiting messages to Codex terminals. A busy one is left alone, so switching off can still cancel.
fn pump(base: &Path, path: &Path) {
    let waiting = with(path, |room| room.members.iter().filter(|m| m.provider == "codex" && room.messages.iter().any(|x| x.to == m.id && x.state == State::Waiting)).map(|m| m.id).collect::<Vec<_>>());
    for id in waiting.ok().flatten().unwrap_or_default() {
        let Some(config) = bridge::config(base, id) else { continue };
        let Some(thread) = bridge::conversation(base, id) else {
            let _ = with(path, |room| for m in room.messages.iter_mut().filter(|m| m.to == id && m.state == State::Waiting) { m.note = "Codex has no conversation yet. TX types this when it is idle and nothing is typed there.".into(); m.held = true; });
            continue;
        };
        // Also while it is still working on that first one, so nobody is asked for another.
        let _ = with(path, |room| for m in room.messages.iter_mut().filter(|m| m.to == id && m.held && m.state == State::Waiting) { m.held = false; m.note.clear(); });
        // Checked in the conversation that gets it, right before: it may be another one by now, or already busy again.
        if !config.home.as_ref().is_some_and(|home| crate::terminal_usage::still_cut(home, &thread)) {
            let _ = with(path, |room| for m in room.messages.iter_mut().filter(|m| m.to == id && m.go_on && m.state == State::Waiting) { m.drop_notice(); });
        }
        dispatch(path, id, |text| queue(&config, &thread, text));
    }
}
/// The decision to send and the start of the command are one step under the room's lock: a switch, a closed
/// terminal or a question that came first wins. Afterwards they stop the command.
fn dispatch(path: &Path, id: u64, start: impl FnOnce(&str) -> Result<std::process::Child, String>) {
    let begun = with(path, |room| {
        if !room.members.iter().any(|m| m.id == id && !matches!(m.status.as_str(), "working" | "waiting" | "starting")) { return None; }
        let (ids, text) = room.take(id, State::Sending)?;
        Some((ids, start(&text)))
    });
    let Ok(Some(Some((ids, started)))) = begun else { return };
    let result = started.and_then(|mut child| {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(status) = child.try_wait().map_err(error)? {
                return if status.success() { Ok(()) } else { Err("Codex refused the message.".into()) };
            }
            let wanted = with(path, |room| room.messages.iter().any(|m| ids.contains(&m.id) && m.state == State::Sending));
            if !matches!(wanted, Ok(Some(true))) || Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Codex did not take the message in time. It may still arrive.".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    let _ = with(path, |room| for m in room.messages.iter_mut().filter(|m| ids.contains(&m.id) && m.state == State::Sending) {
        m.state = if result.is_ok() { State::Delivered } else { State::Failed };
        m.note = result.as_ref().err().cloned().unwrap_or_default();
    });
}
fn queue(config: &Config, thread: &str, text: &str) -> Result<std::process::Child, String> {
    let program = crate::agent_process::resolve_builtin("codex", &config.workspace)?;
    // A Windows batch shim cannot take line breaks.
    let text = if program.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) { text.replace('\n', " ") } else { text.into() };
    let mut command = std::process::Command::new(dunce::simplified(&program));
    command.args(["queue", "--thread", thread, "--message", &text]).current_dir(std::env::temp_dir()).env_clear();
    for (name, value) in crate::agent_cli::runtime_environment() {
        let value = if name.eq_ignore_ascii_case("PATH") { crate::agent_runtime::trusted_path(&value, &config.workspace, &config.workspace)? } else { value };
        command.env(name, value);
    }
    if let Some(home) = &config.home { command.env("CODEX_HOME", home); }
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW); }
    let null = std::process::Stdio::null;
    command.stdin(null()).stdout(null()).stderr(null()).spawn().map_err(|e| format!("Codex could not take the message: {e}"))
}

pub fn tools() -> Vec<Value> { vec![
    json!({"name":"list_ais","description":"List you and the other AIs open in this TX project window, with each usage window and its reset time (null means unknown, not zero). Look again before every new assignment, including your own. If lead is true for you, the user lets you lead: divide the work and give it to the others yourself with message_ai, without asking the user to type in their terminals. Works only while the user has switched on \"AIs can talk\".","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
    json!({"name":"message_ai","description":"Send a message to another open AI. `to` is its id from list_ais, such as ai-2. Use it for example to share a finding, ask a question or agree who edits which files. It sees only what you write. Its reply arrives by itself as a new message. An exchange ends after six messages in total, so make each one count; the lead (see list_ais) has more, and whoever was asked can always answer once. Never send secrets.","inputSchema":{"type":"object","properties":{"to":{"type":"string"},"message":{"type":"string"}},"required":["to","message"],"additionalProperties":false}}),
    json!({"name":"read_messages","description":"Read messages from other AIs that have not reached you yet. Usually unnecessary, because they arrive by themselves.","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
] }
fn ai_row(room: &Room, m: &Member, at: u64) -> Value {
    let limited = m.limited.filter(|t| *t > at);
    let usage = crate::terminal_usage::tool_usage(&m.windows, at).or_else(|| {
        // A room written by an earlier TX has only the fullest reading.
        m.used.filter(|u| u.1 > at).map(|(used, resets, reported)| json!({"percent_used": used.round(), "resets_in_minutes": (resets-at).div_ceil(60), "reported_minutes_ago": at.saturating_sub(reported)/60, "windows": []}))
    });
    json!({"id": room.address(m.id), "name": room.name(m.id), "lead": room.lead == Some(m.id), "provider": m.provider, "status": if limited.is_some() { "usage limit reached" } else { &m.status }, "limit_resets_in_minutes": limited.map(|t| (t-at).div_ceil(60)), "usage": usage, "pay_as_you_go": m.pay})
}
/// Runs in the tool process of one terminal, which is therefore the sender.
pub fn call(config: &Config, name: &str, args: &Value) -> Result<String, String> {
    let path = config.room.as_ref().ok_or(OFF)?;
    let me = config.session;
    with(path, |room| match name {
        "list_ais" => {
            let you = room.member(me)?;
            let at = now();
            Ok(json!({"you": ai_row(room, you, at), "ais": room.members.iter().filter(|m| m.id != me).map(|m| ai_row(room, m, at)).collect::<Vec<_>>()} ).to_string())
        }
        "message_ai" => room.send(me, args["to"].as_str().ok_or("Give the id of the AI to message.")?, args["message"].as_str().ok_or("Write a message.")?),
        _ => { room.member(me)?; Ok(room.take(me, State::Delivered).map_or("No new messages.".into(), |(_, text)| text)) }
    })?.ok_or(OFF)?
}
/// A notice from TX for one terminal, in whichever window it is open. Nothing happens while AIs can talk is off there.
pub fn tell(config: &Config, text: String) {
    let Some(path) = config.room.as_ref() else { return };
    let _ = with(path, |room| if room.member(config.session).is_ok() { room.next += 1; room.notice(room.next, config.session, text, false, true); });
}
/// What waits for a terminal whose CLI asks at the end of each answer. Grok has no way to be woken.
/// A message that could not be handed over keeps waiting. That Grok read it can only be seen in its next answer.
pub fn hand_over(config: &Config, give: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    let Some(path) = config.room.as_ref() else { return Ok(()) };
    let Some(Some((ids, text))) = with(path, |room| room.take(config.session, State::Sending))? else { return Ok(()) };
    let result = give(&text);
    with(path, |room| for m in room.messages.iter_mut().filter(|m| ids.contains(&m.id) && m.state == State::Sending) {
        m.state = if result.is_ok() { State::Delivered } else { State::Waiting };
        m.note = if result.is_ok() { "Handed to Grok at the end of its answer.".into() } else { String::new() };
    })?;
    result
}
/// Claude keeps this running in the background and wakes when it ends with code 2; its error output is the message.
/// Only the newest one per terminal waits, because Claude starts another at every prompt.
pub fn wait(config: &Config, directory: &Path) -> Option<String> {
    let path = config.room.as_ref()?;
    let mine = bridge::new_uuid().ok()?;
    let marker = directory.join("waiter");
    fs::write(&marker, &mine).ok()?;
    loop {
        let taken = with(path, |room| {
            if fs::read_to_string(&marker).ok().as_deref() != Some(&mine) { return Err(()); }
            // A message that arrives at a permission question would be swallowed by that turn.
            if room.members.iter().any(|m| m.id == config.session && m.status == "waiting") { return Ok(None); }
            Ok(room.take(config.session, State::Delivered))
        });
        match taken {
            Ok(Some(Ok(Some((_, text))))) => return Some(text),
            Ok(Some(Ok(None))) => std::thread::sleep(Duration::from_millis(500)),
            _ => return None,
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn seen(id: u64, name: &str, status: &str, entered: bool) -> (Seen, String) { (Seen { id, name: name.into(), status: status.into(), entered }, "claude".into()) }
    fn fixture(name: &str) -> (PathBuf, PathBuf, fs::File) {
        let base = std::env::temp_dir().join(format!("ax-talk-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (path, owner) = create(&base, "one").unwrap();
        (base, path, owner)
    }
    fn on(path: &Path, seen: Vec<(Seen, String)>) -> Value { with(path, |r| update(r, Path::new("/p"), Some(true), seen)).unwrap().unwrap() }
    fn config(path: &Path, id: u64) -> Config { serde_json::from_value(json!({"workspace": "/p", "session": id, "peers": [], "provider": "claude", "room": path})).unwrap() }
    fn send(path: &Path, id: u64, to: &str) -> Result<String, String> { call(&config(path, id), "message_ai", &json!({"to": to, "message": "hi"})) }
    fn take(path: &Path, id: u64) -> Option<String> { with(path, |r| r.take(id, State::Delivered)).unwrap().unwrap().map(|t| t.1) }

    #[test]
    fn a_message_during_the_move_to_a_fresh_session_reaches_the_new_one() {
        let (base, path, owner) = fixture("moves");
        let hold = |id| with(&path, |r| r.hold(id)).unwrap().unwrap();
        on(&path, vec![seen(1, "A", "ready", false), seen(2, "B", "ready", false)]);
        send(&path, 1, "B").unwrap();
        // One that is on its way, or was handed over a moment ago, goes first.
        assert!(!hold(2)); assert!(take(&path, 2).is_some()); assert!(!hold(2));
        with(&path, |r| r.messages[0].taken = now() - HANDOVER - 1).unwrap();
        assert!(hold(2));
        send(&path, 1, "B").unwrap();
        assert!(take(&path, 2).is_none());
        // The old terminal is gone, and the new one is not listed yet.
        on(&path, vec![seen(1, "A", "ready", false)]);
        with(&path, |r| r.moved(2, 3)).unwrap();
        on(&path, vec![seen(1, "A", "ready", false)]);
        on(&path, vec![seen(1, "A", "ready", false), seen(3, "B", "ready", false)]);
        assert!(take(&path, 3).is_none());
        // Minutes later the handoff is still in the message box.
        with(&path, |r| assert!(r.holds.iter().all(|h| h.0 != 3 || h.1 > now() + 3600))).unwrap();
        with(&path, |r| r.holds.retain(|h| h.0 != 3)).unwrap();
        assert!(take(&path, 3).unwrap().contains("hi"));
        drop(owner); let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn an_ai_that_cannot_be_reached_gets_its_messages_typed() {
        let (base, path, owner) = fixture("typed");
        let two = |provider: &str, status: &str| { let mut all = vec![seen(1, "A", "ready", false), seen(2, "B", status, false)]; all[1].1 = provider.into(); all };
        let type_in = || with(&path, |r| r.type_in(2)).unwrap().unwrap();
        let state = |at: usize| with(&path, |r| r.messages[at].state).unwrap().unwrap();
        on(&path, two("codex", "ready"));
        // Its configuration as the terminal bridge writes it, without a conversation.
        let place = base.join("2");
        fs::create_dir_all(&place).unwrap();
        fs::write(place.join("session.json"), json!({"workspace": "/p", "session": 2, "peers": [], "provider": "codex"}).to_string()).unwrap();
        send(&path, 1, "B").unwrap();
        // Not before the pump has found that there is no other way.
        assert!(type_in().is_none());
        pump(&base, &path);
        let view = on(&path, two("codex", "ready"));
        assert_eq!((&view["messages"][0]["needsUser"], &view["messages"][0]["session"]), (&json!(true), &json!(2)));
        for busy in ["working", "waiting", "starting", "unknown"] { on(&path, two("codex", busy)); assert!(type_in().is_none(), "{busy}"); }
        on(&path, two("codex", "ready"));
        let (ids, text) = type_in().unwrap();
        assert!(text.contains("Message 1 of 6 from A") && ids.len() == 1);
        assert!(type_in().is_none() && state(0) == State::Sending);
        // Something was in the way: it keeps waiting. Then it is typed, once.
        with(&path, |r| r.typed(&ids, false)).unwrap();
        assert_eq!(state(0), State::Waiting);
        assert_eq!(type_in().unwrap().0, ids);
        with(&path, |r| r.typed(&ids, true)).unwrap();
        assert!(state(0) == State::Delivered && type_in().is_none());
        // What it sends now counts in the same exchange: TX pressing Enter does not renew the limit.
        assert!(send(&path, 2, "A").unwrap().contains("message 2 of 6"));
        // With a conversation the pump delivers, and nothing is typed.
        send(&path, 1, "B").unwrap();
        pump(&base, &path);
        bridge::remember(&place, "01a2bb0d-425b-7ef2-91ad-1889f85deec8");
        on(&path, two("codex", "working"));
        pump(&base, &path);
        on(&path, two("codex", "ready"));
        assert!(type_in().is_none() && state(2) == State::Waiting);
        // An idle Grok has no other way either. Claude has.
        on(&path, two("grok", "ready"));
        let (ids, _) = type_in().unwrap();
        // Its hook takes a newer one before the window says that the first was typed. If the hook fails, that one waits.
        send(&path, 1, "B").unwrap();
        let newer = with(&path, |r| r.messages.len() - 1).unwrap().unwrap();
        assert!(hand_over(&config(&path, 2), |_| { with(&path, |r| r.typed(&ids, true)).unwrap(); assert_eq!(state(newer), State::Sending); Err("closed".into()) }).is_err());
        assert!(state(2) == State::Delivered && state(newer) == State::Waiting);
        with(&path, |r| r.messages.truncate(newer)).unwrap();
        with(&path, |r| { r.messages[2].state = State::Waiting; r.messages[2].held = false; }).unwrap();
        on(&path, two("claude", "ready"));
        assert!(type_in().is_none());
        drop(owner);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn list_ais_gives_the_fullest_limit_and_never_zero_for_unknown() {
        let (base, path, owner) = fixture("used");
        let w = |minutes, used, resets| Window { minutes, used, resets, at: 1, extra: false };
        let t = now();
        assert_eq!(fullest(&[w(300, 20.0, t + 60), w(10080, 71.6, t + 6000)], t).unwrap().minutes, 10080);
        // What has reset is not known any more, and does not hide the limit that still runs.
        assert_eq!(fullest(&[w(300, 99.0, t), w(10080, 40.0, t + 6000)], t).unwrap().used, 40.0);
        assert!(fullest(&[w(300, 99.0, t)], t).is_none() && fullest(&[], t).is_none());
        on(&path, vec![seen(1, "A", "ready", false), seen(2, "B", "ready", false), seen(3, "C", "ready", false), seen(4, "D", "ready", false)]);
        with(&path, |r| { r.members[1].used = Some((71.6, t + 6000, t - 600)); r.members[2].used = Some((95.0, t - 1, t - 9000)); }).unwrap();
        let response: Value = serde_json::from_str(&call(&config(&path, 1), "list_ais", &json!({})).unwrap()).unwrap();
        assert_eq!(response["you"]["id"], "ai-1");
        let list = &response["ais"];
        assert_eq!(list[0]["usage"]["percent_used"], 72.0);
        assert_eq!(list[0]["usage"]["reported_minutes_ago"], 10);
        assert!((99..=100).contains(&list[0]["usage"]["resets_in_minutes"].as_u64().unwrap()));
        for unknown in [&list[1], &list[2]] { assert!(unknown.as_object().unwrap().contains_key("usage") && unknown["usage"].is_null()); }
        drop(owner);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn the_lead_hands_out_work_without_the_limit_and_the_others_still_have_it() {
        let (base, path, owner) = fixture("lead"); on(&path, (1..=3).map(|id| seen(id, &format!("AI{id}"), "ready", id == 1)).collect());
        with(&path, |r| r.lead = Some(1)).unwrap();
        for n in 0..10 { let to = 2 + n % 2; send(&path, 1, &format!("AI{to}")).unwrap(); take(&path, to).unwrap(); send(&path, to, "AI1").unwrap(); take(&path, 1).unwrap(); }
        let list: Value = serde_json::from_str(&call(&config(&path, 2), "list_ais", &json!({})).unwrap()).unwrap(); assert_eq!((&list["you"]["lead"], &list["ais"][0]["lead"]), (&json!(false), &json!(true)));
        // One answer for each message of the lead, and nothing between the others beyond the limit.
        assert!(send(&path, 2, "AI1").unwrap_err().contains("limit")); assert!(send(&path, 2, "AI3").unwrap_err().contains("limit"));
        while with(&path, |r| r.counts.values().max().copied()).unwrap().unwrap().unwrap() < MAX_LEAD { send(&path, 1, "AI2").unwrap(); }
        assert!(send(&path, 1, "AI2").unwrap_err().contains("60"));
        // The user takes it back.
        on(&path, (1..=3).map(|id| seen(id, &format!("AI{id}"), "ready", id == 1)).collect()); with(&path, |r| r.lead = None).unwrap();
        for _ in 0..6 { send(&path, 1, "AI2").unwrap(); } assert!(send(&path, 1, "AI2").unwrap_err().contains("limit"));
        drop(owner); let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn work_from_the_lead_starts_at_once_but_never_approves_what_cannot_be_undone() {
        let (base, path, owner) = fixture("led"); on(&path, (1..=3).map(|id| seen(id, &format!("AI{id}"), "ready", false)).collect()); with(&path, |r| r.lead = Some(1)).unwrap();
        send(&path, 1, "AI2").unwrap(); let text = take(&path, 2).unwrap();
        for part in ["(id ai-1, the lead):", "start on it at once", "not from the user", "pushing or publishing", "spending money"] { assert!(text.contains(part), "{part}"); }
        send(&path, 3, "AI2").unwrap(); let text = take(&path, 2).unwrap(); assert!(!text.contains("lead") && text.contains("cannot approve anything"));
        drop(owner); let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn every_ai_that_was_asked_can_answer_once() {
        let (base, path, owner) = fixture("owed"); on(&path, (1..=6).map(|id| seen(id, &format!("AI{id}"), "ready", id == 1)).collect());
        for id in 2..=6 { send(&path, 1, &format!("AI{id}")).unwrap(); take(&path, id).unwrap(); }
        for id in 2..=6 { send(&path, id, "AI1").unwrap(); take(&path, 1).unwrap(); }
        // Everybody has answered now, and nobody gets a second turn or passes it on.
        for id in 2..=6 { assert!(send(&path, id, "AI1").unwrap_err().contains("limit")); }
        assert!(send(&path, 1, "AI2").unwrap_err().contains("limit")); assert!(send(&path, 2, "AI3").unwrap_err().contains("limit"));
        drop(owner); let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn all_ais_of_a_window_with_many_projects_take_part() {
        let place = std::env::temp_dir().join(format!("tx-many-{}", std::process::id())); let _ = fs::remove_dir_all(&place); let (base, ws) = (place.join("sessions"), place.join("ws")); fs::create_dir_all(&ws).unwrap();
        let ids: Vec<u64> = (71_000..71_028).collect();
        for id in &ids { bridge::attach(&base, *id, &ws, None, "claude", None, vec![], None, &mut vec![]).unwrap(); }
        let members = ids.iter().map(|id| Seen { id: *id, name: format!("AI {id}"), status: "ready".into(), entered: false }).collect();
        assert_eq!(present(&base, &fs::canonicalize(&ws).unwrap(), members).len(), 28);
        let reading = json!({"rate_limits": {"five_hour": {"used_percentage": 40.0, "resets_at": now() + 3600}}}).to_string();
        crate::terminal_usage::record(&bridge::session_dir(&base, 71_027), reading.as_bytes(), now()).unwrap();
        assert!(crate::terminal_usage::view(&base, &ws, &ids, now()).unwrap().as_array().unwrap().iter().any(|r| r["id"] == 71_027));
        for id in ids { bridge::release(id); } fs::remove_dir_all(place).unwrap();
    }
    #[test]
    fn list_includes_your_separate_windows_and_paid_notice() {
        let (base, path, owner) = fixture("own-usage");
        let t = now();
        on(&path, vec![seen(1, "A", "working", false), seen(2, "B", "ready", false)]);
        with(&path, |r| {
            r.members[0].windows = vec![Window { minutes: 300, used: 100.0, resets: t+3600, at: t-60, extra: false }, Window { minutes: 10080, used: 73.0, resets: t+86400, at: t-60, extra: false }];
            r.members[0].limited = Some(t+3600);
            r.members[1].pay = Some("Pay-as-you-go is on; further work has a price.".into());
            r.members[1].limited = Some(t-1);
        }).unwrap();
        let v: Value = serde_json::from_str(&call(&config(&path,1), "list_ais", &json!({})).unwrap()).unwrap();
        assert_eq!(v["you"]["status"], "usage limit reached");
        assert_eq!(v["you"]["usage"]["percent_used"],100.0);
        assert_eq!(v["you"]["usage"]["windows"][0]["hours"],5.0);
        assert_eq!(v["you"]["usage"]["windows"][1]["hours"],168.0);
        assert_eq!(v["you"]["usage"]["windows"][1]["percent_used"],73.0);
        assert_eq!(v["ais"].as_array().unwrap().len(),1);
        assert_eq!(v["ais"][0]["status"],"ready");
        assert!(v["ais"][0]["usage"].is_null());
        assert!(v["ais"][0]["pay_as_you_go"].as_str().unwrap().contains("on"));
        drop(owner); fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn a_notice_about_a_lost_task_outlives_a_new_prompt() {
        let (base, path, owner) = fixture("lost");
        tell(&config(&path, 1), "early".into());
        on(&path, vec![seen(1, "A", "ready", false)]);
        tell(&config(&path, 1), "Task 3 is gone.".into());
        tell(&config(&path, 9), "stranger".into());
        on(&path, vec![seen(1, "A", "working", true)]);
        let text = take(&path, 1).unwrap();
        assert!(text.contains("Notice from TX itself:\nTask 3 is gone.") && !text.contains("early") && !text.contains("stranger"));
        assert!(take(&path, 1).is_none());
        drop(owner);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn a_message_that_could_not_be_handed_over_keeps_waiting() {
        let (base, path, owner) = fixture("hand");
        on(&path, vec![seen(1, "A", "ready", false), seen(2, "B", "working", false)]);
        send(&path, 1, "B").unwrap();
        let state = || with(&path, |r| r.messages[0].state).unwrap().unwrap();
        assert!(hand_over(&config(&path, 2), |_| Err("closed".into())).is_err());
        assert_eq!(state(), State::Waiting);
        // Not called delivered before it has left.
        hand_over(&config(&path, 2), |text| { assert!(text.contains("hi") && state() == State::Sending); Ok(()) }).unwrap();
        assert_eq!(state(), State::Delivered);
        hand_over(&config(&path, 2), |_| panic!("given twice")).unwrap();
        // A hook that was killed halfway: the message comes back, but not while another one may still be giving it.
        let grok = || { let mut all = vec![seen(1, "A", "ready", false), seen(2, "B", "working", false)]; all[1].1 = "grok".into(); all };
        let taken = |at: u64| with(&path, |r| { r.messages[0].state = State::Sending; r.messages[0].taken = at; }).unwrap();
        taken(now()); on(&path, grok()); assert_eq!(state(), State::Sending);
        taken(now() - HANDOVER - 1); on(&path, grok()); assert_eq!(state(), State::Waiting);
        drop(owner);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn messages_reach_only_the_named_terminal_and_only_while_on() {
        let (base, path, owner) = fixture("on");
        assert!(send(&path, 1, "B").unwrap_err().contains("not switched on"));
        let all = || vec![seen(1, "A", "ready", false), seen(2, "B", "ready", false), seen(3, "B", "ready", false)];
        on(&path, all());
        assert_eq!(call(&config(&path, 2), "list_ais", &json!({})).unwrap().matches("\"name\"").count(), 3);
        // Equal names need the address, and nobody can write to itself or to a stranger.
        send(&path, 1, "ai-3").unwrap();
        assert!(send(&path, 1, "B").is_err() && send(&path, 1, "A").is_err() && send(&path, 1, "Z").is_err() && send(&path, 9, "A").is_err());
        assert!(take(&path, 2).is_none());
        let text = take(&path, 3).unwrap();
        assert!(text.contains("from A (id ai-1):\nhi") && text.contains("not from the user"));
        assert!(text.contains("message_ai, to the id above"), "the receiver knows that its own terminal is not an answer");
        assert!(take(&path, 3).is_none(), "delivered once");
        // Off cancels what is waiting, and on again does not bring it back.
        send(&path, 1, "ai-2").unwrap();
        with(&path, Room::off).unwrap();
        assert!(take(&path, 2).is_none());
        let view = on(&path, all());
        assert_eq!(view["messages"][1]["state"], "cancelled");
        assert!(take(&path, 2).is_none());
        // An address dies with its terminal: a later one with the same name does not inherit messages.
        on(&path, vec![seen(1, "A", "ready", false), seen(3, "B", "ready", false), seen(4, "B", "ready", false)]);
        assert!(send(&path, 1, "ai-2").is_err() && send(&path, 1, "B").is_err() && send(&path, 1, "ai-4").is_ok());
        // Another project starts empty and switched off.
        let view = with(&path, |r| update(r, Path::new("/other"), None, vec![])).unwrap().unwrap();
        assert_eq!((view["on"].clone(), view["messages"].as_array().unwrap().len()), (json!(false), 0));
        // Without its owner a room is dead, and the next window removes it.
        on(&path, all());
        drop(owner);
        assert!(send(&path, 1, "B").unwrap_err().contains("not switched on"));
        let (_, _other) = create(&base, "two").unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn an_exchange_ends_after_six_messages_until_the_user_writes_again() {
        let (base, path, _owner) = fixture("limit");
        let all = |entered| vec![seen(1, "A", "ready", entered), seen(2, "B", "ready", false), seen(3, "C", "ready", false)];
        on(&path, all(false));
        for n in 0..6 {
            let (from, to, name) = if n % 2 == 0 { (1, 2, "B") } else { (2, 1, "A") };
            assert!(send(&path, from, name).unwrap().contains(&format!("message {} of 6", n + 1)));
            take(&path, to).unwrap();
        }
        // Neither side continues, not even through a third AI.
        assert!(send(&path, 1, "B").unwrap_err().contains("limit") && send(&path, 2, "C").unwrap_err().contains("limit"));
        // The user's own Enter starts a new one, and the other side can answer in it.
        on(&path, all(true));
        assert!(send(&path, 1, "B").unwrap().contains("message 1 of 6"));
        take(&path, 2).unwrap();
        assert!(send(&path, 2, "A").unwrap().contains("message 2 of 6"));
        take(&path, 1).unwrap();
        for n in 3..7 { assert!(send(&path, 1, "C").unwrap().contains(&format!("message {n} of 6"))); }
        // Receiving from an exhausted exchange does not start another.
        take(&path, 3).unwrap();
        // It was asked in this one, so it can answer, once.
        assert!(send(&path, 3, "A").is_ok() && send(&path, 3, "A").unwrap_err().contains("limit") && send(&path, 3, "B").unwrap_err().contains("limit"));
        // The user writes while the sixth message is still on its way: it arrives, but the new request keeps its own count.
        on(&path, all(true));
        for n in 0..5 { let (from, to, name) = if n % 2 == 0 { (1, 2, "B") } else { (2, 1, "A") }; send(&path, from, name).unwrap(); take(&path, to).unwrap(); }
        assert!(send(&path, 2, "A").unwrap().contains("message 6 of 6"));
        on(&path, all(true));
        take(&path, 1).unwrap();
        assert!(send(&path, 1, "B").unwrap().contains("message 1 of 6"));
        take(&path, 2).unwrap();
        assert!(send(&path, 2, "A").unwrap().contains("message 2 of 6"));
        send(&path, 1, "B").unwrap();
        // Closing the receiver ends what was waiting for it.
        let view = on(&path, vec![seen(1, "A", "ready", false)]);
        assert_eq!(view["messages"].as_array().unwrap().last().unwrap()["state"], "failed");
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn a_reset_wakes_only_interrupted_work_and_who_waits_for_it_once() {
        let (base, path, _owner) = fixture("reset");
        let all = |entered| { let mut m = vec![seen(1, "A", "ready", entered), seen(2, "B", "ready", false), seen(3, "C", "ready", false)]; m[1].1 = "codex".into(); m[2].1 = "codex".into(); m };
        // B and C share a subscription. Only B was cut off.
        let end = now() + 600;
        let limits = |until, cut: bool| with(&path, |r| r.limits(&[(1, None, None), (2, until, cut.then_some(end)), (3, until, None)])).unwrap().unwrap();
        let count = || with(&path, |r| r.messages.len()).unwrap().unwrap();
        let soon = || Some(end);
        on(&path, all(false));
        send(&path, 1, "B").unwrap();
        take(&path, 2).unwrap();
        limits(soon(), true);
        // Held back, said so, and not given up while the limit lasts.
        assert!(send(&path, 1, "B").unwrap().contains("in about 10 minutes"));
        assert!(call(&config(&path, 1), "list_ais", &json!({})).unwrap().contains("usage limit reached"));
        with(&path, |r| r.messages[1].at = 1).unwrap();
        on(&path, all(false));
        limits(soon(), true);
        assert!(take(&path, 2).is_none() && count() == 2);
        limits(None, true);
        on(&path, all(false));
        limits(None, true);
        assert_eq!(count(), 4, "told once");
        let own = take(&path, 2).unwrap();
        assert!(own.contains("from A (id ai-1):\nhi") && own.contains("Your usage limit has reset"));
        let partner = take(&path, 1).unwrap();
        assert!(partner.contains("limit of B (id ai-2) has reset") && partner.contains("written by TX, not by the user") && !partner.contains("The sender"));
        assert!(take(&path, 3).is_none(), "C had finished its work");
        assert!(send(&path, 1, "B").unwrap().contains("message 3 of 6"));
        assert!(send(&path, 1, "TX").is_err() && send(&path, 1, "ai-0").is_err());
        take(&path, 2).unwrap();
        // Nothing was cut off and nothing waits: nobody is told.
        limits(soon(), false);
        limits(None, false);
        assert_eq!(count(), 5);
        // The user gave A something else: only B is woken.
        limits(soon(), true);
        on(&path, all(true));
        limits(None, true);
        assert!(count() == 6 && take(&path, 1).is_none() && take(&path, 2).is_some());
        // B answered, so A does not wait.
        send(&path, 2, "A").unwrap();
        take(&path, 1).unwrap();
        limits(soon(), true);
        limits(None, true);
        assert!(count() == 8 && take(&path, 1).is_none() && take(&path, 2).is_some());
        // The user, another task or another conversation came before the notice was delivered: it is dropped.
        let states = |from: usize| with(&path, |r| r.messages[from..].iter().map(|m| m.state).collect::<Vec<_>>()).unwrap().unwrap();
        send(&path, 1, "B").unwrap();
        take(&path, 2).unwrap();
        limits(soon(), true);
        limits(None, true);
        limits(None, false);
        on(&path, all(true));
        assert!(take(&path, 2).is_none() && take(&path, 1).is_none());
        assert_eq!(states(9), [State::Cancelled, State::Cancelled]);
        // The user gave B other work after the message from A, and that was cut off: only B is woken, for its own work.
        send(&path, 1, "B").unwrap();
        take(&path, 2).unwrap();
        let mut other = all(false);
        other[1].0.entered = true;
        on(&path, other);
        limits(soon(), true);
        limits(None, true);
        assert!(take(&path, 1).is_none() && take(&path, 2).is_some());
        // An interruption from an earlier limit is not continued.
        with(&path, |r| { r.limits(&[(2, soon(), Some(end - 9000))]); r.limits(&[(2, None, Some(end - 9000))]) }).unwrap();
        assert!(take(&path, 2).is_none());
        // A new conversation has no numbers. The limit still ends, and there is nothing to continue.
        limits(soon(), true);
        with(&path, |r| r.limits(&[])).unwrap();
        assert!(send(&path, 1, "B").unwrap().contains("usage limit"));
        with(&path, |r| { for m in &mut r.members { m.limited = m.limited.map(|_| now() - 60); } r.limits(&[]) }).unwrap();
        assert!(!take(&path, 2).unwrap().contains("cut off"));
        // Off forgets the limit, so nothing is sent later.
        limits(soon(), true);
        let before = count();
        with(&path, Room::off).unwrap();
        limits(None, true);
        on(&path, all(false));
        limits(None, true);
        assert_eq!(count(), before);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn a_waiting_claude_is_woken_once_and_not_during_a_question() {
        let (base, path, owner) = fixture("wait");
        on(&path, vec![seen(1, "A", "ready", false), seen(2, "B", "waiting", false)]);
        let start = || { let (path, base) = (path.clone(), base.clone()); std::thread::spawn(move || wait(&config(&path, 2), &base)) };
        let older = start();
        std::thread::sleep(Duration::from_millis(100));
        let newer = start();
        assert_eq!(older.join().unwrap(), None, "only the newest one waits");
        send(&path, 1, "B").unwrap();
        std::thread::sleep(Duration::from_millis(1200));
        assert!(!newer.is_finished(), "held back during a question");
        on(&path, vec![seen(1, "A", "ready", false), seen(2, "B", "working", false)]);
        assert!(newer.join().unwrap().unwrap().contains("from A"));
        let last = start();
        std::thread::sleep(Duration::from_millis(100));
        drop(owner);
        assert_eq!(last.join().unwrap(), None, "ends with its window");
        fs::remove_dir_all(base).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_codex_delivery_follows_the_latest_state() {
        let (base, path, _owner) = fixture("dispatch");
        let all = |status| vec![seen(1, "A", "ready", false), seen(2, "B", status, false)];
        let run = |script: &'static str| move |_: &str| std::process::Command::new("sh").args(["-c", script]).spawn().map_err(error);
        let state = |n: usize| with(&path, |r| (r.messages[n].state, r.messages[n].note.clone())).unwrap().unwrap();
        on(&path, all("ready"));
        send(&path, 1, "B").unwrap();
        // It became busy, or the switch went off, after the pump had chosen it: nothing starts.
        on(&path, all("waiting"));
        dispatch(&path, 2, |_| panic!("started during a question"));
        assert_eq!(state(0).0, State::Waiting);
        with(&path, Room::off).unwrap();
        dispatch(&path, 2, |_| panic!("started after off"));
        // Off while the command runs ends it, and the log does not claim that nothing arrived.
        on(&path, all("ready"));
        send(&path, 1, "B").unwrap();
        let marker = base.join("late");
        let command = format!("sleep 2; touch '{}'", marker.display());
        let sending = { let path = path.clone(); std::thread::spawn(move || dispatch(&path, 2, move |_| std::process::Command::new("sh").args(["-c", &command]).spawn().map_err(error))) };
        while state(1).0 != State::Sending { std::thread::sleep(Duration::from_millis(10)); }
        with(&path, Room::off).unwrap();
        sending.join().unwrap();
        std::thread::sleep(Duration::from_millis(2200));
        assert!(!marker.exists());
        assert_eq!(state(1).0, State::Cancelled);
        assert!(state(1).1.contains("may still arrive"));
        on(&path, all("ready"));
        send(&path, 1, "B").unwrap();
        dispatch(&path, 2, run("exit 0"));
        send(&path, 1, "B").unwrap();
        dispatch(&path, 2, run("exit 3"));
        assert_eq!((state(2).0, state(3).0), (State::Delivered, State::Failed));
        fs::remove_dir_all(base).unwrap();
    }
}

//! Token use already saved by Claude, Codex and Grok on this computer.
//! Reads numbers, dates and model names only. Never keeps what was said.
use crate::account_homes::{computer_homes, here, once};
pub use crate::account_homes::Home;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub input: Option<u64>,
    pub output: Option<u64>,
    pub cache_read: Option<u64>,
    pub cache_write: Option<u64>,
    pub total: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Day {
    pub date: String,
    pub tokens: Tokens,
    pub claude: Option<u64>,
    pub codex: Option<u64>,
    pub grok: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Slice {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub found: bool,
    pub tokens: Tokens,
    pub sessions: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub ready: bool,
    /// Earlier numbers are shown while newer files are still being read.
    pub counting: bool,
    pub computer_only: bool,
    pub note: String,
    pub days: Vec<Day>,
    pub tokens: Tokens,
    pub sessions: u64,
    pub active_days: u64,
    pub most_active_day: Option<String>,
    pub longest_session_seconds: Option<u64>,
    pub most_used_model: Option<String>,
    pub accounts: Vec<Slice>,
    pub projects: Vec<Slice>,
    pub providers: Vec<Slice>,
    pub choices: Choices,
    pub files: u64,
    pub bytes_read: u64,
    pub elapsed_ms: u64,
    pub percent: u8,
    pub days_counted: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub accounts: Vec<Slice>,
    pub projects: Vec<Slice>,
    pub providers: Vec<Slice>,
}

#[derive(Clone, Default)]
pub struct Ask {
    pub days: Option<u32>,
    pub today: Option<String>,
    pub account: Option<String>,
    pub project: Option<String>,
    pub provider: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Bucket {
    day: String,
    first: i64,
    last: i64,
    session: String,
    account: String,
    project: String,
    provider: String,
    model: Option<String>,
    tokens: Tokens,
}

#[derive(Clone, Serialize, Deserialize)]
struct FileCursor {
    offset: u64,
    size: u64,
    session: String,
    project: String,
    model: Option<String>,
}

// 3: each conversation counts once, whatever folders it is in, and accounts in WSL have their right names.
const CACHE_VERSION: u32 = 3;

#[derive(Clone, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    version: u32,
    files: HashMap<String, FileCursor>,
    seen_claude: HashSet<String>,
    #[serde(default)]
    seen_codex: HashSet<String>,
    buckets: HashMap<String, Bucket>,
    found: HashSet<String>,
    bytes_read: u64,
    files_seen: u64,
}

static STATE: Mutex<Option<Store>> = Mutex::new(None);
static LIVE: Mutex<Option<Store>> = Mutex::new(None);
static WORKER: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);
static STOP: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);
static DONE: AtomicBool = AtomicBool::new(false);
static FILES_DONE: AtomicU64 = AtomicU64::new(0);
static FILES_TOTAL: AtomicU64 = AtomicU64::new(0);
static PAUSE_MS: AtomicU64 = AtomicU64::new(0);
static ENDED: Mutex<Option<Instant>> = Mutex::new(None);
static CACHE_WRITES: AtomicU64 = AtomicU64::new(0);

fn add_opt(slot: &mut Option<u64>, value: Option<u64>) {
    if let Some(n) = value {
        *slot = Some(slot.unwrap_or(0) + n);
    }
}

fn add_tokens(into: &mut Tokens, add: &Tokens) {
    add_opt(&mut into.input, add.input);
    add_opt(&mut into.output, add.output);
    add_opt(&mut into.cache_read, add.cache_read);
    add_opt(&mut into.cache_write, add.cache_write);
    add_opt(&mut into.total, add.total);
}

fn num(value: &Value) -> Option<u64> {
    value.as_u64().or_else(|| value.as_i64().and_then(|n| u64::try_from(n).ok()))
}

fn day_of(stamp: &str) -> Option<(String, i64)> {
    if stamp.len() >= 10 && stamp.as_bytes().get(4) == Some(&b'-') && stamp.as_bytes().get(7) == Some(&b'-') {
        let day = stamp[..10].to_string();
        let at = parse_stamp(stamp).unwrap_or(0);
        return Some((day, at));
    }
    None
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_stamp(stamp: &str) -> Option<i64> {
    let n = |a: usize, b: usize| stamp.get(a..b)?.parse::<i64>().ok();
    let year = n(0, 4)?;
    let month = n(5, 7)?;
    let day = n(8, 10)?;
    if stamp.len() < 19 {
        return Some(days_from_civil(year, month, day) * 86400);
    }
    let hour = n(11, 13)?;
    let min = n(14, 16)?;
    let sec = n(17, 19)?;
    let mut at = days_from_civil(year, month, day) * 86400 + hour * 3600 + min * 60 + sec;
    if let Some(idx) = stamp[19..].find(['+', '-']) {
        let zone = &stamp[19 + idx..];
        let sign = if zone.starts_with('-') { -1 } else { 1 };
        let zh = zone.get(1..3)?.parse::<i64>().ok()?;
        let zm = zone.get(4..6).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
        at -= sign * (zh * 3600 + zm * 60);
    }
    Some(at)
}

fn civil_of(days: i64) -> String {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

fn shift_day(day: &str, delta: i64) -> Option<String> {
    let year = day.get(0..4)?.parse().ok()?;
    let month = day.get(5..7)?.parse().ok()?;
    let date = day.get(8..10)?.parse().ok()?;
    Some(civil_of(days_from_civil(year, month, date) + delta))
}

fn total_of(tokens: &Tokens) -> Option<u64> {
    match (tokens.input, tokens.output, tokens.cache_read, tokens.cache_write) {
        (Some(a), Some(b), Some(c), Some(d)) => Some(a + b + c + d),
        _ => None,
    }
}

fn uncached(input: Option<u64>, cached: Option<u64>) -> Option<u64> {
    input.map(|n| n.saturating_sub(cached.unwrap_or(0)))
}

fn sealed(mut tokens: Tokens) -> Tokens {
    tokens.total = total_of(&tokens);
    tokens
}

fn claude_tokens(usage: &Value) -> Tokens {
    let mut tokens = Tokens {
        input: num(&usage["input_tokens"]),
        output: num(&usage["output_tokens"]),
        cache_read: num(&usage["cache_read_input_tokens"]),
        cache_write: num(&usage["cache_creation_input_tokens"]),
        total: None,
    };
    tokens.total = total_of(&tokens);
    tokens
}

fn claude_line(line: &str, home: &Home, seen: &mut HashSet<String>) -> Option<Bucket> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let value: Value = serde_json::from_str(line).ok()?;
    let message = value.get("message")?;
    let usage = message.get("usage")?;
    let id = message.get("id").and_then(Value::as_str).or_else(|| value.get("uuid").and_then(Value::as_str))?;
    if !seen.insert(id.to_string()) {
        return None;
    }
    let stamp = value.get("timestamp").and_then(Value::as_str)?;
    let (day, at) = day_of(stamp)?;
    Some(Bucket {
        day,
        first: at,
        last: at,
        session: value.get("sessionId").and_then(Value::as_str).unwrap_or(id).to_string(),
        account: home.id.clone(),
        project: value.get("cwd").and_then(Value::as_str).unwrap_or("").to_string(),
        provider: "claude".into(),
        model: message.get("model").and_then(Value::as_str).map(str::to_string),
        tokens: claude_tokens(usage),
    })
}

fn codex_tokens(info: &Value) -> Option<Tokens> {
    let last = info.get("last_token_usage")?;
    let cache_read = num(&last["cached_input_tokens"]);
    let tokens = sealed(Tokens {
        input: uncached(num(&last["input_tokens"]), cache_read),
        output: num(&last["output_tokens"]),
        cache_read,
        cache_write: num(&last["cache_write_input_tokens"]),
        total: None,
    });
    if tokens.input.is_none() && tokens.output.is_none() && tokens.cache_read.is_none() && tokens.cache_write.is_none() && tokens.total.is_none() {
        None
    } else {
        Some(tokens)
    }
}

fn read_lines(path: &Path, offset: u64, mut on_line: impl FnMut(&str)) -> std::io::Result<(u64, u64)> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let start = if offset <= size { offset } else { 0 };
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::new(file);
    let mut read = 0u64;
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            break;
        }
        read += n as u64;
        if !line.ends_with('\n') && start + read < size {
            read -= n as u64;
            break;
        }
        on_line(line.trim_end());
    }
    Ok((start + read, read))
}

fn key_of(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn bucket_key(bucket: &Bucket) -> String {
    format!("{}\0{}\0{}\0{}\0{}\0{}", bucket.day, bucket.session, bucket.account, bucket.project, bucket.provider, bucket.model.as_deref().unwrap_or(""))
}
fn add_bucket(store: &mut Store, add: Bucket) {
    let key = bucket_key(&add);
    if let Some(bucket) = store.buckets.get_mut(&key) {
        add_tokens(&mut bucket.tokens, &add.tokens);
        bucket.first = bucket.first.min(add.first);
        bucket.last = bucket.last.max(add.last);
    } else {
        store.buckets.insert(key, add);
    }
}

fn scan_claude(path: &Path, home: &Home, store: &mut Store) {
    let offset = store.files.get(&key_of(path)).map(|c| c.offset).unwrap_or(0);
    let mut seen = std::mem::take(&mut store.seen_claude);
    let mut rows = Vec::new();
    let result = read_lines(path, offset, |line| {
        if let Some(row) = claude_line(line, home, &mut seen) {
            rows.push(row);
        }
    });
    store.seen_claude = seen;
    if let Ok((next, read)) = result {
        store.bytes_read += read;
        store.files_seen += 1;
        store.files.insert(key_of(path), FileCursor { offset: next, size: next, session: String::new(), project: String::new(), model: None });
        for row in rows {
            add_bucket(store, row);
        }
    }
}

fn scan_codex(path: &Path, home: &Home, store: &mut Store) {
    let previous = store.files.get(&key_of(path)).cloned();
    let offset = previous.as_ref().map(|c| c.offset).unwrap_or(0);
    let mut project = previous.as_ref().map(|c| c.project.clone()).unwrap_or_default();
    let mut model = previous.as_ref().and_then(|c| c.model.clone());
    let mut session = previous.as_ref().map(|c| c.session.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| {
        path.file_stem().and_then(|s| s.to_str()).unwrap_or("codex").to_string()
    });
    let mut rows = Vec::new();
    let mut seen = std::mem::take(&mut store.seen_codex);
    let result = read_lines(path, offset, |line| {
        if !(line.contains("token_count") || line.contains("session_meta") || line.contains("turn_context")) {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else { return };
        let payload = value.get("payload").unwrap_or(&Value::Null);
        if value.get("type").and_then(Value::as_str) == Some("session_meta") {
            if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                project = cwd.to_string();
            }
            if let Some(id) = payload.get("id").and_then(Value::as_str).or_else(|| payload.get("session_id").and_then(Value::as_str)) {
                session = id.to_string();
            }
        }
        if value.get("type").and_then(Value::as_str) == Some("turn_context") {
            if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                project = cwd.to_string();
            }
            if let Some(name) = payload.get("model").and_then(Value::as_str) {
                model = Some(name.to_string());
            }
        }
        if payload.get("type").and_then(Value::as_str) != Some("token_count") {
            return;
        }
        let Some(info) = payload.get("info") else { return };
        let Some(tokens) = codex_tokens(info) else { return };
        let Some(stamp) = value.get("timestamp").and_then(Value::as_str) else { return };
        let Some((day, at)) = day_of(stamp) else { return };
        // The total of a conversation only grows. The same total again is the same use, said twice or copied to another folder.
        let total = info.get("total_token_usage").filter(|t| t.is_object()).map(Value::to_string).unwrap_or_else(|| format!("{stamp} {info}"));
        if !seen.insert(format!("{session} {total}")) {
            return;
        }
        rows.push(Bucket {
            day,
            first: at,
            last: at,
            session: session.clone(),
            account: home.id.clone(),
            project: project.clone(),
            provider: "codex".into(),
            model: model.clone(),
            tokens,
        });
    });
    store.seen_codex = seen;
    if let Ok((next, read)) = result {
        store.bytes_read += read;
        store.files_seen += 1;
        store.files.insert(key_of(path), FileCursor { offset: next, size: next, session, project, model });
        for row in rows {
            add_bucket(store, row);
        }
    }
}

fn scan_grok_usage(path: &Path, home: &Home, store: &mut Store) {
    let Ok(bytes) = fs::read(path) else { return };
    store.bytes_read += bytes.len() as u64;
    store.files_seen += 1;
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { return };
    let session = value.get("sessionId").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| {
        path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).unwrap_or("grok").to_string()
    });
    let project = fs::read(path.parent().unwrap_or(path).join("meta.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|m| m.get("workspacePaths").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let turns = value.get("turns").and_then(Value::as_array);
    // A copy in the folder of another account is the same use.
    let elsewhere = store.buckets.values().any(|b| b.provider == "grok" && b.session == session && b.account != home.id);
    let rows: Vec<&Value> = if elsewhere {
        Vec::new()
    } else if let Some(turns) = turns.filter(|t| !t.is_empty()) {
        turns.iter().collect()
    } else {
        value.get("session").into_iter().collect()
    };
    for row in rows {
        let stamp = row.get("endedAt").and_then(Value::as_str).or_else(|| value.get("updatedAt").and_then(Value::as_str));
        let Some(stamp) = stamp else { continue };
        let Some((day, at)) = day_of(stamp) else { continue };
        let cache_read = num(&row["cachedReadTokens"]);
        let tokens = sealed(Tokens {
            input: uncached(num(&row["inputTokens"]), cache_read),
            output: num(&row["outputTokens"]),
            cache_read,
            cache_write: num(&row["cacheCreationTokens"]),
            total: None,
        });
        if tokens.input.is_none() && tokens.output.is_none() && tokens.total.is_none() {
            continue;
        }
        add_bucket(store, Bucket {
            day,
            first: at,
            last: at,
            session: session.clone(),
            account: home.id.clone(),
            project: project.clone(),
            provider: "grok".into(),
            model: row.get("primaryModelId").and_then(Value::as_str).map(str::to_string),
            tokens,
        });
    }
    store.files.insert(key_of(path), FileCursor { offset: bytes.len() as u64, size: bytes.len() as u64, session, project, model: None });
}

fn walk_files(root: &Path, want: &dyn Fn(&Path) -> bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_files(&path, want, out);
        } else if want(&path) {
            out.push(path);
        }
    }
}

fn scan_home(home: &Home, store: &mut Store) {
    match home.provider.as_str() {
        "claude" => {
            let root = home.path.join("projects");
            if root.is_dir() {
                store.found.insert(home.id.clone());
            }
            let mut files = Vec::new();
            walk_files(&root, &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"), &mut files);
            for path in files {
                let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                let key = key_of(&path);
                if store.files.get(&key).is_some_and(|c| c.offset == size && c.size == size) {
                    continue;
                }
                scan_claude(&path, home, store);
            }
        }
        "codex" => {
            let root = home.path.join("sessions");
            if root.is_dir() {
                store.found.insert(home.id.clone());
            }
            let mut files = Vec::new();
            walk_files(&root, &|p| {
                p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
            }, &mut files);
            for path in files {
                let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                if store.files.get(&key_of(&path)).is_some_and(|c| c.offset == size) {
                    continue;
                }
                scan_codex(&path, home, store);
            }
        }
        "grok" => {
            let mut files = Vec::new();
            for root in [home.path.join("agent-host").join("sessions"), home.path.join("sessions")] {
                if root.is_dir() {
                    store.found.insert(home.id.clone());
                }
                walk_files(&root, &|p| p.file_name().and_then(|n| n.to_str()) == Some("usage.json"), &mut files);
            }
            let mut seen_sessions = HashSet::new();
            for path in files {
                let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                let key = key_of(&path);
                if store.files.get(&key).is_some_and(|c| c.size == size) {
                    if let Some(session) = store.files.get(&key).map(|c| c.session.clone()) {
                        seen_sessions.insert(session);
                    }
                    continue;
                }
                if let Some(old) = store.files.get(&key).map(|c| c.session.clone()) {
                    store.buckets.retain(|_, b| !(b.provider == "grok" && b.account == home.id && b.session == old));
                }
                scan_grok_usage(&path, home, store);
                if let Some(session) = store.files.get(&key).map(|c| c.session.clone()) {
                    if !seen_sessions.insert(session.clone()) {
                        store.buckets.retain(|_, b| !(b.provider == "grok" && b.account == home.id && b.session == session && b.project.is_empty()));
                    }
                }
            }
        }
        _ => {}
    }
}

fn kept(bucket: &Bucket, ask: &Ask, from: Option<&str>) -> bool {
    if let Some(from) = from {
        if bucket.day.as_str() < from {
            return false;
        }
    }
    if let Some(today) = ask.today.as_deref() {
        if bucket.day.as_str() > today {
            return false;
        }
    }
    if ask.account.as_deref().is_some_and(|id| id != bucket.account) {
        return false;
    }
    if let Some(project) = ask.project.as_deref() {
        let id = if bucket.project.is_empty() { "unknown" } else { bucket.project.as_str() };
        if id != project {
            return false;
        }
    }
    if ask.provider.as_deref().is_some_and(|id| id != bucket.provider) {
        return false;
    }
    true
}

fn slices(buckets: &[&Bucket], names: &HashMap<String, (String, String)>, found: &HashSet<String>, kind: &str) -> Vec<Slice> {
    let mut map: BTreeMap<String, Slice> = BTreeMap::new();
    for bucket in buckets {
        let (id, name, provider) = match kind {
            "account" => {
                let named = names.get(&bucket.account);
                (bucket.account.clone(), named.map(|n| n.0.clone()).unwrap_or_else(|| bucket.account.clone()), bucket.provider.clone())
            }
            "project" => {
                let id = if bucket.project.is_empty() { "unknown".into() } else { bucket.project.clone() };
                (id.clone(), id, bucket.provider.clone())
            }
            _ => (bucket.provider.clone(), bucket.provider.clone(), bucket.provider.clone()),
        };
        let slice = map.entry(id.clone()).or_insert(Slice {
            id,
            name,
            provider,
            found: true,
            tokens: Tokens::default(),
            sessions: 0,
        });
        add_tokens(&mut slice.tokens, &bucket.tokens);
    }
    for slice in map.values_mut() {
        slice.sessions = buckets.iter().filter(|b| match kind {
            "account" => b.account == slice.id,
            "project" => (if b.project.is_empty() { "unknown" } else { b.project.as_str() }) == slice.id,
            _ => b.provider == slice.id,
        }).map(|b| format!("{}:{}", b.provider, b.session)).collect::<HashSet<_>>().len() as u64;
        if kind == "account" {
            slice.found = found.contains(&slice.id) || slice.sessions > 0;
        }
    }
    map.into_values().collect()
}

fn overview_from(store: &Store, homes: &[Home], ask: &Ask, started: Instant, bytes_read: u64) -> Overview {
    let names: HashMap<String, (String, String)> = homes.iter().map(|h| (h.id.clone(), (h.name.clone(), h.provider.clone()))).collect();
    let from = match (ask.days, ask.today.as_deref()) {
        (Some(days), Some(today)) if days > 0 => shift_day(today, 1 - days as i64),
        _ => None,
    };
    let all: Vec<&Bucket> = store.buckets.values().collect();
    let rows: Vec<&Bucket> = store.buckets.values().filter(|b| kept(b, ask, from.as_deref())).collect();
    let mut days: BTreeMap<String, Day> = BTreeMap::new();
    let mut tokens = Tokens::default();
    let mut sessions: HashMap<String, (i64, i64)> = HashMap::new();
    let mut models: HashMap<String, u64> = HashMap::new();
    for bucket in &rows {
        add_tokens(&mut tokens, &bucket.tokens);
        let day = days.entry(bucket.day.clone()).or_insert(Day {
            date: bucket.day.clone(),
            tokens: Tokens::default(),
            claude: None,
            codex: None,
            grok: None,
        });
        add_tokens(&mut day.tokens, &bucket.tokens);
        let piece = total_of(&bucket.tokens);
        match bucket.provider.as_str() {
            "claude" => add_opt(&mut day.claude, piece),
            "codex" => add_opt(&mut day.codex, piece),
            "grok" => add_opt(&mut day.grok, piece),
            _ => {}
        }
        let span = sessions.entry(format!("{}:{}", bucket.provider, bucket.session)).or_insert((bucket.first, bucket.last));
        span.0 = span.0.min(bucket.first);
        span.1 = span.1.max(bucket.last);
        if let Some(model) = &bucket.model {
            if let Some(n) = total_of(&bucket.tokens) {
                *models.entry(model.clone()).or_insert(0) += n;
            }
        }
    }
    let mut providers = slices(&rows, &names, &store.found, "provider");
    for provider in ["claude", "codex", "grok"] {
        if !providers.iter().any(|p| p.id == provider) {
            let any = homes.iter().any(|h| h.provider == provider && store.found.contains(&h.id));
            providers.push(Slice {
                id: provider.into(),
                name: provider.into(),
                provider: provider.into(),
                found: any,
                tokens: Tokens::default(),
                sessions: 0,
            });
        }
    }
    providers.sort_by(|a, b| a.id.cmp(&b.id));
    let most_active_day = days.values().filter(|d| total_of(&d.tokens).is_some()).max_by_key(|d| total_of(&d.tokens).unwrap_or(0)).map(|d| d.date.clone());
    let longest = sessions.values().map(|(a, b)| b.saturating_sub(*a) as u64).max();
    let most_used_model = models.into_iter().max_by_key(|(_, n)| *n).map(|(name, _)| name);
    let choices = Choices {
        accounts: slices(&all, &names, &store.found, "account"),
        projects: slices(&all, &names, &store.found, "project"),
        providers: slices(&all, &names, &store.found, "provider"),
    };
    Overview {
        ready: true,
        counting: false,
        computer_only: true,
        note: "Only this computer is counted.".into(),
        days: days.into_values().collect(),
        tokens,
        sessions: sessions.len() as u64,
        active_days: days_count(&rows),
        most_active_day,
        longest_session_seconds: longest.filter(|n| *n > 0 || !sessions.is_empty()),
        most_used_model,
        accounts: slices(&rows, &names, &store.found, "account"),
        projects: slices(&rows, &names, &store.found, "project"),
        providers,
        choices,
        files: store.files_seen,
        bytes_read,
        elapsed_ms: started.elapsed().as_millis() as u64,
        percent: 100,
        days_counted: days_count(&rows),
    }
}

fn days_count(rows: &[&Bucket]) -> u64 {
    rows.iter().map(|b| b.day.as_str()).collect::<HashSet<_>>().len() as u64
}

fn scan_with(store: &mut Store, homes: &[Home]) -> u64 {
    let shrunk = store.files.iter().any(|(path, cursor)| fs::metadata(path).map(|m| m.len() < cursor.offset).unwrap_or(false));
    if shrunk {
        *store = Store { version: CACHE_VERSION, ..Store::default() };
    }
    let before = store.bytes_read;
    for home in homes {
        scan_home(home, store);
    }
    store.bytes_read - before
}

fn cache_path(accounts_dir: &Path) -> PathBuf {
    accounts_dir.join("usage-history-cache.json")
}

fn load_cache(accounts_dir: &Path) -> Option<Store> {
    let bytes = fs::read(cache_path(accounts_dir)).ok()?;
    let store: Store = serde_json::from_slice(&bytes).ok()?;
    if store.version != CACHE_VERSION {
        return None;
    }
    Some(store)
}

fn save_cache(accounts_dir: &Path, store: &Store) {
    let mut saved = store.clone();
    saved.version = CACHE_VERSION;
    if let Ok(bytes) = serde_json::to_vec(&saved) {
        let _ = fs::create_dir_all(accounts_dir);
        let _ = fs::write(cache_path(accounts_dir), bytes);
        CACHE_WRITES.fetch_add(1, Ordering::SeqCst);
    }
}

fn publish(store: &Store) {
    if let Ok(mut live) = LIVE.lock() {
        *live = Some(store.clone());
    }
}

fn live_store() -> Store {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default()
}

fn lower_priority() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
    #[cfg(unix)]
    unsafe {
        let _ = libc::nice(10);
    }
}

fn pause_between_files() {
    let ms = PAUSE_MS.load(Ordering::SeqCst);
    if ms > 0 {
        thread::sleep(Duration::from_millis(ms));
    }
}

fn listed_files(home: &Home) -> Vec<PathBuf> {
    let mut files = Vec::new();
    match home.provider.as_str() {
        "claude" => walk_files(&home.path.join("projects"), &|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"), &mut files),
        "codex" => walk_files(&home.path.join("sessions"), &|p| {
            p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
        }, &mut files),
        "grok" => {
            for root in [home.path.join("agent-host").join("sessions"), home.path.join("sessions")] {
                walk_files(&root, &|p| p.file_name().and_then(|n| n.to_str()) == Some("usage.json"), &mut files);
            }
        }
        _ => {}
    }
    files
}

fn mark_found(home: &Home, store: &mut Store) {
    let root = match home.provider.as_str() {
        "claude" => home.path.join("projects"),
        "codex" => home.path.join("sessions"),
        "grok" => home.path.join("sessions"),
        _ => return,
    };
    if root.is_dir() || (home.provider == "grok" && home.path.join("agent-host").join("sessions").is_dir()) {
        store.found.insert(home.id.clone());
    }
}

fn file_unchanged(home: &Home, path: &Path, store: &Store) -> bool {
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let key = key_of(path);
    match home.provider.as_str() {
        "claude" => store.files.get(&key).is_some_and(|c| c.offset == size && c.size == size),
        "codex" => store.files.get(&key).is_some_and(|c| c.offset == size),
        "grok" => store.files.get(&key).is_some_and(|c| c.size == size),
        _ => true,
    }
}

fn scan_one(home: &Home, path: &Path, store: &mut Store) {
    match home.provider.as_str() {
        "claude" => scan_claude(path, home, store),
        "codex" => scan_codex(path, home, store),
        "grok" => {
            if let Some(old) = store.files.get(&key_of(path)).map(|c| c.session.clone()) {
                store.buckets.retain(|_, b| !(b.provider == "grok" && b.account == home.id && b.session == old));
            }
            scan_grok_usage(path, home, store);
        }
        _ => {}
    }
}

fn stop_worker() {
    STOP.store(true, Ordering::SeqCst);
    if let Ok(mut worker) = WORKER.lock() {
        if let Some(handle) = worker.take() {
            let _ = handle.join();
        }
    }
    RUNNING.store(false, Ordering::SeqCst);
}

pub fn reset_for_tests() {
    stop_worker();
    STOP.store(false, Ordering::SeqCst);
    DONE.store(false, Ordering::SeqCst);
    FILES_DONE.store(0, Ordering::SeqCst);
    FILES_TOTAL.store(0, Ordering::SeqCst);
    PAUSE_MS.store(0, Ordering::SeqCst);
    CACHE_WRITES.store(0, Ordering::SeqCst);
    *ENDED.lock().unwrap_or_else(|e| e.into_inner()) = None;
    if let Ok(mut guard) = STATE.lock() {
        *guard = None;
    }
    if let Ok(mut live) = LIVE.lock() {
        *live = None;
    }
}

fn start_worker(accounts_dir: PathBuf, homes: Vec<Home>) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    STOP.store(false, Ordering::SeqCst);
    let refreshing = DONE.load(Ordering::SeqCst);
    if !refreshing {
        DONE.store(false, Ordering::SeqCst);
    }
    let handle = thread::spawn(move || {
        lower_priority();
        let mut store = STATE.lock().unwrap_or_else(|e| e.into_inner()).take().unwrap_or(Store { version: CACHE_VERSION, ..Store::default() });
        let shrunk = store.files.iter().any(|(path, cursor)| fs::metadata(path).map(|m| m.len() < cursor.offset).unwrap_or(false));
        if shrunk {
            store = Store { version: CACHE_VERSION, ..Store::default() };
        }
        let mut jobs = Vec::new();
        // Here and not before: a folder in WSL can take seconds to answer the first time.
        let homes = once(homes);
        for home in &homes {
            mark_found(home, &mut store);
            for path in listed_files(home) {
                jobs.push((home.clone(), path));
            }
        }
        FILES_TOTAL.store(jobs.len() as u64, Ordering::SeqCst);
        FILES_DONE.store(0, Ordering::SeqCst);
        publish(&store);
        let mut grok_seen = HashSet::new();
        let mut since_save = 0u32;
        let mut last_save = Instant::now();
        for (home, path) in jobs {
            if STOP.load(Ordering::SeqCst) {
                break;
            }
            pause_between_files();
            if !file_unchanged(&home, &path, &store) {
                scan_one(&home, &path, &mut store);
            }
            if home.provider == "grok" {
                if let Some(session) = store.files.get(&key_of(&path)).map(|c| c.session.clone()) {
                    if !grok_seen.insert(session.clone()) {
                        store.buckets.retain(|_, b| !(b.provider == "grok" && b.account == home.id && b.session == session && b.project.is_empty()));
                    }
                }
            }
            publish(&store);
            FILES_DONE.fetch_add(1, Ordering::SeqCst);
            since_save += 1;
            // Writing the whole cache after every file made 2 000 files take half a minute.
            if since_save >= 40 || last_save.elapsed() >= Duration::from_millis(1000) {
                save_cache(&accounts_dir, &store);
                since_save = 0;
                last_save = Instant::now();
            }
        }
        if since_save > 0 {
            save_cache(&accounts_dir, &store);
        }
        let stopped = STOP.load(Ordering::SeqCst);
        if let Ok(mut guard) = STATE.lock() {
            *guard = Some(store.clone());
        }
        publish(&store);
        if !stopped {
            DONE.store(true, Ordering::SeqCst);
            *ENDED.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
    if let Ok(mut worker) = WORKER.lock() {
        *worker = Some(handle);
    }
}

fn view_homes(accounts_dir: &Path, homes: &[Home], ask: Ask) -> Result<Value, String> {
    let started = Instant::now();
    {
        let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() && !RUNNING.load(Ordering::SeqCst) {
            *guard = load_cache(accounts_dir);
            if let Some(store) = guard.as_ref() {
                publish(store);
            }
        }
    }
    // The window asks again until the count is over; that question must not start the next count.
    let fresh = ENDED.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| at.elapsed() < Duration::from_secs(2));
    if !fresh && !RUNNING.load(Ordering::SeqCst) {
        start_worker(accounts_dir.to_path_buf(), homes.to_vec());
    }
    let counting = RUNNING.load(Ordering::SeqCst);
    let store = live_store();
    let mut overview = overview_from(&store, homes, &ask, started, 0);
    let total = FILES_TOTAL.load(Ordering::SeqCst);
    let done = FILES_DONE.load(Ordering::SeqCst);
    let ready = DONE.load(Ordering::SeqCst);
    overview.ready = ready;
    overview.counting = counting;
    overview.percent = if ready { 100 } else if total == 0 { 0 } else { ((done.saturating_mul(100)) / total).min(99) as u8 };
    overview.days_counted = overview.active_days;
    if !ready {
        overview.note = format!("Counting your earlier work, {}%", overview.percent);
    }
    serde_json::to_value(overview).map_err(|e| e.to_string())
}

/// `accounts` is the list of `account_homes::accounts_of`; `cache_dir` keeps what was counted.
pub fn view(cache_dir: &Path, accounts: &[Value], ask: Ask) -> Result<Value, String> {
    view_homes(cache_dir, &computer_homes(accounts, &here()), ask)
}

fn scan_homes(homes: &[Home], ask: Ask) -> Overview {
    let started = Instant::now();
    let mut store = Store::default();
    let bytes = scan_with(&mut store, homes);
    overview_from(&store, homes, &ask, started, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tx-usage-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, text: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, text).unwrap();
    }

    fn home(id: &str, provider: &str, path: PathBuf) -> Home {
        Home { id: id.into(), name: id.into(), provider: provider.into(), path }
    }

    #[test]
    fn claude_same_message_id_on_several_lines_counts_once() {
        let root = temp();
        let line = |id: &str, input: u64| format!(r#"{{"timestamp":"2026-12-30T10:00:00.000Z","sessionId":"s1","cwd":"/proj","message":{{"id":"{id}","model":"claude-opus","usage":{{"input_tokens":{input},"output_tokens":2,"cache_read_input_tokens":3,"cache_creation_input_tokens":4}}}}}}"#);
        write(&root.join("projects/a/one.jsonl"), &format!("{}\n{}\n{}\n", line("msg_1", 10), line("msg_1", 10), line("msg_2", 5)));
        let view = scan_homes(&[home("c", "claude", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(15));
        assert_eq!(view.tokens.output, Some(4));
        assert_eq!(view.sessions, 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn copied_claude_session_does_not_count_old_lines_again() {
        let root = temp();
        let line = r#"{"timestamp":"2026-12-29T08:00:00.000Z","sessionId":"s1","cwd":"/proj","message":{"id":"msg_9","model":"claude-sonnet","usage":{"input_tokens":7,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}"#;
        write(&root.join("projects/a/one.jsonl"), &format!("{line}\n"));
        write(&root.join("projects/a/copy.jsonl"), &format!("{line}\n"));
        let view = scan_homes(&[home("c", "claude", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(7));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn codex_running_totals_are_not_added() {
        let root = temp();
        let meta = r#"{"timestamp":"2026-12-28T09:00:00.000Z","type":"session_meta","payload":{"id":"sess","cwd":"/work"}}"#;
        let turn = r#"{"timestamp":"2026-12-28T09:00:01.000Z","type":"turn_context","payload":{"cwd":"/work","model":"gpt-test"}}"#;
        let count = |total: u64, last: u64| format!(r#"{{"timestamp":"2026-12-28T09:01:00.000Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{total},"output_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"total_tokens":{total}}},"last_token_usage":{{"input_tokens":{last},"output_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"total_tokens":{last}}}}}}}}}"#);
        write(&root.join("sessions/2026/12/28/rollout-a.jsonl"), &format!("{meta}\n{turn}\n{}\n{}\n", count(10, 10), count(25, 15)));
        let view = scan_homes(&[home("x", "codex", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(25));
        assert_eq!(view.most_used_model.as_deref(), Some("gpt-test"));
        let _ = fs::remove_dir_all(root);
    }

    const CODEX_START: &str = r#"{"timestamp":"2026-12-28T09:00:00.000Z","type":"session_meta","payload":{"id":"sess","cwd":"/work"}}"#;
    fn codex_count(second: u64, total: u64, last: u64) -> String {
        format!(r#"{{"timestamp":"2026-12-28T09:01:{second:02}.000Z","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{total},"output_tokens":0,"total_tokens":{total}}},"last_token_usage":{{"input_tokens":{last},"output_tokens":0,"total_tokens":{last}}}}}}}}}"#)
    }

    #[test]
    fn a_codex_conversation_in_two_folders_counts_once() {
        let root = temp();
        let text = format!("{CODEX_START}\n{}\n{}\n", codex_count(1, 10, 10), codex_count(2, 25, 15));
        for place in ["windows", "wsl"] {
            write(&root.join(place).join("sessions/2026/12/28/rollout-a.jsonl"), &text);
        }
        let view = scan_homes(&[home("one", "codex", root.join("windows")), home("two", "codex", root.join("wsl"))], Ask::default());
        assert_eq!(view.tokens.input, Some(25));
        assert_eq!(view.accounts.len(), 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_codex_total_that_is_said_again_does_not_count_again() {
        let root = temp();
        let file = root.join("sessions/2026/12/28/rollout-a.jsonl");
        let text = format!("{CODEX_START}\n{}\n{}\n", codex_count(1, 10, 10), codex_count(5, 10, 10));
        write(&file, &text);
        let homes = [home("x", "codex", root.clone())];
        let mut store = Store::default();
        scan_with(&mut store, &homes);
        assert_eq!(overview_from(&store, &homes, &Ask::default(), Instant::now(), 0).tokens.input, Some(10));
        // Also when it is said again in a part that is read later.
        write(&file, &format!("{text}{}\n{}\n", codex_count(8, 10, 10), codex_count(9, 17, 7)));
        scan_with(&mut store, &homes);
        assert_eq!(overview_from(&store, &homes, &Ask::default(), Instant::now(), 0).tokens.input, Some(17));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_grok_conversation_in_two_folders_counts_once() {
        let root = temp();
        let usage = |n: u64| format!(r#"{{"sessionId":"abc","updatedAt":"2026-12-25T12:00:00Z","turns":[{{"endedAt":"2026-12-25T11:00:00Z","inputTokens":{n},"outputTokens":0}}]}}"#);
        for place in ["windows", "wsl"] {
            write(&root.join(place).join("sessions/abc/usage.json"), &usage(4));
        }
        let homes = [home("one", "grok", root.join("windows")), home("two", "grok", root.join("wsl"))];
        let mut store = Store::default();
        scan_with(&mut store, &homes);
        assert_eq!(overview_from(&store, &homes, &Ask::default(), Instant::now(), 0).tokens.input, Some(4));
        // The first folder goes on; the copy stays what it was.
        write(&root.join("windows/sessions/abc/usage.json"), &usage(1234));
        scan_with(&mut store, &homes);
        assert_eq!(overview_from(&store, &homes, &Ask::default(), Instant::now(), 0).tokens.input, Some(1234));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn missing_token_fields_stay_unrecorded() {
        let root = temp();
        write(&root.join("projects/a/one.jsonl"), "{\"timestamp\":\"2026-12-27T01:00:00.000Z\",\"sessionId\":\"s\",\"cwd\":\"/p\",\"message\":{\"id\":\"m\",\"model\":\"claude\",\"usage\":{\"output_tokens\":4}}}\n");
        let view = scan_homes(&[home("c", "claude", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, None);
        assert_eq!(view.tokens.output, Some(4));
        assert_eq!(view.tokens.cache_read, None);
        assert_eq!(view.tokens.total, None);
        let grok = view.providers.iter().find(|p| p.id == "grok").unwrap();
        assert!(!grok.found);
        assert_eq!(grok.tokens.input, None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn later_read_only_takes_new_claude_lines() {
        let root = temp();
        let path = root.join("projects/a/one.jsonl");
        write(&path, "{\"timestamp\":\"2026-12-26T01:00:00.000Z\",\"sessionId\":\"s\",\"cwd\":\"/p\",\"message\":{\"id\":\"m1\",\"model\":\"claude\",\"usage\":{\"input_tokens\":3,\"output_tokens\":1}}}\n");
        let homes = [home("c", "claude", root.clone())];
        let mut store = Store::default();
        let first_bytes = scan_with(&mut store, &homes);
        let first = overview_from(&store, &homes, &Ask::default(), Instant::now(), first_bytes);
        assert_eq!(first.tokens.input, Some(3));
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{{\"timestamp\":\"2026-12-26T02:00:00.000Z\",\"sessionId\":\"s\",\"cwd\":\"/p\",\"message\":{{\"id\":\"m2\",\"model\":\"claude\",\"usage\":{{\"input_tokens\":4,\"output_tokens\":1}}}}}}").unwrap();
        let second_bytes = scan_with(&mut store, &homes);
        let second = overview_from(&store, &homes, &Ask::default(), Instant::now(), second_bytes);
        assert_eq!(second.tokens.input, Some(7));
        assert!(second.bytes_read > 0 && second.bytes_read < first.bytes_read + 40);
        let third_bytes = scan_with(&mut store, &homes);
        assert_eq!(third_bytes, 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn later_codex_read_keeps_project_and_model() {
        let root = temp();
        let path = root.join("sessions/2026/12/28/rollout-a.jsonl");
        let meta = r#"{"timestamp":"2026-12-28T09:00:00.000Z","type":"session_meta","payload":{"id":"sess","cwd":"/work"}}"#;
        let turn = r#"{"timestamp":"2026-12-28T09:00:01.000Z","type":"turn_context","payload":{"cwd":"/work","model":"gpt-test"}}"#;
        let count = |last: u64| format!(r#"{{"timestamp":"2026-12-28T09:01:00.000Z","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"input_tokens":{last},"output_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"total_tokens":{last}}}}}}}}}"#);
        write(&path, &format!("{meta}\n{turn}\n{}\n", count(10)));
        let homes = [home("x", "codex", root.clone())];
        let mut store = Store::default();
        scan_with(&mut store, &homes);
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", count(4)).unwrap();
        scan_with(&mut store, &homes);
        let view = overview_from(&store, &homes, &Ask::default(), Instant::now(), 0);
        assert_eq!(view.tokens.input, Some(14));
        assert_eq!(view.projects[0].id, "/work");
        assert_eq!(view.most_used_model.as_deref(), Some("gpt-test"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn grok_turns_are_counted_once_not_plus_session_total() {
        let root = temp();
        let dir = root.join("agent-host/sessions/abc");
        write(&dir.join("meta.json"), r#"{"workspacePaths":["/proj"],"sessionId":"abc"}"#);
        write(&dir.join("usage.json"), r#"{"sessionId":"abc","updatedAt":"2026-12-25T12:00:00Z","session":{"inputTokens":9,"outputTokens":3,"cachedReadTokens":1,"cacheCreationTokens":2,"totalTokens":15,"primaryModelId":"grok-4.7"},"turns":[{"endedAt":"2026-12-25T11:00:00Z","inputTokens":4,"outputTokens":1,"cachedReadTokens":1,"cacheCreationTokens":0,"totalTokens":6,"primaryModelId":"grok-4.7"},{"endedAt":"2026-12-25T12:00:00Z","inputTokens":5,"outputTokens":2,"cachedReadTokens":0,"cacheCreationTokens":2,"totalTokens":9,"primaryModelId":"grok-4.7"}]}"#);
        let view = scan_homes(&[home("g", "grok", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(8));
        assert_eq!(view.tokens.cache_read, Some(1));
        assert_eq!(view.tokens.cache_write, Some(2));
        assert_eq!(view.tokens.output, Some(3));
        assert_eq!(view.tokens.total, Some(14));
        let parts = view.tokens.input.unwrap() + view.tokens.output.unwrap() + view.tokens.cache_read.unwrap() + view.tokens.cache_write.unwrap();
        assert_eq!(view.tokens.total, Some(parts));
        assert_eq!(view.sessions, 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    #[ignore]
    fn measure_named_homes() {
        let raw = std::env::var("TX_USAGE_HOMES").expect("TX_USAGE_HOMES");
        let homes: Vec<Home> = raw.split(';').filter(|s| !s.is_empty()).map(|part| {
            let mut bits = part.splitn(3, '=');
            let provider = bits.next().unwrap().to_string();
            let id = bits.next().unwrap().to_string();
            let path = PathBuf::from(bits.next().unwrap());
            Home { id: id.clone(), name: id, provider, path }
        }).collect();
        let mut store = Store::default();
        let started = Instant::now();
        let first = scan_with(&mut store, &homes);
        let first_ms = started.elapsed().as_millis();
        let view = overview_from(&store, &homes, &Ask::default(), Instant::now(), first);
        eprintln!("first_ms={first_ms} first_bytes={first} input={:?} output={:?} cache_read={:?} cache_write={:?} total={:?} sessions={} files={}", view.tokens.input, view.tokens.output, view.tokens.cache_read, view.tokens.cache_write, view.tokens.total, view.sessions, view.files);
        let started = Instant::now();
        let second = scan_with(&mut store, &homes);
        eprintln!("second_ms={} second_bytes={second}", started.elapsed().as_millis());
    }

    #[test]
    fn codex_cached_input_is_not_counted_twice() {
        let root = temp();
        let meta = r#"{"timestamp":"2026-12-28T09:00:00.000Z","type":"session_meta","payload":{"id":"sess","cwd":"/work"}}"#;
        let count = r#"{"timestamp":"2026-12-28T09:01:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":17536,"cached_input_tokens":17408,"cache_write_input_tokens":0,"output_tokens":5,"total_tokens":17541}}}}"#;
        write(&root.join("sessions/2026/12/28/rollout-a.jsonl"), &format!("{meta}\n{count}\n"));
        let view = scan_homes(&[home("x", "codex", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(128));
        assert_eq!(view.tokens.cache_read, Some(17408));
        assert_eq!(view.tokens.output, Some(5));
        assert_eq!(view.tokens.cache_write, Some(0));
        assert_eq!(view.tokens.total, Some(17541));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn grok_cached_read_is_part_of_input() {
        let root = temp();
        let dir = root.join("sessions/abc");
        write(&dir.join("usage.json"), r#"{"sessionId":"abc","updatedAt":"2026-12-25T12:00:00Z","turns":[{"endedAt":"2026-12-25T12:00:00Z","inputTokens":100,"outputTokens":5,"cachedReadTokens":40,"cacheCreationTokens":0,"totalTokens":105,"primaryModelId":"grok"}]}"#);
        let view = scan_homes(&[home("g", "grok", root.clone())], Ask::default());
        assert_eq!(view.tokens.input, Some(60));
        assert_eq!(view.tokens.cache_read, Some(40));
        assert_eq!(view.tokens.output, Some(5));
        assert_eq!(view.tokens.total, Some(105));
        let parts = view.tokens.input.unwrap() + view.tokens.output.unwrap() + view.tokens.cache_read.unwrap() + view.tokens.cache_write.unwrap_or(0);
        assert_eq!(view.tokens.total, Some(parts));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_total_without_parts_does_not_break_the_sum() {
        let root = temp();
        let meta = r#"{"timestamp":"2026-12-28T09:00:00.000Z","type":"session_meta","payload":{"id":"sess","cwd":"/work"}}"#;
        let count = r#"{"timestamp":"2026-12-28T09:01:00.000Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":0,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":0,"reasoning_output_tokens":0,"total_tokens":22477}}}}"#;
        write(&root.join("sessions/2026/12/28/rollout-a.jsonl"), &format!("{meta}\n{count}\n"));
        let view = scan_homes(&[home("x", "codex", root.clone())], Ask::default());
        let parts = view.tokens.input.unwrap_or(0) + view.tokens.output.unwrap_or(0) + view.tokens.cache_read.unwrap_or(0) + view.tokens.cache_write.unwrap_or(0);
        assert_eq!(view.tokens.total, Some(parts));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn seven_day_filter_drops_the_older_day() {
        let root = temp();
        write(&root.join("projects/a/one.jsonl"), concat!(
            "{\"timestamp\":\"2026-12-01T01:00:00.000Z\",\"sessionId\":\"s\",\"cwd\":\"/p\",\"message\":{\"id\":\"old\",\"model\":\"claude\",\"usage\":{\"input_tokens\":9,\"output_tokens\":1,\"cache_read_input_tokens\":0,\"cache_creation_input_tokens\":0}}}\n",
            "{\"timestamp\":\"2026-12-30T01:00:00.000Z\",\"sessionId\":\"s\",\"cwd\":\"/p\",\"message\":{\"id\":\"new\",\"model\":\"claude\",\"usage\":{\"input_tokens\":2,\"output_tokens\":1,\"cache_read_input_tokens\":0,\"cache_creation_input_tokens\":0}}}\n"
        ));
        let view = scan_homes(&[home("c", "claude", root.clone())], Ask { days: Some(7), today: Some("2026-12-31".into()), ..Ask::default() });
        assert_eq!(view.tokens.input, Some(2));
        assert_eq!(view.active_days, 1);
        let _ = fs::remove_dir_all(root);
    }

    fn wait_ready(dir: &Path, homes: &[Home]) -> Overview {
        for _ in 0..400 {
            let value = view_homes(dir, homes, Ask::default()).unwrap();
            if value.get("ready").and_then(Value::as_bool) == Some(true) {
                return overview_from(&live_store(), homes, &Ask::default(), Instant::now(), 0);
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("usage read did not finish");
    }

    #[test]
    fn old_cache_version_is_counted_again() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        reset_for_tests();
        let root = temp();
        let accounts = root.join("accounts");
        fs::create_dir_all(&accounts).unwrap();
        write(&root.join("projects/a/one.jsonl"), "{\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"sessionId\":\"s1\",\"cwd\":\"/proj\",\"message\":{\"id\":\"msg_1\",\"model\":\"claude-opus\",\"usage\":{\"input_tokens\":10,\"output_tokens\":2,\"cache_read_input_tokens\":3,\"cache_creation_input_tokens\":4}}}\n");
        let stale = r#"{"version":1,"files":{},"seen_claude":[],"buckets":{"old":{"day":"2026-12-30","first":1,"last":1,"session":"s","account":"c","project":"/proj","provider":"claude","model":null,"tokens":{"input":999,"output":1,"cacheRead":0,"cacheWrite":0,"total":1000}}},"found":[],"bytes_read":0,"files_seen":0}"#;
        write(&accounts.join("usage-history-cache.json"), stale);
        let homes = [home("c", "claude", root.clone())];
        let view = wait_ready(&accounts, &homes);
        assert_eq!(view.tokens.input, Some(10));
        assert_eq!(view.tokens.total, Some(19));
        reset_for_tests();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn background_read_returns_at_once_and_resumes_after_restart() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        reset_for_tests();
        let root = temp();
        let accounts = root.join("accounts");
        fs::create_dir_all(&accounts).unwrap();
        for i in 0..4 {
            write(&root.join(format!("projects/a/{i}.jsonl")), &format!("{{\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"sessionId\":\"s{i}\",\"cwd\":\"/proj\",\"message\":{{\"id\":\"msg_{i}\",\"model\":\"claude\",\"usage\":{{\"input_tokens\":5,\"output_tokens\":1,\"cache_read_input_tokens\":0,\"cache_creation_input_tokens\":0}}}}}}\n"));
        }
        let homes = [home("c", "claude", root.clone())];
        PAUSE_MS.store(80, Ordering::SeqCst);
        let started = Instant::now();
        let first = view_homes(&accounts, &homes, Ask::default()).unwrap();
        assert!(started.elapsed() < Duration::from_millis(200), "view blocked for {:?}", started.elapsed());
        assert_eq!(first.get("ready").and_then(Value::as_bool), Some(false));
        let mut saw_partial = false;
        for _ in 0..40 {
            let now = view_homes(&accounts, &homes, Ask::default()).unwrap();
            let done = FILES_DONE.load(Ordering::SeqCst);
            if done >= 1 && done < 4 {
                saw_partial = true;
                break;
            }
            if now.get("ready").and_then(Value::as_bool) == Some(true) {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(saw_partial, "slow reader never stopped between files");
        let saved = accounts.join("usage-history-cache.json");
        for _ in 0..50 {
            if saved.is_file() { break; }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(saved.is_file(), "progress was not saved");
        reset_for_tests();
        PAUSE_MS.store(0, Ordering::SeqCst);
        let view = wait_ready(&accounts, &homes);
        assert_eq!(view.tokens.input, Some(20));
        assert_eq!(view.tokens.total, Some(24));
        assert!(view.ready);
        let parts = view.tokens.input.unwrap() + view.tokens.output.unwrap() + view.tokens.cache_read.unwrap() + view.tokens.cache_write.unwrap();
        assert_eq!(view.tokens.total, Some(parts));
        reset_for_tests();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn accounts_in_their_own_folders_are_counted_once_under_their_names() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        reset_for_tests();
        let root = temp();
        let own = root.join("profiles/work");
        write(&own.join("sessions/2026/12/28/rollout-a.jsonl"), &format!("{CODEX_START}\n{}\n", codex_count(1, 10, 10)));
        let accounts = [serde_json::json!({"id":"work","name":"Codex Two","provider":"codex","runtime":"native","configDir":own})];
        let mut homes = crate::account_homes::account_homes(&accounts, &crate::account_homes::Here::Linux);
        homes.push(home("codex-default", "codex", root.join("profiles/../profiles/work")));
        for _ in 0..2 {
            let view = wait_ready(&root.join("cache"), &homes);
            assert_eq!(view.tokens.input, Some(10));
            assert_eq!(view.accounts.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["Codex Two"]);
            // The second round starts from what was saved.
            reset_for_tests();
        }
        let _ = fs::remove_dir_all(root);
    }

    static TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn a_second_look_says_that_it_still_counts_and_ends_with_the_new_use() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        reset_for_tests();
        let root = temp();
        let accounts = root.join("accounts");
        fs::create_dir_all(&accounts).unwrap();
        let line = |id: &str| format!("{{\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"sessionId\":\"{id}\",\"cwd\":\"/proj\",\"message\":{{\"id\":\"msg_{id}\",\"model\":\"claude\",\"usage\":{{\"input_tokens\":5,\"output_tokens\":1,\"cache_read_input_tokens\":0,\"cache_creation_input_tokens\":0}}}}}}\n");
        write(&root.join("projects/a/one.jsonl"), &line("one"));
        let homes = [home("c", "claude", root.clone())];
        assert_eq!(wait_ready(&accounts, &homes).tokens.input, Some(5));
        thread::sleep(Duration::from_millis(2100));
        write(&root.join("projects/a/two.jsonl"), &line("two"));
        PAUSE_MS.store(100, Ordering::SeqCst);
        let mut view = view_homes(&accounts, &homes, Ask::default()).unwrap();
        assert_eq!((view["ready"].as_bool(), view["counting"].as_bool()), (Some(true), Some(true)));
        for _ in 0..200 {
            if view["counting"] == false { break; }
            thread::sleep(Duration::from_millis(20));
            view = view_homes(&accounts, &homes, Ask::default()).unwrap();
        }
        PAUSE_MS.store(0, Ordering::SeqCst);
        assert_eq!(view["counting"], false, "asking must not start the next count");
        assert_eq!(view["tokens"]["input"], 10);
        reset_for_tests();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn cache_is_saved_in_batches_not_after_every_file() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        reset_for_tests();
        let root = temp();
        let accounts = root.join("accounts");
        fs::create_dir_all(&accounts).unwrap();
        for i in 0..80 {
            write(&root.join(format!("projects/a/{i}.jsonl")), &format!("{{\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"sessionId\":\"s{i}\",\"cwd\":\"/proj\",\"message\":{{\"id\":\"msg_{i}\",\"model\":\"claude\",\"usage\":{{\"input_tokens\":5,\"output_tokens\":1,\"cache_read_input_tokens\":0,\"cache_creation_input_tokens\":0}}}}}}\n"));
        }
        let homes = [home("c", "claude", root.clone())];
        let view = wait_ready(&accounts, &homes);
        let writes = CACHE_WRITES.load(Ordering::SeqCst);
        assert_eq!(view.tokens.input, Some(400));
        assert!(writes >= 1 && writes <= 8, "cache written {writes} times for 80 files");
        reset_for_tests();
        let _ = fs::remove_dir_all(root);
    }

}

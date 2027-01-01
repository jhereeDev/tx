//! Search what the user and the AIs wrote. Never tool output, file contents, or secrets.
use crate::account_homes::{accounts_of, computer_homes, here, once, push_home};
pub use crate::account_homes::Home;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone,Default,serde::Serialize)]
#[serde(rename_all="camelCase")]
struct Timings { read_ms:u64, parse_ms:u64, match_ms:u64, publish_ms:u64, collect_ms:u64, elapsed_ms:u64, files:u64, bytes:u64 }
thread_local! { static TIMINGS: std::cell::RefCell<Timings> = std::cell::RefCell::new(Timings::default()); }
fn parse_line(line:&str)->serde_json::Result<Value>{let start=Instant::now();let result=serde_json::from_str(line);TIMINGS.with(|t|t.borrow_mut().parse_ms+=start.elapsed().as_micros() as u64);result}
const PAGE: usize = 40;
const LINE: usize = 1024 * 1024;
const TEXT: usize = 4000;

#[derive(Clone, Debug)]
pub struct Roots {
    pub data: PathBuf,
    pub project: String,
    pub homes: Vec<Home>,
}

#[derive(Clone, Debug)]
struct Hit {
    id: String,
    conversation: String,
    who: String,
    ai: String,
    provider: String,
    kind: String,
    when: String,
    before: String,
    line: String,
    after: String,
    marked: String,
    project: String,
    session: String,
    can_continue: bool,
}

#[derive(Clone, Debug)]
struct Spoken {
    conversation: String,
    who: String,
    ai: String,
    provider: String,
    kind: String,
    when: String,
    text: String,
    project: String,
    session: String,
}

struct Live {
    id: String,
    hits: Vec<Hit>,
    spoken: HashMap<String, Vec<Spoken>>,
    shown: usize,
    stopped: bool,
    ready: bool,
    first_ms: u64,
    timings: Timings,
}

static NEXT: AtomicU64 = AtomicU64::new(1);
static STOP: AtomicBool = AtomicBool::new(false);
static LIVE: Mutex<Option<Live>> = Mutex::new(None);

pub fn default_roots(data: &Path, project: &str, accounts: &[Value]) -> Roots {
    let mut homes = once(computer_homes(accounts, &here()));
    add_windows_homes(&mut homes);
    add_wsl_homes(&mut homes);
    order_homes(&mut homes, project);
    Roots { data: data.to_path_buf(), project: project.to_string(), homes }
}

fn order_homes(homes: &mut [Home], project: &str) {
    let windows_project = canon(project).as_bytes().get(1) == Some(&b':');
    homes.sort_by_key(|home| {
        let path = home.path.to_string_lossy().to_ascii_lowercase();
        let unixish = path.starts_with('/') || path.contains("wsl");
        if windows_project == unixish { 1 } else { 0 }
    });
}

fn add_wsl_homes(homes: &mut Vec<Home>) {
    if !cfg!(windows) {
        return;
    }
    let Some(user) = std::env::var_os("USERPROFILE").and_then(|home| PathBuf::from(home).file_name().map(|name| name.to_os_string())) else {
        return;
    };
    let mut command = std::process::Command::new("wsl.exe");
    command.args(["-l", "-q"]).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let Ok(output) = command.output() else {
        return;
    };
    for distro_name in distro_names(&output.stdout) {
        let distro = PathBuf::from(format!(r"\\wsl$\{distro_name}"));
        for provider in ["claude", "codex", "grok"] {
            let path = distro.join("home").join(&user).join(format!(".{provider}"));
            if path.is_dir() {
                push_home(homes, Home {
                    id: format!("{provider}-wsl-{distro_name}"),
                    name: format!("{provider} in WSL"),
                    provider: provider.into(),
                    path,
                });
            }
        }
    }
}

fn distro_names(bytes: &[u8]) -> Vec<String> {
    let text = if bytes.len() >= 2 && bytes[1] == 0 {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.lines()
        .map(|line| line.trim().trim_start_matches('\u{feff}').to_string())
        .filter(|line| !line.is_empty() && !line.starts_with("docker-"))
        .collect()
}

fn add_windows_homes(homes: &mut Vec<Home>) {
    let Some(user) = std::env::var_os("HOME").and_then(|home| PathBuf::from(home).file_name().map(|name| name.to_os_string())) else {
        return;
    };
    for provider in ["claude", "codex", "grok"] {
        let path = PathBuf::from("/mnt/c/Users").join(&user).join(format!(".{provider}"));
        if path.is_dir() {
            push_home(homes, Home {
                id: format!("{provider}-windows"),
                name: format!("{provider} on Windows"),
                provider: provider.into(),
                path,
            });
        }
    }
}

pub fn request(data: &Path, project: &str, given: &Value) -> Result<Value, String> {
    match given.get("action").and_then(Value::as_str) {
        Some("more") => more(given),
        Some("open") => open(given),
        Some("stop") => stop(given),
        _ => {
            // Inside WSL the list of accounts is on the Windows side, so TX sends it along.
            let accounts = match given.get("accounts").and_then(Value::as_array) {
                Some(list) => list.clone(),
                None => accounts_of(data),
            };
            run(&default_roots(data, project, &accounts), given)
        }
    }
}

pub fn run(roots: &Roots, given: &Value) -> Result<Value, String> {
    match given.get("action").and_then(Value::as_str).unwrap_or("start") {
        "stop" => stop(given),
        "more" => more(given),
        "open" => open(given),
        _ => start(roots, given),
    }
}

fn start(roots: &Roots, given: &Value) -> Result<Value, String> {
    let query = given.get("query").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if query.is_empty() {
        return Err("Type what you remember.".into());
    }
    STOP.store(true, Ordering::SeqCst);
    thread::sleep(Duration::from_millis(2));
    STOP.store(false, Ordering::SeqCst);
    let id = format!("s{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let pause = given.get("pauseMs").and_then(Value::as_u64).unwrap_or(0);
    let all = given.get("allProjects").and_then(Value::as_bool).unwrap_or(false);
    let provider = given.get("provider").and_then(Value::as_str).unwrap_or("").to_string();
    let kind = given.get("kind").and_then(Value::as_str).unwrap_or("").to_string();
    *LIVE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Live {
        id: id.clone(),
        hits: vec![],
        spoken: HashMap::new(),
        shown: 0,
        stopped: false,
        ready: false,
        first_ms: 0,
        timings:Timings::default(),
    });
    let roots = roots.clone();
    let worker_id = id.clone();
    thread::spawn(move || finish_search(roots, worker_id, query, all, pause, provider, kind));
    Ok(json!({"searchId": id, "ready": false, "stopped": false, "hits": [], "more": false}))
}

fn finish_search(roots: Roots, id: String, query: String, all: bool, pause: u64, provider: String, kind: String) {
    let started = Instant::now();
    TIMINGS.with(|t|*t.borrow_mut()=Timings::default());
    let mut spoken = Vec::new();
    let mut grouped: HashMap<String, Vec<Spoken>> = HashMap::new();
    let mut hits = Vec::new();
    let mut matched = 0usize;
    let mut published = false;
    let mut last_publish = Instant::now();
    collect(&roots, all, pause, &mut spoken, &mut |rows| {
        let matching=Instant::now();
        for row in &rows[matched..] {
            grouped.entry(row.conversation.clone()).or_default().push(row.clone());
            match_one(&grouped, row, &query, &provider, &kind, &mut hits);
        }
        matched = rows.len();
        TIMINGS.with(|t|t.borrow_mut().match_ms+=matching.elapsed().as_micros() as u64);
        if (!published && !hits.is_empty()) || last_publish.elapsed() >= Duration::from_millis(150) {
            hits.sort_by(|a,b| b.when.cmp(&a.when).then(a.conversation.cmp(&b.conversation)));
            publish_live(&id, &grouped, &hits, started);
            published=true; last_publish=Instant::now();
        }
    });
    TIMINGS.with(|t|t.borrow_mut().collect_ms=started.elapsed().as_millis() as u64);
    let stopped = STOP.load(Ordering::SeqCst);
    let matching=Instant::now();
    hits = match_hits(&grouped, &query, &provider, &kind);
    TIMINGS.with(|t|t.borrow_mut().match_ms+=matching.elapsed().as_micros() as u64);
    publish_live(&id, &grouped, &hits, started);
    let mut guard = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(live) = guard.as_mut() {
        if live.id == id {
            live.stopped = stopped || live.stopped;
            live.ready = true;
            live.timings=TIMINGS.with(|t|t.borrow().clone());
            live.timings.elapsed_ms=started.elapsed().as_millis() as u64;
            live.timings.read_ms/=1000;live.timings.parse_ms/=1000;live.timings.match_ms/=1000;live.timings.publish_ms/=1000;
            if live.first_ms == 0 {
                live.first_ms = started.elapsed().as_millis() as u64;
            }
        }
    }
}

fn publish_live(id: &str, grouped: &HashMap<String, Vec<Spoken>>, hits: &[Hit], started: Instant) {
    let publishing=Instant::now();
    if STOP.load(Ordering::SeqCst) {
        return;
    }
    let mut guard = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(live) = guard.as_mut() else { return };
    if live.id != id {
        return;
    }
    if live.first_ms == 0 && !hits.is_empty() {
        live.first_ms = started.elapsed().as_millis() as u64;
    }
    live.hits = hits.to_vec();
    live.spoken.clear();
    for hit in hits {
        if !live.spoken.contains_key(&hit.conversation) {
            if let Some(rows)=grouped.get(&hit.conversation) {
                live.spoken.insert(hit.conversation.clone(),rows.clone());
            }
        }
    }
    live.shown = live.hits.len().min(PAGE);
    TIMINGS.with(|t|t.borrow_mut().publish_ms+=publishing.elapsed().as_micros() as u64);
}

fn match_one(grouped: &HashMap<String, Vec<Spoken>>, row: &Spoken, query: &str, provider: &str, kind: &str, hits: &mut Vec<Hit>) {
    if !provider.is_empty() && row.provider != provider {
        return;
    }
    if !kind.is_empty() && row.kind != kind {
        return;
    }
    let Some(rows) = grouped.get(&row.conversation) else { return };
    let i = rows.len().saturating_sub(1);
    if let Some(at) = find_mark(&row.text, &fold(query)) {
        hits.push(Hit {
            id: format!("{}:{i}", row.conversation),
            conversation: row.conversation.clone(),
            who: row.who.clone(),
            ai: row.ai.clone(),
            provider: row.provider.clone(),
            kind: row.kind.clone(),
            when: row.when.clone(),
            before: rows.get(i.wrapping_sub(1)).filter(|_| i > 0).map(|r| clip(&r.text)).unwrap_or_default(),
            line: clip(&row.text),
            after: String::new(),
            marked: at,
            project: row.project.clone(),
            session: row.session.clone(),
            can_continue: !row.session.is_empty() && matches!(row.provider.as_str(), "claude" | "codex" | "grok"),
        });
    }
}

fn match_hits(grouped: &HashMap<String, Vec<Spoken>>, query: &str, provider: &str, kind: &str) -> Vec<Hit> {
    let needle = fold(query);
    let mut hits = Vec::new();
    for (conversation, rows) in grouped {
        for (i, row) in rows.iter().enumerate() {
            if !provider.is_empty() && row.provider != provider {
                continue;
            }
            if !kind.is_empty() && row.kind != kind {
                continue;
            }
            if let Some(at) = find_mark(&row.text, &needle) {
                hits.push(Hit {
                    id: format!("{conversation}:{i}"),
                    conversation: conversation.clone(),
                    who: row.who.clone(),
                    ai: row.ai.clone(),
                    provider: row.provider.clone(),
                    kind: row.kind.clone(),
                    when: row.when.clone(),
                    before: rows.get(i.wrapping_sub(1)).filter(|_| i > 0).map(|r| clip(&r.text)).unwrap_or_default(),
                    line: clip(&row.text),
                    after: rows.get(i + 1).map(|r| clip(&r.text)).unwrap_or_default(),
                    marked: at,
                    project: row.project.clone(),
                    session: row.session.clone(),
                    can_continue: !row.session.is_empty() && matches!(row.provider.as_str(), "claude" | "codex" | "grok"),
                });
            }
        }
    }
    hits.sort_by(|a, b| b.when.cmp(&a.when).then(a.conversation.cmp(&b.conversation)));
    hits
}

fn stop(given: &Value) -> Result<Value, String> {
    STOP.store(true, Ordering::SeqCst);
    let want = given.get("searchId").and_then(Value::as_str).unwrap_or("");
    let mut guard = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(live) = guard.as_mut() {
        if want.is_empty() || live.id == want {
            live.stopped = true;
        }
    }
    Ok(json!({"stopped": true, "ready": true, "hits": [], "more": false}))
}

fn more(given: &Value) -> Result<Value, String> {
    let want = given.get("searchId").and_then(Value::as_str).unwrap_or("");
    let mut guard = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let live = guard.as_mut().ok_or("No search is open.")?;
    if !want.is_empty() && live.id != want {
        return Err("That search is no longer open.".into());
    }
    let first = given.get("first").and_then(Value::as_bool).unwrap_or(false);
    let start = if first { 0 } else { live.shown };
    let end = (start + PAGE).min(live.hits.len());
    let page: Vec<Value> = live.hits[start..end].iter().map(hit_json).collect();
    if live.ready {
        live.shown = end.max(live.shown);
    }
    Ok(json!({"searchId": live.id, "ready": live.ready, "stopped": live.stopped, "hits": page, "more": live.ready && live.shown < live.hits.len(), "firstMs": live.first_ms, "elapsedMs": live.timings.elapsed_ms, "timings":live.timings}))
}

fn open(given: &Value) -> Result<Value, String> {
    let id = given.get("id").and_then(Value::as_str).unwrap_or("");
    let guard = LIVE.lock().unwrap_or_else(|e| e.into_inner());
    let live = guard.as_ref().ok_or("No search is open.")?;
    let hit = live.hits.iter().find(|h| h.id == id).ok_or("That place is no longer in this search.")?;
    let rows = live.spoken.get(&hit.conversation).cloned().unwrap_or_default();
    let mut text = String::new();
    for row in &rows {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&row.who);
        text.push_str(": ");
        text.push_str(&clip(&row.text));
    }
    Ok(json!({
        "id": hit.id,
        "text": text,
        "line": hit.line,
        "canContinue": hit.can_continue,
        "session": hit.session,
        "provider": hit.provider,
        "conversation": hit.conversation
    }))
}

fn hit_json(hit: &Hit) -> Value {
    json!({
        "id": hit.id,
        "conversation": hit.conversation,
        "who": hit.who,
        "ai": hit.ai,
        "provider": hit.provider,
        "kind": hit.kind,
        "when": hit.when,
        "before": hit.before,
        "line": hit.line,
        "after": hit.after,
        "marked": hit.marked,
        "project": hit.project,
        "session": hit.session,
        "canContinue": hit.can_continue
    })
}

fn collect(roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>, progress: &mut impl FnMut(&[Spoken])) {
    for home in &roots.homes {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        match home.provider.as_str() {
            "claude" => walk_claude(home, roots, all, pause, out, progress),
            "codex" => walk_codex(home, roots, all, pause, out, progress),
            "grok" => walk_grok(home, roots, all, pause, out, progress),
            _ => {}
        }
    }
    walk_tasks(roots, all, pause, out);
    progress(out);
    walk_messages(roots, all, pause, out);
    progress(out);
    walk_reading(roots, all, pause, out);
    progress(out);
}

fn walk_claude(home: &Home, roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>, progress: &mut impl FnMut(&[Spoken])) {
    let root = home.path.join("projects");
    for path in jsonl_files(&root) {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        pause_if(pause);
        let mut cwd = String::new();
        let mut session = path.file_stem().and_then(|s| s.to_str()).unwrap_or("claude").to_string();
        for (line_number, line) in read_complete_lines(&path).enumerate() {
            if line_number == 1 || line_number % 128 == 0 { progress(out); }
            let Ok(value) = parse_line(&line) else { continue };
            if let Some(found) = value.get("cwd").and_then(Value::as_str) {
                cwd = found.to_string();
            }
            if let Some(found) = value.get("sessionId").and_then(Value::as_str) {
                session = found.to_string();
            }
            if !all && !cwd.is_empty() && !same_project(&cwd, &roots.project) {
                continue;
            }
            if !all && cwd.is_empty() && !path_belongs(&path, &roots.project) {
                continue;
            }
            if ["isSidechain", "isMeta", "isCompactSummary"].iter().any(|k| value.get(*k) == Some(&Value::Bool(true))) {
                continue;
            }
            let kind = value.get("type").and_then(Value::as_str).unwrap_or("");
            if kind != "user" && kind != "assistant" {
                continue;
            }
            let when = value.get("timestamp").and_then(Value::as_str).unwrap_or("").to_string();
            for text in claude_text(&value, kind) {
                out.push(Spoken {
                    conversation: format!("claude:{session}"),
                    who: if kind == "user" { "You".into() } else { home.name.clone() },
                    ai: home.name.clone(),
                    provider: "claude".into(),
                    kind: "Conversation".into(),
                    when: when.clone(),
                    text,
                    project: cwd.clone(),
                    session: session.clone(),
                });
            }
        }
        progress(out);
    }
}

fn claude_text(value: &Value, kind: &str) -> Vec<String> {
    let content = &value["message"]["content"];
    if let Some(text) = content.as_str() {
        return vec![text.to_string()];
    }
    let mut out = Vec::new();
    for part in content.as_array().into_iter().flatten() {
        if part.get("type").and_then(Value::as_str) == Some("text") {
            if let Some(text) = part.get("text").and_then(Value::as_str) {
                if kind == "assistant" || kind == "user" {
                    out.push(text.to_string());
                }
            }
        }
    }
    out
}

fn walk_codex(home: &Home, roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>, progress: &mut impl FnMut(&[Spoken])) {
    let root = home.path.join("sessions");
    for path in jsonl_files(&root) {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        pause_if(pause);
        let mut cwd = String::new();
        let mut session = path.file_stem().and_then(|s| s.to_str()).unwrap_or("codex").to_string();
        for (line_number, line) in read_complete_lines(&path).enumerate() {
            if line_number == 1 || line_number % 128 == 0 { progress(out); }
            let Ok(value) = parse_line(&line) else { continue };
            if value.get("type").and_then(Value::as_str) == Some("session_meta") {
                if let Some(found) = value.pointer("/payload/cwd").and_then(Value::as_str) {
                    cwd = found.to_string();
                }
                if let Some(found) = value.pointer("/payload/id").and_then(Value::as_str).or_else(|| value.pointer("/payload/session_id").and_then(Value::as_str)) {
                    session = found.to_string();
                }
                continue;
            }
            if !all && !cwd.is_empty() && !same_project(&cwd, &roots.project) {
                continue;
            }
            if value.get("type").and_then(Value::as_str) != Some("response_item") {
                continue;
            }
            let payload = &value["payload"];
            if payload.get("type").and_then(Value::as_str) != Some("message") {
                continue;
            }
            let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
            if role != "user" && role != "assistant" {
                continue;
            }
            let when = value.get("timestamp").and_then(Value::as_str).unwrap_or("").to_string();
            for part in payload.get("content").and_then(Value::as_array).into_iter().flatten() {
                let kind = part.get("type").and_then(Value::as_str).unwrap_or("");
                if !matches!(kind, "input_text" | "output_text" | "text") {
                    continue;
                }
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    out.push(Spoken {
                        conversation: format!("codex:{session}"),
                        who: if role == "user" { "You".into() } else { home.name.clone() },
                        ai: home.name.clone(),
                        provider: "codex".into(),
                        kind: "Conversation".into(),
                        when: when.clone(),
                        text: text.to_string(),
                        project: cwd.clone(),
                        session: session.clone(),
                    });
                }
            }
        }
        progress(out);
    }
}

fn walk_grok(home: &Home, roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>, progress: &mut impl FnMut(&[Spoken])) {
    for path in jsonl_files(&home.path) {
        if STOP.load(Ordering::SeqCst) {
            return;
        }
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name == "prompt_history.jsonl" {
            pause_if(pause);
            let project = grok_project(&path);
            if !all && !grok_here(&path, &project, &roots.project) {
                continue;
            }
            for (line_number, line) in read_complete_lines(&path).enumerate() {
            if line_number == 1 || line_number % 128 == 0 { progress(out); }
                let Ok(value) = parse_line(&line) else { continue };
                if value.get("is_bash") == Some(&Value::Bool(true)) {
                    continue;
                }
                if let Some(text) = value.get("prompt").and_then(Value::as_str) {
                    let session = value.get("session_id").and_then(Value::as_str).unwrap_or("grok").to_string();
                    out.push(Spoken {
                        conversation: format!("grok:{session}"),
                        who: "You".into(),
                        ai: home.name.clone(),
                        provider: "grok".into(),
                        kind: "Conversation".into(),
                        when: value.get("timestamp").and_then(Value::as_str).unwrap_or("").to_string(),
                        text: text.to_string(),
                        project: project.clone(),
                        session,
                    });
                }
            }
            progress(out);
            continue;
        }
        if !path.to_string_lossy().contains("agent-transcripts") {
            continue;
        }
        pause_if(pause);
        let session = path.file_stem().and_then(|s| s.to_str()).unwrap_or("grok").to_string();
        let project = grok_project(&path);
        if !all && !grok_here(&path, &project, &roots.project) {
            continue;
        }
        for (line_number, line) in read_complete_lines(&path).enumerate() {
            if line_number == 1 || line_number % 128 == 0 { progress(out); }
            let Ok(value) = parse_line(&line) else { continue };
            let role = value.get("role").and_then(Value::as_str).unwrap_or("");
            if role != "user" && role != "assistant" {
                continue;
            }
            let content = &value["message"]["content"];
            let mut texts = Vec::new();
            if let Some(text) = content.as_str() {
                texts.push(text.to_string());
            }
            for part in content.as_array().into_iter().flatten() {
                if part.get("type").and_then(Value::as_str) == Some("text") {
                    if let Some(text) = part.get("text").and_then(Value::as_str) {
                        texts.push(text.to_string());
                    }
                }
            }
            for text in texts {
                out.push(Spoken {
                    conversation: format!("grok:{session}"),
                    who: if role == "user" { "You".into() } else { home.name.clone() },
                    ai: home.name.clone(),
                    provider: "grok".into(),
                    kind: "Conversation".into(),
                    when: String::new(),
                    text,
                    project: project.clone(),
                    session: session.clone(),
                });
            }
        }
        progress(out);
    }
}

fn grok_here(path: &Path, project: &str, roots_project: &str) -> bool {
    if !project.is_empty() && same_project(project, roots_project) {
        return true;
    }
    path_belongs(path, roots_project)
}

fn grok_project(path: &Path) -> String {
    if let Some(folder) = grok_folder(path) {
        if let Ok(decoded) = urlencoding_lite(&folder) {
            if decoded.contains('/') || decoded.contains('\\') || decoded.contains(':') {
                return decoded;
            }
        }
    }
    String::new()
}

fn grok_folder(path: &Path) -> Option<String> {
    let parts: Vec<String> = path.iter().map(|part| part.to_string_lossy().into_owned()).collect();
    for (i, part) in parts.iter().enumerate() {
        if part == "sessions" && i + 1 < parts.len() {
            return Some(parts[i + 1].clone());
        }
        if part == "projects" && i > 0 && parts[i - 1] == "agent-host" && i + 1 < parts.len() {
            return Some(parts[i + 1].clone());
        }
    }
    None
}

fn urlencoding_lite(text: &str) -> Result<String, ()> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| ())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| ())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn walk_tasks(roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>) {
    let root = roots.data.join("task-records");
    let files = if all {
        named_files(&root, "record")
    } else {
        let path = root.join(crate::task_capture::digest(roots.project.as_bytes())).join("record");
        if path.is_file() { vec![path] } else { Vec::new() }
    };
    for path in files {
        pause_if(pause);
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { continue };
        for task in value.get("tasks").and_then(Value::as_array).into_iter().flatten() {
            let id = task.get("id").and_then(Value::as_str).unwrap_or("task");
            let provider = task.get("provider").and_then(Value::as_str).unwrap_or("");
            let ai = task.get("builder").and_then(Value::as_str).unwrap_or(provider);
            let when = task.get("updated").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default();
            let mut texts = Vec::new();
            if let Some(text) = task.pointer("/request/text").and_then(Value::as_str) {
                texts.push(text.to_string());
            }
            if let Some(text) = task.pointer("/reason/text").and_then(Value::as_str) {
                texts.push(text.to_string());
            }
            for text in texts {
                out.push(Spoken {
                    conversation: format!("task:{id}"),
                    who: "Task".into(),
                    ai: ai.to_string(),
                    provider: provider.to_string(),
                    kind: "Task".into(),
                    when: when.clone(),
                    text,
                    project: roots.project.clone(),
                    session: String::new(),
                });
            }
        }
    }
}

fn walk_messages(roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>) {
    let root = roots.data.join("talk-history");
    let files = if all {
        named_files(&root, "history.json")
    } else {
        let path = root.join(sha_hex(roots.project.as_bytes())).join("history.json");
        if path.is_file() { vec![path] } else { Vec::new() }
    };
    for path in files {
        pause_if(pause);
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { continue };
        for message in value.get("messages").and_then(Value::as_array).into_iter().flatten() {
            let text = message.get("text").and_then(Value::as_str).unwrap_or("");
            if text.is_empty() {
                continue;
            }
            let who = message.get("from").and_then(Value::as_str).or_else(|| message.get("name").and_then(Value::as_str)).unwrap_or("AI");
            out.push(Spoken {
                conversation: format!("message:{}", path.display()),
                who: who.to_string(),
                ai: who.to_string(),
                provider: String::new(),
                kind: "Message".into(),
                when: message.get("at").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default(),
                text: text.to_string(),
                project: roots.project.clone(),
                session: String::new(),
            });
        }
    }
}

fn walk_reading(roots: &Roots, all: bool, pause: u64, out: &mut Vec<Spoken>) {
    let root = roots.data.join("library");
    let files = if all {
        named_files(&root, "shelf")
    } else {
        let path = root.join(library_key(&roots.project)).join("shelf");
        if path.is_file() { vec![path] } else { Vec::new() }
    };
    for path in files {
        pause_if(pause);
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { continue };
        for entry in value.get("entries").and_then(Value::as_array).into_iter().flatten() {
            let title = entry.get("title").and_then(Value::as_str).unwrap_or("");
            let text = entry.get("text").and_then(Value::as_str).unwrap_or("");
            let joined = format!("{title}\n{text}");
            out.push(Spoken {
                conversation: format!("reading:{}", entry.get("id").and_then(Value::as_u64).unwrap_or(0)),
                who: "Reading".into(),
                ai: entry.get("from").and_then(Value::as_str).unwrap_or("").to_string(),
                provider: String::new(),
                kind: "Reading".into(),
                when: entry.get("at").and_then(Value::as_u64).map(|n| n.to_string()).unwrap_or_default(),
                text: joined,
                project: roots.project.clone(),
                session: String::new(),
            });
        }
    }
}

fn jsonl_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    walk(root, &mut |path| {
        if secret_file(path) {
            return;
        }
        if path.extension().and_then(|s| s.to_str()) == Some("jsonl") {
            out.push(path.to_path_buf());
        }
    });
    out
}

fn named_files(root: &Path, name: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    walk(root, &mut |path| {
        if path.file_name().and_then(|s| s.to_str()) == Some(name) {
            out.push(path.to_path_buf());
        }
    });
    out
}

fn walk(root: &Path, on_file: &mut impl FnMut(&Path)) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if secret_file(&path) {
            continue;
        }
        if path.is_dir() {
            walk(&path, on_file);
        } else {
            on_file(&path);
        }
    }
}

fn secret_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    name == ".env"
        || name.starts_with(".env.")
        || name == "auth.json"
        || name.contains("credential")
        || name.contains("secret")
        || path.components().any(|c| {
            let n = c.as_os_str().to_string_lossy().to_ascii_lowercase();
            n == "secrets" || n == ".ssh"
        })
}

// One bounded line at a time: no transcript-sized allocation before the first result.
struct CompleteLines { reader: Option<BufReader<File>>, partial: Vec<u8>, oversized: bool }
fn read_complete_lines(path: &Path) -> CompleteLines {
    let reader = File::open(path).ok().map(|file| {
        TIMINGS.with(|t| t.borrow_mut().files += 1);
        BufReader::with_capacity(64 * 1024, file)
    });
    CompleteLines { reader, partial: Vec::new(), oversized: false }
}
impl Iterator for CompleteLines {
    type Item = String;
    fn next(&mut self) -> Option<String> {
        loop {
            if STOP.load(Ordering::SeqCst) { return None; }
            let reading = Instant::now();
            let reader = self.reader.as_mut()?;
            let bytes = reader.fill_buf().ok()?;
            if bytes.is_empty() { return None; } // The last unfinished line waits for the next search.
            let newline = bytes.iter().position(|b| *b == b'\n');
            let used = newline.map(|n| n + 1).unwrap_or(bytes.len());
            let part = &bytes[..used];
            // Sparse padding is not a message. Do not assemble text across NUL padding.
            if part.contains(&0) {
                self.partial.clear();
                self.oversized = newline.is_none();
            } else if !self.oversized {
                if self.partial.len() + part.len() > LINE {
                    self.partial.clear();
                    self.oversized = true;
                } else { self.partial.extend_from_slice(part); }
            }
            reader.consume(used);
            TIMINGS.with(|t| { let mut t=t.borrow_mut();t.bytes+=used as u64;t.read_ms+=reading.elapsed().as_micros() as u64; });
            if newline.is_some() {
                let skip = self.oversized;
                self.oversized = false;
                let bytes=std::mem::take(&mut self.partial);
                if !skip {
                    if let Ok(text)=String::from_utf8(bytes) {
                        let line=text.trim_end_matches(['\n','\r']);
                        if !line.is_empty() { return Some(line.to_owned()); }
                    }
                }
            }
        }
    }
}

fn same_project(cwd: &str, project: &str) -> bool {
    let a = canon(cwd);
    let b = canon(project);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b || a.starts_with(&(b.clone() + "/"))
}

fn path_belongs(path: &Path, project: &str) -> bool {
    let encoded = encode_project(project);
    let grok = grok_encoded(project);
    if encoded.is_empty() && grok.is_empty() {
        return false;
    }
    if grok_project(path).eq_ignore_ascii_case(&canon(project)) {
        return true;
    }
    if let Some(folder) = grok_folder(path) {
        if folder.eq_ignore_ascii_case(&encoded) || folder.eq_ignore_ascii_case(&grok) {
            return true;
        }
    }
    path.iter().any(|part| {
        let name = part.to_string_lossy();
        name.eq_ignore_ascii_case(&encoded) || name.eq_ignore_ascii_case(&grok)
    })
}

fn grok_encoded(project: &str) -> String {
    canon(project)
        .chars()
        .filter(|c| *c != ':')
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

fn encode_project(project: &str) -> String {
    canon(project).chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn canon(path: &str) -> String {
    let mut text = norm(path);
    let lower = text.to_ascii_lowercase();
    for prefix in ["//wsl$/", "//wsl.localhost/"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if let Some(at) = rest.find('/') {
                text = text[prefix.len() + at..].to_string();
            }
            break;
        }
    }
    let mounted = text.to_ascii_lowercase();
    if mounted.len() >= 7 && mounted.starts_with("/mnt/") {
        let bytes = mounted.as_bytes();
        if bytes[5].is_ascii_alphabetic() && bytes[6] == b'/' {
            let drive = (bytes[5] as char).to_ascii_lowercase();
            text = format!("{drive}:{}", &text[6..]);
        }
    }
    if text.len() >= 2 && text.as_bytes()[1] == b':' {
        text = text.to_ascii_lowercase();
    }
    text
}

fn sha_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn library_key(project: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(project.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn norm(path: &str) -> String {
    let mut text = path.replace('\\', "/");
    // Windows gives a checked path as `\\?\D:\shop` or `\\?\UNC\server\share`.
    if let Some(rest) = text.strip_prefix("//?/") {
        text = match rest.get(..4) {
            Some(start) if start.eq_ignore_ascii_case("unc/") => format!("//{}", &rest[4..]),
            _ => rest.to_string(),
        };
    }
    if let Some(rest) = text.strip_prefix("wsl://") {
        if let Some(at) = rest.find('/') {
            text = rest[at..].to_string();
        }
    }
    if text.len() >= 2 && text.as_bytes()[1] == b':' {
        text = text.to_ascii_lowercase();
    }
    while text.ends_with('/') && text.len() > 1 {
        text.pop();
    }
    text
}

fn fold(text: &str) -> String {
    text.to_lowercase()
}

fn find_mark(text: &str, needle: &str) -> Option<String> {
    let folded = fold(text);
    let at = folded.find(needle)?;
    let start = text.char_indices().nth(folded[..at].chars().count()).map(|(i, _)| i).unwrap_or(0);
    let end_chars = needle.chars().count();
    let marked: String = text[start..].chars().take(end_chars).collect();
    Some(marked)
}

fn clip(text: &str) -> String {
    let clean: String = text.chars().filter(|c| *c == '\n' || *c == '\t' || !c.is_control()).take(TEXT).collect();
    clean
}

fn pause_if(ms: u64) {
    if ms > 0 {
        thread::sleep(Duration::from_millis(ms));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        io::Write,
        thread,
        time::{Duration, Instant},
    };

    /// One search is live in the whole program, so these tests take turns.
    static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tx-search-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write(path: &Path, text: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, text).unwrap();
    }

    fn roots(dir: &Path, project: &str) -> Roots {
        Roots {
            data: dir.join("data"),
            project: project.into(),
            homes: vec![
                Home { id: "c".into(), name: "Claude".into(), provider: "claude".into(), path: dir.join("claude") },
                Home { id: "x".into(), name: "Codex".into(), provider: "codex".into(), path: dir.join("codex") },
                Home { id: "g".into(), name: "Grok".into(), provider: "grok".into(), path: dir.join("grok") },
            ],
        }
    }

    fn wait(roots: &Roots, id: &str) -> Value {
        for _ in 0..6000 {
            let view = run(roots, &json!({"action":"more","searchId":id,"first":true})).unwrap();
            if view.get("ready").and_then(Value::as_bool) == Some(true) {
                return view;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("search did not finish");
    }

    fn start(roots: &Roots, query: &str) -> Value {
        let started = run(roots, &json!({"action":"start","query":query})).unwrap();
        let id = started["searchId"].as_str().unwrap();
        wait(roots, id)
    }

    fn hits(view: &Value) -> Vec<Value> {
        view.get("hits").and_then(Value::as_array).cloned().unwrap_or_default()
    }

    #[test]
    fn streaming_progress_arrives_before_one_transcript_finishes() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        STOP.store(false, Ordering::SeqCst);
        let dir=temp(); let roots=roots(&dir,"/work/app");
        let row=json!({"type":"user","cwd":"/work/app","sessionId":"one","message":{"content":"needle"}}).to_string()+"\n";
        write(&dir.join("claude/projects/work/one.jsonl"), &row.repeat(500));
        let mut out=Vec::new(); let mut sizes=Vec::new();
        walk_claude(&roots.homes[0],&roots,false,0,&mut out,&mut |rows|sizes.push(rows.len()));
        assert_eq!(out.len(),500);
        assert!(sizes.iter().any(|n|*n>0 && *n<500),"no results before the file ended: {sizes:?}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn oversized_line_is_skipped_whole_and_partial_line_waits() {
        let _turn=TURN.lock().unwrap_or_else(|e| e.into_inner());
        STOP.store(false,Ordering::SeqCst);
        let dir=temp(); let path=dir.join("rows.jsonl");
        write(&path,&("x".repeat(LINE+1)+"tail\nvalid\nunfinished"));
        let lines:Vec<_>=read_complete_lines(&path).into_iter().collect();
        assert_eq!(lines,vec!["valid"]);
        fs::remove_dir_all(dir).unwrap();
    }

    fn seed(dir: &Path) {
        write(
            &dir.join("claude/projects/work/one.jsonl"),
            concat!(
                "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"Please find the café receipt\"}}\n",
                "{\"type\":\"assistant\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:01:00.000Z\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"The café receipt is in the folder.\"},{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"secret-tool-output-xyz\"}}]}}\n",
                "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:02:00.000Z\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"content\":\"secret-tool-output-xyz\"}]}}\n",
                "this is not json\n",
                "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:03:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"Mabuhay, niño\"}}\n"
            ),
        );
        write(
            &dir.join("claude/projects/other/two.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"/work/app-other\",\"sessionId\":\"s2\",\"timestamp\":\"2026-12-29T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"café in the other project\"}}\n",
        );
        write(
            &dir.join("codex/sessions/2026/12/30/rollout-a.jsonl"),
            concat!(
                "{\"timestamp\":\"2026-12-30T11:00:00.000Z\",\"type\":\"session_meta\",\"payload\":{\"id\":\"cx1\",\"cwd\":\"/work/app\"}}\n",
                "{\"timestamp\":\"2026-12-30T11:01:00.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Hanapin ang salita\"}]}}\n",
                "{\"timestamp\":\"2026-12-30T11:02:00.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"name\":\"read\",\"arguments\":\"{\\\"path\\\":\\\"tool-secret-abc\\\"}\"}}\n",
                "{\"timestamp\":\"2026-12-30T11:03:00.000Z\",\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"output_text\",\"text\":\"Nakita ko ang salita.\"}]}}\n"
            ),
        );
        write(
            &dir.join("grok/agent-host/projects/-work-app/agent-transcripts/g1/g1.jsonl"),
            concat!(
                "{\"role\":\"user\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Saan ang bayad?\"}]}}\n",
                "{\"role\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"path\":\"tool-secret-grok\"}},{\"type\":\"text\",\"text\":\"Nasa mesa ang bayad.\"}]}}\n"
            ),
        );
        write(&dir.join("grok/sessions/-work-app/prompt_history.jsonl"), "{\"prompt\":\"Saan ang bayad?\",\"session_id\":\"g1\",\"timestamp\":\"2026-12-30T12:00:00Z\",\"is_bash\":false}\n");
        write(&dir.join("claude/.env"), "café=should-not-be-searched\n");
        write(&dir.join("claude/auth.json"), "{\"token\":\"café\"}\n");
        let project = "/work/app";
        write(
            &dir.join("data/task-records").join(crate::task_capture::digest(project.as_bytes())).join("record"),
            "{\"tasks\":[{\"id\":\"t1\",\"provider\":\"codex\",\"builder\":\"Codex\",\"updated\":1798675200,\"request\":{\"text\":\"Repair the café window\"},\"reason\":{\"text\":\"still broken\"}}]}",
        );
        write(
            &dir.join("data/talk-history").join(sha_hex(project.as_bytes())).join("history.json"),
            "{\"version\":1,\"messages\":[{\"text\":\"Can you check the café?\",\"from\":\"Claude One\",\"at\":1798675200}],\"summaries\":[]}",
        );
        write(
            &dir.join("data/library").join(library_key(project)).join("shelf"),
            "{\"entries\":[{\"id\":1,\"kind\":\"document\",\"title\":\"Saved café notes\",\"text\":\"Remember the café from Tuesday.\",\"at\":1798675200}]}",
        );
        write(
            &dir.join("data/task-records").join(crate::task_capture::digest(b"/work/app-other")).join("record"),
            "{\"tasks\":[{\"id\":\"t2\",\"provider\":\"claude\",\"builder\":\"Claude\",\"updated\":1798675200,\"request\":{\"text\":\"Other café task\"},\"reason\":{\"text\":\"elsewhere\"}}]}",
        );
    }

    #[test]
    fn finds_user_and_ai_words_and_skips_tools_secrets_and_broken_lines() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        let view = start(&roots(&dir, "/work/app"), "café");
        let found = hits(&view);
        assert!(found.iter().any(|h| h["line"].as_str().unwrap_or("").contains("café")), "user or AI text with café was not found");
        assert!(found.iter().all(|h| !h.to_string().contains("secret-tool-output-xyz")));
        assert!(found.iter().all(|h| !h.to_string().contains("should-not-be-searched")));
        let kinds: Vec<_> = found.iter().filter_map(|h| h["kind"].as_str()).collect();
        assert!(kinds.contains(&"Conversation"));
        assert!(kinds.contains(&"Task"));
        assert!(kinds.contains(&"Message"));
        assert!(kinds.contains(&"Reading"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn accents_and_filipino_words_match() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        let cafe = hits(&start(&roots(&dir, "/work/app"), "café"));
        assert!(cafe.iter().any(|h| h["line"].as_str().unwrap_or("").contains("café")));
        let filipino = hits(&start(&roots(&dir, "/work/app"), "niño"));
        assert!(filipino.iter().any(|h| h["line"].as_str().unwrap_or("").contains("niño")));
        let tagalog = hits(&start(&roots(&dir, "/work/app"), "salita"));
        assert!(tagalog.iter().any(|h| h["provider"].as_str() == Some("codex")));
        let grok = hits(&start(&roots(&dir, "/work/app"), "bayad"));
        assert!(grok.iter().any(|h| h["provider"].as_str() == Some("grok")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn this_project_does_not_take_a_path_that_only_starts_the_same() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        let here = hits(&start(&roots(&dir, "/work/app"), "café"));
        assert!(here.iter().all(|h| h["kind"].as_str() != Some("Conversation") || h["project"].as_str() != Some("/work/app-other")));
        assert!(!here.iter().any(|h| h["line"].as_str().unwrap_or("").contains("other project")));
        assert!(!here.iter().any(|h| h["line"].as_str().unwrap_or("").contains("Other café task")));
        let started = run(&roots(&dir, "/work/app"), &json!({"action":"start","query":"café","allProjects":true})).unwrap();
        let all = wait(&roots(&dir, "/work/app"), started["searchId"].as_str().unwrap());
        assert!(hits(&all).iter().any(|h| h["line"].as_str().unwrap_or("").contains("other project")));
        assert!(hits(&all).iter().any(|h| h["line"].as_str().unwrap_or("").contains("Other café task")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn windows_and_wsl_paths_name_the_same_project() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        write(
            &dir.join("claude/projects/win/one.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"D:\\\\Work\\\\App\",\"sessionId\":\"w1\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"windows café path\"}}\n",
        );
        write(
            &dir.join("claude/projects/wsl/two.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"/home/me/shop\",\"sessionId\":\"w2\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"linux café path\"}}\n",
        );
        let win = hits(&start(&roots(&dir, "D:/Work/App"), "café"));
        assert!(win.iter().any(|h| h["line"].as_str().unwrap_or("").contains("windows café path")));
        assert!(!win.iter().any(|h| h["line"].as_str().unwrap_or("").contains("linux café path")));
        let wsl = hits(&start(&roots(&dir, "wsl://archlinux/home/me/shop"), "café"));
        assert!(wsl.iter().any(|h| h["line"].as_str().unwrap_or("").contains("linux café path")));
        assert!(!wsl.iter().any(|h| h["line"].as_str().unwrap_or("").contains("windows café path")));
        write(
            &dir.join("claude/projects/mnt/three.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"/mnt/d/Work/App\",\"sessionId\":\"w3\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"mount café path\"}}\n",
        );
        write(
            &dir.join("claude/projects/mnt-other/four.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"/mnt/d/Work/App-other\",\"sessionId\":\"w4\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"mount other café path\"}}\n",
        );
        let mount = hits(&start(&roots(&dir, "D:/Work/App"), "café"));
        assert!(mount.iter().any(|h| h["line"].as_str().unwrap_or("").contains("mount café path")));
        assert!(!mount.iter().any(|h| h["line"].as_str().unwrap_or("").contains("mount other café path")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_linux_project_reads_unix_homes_before_windows_homes() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let mut homes = vec![
            Home { id: "win".into(), name: "win".into(), provider: "claude".into(), path: PathBuf::from(r"C:\Users\me\.claude") },
            Home { id: "wsl".into(), name: "wsl".into(), provider: "claude".into(), path: PathBuf::from(r"\\wsl$\archlinux\home\me\.claude") },
        ];
        order_homes(&mut homes, "/home/me/shop");
        assert_eq!(homes[0].id, "wsl");
        order_homes(&mut homes, "D:/Work/App");
        assert_eq!(homes[0].id, "win");
    }

    #[test]
    fn wsl_distro_names_come_from_utf16_and_skip_docker() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let bytes: Vec<u8> = "archlinux\ndocker-desktop\n".encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
        assert_eq!(distro_names(&bytes), vec!["archlinux".to_string()]);
    }

    #[test]
    fn grok_folder_names_stay_inside_this_project() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        write(
            &dir.join("grok/agent-host/projects/D-Work-App/agent-transcripts/g1/g1.jsonl"),
            "{\"role\":\"user\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"grok café here\"}]}}\n",
        );
        write(
            &dir.join("grok/agent-host/projects/D-Work-App-other/agent-transcripts/g2/g2.jsonl"),
            "{\"role\":\"user\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"grok café elsewhere\"}]}}\n",
        );
        write(
            &dir.join("grok/sessions/D%3A%5CWork%5CApp/prompt_history.jsonl"),
            "{\"prompt\":\"encoded café here\",\"session_id\":\"g3\",\"timestamp\":\"2026-12-30T12:00:00Z\",\"is_bash\":false}\n",
        );
        write(
            &dir.join("grok/sessions/D%3A%5CWork%5CApp-other/prompt_history.jsonl"),
            "{\"prompt\":\"encoded café elsewhere\",\"session_id\":\"g4\",\"timestamp\":\"2026-12-30T12:00:00Z\",\"is_bash\":false}\n",
        );
        let here = hits(&start(&roots(&dir, "D:/Work/App"), "café"));
        assert!(here.iter().any(|h| h["line"].as_str().unwrap_or("").contains("grok café here")));
        assert!(here.iter().any(|h| h["line"].as_str().unwrap_or("").contains("encoded café here")));
        assert!(!here.iter().any(|h| h["line"].as_str().unwrap_or("").contains("elsewhere")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_hit_keeps_two_lines_around_it_and_marks_the_match() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        let found = hits(&start(&roots(&dir, "/work/app"), "receipt"));
        let hit = found.iter().find(|h| h["line"].as_str().unwrap_or("").contains("receipt")).expect("hit");
        assert!(hit["before"].as_str().is_some());
        assert!(hit["after"].as_str().is_some());
        assert_eq!(hit["marked"].as_str(), Some("receipt"));
        assert!(hit["who"].as_str().is_some());
        assert!(hit["ai"].as_str().is_some());
        assert!(hit["when"].as_str().is_some());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn hostile_markup_stays_text() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        write(
            &dir.join("claude/projects/work/one.jsonl"),
            "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"see <img src=x onerror=alert(1)> please\"}}\n",
        );
        let found = hits(&start(&roots(&dir, "/work/app"), "onerror"));
        assert_eq!(found.len(), 1);
        assert!(found[0]["line"].as_str().unwrap().contains("<img src=x onerror=alert(1)>"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_file_being_written_does_not_use_the_unfinished_line() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        let path = dir.join("claude/projects/work/live.jsonl");
        write(&path, "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"finished café line\"}}\n{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"message\":{\"role\":\"user\",\"content\":\"unfinished café");
        let found = hits(&start(&roots(&dir, "/work/app"), "café"));
        assert!(found.iter().any(|h| h["line"].as_str().unwrap_or("").contains("finished café line")));
        assert!(!found.iter().any(|h| h["line"].as_str().unwrap_or("").contains("unfinished")));
        let mut file = OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(b" line\"}}\n").unwrap();
        let again = hits(&start(&roots(&dir, "/work/app"), "unfinished"));
        assert!(again.iter().any(|h| h["line"].as_str().unwrap_or("").contains("unfinished café line")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn five_gigabytes_of_sparse_logs_still_find_the_first_hit() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        let path = dir.join("claude/projects/work/big.jsonl");
        write(&path, "{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"s1\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{\"role\":\"user\",\"content\":\"needle-in-sparse-log\"}}\n");
        let file = OpenOptions::new().write(true).open(&path).unwrap();
        file.set_len(5 * 1024 * 1024 * 1024).unwrap();
        drop(file);
        let started = Instant::now();
        let view = start(&roots(&dir, "/work/app"), "needle-in-sparse-log");
        assert!(hits(&view).iter().any(|h| h["line"].as_str().unwrap_or("").contains("needle-in-sparse-log")));
        assert!(started.elapsed() < Duration::from_secs(120), "sparse 5 GB search took {:?}", started.elapsed());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn stop_during_search_and_a_second_search_do_not_keep_the_first() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        for i in 0..40 {
            write(
                &dir.join(format!("claude/projects/work/n{i}.jsonl")),
                &format!("{{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"n{i}\",\"timestamp\":\"2026-12-30T10:00:00.000Z\",\"message\":{{\"role\":\"user\",\"content\":\"slow café {i}\"}}}}\n"),
            );
        }
        let roots = roots(&dir, "/work/app");
        let first = run(&roots, &json!({"action":"start","query":"café","pauseMs":30})).unwrap();
        assert_eq!(first["ready"].as_bool(), Some(false));
        let id = first["searchId"].as_str().unwrap_or("").to_string();
        thread::sleep(Duration::from_millis(20));
        let stopped = run(&roots, &json!({"action":"stop","searchId": id})).unwrap();
        assert_eq!(stopped["stopped"].as_bool(), Some(true));
        let began = run(&roots, &json!({"action":"start","query":"salita"})).unwrap();
        let second = wait(&roots, began["searchId"].as_str().unwrap());
        let found = hits(&second);
        assert!(found.iter().any(|h| h["line"].as_str().unwrap_or("").contains("salita")));
        assert!(!found.iter().any(|h| h["line"].as_str().unwrap_or("").contains("café")));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn opening_a_hit_returns_readable_text_at_that_place() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        seed(&dir);
        let found = hits(&start(&roots(&dir, "/work/app"), "receipt"));
        let id = found[0]["id"].as_str().unwrap();
        let open = run(&roots(&dir, "/work/app"), &json!({"action":"open","id": id})).unwrap();
        let text = open["text"].as_str().unwrap_or("");
        assert!(text.contains("café receipt"));
        assert!(!text.contains("secret-tool-output-xyz"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn more_returns_the_next_hits() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        for i in 0..45 {
            write(
                &dir.join(format!("claude/projects/work/m{i}.jsonl")),
                &format!("{{\"type\":\"user\",\"cwd\":\"/work/app\",\"sessionId\":\"m{i}\",\"timestamp\":\"2026-12-{:02}T10:00:00.000Z\",\"message\":{{\"role\":\"user\",\"content\":\"page café {i}\"}}}}\n", (i % 28) + 1),
            );
        }
        let first = start(&roots(&dir, "/work/app"), "café");
        assert!(first["more"].as_bool() == Some(true) || hits(&first).len() >= 40);
        let id = first["searchId"].as_str().unwrap_or("");
        let next = run(&roots(&dir, "/work/app"), &json!({"action":"more","searchId": id})).unwrap();
        assert!(!hits(&next).is_empty() || hits(&first).len() >= 45);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    #[ignore]
    fn measure_real_logs() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let data = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("dev.scalelabs.leanide");
        let project = std::env::var("TX_SEARCH_PROJECT").unwrap_or_else(|_| env!("CARGO_MANIFEST_DIR").into());
        for (label, all) in [("this-project", false), ("all-projects", true)] {
            let roots = default_roots(&data, &project, &accounts_of(&data));
            let started = Instant::now();
            let begin = run(&roots, &json!({"action":"start","query":"search","allProjects": all})).unwrap();
            let id = begin["searchId"].as_str().unwrap().to_string();
            let mut first_hit_ms = None;
            let mut ready = false;
            while started.elapsed() < Duration::from_secs(600) {
                let view = run(&roots, &json!({"action":"more","searchId": id, "first": true})).unwrap();
                if first_hit_ms.is_none() && !hits(&view).is_empty() {
                    first_hit_ms = Some(started.elapsed().as_millis());
                }
                if view.get("ready").and_then(Value::as_bool) == Some(true) {
                    ready = true;
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
            let complete_ms = started.elapsed().as_millis();
            let first = run(&roots, &json!({"action":"more","searchId": id, "first": true})).unwrap();
            println!("timings {label}: {}",first["timings"]);
            let mut counted = hits(&first).len();
            let mut pages = 1usize;
            let mut more = first.get("more").and_then(Value::as_bool) == Some(true);
            while more {
                let page = run(&roots, &json!({"action":"more","searchId": id})).unwrap();
                counted += hits(&page).len();
                pages += 1;
                more = page.get("more").and_then(Value::as_bool) == Some(true);
            }
            println!(
                "measure {label}: ready={ready} first_hit_ms={first_hit_ms:?} complete_ms={complete_ms} hits={counted} pages={pages} homes={}",
                roots.homes.len()
            );
        }
    }

    #[test]
    fn a_windows_project_is_found_with_the_path_windows_gives() {
        for given in [r"\\?\D:\Work\Shop", r"D:\Work\Shop", "/mnt/d/work/shop"] {
            assert!(same_project(r"D:\Work\Shop", given), "{given}");
            assert!(same_project(r"D:\Work\Shop\src", given), "{given}");
            assert!(!same_project(r"D:\Work\Shop-two", given), "{given}");
            assert!(path_belongs(Path::new("/x/projects/D--Work-Shop/one.jsonl"), given), "{given}");
        }
        assert!(same_project("/home/me/shop", r"\\?\UNC\wsl.localhost\Arch\home\me\shop"));
    }

    #[test]
    fn a_conversation_of_an_account_with_its_own_sign_in_is_found() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp();
        let own = dir.join("profiles/work");
        write(&own.join("projects/-work-app/s-1.jsonl"), &(json!({"type":"user","cwd":"/work/app","sessionId":"s-1","message":{"content":"marmalade invoice"}}).to_string() + "\n"));
        let accounts = json!({"accounts":[{"id":"work","name":"Claude One","provider":"claude","runtime":"native","configDir":own}]});
        write(&dir.join("orchestration/accounts/accounts.json"), &accounts.to_string());
        let list = accounts_of(&dir);
        assert_eq!(list.len(), 1);
        let mut homes = crate::account_homes::account_homes(&list, &crate::account_homes::Here::Linux);
        // The same folder once more, as the usual one of this computer: it counts once and keeps the account's name.
        push_home(&mut homes, Home { id: "claude-default".into(), name: "claude on this computer".into(), provider: "claude".into(), path: own.join("../work") });
        assert_eq!(homes.len(), 1);
        let view = start(&Roots { data: dir.join("data"), project: "/work/app".into(), homes }, "marmalade");
        let found = hits(&view);
        assert_eq!(found.len(), 1, "{view}");
        assert_eq!(found[0]["session"], "s-1");
        assert_eq!(found[0]["canContinue"], true);
        assert!(accounts_of(&dir.join("nothing")).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}

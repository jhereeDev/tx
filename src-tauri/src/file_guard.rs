//! Best-effort protection against accidental simultaneous edits. Not a filesystem sandbox.
use crate::{
    settings, terminal_board as board,
    terminal_bridge::{self as bridge, Config},
    terminal_talk::now,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Owner {
    session: u64,
    name: String,
    task: u64,
    revision: u64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Notice {
    id: String,
    kind: String,
    file: String,
    session: Option<u64>,
    name: String,
    owners: Vec<Owner>,
    message: String,
    at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Rule {
    id: String,
    kind: String,
    text: String,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    enabled: Option<bool>,
    notices: Vec<Notice>,
    allowed: Vec<String>,
    rules: Vec<Rule>,
    proposed: Vec<Rule>,
}
/// Takes a lock that somebody may hold for a moment, such as a program that is just being started and
/// still has a copy of the open file. Real work of another window holds it longer, and then this gives up.
pub(crate) fn lock_soon(file: &fs::File) -> bool {
    for wait in [0, 10, 20, 40, 80, 150] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        if fs2::FileExt::try_lock_exclusive(file).is_ok() {
            return true;
        }
    }
    false
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Resolve links before comparison, including ancestors of a file which does not exist yet.
fn physical(path: &Path) -> Option<String> {
    if !path.is_absolute() {
        return None;
    }
    let mut at = path;
    let mut missing = vec![];
    let mut resolved = loop {
        match fs::canonicalize(at) {
            Ok(p) => break p,
            Err(e) => {
                if e.kind() != std::io::ErrorKind::NotFound {
                    return None;
                }
                let name = match at.components().next_back()? {
                    Component::Normal(n) => n.to_os_string(),
                    _ => return None,
                };
                missing.push(name);
                at = at.parent()?;
            }
        }
    };
    for part in missing.into_iter().rev() {
        resolved.push(part);
    }
    let s = dunce::simplified(&resolved).to_string_lossy().into_owned();
    #[cfg(windows)]
    let s = s.to_lowercase();
    Some(s)
}
fn same(a: &Path, b: &Path) -> bool {
    physical(a).zip(physical(b)).is_some_and(|(a, b)| a == b)
}
fn covers(claim: &str, file: &str) -> bool {
    file == claim
        || file
            .strip_prefix(claim)
            .is_some_and(|tail| tail.starts_with(std::path::MAIN_SEPARATOR))
}
fn directory(base: &Path, workspace: &Path) -> PathBuf {
    board::place(base, workspace).join("file-guard")
}
fn fault_path(base: &Path, workspace: &Path) -> PathBuf {
    directory(base, workspace).join("fault")
}
fn note_fault(base: &Path, workspace: &Path, text: &str) {
    let dir = directory(base, workspace);
    let _ = fs::create_dir_all(&dir);
    let _ = fs::write(fault_path(base, workspace), text);
}
fn clear_fault(base: &Path, workspace: &Path) {
    let _ = fs::remove_file(fault_path(base, workspace));
}
fn read_fault(base: &Path, workspace: &Path) -> Option<String> {
    fs::read_to_string(fault_path(base, workspace))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}
fn stored<T>(
    base: &Path,
    workspace: &Path,
    f: impl FnOnce(&mut Saved) -> Result<T, String>,
) -> Result<T, String> {
    let dir = directory(base, workspace);
    fs::create_dir_all(&dir).map_err(err)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("lock"))
        .map_err(err)?;
    if !lock_soon(&lock) {
        return Err("File guard is busy. Try again.".into());
    }
    let text = settings::read_recovery(&dir)?.text;
    let mut state: Saved = if text.is_empty() {
        Saved::default()
    } else {
        serde_json::from_str(&text).map_err(err)?
    };
    let result = f(&mut state)?;
    state.notices.truncate(50);
    state.allowed.truncate(100);
    state.rules.truncate(40);
    state.proposed.truncate(20);
    let after = serde_json::to_string(&state).map_err(err)?;
    if after != text
        && !(text.is_empty()
            && state.enabled.is_none()
            && state.notices.is_empty()
            && state.allowed.is_empty()
            && state.rules.is_empty()
            && state.proposed.is_empty())
    {
        settings::write_recovery(&dir, &after)?;
    }
    Ok(result)
}
// A surviving child without an open TX terminal is not a board owner.
fn supervised(base: &Path, id: u64) -> bool {
    if bridge::owns(id) {
        return true;
    }
    let Ok(file) = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(base.join("locks").join(format!("terminal-{id}")))
    else {
        return false;
    };
    match fs2::FileExt::try_lock_exclusive(&file) {
        Ok(()) => false,
        Err(e) => e.raw_os_error() == fs2::lock_contended_error().raw_os_error(),
    }
}
fn live(base: &Path, workspace: &Path) -> Result<Vec<Config>, String> {
    let entries = match fs::read_dir(base) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(err(e)),
    };
    let mut out = vec![];
    for (n, entry) in entries.enumerate() {
        if n >= 4096 {
            return Err("Too many terminal records to check quickly.".into());
        }
        let entry = entry.map_err(err)?;
        let Some(id) = entry.file_name().to_str().and_then(|s| s.parse().ok()) else {
            continue;
        };
        if supervised(base, id) {
            if let Some(c) = bridge::config(base, id)
                .filter(|c| c.session == id && same(&c.workspace, workspace))
            {
                out.push(c);
            }
        }
    }
    out.sort_by_key(|c| c.session);
    Ok(out)
}
fn owners(
    base: &Path,
    workspace: &Path,
    live: &[Config],
    file: &str,
    editor: Option<u64>,
) -> Result<Vec<Owner>, String> {
    let mut out = vec![];
    for claim in board::guard_claims(base, workspace)? {
        if Some(claim.owner.session) == editor {
            continue;
        }
        let Some(c) = live.iter().find(|c| c.session == claim.owner.session) else {
            continue;
        };
        // Validate persisted claims as strictly as board input; never treat traversal as a claim.
        let paths = board::files(&json!(claim.files), &[c.at(), workspace]).unwrap_or_default();
        if paths
            .iter()
            .any(|p| physical(&c.at().join(p)).is_some_and(|p| covers(&p, file)))
        {
            out.push(Owner {
                session: c.session,
                name: claim.owner.name,
                task: claim.task,
                revision: claim.revision,
            });
        }
    }
    out.sort_by_key(|o| (o.session, o.task, o.revision));
    Ok(out)
}
fn notice(kind: &str, file: String, editor: Option<&Config>, owners: Vec<Owner>) -> Notice {
    let session = editor.map(|c| c.session);
    let name = editor
        .and_then(|c| c.name.clone())
        .unwrap_or_else(|| "Unknown writer".into());
    let who = owners
        .iter()
        .map(|o| format!("{} (ai-{}, task {})", o.name, o.session, o.task))
        .collect::<Vec<_>>()
        .join(", ");
    let message = if kind == "blocked" {
        format!("{file} is claimed by {who}. Message that AI, take another part, or ask the user to let you edit this file.")
    } else if kind == "held" {
        file.clone()
    } else if kind == "changed" && owners.is_empty() {
        format!("{file} changed. TX cannot tell who changed it, and it did not stop this change.")
    } else {
        format!("{file} changed while claimed by {who}. The writer is unknown; it may have been the owner. TX did not stop this change.")
    };
    let id = Sha256::digest(json!([kind, file, session, owners, message]).to_string().as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect();
    Notice {
        id,
        kind: kind.into(),
        file,
        session,
        name,
        owners,
        message,
        at: now(),
    }
}
fn remember(state: &mut Saved, n: Notice) {
    state.notices.retain(|old| old.id != n.id);
    state.notices.insert(0, n);
    state.notices.truncate(50);
}
fn rule_id(kind: &str, text: &str) -> String {
    Sha256::digest(format!("{kind}\n{text}").as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn clean_rule(kind: &str, text: &str) -> Result<Rule, String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 400 || text.chars().any(char::is_control) {
        return Err("Write one plain rule.".into());
    }
    if kind == "file" {
        if text.contains("..") || text.starts_with('/') || text.starts_with('\\') {
            return Err("Name a file or folder inside this project.".into());
        }
    } else if kind != "command" && kind != "ready" {
        return Err("A rule is a file, a folder, or a command.".into());
    }
    Ok(Rule {
        id: rule_id(kind, text),
        kind: kind.into(),
        text: text.into(),
    })
}
fn ready_rule(id: &str) -> Result<Rule, String> {
    let text = match id {
        "force-push" => "force push",
        "delete-folders" => "deleting whole folders",
        "env" => "reading or changing .env",
        _ => return Err("That ready rule is not one of the three.".into()),
    };
    Ok(Rule {
        id: id.into(),
        kind: "ready".into(),
        text: text.into(),
    })
}
fn sentence(rule: &Rule) -> String {
    if rule.kind == "file" {
        format!("Never do this: no AI may change {}.", rule.text)
    } else if rule.kind == "ready" && rule.id == "force-push" {
        "Never do this: no AI may force push.".into()
    } else if rule.kind == "ready" && rule.id == "delete-folders" {
        "Never do this: no AI may delete whole folders.".into()
    } else if rule.kind == "ready" && rule.id == "env" {
        "Never do this: no AI may read or change .env.".into()
    } else {
        format!("Never do this: no AI may run {}.", rule.text)
    }
}
fn view(base: &Path, workspace: &Path, state: &Saved, open: usize) -> Value {
    json!({"enabled":state.enabled.unwrap_or(open>=2),"automatic":state.enabled.is_none(),"open":open,"notices":state.notices,"rules":state.rules,"proposed":state.proposed,"fault":read_fault(base, workspace),"capabilities":[
 {"provider":"claude","mode":"before","detail":"Edit tools and commands in newly opened TX terminals with TX launch settings. Custom --settings may prevent the hook."},
 {"provider":"grok","mode":"before","detail":"Edit tools and commands through TX's session plugin; requires the CLI to load that plugin."},
 {"provider":"codex","mode":"after","detail":"Codex cannot be held back before it acts. TX shows afterwards when a protected file was changed."}],
 "limitations":["TX checks what it can read; it is a safety net, not a lock. It can catch mistakes.","Codex cannot be held back before it changes a file. TX shows afterwards when a protected file was changed.","A command TX cannot read is let through, and the fault is shown.","If TX is closed or busy, nothing is held back.","AIs that were open before have to be opened again."]})
}
fn add_rule(state: &mut Saved, rule: Rule) -> Result<(), String> {
    if state.rules.iter().any(|r| r.id == rule.id) {
        return Ok(());
    }
    if state.rules.len() >= 40 {
        return Err("This project already has 40 rules.".into());
    }
    state.rules.push(rule);
    Ok(())
}
/// Only the user-facing command calls this; it is not an AI tool.
pub fn run(base: &Path, workspace: &Path, given: &Value) -> Result<Value, String> {
    let workspace = fs::canonicalize(workspace).map_err(err)?;
    let sessions = live(base, &workspace)?;
    stored(base, &workspace, |state| {
        match given["action"].as_str().unwrap_or("view") {
            "view" => {}
            "enabled" => {
                state.enabled = Some(given["enabled"].as_bool().ok_or("Choose on or off.")?)
            }
            "allow" => {
                let id = given["id"].as_str().ok_or("Missing notice.")?;
                let n = state
                    .notices
                    .iter()
                    .find(|n| n.id == id && n.kind == "blocked")
                    .ok_or("That edit notice is no longer available.")?;
                if !sessions.iter().any(|c| Some(c.session) == n.session) {
                    return Err("That AI is no longer open.".into());
                }
                if owners(base, &workspace, &sessions, &n.file, n.session)? != n.owners {
                    return Err(
                        "The claim changed. Let the AI retry, then check the new notice.".into(),
                    );
                }
                if !state.allowed.iter().any(|v| v == id) {
                    state.allowed.insert(0, id.into());
                }
                state.notices.retain(|n| n.id != id);
            }
            "dismiss" => {
                let id = given["id"].as_str().ok_or("Missing notice.")?;
                state.notices.retain(|n| n.id != id);
            }
            "rule" => {
                let kind = given["kind"].as_str().ok_or("Choose a file or a command.")?;
                let text = given["text"].as_str().ok_or("Write one plain rule.")?;
                add_rule(state, clean_rule(kind, text)?)?;
            }
            "ready" => {
                let id = given["id"].as_str().ok_or("Choose a ready rule.")?;
                add_rule(state, ready_rule(id)?)?;
            }
            "drop" => {
                let id = given["id"].as_str().ok_or("Missing rule.")?;
                state.rules.retain(|r| r.id != id);
            }
            "propose" => {
                let kind = given["kind"].as_str().unwrap_or("");
                if kind == "drop" || kind == "ready-off" || given["action"] == "drop" {
                    return Err("An AI may propose a rule. It may not remove or weaken one.".into());
                }
                let text = given["text"].as_str().ok_or("Write one plain rule.")?;
                let rule = clean_rule(kind, text)?;
                if !state.proposed.iter().any(|r| r.id == rule.id)
                    && !state.rules.iter().any(|r| r.id == rule.id)
                {
                    if state.proposed.len() >= 20 {
                        return Err("Too many proposed rules are waiting.".into());
                    }
                    state.proposed.push(rule);
                }
            }
            "accept" => {
                let pending = std::mem::take(&mut state.proposed);
                for rule in pending {
                    add_rule(state, rule)?;
                }
            }
            "reject" => {
                state.proposed.clear();
            }
            _ => return Err("Unknown file guard action.".into()),
        }
        Ok(view(base, &workspace, state, sessions.len()))
    })
}
fn tool_name(event: &Value) -> &str {
    event["tool_name"]
        .as_str()
        .or_else(|| event["toolName"].as_str())
        .unwrap_or("")
}
fn tool_input(event: &Value) -> &Value {
    event
        .get("tool_input")
        .or_else(|| event.get("toolInput"))
        .unwrap_or(&Value::Null)
}
fn edit_paths(event: &Value) -> Vec<String> {
    let tool = tool_name(event);
    let input = tool_input(event);
    if !matches!(
        tool,
        "Edit"
            | "Write"
            | "MultiEdit"
            | "NotebookEdit"
            | "edit_file"
            | "write_file"
            | "str_replace_editor"
            | "str_replace"
            | "create_file"
            | "delete_file"
            | "search_replace"
            | "hashline_edit"
            | "write"
            | "edit"
            | "StrReplace"
            | "EditNotebook"
    ) {
        return vec![];
    }
    path_fields(input)
}
fn read_paths(event: &Value) -> Vec<String> {
    if !matches!(
        tool_name(event),
        "Read" | "read" | "read_file" | "ReadFile" | "read_file_content"
    ) {
        return vec![];
    }
    path_fields(tool_input(event))
}
fn path_fields(input: &Value) -> Vec<String> {
    [
        "file_path",
        "filePath",
        "path",
        "target_file",
        "notebook_path",
        "target_notebook",
    ]
    .iter()
    .filter_map(|k| input[*k].as_str())
    .filter(|p| !p.is_empty() && p.len() <= 8192 && !p.chars().any(char::is_control))
    .map(str::to_owned)
    .collect()
}
fn command_text(event: &Value) -> Option<String> {
    if !matches!(
        tool_name(event),
        "Bash"
            | "bash"
            | "Shell"
            | "shell"
            | "PowerShell"
            | "powershell"
            | "run_terminal_command"
            | "run_terminal_cmd"
            | "run_command"
            | "exec_command"
            | "shell_command"
    ) {
        return None;
    }
    let input = tool_input(event);
    ["command", "cmd", "script"]
        .iter()
        .find_map(|k| input[*k].as_str())
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
}
fn env_file(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let name = name.trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase();
    // Same private names as challenge.rs: .env*, except the three samples.
    name.starts_with(".env")
        && !matches!(name.as_str(), ".env.example" | ".env.sample" | ".env.template")
}
fn program_name(word: &str) -> String {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
    let name = name.strip_suffix(".exe").unwrap_or(name);
    name.to_ascii_lowercase()
}
fn short_flags(word: &str) -> Vec<char> {
    if word.starts_with("--") || !word.starts_with('-') || word.len() < 2 {
        return vec![];
    }
    word.chars().skip(1).filter(|c| c.is_ascii_alphabetic()).collect()
}
fn words(text: &str) -> Result<Vec<String>, ()> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    let mut quote = None;
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' {
                if chars.peek().is_some_and(|n| matches!(n, '"' | '\\' | '$' | '`' | '\n')) {
                    if let Some(n)=chars.next() { cur.push(n); }
                } else { cur.push('\\'); }
            } else {
                cur.push(c);
            }
            continue;
        }
        match c {
            '\'' | '"' => quote = Some(c),
            c if c.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            '>' | '<' => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                let mut op = c.to_string();
                if chars.peek() == Some(&c) {
                    chars.next();
                    op.push(c);
                }
                out.push(op);
            }
            _ => cur.push(c),
        }
    }
    if quote.is_some() {
        return Err(());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    Ok(out)
}
fn rule_words(text: &str) -> Vec<String> {
    words(text).unwrap_or_else(|_| text.split_whitespace().map(str::to_owned).collect())
}

fn char_prefix(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}
fn keyword(word: &str) -> bool {
    matches!(
        word,
        "if" | "then" | "else" | "elif" | "fi" | "while" | "until" | "do" | "done" | "for" | "in"
            | "case" | "esac" | "!" | "{" | "}" | "time"
    )
}
fn assignment(word: &str) -> bool {
    let Some((name, _)) = word.split_once('=') else {
        return false;
    };
    !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
}
fn takes_arg(program: &str, opt: &str) -> bool {
    let opt = opt.to_ascii_lowercase();
    match program {
        "sudo" => matches!(opt.as_str(), "-u" | "-g" | "-U" | "-C" | "-D" | "-h" | "-p" | "-r" | "-t" | "-T" | "--user" | "--group"),
        "env" => matches!(opt.as_str(), "-u" | "-C" | "-S" | "--unset" | "--chdir"),
        "timeout" => matches!(opt.as_str(), "-s" | "-k" | "--signal" | "--kill-after"),
        "xargs" => matches!(opt.as_str(), "-a" | "-d" | "-E" | "-I" | "-L" | "-n" | "-P" | "-s" | "--arg-file" | "--delimiter" | "--max-args" | "--max-procs"),
        "nice" => matches!(opt.as_str(), "-n" | "--adjustment"),
        _ => false,
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Shell { Bash, PowerShell, Cmd, Unknown }
fn command_shell(event: &Value) -> Shell {
    let input=tool_input(event);
    let name=input["shell"].as_str().or_else(||event["shell"].as_str()).unwrap_or(tool_name(event));
    match program_name(name).as_str() {
        "bash" | "sh" | "zsh" | "dash" => Shell::Bash,
        "powershell" | "pwsh" => Shell::PowerShell,
        "cmd" => Shell::Cmd,
        _ => Shell::Unknown,
    }
}
fn read_shell_with(text: &str, shell: Shell) -> Result<ReadShell, ()> {
    let mut incomplete=shell==Shell::Unknown;
    let commands=read_shell_at(text, 0, &mut incomplete, shell)?;
    Ok(ReadShell{commands,incomplete})
}
struct ReadShell { commands: Vec<Vec<String>>, incomplete: bool }
impl std::ops::Deref for ReadShell {
    type Target = Vec<Vec<String>>;
    fn deref(&self) -> &Self::Target { &self.commands }
}
fn read_shell(text: &str) -> Result<ReadShell, ()> {
    read_shell_with(text, Shell::Bash)
}
fn read_shell_at(text: &str, depth: u8, incomplete: &mut bool, shell: Shell) -> Result<Vec<Vec<String>>, ()> {
    if depth > 8 {
        return Err(());
    }
    // A command may go on after the end of a line, in a shell and in PowerShell.
    let text = &text.replace("\r\n", "\n");
    let cut = text.len() > 8192;
    let text = char_prefix(text, 8192);
    let mut raw = vec![];
    let mut nested = vec![];
    let mut cur = String::new();
    let mut words_now: Vec<String> = vec![];
    let mut chars = text.chars().peekable();
    let mut quote = None;
    let mut broken = false;
    let flush_word = |cur: &mut String, words_now: &mut Vec<String>| {
        if !cur.is_empty() {
            words_now.push(std::mem::take(cur));
        }
    };
    let flush_cmd = |cur: &mut String, words_now: &mut Vec<String>, raw: &mut Vec<Vec<String>>| {
        if !cur.is_empty() {
            words_now.push(std::mem::take(cur));
        }
        if !words_now.is_empty() {
            raw.push(std::mem::take(words_now));
        }
    };
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                if shell == Shell::PowerShell && q == '\'' && chars.peek() == Some(&q) {
                    chars.next(); cur.push(q); continue;
                }
                quote = None;
                continue;
            }
            if shell != Shell::Cmd && q == '"' && c == '$' && chars.peek() == Some(&'(') {
                chars.next();
                let mut inner = String::new();
                let mut d = 1;
                let mut iq = None;
                for n in chars.by_ref() {
                    if let Some(mark) = iq {
                        inner.push(n);
                        if n == mark {
                            iq = None;
                        }
                        continue;
                    }
                    match n {
                        '\'' | '"' => {
                            iq = Some(n);
                            inner.push(n);
                        }
                        '(' => {
                            d += 1;
                            inner.push(n);
                        }
                        ')' => {
                            d -= 1;
                            if d == 0 {
                                break;
                            }
                            inner.push(n);
                        }
                        _ => inner.push(n),
                    }
                }
                if d != 0 {
                    broken = true;
                    break;
                }
                nested.push(inner);
                continue;
            }
            if q == '"' && shell == Shell::PowerShell && c == '`' {
                if let Some(n)=chars.next() { if n != '\n' { cur.push(n); } } else { broken=true; }
                continue;
            }
            if q == '"' && matches!(shell, Shell::Bash | Shell::Unknown) && c == '\\' {
                if chars.peek().is_some_and(|n| matches!(n, '"' | '\\' | '$' | '`' | '\n')) {
                    if let Some(n)=chars.next() { cur.push(n); }
                } else { cur.push('\\'); }
                continue;
            }
            cur.push(c);
            continue;
        }
        match c {
            '\\' if matches!(shell, Shell::Bash | Shell::Unknown) && chars.peek()==Some(&'\n') => { chars.next(); }
            '`' if shell == Shell::PowerShell => {
                if let Some(n)=chars.next() { if n!='\n' {cur.push(n);} } else {broken=true;}
            }
            '^' if shell == Shell::Cmd => {
                if let Some(n)=chars.next() { if n!='\n' {cur.push(n);} } else {broken=true;}
            }
            '\'' if shell != Shell::Cmd => quote = Some(c),
            '"' => quote = Some(c),
            '$' if shell != Shell::Cmd && chars.peek() == Some(&'(') => {
                chars.next();
                let mut inner = String::new();
                let mut d = 1;
                for n in chars.by_ref() {
                    match n {
                        '(' => {
                            d += 1;
                            inner.push(n);
                        }
                        ')' => {
                            d -= 1;
                            if d == 0 {
                                break;
                            }
                            inner.push(n);
                        }
                        _ => inner.push(n),
                    }
                }
                if d != 0 {
                    broken = true;
                    break;
                }
                nested.push(inner);
            }
            '`' if matches!(shell, Shell::Bash | Shell::Unknown) => {
                let mut inner = String::new();
                let mut closed = false;
                for n in chars.by_ref() {
                    if n == '`' {
                        closed = true;
                        break;
                    }
                    inner.push(n);
                }
                if !closed {
                    broken = true;
                    break;
                }
                nested.push(inner);
            }
            '<' if matches!(shell, Shell::Bash | Shell::Unknown) && chars.peek() == Some(&'<') => {
                chars.next();
                if chars.peek() == Some(&'-') {
                    chars.next();
                }
                flush_word(&mut cur, &mut words_now);
                while chars.peek().is_some_and(|n| n.is_whitespace() && *n != '\n') {
                    chars.next();
                }
                let mut delim = String::new();
                let mut dq = None;
                while let Some(n) = chars.peek().copied() {
                    if dq.is_none() && (n.is_whitespace() || matches!(n, ';' | '|' | '&' | '>' | '<')) {
                        break;
                    }
                    chars.next();
                    if let Some(q) = dq {
                        if n == q {
                            dq = None;
                        } else {
                            delim.push(n);
                        }
                    } else if n == '\'' || n == '"' {
                        dq = Some(n);
                    } else {
                        delim.push(n);
                    }
                }
                // Skip the heredoc body. Its text is not a command.
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                let mut line = String::new();
                let mut closed = delim.is_empty();
                for n in chars.by_ref() {
                    if n == '\n' {
                        if line.trim_end_matches('\r') == delim || line.trim_start_matches('\t') == delim {
                            closed = true;
                            break;
                        }
                        line.clear();
                    } else {
                        line.push(n);
                    }
                }
                if !closed && line.trim_start_matches('\t') != delim && !line.is_empty() {
                    // Body ended with the input. The command before it was still read.
                }
                flush_cmd(&mut cur, &mut words_now, &mut raw);
            }
            c if c.is_whitespace() && c != '\n' => flush_word(&mut cur, &mut words_now),
            '\n' | ';' | '|' | '&' | '(' | ')' => {
                if (c == '&' && chars.peek() == Some(&'&')) || (c == '|' && chars.peek() == Some(&'|')) {
                    chars.next();
                } else if c == '&' && chars.peek() == Some(&'>') {
                    cur.push(c);
                    continue;
                }
                flush_cmd(&mut cur, &mut words_now, &mut raw);
            }
            '{' | '}' if cur.is_empty() && words_now.is_empty() => {
                flush_cmd(&mut cur, &mut words_now, &mut raw);
            }
            '>' | '<' => {
                // 2> is a redirect, and the 2 is not a word of the command.
                if cur.chars().all(|n| n.is_ascii_digit()) {
                    cur.clear();
                } else {
                    flush_word(&mut cur, &mut words_now);
                }
                let mut op = c.to_string();
                if chars.peek() == Some(&c) {
                    chars.next();
                    op.push(c);
                }
                words_now.push(op);
            }
            _ => cur.push(c),
        }
    }
    if quote.is_some() {
        broken = true;
    }
    *incomplete |= broken || cut;
    flush_cmd(&mut cur, &mut words_now, &mut raw);
    let mut out = vec![];
    for words in raw {
        match unwrap_words(words, depth, incomplete, shell) {
            Ok(more) => out.extend(more),
            Err(()) => *incomplete=true,
        }
    }
    for inner in nested {
        match read_shell_at(&inner, depth + 1, incomplete, shell) {
            Ok(more) => out.extend(more),
            Err(()) => *incomplete=true,
        }
    }
    if out.is_empty() && (broken || cut && text.trim().is_empty()) {
        return Err(());
    }
    if out.is_empty() && broken {
        return Err(());
    }
    let _ = cut;
    Ok(out)
}
fn unwrap_words(words: Vec<String>, depth: u8, incomplete: &mut bool, shell: Shell) -> Result<Vec<Vec<String>>, ()> {
    if depth > 8 {
        return Err(());
    }
    let mut i = 0;
    while i < words.len() && (assignment(&words[i]) || keyword(&words[i])) {
        i += 1;
    }
    while i < words.len() {
        let name = program_name(&words[i]);
        if matches!(name.as_str(), "sudo" | "command" | "env" | "nice" | "nohup" | "exec" | "builtin" | "timeout" | "xargs") {
            let wrapper = name.clone();
            i += 1;
            while i < words.len() && (words[i].starts_with('-') || assignment(&words[i])) {
                if takes_arg(&wrapper, &words[i]) && i + 1 < words.len() {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if wrapper == "timeout" && i < words.len() && !words[i].starts_with('-') {
                i += 1;
            }
            continue;
        }
        break;
    }
    if i >= words.len() {
        return Ok(vec![]);
    }
    let rest = words[i..].to_vec();
    let name = program_name(&rest[0]);
    if matches!(name.as_str(), "bash" | "sh" | "zsh" | "dash") {
        if let Some(at) = rest.iter().position(|w| w.starts_with('-') && !w.starts_with("--") && w.ends_with('c')) {
            if let Some(inner) = rest.get(at + 1) {
                return read_shell_depth(inner, depth + 1, incomplete, Shell::Bash);
            }
        }
    }
    if matches!(name.as_str(), "powershell" | "pwsh") {
        if let Some(at) = rest.iter().position(|w| {
            let f = w.to_ascii_lowercase();
            f == "-command" || f == "-c" || f == "/command"
        }) {
            let inner = rest[at + 1..].join(" ");
            if !inner.is_empty() {
                return read_shell_depth(&inner, depth + 1, incomplete, Shell::PowerShell);
            }
        }
    }
    if name == "wsl" {
        let mut j = 1;
        while j < rest.len() && rest[j].starts_with('-') {
            j += match rest[j].as_str() { "-d" | "--distribution" | "-u" | "--user" | "--cd" | "--shell-type" => 2, _ => 1 };
        }
        if j < rest.len() { return unwrap_words(rest[j..].to_vec(), depth + 1, incomplete, Shell::Bash); }
    }
    if name == "cmd" {
        if let Some(at) = rest.iter().position(|w| {
            let f = w.to_ascii_lowercase();
            f == "/c" || f == "/k"
        }) {
            let inner = rest[at + 1..].join(" ");
            if !inner.is_empty() {
                return read_shell_depth(&inner, depth + 1, incomplete, Shell::Cmd);
            }
        }
    }
    let mut out = vec![rest.clone()];
    if name == "find" {
        let mut j = 1;
        while j < rest.len() {
            if rest[j] == "-exec" || rest[j] == "-execdir" {
                let mut inner = vec![];
                j += 1;
                while j < rest.len() && rest[j] != ";" && rest[j] != "+" && rest[j] != "\\;" {
                    inner.push(rest[j].clone());
                    j += 1;
                }
                if !inner.is_empty() {
                    out.extend(unwrap_words(inner, depth + 1, incomplete, shell)?);
                }
            }
            j += 1;
        }
    }
    Ok(out)
}
fn read_shell_depth(text: &str, depth: u8, incomplete: &mut bool, shell: Shell) -> Result<Vec<Vec<String>>, ()> {
    if depth > 8 {
        return Err(());
    }
    read_shell_at(text, depth, incomplete, shell)
}
fn git_subcommand(command: &[String]) -> Option<(usize, &str)> {
    if command.is_empty() || program_name(&command[0]) != "git" {
        return None;
    }
    let mut i = 1;
    while i < command.len() {
        let w = &command[i];
        if matches!(w.as_str(), "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--config-env") {
            i += 2;
            continue;
        }
        if w.starts_with('-') {
            i += 1;
            continue;
        }
        return Some((i, w.as_str()));
    }
    None
}
fn force_push(command: &[String]) -> bool {
    let Some((at, sub)) = git_subcommand(command) else {
        return false;
    };
    if sub != "push" {
        return false;
    }
    command[at + 1..].iter().any(|w| {
        w == "--force"
            || w.starts_with("--force-with-lease")
            || w == "-f"
            || short_flags(w).contains(&'f')
            || w.starts_with('+') && w.len() > 1
    })
}
fn recursive_flag(words: &[String]) -> bool {
    words.iter().any(|w| {
        let f = w.to_ascii_lowercase();
        f == "--recursive"
            || f == "-r"
            || f == "-R"
            || short_flags(w).iter().any(|c| *c == 'r' || *c == 'R')
            || f == "/s"
            || f == "-recurse"
            || f.starts_with("-recurse:")
    })
}
fn deletes_folder(command: &[String]) -> bool {
    if command.is_empty() {
        return false;
    }
    let name = program_name(&command[0]);
    let rest = &command[1..];
    if name == "find" {
        return rest.iter().any(|w| w == "-delete");
    }
    if matches!(name.as_str(), "rm" | "rmdir" | "remove-item" | "ri" | "rd" | "del" | "erase") {
        return recursive_flag(rest);
    }
    false
}
fn pattern_command(name: &str) -> bool {
    matches!(name, "grep" | "rg" | "sed" | "awk" | "egrep" | "fgrep")
}
fn speaks_only(name: &str) -> bool {
    matches!(name, "echo" | "printf" | "write-output" | "write-host")
}
fn env_args(command: &[String]) -> Vec<&str> {
    if command.is_empty() { return vec![]; }
    let name=program_name(&command[0]);
    if speaks_only(&name) { return vec![]; }
    let mut out=vec![];
    let pattern=pattern_command(&name);
    let (mut need_pattern,mut skip_value,mut file_value,mut redirect)=(pattern,false,false,false);
    for word in &command[1..] {
        let w=word.as_str();
        if skip_value { skip_value=false; continue; }
        if file_value { out.push(w);file_value=false;continue; }
        if matches!(w, ">" | ">>" | "<" | "2>" | "2>>") { redirect=true;continue; }
        if redirect { out.push(w);redirect=false;continue; }
        let (option,value)=w.split_once('=').map_or((w,None),|(o,v)|(o,Some(v)));
        if pattern {
            if matches!(option,"-e"|"--regexp"|"--expression") {
                need_pattern=false;skip_value=value.is_none();continue;
            }
            if matches!(option,"-g"|"--glob"|"--iglob"|"-t"|"--type"|"-T"|"--type-not"|"-A"|"-B"|"-C"|"--context"|"--after-context"|"--before-context"|"-m"|"--max-count"|"--encoding") {
                skip_value=value.is_none();continue;
            }
            if matches!(option,"-f"|"--file"|"--ignore-file") {
                if option!="--ignore-file" { need_pattern=false; }
                if let Some(v)=value { out.push(v); } else { file_value=true; }
                continue;
            }
        }
        if w.starts_with('-') || w.starts_with('/') && w.len()==2 {
            if let Some(v)=value.filter(|v|env_file(v)) { out.push(v); }
            continue;
        }
        if need_pattern { need_pattern=false;continue; }
        out.push(w);
    }
    out
}
fn reads_or_writes_env(command: &[String]) -> bool {
    env_args(command).iter().any(|w| env_file(w))
}
fn redirect_targets(command: &[String]) -> Vec<&str> {
    let mut out = vec![];
    let mut take = false;
    for w in command {
        if matches!(w.as_str(), ">" | ">>" | "2>" | "2>>" | "&>") {
            take = true;
            continue;
        }
        if take {
            out.push(w.as_str());
            take = false;
        }
    }
    out
}
fn write_targets(command: &[String]) -> Vec<&str> {
    if command.is_empty() {
        return vec![];
    }
    let name = program_name(&command[0]);
    let mut out = redirect_targets(command);
    let plains: Vec<&str> = command[1..]
        .iter()
        .map(String::as_str)
        .filter(|w| !w.starts_with('-') && !matches!(*w, ">" | ">>" | "<" | "2>" | "2>>" | "--"))
        .collect();
    if matches!(name.as_str(), "cp" | "copy" | "install") {
        if let Some(last) = plains.last() {
            out.push(*last);
        }
    } else if matches!(name.as_str(), "mv" | "move" | "ren" | "rename") {
        out.extend(plains);
    } else if matches!(
        name.as_str(),
        "rm" | "rmdir" | "tee" | "touch" | "mkdir" | "remove-item" | "set-content" | "add-content"
            | "out-file" | "new-item" | "del" | "erase" | "rd" | "ni" | "ri"
    ) {
        out.extend(plains);
    } else if name == "sed" && command.iter().any(|w| w == "-i" || w.starts_with("-i") || short_flags(w).contains(&'i')) {
        if let Some(last) = plains.last() {
            out.push(*last);
        }
    } else if name == "perl" && command.iter().any(|w| short_flags(w).contains(&'i') || w.starts_with("-i")) {
        if let Some(last) = plains.last() {
            out.push(*last);
        }
    } else if let Some((at, sub)) = git_subcommand(command) {
        if matches!(sub, "checkout" | "restore" | "rm" | "mv") {
            out.extend(
                command[at + 1..]
                    .iter()
                    .map(String::as_str)
                    .filter(|w| !w.starts_with('-') && *w != "--"),
            );
        }
    }
    out
}
fn option_keys(word: &str) -> Vec<String> {
    if word.starts_with("--") {
        return vec![word.to_ascii_lowercase()];
    }
    if word.starts_with('-') && word.len() > 1 {
        return short_flags(word)
            .into_iter()
            .map(|c| format!("-{c}"))
            .collect();
    }
    if word.starts_with('/') && word.len() > 1 && !word[1..].contains('/') {
        return vec![word.to_ascii_lowercase()];
    }
    vec![]
}
fn rule_matches(command: &[String], rule: &[String]) -> bool {
    if command.is_empty() || rule.is_empty() {
        return false;
    }
    if program_name(&command[0]) != program_name(&rule[0]) {
        return false;
    }
    let want_plain: Vec<String> = rule[1..]
        .iter()
        .filter(|w| option_keys(w).is_empty())
        .map(|w| w.to_ascii_lowercase())
        .collect();
    let got_plain: Vec<String> = command[1..]
        .iter()
        .filter(|w| option_keys(w).is_empty() && !matches!(w.as_str(), ">" | ">>" | "<"))
        .map(|w| w.to_ascii_lowercase())
        .collect();
    let mut at = 0;
    for want in &want_plain {
        let Some(found) = got_plain[at..].iter().position(|w| w == want) else {
            return false;
        };
        at += found + 1;
    }
    let mut have = vec![];
    for w in &command[1..] {
        have.extend(option_keys(w));
    }
    rule[1..].iter().all(|w| {
        let keys = option_keys(w);
        keys.is_empty() || keys.iter().all(|k| have.iter().any(|h| h == k))
    })
}
fn path_hit(workspace: &Path, cwd: &Path, rule: &str, given: &str) -> bool {
    let Some(claim) = physical(&workspace.join(rule)).or_else(|| {
        let p = Path::new(rule);
        p.is_absolute().then(|| physical(p)).flatten()
    }) else {
        return false;
    };
    let path = Path::new(given);
    let full = if path.is_absolute() {
        path.to_path_buf()
    } else {
        cwd.join(path)
    };
    physical(&full).is_some_and(|file| covers(&claim, &file))
}
fn held_by(rules: &[Rule], workspace: &Path, cwd: &Path, paths: &[String], reads: &[String], command: Option<&str>) -> Result<Option<String>, ()> {
    held_by_shell(rules,workspace,cwd,paths,reads,command,Shell::Bash)
}
fn held_by_shell(rules: &[Rule], workspace: &Path, cwd: &Path, paths: &[String], reads: &[String], command: Option<&str>, shell: Shell) -> Result<Option<String>, ()> {
    let parsed = match command {
        Some(text) => Some(read_shell_with(text,shell)?),
        None => None,
    };
    for rule in rules {
        if rule.kind == "file" {
            if paths.iter().any(|p| path_hit(workspace, cwd, &rule.text, p)) {
                return Ok(Some(sentence(rule)));
            }
            if let Some(list) = &parsed {
                for command in &list.commands {
                    if write_targets(command)
                        .iter()
                        .any(|w| path_hit(workspace, cwd, &rule.text, w))
                    {
                        return Ok(Some(sentence(rule)));
                    }
                }
            }
        } else if rule.kind == "command" {
            let want = rule_words(&rule.text);
            if parsed
                .as_ref()
                .is_some_and(|list| list.iter().any(|c| rule_matches(c, &want)))
            {
                return Ok(Some(sentence(rule)));
            }
        } else if rule.id == "force-push" {
            if parsed.as_ref().is_some_and(|list| list.iter().any(|c| force_push(c))) {
                return Ok(Some(sentence(rule)));
            }
        } else if rule.id == "delete-folders" {
            if parsed.as_ref().is_some_and(|list| list.iter().any(|c| deletes_folder(c))) {
                return Ok(Some(sentence(rule)));
            }
        } else if rule.id == "env" {
            if paths.iter().chain(reads.iter()).any(|p| env_file(p)) {
                return Ok(Some(sentence(rule)));
            }
            if parsed.as_ref().is_some_and(|list| list.iter().any(|c| reads_or_writes_env(c))) {
                return Ok(Some(sentence(rule)));
            }
        }
    }
    if parsed.as_ref().is_some_and(|p|p.incomplete) { return Err(()); }
    Ok(None)
}
fn held_notice(editor: &Config, message: String) -> Notice {
    notice("held", message, Some(editor), vec![])
}
/// A command that TX itself wants to run. Unlike the hook, a rule that cannot be checked holds it back.
pub(crate) fn holds_own(base: &Path, config: &Config, command: &str) -> Option<String> {
    let shell = if cfg!(windows) { Shell::Cmd } else { Shell::Bash };
    stored(base, &config.workspace, |state| {
        if state.rules.is_empty() { return Ok(None); }
        Ok(match held_by_shell(&state.rules, &config.workspace, config.at(), &[], &[], Some(command), shell) {
            Ok(None) => None,
            Ok(Some(message)) => { remember(state, held_notice(config, message.clone())); Some(message) }
            Err(()) => Some("TX could not check this command fully against your rules.".into()),
        })
    }).unwrap_or_else(|_| Some("TX could not read your rules.".into()))
}
/// Returns no output on every failure. Caller bounds stdin and the hook's wall clock.
pub fn hook(path: &Path, event: &Value) -> Option<Value> {
    let config: Config = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let base = path.parent()?.parent()?;
    if !supervised(base, config.session) {
        return None;
    }
    let paths = edit_paths(event);
    let reads = read_paths(event);
    let command = command_text(event);
    if paths.is_empty() && reads.is_empty() && command.is_none() {
        return None;
    }
    let sessions = match live(base, &config.workspace) {
        Ok(s) => s,
        Err(_) => {
            note_fault(base, &config.workspace, "The rule check could not finish, so TX let the work go on.");
            return None;
        }
    };
    let cwd = event["cwd"]
        .as_str()
        .map(Path::new)
        .filter(|p| p.is_absolute())
        .unwrap_or(config.at());
    let answer = stored(base, &config.workspace, |state| {
        if !state.rules.is_empty() {
            match held_by_shell(
                &state.rules,
                &config.workspace,
                cwd,
                &paths,
                &reads,
                command.as_deref(),
                command_shell(event),
            ) {
                Ok(Some(message)) => {
                    remember(state, held_notice(&config, message.clone()));
                    return Ok(Some(message));
                }
                Ok(None) => {}
                Err(()) => {
                    return Err("This command could not be checked fully. TX let the work go on.".into());
                }
            }
        }
        if paths.is_empty() || !state.enabled.unwrap_or(sessions.len() >= 2) {
            return Ok(None);
        }
        for p in &paths {
            let Some(file) = physical(&cwd.join(p)) else {
                continue;
            };
            let claims = owners(
                base,
                &config.workspace,
                &sessions,
                &file,
                Some(config.session),
            )?;
            if claims.is_empty() {
                continue;
            }
            let n = notice("blocked", file, Some(&config), claims);
            if state.allowed.contains(&n.id) {
                continue;
            }
            let message = n.message.clone();
            remember(state, n);
            return Ok(Some(message));
        }
        Ok(None)
    });
    match answer {
        Ok(Some(message)) => {
            clear_fault(base, &config.workspace);
            Some(if config.provider == "grok" {
                json!({"decision":"deny","reason":message})
            } else {
                json!({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":message}})
            })
        }
        Ok(None) => {
            clear_fault(base, &config.workspace);
            None
        }
        Err(fault) => {
            note_fault(base, &config.workspace, &fault);
            None
        }
    }
}
/// Fail-open bounded CLI entry. No user permissions or file contents enter the notice store.
pub fn hook_input(path: &Path, input: impl Read) -> Option<Value> {
    let mut bytes = vec![];
    input.take(1024 * 1024 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 1024 * 1024 {
        return None;
    }
    hook(path, &serde_json::from_slice(&bytes).ok()?)
}
/// A watcher cannot identify a writer; never describe this as proof that another AI violated a claim.
pub fn changed(base: &Path, workspace: &Path, paths: &[String]) {
    let Ok(workspace) = fs::canonicalize(workspace) else {
        return;
    };
    let Ok(sessions) = live(base, &workspace) else {
        note_fault(base, &workspace, "The rule check could not finish, so TX let the work go on.");
        return;
    };
    let result = stored(base, &workspace, |state| {
        for p in paths.iter().take(100).filter(|p| !p.is_empty()) {
            let Some(file) = physical(&workspace.join(p)) else {
                continue;
            };
            let hits: Vec<String> = state
                .rules
                .iter()
                .filter_map(|rule| {
                    if rule.kind == "file" && path_hit(&workspace, &workspace, &rule.text, p) {
                        Some(rule.text.clone())
                    } else if rule.id == "env" && env_file(p) {
                        Some(".env".into())
                    } else {
                        None
                    }
                })
                .collect();
            for hit in hits {
                remember(state, notice("changed", hit, None, vec![]));
            }
            if !state.enabled.unwrap_or(sessions.len() >= 2) {
                continue;
            }
            let claims = owners(base, &workspace, &sessions, &file, None)?;
            if !claims.is_empty() {
                remember(state, notice("changed", file, None, claims));
            }
        }
        Ok(())
    });
    if result.is_err() {
        note_fault(base, &workspace, "The rule check could not finish, so TX let the work go on.");
    }
}
#[cfg(test)]
#[path = "file_guard_tests.rs"]
mod tests;

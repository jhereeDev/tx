//! The words of a conversation, from the file the CLI keeps itself: what the user wrote and what the AI answered. Thoughts,
//! commands and their output stay out; of those only their number is told. For small screens, where a terminal is hard to read.
use crate::{terminal_bridge as bridge, terminal_usage as usage};
use serde::Serialize;
use serde_json::Value;
use std::{fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::Mutex, time::{Duration, Instant, UNIX_EPOCH}};

const MESSAGES: usize = 80;
const LETTERS: usize = 16_000;
const ALL_LETTERS: usize = 200_000;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Who { You, Ai, /** Another AI, through TX. */ Other, /** Work between two answers. */ Steps }
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Message { pub who: Who, pub text: String, /** Steps of work, or pictures the user gave. */ #[serde(skip_serializing_if = "none")] pub count: usize }
fn none(n: &usize) -> bool { *n == 0 }
#[derive(Clone, Debug, Serialize)]
pub struct Chat { /** Changes with the file. */ pub rev: String, pub messages: Vec<Message> }

/// What was read last, for all devices together. An AI at work changes its file all the time.
static LAST: Mutex<Vec<(PathBuf, Instant, Chat)>> = Mutex::new(vec![]);
const REST: Duration = Duration::from_millis(1800);

/// Where the CLI of this terminal keeps its conversation, when TX knows the format.
pub(crate) fn file(base: &Path, workspace: &Path, id: u64) -> Option<(bool, PathBuf)> {
    if !bridge::owns(id) { return None; }
    let config = bridge::config(base, id).filter(|c| c.workspace == workspace)?;
    let path = match config.provider.as_str() {
        "claude" => bridge::transcript(base, id)?,
        "codex" => usage::log(config.home.as_deref()?, &bridge::conversation(base, id)?)?,
        _ => return None,
    };
    (path.extension().is_some_and(|e| e == "jsonl") && path.is_file()).then_some((config.provider == "codex", path))
}
/// `seen` is the `rev` the page has. The same one gives no messages again.
pub fn read(base: &Path, workspace: &Path, id: u64, seen: &str) -> Option<Chat> {
    let (codex, path) = file(base, workspace, id)?;
    // Held while reading: a second device waits for the same answer and does not read again.
    let mut last = LAST.lock().ok()?;
    let known = last.iter().position(|l| l.0 == path);
    let mut chat = match known.filter(|n| last[*n].1.elapsed() < REST) {
        Some(n) => last[n].2.clone(),
        None => {
            let new = look(&path, codex, known.map(|n| &last[n].2))?;
            if let Some(n) = known { last.remove(n); }
            last.push((path, Instant::now(), new.clone())); if last.len() > 6 { last.remove(0); }
            new
        }
    };
    if chat.rev == seen { chat.messages.clear(); }
    Some(chat)
}
fn look(path: &Path, codex: bool, known: Option<&Chat>) -> Option<Chat> {
    let mut file = fs::File::open(path).ok()?;
    let about = file.metadata().ok()?;
    let rev = format!("{:x}-{:x}", about.len(), about.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis());
    if let Some(same) = known.filter(|k| k.rev == rev) { return Some(same.clone()); }
    let mut messages = vec![];
    // Long work leaves much between two answers, so a short look back may find none.
    for tail in [4 * 1024 * 1024, 24 * 1024 * 1024] {
        let start = about.len().saturating_sub(tail);
        file.seek(SeekFrom::Start(start)).ok()?;
        let mut data = vec![]; (&file).take(tail).read_to_end(&mut data).ok()?;
        messages = parse(&data, codex);
        if start == 0 || messages.iter().filter(|m| m.who != Who::Steps).count() >= 4 { break; }
    }
    Some(Chat { rev, messages })
}
fn parse(data: &[u8], codex: bool) -> Vec<Message> {
    let mut all: Vec<Message> = vec![];
    for line in data.split(|b| *b == b'\n') {
        let Ok(entry) = serde_json::from_slice::<Value>(line) else { continue };
        if codex { of_codex(&entry, &mut all); } else { of_claude(&entry, &mut all); }
    }
    let mut left = ALL_LETTERS;
    let from = all.iter().enumerate().rev().take(MESSAGES).take_while(|(_, m)| { let fits = m.text.len() <= left; left = left.saturating_sub(m.text.len()); fits }).last().map_or(all.len(), |(n, _)| n);
    all.split_off(from)
}
fn step(all: &mut Vec<Message>, name: &Value) {
    let name: String = name.as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(60).collect();
    match all.last_mut() { Some(m) if m.who == Who::Steps => { m.count += 1; m.text = name; } _ => all.push(Message { who: Who::Steps, text: name, count: 1 }) }
}
fn add(all: &mut Vec<Message>, who: Who, text: &str, count: usize) {
    let text = text.trim(); if text.is_empty() && count == 0 { return; }
    let mut short: String = text.chars().take(LETTERS).collect(); if short.len() < text.len() { short.push_str("\n\n…"); }
    all.push(Message { who, text: short, count });
}
fn of_claude(entry: &Value, all: &mut Vec<Message>) {
    // Helpers have conversations of their own, and the CLI writes notes to itself.
    if ["isSidechain", "isMeta", "isCompactSummary", "isVisibleInTranscriptOnly"].iter().any(|k| entry[k] == true) { return; }
    let content = &entry["message"]["content"];
    match entry["type"].as_str() {
        Some("assistant") => for part in content.as_array().into_iter().flatten() {
            match part["type"].as_str() { Some("text") => add(all, Who::Ai, part["text"].as_str().unwrap_or(""), 0), Some("tool_use") => step(all, &part["name"]), _ => {} }
        },
        Some("user") => {
            if entry["origin"]["kind"].as_str().is_some_and(|k| k != "human") { return; }
            let (mut words, mut pictures) = (vec![], 0);
            match content {
                Value::String(text) => words.push(text.as_str()),
                Value::Array(parts) => for part in parts { match part["type"].as_str() { Some("text") => words.extend(part["text"].as_str()), Some("image") => pictures += 1, _ => {} } },
                _ => {}
            }
            if let Some((who, text)) = given(&words.join("\n")) { add(all, who, &text, pictures); } else if pictures > 0 { add(all, Who::You, "", pictures); }
        }
        _ => {}
    }
}
fn of_codex(entry: &Value, all: &mut Vec<Message>) {
    if entry["type"] != "response_item" { return; }
    let item = &entry["payload"];
    match item["type"].as_str() {
        Some("message") => {
            let parts = || item["content"].as_array().into_iter().flatten();
            let words = parts().filter_map(|p| p["text"].as_str());
            match item["role"].as_str() {
                // Only what Codex shows its user. A kind that is not known here stays on the PC.
                Some("assistant") if item["phase"].is_null() || ["commentary", "final_answer"].iter().any(|p| item["phase"] == *p) => add(all, Who::Ai, &words.collect::<Vec<_>>().join("\n"), 0),
                Some("user") => {
                    let pictures = parts().filter(|p| p["type"] == "input_image").count();
                    let words: Vec<_> = words.filter_map(given).collect();
                    let who = if words.iter().any(|w| w.0 == Who::Other) { Who::Other } else { Who::You };
                    add(all, who, &words.into_iter().map(|w| w.1).collect::<Vec<_>>().join("\n"), pictures);
                }
                _ => {}
            }
        }
        Some(kind) if kind.ends_with("_call") => step(all, if item["name"].is_string() { &item["name"] } else { &item["type"] }),
        _ => {}
    }
}
/// What stands in the user's place in the file and is worth showing. The CLIs also put notes for the AI there.
pub(crate) fn given(text: &str) -> Option<(Who, String)> {
    let mut text = text.to_owned();
    while let Some(start) = text.find("<system-reminder>") {
        let end = text[start..].find("</system-reminder>").map_or(text.len(), |n| start + n + "</system-reminder>".len());
        text.replace_range(start..end, "");
    }
    // A paste stands between marks. The words in it are the user's choice.
    while let Some(start) = text.find("<pasted_content").or_else(|| text.find("</pasted_content")) {
        let Some(end) = text[start..].find('>') else { break };
        text.replace_range(start..=start + end, "");
    }
    let text = text.trim();
    if text.is_empty() || text.starts_with("# AGENTS.md") || text.starts_with("[SYSTEM NOTIFICATION") || text.starts_with("Caveat: The messages below") { return None; }
    // Notes such as <environment_context> or <command-name>. A user may also begin with a tag, but not with a closed pair of these.
    if let Some(name) = text.strip_prefix('<').and_then(|t| t.split(['>', ' ', '\n']).next()) {
        if name.contains(['-', '_']) && text.contains(&format!("</{name}>")) { return None; }
    }
    Some((if text.starts_with("[TX]") { Who::Other } else { Who::You }, text.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn lines(all: &[Value]) -> Vec<u8> { all.iter().map(|v| v.to_string() + "\n").collect::<String>().into_bytes() }
    fn said(who: Who, text: &str, count: usize) -> Message { Message { who, text: text.into(), count } }
    fn claude(kind: &str, content: Value) -> Value { json!({"type": kind, "message": {"role": kind, "content": content}}) }
    #[test]
    fn claude_gives_words_and_counts_work_without_showing_it() {
        let mut helper = claude("assistant", json!([{"type": "text", "text": "helper"}])); helper["isSidechain"] = true.into();
        let mut summary = claude("user", json!("long summary")); summary["isCompactSummary"] = true.into();
        let mut note = claude("user", json!("<task-notification>x</task-notification>")); note["origin"] = json!({"kind": "task-notification"});
        let mut own = claude("user", json!([{"type": "text", "text": "Look at <pasted_content id=\"a\">this</pasted_content><system-reminder>secret note</system-reminder>"}, {"type": "image", "source": {"data": "AAAA"}}])); own["origin"] = json!({"kind": "human"});
        let data = lines(&[own, claude("assistant", json!([{"type": "thinking", "thinking": "private"}])), claude("assistant", json!([{"type": "tool_use", "name": "Read", "input": {"file_path": "/secret"}}])),
            claude("user", json!([{"type": "tool_result", "content": "TOKEN=1"}])), claude("assistant", json!([{"type": "tool_use", "name": "Bash", "input": {"command": "cat .env"}}])), helper, summary, note,
            claude("user", json!("<command-name>/clear</command-name>")), claude("assistant", json!([{"type": "text", "text": "Done."}]))]);
        let got = parse(&data, false);
        assert_eq!(got, [said(Who::You, "Look at this", 1), said(Who::Steps, "Bash", 2), said(Who::Ai, "Done.", 0)]);
        let sent = serde_json::to_string(&got).unwrap(); for hidden in ["private", "secret", "TOKEN", ".env", "AAAA", "helper", "summary"] { assert!(!sent.contains(hidden), "{hidden}"); }
    }
    #[test]
    fn codex_gives_words_without_its_notes() {
        let say = |role: &str, text: &str| json!({"type": "response_item", "payload": {"type": "message", "role": role, "content": [{"type": "input_text", "text": text}]}});
        let data = lines(&[say("developer", "rules"), say("user", "# AGENTS.md instructions"), say("user", "<environment_context>x</environment_context>"), say("user", "Fix it"),
            json!({"type": "response_item", "payload": {"type": "custom_tool_call", "name": "exec", "input": "cat .env"}}), json!({"type": "response_item", "payload": {"type": "custom_tool_call_output", "output": "TOKEN=1"}}),
            json!({"type": "response_item", "payload": {"type": "reasoning", "summary": ["private"]}}), json!({"type": "event_msg", "payload": {"type": "agent_message", "message": "twice"}}), say("assistant", "Fixed."), say("user", "[TX] Message 1 of 6 from Claude"), { let mut v = say("assistant", "inner"); v["payload"]["phase"] = "analysis".into(); v }]);
        assert_eq!(parse(&data, true), [said(Who::You, "Fix it", 0), said(Who::Steps, "exec", 1), said(Who::Ai, "Fixed.", 0), said(Who::Other, "[TX] Message 1 of 6 from Claude", 0)]);
    }
    #[test]
    fn a_tag_the_user_writes_stays_and_nothing_grows_without_end() {
        for text in ["<div> is not closed", "<b>bold</b>", "a < b", "<my-tag> what is this?"] { assert_eq!(given(text).unwrap().1, text); }
        assert!(given("<system-reminder>open").is_none()); assert_eq!(given("<pasted_content no end").unwrap().1, "<pasted_content no end");
        let many: Vec<_> = (0..130).map(|n| claude("assistant", json!([{"type": "text", "text": format!("{n}")}]))).collect();
        let got = parse(&lines(&many), false); assert_eq!((got.len(), got[0].text.as_str(), got[79].text.as_str()), (80, "50", "129"));
        let long: Vec<_> = (0..30).map(|_| claude("assistant", json!([{"type": "text", "text": "ä".repeat(20_000)}]))).collect();
        let got = parse(&lines(&long), false); assert!(got.iter().map(|m| m.text.len()).sum::<usize>() <= ALL_LETTERS && got[0].text.ends_with('…') && got.len() > 3);
        assert!(parse(b"{broken\n\xff\xfe\n[]\n", false).is_empty());
    }
    #[test]
    fn only_a_running_terminal_of_this_project_is_read() {
        let base = std::env::temp_dir().join(format!("tx-chat-{}", std::process::id())); let _ = fs::remove_dir_all(&base); let (sessions, ws) = (base.join("s"), base.join("ws")); fs::create_dir_all(&ws).unwrap();
        bridge::attach(&sessions, 73_001, &ws, None, "claude", None, vec![], None, &mut vec![]).unwrap();
        let own = bridge::config(&sessions, 73_001).unwrap().workspace; let chat = base.join("chat.jsonl"); fs::write(&chat, lines(&[claude("user", json!("Hi"))])).unwrap();
        assert!(read(&sessions, &own, 73_001, "").is_none());
        bridge::remember_file(&bridge::session_dir(&sessions, 73_001), "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5", &chat);
        let got = read(&sessions, &own, 73_001, "").unwrap(); assert_eq!(got.messages, [said(Who::You, "Hi", 0)]);
        let again = read(&sessions, &own, 73_001, &got.rev).unwrap(); assert!(again.messages.is_empty() && again.rev == got.rev);
        assert!(read(&sessions, &base, 73_001, "").is_none()); assert!(read(&sessions, &own, 73_002, "").is_none());
        // Within the pause the last answer stands, for every device. Then the new words come.
        fs::write(&chat, lines(&[claude("user", json!("Hi")), claude("assistant", json!([{"type": "text", "text": "Hello"}]))])).unwrap();
        assert_eq!(read(&sessions, &own, 73_001, "").unwrap().rev, got.rev); std::thread::sleep(REST + Duration::from_millis(100));
        let new = read(&sessions, &own, 73_001, &got.rev).unwrap(); assert_eq!(new.messages.len(), 2); assert_ne!(new.rev, got.rev);
        let other = base.join("notes.txt"); fs::write(&other, "x").unwrap(); bridge::remember_file(&bridge::session_dir(&sessions, 73_001), "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5", &other); assert!(read(&sessions, &own, 73_001, "").is_none());
        bridge::release(73_001); assert!(read(&sessions, &own, 73_001, "").is_none()); fs::remove_dir_all(base).unwrap();
    }
    /// By hand, with a conversation of one's own: TX_CHAT_FILE=… cargo test real_file -- --ignored --nocapture. Tells numbers, no words.
    #[test]
    #[ignore]
    fn real_file() {
        let path = std::env::var("TX_CHAT_FILE").unwrap(); let data = fs::read(&path).unwrap(); let from = data.len().saturating_sub(4 * 1024 * 1024); let start = std::time::Instant::now();
        let all = parse(&data[from..], path.contains("rollout-")); let of = |w: Who| all.iter().filter(|m| m.who == w).count();
        println!("you {} ai {} other {} steps {} odd {} in {:?}", of(Who::You), of(Who::Ai), of(Who::Other), of(Who::Steps), all.iter().filter(|m| m.who == Who::You && m.text.starts_with(['<', '['])).count(), start.elapsed());
    }
}

//! What the user keeps to read: saved news and the documents small AIs wrote. One list for each project, on this PC only.
use crate::settings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::Path, time::{SystemTime, UNIX_EPOCH}};

const LINKS: usize = 500;
const DOCUMENTS: usize = 100;
const TEXT: usize = 100_000;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind { Link, Document }
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Entry { id: u64, kind: Kind, title: String, text: String, #[serde(default)] url: String, /** The person or company, or the skill. */ #[serde(default)] from: String, at: u64 }
#[derive(Default, Serialize, Deserialize)]
struct Shelf { next: u64, entries: Vec<Entry> }

fn error(e: impl std::fmt::Display) -> String { e.to_string() }
/// An address that may go to the browser. AIs write these, so nothing but a plain web page passes.
pub fn web(text: &str) -> Result<String, String> {
    let bad = || "TX opens only web addresses.".to_owned();
    if text.len() > 2048 || text.chars().any(|c| c.is_control() || c.is_whitespace()) { return Err(bad()); }
    let url = url::Url::parse(text).map_err(|_| bad())?;
    if !["http", "https"].contains(&url.scheme()) || url.host_str().is_none_or(str::is_empty) || !url.username().is_empty() || url.password().is_some() { return Err(bad()); }
    Ok(url.to_string())
}
/// Opens a page in the user's own browser. No shell reads the address.
pub fn open(text: &str) -> Result<(), String> {
    let url = web(text)?;
    #[cfg(windows)]
    let mut command = { let root = std::env::var_os("SystemRoot").ok_or("Windows was not found.")?; let mut c = std::process::Command::new(Path::new(&root).join("System32").join("rundll32.exe")); c.arg("url.dll,FileProtocolHandler").arg(&url); c };
    #[cfg(not(windows))]
    let mut command = { let mut c = std::process::Command::new("xdg-open"); c.arg(&url); c };
    let mut child = command.spawn().map_err(|_| "The browser could not be opened.".to_owned())?;
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}
pub fn change(base: &Path, project: &str, given: &Value) -> Result<Value, String> {
    use sha2::Digest;
    let place = base.join("library").join(sha2::Sha256::digest(project.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect::<String>());
    fs::create_dir_all(&place).map_err(error)?;
    let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(place.join("lock")).map_err(error)?;
    fs2::FileExt::lock_exclusive(&lock).map_err(error)?;
    let damaged = |e: String| format!("What you saved could not be read, so nothing was changed. The file is in {}. {e}", place.display());
    let before = settings::read_recovery(&place).map_err(damaged)?.text;
    let mut shelf: Shelf = if before.is_empty() { Shelf::default() } else { serde_json::from_str(&before).map_err(|e| damaged(e.to_string()))? };
    let word = |name: &str, most: usize| given[name].as_str().unwrap_or("").trim().chars().take(most).collect::<String>();
    match given["action"].as_str().unwrap_or("view") {
        "view" => return Ok(json!(shelf.entries)),
        "add" => {
            let kind: Kind = serde_json::from_value(given["kind"].clone()).map_err(|_| "Unknown kind.")?;
            let (title, text) = (word("title", 300), word("text", TEXT));
            if title.is_empty() { return Err("It has no title.".into()); }
            let url = if kind == Kind::Link { web(&word("url", 2048))? } else { String::new() };
            if kind == Kind::Link && shelf.entries.iter().any(|e| e.kind == kind && e.url == url && e.title == title) { return Ok(json!(shelf.entries)); }
            let most = if kind == Kind::Link { LINKS } else { DOCUMENTS };
            let full = shelf.entries.iter().filter(|e| e.kind == kind).count() >= most;
            // The user chose each saved story. Documents save themselves, so there the oldest makes room.
            if full && kind == Kind::Link { return Err(format!("You have {LINKS} saved stories. Remove some first.")); }
            if full { if let Some(n) = shelf.entries.iter().position(|e| e.kind == kind) { shelf.entries.remove(n); } }
            shelf.next += 1;
            shelf.entries.push(Entry { id: shelf.next, kind, title, text, url, from: word("from", 200), at: SystemTime::now().duration_since(UNIX_EPOCH).map_err(error)?.as_secs() });
        }
        "remove" => { let id = given["id"].as_u64(); shelf.entries.retain(|e| Some(e.id) != id); }
        _ => return Err("Unknown action.".into()),
    }
    settings::write_recovery(&place, &serde_json::to_string(&shelf).map_err(error)?)?;
    Ok(json!(shelf.entries))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_plain_web_addresses_reach_the_browser() {
        assert_eq!(web("https://x.com/a/status/1?s=2").unwrap(), "https://x.com/a/status/1?s=2");
        assert_eq!(web("https://a.com/\"&calc").unwrap(), "https://a.com/%22&calc");
        for bad in ["file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "ms-settings:", "C:\\Windows\\notepad.exe", "\\\\server\\share", "https://", "https://me:pw@a.com", "https://a.com/ b", "https://a.com\n", "data:text/html,x", "", "-x"] { assert!(web(bad).is_err(), "{bad}"); }
        assert!(web(&format!("https://a.com/{}", "a".repeat(2100))).is_err());
    }
    #[test]
    fn stories_and_documents_stay_with_their_project() {
        let base = std::env::temp_dir().join(format!("tx-library-{}", std::process::id())); let _ = fs::remove_dir_all(&base);
        let story = json!({"action": "add", "kind": "link", "title": "News", "text": "Words", "url": "https://a.com/1", "from": "Theo"});
        assert_eq!(change(&base, "a", &story).unwrap().as_array().unwrap().len(), 1); assert_eq!(change(&base, "a", &story).unwrap().as_array().unwrap().len(), 1);
        let all = change(&base, "a", &json!({"action": "add", "kind": "document", "title": "Guide", "text": "# Guide"})).unwrap(); assert_eq!((all[1]["kind"].as_str(), all[1]["id"].as_u64()), (Some("document"), Some(2)));
        assert_eq!(change(&base, "b", &json!({"action": "view"})).unwrap(), json!([]));
        for bad in [json!({"action": "add", "kind": "link", "title": "x", "url": "file:///x"}), json!({"action": "add", "kind": "link", "title": " ", "url": "https://a.com"}), json!({"action": "add", "kind": "other", "title": "x"}), json!({"action": "x"})] { assert!(change(&base, "a", &bad).is_err()); }
        assert_eq!(change(&base, "a", &json!({"action": "remove", "id": 1})).unwrap().as_array().unwrap().len(), 1);
        for n in 0..DOCUMENTS { change(&base, "a", &json!({"action": "add", "kind": "document", "title": format!("D{n}")})).unwrap(); }
        let all = change(&base, "a", &json!({"action": "view"})).unwrap(); assert_eq!((all.as_array().unwrap().len(), all[0]["title"].as_str()), (DOCUMENTS, Some("D0")));
        fs::remove_dir_all(base).unwrap();
    }
}

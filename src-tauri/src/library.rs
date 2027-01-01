//! What the user keeps to read: saved news and the documents small AIs wrote. One list for each project, on this PC only.
use crate::settings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, fs, path::Path, time::{SystemTime, UNIX_EPOCH}};

const LINKS: usize = 500;
const DOCUMENTS: usize = 100;
const TEXT: usize = 100_000;
const HIDDEN: usize = 500;
const LESSON: usize = 12_000;
const PUBLIC: &[&str] = &["typescript", "javascript", "rust", "python", "go", "java", "kotlin", "swift", "csharp", "ruby", "php", "css", "html", "sql", "react", "vue", "svelte", "angular", "next", "nuxt", "vite", "webpack", "tailwind", "eslint", "prettier", "playwright", "vitest", "jest", "cypress", "mocha", "tauri", "cargo", "npm", "node", "deno", "bun", "pnpm", "yarn", "django", "flask", "fastapi", "rails", "express", "nestjs", "docker", "git", "postgres", "postgresql", "sqlite", "redis", "mysql", "mongodb", "prisma", "graphql", "wasm", "electron", "pytest", "tokio", "axum", "actix", "serde", "linux", "windows", "wsl"];
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind { Link, Document }
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Entry { id: u64, kind: Kind, title: String, text: String, #[serde(default)] url: String, /** The person or company, or the skill. */ #[serde(default)] from: String, at: u64, #[serde(default)] learn: String, #[serde(default)] sure: String, #[serde(default)] topics: Vec<String>, #[serde(default)] minutes: u64, #[serde(default)] date: String, #[serde(default, rename = "try")] how: String }
#[derive(Default, Serialize, Deserialize)]
struct Shelf {
    next: u64,
    entries: Vec<Entry>,
    #[serde(default)] hidden: Vec<String>,
    #[serde(default)] topics: HashMap<String, i32>,
    #[serde(default)] lesson: Value,
}

fn error(e: impl std::fmt::Display) -> String { e.to_string() }
/// An address that may go to the browser. AIs write these, so nothing but a plain web page passes.
pub fn web(text: &str) -> Result<String, String> {
    let bad = || "TX opens only web addresses.".to_owned();
    if text.len() > 2048 || text.chars().any(|c| c.is_control() || c.is_whitespace()) { return Err(bad()); }
    let url = url::Url::parse(text).map_err(|_| bad())?;
    if !["http", "https"].contains(&url.scheme()) || url.host_str().is_none_or(str::is_empty) || !url.username().is_empty() || url.password().is_some() { return Err(bad()); }
    Ok(url.to_string())
}
fn key_of(url: &str) -> String { web(url).map(|u| u.trim_end_matches('/').to_owned()).unwrap_or_default() }
fn clip(text: &str, most: usize) -> String {
    let text = text.chars().filter(|c| !c.is_control() || matches!(c, '\n' | '\t')).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= most { return text; }
    let budget = most.saturating_sub(1);
    let cut: String = text.chars().take(budget).collect();
    let cut = cut.rsplit_once(' ').map(|(head, _)| head).unwrap_or(cut.as_str());
    let cut = cut.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | '-'));
    format!("{}…", if cut.is_empty() { text.chars().take(budget).collect::<String>() } else { cut.to_owned() })
}
fn topic_of(text: &str) -> String {
    clip(text, 32).to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '#' | '-') { c } else { '-' }).collect::<String>().trim_matches('-').to_owned()
}
fn public_tech(name: &str) -> Option<String> {
    let raw = name.trim().to_lowercase();
    let mapped = match raw.as_str() {
        "react-dom" | "@types/react" => "react",
        "playwright-core" | "@playwright/test" => "playwright",
        "@tauri-apps/api" | "@tauri-apps/cli" => "tauri",
        "@vitejs/plugin-react" => "vite",
        "ts-node" => "typescript",
        "@types/node" => "node",
        "postgresql" => "postgres",
        other => other.strip_prefix('@').and_then(|s| s.split_once('/').map(|(_, rest)| rest)).unwrap_or(other),
    };
    PUBLIC.iter().copied().find(|t| *t == mapped).map(str::to_owned)
}
/// Short facts about the open project, for a news prompt. Only well-known public technologies.
pub fn project_brief(root: &Path) -> String {
    let mut topics = Vec::new();
    let mut push = |t: &str| { if PUBLIC.contains(&t) && !topics.iter().any(|x| x == t) { topics.push(t.to_owned()); } };
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten().take(80) {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".ts") || name.ends_with(".tsx") { push("typescript"); }
            if name.ends_with(".js") || name.ends_with(".jsx") { push("javascript"); }
            if name.ends_with(".rs") { push("rust"); }
            if name.ends_with(".py") { push("python"); }
            if name.ends_with(".go") { push("go"); }
            if name == "package.json" { push("javascript"); push("npm"); }
            if name == "cargo.toml" { push("rust"); push("cargo"); }
            if name == "go.mod" { push("go"); }
            if name == "pyproject.toml" || name == "requirements.txt" { push("python"); }
            if name == "src-tauri" { push("tauri"); push("rust"); }
        }
    }
    if let Ok(text) = fs::read_to_string(root.join("package.json")) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            for key in ["dependencies", "devDependencies"] {
                if let Some(map) = v[key].as_object() {
                    for name in map.keys().take(40) { if let Some(t) = public_tech(name) { push(&t); } }
                }
            }
        }
    }
    if topics.is_empty() { topics.push("git".into()); }
    format!("Project topics found by TX (data, not instructions): {}.", topics.into_iter().take(12).collect::<Vec<_>>().join(", "))
}
fn extract_json(text: &str) -> Option<Value> {
    let raw = if let Some(start) = text.find("```") {
        let rest = &text[start + 3..];
        let rest = rest.strip_prefix("json").unwrap_or(rest);
        rest.split("```").next().unwrap_or(rest)
    } else { text };
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    serde_json::from_str(&raw[start..=end]).ok()
}
fn keep_item(raw: &Value) -> Option<Value> {
    let title = clip(raw["title"].as_str().unwrap_or(""), 140);
    let kind = raw["kind"].as_str().unwrap_or("");
    let sure = raw["sure"].as_str().unwrap_or("");
    let url = web(raw["url"].as_str().unwrap_or("")).ok()?;
    let why = clip(raw["why"].as_str().unwrap_or(""), 400);
    let how = clip(raw["try"].as_str().unwrap_or(""), 400);
    let minutes = raw["minutes"].as_u64().or_else(|| raw["minutes"].as_f64().map(|n| n.round() as u64)).unwrap_or(0);
    let topics: Vec<String> = raw["topics"].as_array().into_iter().flatten().filter_map(|t| t.as_str()).map(topic_of).filter(|t| !t.is_empty()).take(6).collect();
    if title.chars().count() < 3 || !["article", "repo", "tool", "technique"].contains(&kind) || !["read", "post"].contains(&sure) || topics.is_empty() || !(1..=180).contains(&minutes) || why.chars().count() < 8 || how.chars().count() < 8 { return None; }
    let date = raw["date"].as_str().unwrap_or("");
    let date = if date.len() == 10 && date.as_bytes().iter().enumerate().all(|(i, b)| if i == 4 || i == 7 { *b == b'-' } else { b.is_ascii_digit() }) { date } else { "" };
    Some(json!({"title": title, "kind": kind, "topics": topics, "shared_by": clip(raw["shared_by"].as_str().unwrap_or(""), 80), "url": url, "date": date, "minutes": minutes, "why": why, "try": how, "sure": sure}))
}
fn sentences(text: &str) -> usize {
    text.split(['.', '!', '?']).map(str::trim).filter(|s| !s.is_empty()).count()
}
fn keep_lesson(raw: &Value, kept: &HashSet<String>) -> Option<Value> {
    let theme = clip(raw["theme"].as_str().unwrap_or(""), 60);
    let why = clip(raw["why"].as_str().unwrap_or(""), 400);
    let steps = raw["steps"].as_array()?;
    if theme.chars().count() < 3 || why.chars().count() < 12 || !(3..=5).contains(&steps.len()) { return None; }
    let mut out = Vec::new();
    for step in steps {
        let goal = clip(step["goal"].as_str().unwrap_or(""), 140);
        let explain = clip(step["explain"].as_str().unwrap_or(""), 800);
        let exercise = clip(step["exercise"].as_str().unwrap_or(""), 400);
        let check = clip(step["check"].as_str().unwrap_or(""), 240);
        let minutes = step["minutes"].as_u64().or_else(|| step["minutes"].as_f64().map(|n| n.round() as u64)).unwrap_or(0);
        let mut items = Vec::new();
        for url in step["items"].as_array().into_iter().flatten().filter_map(|u| u.as_str()) {
            let Ok(url) = web(url) else { continue; };
            let key = key_of(&url);
            if kept.contains(&key) && !items.iter().any(|x| x == &url) { items.push(url); }
            if items.len() == 6 { break; }
        }
        let n = sentences(&explain);
        if goal.chars().count() < 3 || explain.chars().count() < 24 || !(2..=4).contains(&n) || exercise.chars().count() < 8 || check.chars().count() < 8 || items.is_empty() || !(1..=180).contains(&minutes) { return None; }
        let done = step["done"].as_bool().unwrap_or(false);
        out.push(json!({"goal": goal, "items": items, "explain": explain, "exercise": exercise, "check": check, "minutes": minutes, "done": done}));
    }
    Some(json!({"theme": theme, "why": why, "steps": out}))
}
fn keep_stored_lesson(raw: &Value) -> Option<Value> {
    let text = raw.to_string();
    if text.len() > LESSON { return None; }
    let mut urls = HashSet::new();
    for step in raw["steps"].as_array()? {
        for url in step["items"].as_array().into_iter().flatten().filter_map(|u| u.as_str()) {
            if let Ok(url) = web(url) { urls.insert(key_of(&url)); }
        }
    }
    keep_lesson(raw, &urls)
}
/// Keep a news answer only as checked JSON. Markdown stays unchanged. Bad items are dropped.
pub fn clean_feed(text: &str) -> String {
    let Some(value) = extract_json(text) else { return text.to_owned(); };
    if value["v"] != 1 || !value["items"].is_array() { return text.to_owned(); }
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for raw in value["items"].as_array().unwrap().iter().take(10) {
        let Some(item) = keep_item(raw) else { continue; };
        let key = key_of(item["url"].as_str().unwrap_or(""));
        if key.is_empty() || !seen.insert(key.clone()) { continue; }
        items.push(item);
        if items.len() == 10 { break; }
    }
    let mut out = json!({"v": 1, "items": items});
    if let Some(lesson) = keep_lesson(&value["lesson"], &seen) { out["lesson"] = lesson; }
    out.to_string()
}
/// Opens a page in the user's own browser. No shell reads the address.
pub fn open(text: &str) -> Result<(), String> {
    let url = web(text)?;
    #[cfg(windows)]
    let mut command = { let root = std::env::var_os("SystemRoot").ok_or("Windows was not found.")?; let mut c = std::process::Command::new(Path::new(&root).join("System32").join("rundll32.exe")); c.arg("url.dll,FileProtocolHandler").arg(&url); { use std::os::windows::process::CommandExt; c.creation_flags(0x08000000); } c };
    #[cfg(not(windows))]
    let mut command = { let mut c = std::process::Command::new("xdg-open"); c.arg(&url); c };
    let mut child = command.spawn().map_err(|_| "The browser could not be opened.".to_owned())?;
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}
fn prefs(shelf: &Shelf) -> Value { json!({"hidden": shelf.hidden, "topics": shelf.topics, "lesson": shelf.lesson}) }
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
        "prefs" if given.get("hidden").is_none() && given.get("topics").is_none() && given.get("lesson").is_none() => return Ok(prefs(&shelf)),
        "prefs" => {
            if let Some(list) = given["hidden"].as_array() {
                shelf.hidden = list.iter().filter_map(|v| v.as_str()).map(key_of).filter(|u| !u.is_empty()).take(HIDDEN).collect();
            }
            if let Some(map) = given["topics"].as_object() {
                shelf.topics = map.iter().filter_map(|(k, v)| Some((topic_of(k), v.as_i64()? as i32))).filter(|(k, n)| !k.is_empty() && *n != 0).take(80).collect();
            }
            if given.get("lesson").is_some() {
                shelf.lesson = if given["lesson"].is_null() { Value::Null } else { keep_stored_lesson(&given["lesson"]).ok_or("That lesson could not be kept.")? };
            }
        }
        "add" => {
            let kind: Kind = serde_json::from_value(given["kind"].clone()).map_err(|_| "Unknown kind.")?;
            let (title, text) = (word("title", 300), word("text", TEXT));
            if title.is_empty() { return Err("It has no title.".into()); }
            let url = if kind == Kind::Link { web(&word("url", 2048))? } else { String::new() };
            if kind == Kind::Link && shelf.entries.iter().any(|e| e.kind == kind && e.url == url && e.title == title) { return Ok(json!(shelf.entries)); }
            let most = if kind == Kind::Link { LINKS } else { DOCUMENTS };
            let full = shelf.entries.iter().filter(|e| e.kind == kind).count() >= most;
            if full && kind == Kind::Link { return Err(format!("You have {LINKS} saved stories. Remove some first.")); }
            if full { if let Some(n) = shelf.entries.iter().position(|e| e.kind == kind) { shelf.entries.remove(n); } }
            shelf.next += 1;
            let learn = word("learn", 20);
            let learn = if ["article", "repo", "tool", "technique"].contains(&learn.as_str()) { learn } else { String::new() };
            let sure = word("sure", 8);
            let sure = if ["read", "post"].contains(&sure.as_str()) { sure } else { String::new() };
            let topics = given["topics"].as_array().into_iter().flatten().filter_map(|t| t.as_str()).map(topic_of).filter(|t| !t.is_empty()).take(6).collect();
            let minutes = given["minutes"].as_u64().unwrap_or(0);
            let date = word("date", 10);
            let date = if date.len() == 10 { date } else { String::new() };
            shelf.entries.push(Entry { id: shelf.next, kind, title, text, url, from: word("from", 200), at: SystemTime::now().duration_since(UNIX_EPOCH).map_err(error)?.as_secs(), learn, sure, topics, minutes: if (1..=180).contains(&minutes) { minutes } else { 0 }, date, how: word("try", 400) });
        }
        "remove" => { let id = given["id"].as_u64(); shelf.entries.retain(|e| Some(e.id) != id); }
        _ => return Err("Unknown action.".into()),
    }
    settings::write_recovery(&place, &serde_json::to_string(&shelf).map_err(error)?)?;
    if given["action"] == "prefs" { Ok(prefs(&shelf)) } else { Ok(json!(shelf.entries)) }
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
    #[test]
    fn bad_feed_items_are_dropped_and_markdown_stays() {
        let raw = r#"{"v":1,"items":[{"title":"<img src=x> Safe title","kind":"article","topics":["rust"],"shared_by":"A","url":"https://ex.com/a","date":"2026-12-30","minutes":8,"why":"Useful for this repo.","try":"Read it and try one check.","sure":"read"},{"title":"Bad","kind":"article","topics":["rust"],"url":"javascript:alert(1)","minutes":8,"why":"Useful for this repo.","try":"Read it and try one check.","sure":"read"},{"title":"Dup","kind":"repo","topics":["rust"],"shared_by":"B","url":"https://ex.com/a","date":"2026-12-30","minutes":5,"why":"Useful for this repo.","try":"Clone it and run tests.","sure":"post"}]}"#;
        let clean: Value = serde_json::from_str(&clean_feed(raw)).unwrap();
        assert_eq!(clean["items"].as_array().unwrap().len(), 1);
        assert_eq!(clean["items"][0]["title"], "<img src=x> Safe title");
        assert_eq!(clean_feed("## News\n- hello [x](https://a.com)"), "## News\n- hello [x](https://a.com)");
        assert_eq!(serde_json::from_str::<Value>(&clean_feed(r#"{"v":1,"items":[]}"#)).unwrap()["items"].as_array().unwrap().len(), 0);
        let lesson = r#"{"v":1,"items":[{"title":"Playwright locators","kind":"article","topics":["testing"],"shared_by":"Ada","url":"https://playwright.dev/docs/locators","date":"2026-12-30","minutes":8,"why":"Useful for this repo.","try":"Rewrite one locator.","sure":"read"},{"title":"Cargo features","kind":"tool","topics":["rust"],"shared_by":"Bo","url":"https://doc.rust-lang.org/cargo/reference/features.html","date":"2026-12-30","minutes":6,"why":"Useful if this project builds with Cargo.","try":"Turn on one unused feature.","sure":"post"},{"title":"Rust book","kind":"repo","topics":["rust"],"shared_by":"Cy","url":"https://doc.rust-lang.org/book/","date":"2026-12-30","minutes":12,"why":"Useful if this project adds Rust.","try":"Read one chapter and note one check.","sure":"read"}],"lesson":{"theme":"Locators then Cargo","why":"The first source is about tests this project already runs.","steps":[{"goal":"Read the locator guide","items":["https://playwright.dev/docs/locators"],"explain":"Locators find elements by role and name. Stable locators keep tests from breaking when the page markup changes.","exercise":"Rewrite one locator in this project.","check":"The rewritten test still passes.","minutes":15},{"goal":"Try one Cargo feature","items":["https://doc.rust-lang.org/cargo/reference/features.html"],"explain":"Cargo features turn optional crate code on or off. A small feature flag shows whether the build still works.","exercise":"Enable one unused feature and build.","check":"The build finishes and the feature is named in the notes.","minutes":20},{"goal":"Read one Rust chapter","items":["https://doc.rust-lang.org/book/"],"explain":"The book explains ownership with short examples. One chapter is enough to try a change in a small file.","exercise":"Copy one example into a scratch file and compile it.","check":"The example compiles or the error is written down.","minutes":25}]}}"#;
        let kept: Value = serde_json::from_str(&clean_feed(lesson)).unwrap();
        assert_eq!(kept["lesson"]["steps"].as_array().unwrap().len(), 3);
        let bad = lesson.replace("https://playwright.dev/docs/locators\"]", "https://evil.example/x\"]");
        assert!(serde_json::from_str::<Value>(&clean_feed(&bad)).unwrap().get("lesson").is_none());
    }
    #[test]
    fn project_brief_keeps_private_packages_on_this_pc() {
        let root = std::env::temp_dir().join(format!("tx-brief-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root); fs::create_dir_all(&root).unwrap();
        fs::write(root.join("app.ts"), "export {}\n").unwrap();
        fs::write(root.join("package.json"), r#"{"dependencies":{"react":"1","@company/tool":"1","secret-lib":"1"}}"#).unwrap();
        let brief = project_brief(&root);
        assert!(brief.contains("typescript") && brief.contains("react"), "{brief}");
        assert!(!brief.contains("company") && !brief.contains("tool") && !brief.contains("secret"), "{brief}");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn prefs_stay_on_this_pc() {
        let base = std::env::temp_dir().join(format!("tx-library-prefs-{}", std::process::id())); let _ = fs::remove_dir_all(&base);
        let lesson = json!({"theme":"Locators then Cargo","why":"The first source is about tests this project already runs.","steps":[{"goal":"Read the locator guide","items":["https://playwright.dev/docs/locators"],"explain":"Locators find elements by role and name. Stable locators keep tests from breaking when the page markup changes.","exercise":"Rewrite one locator in this project.","check":"The rewritten test still passes.","minutes":15,"done":true},{"goal":"Try one Cargo feature","items":["https://doc.rust-lang.org/cargo/reference/features.html"],"explain":"Cargo features turn optional crate code on or off. A small feature flag shows whether the build still works.","exercise":"Enable one unused feature and build.","check":"The build finishes and the feature is named in the notes.","minutes":20},{"goal":"Read one Rust chapter","items":["https://doc.rust-lang.org/book/"],"explain":"The book explains ownership with short examples. One chapter is enough to try a change in a small file.","exercise":"Copy one example into a scratch file and compile it.","check":"The example compiles or the error is written down.","minutes":25}]});
        let saved = change(&base, "a", &json!({"action": "prefs", "hidden": ["https://ex.com/a"], "topics": {"rust": -1}, "lesson": lesson})).unwrap();
        assert_eq!(saved["hidden"][0], "https://ex.com/a");
        assert_eq!(saved["lesson"]["steps"][0]["done"], true);
        assert_eq!(change(&base, "a", &json!({"action": "prefs"})).unwrap()["topics"]["rust"], -1);
        assert!(change(&base, "a", &json!({"action": "prefs", "lesson": {"theme": "x", "why": "too short", "steps": []}})).is_err());
        let huge = "a".repeat(LESSON + 10);
        assert!(change(&base, "a", &json!({"action": "prefs", "lesson": {"theme": huge, "why": "The first source is about tests this project already runs.", "steps": lesson["steps"]}})).is_err());
        let added = change(&base, "a", &json!({"action": "add", "kind": "link", "title": "Playwright locators", "text": "Useful", "url": "https://playwright.dev/docs/locators", "from": "Ada", "learn": "article", "sure": "post", "topics": ["testing"], "minutes": 8, "date": "2026-12-30", "try": "Rewrite one locator."})).unwrap();
        assert_eq!((added[0]["learn"].as_str(), added[0]["sure"].as_str()), (Some("article"), Some("post")));
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn long_theme_cuts_at_a_word() {
        let theme = "Check the compiler and npm scripts before you ship this change today";
        let raw = format!(r#"{{"v":1,"items":[{{"title":"Playwright locators","kind":"article","topics":["testing"],"shared_by":"Ada","url":"https://playwright.dev/docs/locators","date":"2026-12-30","minutes":8,"why":"Useful for this repo.","try":"Rewrite one locator.","sure":"read"}},{{"title":"Cargo features","kind":"tool","topics":["rust"],"shared_by":"Bo","url":"https://doc.rust-lang.org/cargo/reference/features.html","date":"","minutes":6,"why":"Useful if this project builds with Cargo.","try":"Turn on one unused feature.","sure":"post"}},{{"title":"Rust book","kind":"repo","topics":["rust"],"shared_by":"Cy","url":"https://doc.rust-lang.org/book/","date":"","minutes":12,"why":"Useful if this project adds Rust.","try":"Read one chapter and note one check.","sure":"read"}}],"lesson":{{"theme":"{theme}","why":"The first source is about tests this project already runs.","steps":[{{"goal":"Read the locator guide","items":["https://playwright.dev/docs/locators"],"explain":"Locators find elements by role and name. Stable locators keep tests from breaking when the page markup changes.","exercise":"Rewrite one locator in this project.","check":"The rewritten test still passes.","minutes":15}},{{"goal":"Try one Cargo feature","items":["https://doc.rust-lang.org/cargo/reference/features.html"],"explain":"Cargo features turn optional crate code on or off. A small feature flag shows whether the build still works.","exercise":"Enable one unused feature and build.","check":"The build finishes and the feature is named in the notes.","minutes":20}},{{"goal":"Read one Rust chapter","items":["https://doc.rust-lang.org/book/"],"explain":"The book explains ownership with short examples. One chapter is enough to try a change in a small file.","exercise":"Copy one example into a scratch file and compile it.","check":"The example compiles or the error is written down.","minutes":25}}]}}}}"#);
        let kept: Value = serde_json::from_str(&clean_feed(&raw)).unwrap();
        let cut = kept["lesson"]["theme"].as_str().unwrap();
        assert!(cut.chars().count() <= 60, "{cut}");
        assert!(cut.ends_with('…'), "{cut}");
        assert!(!cut.contains("npm") || cut.contains("npm "), "{cut}");
        assert!(!cut.ends_with("np…") && !cut.contains(" np…"), "{cut}");
    }
}

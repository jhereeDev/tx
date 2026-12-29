//! How much of a subscription each AI terminal has used, as its own CLI reports it. TX asks no server and reads no login.
//!
//! Claude hands the numbers to a status line command after each answer; TX's prints nothing. Codex writes them to
//! the conversation's own log. So a reading is only as new as the last answer in that terminal.
use crate::terminal_bridge::{self as bridge, Config};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::Mutex};

/// One limit and when the CLI got its number. `extra`: work goes on past 100, on bought credits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Window { pub minutes: u64, pub used: f64, pub resets: u64, pub at: u64, #[serde(default)] pub extra: bool }
/// The CLI said the limit is reached. `named`: the length of the window it blamed. `before`: this terminal's numbers then.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Refusal { pub at: u64, pub named: Option<u64>, pub before: Vec<Window> }
/// What one terminal knows. `cut`: its last task ended in the refusal, and nothing was started since.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading { pub windows: Vec<Window>, pub refusal: Option<Refusal>, pub cut: bool }
/// Clocks differ a little, and a request right at the reset can still be refused.
const GRACE: u64 = 30;
const TAIL: u64 = 1024 * 1024;
/// A refusal is only tied to a window that was nearly full.
const NEAR: f64 = 80.0;

impl Refusal {
    /// The window that was full. What one window has used only grows, so the highest number is the latest.
    fn blamed<'a>(&self, all: &[&'a Window]) -> Option<&'a Window> {
        all.iter().filter(|w| w.at <= self.at && w.resets > self.at && if let Some(m) = self.named { w.minutes == m } else { w.used >= NEAR })
            .max_by(|a, b| a.used.total_cmp(&b.used)).copied()
    }
}
fn windows<'a>(readings: &[&'a Reading]) -> Vec<&'a Window> { readings.iter().flat_map(|r| r.windows.iter().chain(r.refusal.iter().flat_map(|f| &f.before))).collect() }
/// The newest numbers of one subscription, and until when it is used up, from everything its terminals know.
fn together(readings: &[&Reading], now: u64) -> (Vec<Window>, Option<u64>) {
    let all = windows(readings);
    let latest = all.iter().map(|w| w.at).max();
    let mut lengths: Vec<u64> = all.iter().map(|w| w.minutes).collect();
    lengths.sort();
    lengths.dedup();
    // Each limit by itself: a report that leaves one out says nothing about it.
    let mut newest: Vec<Window> = lengths.iter().filter_map(|m| all.iter().filter(|w| w.minutes == *m).max_by_key(|w| (w.at, w.resets)).map(|w| (*w).clone())).collect();
    for w in &mut newest {
        // An answer that began earlier can end later, with a slightly older number.
        let shown = w.used;
        w.used = all.iter().filter(|o| o.minutes == w.minutes && o.resets.abs_diff(w.resets) <= 60 && o.used - shown <= 5.0).map(|o| o.used).fold(shown, f64::max);
    }
    let mut until = newest.iter().filter(|w| w.used >= 100.0 && !w.extra).map(|w| w.resets).max();
    for refusal in readings.iter().filter_map(|r| r.refusal.as_ref()) {
        let Some(blamed) = refusal.blamed(&all) else { continue };
        // Only numbers from later that show more room end it early. A slow answer from before does not.
        let lifted = all.iter().any(|w| w.at > refusal.at && w.minutes == blamed.minutes && (w.resets > blamed.resets + 60 || w.used < blamed.used - 5.0));
        if !lifted { until = until.max(Some(blamed.resets)); }
    }
    newest.retain(|w| w.resets > now || Some(w.at) == latest);
    (newest, until.filter(|u| now < u + GRACE))
}
/// `new` over what was known. An equal number keeps its older time, because repeating it is not news.
fn merge(known: &[Window], new: Vec<Window>, now: u64) -> Vec<Window> {
    let mut all: Vec<Window> = new.into_iter().map(|w| known.iter().find(|k| (k.minutes, k.used, k.resets) == (w.minutes, w.used, w.resets)).cloned().unwrap_or(w)).collect();
    let rest: Vec<_> = known.iter().filter(|k| k.resets > now && all.iter().all(|w| w.minutes != k.minutes)).cloned().collect();
    all.extend(rest);
    all.sort_by_key(|w| w.minutes);
    all
}

/// Claude's status line and failure hook.
pub fn record(directory: &Path, input: impl Read, now: u64) -> Option<()> {
    let mut text = String::new();
    input.take(TAIL).read_to_string(&mut text).ok()?;
    let given: Value = serde_json::from_str(&text).ok()?;
    let known: Vec<Window> = saved(directory, "usage").unwrap_or_default();
    let (name, value) = if given["hook_event_name"] == "StopFailure" {
        // Here this field is the error itself, not Claude's answer. Too many requests in a moment is the same error,
        // and so are limits of one model or of fast mode, which do not stop the subscription.
        let said = given["last_assistant_message"].as_str()?.replace('’', "'").to_lowercase();
        let limit = said.strip_prefix("you've hit your ")?;
        let named = [("5-hour limit", Some(300)), ("session limit", Some(300)), ("weekly limit", Some(10080)), ("usage limit", None), ("limit", None)].iter().find(|(name, _)| limit.starts_with(name))?.1;
        if given["error"] != "rate_limit" { return None; }
        ("refused", json!({"conversation": given["session_id"], "refusal": Refusal { at: now, named, before: known }}))
    } else {
        let windows: Vec<_> = [("five_hour", 300), ("seven_day", 10080)].iter().filter_map(|(name, minutes)| {
            let w = &given["rate_limits"][name];
            Some(Window { minutes: *minutes, used: w["used_percentage"].as_f64()?, resets: w["resets_at"].as_u64()?, at: now, extra: false })
        }).collect();
        // Claude repeats old numbers when anything on its screen changes.
        let merged = merge(&known, windows, now);
        if merged.is_empty() || merged == known { return None; }
        ("usage", json!(merged))
    };
    let new = directory.join(format!("{name}.{}", std::process::id()));
    fs::write(&new, value.to_string()).ok()?;
    fs::rename(new, directory.join(format!("{name}.json"))).ok()
}
fn saved<T: serde::de::DeserializeOwned>(directory: &Path, name: &str) -> Option<T> { serde_json::from_slice(&fs::read(directory.join(format!("{name}.json"))).ok()?).ok() }
fn claude(directory: &Path, conversation: Option<&str>) -> Reading {
    #[derive(Deserialize)]
    struct Refused { conversation: Option<String>, refusal: Refusal }
    let refused: Option<Refused> = saved(directory, "refused");
    let cut = refused.as_ref().is_some_and(|r| conversation.is_some() && r.conversation.as_deref() == conversation);
    Reading { windows: saved(directory, "usage").unwrap_or_default(), refusal: refused.map(|r| r.refusal), cut }
}

/// Add what the newest part of a Codex log says to what is known from before.
fn codex(text: &str, known: &Reading) -> Reading {
    let mut numbers: Vec<Window> = vec![];
    let mut refusal: Option<Refusal> = None;
    let mut cut = None;
    for line in text.lines().rev() {
        // Most of a log is not about this. Only whole records count, not text that quotes them.
        if !["token_count", "task_started", "task_complete", "turn_aborted"].iter().any(|t| line.contains(t)) { continue; }
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value["type"] != "event_msg" { continue; }
        let Some(at) = value["timestamp"].as_str().and_then(seconds) else { continue };
        let payload = &value["payload"];
        match payload["type"].as_str() {
            Some("task_started" | "turn_aborted") => { cut.get_or_insert(false); }
            Some("task_complete") => {
                let refused = payload["error"]["codex_error_info"] == "usage_limit_exceeded";
                cut.get_or_insert(refused);
                if refused && refusal.is_none() { refusal = Some(Refusal { at, named: None, before: vec![] }); }
            }
            Some("token_count") => {
                let limits = &payload["rate_limits"];
                // At the limit Codex logs a record without numbers.
                let extra = limits["credits"]["has_credits"] == true || limits["credits"]["unlimited"] == true;
                let found: Vec<_> = ["primary", "secondary"].iter().filter_map(|name| {
                    let w = &limits[name];
                    Some(Window { minutes: w["window_minutes"].as_u64()?, used: w["used_percent"].as_f64()?, resets: w["resets_at"].as_u64()?, at, extra })
                }).collect();
                if found.is_empty() { continue; }
                if let Some(r) = refusal.as_mut().filter(|r| r.before.is_empty()) { r.before = found.clone(); }
                if numbers.is_empty() { numbers = found; }
                if refusal.is_some() { break; }
            }
            _ => {}
        }
    }
    if let Some(r) = refusal.as_mut().filter(|r| r.before.is_empty()) {
        r.before = known.refusal.as_ref().filter(|k| k.at == r.at).map_or_else(|| known.windows.iter().filter(|w| w.at <= r.at).cloned().collect(), |k| k.before.clone());
    }
    let at = numbers.first().map_or(0, |w| w.at);
    let windows = if numbers.is_empty() { known.windows.clone() } else { merge(&known.windows, numbers, at) };
    Reading { windows, refusal: refusal.or_else(|| known.refusal.clone()), cut: cut.unwrap_or(known.cut) }
}
struct Log { path: PathBuf, seen: Option<(u64, std::time::SystemTime)>, reading: Reading }
/// By runtime folder and conversation: a copied folder has the same conversations.
static LOGS: Mutex<Option<HashMap<(PathBuf, String), Log>>> = Mutex::new(None);
/// The log of a known conversation. Its id starts with the time it began, and its folder is that day.
fn log(home: &Path, id: &str) -> Option<PathBuf> {
    let began = u64::from_str_radix(&id.replace('-', "")[..12], 16).ok()? / 86_400_000;
    // Codex uses the local date, which can be one day off.
    [began, began + 1, began.checked_sub(1)?].iter().find_map(|day| {
        let (year, month, day) = date(*day);
        fs::read_dir(home.join("sessions").join(format!("{year:04}")).join(format!("{month:02}")).join(format!("{day:02}"))).ok()?.flatten()
            .map(|e| e.path()).find(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(&format!("-{id}.jsonl"))))
    })
}
/// Seconds since 1970 of a time such as 2026-12-22T13:29:15.194Z.
fn seconds(text: &str) -> Option<u64> {
    let n = |from: usize, to: usize| text.get(from..to)?.parse::<u64>().ok();
    if !text.ends_with('Z') { return None; }
    let (year, month, day) = (n(0, 4)?, n(5, 7)?, n(8, 10)?);
    let y = if month <= 2 { year.checked_sub(1)? } else { year };
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day.checked_sub(1)?;
    let days = (y * 365 + y / 4 - y / 100 + y / 400 + doy).checked_sub(719_468)?;
    Some(days * 86_400 + n(11, 13)? * 3600 + n(14, 16)? * 60 + n(17, 19)?)
}
/// Year, month and day of a day number since 1970 (Howard Hinnant's civil_from_days).
fn date(day: u64) -> (u64, u64, u64) {
    let z = day + 719_468;
    let (era, doe) = (z / 146_097, z % 146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + u64::from(month <= 2), month, doy - (153 * mp + 2) / 5 + 1)
}
fn codex_log(home: &Path, id: &str) -> Option<Reading> {
    let mut logs = LOGS.lock().ok()?;
    let logs = logs.get_or_insert_with(HashMap::new);
    let key = (home.to_path_buf(), id.to_owned());
    if !logs.contains_key(&key) { logs.insert(key.clone(), Log { path: log(home, id)?, seen: None, reading: Reading::default() }); }
    let entry = logs.get_mut(&key)?;
    let mut file = fs::File::open(&entry.path).ok()?;
    let data = file.metadata().ok()?;
    let (size, seen) = (data.len(), Some((data.len(), data.modified().ok()?)));
    if seen != entry.seen {
        file.seek(SeekFrom::Start(size.saturating_sub(TAIL))).ok()?;
        let mut bytes = vec![];
        file.take(TAIL).read_to_end(&mut bytes).ok()?;
        entry.reading = codex(&String::from_utf8_lossy(&bytes), &entry.reading);
        entry.seen = seen;
    }
    Some(entry.reading.clone())
}
fn read(base: &Path, id: u64, config: &Config) -> Option<Reading> {
    let conversation = bridge::conversation(base, id);
    match config.provider.as_str() {
        "claude" => Some(claude(&bridge::session_dir(base, id), conversation.as_deref())),
        "codex" => codex_log(config.home.as_ref()?, &conversation?),
        _ => None,
    }
}
/// Whether this Codex conversation still stands where the limit cut it off.
pub fn still_cut(home: &Path, conversation: &str) -> bool { codex_log(home, conversation).is_some_and(|r| r.cut) }
/// `login` names the subscription. `until`: used up until then. `cut`: this terminal's own last task ended at the limit
/// that resets then.
pub struct Known { pub id: u64, pub login: String, pub windows: Vec<Window>, pub until: Option<u64>, pub cut: Option<u64> }
/// Terminals with the same runtime folder share a subscription, so they share what is known about it.
pub fn known(base: &Path, sessions: &[(u64, Config)], now: u64) -> Vec<Known> {
    let mut groups: HashMap<String, Vec<(u64, Reading)>> = HashMap::new();
    for (id, config) in sessions {
        let Some(home) = &config.home else { continue };
        let key = format!("{}|{}", config.provider, fs::canonicalize(home).unwrap_or_else(|_| home.clone()).display());
        groups.entry(key).or_default().push((*id, read(base, *id, config).unwrap_or_default()));
    }
    groups.into_iter().flat_map(|(login, all)| {
        let readings: Vec<_> = all.iter().map(|r| &r.1).collect();
        let (windows, until) = together(&readings, now);
        let seen = self::windows(&readings);
        if windows.is_empty() { return vec![]; }
        all.iter().map(|(id, r)| Known { id: *id, login: login.clone(), windows: windows.clone(), until, cut: r.refusal.as_ref().filter(|_| r.cut).and_then(|f| f.blamed(&seen)).map(|w| w.resets) }).collect()
    }).collect()
}
/// For the window: what is known about each of its AI terminals.
pub fn view(base: &Path, workspace: &Path, ids: &[u64], now: u64) -> Result<Value, String> {
    let workspace = fs::canonicalize(workspace).map_err(|e| e.to_string())?;
    let sessions: Vec<_> = ids.iter().take(16).filter(|id| bridge::owns(**id)).filter_map(|id| Some((*id, bridge::config(base, *id).filter(|c| c.workspace == workspace)?))).collect();
    let mut all = known(base, &sessions, now);
    all.sort_by_key(|k| ids.iter().position(|id| *id == k.id));
    Ok(all.into_iter().map(|k| json!({"id": k.id, "login": k.login, "at": k.windows.iter().map(|w| w.at).max(), "windows": k.windows, "until": k.until, "cut": k.cut})).collect())
}
/// Claude shows one status line. Somebody who made their own keeps it, and TX then has no numbers.
pub fn has_status_line(workspace: &Path, home: Option<&Path>) -> bool {
    let set = |p: PathBuf| fs::read(p).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).is_some_and(|v| !v["statusLine"].is_null());
    home.is_some_and(|h| set(h.join("settings.json"))) || ["settings.json", "settings.local.json"].iter().any(|n| set(workspace.join(".claude").join(n)))
}
/// `None` when the path cannot be written safely for the shell. TX then has no numbers for Claude.
pub fn status_line(command: &str, session: &str) -> Option<Value> {
    let plain = |t: &str| t.chars().all(|c| c.is_ascii_alphanumeric() || "/:._-~".contains(c));
    #[cfg(not(windows))]
    let line = {
        let quoted = |t: &str| if plain(t) { t.to_owned() } else { format!("'{}'", t.replace('\'', r"'\''")) };
        format!("{} --ax-usage {}", quoted(command), quoted(session))
    };
    // Claude uses Git Bash, or PowerShell without it. Both take a program without quotes and text in single quotes,
    // but PowerShell does not run a quoted program. A folder with spaces usually has a short name without them.
    #[cfg(windows)]
    let line = {
        let program = [Some(command.to_owned()), short(command)].into_iter().flatten().map(|p| p.replace('\\', "/")).find(|p| plain(p))?;
        if session.contains('\'') { return None; }
        format!("{program} --ax-usage '{}'", session.replace('\\', "/"))
    };
    Some(json!({"type": "command", "command": line}))
}
#[cfg(windows)]
fn short(path: &str) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().chain([0]).collect();
    let mut out = [0u16; 1024];
    let length = unsafe { windows_sys::Win32::Storage::FileSystem::GetShortPathNameW(wide.as_ptr(), out.as_mut_ptr(), out.len() as u32) } as usize;
    (length > 0 && length < out.len()).then(|| String::from_utf16_lossy(&out[..length]))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn w(at: u64, minutes: u64, used: f64, resets: u64) -> Window { Window { minutes, used, resets, at, extra: false } }
    fn r(windows: Vec<Window>, refused: Option<u64>) -> Reading { Reading { refusal: refused.map(|at| Refusal { at, named: None, before: windows.clone() }), windows, cut: refused.is_some() } }
    fn until(all: &[&Reading], now: u64) -> Option<u64> { together(all, now).1 }
    #[test]
    fn a_limit_lasts_until_the_window_that_is_full_resets() {
        let near = || vec![w(400, 300, 99.0, 20_000), w(400, 10080, 40.0, 90_000)];
        assert_eq!(until(&[&r(near(), None)], 500), None);
        assert_eq!(until(&[&r(near(), Some(450))], 500), Some(20_000));
        assert_eq!(until(&[&r(near(), Some(450))], 20_029), Some(20_000));
        assert_eq!(until(&[&r(near(), Some(450))], 20_030), None);
        assert_eq!(until(&[&r(vec![w(1, 300, 100.0, 20_000), w(1, 10080, 100.0, 90_000)], None)], 500), Some(90_000));
        // Bought credits go on past 100.
        let paid = Window { extra: true, ..w(1, 300, 100.0, 20_000) };
        assert_eq!(until(&[&r(vec![paid], None)], 500), None);
        // Nothing near its limit: the reset time is unknown, so nothing is claimed.
        assert_eq!(until(&[&r(vec![w(1, 10080, 40.0, 90_000)], Some(450))], 500), None);
        // After the reset the old refusal does not block the weekly window.
        let mut later = r(near(), Some(450));
        later.windows = vec![w(21_000, 300, 3.0, 39_000), w(21_000, 10080, 85.0, 90_000)];
        assert_eq!(until(&[&later], 21_010), None);
        assert_eq!(together(&[], 1), (vec![], None));
    }
    #[test]
    fn another_terminal_does_not_end_a_limit_by_repeating_older_numbers() {
        let refused = r(vec![w(400, 300, 97.0, 20_000)], Some(450));
        let old = r(vec![w(100, 300, 60.0, 20_000)], None);
        let slow = r(vec![w(455, 300, 96.0, 20_001)], None);
        for all in [vec![&refused, &old], vec![&old, &refused], vec![&refused, &slow, &old]] { assert_eq!(until(&all, 500), Some(20_000)); }
        // More room, or a new window: it was lifted early.
        assert_eq!(until(&[&refused, &r(vec![w(460, 300, 2.0, 20_000)], None)], 500), None);
        assert_eq!(until(&[&refused, &r(vec![w(460, 300, 95.0, 38_000)], None)], 500), None);
        // Refused at once with numbers from last week: another terminal knows the window.
        let stale = r(vec![w(10, 300, 90.0, 300)], Some(450));
        assert_eq!(until(&[&stale, &r(vec![w(440, 300, 98.0, 20_000)], None)], 500), Some(20_000));
        // A later report about the week only says nothing about the five hours, here or in another terminal.
        let full = r(vec![w(400, 300, 100.0, 20_000), w(400, 10080, 40.0, 90_000)], None);
        let (seen, limit) = together(&[&full, &r(vec![w(480, 10080, 41.0, 90_000)], None)], 500);
        assert_eq!((seen.len(), limit), (2, Some(20_000)));
    }
    #[test]
    fn codex_logs_are_read_as_codex_writes_them() {
        let event = |second: u32, payload: &str| format!(r#"{{"timestamp":"1970-01-01T00:00:{second:02}.194Z","type":"event_msg","payload":{payload}}}"#);
        let count = |second, limits: &str| event(second, &format!(r#"{{"type":"token_count","info":null,"rate_limits":{limits}}}"#));
        let full = count(1, r#"{"primary":{"used_percent":97.0,"window_minutes":300,"resets_at":1000},"secondary":{"used_percent":30.0,"window_minutes":10080,"resets_at":9000}}"#);
        // As recorded by Codex 0.179.0 at a real limit: no numbers, then the error.
        let empty = count(2, r#"{"limit_id":"premium","primary":null,"secondary":null}"#);
        let stop = event(3, r#"{"type":"task_complete","error":{"message":"hit","codex_error_info":"usage_limit_exceeded"}}"#);
        let start = event(4, r#"{"type":"task_started"}"#);
        // Text that only mentions the words, such as a file Codex read, counts for nothing.
        let quoted = r#"{"timestamp":"1970-01-01T00:00:09.000Z","type":"response_item","payload":{"type":"task_complete","error":{"codex_error_info":"usage_limit_exceeded"}}}"#;
        let read = |lines: &[&str]| codex(&lines.join("\n"), &Reading::default());
        let plain = read(&["{cut", &full, quoted]);
        assert!(plain.windows[0].at == 1 && plain.refusal.is_none() && !plain.cut);
        let stopped = read(&[&full, &empty, &stop, quoted]);
        assert!(stopped.cut && until(&[&stopped], 500) == Some(1000));
        // Something was started since, so there is nothing to continue. The limit itself still holds.
        let moved = read(&[&full, &empty, &stop, &start]);
        assert!(!moved.cut && until(&[&moved], 500) == Some(1000));
        // The numbers can be further back than the part that was read.
        assert_eq!(codex(&[empty.as_str(), &stop].join("\n"), &plain), stopped);
        assert_eq!(codex(quoted, &stopped), stopped);
        assert_eq!(date(20_815), (2026, 12, 28));
        assert_eq!(seconds("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(seconds("2026-12-28T00:00:07.5Z"), Some(20_815 * 86_400 + 7));
        assert_eq!(seconds("2024-02-29T00:00:00Z"), Some(19_782 * 86_400));
        // The same conversation in two folders is two logs.
        let base = std::env::temp_dir().join(format!("ax-usage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let id = "01a29db6-090d-7260-a374-f9a16c44b44a";
        let write = |home: &str, text: String| {
            let day = base.join(home).join("sessions/2026/12/22");
            fs::create_dir_all(&day).unwrap();
            fs::write(day.join(format!("rollout-2026-12-22T20-24-42-{id}.jsonl")), text).unwrap();
        };
        write("a", full.clone());
        write("b", empty.clone());
        assert!(codex_log(&base.join("a"), id).unwrap().windows.len() == 2 && codex_log(&base.join("b"), id).unwrap().windows.is_empty());
        write("a", [full.as_str(), &empty, &stop].join("\n"));
        assert_eq!(codex_log(&base.join("a"), id).unwrap(), stopped);
        // Rewritten with the same length.
        write("a", [full.replace("97.0", "98.0").as_str(), &empty, &stop].join("\n"));
        let file = fs::File::options().write(true).open(base.join(format!("a/sessions/2026/12/22/rollout-2026-12-22T20-24-42-{id}.jsonl"))).unwrap();
        file.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60)).unwrap();
        assert_eq!(codex_log(&base.join("a"), id).unwrap().windows[0].used, 98.0);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn claude_reports_usage_and_only_a_subscription_limit_counts_as_refused() {
        let dir = std::env::temp_dir().join(format!("ax-usage-c-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let state = || claude(&dir, Some("me"));
        assert!(record(&dir, &br#"{"model":{}}"#[..], 5).is_none() && state() == Reading::default());
        let line = |used: f64, resets: u64| json!({"rate_limits": {"five_hour": {"used_percentage": used, "resets_at": resets}, "seven_day": {"used_percentage": 32, "resets_at": 90_000}}}).to_string();
        record(&dir, line(97.5, 20_000).as_bytes(), 100).unwrap();
        // The same numbers again, or fewer of them, are not newer, and a window that is left out stays known.
        assert!(record(&dir, line(97.5, 20_000).as_bytes(), 200).is_none());
        assert!(record(&dir, &br#"{"rate_limits":{"seven_day":{"used_percentage":32,"resets_at":90000}}}"#[..], 200).is_none());
        assert_eq!(state().windows, [w(100, 300, 97.5, 20_000), w(100, 10080, 32.0, 90_000)]);
        record(&dir, &br#"{"rate_limits":{"seven_day":{"used_percentage":33,"resets_at":90000}}}"#[..], 250).unwrap();
        assert_eq!(state().windows, [w(100, 300, 97.5, 20_000), w(250, 10080, 33.0, 90_000)]);
        let failure = |text: &str| json!({"hook_event_name": "StopFailure", "session_id": "me", "error": "rate_limit", "last_assistant_message": text}).to_string();
        for other in ["API Error: Rate limit reached", "You've hit your fast limit", "You've reached your Fable limit for this week.", "The usage limit was discussed. You've hit your limit"] {
            assert!(record(&dir, failure(other).as_bytes(), 300).is_none(), "{other}");
        }
        // As recorded by a real Claude Code.
        record(&dir, failure("You've hit your 5-hour limit · resets 8pm (Asia/Manila)").as_bytes(), 300).unwrap();
        assert!(until(&[&state()], 400) == Some(20_000) && state().cut && !claude(&dir, Some("another")).cut);
        // The next window starts free, although the old failure is still on record.
        record(&dir, line(85.0, 38_000).as_bytes(), 20_100).unwrap();
        assert_eq!(until(&[&state()], 20_100), None);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn terminals_share_a_subscription_only_with_the_same_folder() {
        let base = std::env::temp_dir().join(format!("ax-usage-n-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        // The login text is equal; the folder that is really used is not.
        let config = |home: &str| -> Config { serde_json::from_value(json!({"workspace": "/p", "session": 1, "peers": [], "provider": "claude", "login": Value::Null, "home": home})).unwrap() };
        for (id, used, at) in [(1u64, 100.0, 60), (2, 20.0, 10), (3, 50.0, 90)] {
            let dir = base.join(id.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("usage.json"), json!([w(at, 300, used, 1000)]).to_string()).unwrap();
        }
        let mut all = known(&base, &[(1, config("/default")), (2, config("/default")), (3, config("/own"))], 100);
        all.sort_by_key(|k| k.id);
        assert_eq!(all.iter().map(|k| (k.windows[0].used, k.until)).collect::<Vec<_>>(), [(100.0, Some(1000)), (100.0, Some(1000)), (50.0, None)]);
        assert!(all[0].login == all[1].login && all[1].login != all[2].login);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn the_status_line_command_survives_its_shells() {
        let odd = if cfg!(windows) { "tx usage" } else { "tx $HOME `x` & it's \"usage\"" };
        let dir = std::env::temp_dir().join(format!("{odd} {}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // A program that shows what it was given. On Windows this test program itself, which complains about the option.
        #[cfg(windows)]
        let program = { let p = dir.join("show.exe"); fs::copy(std::env::current_exe().unwrap(), &p).unwrap(); p };
        #[cfg(not(windows))]
        let program = { use std::os::unix::fs::PermissionsExt; let p = dir.join("show"); fs::write(&p, "#!/bin/sh\necho \"$1|$2|$(cat)\"\n").unwrap(); fs::set_permissions(&p, fs::Permissions::from_mode(0o700)).unwrap(); p };
        let session = dir.join(if cfg!(windows) { "$HOME `x` & y.json" } else { "session.json" });
        // Some drives have no short names, and then there is none that both shells run.
        #[cfg(windows)]
        if short(program.to_str().unwrap()).is_none_or(|p| p.contains(' ')) {
            assert!(status_line(program.to_str().unwrap(), session.to_str().unwrap()).is_none());
            fs::remove_dir_all(dir).unwrap();
            return;
        }
        let line = status_line(program.to_str().unwrap(), session.to_str().unwrap()).unwrap()["command"].as_str().unwrap().to_owned();
        let shells: &[(&str, &[&str])] = if cfg!(windows) { &[("powershell.exe", &["-NoProfile", "-Command"]), ("C:/Program Files/Git/bin/bash.exe", &["-c"])] } else { &[("sh", &["-c"])] };
        let mut ran = 0;
        for (shell, args) in shells {
            let Ok(out) = std::process::Command::new(shell).args(*args).arg(&line).stdin(std::process::Stdio::null()).output() else { continue };
            let said = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            if cfg!(windows) { assert!(said.contains("Unrecognized option") && said.contains("ax-usage"), "{shell}: {line}: {said}"); }
            else { assert_eq!(said.trim(), format!("--ax-usage|{}|", session.display())); }
            ran += 1;
        }
        assert!(ran > 0);
        // No name that both shells run: no command instead of a broken one.
        #[cfg(windows)]
        assert!(status_line(r"C:\no such folder\tx.exe", "C:/s.json").is_none() && status_line("C:/tx.exe", "C:/it's.json").is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}

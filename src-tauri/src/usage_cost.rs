//! Cost of a long run, learned from finished tasks on this PC.
//! Window percent comes from the CLI readings. Token history never becomes a percent.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub kind: String,
    pub login: String,
    pub name: String,
    pub minutes: u64,
    pub before: Option<f64>,
    pub after: Option<f64>,
    pub resets_before: Option<u64>,
    pub resets_after: Option<u64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Estimate {
    pub known: bool,
    pub low: Option<f64>,
    pub high: Option<f64>,
    pub minutes: Option<u64>,
    pub name: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenRun {
    kind: String,
    login: String,
    name: String,
    minutes: u64,
    before: Option<f64>,
    resets_before: Option<u64>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    mark: Option<f64>,
    samples: Vec<Sample>,
    open: Vec<OpenRun>,
}

pub const UNKNOWN: &str = "Not known yet. TX learns this from your first runs.";
pub const DEFAULT_MARK: f64 = 75.0;

fn span(minutes: u64) -> String {
    if minutes == 300 {
        "5-hour".into()
    } else if minutes == 10080 {
        "week".into()
    } else if minutes % 1440 == 0 {
        format!("{}-day", minutes / 1440)
    } else {
        format!("{}-hour", (minutes / 60).max(1))
    }
}

fn whole(value: f64) -> i64 {
    value.round() as i64
}

pub fn comparable(sample: &Sample) -> bool {
    match (sample.before, sample.after, sample.resets_before, sample.resets_after) {
        (Some(before), Some(after), Some(reset_before), Some(reset_after)) => {
            reset_before == reset_after && after >= before && before.is_finite() && after.is_finite()
        }
        _ => false,
    }
}

pub fn estimate(samples: &[Sample], kind: &str, login: &str) -> Estimate {
    let rows: Vec<&Sample> = samples
        .iter()
        .filter(|sample| sample.kind == kind && sample.login == login && comparable(sample))
        .collect();
    let name = rows
        .first()
        .map(|sample| sample.name.clone())
        .unwrap_or_default();
    if rows.len() < 5 {
        return Estimate {
            known: false,
            low: None,
            high: None,
            minutes: None,
            name,
            text: UNKNOWN.into(),
        };
    }
    let mut deltas: Vec<f64> = rows
        .iter()
        .map(|sample| sample.after.unwrap() - sample.before.unwrap())
        .collect();
    deltas.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let low = deltas[0];
    let high = *deltas.last().unwrap();
    let minutes = rows[0].minutes;
    let name = rows[0].name.clone();
    Estimate {
        known: true,
        low: Some(low),
        high: Some(high),
        minutes: Some(minutes),
        name: name.clone(),
        text: format!(
            "about {} to {} percent of the {} limit of {}",
            whole(low),
            whole(high),
            span(minutes),
            name
        ),
    }
}

pub fn reading_used(used: Option<f64>) -> Option<f64> {
    used.filter(|value| value.is_finite())
}

pub fn may_start(used: Option<f64>, mark: f64) -> bool {
    match reading_used(used) {
        Some(value) => value < mark,
        None => true,
    }
}

pub fn hold_text(name: &str, resets_clock: &str) -> String {
    hold_mark(name, resets_clock, DEFAULT_MARK)
}

pub fn hold_mark(name: &str, resets_clock: &str, mark: f64) -> String {
    format!(
        "{name} is already at the stop mark of {} percent. TX starts no new step. It can go on later, after the reset at {resets_clock}.",
        whole(mark)
    )
}

pub fn stored_mark(dir: &Path) -> f64 {
    mark_of(&load(dir))
}

fn store_path(dir: &Path) -> PathBuf {
    dir.join("cost-runs.json")
}

fn load(dir: &Path) -> Store {
    let path = store_path(dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(dir: &Path, store: &Store) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(store_path(dir), text).map_err(|e| e.to_string())
}

fn mark_of(store: &Store) -> f64 {
    store.mark.unwrap_or(DEFAULT_MARK).clamp(1.0, 100.0)
}

fn account_rows(given: &Value) -> Vec<Value> {
    given["accounts"].as_array().cloned().unwrap_or_default()
}

fn field_f64(row: &Value, key: &str) -> Option<f64> {
    row.get(key).and_then(|value| {
        value
            .as_f64()
            .or_else(|| value.as_i64().map(|n| n as f64))
            .or_else(|| value.as_u64().map(|n| n as f64))
    })
}

fn field_u64(row: &Value, key: &str) -> Option<u64> {
    row.get(key).and_then(Value::as_u64)
}

fn field_str(row: &Value, key: &str) -> String {
    row.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

pub fn view(dir: &Path, given: &Value) -> Result<Value, String> {
    let mut store = load(dir);
    let action = given["action"].as_str().unwrap_or("estimate");
    if let Some(mark) = given["mark"].as_f64().filter(|value| value.is_finite()) {
        store.mark = Some(mark.clamp(1.0, 100.0));
        save(dir, &store)?;
    } else if action == "mark" {
        return Err("Stop mark missing".into());
    }
    let kind = given["kind"].as_str().unwrap_or("");
    if action == "begin" {
        store.open.retain(|run| run.kind != kind);
        for row in account_rows(given) {
            store.open.push(OpenRun {
                kind: kind.into(),
                login: field_str(&row, "login"),
                name: field_str(&row, "name"),
                minutes: field_u64(&row, "minutes").unwrap_or(300),
                before: reading_used(field_f64(&row, "used")),
                resets_before: field_u64(&row, "resets"),
            });
        }
        save(dir, &store)?;
    }
    if action == "finish" {
        let open: Vec<OpenRun> = store.open.iter().filter(|run| run.kind == kind).cloned().collect();
        store.open.retain(|run| run.kind != kind);
        for row in account_rows(given) {
            let login = field_str(&row, "login");
            if let Some(started) = open.iter().find(|run| run.login == login) {
                store.samples.push(Sample {
                    kind: kind.into(),
                    login,
                    name: if field_str(&row, "name").is_empty() {
                        started.name.clone()
                    } else {
                        field_str(&row, "name")
                    },
                    minutes: field_u64(&row, "minutes").unwrap_or(started.minutes),
                    before: started.before,
                    after: reading_used(field_f64(&row, "used")),
                    resets_before: started.resets_before,
                    resets_after: field_u64(&row, "resets"),
                });
            }
        }
        if store.samples.len() > 200 {
            let extra = store.samples.len() - 200;
            store.samples.drain(0..extra);
        }
        save(dir, &store)?;
    }
    let mark = mark_of(&store);
    let mut lines = Vec::new();
    let mut blocked = Vec::new();
    for row in account_rows(given) {
        let login = field_str(&row, "login");
        let name = field_str(&row, "name");
        let used = reading_used(field_f64(&row, "used"));
        let estimate = estimate(&store.samples, kind, &login);
        let start = may_start(used, mark);
        if !start {
            blocked.push(name.clone());
        }
        lines.push(json!({
            "login": login,
            "name": name,
            "used": used,
            "known": estimate.known,
            "text": estimate.text,
            "low": estimate.low,
            "high": estimate.high,
            "mayStart": start,
        }));
    }
    Ok(json!({
        "mark": mark,
        "lines": lines,
        "blocked": blocked,
        "hold": if blocked.is_empty() { Value::Null } else { json!(hold_mark(&blocked.join(", "), given["resets"].as_str().unwrap_or("the reset"), mark)) },
    }))
}

pub fn dir_for(accounts_dir: &Path) -> PathBuf {
    accounts_dir.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(kind: &str, login: &str, before: Option<f64>, after: Option<f64>, resets_before: Option<u64>, resets_after: Option<u64>) -> Sample {
        Sample {
            kind: kind.into(),
            login: login.into(),
            name: "Claude One".into(),
            minutes: 300,
            before,
            after,
            resets_before,
            resets_after,
        }
    }

    #[test]
    fn no_data_is_not_known_yet() {
        let got = estimate(&[], "race", "claude-work");
        assert!(!got.known);
        assert_eq!(got.text, UNKNOWN);
        assert!(got.low.is_none() && got.high.is_none());
    }

    #[test]
    fn missing_reading_is_unknown_not_zero() {
        assert_eq!(reading_used(None), None);
        let samples = vec![sample("race", "claude-work", None, Some(12.0), Some(10), Some(10))];
        assert!(!comparable(&samples[0]));
        let got = estimate(&samples, "race", "claude-work");
        assert!(!got.known);
        assert_eq!(got.text, UNKNOWN);
        assert_ne!(got.low, Some(0.0));
    }

    #[test]
    fn window_reset_in_the_middle_is_not_comparable() {
        let samples = vec![sample("plan", "claude-work", Some(70.0), Some(8.0), Some(100), Some(200))];
        assert!(!comparable(&samples[0]));
        assert!(!estimate(&samples, "plan", "claude-work").known);
    }

    #[test]
    fn fewer_than_five_comparable_runs_stay_unknown() {
        let samples: Vec<_> = (0..4)
            .map(|i| sample("challenge", "claude-work", Some(10.0), Some(14.0 + i as f64), Some(50), Some(50)))
            .collect();
        let got = estimate(&samples, "challenge", "claude-work");
        assert!(!got.known);
        assert_eq!(got.text, UNKNOWN);
    }

    #[test]
    fn five_runs_give_the_observed_range() {
        let deltas = [4.0, 5.0, 6.0, 7.0, 9.0];
        let samples: Vec<_> = deltas
            .iter()
            .map(|d| sample("race", "claude-work", Some(20.0), Some(20.0 + d), Some(80), Some(80)))
            .collect();
        let got = estimate(&samples, "race", "claude-work");
        assert!(got.known);
        assert_eq!(got.low, Some(4.0));
        assert_eq!(got.high, Some(9.0));
        assert_eq!(got.text, "about 4 to 9 percent of the 5-hour limit of Claude One");
        assert!(!got.text.contains('$') && !got.text.to_lowercase().contains("money"));
    }

    #[test]
    fn two_ais_on_one_account_share_one_window() {
        let mut samples = Vec::new();
        for d in [3.0, 4.0, 5.0, 6.0, 8.0] {
            samples.push(sample("race", "shared", Some(10.0), Some(10.0 + d), Some(9), Some(9)));
        }
        samples.push(sample("race", "other", Some(1.0), Some(40.0), Some(9), Some(9)));
        let got = estimate(&samples, "race", "shared");
        assert!(got.known);
        assert_eq!(got.low, Some(3.0));
        assert_eq!(got.high, Some(8.0));
    }

    #[test]
    fn another_program_on_the_same_plan_is_kept_as_observed_use() {
        let mut samples: Vec<_> = [4.0, 4.0, 5.0, 5.0]
            .iter()
            .map(|d| sample("plan", "claude-work", Some(10.0), Some(10.0 + d), Some(3), Some(3)))
            .collect();
        samples.push(sample("plan", "claude-work", Some(10.0), Some(22.0), Some(3), Some(3)));
        let got = estimate(&samples, "plan", "claude-work");
        assert!(got.known);
        assert_eq!(got.low, Some(4.0));
        assert_eq!(got.high, Some(12.0));
    }

    #[test]
    fn mark_already_passed_does_not_start() {
        assert!(!may_start(Some(75.0), DEFAULT_MARK));
        assert!(!may_start(Some(80.0), 75.0));
        assert!(may_start(Some(74.0), 75.0));
        assert!(may_start(None, 75.0));
        let text = hold_text("Claude One", "18:00");
        assert!(text.contains("Claude One"));
        assert!(text.contains("75"));
        assert!(text.to_lowercase().contains("reset") || text.contains("18:00"));
        assert!(!text.to_lowercase().contains("kill"));
    }

    #[test]
    fn slider_mark_is_the_mark_that_blocks() {
        let dir = std::env::temp_dir().join(format!("tx-cost-mark-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let blocked = view(&dir, &json!({"action":"estimate","kind":"race","mark":70.0,"accounts":[{"login":"a","name":"Claude One","used":72.0,"minutes":300,"resets":9}]})).unwrap();
        assert_eq!(blocked["mark"], 70.0);
        assert_eq!(blocked["lines"][0]["mayStart"], false);
        assert!(blocked["hold"].as_str().unwrap().contains("70"));
        let open = view(&dir, &json!({"action":"estimate","kind":"race","accounts":[{"login":"a","name":"Claude One","used":72.0,"minutes":300,"resets":9}]})).unwrap();
        assert_eq!(open["mark"], 70.0);
        assert_eq!(open["lines"][0]["mayStart"], false);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn finish_without_a_reading_does_not_store_zero() {
        let dir = std::env::temp_dir().join(format!("tx-cost-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        view(&dir, &json!({"action":"begin","kind":"race","accounts":[{"login":"a","name":"Claude One","used":12.0,"minutes":300,"resets":9}]})).unwrap();
        let done = view(&dir, &json!({"action":"finish","kind":"race","accounts":[{"login":"a","name":"Claude One","minutes":300,"resets":9}]})).unwrap();
        assert_eq!(done["lines"][0]["known"], false);
        let store = load(&dir);
        assert_eq!(store.samples.len(), 1);
        assert_eq!(store.samples[0].after, None);
        let _ = fs::remove_dir_all(&dir);
    }
}

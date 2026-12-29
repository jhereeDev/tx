//! What GitHub says about the builds of the open branch, asked through the user's own `gh`. TX keeps no login and
//! changes nothing there.
use crate::{snapshots, workspace::Workspace};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path, process::{Command, Stdio}, time::{Duration, Instant}};

/// The end of a log says what failed.
const LOG: usize = 12_000;

fn ask(root: &Path, program: &str, args: &[&str]) -> Option<String> {
    let mut c = Command::new(program);
    c.current_dir(dunce::simplified(root)).args(args).env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1").env("NO_COLOR", "1").env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x08000000); }
    snapshots::output(c, Instant::now() + Duration::from_secs(25)).ok().map(|b| String::from_utf8_lossy(&b).into_owned())
}
/// The newest run of each workflow. `gh` lists the newest first.
fn newest(all: &Value) -> Vec<Value> {
    let mut seen = HashSet::new();
    all.as_array().into_iter().flatten().filter(|r| r["databaseId"].as_u64().is_some() && seen.insert(r["workflowName"].as_str().unwrap_or("").to_owned()))
        .map(|r| json!({"id": r["databaseId"], "attempt": r["attempt"], "name": r["workflowName"], "url": r["url"], "done": r["status"] == "completed", "failed": matches!(r["conclusion"].as_str(), Some("failure" | "timed_out" | "startup_failure"))})).collect()
}
/// Without colours, control characters, and the job, step and time that `gh` puts before each line.
fn tidy(log: &str) -> String {
    let mut text = String::new();
    for line in log.lines() {
        let line = line.splitn(3, '\t').last().unwrap_or("");
        let line = match line.trim_start_matches('\u{feff}').split_once("Z ") { Some((time, rest)) if time.len() >= 19 && time.as_bytes()[10] == b'T' => rest, _ => line };
        let mut chars = line.chars();
        while let Some(c) = chars.next() {
            if c == '\u{1b}' { if chars.next() == Some('[') { for c in chars.by_ref() { if ('@'..='~').contains(&c) { break; } } } }
            else if c == '\t' || !c.is_control() { text.push(c); }
        }
        text.push('\n');
    }
    let mut from = text.len().saturating_sub(LOG);
    while !text.is_char_boundary(from) { from += 1; }
    if from > 0 { from += text[from..].find('\n').map_or(0, |n| n + 1); }
    text[from..].trim().to_owned()
}
pub fn run(ws: &Workspace, given: &Value) -> Result<Value, String> {
    const HELP: &str = "TX could not ask GitHub about this project. Check with “gh auth status” that the GitHub CLI is installed and signed in on this side, and that the project is on GitHub.";
    if let Some(id) = given["log"].as_u64() {
        let log = ask(ws.root(), "gh", &["run", "view", &id.to_string(), "--log-failed"]);
        // GitHub has none for some failures, such as one before the first step, and drops old ones.
        return Ok(json!({"text": tidy(&log.unwrap_or_default())}));
    }
    let branch = ask(ws.root(), "git", &["branch", "--show-current"]).map(|b| b.trim().to_owned()).filter(|b| !b.is_empty()).ok_or("Builds are watched for a branch, and none is checked out here.")?;
    let found = ask(ws.root(), "gh", &["run", "list", &format!("--branch={branch}"), "--limit", "20", "--json", "databaseId,attempt,workflowName,status,conclusion,url"]).ok_or(HELP)?;
    Ok(json!({"branch": branch, "runs": newest(&serde_json::from_str(&found).map_err(|_| HELP)?)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_newest_run_of_each_workflow_counts() {
        let run = |id: u64, name: &str, status: &str, conclusion: &str| json!({"databaseId": id, "attempt": 1, "workflowName": name, "status": status, "conclusion": conclusion, "url": "u"});
        let all = newest(&json!([run(4, "Test", "in_progress", ""), run(3, "Test", "completed", "failure"), run(2, "Lint", "completed", "failure"), run(1, "Lint", "completed", "success"), {"workflowName": "broken"}]));
        assert_eq!(all.iter().map(|r| (r["id"].as_u64().unwrap(), r["done"] == true, r["failed"] == true)).collect::<Vec<_>>(), [(4, false, false), (2, true, true)]);
        assert!(newest(&json!({"message": "no"})).is_empty());
    }
    #[test]
    fn a_log_is_plain_text_and_keeps_its_end() {
        let log = "job\tstep\t2026-12-29T07:10:44.1234567Z \u{1b}[31merror:\u{1b}[0m it broke\u{7}\njob\tstep\tno time\nplain";
        assert_eq!(tidy(log), "error: it broke\nno time\nplain");
        let long = tidy(&format!("{}\nlast é", "x".repeat(50).repeat(1000).as_bytes().chunks(99).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\n")));
        assert!(long.len() <= LOG && long.ends_with("last é"));
    }
}

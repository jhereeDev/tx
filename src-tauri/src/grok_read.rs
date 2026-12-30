//! Managed web-only Grok tasks. Permissions are enforced by the CLI, not an output audit.
use crate::{agent_accounts::Account, agent_cli, agent_process::{self, Request, ProcessResult}, agent_runtime::{self, ChatAnswer}};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::{Arc, atomic::AtomicBool}};
const DIGEST_REQUEST: &str = "\n\nPut DIGEST on its own line immediately before your final answer, after any progress messages.";
const TOOLS: [&str; 3] = ["WebSearch", "WebFetch", "XSearch"];
struct Empty(PathBuf);
impl Empty {
    fn new() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("tx-web-{}", crate::terminal_bridge::new_uuid()?));
        fs::create_dir(&path).map_err(|_| "Cannot create the web task folder.")?;
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?; }
        Ok(Self(path))
    }
}
impl Drop for Empty { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
fn configure(mut request: Request, account: &Account, prompt: String, empty: &Path, original: &Path) -> Result<Request, String> {
    if account.provider != "grok" { return Err("Choose a Grok account.".into()); }
    let prompt = format!("{prompt}{DIGEST_REQUEST}");
    // agent_process bounds each argument. Reject rather than silently truncate the question.
    if prompt.len() > 8192 { return Err("Grok web questions can have at most 8192 bytes. Shorten this task.".into()); }
    if let Some(path) = request.env.get("PATH").cloned() { request.env.insert("PATH".into(), agent_runtime::trusted_path(&path, original, empty)?); }
    request.cwd = empty.to_owned();
    request.args = vec!["-p".into(), prompt, "--tools".into(), TOOLS.join(",")];
    for name in ["WebFetch", "WebSearch", "XSearch"] { request.args.extend(["--allow".into(), name.into()]); }
    request.args.extend(["--deny", "mcp__*", "--no-subagents", "--no-memory", "--max-turns", "12", "--output-format", "json", "--permission-mode", "default", "--cwd"].map(str::to_owned));
    request.args.push(empty.to_str().ok_or("Temporary folder must be Unicode.")?.into());
    request.stdin.clear(); request.timeout_seconds = 8 * 60;
    Ok(request)
}
pub fn ask(account: &Account, workspace: &Path, prompt: String, cancel: Arc<AtomicBool>) -> Result<ChatAnswer, String> {
    if account.provider != "grok" { return Err("Choose a Grok account.".into()); }
    // Past the plan Grok can go on at a price. A task that runs by itself must not begin to cost money.
    let home = crate::terminal_bridge::cli_home("grok", Some(account)).ok_or("The folder of this Grok account was not found.")?;
    room(crate::terminal_usage::grok_used(&home, workspace))?;
    let empty = Empty::new()?;
    // terminal_request sets only the account's home/environment, never terminal permission arguments.
    let request = configure(agent_cli::terminal_request(account, workspace)?, account, prompt, &empty.0, workspace)?;
    parse(agent_process::run(request, cancel)?)
}
/// What a run begins with when TX did not start it on purpose. It is no failure of the task.
pub const HELD: &str = "Not started:";
/// One run takes a few percent of a plan at most. This leaves plenty of room, but it is no limit on the account: only
/// switching pay-as-you-go off, or giving it a limit at Grok, is one.
fn room(used: Option<(f64, bool)>) -> Result<(), String> {
    match used {
        Some((used, paid)) if used < if paid { 75.0 } else { 100.0 } => Ok(()),
        Some((used, true)) => Err(format!("{HELD} {used:.0}% of this Grok plan is used and pay-as-you-go is on, so going on could cost money. It runs again after the reset.")),
        Some((used, false)) => Err(format!("{HELD} {used:.0}% of this Grok plan is used. It runs again after the reset.")),
        None => Err(format!("{HELD} Grok did not say how much of its plan is used, and going on past it could cost money.")),
    }
}
fn allowed(name: &str) -> Result<(), String> { if TOOLS.contains(&name) { Ok(()) } else { Err("Grok reported a tool outside this task's web-only permissions. The run failed.".into()) } }
/// Check tool metadata only if present. The reported JSON usually omits it; this is not a tool-use audit.
fn check_reported_tools(value: &Value) -> Result<(), String> {
    match value {
        Value::Array(items) => for item in items { check_reported_tools(item)?; },
        Value::Object(map) => {
            if matches!(value["type"].as_str(), Some("tool_use" | "tool_call" | "function_call")) {
                allowed(value["name"].as_str().or_else(|| value["function"]["name"].as_str()).ok_or("Grok returned an unnamed tool event.")?)?;
            }
            for key in ["tool_calls", "toolCalls", "tools_used", "toolsUsed"] {
                if let Some(items) = map.get(key) { for item in items.as_array().ok_or("Grok returned unreadable tool metadata.")? {
                    allowed(item.as_str().or_else(|| item["name"].as_str()).or_else(|| item["function"]["name"].as_str()).ok_or("Grok returned an unnamed tool event.")?)?;
                } }
            }
            for (key, item) in map { if !matches!(key.as_str(), "result" | "text" | "thinking" | "reasoning") { check_reported_tools(item)?; } }
        }, _ => {}
    }
    Ok(())
}
fn parse(result: ProcessResult) -> Result<ChatAnswer, String> {
    if result.cancelled { return Err("Stopped.".into()); }
    if result.exit_code != 0 { return Err("Grok did not finish this web task.".into()); }
    let value: Value = serde_json::from_str(result.stdout.trim()).map_err(|_| "Grok returned an unreadable result.")?;
    let invalid = "Grok returned an incomplete or unknown result. This run failed.";
    let object = value.as_object().ok_or(invalid)?;
    if value["is_error"] == true || value["type"] == "error" || value["subtype"] == "error" || value["stopReason"] == "cancelled" || value["stop_reason"] == "cancelled" { return Err("Grok could not finish this web task.".into()); }
    // Seen with Grok 2.0.31 on 2026-12-30: type "result", subtype "success", stopReason "end_turn", and also requestId,
    // cwd, thought, num_turns, modelUsage. A field that a newer Grok adds does not make an answer wrong.
    if !matches!(value["stopReason"].as_str(), Some("end_turn" | "stop" | "completed"))
        || value["sessionId"].as_str().is_none_or(|s| s.trim().is_empty())
        || value["duration_ms"].as_u64().is_none() || !value["usage"].is_object()
        || object.get("is_error").is_some_and(|v| v != false)
        || object.get("type").is_some_and(|v| v != "result")
        || object.get("subtype").is_some_and(|v| v != "success")
        || ["text", "result"].iter().any(|k| object.get(*k).is_some_and(|v| !v.is_string())) { return Err(invalid.into()); }
    check_reported_tools(&value)?;
    let answer = value["result"].as_str().filter(|s| !s.trim().is_empty()).or_else(|| value["text"].as_str()).ok_or(invalid)?;
    let mut lines = answer.split_inclusive('\n');
    let answer = if lines.any(|line| line.trim() == "DIGEST") { lines.collect::<String>() } else { answer.to_owned() };
    let answer = answer.trim();
    if answer.is_empty() { return Err("Grok ended without an answer.".into()); }
    Ok(ChatAnswer::Answer(answer.into()))
}
/// Resolve only a user's installed command outside the project, without a shell or relative PATH entries.
fn installed(name: &str, workspace: &Path) -> Result<PathBuf, String> {
    let root = fs::canonicalize(workspace).map_err(|e| e.to_string())?;
    for folder in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        if !folder.is_absolute() { continue; }
        let filename = if cfg!(windows) { format!("{name}.exe") } else { name.into() };
        if let Ok(path) = fs::canonicalize(folder.join(filename)) { if path.is_file() && !path.starts_with(&root) { return Ok(path); } }
    }
    Err(format!("Install {name} and sign in before running this task."))
}
pub fn repository_facts(root: &Path, cancel: Arc<AtomicBool>) -> Result<String, String> {
    collect(root, installed("git", root)?, installed("gh", root)?, cancel)
}
fn collect(root: &Path, git: PathBuf, gh: PathBuf, cancel: Arc<AtomicBool>) -> Result<String, String> {
    let mut env = agent_cli::runtime_environment();
    for (name, value) in [("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("NO_COLOR", "1"), ("GIT_TERMINAL_PROMPT", "0")] { env.insert(name.into(), value.into()); }
    let call = |program: &Path, args: &[&str]| -> Result<String, String> {
        let result = agent_process::run(Request { program: program.into(), args: args.iter().map(|s| (*s).into()).collect(), cwd: root.into(), env: env.clone(), remove_env: vec![], stdin: String::new(), timeout_seconds: 25 }, cancel.clone())?;
        if result.cancelled { return Err("Stopped.".into()); }
        if result.exit_code != 0 { return Err("Could not collect repository updates. Check the repository's git remote and gh login.".into()); }
        Ok(result.stdout)
    };
    call(&git, &["-c", "gc.auto=0", "fetch", "--no-tags", "--no-recurse-submodules"])?;
    let fields = "number,title,url,author,isDraft";
    let open: Value = serde_json::from_str(&call(&gh, &["pr", "list", "--state", "open", "--limit", "20", "--json", fields])?).map_err(|_| "gh returned unreadable pull requests.")?;
    let reviews: Value = serde_json::from_str(&call(&gh, &["pr", "list", "--state", "open", "--search", "review-requested:@me", "--limit", "20", "--json", fields])?).map_err(|_| "gh returned unreadable requested reviews.")?;
    let counts = call(&git, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])?;
    let numbers: Vec<_> = counts.split_whitespace().collect();
    if numbers.len() != 2 || numbers.iter().any(|s| s.parse::<u64>().is_err()) { return Err("git returned unreadable ahead/behind counts.".into()); }
    let facts = json!({"open_pull_requests": open, "requested_reviews": reviews, "ahead": numbers[0], "behind": numbers[1]}).to_string();
    if facts.len() > 6000 { return Err("Too many repository facts for this task. Try a smaller repository.".into()); }
    Ok(facts)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn output(value: Value) -> ProcessResult { ProcessResult { exit_code: 0, stdout: value.to_string(), stderr: String::new(), cancelled: false } }
    #[test]
    fn a_web_task_does_not_start_near_the_end_of_the_plan() {
        assert!(room(Some((12.0, true))).is_ok() && room(Some((99.0, false))).is_ok()); assert!(room(Some((75.0, true))).unwrap_err().contains("75%")); assert!(room(Some((100.0, false))).is_err()); assert!(room(None).unwrap_err().contains("cost money"));
        let real = json!({"text":"DIGEST\nok","stopReason":"end_turn","sessionId":"s","requestId":"r","cwd":"C:\\x","thought":"t","usage":{},"num_turns":1,"modelUsage":{},"type":"result","subtype":"success","is_error":false,"duration_ms":5653,"duration_api_ms":5653,"result":"DIGEST\nok","session_id":"s","request_id":"r"});
        assert!(matches!(parse(output(real)), Ok(ChatAnswer::Answer(s)) if s == "ok"));
    }
    #[test]
    fn unsuccessful_results_are_not_answers() {
        for value in [json!({"result":"partial", "is_error":true}), json!({"result":"partial", "stopReason":"cancelled"})] {
            assert!(parse(output(value)).is_err());
        }
        assert!(allowed("Edit").is_err());
        assert!(matches!(parse(output(json!({"result":"Public answer", "stopReason":"end_turn", "sessionId":"fake", "duration_ms":1, "usage":{}, "tool_calls":[{"name":"XSearch"}]}))), Ok(ChatAnswer::Answer(s)) if s == "Public answer"));
    }
    #[test]
    fn text_and_result_strip_progress_only_at_a_digest_line() {
        for key in ["text", "result"] {
            for (text, expected) in [("Progress\nDIGEST\nThe answer.", "The answer."), ("Progress\r\nDIGEST\r\nThe answer.", "The answer."), ("No marker here.", "No marker here."), ("The word DIGEST inside a sentence.", "The word DIGEST inside a sentence.")] {
                let mut value = json!({"stopReason":"end_turn", "sessionId":"fake", "duration_ms":1, "usage":{}});
                value[key] = json!(text);
                assert!(matches!(parse(output(value)), Ok(ChatAnswer::Answer(s)) if s == expected));
            }
        }
    }
    #[test]
    fn incomplete_or_unknown_envelopes_fail_plainly() {
        let good = json!({"text":"Answer", "stopReason":"end_turn", "sessionId":"fake", "duration_ms":1, "usage":{}});
        for key in ["text", "stopReason", "sessionId", "duration_ms", "usage"] {
            let mut value = good.clone(); value.as_object_mut().unwrap().remove(key);
            assert!(parse(output(value)).is_err(), "missing {key}");
        }
        for (key, field) in [("stopReason", json!("unknown")), ("subtype", json!("error")), ("type", json!("error")), ("is_error", json!(true)), ("text", json!(["Answer"])), ("usage", Value::Null), ("text", json!("Progress\nDIGEST\n"))] {
            let mut value = good.clone(); value[key] = field;
            assert!(parse(output(value)).is_err(), "invalid {key}");
        }
        let mut failed = output(good); failed.exit_code = 1;
        assert!(parse(failed).is_err());
    }
    #[cfg(unix)]
    fn executable(path: &Path, script: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::write(path, format!("#!/bin/sh\n{script}\n")).unwrap(); fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    #[test]
    #[cfg(unix)]
    fn fake_grok_gets_fixed_arguments_for_both_account_modes() {
        let dir = Empty::new().unwrap(); let workspace = dir.0.join("project"); fs::create_dir(&workspace).unwrap();
        let fake = dir.0.join("grok");
        executable(&fake, r#"printf '%s\n' "$@" > "$GROK_HOME/arguments"; pwd > "$GROK_HOME/cwd"; printf '%s' '{"text":"Progress\nDIGEST\nNews found","stopReason":"end_turn","sessionId":"fake-session","duration_ms":1,"usage":{},"is_error":false}'"#);
        for permissions in ["normal", "bypass"] {
            let empty = Empty::new().unwrap(); let home = dir.0.join(permissions); fs::create_dir(&home).unwrap();
            let account: Account = serde_json::from_value(json!({"id":"g", "name":"Grok", "provider":"grok", "model":"", "runtime":"native", "authMode":"cli-isolated", "configDir":home, "permissions":permissions})).unwrap();
            let mut env = agent_cli::runtime_environment(); env.insert("GROK_HOME".into(), home.to_str().unwrap().into());
            let base = Request { program: fake.clone(), args: vec![], cwd: workspace.clone(), env, remove_env: vec![], stdin: String::new(), timeout_seconds: 1 };
            let request = configure(base, &account, "News?".into(), &empty.0, &workspace).unwrap();
            assert_eq!(request.timeout_seconds, 480); assert_eq!(fs::read_dir(&empty.0).unwrap().count(), 0);
            let expected = ["-p", &format!("News?{DIGEST_REQUEST}"), "--tools", "WebSearch,WebFetch,XSearch", "--allow", "WebFetch", "--allow", "WebSearch", "--allow", "XSearch", "--deny", "mcp__*", "--no-subagents", "--no-memory", "--max-turns", "12", "--output-format", "json", "--permission-mode", "default", "--cwd", empty.0.to_str().unwrap()];
            assert_eq!(request.args, expected);
            assert!(matches!(parse(agent_process::run(request, Arc::default()).unwrap()), Ok(ChatAnswer::Answer(s)) if s == "News found"));
            assert_eq!(fs::read_to_string(home.join("arguments")).unwrap(), expected.join("\n")+"\n");
            assert_eq!(fs::read_to_string(home.join("cwd")).unwrap().trim(), empty.0.to_str().unwrap());
        }
    }
    #[test]
    #[cfg(unix)]
    fn fake_git_and_gh_collect_fixed_queries() {
        let dir = Empty::new().unwrap(); let git = dir.0.join("git"); let gh = dir.0.join("gh");
        executable(&git, r#"printf '%s\n' "$@" >> git-args; case "$1" in rev-list) printf '2\t3\n';; esac"#);
        executable(&gh, r#"printf '%s\n' "$@" >> gh-args; printf '%s' '[{"number":7,"title":"An update","url":"https://example.test/pr/7"}]'"#);
        fs::write(dir.0.join("user-file"), "unchanged").unwrap();
        let value: Value = serde_json::from_str(&collect(&dir.0, git, gh, Arc::default()).unwrap()).unwrap();
        assert_eq!(value["ahead"], "2"); assert_eq!(value["behind"], "3"); assert_eq!(value["requested_reviews"][0]["number"], 7);
        assert_eq!(fs::read_to_string(dir.0.join("git-args")).unwrap(), "-c\ngc.auto=0\nfetch\n--no-tags\n--no-recurse-submodules\nrev-list\n--left-right\n--count\nHEAD...@{upstream}\n");
        assert_eq!(fs::read_to_string(dir.0.join("gh-args")).unwrap(), "pr\nlist\n--state\nopen\n--limit\n20\n--json\nnumber,title,url,author,isDraft\npr\nlist\n--state\nopen\n--search\nreview-requested:@me\n--limit\n20\n--json\nnumber,title,url,author,isDraft\n");
        assert_eq!(fs::read_to_string(dir.0.join("user-file")).unwrap(), "unchanged");
    }
}

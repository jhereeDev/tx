use super::*;
use crate::{settings, terminal_board, terminal_bridge as bridge};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
static NEXT: AtomicU64 = AtomicU64::new(1);
struct Fixture {
    root: PathBuf,
    base: PathBuf,
    ws: PathBuf,
    locks: Vec<fs::File>,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "tx-guard-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let base = root.join("sessions");
        let ws = root.join("project");
        fs::create_dir_all(base.join("locks")).unwrap();
        fs::create_dir_all(ws.join("src")).unwrap();
        fs::write(ws.join("src/a.txt"), "a").unwrap();
        let ws = fs::canonicalize(ws).unwrap();
        let mut f = Self {
            root,
            base,
            ws,
            locks: vec![],
        };
        f.session(1, None);
        f.session(2, None);
        f.board(true, "doing", 2, 1, "src");
        f
    }
    fn session(&mut self, id: u64, folder: Option<PathBuf>) {
        let d = bridge::session_dir(&self.base, id);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("session.json"),json!({"workspace":self.ws,"session":id,"peers":[],"provider":"claude","name":format!("AI {id}"),"folder":folder}).to_string()).unwrap();
        let l = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.base.join("locks").join(format!("terminal-{id}")))
            .unwrap();
        fs2::FileExt::try_lock_exclusive(&l).unwrap();
        self.locks.push(l);
    }
    fn board(&self, accepted: bool, state: &str, owner: u64, rev: u64, file: &str) {
        settings::write_recovery(&terminal_board::place(&self.base,&self.ws),&json!({"workspace":self.ws,"tasks":[{"id":1,"title":"Work","state":state,"owner":{"session":owner,"name":format!("AI {owner}")},"files":[file],"changed":1,"rev":rev,"accepted":accepted}]}).to_string()).unwrap();
    }
    fn edit(&self, file: &str) -> Option<Value> {
        hook(
            &bridge::session_dir(&self.base, 1).join("session.json"),
            &json!({"hook_event_name":"PreToolUse","tool_name":"Edit","tool_input":{"file_path":file}}),
        )
    }
    fn view(&self) -> Value {
        run(&self.base, &self.ws, &json!({"action":"view"})).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.locks.clear();
        let _ = fs::remove_dir_all(&self.root);
    }
}
#[test]
fn accepted_live_other_owner_denies() {
    let f = Fixture::new();
    let v = f
        .edit("src/a.txt")
        .expect("other accepted owner must block");
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
    assert!(v.to_string().contains("AI 2"));
    assert_eq!(f.view()["notices"][0]["kind"], "blocked");
}
#[test]
fn default_requires_two_open_and_can_be_disabled() {
    let mut f = Fixture::new();
    assert_eq!(f.view()["enabled"], true);
    run(&f.base, &f.ws, &json!({"action":"enabled","enabled":false})).unwrap();
    assert!(f.edit("src/a.txt").is_none());
    assert_eq!(f.view()["automatic"], false);
    f.locks.pop();
    assert!((0..50).any(|_| f.view()["open"] == 1 || {
        std::thread::sleep(std::time::Duration::from_millis(20));
        false
    }));
}
#[test]
fn unaccepted_own_and_non_doing_do_not_block() {
    let f = Fixture::new();
    for (accepted, state, owner) in [
        (false, "doing", 2),
        (true, "doing", 1),
        (true, "todo", 2),
        (true, "blocked", 2),
        (true, "done", 2),
    ] {
        f.board(accepted, state, owner, 1, "src");
        assert!(f.edit("src/a.txt").is_none(), "{accepted} {state} {owner}");
    }
}
#[test]
fn gone_owner_does_not_block_even_explicitly_enabled() {
    let mut f = Fixture::new();
    f.locks.pop();
    run(&f.base, &f.ws, &json!({"action":"enabled","enabled":true})).unwrap();
    assert!(soon_none(&f, "src/a.txt"));
}
#[test]
fn folders_match_components_and_new_files() {
    let f = Fixture::new();
    assert!(f.edit("src/new.txt").is_some());
    assert!(f.edit("src-other/new.txt").is_none());
    f.board(true, "doing", 2, 1, "src/a.txt");
    assert!(f.edit("src/a.txt.bak").is_none());
}
#[test]
fn exact_override_expires_on_revision() {
    let f = Fixture::new();
    assert!(f.edit("src/a.txt").is_some());
    let id = f.view()["notices"][0]["id"].clone();
    run(&f.base, &f.ws, &json!({"action":"allow","id":id})).unwrap();
    assert!(f.edit("src/a.txt").is_none());
    assert!(f.edit("src/new.txt").is_some());
    f.board(true, "doing", 2, 2, "src");
    assert!(f.edit("src/a.txt").is_some());
}
#[test]
fn restart_preserves_choice_notices_and_overrides() {
    let f = Fixture::new();
    f.edit("src/a.txt");
    let a = f.view();
    let b = run(&f.base, &f.ws, &json!({})).unwrap();
    assert_eq!(a, b);
    assert_eq!(b["notices"].as_array().unwrap().len(), 1);
}
#[test]
fn separate_copy_does_not_conflict() {
    let mut f = Fixture::new();
    let copy = f.root.join("copy");
    fs::create_dir_all(copy.join("src")).unwrap();
    let p = bridge::session_dir(&f.base, 2).join("session.json");
    let mut c: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    c["folder"] = json!(copy);
    fs::write(p, c.to_string()).unwrap();
    assert!(f.edit("src/a.txt").is_none());
    f.locks.pop();
}
#[test]
fn absent_tx_and_shell_tools_pass() {
    let f = Fixture::new();
    assert!(hook(&f.root.join("missing.json"), &json!({})).is_none());
    assert!(hook(
        &bridge::session_dir(&f.base, 1).join("session.json"),
        &json!({"tool_name":"Bash","tool_input":{"command":"echo changed > src/a.txt"}})
    )
    .is_none());
}
#[test]
fn after_fact_notice_does_not_invent_writer() {
    let f = Fixture::new();
    changed(&f.base, &f.ws, &["src/a.txt".into()]);
    let v = f.view();
    assert_eq!(v["notices"][0]["kind"], "changed");
    assert!(v["notices"][0]["session"].is_null());
    assert!(v["notices"][0]["message"]
        .as_str()
        .unwrap()
        .contains("owner"));
}
#[test]
fn projects_are_isolated() {
    let f = Fixture::new();
    f.edit("src/a.txt");
    let other = f.root.join("other");
    fs::create_dir_all(&other).unwrap();
    assert!(run(&f.base, &other, &json!({})).unwrap()["notices"]
        .as_array()
        .unwrap()
        .is_empty());
}
#[cfg(unix)]
#[test]
fn symlink_alias_and_new_descendant_match() {
    let f = Fixture::new();
    std::os::unix::fs::symlink(f.ws.join("src"), f.ws.join("alias")).unwrap();
    assert!(f.edit("alias/a.txt").is_some());
    assert!(f.edit("alias/new.txt").is_some());
}
#[cfg(windows)]
#[test]
fn windows_case_and_extended_prefix_match() {
    let f = Fixture::new();
    assert!(f
        .edit(&f.ws.join("src/a.txt").to_string_lossy().to_uppercase())
        .is_some());
    assert!(f
        .edit(
            &fs::canonicalize(f.ws.join("src/a.txt"))
                .unwrap()
                .to_string_lossy()
        )
        .is_some());
}
#[test]
fn busy_state_and_busy_board_fail_open() {
    let f = Fixture::new();
    f.view();
    let dir = directory(&f.base, &f.ws);
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(dir.join("lock"))
        .unwrap();
    // A child of another test can hold an inherited copy for a moment.
    fs2::FileExt::lock_exclusive(&lock).unwrap();
    let start = std::time::Instant::now();
    assert!(f.edit("src/a.txt").is_none());
    assert!(start.elapsed() < std::time::Duration::from_secs(1));
    drop(lock);
    let dir = terminal_board::place(&f.base, &f.ws);
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("lock"))
        .unwrap();
    // A child of another test can hold an inherited copy for a moment.
    fs2::FileExt::lock_exclusive(&lock).unwrap();
    assert!(f.edit("src/a.txt").is_none());
}
#[test]
fn damaged_storage_is_not_replaced() {
    let f = Fixture::new();
    f.view();
    let p = directory(&f.base, &f.ws).join("recovery.json");
    fs::write(&p, "broken").unwrap();
    assert!(f.edit("src/a.txt").is_none());
    assert_eq!(fs::read_to_string(p).unwrap(), "broken");
}
#[test]
fn malformed_input_and_unknown_tools_pass() {
    let f = Fixture::new();
    let p = bridge::session_dir(&f.base, 1).join("session.json");
    assert!(hook_input(&p, b"not json".as_slice()).is_none());
    assert!(hook_input(&p, vec![b' '; 1024 * 1024 + 1].as_slice()).is_none());
    assert!(hook(
        &p,
        &json!({"tool_name":"Read","tool_input":{"file_path":"src/a.txt"}})
    )
    .is_none());
}
#[test]
fn grok_payload_and_decision_are_native() {
    let f = Fixture::new();
    let p = bridge::session_dir(&f.base, 1).join("session.json");
    let mut c: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    c["provider"] = json!("grok");
    fs::write(&p, c.to_string()).unwrap();
    let v=hook(&p,&json!({"hookEventName":"pre_tool_use","toolName":"edit_file","toolInput":{"path":"src/a.txt"}})).unwrap();
    assert_eq!(v["decision"], "deny");
    assert!(v["reason"].as_str().unwrap().contains("AI 2"));
}
#[test]
fn offered_handover_keeps_accepted_owner_only() {
    let f = Fixture::new();
    let dir = terminal_board::place(&f.base, &f.ws);
    let mut b: Value = serde_json::from_str(&settings::read_recovery(&dir).unwrap().text).unwrap();
    b["tasks"][0]["offer"] = json!({"session":1,"name":"AI 1"});
    settings::write_recovery(&dir, &b.to_string()).unwrap();
    assert!(f.edit("src/a.txt").is_some());
}
#[test]
fn stale_allow_refused_and_other_editor_not_allowed() {
    let mut f = Fixture::new();
    f.edit("src/a.txt");
    let id = f.view()["notices"][0]["id"].clone();
    f.board(true, "doing", 2, 2, "src");
    assert!(run(&f.base, &f.ws, &json!({"action":"allow","id":id})).is_err());
    f.edit("src/a.txt");
    let id = f.view()["notices"][0]["id"].clone();
    run(&f.base, &f.ws, &json!({"action":"allow","id":id})).unwrap();
    f.session(3, None);
    let p = bridge::session_dir(&f.base, 3).join("session.json");
    assert!(hook(
        &p,
        &json!({"tool_name":"Write","tool_input":{"file_path":"src/a.txt"}})
    )
    .is_some());
}
#[test]
fn dismissed_notice_and_bounded_deduplication() {
    let f = Fixture::new();
    for _ in 0..3 {
        f.edit("src/a.txt");
    }
    let id = f.view()["notices"][0]["id"].clone();
    assert_eq!(f.view()["notices"].as_array().unwrap().len(), 1);
    run(&f.base, &f.ws, &json!({"action":"dismiss","id":id})).unwrap();
    assert!(f.view()["notices"].as_array().unwrap().is_empty());
    for i in 0..60 {
        f.edit(&format!("src/new-{i}"));
    }
    assert_eq!(f.view()["notices"].as_array().unwrap().len(), 50);
}
#[test]
fn closed_editor_fails_open() {
    let mut f = Fixture::new();
    f.locks.clear();
    assert!(soon_none(&f, "src/a.txt"));
}
#[cfg(windows)]
#[test]
fn windows_junction_alias_matches() {
    let f = Fixture::new();
    let alias = f.ws.join("alias");
    let target = f.ws.join("src");
    let output = std::process::Command::new("cmd.exe")
        .args(["/d", "/c", "mklink", "/J"])
        .arg(&alias)
        .arg(&target)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(f.edit("alias/a.txt").is_some());
    assert!(f.edit("alias/new.txt").is_some());
    fs::remove_dir(alias).unwrap();
}
#[test]
fn grok_documented_edit_names_and_path_fields() {
    let f = Fixture::new();
    let p = bridge::session_dir(&f.base, 1).join("session.json");
    for tool in [
        "search_replace",
        "hashline_edit",
        "write",
        "StrReplace",
        "EditNotebook",
    ] {
        for field in ["file_path", "filePath", "path", "target_notebook"] {
            let mut input = json!({});
            input[field] = json!("src/a.txt");
            assert!(
                hook(&p, &json!({"toolName":tool,"toolInput":input})).is_some(),
                "{tool} {field}"
            );
        }
    }
}
#[test]
fn child_process_probe() {
    let Ok(path) = std::env::var("TX_GUARD_TEST_SESSION") else {
        return;
    };
    let answer = hook(
        Path::new(&path),
        &json!({"tool_name":"Edit","tool_input":{"file_path":"src/a.txt"}}),
    );
    println!(
        "GUARD_PROBE={}",
        answer.map_or("pass".into(), |v| v.to_string())
    );
}
#[test]
fn another_process_sees_owner_and_editor_locks() {
    let f = Fixture::new();
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "file_guard::tests::child_process_probe",
            "--nocapture",
        ])
        .env(
            "TX_GUARD_TEST_SESSION",
            bridge::session_dir(&f.base, 1).join("session.json"),
        )
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("permissionDecision\":\"deny"),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
}
#[test]
fn a_lock_held_for_a_moment_is_waited_for_and_a_long_one_is_not() {
    let path = std::env::temp_dir().join(format!("tx-lock-soon-{}", crate::terminal_bridge::new_uuid().unwrap()));
    let open = || std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).unwrap();
    let held = open();
    fs2::FileExt::try_lock_exclusive(&held).unwrap();
    assert!(!crate::file_guard::lock_soon(&open()));
    let gone = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(60));
        drop(held);
    });
    assert!(crate::file_guard::lock_soon(&open()));
    gone.join().unwrap();
    let _ = std::fs::remove_file(path);
}
/// A program that another test starts at this moment holds a copy of the lock until it runs.
fn soon_none(f: &Fixture, file: &str) -> bool {
    (0..50).any(|_| {
        f.edit(file).is_none() || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            false
        }
    })
}

fn rule(f: &Fixture, kind: &str, text: &str) {
    run(&f.base, &f.ws, &json!({"action":"rule","kind":kind,"text":text})).unwrap();
}
fn ready(f: &Fixture, id: &str) {
    run(&f.base, &f.ws, &json!({"action":"ready","id":id})).unwrap();
}
fn bash(f: &Fixture, command: &str) -> Option<Value> {
    hook(
        &bridge::session_dir(&f.base, 1).join("session.json"),
        &json!({"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":command},"cwd":f.ws}),
    )
}
fn denied(answer: &Option<Value>, rule: &str) {
    let v = answer.as_ref().expect("the rule must hold this back");
    let reason = v["hookSpecificOutput"]["permissionDecisionReason"]
        .as_str()
        .or_else(|| v["reason"].as_str())
        .unwrap_or("");
    assert_eq!(
        v["hookSpecificOutput"]["permissionDecision"].as_str().unwrap_or(v["decision"].as_str().unwrap_or("")),
        "deny"
    );
    assert!(reason.contains(rule), "{reason}");
    assert!(reason.starts_with("Never do this:"), "{reason}");
    assert!(reason.ends_with('.'), "{reason}");
    assert!(!reason[..reason.len() - 1].contains(". "), "{reason}");
}
#[test]
fn a_file_rule_holds_an_edit_back() {
    let f = Fixture::new();
    rule(&f, "file", "src");
    denied(&f.edit("src/a.txt"), "src");
    assert!(f.edit("src-other/a.txt").is_none());
    let shown = f.view();
    let message = shown["notices"][0]["message"].as_str().unwrap();
    assert!(message.contains("src"), "{message}");
}
#[test]
fn a_command_rule_reads_the_shell() {
    let f = Fixture::new();
    rule(&f, "command", "git push --force");
    for command in [
        "git push --force",
        "git push --force origin main",
        "echo ok && git push --force",
        "echo ok; git push --force",
        "git push --force | cat",
        "echo $(git push --force)",
        "bash -c 'git push --force'",
        "sudo git push --force",
        "/usr/bin/git push --force",
        "git push --force & echo ok",
        "powershell -Command \"git push --force\"",
        "cmd /c \"git push --force\"",
        "git push --force; Write-Output ok",
    ] {
        denied(&bash(&f, command), "git push --force");
    }
    assert!(bash(&f, "git push").is_none());
    assert!(bash(&f, "echo git push --force").is_none());
}
#[test]
fn ready_rules_switch_on_with_one_choice() {
    let f = Fixture::new();
    ready(&f, "force-push");
    denied(&bash(&f, "git push -f"), "force push");
    denied(&bash(&f, "git push -fu origin main"), "force push");
    denied(&bash(&f, "git push --force-with-lease"), "force push");
    assert!(bash(&f, "git push origin main").is_none());
    ready(&f, "delete-folders");
    denied(&bash(&f, "rm -rf build"), "whole folders");
    denied(&bash(&f, "rm -fr build"), "whole folders");
    denied(&bash(&f, "Remove-Item -Recurse build"), "whole folders");
    denied(&bash(&f, "rd /s /q build"), "whole folders");
    assert!(bash(&f, "rm notes.txt").is_none());
    ready(&f, "env");
    let read = hook(
        &bridge::session_dir(&f.base, 1).join("session.json"),
        &json!({"tool_name":"Read","tool_input":{"file_path":".env"}}),
    );
    denied(&read, ".env");
    denied(&f.edit(".env"), ".env");
    denied(&bash(&f, "cat .env"), ".env");
    denied(&bash(&f, "Get-Content .env"), ".env");
    denied(&bash(&f, "type .env"), ".env");
    assert!(hook(
        &bridge::session_dir(&f.base, 1).join("session.json"),
        &json!({"tool_name":"Read","tool_input":{"file_path":"src/a.txt"}})
    )
    .is_none());
}
#[test]
fn grok_hears_the_same_rule() {
    let f = Fixture::new();
    rule(&f, "command", "git push --force");
    let p = bridge::session_dir(&f.base, 1).join("session.json");
    let mut c: Value = serde_json::from_slice(&fs::read(&p).unwrap()).unwrap();
    c["provider"] = json!("grok");
    fs::write(&p, c.to_string()).unwrap();
    let v = hook(&p, &json!({"toolName":"run_terminal_command","toolInput":{"command":"sudo git push --force"}})).unwrap();
    assert_eq!(v["decision"], "deny");
    assert!(v["reason"].as_str().unwrap().contains("git push --force"));
}
#[test]
fn rules_hold_with_one_ai_and_survive_a_restart() {
    let mut f = Fixture::new();
    f.locks.pop();
    rule(&f, "file", "src/a.txt");
    denied(&f.edit("src/a.txt"), "src/a.txt");
    let again = run(&f.base, &f.ws, &json!({})).unwrap();
    assert_eq!(again["rules"].as_array().unwrap().len(), 1);
}
#[test]
fn an_ai_may_propose_a_rule_and_never_remove_one() {
    let f = Fixture::new();
    rule(&f, "command", "git push --force");
    let proposed = run(
        &f.base,
        &f.ws,
        &json!({"action":"propose","kind":"file","text":"secrets"}),
    )
    .unwrap();
    assert_eq!(proposed["rules"].as_array().unwrap().len(), 1);
    assert_eq!(proposed["proposed"].as_array().unwrap().len(), 1);
    assert!(run(&f.base, &f.ws, &json!({"action":"propose","kind":"drop","text":"git push --force"})).is_err());
    assert!(run(&f.base, &f.ws, &json!({"action":"accept"})).is_ok());
    assert_eq!(f.view()["rules"].as_array().unwrap().len(), 2);
    assert!(bash(&f, "git push --force").is_some());
}
#[test]
fn a_fault_lets_the_work_go_on_and_is_shown() {
    let f = Fixture::new();
    rule(&f, "command", "git push --force");
    f.view();
    let dir = directory(&f.base, &f.ws);
    let lock = fs::OpenOptions::new().read(true).write(true).open(dir.join("lock")).unwrap();
    assert!(lock_soon(&lock));
    assert!(bash(&f, "git push --force").is_none());
    drop(lock);
    let shown = f.view();
    let fault = shown["fault"].as_str().unwrap_or("");
    assert!(!fault.is_empty(), "{shown}");
}
#[test]
fn a_protected_file_change_is_shown_afterwards() {
    let f = Fixture::new();
    rule(&f, "file", "src/a.txt");
    changed(&f.base, &f.ws, &["src/a.txt".into()]);
    let v = f.view();
    assert_eq!(v["notices"][0]["kind"], "changed");
    assert!(v["notices"][0]["session"].is_null());
    let message = v["notices"][0]["message"].as_str().unwrap();
    assert!(message.replace('\\', "/").contains("src/a.txt"), "{message}");
    assert!(v["capabilities"].as_array().unwrap().iter().any(|c| c["provider"] == "codex" && c["mode"] == "after"));
    let limits = v["limitations"].as_array().unwrap().iter().filter_map(|l| l.as_str()).collect::<Vec<_>>().join(" ");
    assert!(limits.to_lowercase().contains("mistake"), "{limits}");
    assert!(limits.to_lowercase().contains("lock") || limits.to_lowercase().contains("not"), "{limits}");
}
#[test]
fn without_a_rule_a_shell_command_still_passes() {
    let f = Fixture::new();
    assert!(bash(&f, "git push --force").is_none());
    assert!(bash(&f, "echo changed > src/a.txt").is_none());
}

#[test]
fn command_table() {
    // ready id or user rule, tool, text, held
    let rows: &[(&str, &str, &str, bool)] = &[
        ("delete-folders", "Bash", "(cd a; rm -rf x)", true),
        ("delete-folders", "Bash", "{ rm -rf x; }", true),
        ("delete-folders", "Bash", "if true; then rm -rf x; fi", true),
        ("delete-folders", "Bash", "! rm -rf x", true),
        ("delete-folders", "Bash", "echo \"$(rm -rf x)\"", true),
        ("delete-folders", "Bash", "A=1 B=2 rm -rf x", true),
        ("delete-folders", "Bash", "sudo -u root rm -rf x", true),
        ("delete-folders", "Bash", "env -u A rm -rf x", true),
        ("delete-folders", "Bash", "timeout 60 rm -rf x", true),
        ("delete-folders", "Bash", "xargs rm -rf", true),
        ("delete-folders", "Bash", "find . -exec rm -rf {} +", true),
        ("delete-folders", "Bash", "find d -delete", true),
        ("delete-folders", "Bash", "rm -r -f x", true),
        ("delete-folders", "Bash", "rm x -rf", true),
        ("delete-folders", "Bash", "cmd /c \"rd /s /q x\"", true),
        ("delete-folders", "Bash", "powershell -NoProfile -Command \"Remove-Item x -Recurse -Force\"", true),
        ("delete-folders", "Bash", "Remove-Item -Recurse:$true x", true),
        ("delete-folders", "Bash", "rm -rf x <<'E'\nit's fine\nE", true),
        ("force-push", "Bash", "git -C dir push -f", true),
        ("force-push", "Bash", "git -c a=b push --force", true),
        ("force-push", "Bash", "git push origin +main", true),
        ("force-push", "Bash", "git push --force-with-lease=main", true),
        ("force-push", "Bash", "git push -u origin f", false),
        ("force-push", "Bash", "git commit -m \"push -f\"", false),
        ("force-push", "Bash", "git stash push -m x", false),
        ("force-push", "Bash", "echo \"git push --force\"", false),
        ("force-push", "Bash", "git log --grep push -f", false),
        ("env", "Bash", "source .env", true),
        ("env", "Bash", ". .env", true),
        ("env", "Bash", "cat ./.env", true),
        ("env", "Bash", "cp .env x", true),
        ("env", "Bash", "git add .env", true),
        ("env", "Bash", "cat > .env <<E\nA=1\nE", true),
        ("env", "Bash", "Get-Content .env", true),
        ("env", "Read", ".env.example", false),
        ("env", "Read", ".env.sample", false),
        ("env", "Read", ".env.template", false),
        ("env", "Edit", ".env.example", false),
        ("env", "Edit", ".env.sample", false),
        ("env", "Edit", ".env.template", false),
        ("env", "Bash", "cat .env.example", false),
        ("env", "Bash", "cat .env.sample", false),
        ("env", "Bash", "cat .env.template", false),
        ("env", "Bash", "grep .env README.md", false),
        ("env", "Bash", "echo \".env\"", false),
        ("src", "Bash", "echo x > src/a", true),
        ("src", "Bash", "cp y src/a", true),
        ("src", "Bash", "mv src/a b", true),
        ("src", "Bash", "sed -i s/a/b/ src/a", true),
        ("src", "Bash", "perl -pi -e x src/a", true),
        ("src", "Bash", "git checkout -- src/a", true),
        ("src", "Bash", "git restore src/a", true),
        ("src", "Bash", "git rm src/a", true),
        ("src", "Bash", "tee src/a", true),
        ("src", "Bash", "cat src/a > /tmp/x", false),
        ("src", "Bash", "cp src/a /tmp/x", false),
        ("src", "Bash", "grep x src/a 2>/dev/null", false),
        ("src", "Bash", "npm test > out.txt", false),
        ("rm -rf", "Bash", "rm -fr x", true),
        ("rm -rf", "Bash", "rm -r -f x", true),
        ("git push", "Bash", "git -C d push", true),
        ("npm run build", "Bash", "npm run build", true),
        ("npm run build", "Bash", "npm run build:prod", false),
        ("delete-folders", "Bash", "cat <<E\nhello\nE", false),
        ("delete-folders", "Bash", "rm -rf x \"unfinished", true),
        ("delete-folders", "Bash", "`rm -rf x`", true),
        ("delete-folders", "Bash", "bash -c 'rm -rf x'", true),
        ("delete-folders", "Bash", "bash -lc \"rm -rf x\"", true),
        ("delete-folders", "Bash", "/bin/rm -rf x", true),
        ("delete-folders", "Bash", "\\rm -rf x", true),
        ("delete-folders", "Bash", "rm --recursive --force x", true),
        ("delete-folders", "Bash", "rm -rf x&", true),
        ("delete-folders", "Bash", "A=$(rm -rf x)", true),
        ("delete-folders", "Bash", "nohup rm -rf x &", true),
        ("delete-folders", "Bash", "command rm -rf x", true),
        ("delete-folders", "Bash", "cd a && rm -rf x", true),
        ("delete-folders", "Bash", "npm test || rm -rf x", true),
        ("delete-folders", "Bash", "for d in a b; do rm -rf $d; done", true),
        ("delete-folders", "Bash", "rm \\\n -rf x", true),
        ("delete-folders", "Bash", "wsl.exe -e bash -c 'rm -rf x'", true),
        ("delete-folders", "Bash", "pwsh -c \"ri x -r -fo\"", true),
        ("delete-folders", "Bash", "echo rm -rf x", false),
        ("delete-folders", "Bash", "git commit -m \"rm -rf x is gone\"", false),
        ("delete-folders", "Bash", "rm file.txt", false),
        ("delete-folders", "Bash", "grep -rf words.txt .", false),
        ("delete-folders", "Bash", "ls -rf", false),
        ("delete-folders", "Bash", "docker run --rm -f x", false),
        ("delete-folders", "Bash", "# rm -rf x", false),
        ("force-push", "Bash", "git push origin main && git add -f x", false),
        ("force-push", "Bash", "/usr/bin/git push -f", true),
        ("env", "Bash", "cat packages/api/.env", true),
        ("env", "Bash", "node --env-file=.env app.js", true),
        ("env", "Bash", "cat .envrc", true),
        ("delete-folders", "Bash", "wsl -d Ubuntu -u me rm -rf x", true),
        ("delete-folders", "Bash", "bash -xc 'rm -rf x'", true),
        ("delete-folders", "PowerShell", "Remove-Item x `\n -Recurse -Force", true),
        ("delete-folders", "Bash", "wsl ls -la", false),
    ];
    let mut failed = vec![];
    for (rule, tool, text, hold) in rows {
        let f = Fixture::new();
        if *rule == "src" {
            run(&f.base, &f.ws, &json!({"action":"rule","kind":"file","text":"src"})).unwrap();
        } else if matches!(*rule, "delete-folders" | "force-push" | "env") {
            run(&f.base, &f.ws, &json!({"action":"ready","id":rule})).unwrap();
        } else {
            run(&f.base, &f.ws, &json!({"action":"rule","kind":"command","text":rule})).unwrap();
        }
        let event = if matches!(*tool,"Bash"|"PowerShell") {
            json!({"tool_name":tool,"tool_input":{"command":text},"cwd":f.ws})
        } else {
            json!({"tool_name":tool,"tool_input":{"file_path":text},"cwd":f.ws})
        };
        let answer = hook(&bridge::session_dir(&f.base, 1).join("session.json"), &event);
        let got = answer.is_some();
        if got != *hold {
            failed.push(format!("{rule} | {tool} | {text:?} | want held={hold} got held={got}"));
        }
        if *text == "cat <<E\nhello\nE" {
            let shown = f.view();
            let fault = shown["fault"].as_str().unwrap_or("");
            if !fault.is_empty() {
                failed.push(format!("ordinary heredoc showed a fault: {fault}"));
            }
        }
    }
    // More than 8 KB: judge the part that was read.
    {
        let f = Fixture::new();
        run(&f.base, &f.ws, &json!({"action":"ready","id":"delete-folders"})).unwrap();
        let mut text = String::from("rm -rf x ");
        text.push_str(&"a".repeat(9000));
        let answer = hook(
            &bridge::session_dir(&f.base, 1).join("session.json"),
            &json!({"tool_name":"Bash","tool_input":{"command":text},"cwd":f.ws}),
        );
        if answer.is_none() {
            failed.push("long command starting with rm -rf x was not held".into());
        }
    }
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}


#[test]
fn ordinary_command_arguments_keep_their_meaning() {
    let parsed=read_shell(r#"Get-Content "C:\work\README.md""#).unwrap();
    assert_eq!(parsed[0][1],r"C:\work\README.md");
}
#[test]
fn source_search_patterns_are_not_env_file_paths() {
    for text in [r#"rg -g "*.ts" -e ".env" src"#,r#"rg --glob=*.ts --regexp=.env src"#] {
        let parsed=read_shell(text).unwrap();
        assert!(!reads_or_writes_env(&parsed[0]),"{text}");
    }
}
#[test]
fn staging_is_not_a_write_to_the_working_file() {
    let parsed=read_shell("git add -- src/config.ts").unwrap();
    assert!(write_targets(&parsed[0]).is_empty());
}
#[test]
fn incomplete_ordinary_input_does_not_claim_a_complete_rule_check() {
    let f=Fixture::new(); let rules=vec![ready_rule("env").unwrap()];
    for text in ["echo hello \"unfinished".to_owned(),format!("echo {}","a".repeat(9000))] {
        assert!(held_by(&rules,&f.ws,&f.ws,&[],&[],Some(&text)).is_err());
    }
}


#[test]
fn powershell_quotes_keep_unc_and_expand_only_backtick_escapes() {
    let parsed=read_shell_with(r#"Get-Content "\\server\share\notes.txt""#,Shell::PowerShell).unwrap();
    assert_eq!(parsed[0][1],r"\\server\share\notes.txt");
    let parsed=read_shell_with(r#"Write-Output "hello`"there""#,Shell::PowerShell).unwrap();
    assert_eq!(parsed[0][1],"hello\"there");
    let parsed=read_shell_with("Write-Output 'it''s literal'",Shell::PowerShell).unwrap();
    assert_eq!(parsed[0][1],"it's literal");
}
#[test]
fn cmd_quotes_do_not_use_single_quote_or_backslash_escaping() {
    let parsed=read_shell_with(r#"type "\\server\share\notes.txt""#,Shell::Cmd).unwrap();
    assert_eq!(parsed[0][1],r"\\server\share\notes.txt");
    let parsed=read_shell_with("echo 'two words'",Shell::Cmd).unwrap();
    assert_eq!(parsed[0],vec!["echo","'two","words'"]);
    let parsed=read_shell_with("echo two^ words",Shell::Cmd).unwrap();
    assert_eq!(parsed[0],vec!["echo","two words"]);
}
#[test]
fn unknown_shell_does_not_claim_complete_inspection() {
    assert!(read_shell_with("echo hello",Shell::Unknown).unwrap().incomplete);
}

#[test]
fn shell_selection_uses_tool_or_explicit_shell() {
    assert!(command_shell(&json!({"tool_name":"PowerShell"}))==Shell::PowerShell);
    assert!(command_shell(&json!({"tool_name":"Bash"}))==Shell::Bash);
    assert!(command_shell(&json!({"tool_name":"exec_command","tool_input":{"shell":"C:\\Windows\\System32\\cmd.exe"}}))==Shell::Cmd);
    assert!(command_shell(&json!({"tool_name":"exec_command"}))==Shell::Unknown);
    let ps=read_shell_with("Write-Output before `\n after",Shell::PowerShell).unwrap();
    assert_eq!(ps[0],vec!["Write-Output","before","after"]);
    assert!(!ps.incomplete);
    assert!(read_shell_with("echo before `\n after",Shell::Bash).unwrap().incomplete);
}

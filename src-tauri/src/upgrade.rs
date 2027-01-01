//! TX 1.11 files must load in 2.0 without losing work or switching new features on.
#![cfg(test)]

use crate::{
    agent_accounts::Registry,
    asks, file_guard, live_speech, local_ai, machines::Coordinator, settings, terminal_board,
    workspace::Workspace,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::{
    fs,
    path::PathBuf,
    sync::Arc,
};

fn fixture(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/tx-111")
            .join(name),
    )
    .unwrap()
}

fn hash16(text: &str) -> String {
    sha2::Sha256::digest(text.as_bytes())
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct Place {
    root: PathBuf,
    data: PathBuf,
    project: PathBuf,
}

impl Place {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "tx-upgrade-111-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let data = root.join("data");
        let project = root.join("shop");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("cart.ts"), "export const n = 1;\n").unwrap();
        let project = fs::canonicalize(&project).unwrap();
        fs::write(data.join("settings.json"), fixture("settings.json")).unwrap();
        fs::write(data.join("recovery.json"), fixture("recovery.json")).unwrap();
        fs::create_dir_all(data.join("orchestration/accounts")).unwrap();
        fs::write(
            data.join("orchestration/accounts/accounts.json"),
            fixture("accounts.json"),
        )
        .unwrap();
        let sessions = data.join("terminal-sessions");
        fs::create_dir_all(&sessions).unwrap();
        let board_dir = sessions.join("boards").join(hash16(&project.to_string_lossy()));
        fs::create_dir_all(&board_dir).unwrap();
        let board = fixture("board.json").replace("WORKSPACE", &project.to_string_lossy().replace('\\', "\\\\"));
        fs::write(board_dir.join("recovery.json"), board).unwrap();
        let asks_dir = data.join("asks").join(hash16(&project.to_string_lossy()));
        fs::create_dir_all(asks_dir.join("jobs")).unwrap();
        fs::write(asks_dir.join("recovery.json"), fixture("asks.json")).unwrap();
        fs::create_dir_all(data.join("machines-v1")).unwrap();
        fs::write(data.join("machines-v1/state.json"), fixture("machines.json")).unwrap();
        Self {
            root,
            data,
            project,
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn machines(data: &std::path::Path) -> Arc<Coordinator> {
    Coordinator::open(data, Arc::new(|_, _| {})).unwrap()
}

/// 1.11 board tasks had no accepted, offer or history. Extra fields are ignored.
#[derive(Deserialize)]
struct Board111 {
    goal: String,
    tasks: Vec<Task111>,
}
#[derive(Deserialize)]
struct Task111 {
    title: String,
}

/// 1.11 plans had no event, drafts or events.
#[derive(Deserialize)]
struct Asks111 {
    plans: Vec<Plan111>,
    runs: Vec<Run111>,
}
#[derive(Deserialize)]
struct Plan111 {
    title: String,
}
#[derive(Deserialize)]
struct Run111 {
    answers: Vec<Answer111>,
}
#[derive(Deserialize)]
struct Answer111 {
    text: String,
}

/// 1.11 machines inbound had no link_endpoint. Extra fields are ignored.
#[derive(Deserialize)]
struct Machines111 {
    machine: Value,
    peers: Vec<Peer111>,
}
#[derive(Deserialize)]
struct Peer111 {
    name: String,
}

#[test]
fn tx_111_stores_load_and_keep_their_contents() {
    let f = Place::new();
    let settings = settings::load(&f.data).unwrap();
    assert_eq!(settings.terminal.scrollback, 4000);
    assert!(settings.editor.vim_mode);
    assert!(!settings.updates.enabled);
    let recovery = settings::read_recovery(&f.data).unwrap();
    // The shape that 1.11 wrote and src/recovery.ts reads.
    let drafts: serde_json::Value = serde_json::from_str(&recovery.text).unwrap();
    assert_eq!(drafts["version"], 1);
    assert_eq!((drafts["root"].as_str(), drafts["active"].as_str()), (Some("C:\\made-up\\shop"), Some("a.ts")));
    assert_eq!(drafts["tabs"][0]["text"], "const a = 1;\n");
    assert_eq!(drafts["tabs"][0]["dirty"], true);
    let accounts = Registry::open(f.data.join("orchestration/accounts"))
        .unwrap()
        .list()
        .unwrap();
    assert_eq!(accounts.accounts.len(), 2);
    assert_eq!(accounts.accounts[0].account.name, "Claude One");
    assert_eq!(accounts.accounts[1].account.permissions, "bypass");
    let board = terminal_board::user(&f.data.join("terminal-sessions"), &f.project, &json!({})).unwrap();
    assert_eq!(board["goal"], "Keep the cart");
    let titles: Vec<_> = board["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["title"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(titles, ["Add a total", "Write the note"]);
    let ws = Workspace::open(f.project.to_str().unwrap()).unwrap();
    let asks = asks::run(
        &f.data,
        &ws,
        &json!({"action":"view","accounts":[{"id":"c1","name":"Claude One","provider":"claude","authMode":"cli-current"}]}),
    )
    .unwrap();
    assert_eq!(asks["plans"][0]["title"], "Morning note");
    assert_eq!(asks["runs"][0]["answers"][0]["text"], "The cart keeps its items.");
    let machines = machines(&f.data);
    let view = machines.view().unwrap();
    assert_eq!(view["machine"]["id"], "pc-111");
    assert_eq!(view["peers"][0]["name"], "Laptop");
}

#[test]
fn starting_tx_2_on_111_files_does_not_switch_new_features_on() {
    let f = Place::new();
    let _ = settings::load(&f.data).unwrap();
    let _ = Registry::open(f.data.join("orchestration/accounts"))
        .unwrap()
        .list()
        .unwrap();
    let _ = terminal_board::user(&f.data.join("terminal-sessions"), &f.project, &json!({})).unwrap();
    let machines = machines(&f.data);
    let view = machines.view().unwrap();
    assert_eq!(view["on"], false, "sharing must stay off");
    assert_eq!(view["link"]["enabled"], false, "link must stay off");
    assert!(!machines.link_enabled());
    let speech = live_speech::change(&f.data, &json!({"action":"state"})).unwrap();
    assert_eq!(speech["hasKey"], false, "dictation must stay off");
    let local = local_ai::change(&f.data, &json!({"action":"view"})).unwrap();
    assert_eq!(local["setup"]["model"], "");
    assert_eq!(local["hears"], false);
    let guard = file_guard::run(&f.data.join("terminal-sessions"), &f.project, &json!({"action":"view"})).unwrap();
    assert_eq!(guard["enabled"], false, "file guard must stay off until two AIs are open or the user turns it on");
    assert_eq!(guard["open"], 0);
    assert!(!f.data.join("deepgram.dpapi").exists());
    assert!(!f.data.join("local-ai/setup.json").exists() || local["setup"]["model"] == "");
}

#[test]
fn files_tx_2_writes_after_loading_111_can_be_read_as_111_json() {
    let f = Place::new();
    let _ = settings::load(&f.data).unwrap();
    let _ = terminal_board::user(&f.data.join("terminal-sessions"), &f.project, &json!({"action":"view"})).unwrap();
    let ws = Workspace::open(f.project.to_str().unwrap()).unwrap();
    let _ = asks::run(
        &f.data,
        &ws,
        &json!({"action":"view","accounts":[{"id":"c1","name":"Claude One","provider":"claude","authMode":"cli-current"}]}),
    )
    .unwrap();
    let machines = machines(&f.data);
    let _ = machines.view().unwrap();
    let settings = settings::load(&f.data).unwrap();
    assert_eq!(settings.terminal.scrollback, 4000);
    assert!(settings.editor.vim_mode);
    let settings_json: Value = serde_json::from_str(&fs::read_to_string(f.data.join("settings.json")).unwrap()).unwrap();
    assert!(settings_json.get("fileGuard").is_none());
    assert!(settings_json.get("dictation").is_none());
    let accounts = Registry::open(f.data.join("orchestration/accounts"))
        .unwrap()
        .list()
        .unwrap();
    assert_eq!(accounts.accounts.len(), 2);
    let board_dir = f.data.join("terminal-sessions/boards").join(hash16(&f.project.to_string_lossy()));
    let board: Board111 =
        serde_json::from_str(&fs::read_to_string(board_dir.join("recovery.json")).unwrap()).unwrap();
    assert_eq!(board.goal, "Keep the cart");
    assert_eq!(board.tasks.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["Add a total", "Write the note"]);
    let asks_dir = f.data.join("asks").join(hash16(&f.project.to_string_lossy()));
    let asks: Asks111 =
        serde_json::from_str(&fs::read_to_string(asks_dir.join("recovery.json")).unwrap()).unwrap();
    assert_eq!(asks.plans[0].title, "Morning note");
    assert_eq!(asks.runs[0].answers[0].text, "The cart keeps its items.");
    let state: Machines111 =
        serde_json::from_str(&fs::read_to_string(f.data.join("machines-v1/state.json")).unwrap()).unwrap();
    assert_eq!(state.machine["id"], "pc-111");
    assert_eq!(state.peers[0].name, "Laptop");
}

//! What a project needs so that TX's features work in it: Git, a test command and one brief that every AI reads.
//! Looking changes nothing. Files are only added on the user's word, and never overwritten.
use crate::{challenge, services, workspace::Workspace};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, process::{Command, Stdio}};

fn git(root: &Path, args: &[&str]) -> bool {
    let mut command = Command::new("git");
    command.current_dir(dunce::simplified(root)).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    command.status().is_ok_and(|s| s.success())
}
fn there(root: &Path, name: &str) -> bool { fs::symlink_metadata(root.join(name)).is_ok() }

pub fn look(ws: &Workspace) -> Value {
    let root = ws.root();
    let (command, check) = challenge::detect(root);
    json!({
        "git": git(root, &["rev-parse", "--is-inside-work-tree"]),
        "commits": git(root, &["rev-parse", "--verify", "-q", "HEAD"]),
        // Codex reads AGENTS.md, Claude Code reads CLAUDE.md.
        "brief": there(root, "AGENTS.md") && there(root, "CLAUDE.md"),
        "command": command, "check": check,
    })
}
fn brief(name: &str, goal: &str, check: &str) -> String {
    let goal = if goal.is_empty() { "Describe here what this project is for, and what must never break." } else { goal };
    let test = if check.is_empty() { "Not set up yet. Write the command here once there are tests.".to_owned() } else { format!("Run all tests: `{check}`") };
    format!("# {name}\n\n{goal}\n\n## Test\n\n{test}\n\n## Working together\n\nMore than one AI may work in this project at the same time.\n\n- Before a larger change, say which files you will change.\n- Do not undo or reformat work that is not yours.\n- Say \"done\" only for what you ran, and name what you could not check.\n- Keep this file true: update it when a decision here changes.\n")
}
/// Add what is missing. Returns the names of what was added.
pub fn apply(ws: &Workspace, given: &Value) -> Result<Vec<String>, String> {
    let (root, mut added) = (ws.root(), vec![]);
    if given["git"] == true && !git(root, &["rev-parse", "--is-inside-work-tree"]) {
        if !git(root, &["init", "-q"]) { return Err("Git could not be set up here. Is Git installed?".into()); }
        added.push("Git".into());
    }
    if given["brief"] == true {
        let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Project".into());
        let own = brief(&name, given["goal"].as_str().unwrap_or("").trim(), &challenge::detect(root).1);
        // Whichever exists stays the one place; the other only points to it.
        let agents = if there(root, "CLAUDE.md") { "The instructions for this project are in CLAUDE.md. Read that file before you start.\n" } else { own.as_str() };
        for (file, text) in [("AGENTS.md", agents), ("CLAUDE.md", "@AGENTS.md\n")] {
            if there(root, file) { continue; }
            match services::replace_text(ws, file, None, Some((text, false)), |_| {})? { services::Replaced::Done(_) => added.push(file.into()), services::Replaced::Changed(_) => {} }
        }
    }
    Ok(added)
}
/// A plain new folder for a first conversation. No Git, subprocesses, or global identity changes.
pub fn create_plain(parent: &str, name: &str) -> Result<PathBuf, String> {
    let name=name.trim();
    if name.is_empty() || name.len()>80 || name.starts_with(['.', '-']) || name.ends_with(['.', ' ']) || name.chars().any(|c| c.is_control() || "/\\:*?\"<>|".contains(c)) {
        return Err("Choose a simple folder name without slashes or special characters.".into());
    }
    let parent=fs::canonicalize(parent).map_err(|_|"Choose an existing parent folder.")?;
    if !parent.is_dir(){return Err("Choose an existing parent folder.".into());}
    let root=parent.join(name);
    fs::create_dir(&root).map_err(|_|"Could not create that folder. It may already exist.")?;
    Ok(root)
}
/// A new folder with Git, the brief and a first commit. Returns its path, and what is still missing.
pub fn create(parent: &str, name: &str, goal: &str) -> Result<(PathBuf, String), String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 80 || name.starts_with(['.', '-']) || name.ends_with(['.', ' ']) || name.chars().any(|c| c.is_control() || "/\\:*?\"<>|".contains(c)) { return Err("Choose a name without / \\ : * ? \" < > | that does not start with a dot or dash.".into()); }
    let parent = fs::canonicalize(parent.trim()).map_err(|_| "The folder to create it in was not found.")?;
    let root = parent.join(name);
    fs::create_dir(&root).map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { format!("{name} already exists there. Open it instead.") } else { format!("Could not create the folder: {e}") })?;
    let done = (|| {
        let ws = Workspace::open(root.to_str().ok_or("The folder name must be Unicode.")?)?;
        // Its own repository, also inside a folder that belongs to another one.
        if !git(&root, &["init", "-q"]) { return Err("Git could not be set up. Is Git installed?".to_owned()); }
        fs::write(root.join(".gitignore"), "node_modules/\ntarget/\ndist/\n.venv/\n__pycache__/\n.env\n.env.*\n!.env.example\n.lean-ide-trash/\n").map_err(|e| e.to_string())?;
        apply(&ws, &json!({"brief": true, "goal": goal}))?;
        // Separate copies and comparisons need a starting point. Without a Git name and email this waits for the user.
        let made = git(&root, &["add", ".gitignore", "AGENTS.md", "CLAUDE.md"]) && git(&root, &["commit", "-q", "-m", "Start project"]);
        Ok(if made { String::new() } else { "Git could not make the first commit. Usually your name and email are not set in Git yet. Commit once yourself, then separate copies work too.".to_owned() })
    })();
    let note = done.map_err(|e: String| format!("{e} The new folder is at {}.", dunce::simplified(&root).display()))?;
    Ok((root, note))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_new_project_is_ready_and_an_existing_one_keeps_its_files() {
        let base = std::env::temp_dir().join(format!("ax-project-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let at = base.to_str().unwrap();
        let (root, note) = create(at, "my shop", "Sell \"tea\".").unwrap();
        assert_eq!(note.is_empty(), look(&Workspace::open(root.to_str().unwrap()).unwrap())["commits"] == true);
        assert!(fs::read_to_string(root.join("AGENTS.md")).unwrap().contains("# my shop\n\nSell \"tea\"."));
        assert!(root.join(".git").is_dir() && create(at, "my shop", "").unwrap_err().contains("already exists"));
        for bad in ["", "../x", "a/b", ".git", "-x", "a:b", "x."] { assert!(create(at, bad, "").is_err(), "{bad}"); }

        let old = base.join("old");
        fs::create_dir(&old).unwrap();
        fs::write(old.join("CLAUDE.md"), "mine").unwrap();
        fs::write(old.join("package.json"), r#"{"scripts":{"test":"vitest run"},"devDependencies":{"vitest":"1"}}"#).unwrap();
        let ws = Workspace::open(old.to_str().unwrap()).unwrap();
        assert_eq!(look(&ws), json!({"git": false, "commits": false, "brief": false, "command": "npx vitest run {test}", "check": "npm test"}));
        assert_eq!(apply(&ws, &json!({"git": true, "brief": true})).unwrap(), ["Git", "AGENTS.md"]);
        assert_eq!(fs::read_to_string(old.join("CLAUDE.md")).unwrap(), "mine");
        assert!(fs::read_to_string(old.join("AGENTS.md")).unwrap().contains("in CLAUDE.md"));
        assert_eq!(look(&ws)["brief"], true);
        assert!(apply(&ws, &json!({"git": true, "brief": true})).unwrap().is_empty());
        fs::remove_dir_all(base).unwrap();
    }
}

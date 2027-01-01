//! Fixed Git actions for the main window. No caller-supplied argv, shell, credentials or force-push mode.
use crate::{agent_process, settings, terminal_bridge, workspace::Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const STALE: &str = "The repository changed. Review this action again.";
const BUSY: &str = "Git is already working in this repository. Wait for it to finish.";
const LIMIT: u64 = 60;
/// The most that one question may answer.
const OUTPUT: u64 = 8 * 1024 * 1024;
/// How long a request waits for another one of this project.
const PATIENCE: Duration = Duration::from_secs(3);
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn remote_address(value: &str) -> String {
    if let Ok(mut url) = url::Url::parse(value) {
        let _ = url.set_username("");
        let _ = url.set_password(None);
        url.set_query(None);
        url.set_fragment(None);
        return url.to_string();
    }
    if value.contains("://") {
        return "Address unavailable".into();
    }
    if let Some((host, path)) = value.split_once(':') {
        if !host.contains('/') && host.len() > 1 {
            return format!(
                "{}:{}",
                host.rsplit('@').next().unwrap_or(host),
                path.split(['?', '#']).next().unwrap_or("")
            );
        }
    }
    value.to_owned()
}
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| format!("Choose {key} first."))
}
fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn token(s: &str) -> bool {
    !s.is_empty() && s.len() < 100 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
fn name(s: &str) -> Result<(), String> {
    if s.is_empty() || s.len() > 240 || s.starts_with('-') || s.contains(['\0', '\n', '\r']) {
        Err("Choose a valid name.".into())
    } else {
        Ok(())
    }
}
fn git_program(root: &Path) -> Result<PathBuf, String> {
    for dir in std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()) {
        if !dir.is_absolute() {
            continue;
        }
        let path = dir.join(if cfg!(windows) { "git.exe" } else { "git" });
        if let Ok(path) = fs::canonicalize(path) {
            if path.is_file() && !path.starts_with(root) {
                return Ok(path);
            }
        }
    }
    Err("Install Git, then reopen TX.".into())
}
/// The user's own environment without the settings of another Git. Windows adds hidden entries such as `=C:` when TX
/// was started from a command prompt. Those cannot be passed on.
fn inherited(all: impl Iterator<Item = (std::ffi::OsString, std::ffi::OsString)>) -> BTreeMap<String, String> {
    all.filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .filter(|(k, v)| !k.is_empty() && k.len() <= 256 && v.len() <= 65536 && !k.contains('=') && !k.starts_with("GIT_"))
        .take(agent_process::MAX_ENV - 32)
        .collect()
}
#[derive(Clone)]
struct Git {
    root: PathBuf,
    program: PathBuf,
    cancel: Arc<AtomicBool>,
    deadline: Instant,
    interactive: bool,
    /// Only looks. It needs no helper process that could stop a whole tree of programs.
    reading: bool,
}
impl Git {
    fn for_sign_in(&self) -> Self {
        let mut git = self.clone();
        git.interactive = true;
        git.reading = false;
        git.deadline = Instant::now() + Duration::from_secs(180);
        git
    }
    fn new(root: &Path, cancel: Arc<AtomicBool>) -> Result<Self, String> {
        Ok(Self {
            root: root.into(),
            program: git_program(root)?,
            cancel,
            deadline: Instant::now() + Duration::from_secs(LIMIT),
            interactive: false,
            reading: true,
        })
    }
    fn raw(&self, args: &[String]) -> Result<agent_process::ProcessResult, String> {
        self.raw_input(args, String::new())
    }
    fn raw_input(
        &self,
        args: &[String],
        input: String,
    ) -> Result<agent_process::ProcessResult, String> {
        if self.cancel.load(Ordering::Acquire) || Instant::now() >= self.deadline {
            return Err(
                "Git was stopped or took too long. Check its status before trying again.".into(),
            );
        }
        let mut env = inherited(std::env::vars_os());
        for key in ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS"] {
            if let Ok(value) = std::env::var(key) {
                env.insert(key.into(), value);
            }
        }
        for (k, v) in [
            ("GIT_TERMINAL_PROMPT", "0"),
            (
                "GCM_INTERACTIVE",
                if self.interactive { "Auto" } else { "Never" },
            ),
            ("GIT_EDITOR", ":"),
            ("GIT_SEQUENCE_EDITOR", ":"),
            ("GIT_PAGER", "cat"),
            ("LC_ALL", "C"),
        ] {
            env.insert(k.into(), v.into());
        }
        // Stash builds its own pathspecs internally; make only caller-selected paths literal.
        if args.first().is_some_and(|s| {
            matches!(
                s.as_str(),
                "add" | "reset" | "rm" | "restore" | "checkout" | "ls-files"
            )
        }) {
            env.insert("GIT_LITERAL_PATHSPECS".into(), "1".into());
        }
        let mut fixed = vec![
            "--no-pager".into(),
            "-c".into(),
            "core.fsmonitor=false".into(),
            "-c".into(),
            "core.quotePath=false".into(),
            "-c".into(),
            "color.ui=false".into(),
        ];
        fixed.extend_from_slice(args);
        if self.reading && input.is_empty() {
            // Git would otherwise tidy its index on the way, and stand in the way of an AI that commits now.
            env.insert("GIT_OPTIONAL_LOCKS".into(), "0".into());
            return self.look(&fixed, &env);
        }
        agent_process::run(
            agent_process::Request {
                program: self.program.clone(),
                args: fixed,
                cwd: self.root.clone(),
                env,
                remove_env: vec![],
                stdin: input,
                timeout_seconds: self
                    .deadline
                    .saturating_duration_since(Instant::now())
                    .as_secs()
                    .max(1),
            },
            self.cancel.clone(),
        )
        .map_err(|_| "Git could not finish. Check its status and try again.".into())
    }
    /// Runs Git itself, for questions that change nothing. Every start of a program costs time on Windows.
    fn look(
        &self,
        args: &[String],
        env: &BTreeMap<String, String>,
    ) -> Result<agent_process::ProcessResult, String> {
        const LATE: &str = "Git could not finish. Check its status and try again.";
        let mut command = std::process::Command::new(&self.program);
        command
            .args(args)
            .current_dir(dunce::simplified(&self.root))
            .env_clear()
            .envs(env)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_| LATE)?;
        let (sender, parts) = std::sync::mpsc::channel();
        let read = |mut from: Box<dyn std::io::Read + Send>, first: bool| {
            let sender = sender.clone();
            std::thread::spawn(move || {
                let mut all = vec![];
                let done = std::io::Read::take(&mut from, OUTPUT + 1).read_to_end(&mut all);
                let _ = sender.send((first, done.is_ok() && all.len() as u64 <= OUTPUT, all));
            });
        };
        read(Box::new(child.stdout.take().ok_or(LATE)?), true);
        read(Box::new(child.stderr.take().ok_or(LATE)?), false);
        let (mut stdout, mut stderr) = (vec![], vec![]);
        let mut whole = true;
        for _ in 0..2 {
            match parts.recv_timeout(self.deadline.saturating_duration_since(Instant::now())) {
                Ok((first, true, all)) => *(if first { &mut stdout } else { &mut stderr }) = all,
                _ => { whole = false; break; }
            }
        }
        let status = loop {
            match child.try_wait().map_err(|_| LATE)? {
                Some(status) => break status,
                None if whole && Instant::now() < self.deadline => std::thread::sleep(Duration::from_millis(1)),
                None => { let _ = child.kill(); let _ = child.wait(); return Err(LATE.into()); }
            }
        };
        if !whole { return Err(LATE.into()); }
        Ok(agent_process::ProcessResult {
            exit_code: status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr: String::from_utf8_lossy(&stderr).into_owned(),
            cancelled: false,
        })
    }
    fn run(&self, args: &[&str]) -> Result<String, String> {
        self.strings(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }
    fn strings(&self, args: &[String]) -> Result<String, String> {
        let r = self.raw(args)?;
        if r.cancelled {
            return Err("Git was stopped. Check its status before continuing.".into());
        }
        if r.exit_code != 0 {
            return Err(friendly(&r.stderr));
        }
        Ok(r.stdout)
    }
    fn maybe(&self, args: &[&str]) -> Option<String> {
        self.run(args).ok()
    }
    fn resolve(&self, value: &str) -> Result<String, String> {
        name(value)?;
        let s = self.run(&[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{value}^{{commit}}"),
        ])?;
        let s = s.trim();
        if oid(s) {
            Ok(s.into())
        } else {
            Err("Choose a valid commit or branch.".into())
        }
    }
}
fn friendly(stderr: &str) -> String {
    let s = stderr.to_lowercase();
    if s.contains("authentication")
        || s.contains("could not read username")
        || s.contains("permission denied")
    {
        "Git could not sign in. Sign in with Git, then try again."
    } else if s.contains("conflict") || s.contains("unmerged") {
        "Git needs help with conflicting files. Open Conflicts to continue or abort."
    } else if s.contains("non-fast-forward")
        || s.contains("fetch first")
        || s.contains("stale info")
    {
        "The remote changed. Fetch and review the push again."
    } else if s.contains("nothing to commit") {
        "There are no staged changes to commit."
    } else if s.contains("would be overwritten") || s.contains("local changes") {
        "Your files need attention first. Commit or save them in a stash, then try again."
    } else if s.contains("identity unknown") || s.contains("unable to auto-detect email") {
        "Set your name and email in Git before committing."
    } else {
        "Git could not finish this action. Check Status for conflicts or unfinished work."
    }
    .into()
}
#[derive(Clone)]
struct Repo {
    git: Git,
    common: PathBuf,
    gitdir: PathBuf,
    store: PathBuf,
    id: String,
}
impl Repo {
    fn open(base: &Path, ws: &Workspace, cancel: Arc<AtomicBool>) -> Result<Self, String> {
        let git = Git::new(ws.root(), cancel)?;
        let places = git.run(&["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--absolute-git-dir"])?;
        let mut places = places.lines().map(|p| fs::canonicalize(p.trim()));
        let mut place = || places.next().and_then(Result::ok);
        if place().as_deref() != Some(ws.root()) {
            return Err("Open the repository's main folder to use these Git actions.".into());
        }
        let common = place().ok_or("Git's shared folder is unavailable")?;
        let gitdir = place().ok_or("Git's folder is unavailable")?;
        let id = hash(common.to_string_lossy().as_bytes());
        let store = base.join("git-control").join(&id);
        fs::create_dir_all(&store).map_err(|_| "TX cannot save Git recovery records")?;
        if fs::canonicalize(&store)
            .map_err(|_| "Recovery folder unavailable")?
            .starts_with(ws.root())
        {
            return Err("Git recovery records must be outside the project.".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&store, fs::Permissions::from_mode(0o700))
                .map_err(|_| "Cannot protect recovery records")?;
        }
        Ok(Self {
            git,
            common,
            gitdir,
            store,
            id,
        })
    }
    /// Alone: for everything that changes something.
    fn lock(&self) -> Result<fs::File, String> { self.locked(PATIENCE, |f| fs2::FileExt::try_lock_exclusive(f).is_ok()) }
    /// Together with others who only look, but never while something changes.
    fn lock_reading(&self) -> Result<fs::File, String> { self.locked(PATIENCE, |f| fs2::FileExt::try_lock_shared(f).is_ok()) }
    fn locked(&self, patience: Duration, take: impl Fn(&fs::File) -> bool) -> Result<fs::File, String> {
        let f = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.store.join("operation.lock"))
            .map_err(|_| BUSY)?;
        let until = Instant::now() + patience;
        while !take(&f) {
            if Instant::now() >= until { return Err(BUSY.into()); }
            std::thread::sleep(Duration::from_millis(15));
        }
        Ok(f)
    }
    fn head(&self) -> Option<String> {
        self.git
            .maybe(&["rev-parse", "--verify", "HEAD"])
            .map(|s| s.trim().to_owned())
            .filter(|s| oid(s))
    }
    fn branch(&self) -> Option<String> {
        self.git
            .maybe(&["symbolic-ref", "--short", "HEAD"])
            .map(|s| s.trim().into())
    }
    fn operation(&self) -> Option<&'static str> {
        if self.gitdir.join("rebase-merge").exists() || self.gitdir.join("rebase-apply").exists() {
            Some("rebase")
        } else if self.gitdir.join("MERGE_HEAD").exists() {
            Some("merge")
        } else if self.gitdir.join("CHERRY_PICK_HEAD").exists() {
            Some("cherryPick")
        } else if self.gitdir.join("REVERT_HEAD").exists() {
            Some("revert")
        } else {
            None
        }
    }
    fn refs(&self) -> Result<String, String> {
        self.git.run(&[
            "for-each-ref",
            "--format=%(refname) %(objectname)",
            "refs/heads",
            "refs/tags",
            "refs/remotes",
            "refs/stash",
        ])
    }
    fn paths(&self) -> Result<Vec<String>, String> {
        let s = self.git.run(&[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ])?;
        let all: BTreeSet<_> = s
            .split('\0')
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect();
        if all.len() > 20000 {
            return Err(
                "There are too many files for a safe Git action. Ignore generated files first."
                    .into(),
            );
        }
        Ok(all.into_iter().collect())
    }
    fn path(&self, s: &str) -> Result<PathBuf, String> {
        name(s)?;
        if s.contains(['\\', ':'])
            || Path::new(s).is_absolute()
            || Path::new(s)
                .components()
                .any(|p| !matches!(p, Component::Normal(_)))
            || s.split('/').any(|p| p.eq_ignore_ascii_case(".git"))
        {
            return Err("Choose a file inside this project.".into());
        }
        let mut at = self.git.root.clone();
        for part in Path::new(s).components() {
            at.push(part);
            if let Ok(m) = fs::symlink_metadata(&at) {
                if m.file_type().is_symlink() {
                    return Err("TX cannot change a path through a linked file or folder.".into());
                }
                if m.is_file() && at != self.git.root.join(s) {
                    return Err("A file is in the way of this folder. Move it aside first.".into());
                }
            }
        }
        Ok(at)
    }
    fn fingerprint(&self) -> Result<String, String> {
        let mut h = Sha256::new();
        h.update(self.refs()?);
        h.update(
            self.git
                .run(&["status", "--porcelain=v1", "-z", "--untracked-files=all"])?,
        );
        for p in [
            self.gitdir.join("HEAD"),
            self.gitdir.join("index"),
            self.common.join("config"),
            self.gitdir.join("config.worktree"),
            self.common.join("logs/refs/stash"),
        ] {
            h.update(fs::read(p).unwrap_or_default());
        }
        let mut total = 0u64;
        for path in self.paths()? {
            h.update(&path);
            let at = self.path(&path)?;
            if at.is_file() {
                let m = fs::metadata(&at).map_err(|_| STALE)?;
                total += m.len();
                if total > 256 * 1024 * 1024 {
                    return Err("These files are too large for a safe Git preview.".into());
                }
                let mut f = fs::File::open(at).map_err(|_| STALE)?;
                let mut b = [0; 65536];
                loop {
                    let n = f.read(&mut b).map_err(|_| STALE)?;
                    if n == 0 {
                        break;
                    }
                    h.update(&b[..n]);
                }
            }
        }
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }
    fn fingerprint_for(&self, args: &Value) -> Result<String, String> {
        let mut h = Sha256::new();
        h.update(self.fingerprint()?);
        let mut total = 0u64;
        for p in args["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|p| *p != ".")
        {
            h.update(p);
            let at = self.path(p)?;
            if at.is_file() {
                let m = fs::metadata(&at).map_err(|_| STALE)?;
                total += m.len();
                if total > 128 * 1024 * 1024 {
                    return Err("These selected files are too large for a safe preview.".into());
                }
                h.update(fs::read(at).map_err(|_| STALE)?);
            } else {
                h.update(b"missing");
            }
        }
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }
    fn remote(&self, name_: &str, push: bool) -> Result<(String, String), String> {
        name(name_)?;
        if !self.git.run(&["remote"])?.lines().any(|n| n == name_) {
            return Err("Choose a configured remote.".into());
        }
        self.address(name_, push)
    }
    /// For a name that Git itself just gave.
    fn address(&self, name_: &str, push: bool) -> Result<(String, String), String> {
        let args = if push {
            vec!["remote", "get-url", "--push", "--all", name_]
        } else {
            vec!["remote", "get-url", "--all", name_]
        };
        let urls = self.git.run(&args)?;
        if urls.lines().count() != 1 {
            return Err(
                "This remote has several addresses. Choose a remote with one destination.".into(),
            );
        }
        let url = urls.trim().to_owned();
        if url.starts_with("ext::") || url.starts_with('-') {
            return Err("This remote transport is not supported by TX.".into());
        }
        let host = url::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
            .or_else(|| {
                url.split_once(':')
                    .filter(|(h, _)| !h.contains('/') && h.len() > 1)
                    .map(|(h, _)| h.rsplit('@').next().unwrap_or(h).to_owned())
            })
            .unwrap_or_else(|| "Local repository".into());
        Ok((url, host))
    }
    fn remote_oid(
        &self,
        remote: &str,
        reference: &str,
        push: bool,
    ) -> Result<Option<String>, String> {
        let (url, _) = self.remote(remote, push)?;
        let s = self.git.run(&["ls-remote", "--refs", &url, reference])?;
        Ok(s.lines()
            .find_map(|l| {
                l.split_once('\t')
                    .filter(|(_, r)| *r == reference)
                    .map(|(id, _)| id.to_owned())
            })
            .filter(|s| oid(s)))
    }
    fn ref_name(&self, s: &str) -> Result<(), String> {
        name(s)?;
        self.git
            .run(&["check-ref-format", &format!("refs/heads/{s}")])
            .map(|_| ())
    }
    fn other_worktree(&self, branch: &str) -> Result<bool, String> {
        let text = self.git.run(&["worktree", "list", "--porcelain"])?;
        Ok(text.split("\n\n").any(|b| {
            b.lines()
                .any(|l| l == format!("branch refs/heads/{branch}"))
                && !b.lines().any(|l| {
                    l.strip_prefix("worktree ")
                        .and_then(|p| fs::canonicalize(p).ok())
                        .as_deref()
                        == Some(self.git.root.as_path())
                })
        }))
    }
}
fn active_ais(base: &Path, root: &Path) -> Vec<Value> {
    let sessions = base.join("terminal-sessions");
    fs::read_dir(&sessions)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u64>().ok())
        .filter(|id| terminal_bridge::running(&sessions, *id))
        .filter_map(|id| terminal_bridge::config(&sessions, id))
        .filter(|c| c.folder.as_deref().unwrap_or(&c.workspace) == root)
        .map(|c| json!({"sessionId":c.session,"name":c.name.unwrap_or(c.provider)}))
        .collect()
}
fn level(op: &str) -> Result<&'static str, String> {
    match op {
        "add" | "unstage" | "fetch" | "branchCreate" | "tagCreate" => Ok("now"),
        "commit" | "amend" | "pull" | "push" | "branchSwitch" | "branchRename" | "branchDelete"
        | "merge" | "rebase" | "conflictTake" | "continue" | "abort" | "stashSave"
        | "stashApply" | "stashDrop" | "tagDelete" | "undoCommit" | "discard" | "cherryPick"
        | "revert" | "recover" => Ok("confirm"),
        _ => Err("TX does not support that Git action.".into()),
    }
}
fn needs_checkpoint(op: &str) -> bool {
    !matches!(op, "fetch" | "push" | "branchCreate" | "tagCreate")
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    plan_id: String,
    operation: String,
    args: Value,
    level: String,
    expires_at: u64,
    summary: String,
    details: Value,
    active_ais: Vec<Value>,
    checkpoint_required: bool,
    root: PathBuf,
    fingerprint: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    job_id: String,
    state: String,
    message: String,
    checkpoint_id: Option<String>,
    result: Value,
    root: PathBuf,
    #[serde(default)]
    at: u64,
}
static JOBS: Mutex<BTreeMap<String, Arc<AtomicBool>>> = Mutex::new(BTreeMap::new());
fn save(path: &Path, value: &impl Serialize) -> Result<(), String> {
    settings::write_recovery(
        path,
        &serde_json::to_string(value).map_err(|_| "Could not save Git state")?,
    )
    .map_err(|_| "Could not save Git state".into())
}
fn load<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    serde_json::from_str(
        &settings::read_recovery(path)
            .map_err(|_| "This Git request is no longer available")?
            .text,
    )
    .map_err(|_| "This Git request is damaged".into())
}
fn plan_path(repo: &Repo, id: &str) -> Result<PathBuf, String> {
    if !token(id) {
        return Err("Invalid Git request.".into());
    }
    Ok(repo.store.join(format!("plan-{id}")))
}
fn job_path(repo: &Repo, id: &str) -> Result<PathBuf, String> {
    if !token(id) {
        return Err("Invalid Git job.".into());
    }
    Ok(repo.store.join(format!("job-{id}")))
}

const RECOVERY_BYTES: u64 = 1024 * 1024 * 1024;
const CHECKPOINT_RESERVE: u64 = 160 * 1024 * 1024;
const RECORD_TTL: u64 = 7 * 86400;
fn storage_bytes(path: &Path) -> Result<u64, String> {
    let meta =
        fs::symlink_metadata(path).map_err(|_| "TX cannot inspect its Git recovery storage")?;
    if meta.file_type().is_symlink() {
        return Err("Git recovery storage contains a link. Nothing was cleaned.".into());
    }
    if meta.is_file() {
        return Ok(meta.len());
    }
    let mut total = 0u64;
    for entry in fs::read_dir(path).map_err(|_| "Cannot read Git recovery storage")? {
        total = total.saturating_add(storage_bytes(
            &entry
                .map_err(|_| "Cannot read Git recovery storage")?
                .path(),
        )?);
    }
    Ok(total)
}
fn remove_owned_record(repo: &Repo, path: &Path) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid recovery path")?;
    if parent != repo.store && parent != repo.store.join("blobs") {
        return Err("Invalid recovery path.".into());
    }
    storage_bytes(path)?; // Refuse links at any depth before removal.
    if !fs::canonicalize(path)
        .map_err(|_| "Recovery path unavailable")?
        .starts_with(fs::canonicalize(&repo.store).map_err(|_| "Recovery folder unavailable")?)
    {
        return Err("Invalid recovery path.".into());
    }
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
    .map_err(|_| "TX could not remove an old Git recovery record".into())
}
fn operation_unfinished(repo: &Repo, root: &Path) -> bool {
    if root == repo.git.root {
        return repo.operation().is_some();
    }
    let result = (|| -> Result<bool, String> {
        let git = Git::new(root, Arc::new(AtomicBool::new(false)))?;
        let common = fs::canonicalize(
            git.run(&["rev-parse", "--path-format=absolute", "--git-common-dir"])?
                .trim(),
        )
        .map_err(|_| "Copy unavailable")?;
        if common != repo.common {
            return Err("Copy no longer belongs to this repository".into());
        }
        let dir = PathBuf::from(git.run(&["rev-parse", "--absolute-git-dir"])?.trim());
        Ok([
            "rebase-merge",
            "rebase-apply",
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
        ]
        .iter()
        .any(|p| dir.join(p).exists()))
    })();
    result.unwrap_or(true)
}
fn collect_unused_blobs(
    repo: &Repo,
    checkpoints: &[(PathBuf, Checkpoint)],
    unknown: bool,
) -> Result<(), String> {
    if unknown {
        return Ok(());
    }
    let mut used = BTreeSet::new();
    for (_, cp) in checkpoints {
        for file in cp
            .files
            .values()
            .chain(cp.metadata.values())
            .chain(std::iter::once(&cp.stash_log))
        {
            if let Some(blob) = &file.blob {
                used.insert(blob.clone());
            }
        }
    }
    let dir = repo.store.join("blobs");
    if !dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(&dir).map_err(|_| "Cannot read checkpoint files")? {
        let entry = entry.map_err(|_| "Cannot read checkpoint files")?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if oid(&name) && !used.contains(&name) {
            remove_owned_record(repo, &entry.path())?;
        }
    }
    Ok(())
}
/// Called with the common-repository lock. Unknown or unfinished records are never discarded.
fn cleanup_storage(repo: &Repo, reserve: u64, keep: Option<&str>) -> Result<bool, String> {
    let mut protected: BTreeSet<String> = keep.map(str::to_owned).into_iter().collect();
    let mut checkpoints = vec![];
    let mut unknown = false;
    let mut unfinished = BTreeMap::new();
    for entry in fs::read_dir(&repo.store).map_err(|_| "Cannot read Git recovery records")? {
        let entry = entry.map_err(|_| "Cannot read Git recovery records")?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("checkpoint-") {
            match load::<Checkpoint>(&entry.path().join("record")) {
                Ok(cp) if name == format!("checkpoint-{}", cp.id) && token(&cp.id) => {
                    checkpoints.push((entry.path(), cp))
                }
                _ => unknown = true,
            }
            continue;
        }
        if !["job-", "page-", "used-", "plan-"]
            .iter()
            .any(|p| name.strip_prefix(p).is_some_and(token))
        {
            continue;
        }
        let Ok(value) = load::<Value>(&entry.path()) else {
            continue;
        };
        let mut pending = false;
        if name.starts_with("job-") {
            if let Ok(job) = serde_json::from_value::<Job>(value.clone()) {
                let open = *unfinished
                    .entry(job.root.clone())
                    .or_insert_with(|| operation_unfinished(repo, &job.root));
                pending = matches!(job.state.as_str(), "running" | "interrupted")
                    || (job.result["operation"].is_string()
                        && job.result["operation"] != "signIn"
                        && open);
                if pending {
                    if let Some(cp) = job.checkpoint_id {
                        protected.insert(cp);
                    }
                }
            } else {
                continue;
            }
        }
        let at = value["at"]
            .as_u64()
            .filter(|t| *t > 0)
            .or_else(|| value["expiresAt"].as_u64().map(|t| t.saturating_sub(600)))
            .or_else(|| {
                fs::metadata(entry.path())
                    .ok()?
                    .modified()
                    .ok()?
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|v| v.as_secs())
            })
            .unwrap_or(now());
        if !pending && now().saturating_sub(at) > RECORD_TTL {
            remove_owned_record(repo, &entry.path())?;
        }
    }
    checkpoints.sort_by(|a, b| b.1.at.cmp(&a.1.at).then_with(|| a.1.id.cmp(&b.1.id)));
    let mut seen_roots = BTreeSet::new();
    for (_, cp) in &checkpoints {
        let open = *unfinished
            .entry(cp.root.clone())
            .or_insert_with(|| operation_unfinished(repo, &cp.root));
        if open && (cp.operation.is_some() || seen_roots.insert(cp.root.clone())) {
            protected.insert(cp.id.clone());
        }
    }
    collect_unused_blobs(repo, &checkpoints, unknown)?;
    let max_count = if reserve == CHECKPOINT_RESERVE {
        29
    } else {
        30
    };
    loop {
        let bytes = storage_bytes(&repo.store)?;
        if checkpoints.len() <= max_count && bytes.saturating_add(reserve) <= RECOVERY_BYTES {
            return Ok(true);
        }
        let Some(index) = checkpoints
            .iter()
            .rposition(|(_, cp)| !protected.contains(&cp.id))
        else {
            return Ok(false);
        };
        let (path, cp) = &checkpoints[index];
        delete_refs(repo, &format!("refs/tx/recovery/{}/", cp.id))?;
        remove_owned_record(repo, path)?;
        checkpoints.remove(index);
        collect_unused_blobs(repo, &checkpoints, unknown)?;
    }
}

fn status(repo: &Repo, base: &Path) -> Result<Value, String> {
    // One question for all of it: files, commit, branch and how far it is from the online one.
    let raw = repo
        .git
        .run(&["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])?;
    let mut records = raw.split('\0').filter(|s| !s.is_empty());
    let mut files = vec![];
    let (mut head, mut branch, mut upstream, mut counts) = (None, None, None, None);
    while let Some(row) = records.next() {
        if let Some(about) = row.strip_prefix("# branch.") {
            match about.split_once(' ') {
                Some(("oid", v)) => head = oid(v).then(|| v.to_owned()),
                Some(("head", v)) => branch = (v != "(detached)").then(|| v.to_owned()),
                Some(("upstream", v)) => upstream = Some(v.to_owned()),
                Some(("ab", v)) => counts = Some(v.split(' ').filter_map(|n| n.get(1..)?.parse::<u64>().ok()).collect::<Vec<_>>()),
                _ => {}
            }
            continue;
        }
        // The path comes after a fixed number of fields, and may hold spaces itself.
        let fields = match row.as_bytes()[0] { b'1' => 8, b'2' => 9, b'u' => 10, b'?' => 1, _ => continue };
        let Some(path) = row.splitn(fields + 1, ' ').nth(fields) else { continue };
        let state = if fields == 1 { "??".to_owned() } else { row.get(2..4).unwrap_or("..").replace('.', " ") };
        files.push(json!({"path":path,"index":&state[..1],"worktree":&state[1..],"conflict":fields == 10}));
        // The old name of a renamed file.
        if fields == 9 { records.next(); }
    }
    // Without numbers the online branch that it follows does not exist any more.
    if counts.is_none() { upstream = None; }
    Ok(
        json!({"head":head,"branch":branch,"unborn":head.is_none(),"detached":branch.is_none(),"upstream":upstream,"ahead":counts.as_ref().and_then(|v|v.first()),"behind":counts.as_ref().and_then(|v|v.get(1)),"remoteState":"lastFetched","files":files,"operation":repo.operation(),"activeAis":active_ais(base,&repo.git.root),"repository":repo.id}),
    )
}

#[derive(Clone, Serialize, Deserialize)]
struct SavedFile {
    blob: Option<String>,
    mode: u32,
}
#[derive(Clone, Serialize, Deserialize)]
struct Checkpoint {
    id: String,
    at: u64,
    label: String,
    root: PathBuf,
    head: Option<String>,
    symbolic: Option<String>,
    refs: BTreeMap<String, String>,
    files: BTreeMap<String, SavedFile>,
    metadata: BTreeMap<String, SavedFile>,
    stash_log: SavedFile,
    operation: Option<String>,
}
fn checkpoint_dir(repo: &Repo, id: &str) -> Result<PathBuf, String> {
    if !token(id) {
        return Err("Invalid checkpoint.".into());
    }
    Ok(repo.store.join(format!("checkpoint-{id}")))
}
fn put_file(dir: &Path, at: &Path, total: &mut u64) -> Result<SavedFile, String> {
    let meta = match fs::symlink_metadata(at) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(SavedFile {
                blob: None,
                mode: 0,
            })
        }
        Err(_) => return Err("TX cannot read a file needed for recovery.".into()),
    };
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("TX cannot safely checkpoint a linked file or folder.".into());
    }
    *total += meta.len();
    if *total > 128 * 1024 * 1024 {
        return Err(
            "These changes are too large for a complete checkpoint. Nothing was changed.".into(),
        );
    }
    let bytes = fs::read(at).map_err(|_| "TX cannot read a file needed for recovery")?;
    let id = hash(&bytes);
    fs::write(dir.join(&id), bytes).map_err(|_| "TX cannot save this checkpoint")?;
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode()
    };
    #[cfg(not(unix))]
    let mode = u32::from(meta.permissions().readonly());
    Ok(SavedFile {
        blob: Some(id),
        mode,
    })
}
const META: &[&str] = &[
    "index",
    "MERGE_HEAD",
    "MERGE_MSG",
    "MERGE_MODE",
    "ORIG_HEAD",
    "REBASE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "AUTO_MERGE",
    "sequencer",
    "rebase-merge",
    "rebase-apply",
];
fn checked_metadata(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut path = root.to_path_buf();
    for part in Path::new(relative).components() {
        if !matches!(part, Component::Normal(_)) {
            return Err("Git recovery path is invalid.".into());
        }
        path.push(part);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("Git's operation files contain a link. TX did not change them.".into());
        }
    }
    Ok(path)
}
fn meta_paths(root: &Path, prefix: &str, out: &mut Vec<String>) -> Result<(), String> {
    let path = root.join(prefix);
    let meta = match fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(_) => {
            out.push(prefix.into());
            return Ok(());
        }
    };
    if meta.file_type().is_symlink() {
        return Err("Git's operation files contain a link. TX did not change them.".into());
    }
    if out.len() > 5000 {
        return Err("Git's operation has too many files to checkpoint.".into());
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path)
            .map_err(|_| "Cannot read Git's operation files")?
            .flatten()
        {
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "Git operation filename is not supported")?;
            meta_paths(root, &format!("{prefix}/{name}"), out)?;
        }
    } else {
        out.push(prefix.into());
    }
    Ok(())
}
fn local_refs(repo: &Repo) -> Result<BTreeMap<String, String>, String> {
    Ok(repo
        .refs()?
        .lines()
        .filter_map(|l| l.split_once(' '))
        .filter(|(r, _)| {
            r.starts_with("refs/heads/") || r.starts_with("refs/tags/") || *r == "refs/stash"
        })
        .map(|(r, o)| (r.into(), o.into()))
        .collect())
}
fn take_checkpoint(repo: &Repo, plan: &Plan) -> Result<String, String> {
    if !cleanup_storage(repo, CHECKPOINT_RESERVE, plan.args["checkpointId"].as_str())? {
        return Err("Git recovery storage is full of unfinished work. Finish that work before starting another change.".into());
    }
    let id = terminal_bridge::new_uuid()?;
    let dir = checkpoint_dir(repo, &id)?;
    fs::create_dir_all(&dir).map_err(|_| "TX cannot create a checkpoint")?;
    let result = (|| -> Result<String, String> {
        let blobs = repo.store.join("blobs");
        fs::create_dir_all(&blobs).map_err(|_| "Cannot save checkpoint files")?;
        let mut paths: BTreeSet<_> = repo.paths()?.into_iter().collect();
        for path in plan.args["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|p| *p != ".")
        {
            paths.insert(path.into());
        }
        let mut total = 0;
        let mut files = BTreeMap::new();
        for p in paths {
            files.insert(p.clone(), put_file(&blobs, &repo.path(&p)?, &mut total)?);
        }
        let mut paths = vec![];
        for key in META {
            meta_paths(&repo.gitdir, key, &mut paths)?;
        }
        let mut metadata = BTreeMap::new();
        for p in paths {
            metadata.insert(
                p.clone(),
                put_file(&blobs, &repo.gitdir.join(&p), &mut total)?,
            );
        }
        let stash_log = put_file(
            &blobs,
            &checked_metadata(&repo.common, "logs/refs/stash")?,
            &mut total,
        )?;
        let cp = Checkpoint {
            id: id.clone(),
            at: now(),
            label: plan.summary.clone(),
            root: repo.git.root.clone(),
            head: repo.head(),
            symbolic: repo
                .git
                .maybe(&["symbolic-ref", "HEAD"])
                .map(|s| s.trim().into()),
            refs: local_refs(repo)?,
            files,
            metadata,
            stash_log,
            operation: repo.operation().map(str::to_owned),
        };
        // Keep overwritten/deleted commits and tags reachable independently of Git's reflog expiry.
        let stash = repo.git.run(&["stash", "list", "--format=%H"])?;
        for (i, target) in cp
            .refs
            .values()
            .map(String::as_str)
            .chain(cp.head.iter().map(String::as_str))
            .chain(stash.lines())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .enumerate()
        {
            repo.git
                .run(&["update-ref", &format!("refs/tx/recovery/{id}/{i}"), target])?;
        }
        // Preserve staged-only and conflict-stage blobs even after Git garbage collection.
        let index = repo.git.run(&["ls-files", "--stage", "-z"])?;
        let blobs: BTreeSet<_> = index
            .split('\0')
            .filter_map(|r| {
                r.split_once('\t')
                    .and_then(|(meta, _)| meta.split_whitespace().nth(1))
            })
            .filter(|s| oid(s))
            .collect();
        let blobs: Vec<_> = blobs.into_iter().collect();
        for (group, chunk) in blobs.chunks(1000).enumerate() {
            let input = chunk
                .iter()
                .enumerate()
                .map(|(i, o)| format!("100644 blob {o}\t{i}\0"))
                .collect::<String>();
            let r = repo.git.raw_input(&["mktree".into(), "-z".into()], input)?;
            if r.exit_code != 0 || !oid(r.stdout.trim()) {
                return Err("TX could not preserve the staged files. Nothing was changed.".into());
            }
            repo.git.run(&[
                "update-ref",
                &format!("refs/tx/recovery/{id}/index-{group}"),
                r.stdout.trim(),
            ])?;
        }
        save(&dir.join("record"), &cp)?;
        Ok(id.clone())
    })();
    if result.is_err() {
        let _ = delete_refs(repo, &format!("refs/tx/recovery/{id}/"));
        let _ = remove_owned_record(repo, &dir);
        let _ = cleanup_storage(repo, 0, plan.args["checkpointId"].as_str());
    }
    result
}
fn restore_file(dir: &Path, path: &Path, file: &SavedFile) -> Result<(), String> {
    if let Some(blob) = &file.blob {
        if !oid(blob) {
            return Err("Checkpoint content is damaged.".into());
        }
        let bytes = fs::read(dir.join(blob)).map_err(|_| "Checkpoint content is missing")?;
        if hash(&bytes) != *blob {
            return Err("Checkpoint content is damaged.".into());
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|_| "Cannot restore the folder")?;
        }
        if path.is_dir() {
            fs::remove_dir(path).map_err(|_| "A nonempty folder is in the way of recovery")?;
        }
        fs::write(path, bytes).map_err(|_| "Cannot restore a checkpoint file")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(file.mode))
                .map_err(|_| "Cannot restore file permissions")?;
        }
        #[cfg(windows)]
        {
            let mut permissions = fs::metadata(path)
                .map_err(|_| "Cannot read file permissions")?
                .permissions();
            permissions.set_readonly(file.mode != 0);
            fs::set_permissions(path, permissions)
                .map_err(|_| "Cannot restore file permissions")?;
        }
    } else if path.is_file() {
        fs::remove_file(path).map_err(|_| "Cannot restore a deleted file")?;
    }
    Ok(())
}
fn recover(repo: &Repo, id: &str) -> Result<(), String> {
    let dir = checkpoint_dir(repo, id)?;
    let cp: Checkpoint = load(&dir.join("record"))?;
    if cp.root != repo.git.root {
        return Err("This checkpoint belongs to another working copy.".into());
    }
    let current = local_refs(repo)?;
    // Validate every saved payload and destination before changing any files.
    for path in cp.files.keys() {
        repo.path(path)?;
    }
    for path in cp.metadata.keys() {
        checked_metadata(&repo.gitdir, path)?;
    }
    checked_metadata(&repo.common, "logs/refs/stash")?;
    for file in cp
        .files
        .values()
        .chain(cp.metadata.values())
        .chain(std::iter::once(&cp.stash_log))
    {
        if let Some(blob) = &file.blob {
            if !oid(blob)
                || fs::read(repo.store.join("blobs").join(blob))
                    .map(|b| hash(&b) != *blob)
                    .unwrap_or(true)
            {
                return Err(
                    "Checkpoint content is missing or damaged. Nothing was restored.".into(),
                );
            }
        }
    }
    for reference in current
        .keys()
        .chain(cp.refs.keys())
        .collect::<BTreeSet<_>>()
    {
        if current.get(reference) == cp.refs.get(reference) {
            continue;
        }
        if reference
            .strip_prefix("refs/heads/")
            .is_some_and(|n| repo.other_worktree(n).unwrap_or(true))
        {
            return Err("Another working copy uses a branch that recovery would change.".into());
        }
    }
    for p in repo.paths()? {
        if !cp.files.contains_key(&p) {
            let path = repo.path(&p)?;
            if path.is_file() {
                fs::remove_file(path).map_err(|_| "Cannot restore the file list")?;
            }
        }
    }
    for (path, file) in &cp.files {
        restore_file(&repo.store.join("blobs"), &repo.path(path)?, file)?;
    }
    for reference in current
        .keys()
        .chain(cp.refs.keys())
        .collect::<BTreeSet<_>>()
    {
        if current.get(reference) == cp.refs.get(reference) {
            continue;
        }
        match cp.refs.get(reference) {
            Some(target) => {
                repo.git.run(&[
                    "update-ref",
                    reference,
                    target,
                    current.get(reference).map(String::as_str).unwrap_or(""),
                ])?;
            }
            None => {
                repo.git.run(&[
                    "update-ref",
                    "-d",
                    reference,
                    current.get(reference).map(String::as_str).unwrap_or(""),
                ])?;
            }
        }
    }
    if let Some(symbolic) = &cp.symbolic {
        repo.git.run(&["symbolic-ref", "HEAD", symbolic])?;
    } else if let Some(head) = &cp.head {
        repo.git.run(&["update-ref", "--no-deref", "HEAD", head])?;
    }
    for key in META {
        let path = repo.gitdir.join(key);
        if path.is_dir() {
            fs::remove_dir_all(&path).map_err(|_| "Cannot restore Git's operation state")?;
        } else if path.is_file() {
            fs::remove_file(&path).map_err(|_| "Cannot restore Git's operation state")?;
        }
    }
    for (path, file) in &cp.metadata {
        restore_file(&repo.store.join("blobs"), &repo.gitdir.join(path), file)?;
    }
    restore_file(
        &repo.store.join("blobs"),
        &repo.common.join("logs/refs/stash"),
        &cp.stash_log,
    )?;
    Ok(())
}
fn arguments_paths(repo: &Repo, args: &Value) -> Result<Vec<String>, String> {
    if args["all"] == true {
        return Ok(vec![".".into()]);
    }
    let values = args["paths"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 64)
        .ok_or("Choose 1–64 files, or choose all files.")?;
    values
        .iter()
        .map(|v| {
            let path = v.as_str().ok_or("Invalid file name")?;
            repo.path(path)?;
            Ok(path.to_owned())
        })
        .collect()
}
fn ensure_clean(repo: &Repo) -> Result<(), String> {
    if !repo
        .git
        .run(&["status", "--porcelain=v1", "--untracked-files=no"])?
        .is_empty()
    {
        Err("Commit or stash your changes before changing history.".into())
    } else {
        Ok(())
    }
}
fn protect_untracked(repo: &Repo, target: &str) -> Result<(), String> {
    let tracked = repo.git.run(&["ls-files", "-z", "--cached"])?;
    let tracked: BTreeSet<_> = tracked.split('\0').collect();
    let incoming = repo
        .git
        .run(&["ls-tree", "-r", "--name-only", "-z", target])?;
    for path in incoming.split('\0').filter(|p| !p.is_empty()) {
        if !tracked.contains(path) && repo.path(path)?.exists() {
            return Err(
                "A local or ignored file would be overwritten. Move it aside before continuing."
                    .into(),
            );
        }
    }
    Ok(())
}
fn protect_replay(repo: &Repo, op: &str, target: &str) -> Result<(), String> {
    // A replay can touch a path absent from its final tree. Check every replayed change too.
    let commits = if op == "rebase" {
        repo.git
            .run(&["rev-list", "--max-count=1001", &format!("{target}..HEAD")])?
    } else {
        format!("{target}\n")
    };
    if commits.lines().count() > 1000 {
        return Err("This history is too large to check safely in TX.".into());
    }
    let result = repo.git.raw_input(
        &[
            "diff-tree".into(),
            "--stdin".into(),
            "--root".into(),
            "-r".into(),
            "-m".into(),
            "--no-commit-id".into(),
            "--name-only".into(),
            "-z".into(),
        ],
        commits,
    )?;
    if result.exit_code != 0 {
        return Err("TX could not check the files this history changes.".into());
    }
    let tracked = repo.git.run(&["ls-files", "--cached", "-z"])?;
    let tracked: BTreeSet<_> = tracked.split('\0').collect();
    for path in result.stdout.split('\0').filter(|p| !p.is_empty()) {
        if !tracked.contains(path) && repo.path(path)?.exists() {
            return Err(
                "A local or ignored file would be overwritten. Move it aside before continuing."
                    .into(),
            );
        }
    }
    Ok(())
}
fn delete_refs(repo: &Repo, prefix: &str) -> Result<(), String> {
    let mut git = repo.git.clone();
    git.cancel = Arc::new(AtomicBool::new(false));
    git.deadline = Instant::now() + Duration::from_secs(15);
    git.interactive = false;
    let rows = git.run(&["for-each-ref", "--format=%(refname) %(objectname)", prefix])?;
    let lines: Vec<_> = rows
        .lines()
        .filter_map(|line| line.split_once(' '))
        .filter(|(name, id)| name.starts_with(prefix) && oid(id))
        .collect();
    for chunk in lines.chunks(512) {
        let input = chunk
            .iter()
            .map(|(name, id)| format!("delete {name} {id}\n"))
            .collect::<String>();
        let result = git.raw_input(&["update-ref".into(), "--stdin".into()], input)?;
        if result.exit_code != 0 {
            return Err("TX could not remove its temporary Git references.".into());
        }
    }
    Ok(())
}
fn shared_at_last_fetch(repo: &Repo, head: &str) -> Result<bool, String> {
    Ok(!repo
        .git
        .run(&[
            "for-each-ref",
            "--contains",
            head,
            "--format=%(refname)",
            "refs/remotes",
        ])?
        .trim()
        .is_empty())
}
fn unpushed(repo: &Repo, head: &str) -> Result<(), String> {
    delete_refs(repo, "refs/tx/verify/")?;
    let result = (|| {
        if shared_at_last_fetch(repo, head)? {
            return Err(
                "This commit has already been shared. Make a new commit instead of amending it."
                    .into(),
            );
        }
        for remote in repo.git.run(&["remote"])?.lines() {
            repo.remote(remote, false)?;
            let ns = format!("refs/tx/verify/{}", terminal_bridge::new_uuid()?);
            repo.git.run(&[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "--recurse-submodules=no",
                remote,
                &format!("+refs/heads/*:{ns}/heads/*"),
                &format!("+refs/tags/*:{ns}/tags/*"),
            ])?;
            if !repo
                .git
                .run(&[
                    "for-each-ref",
                    "--contains",
                    head,
                    "--format=%(refname)",
                    &ns,
                ])?
                .trim()
                .is_empty()
            {
                return Err(
                    "This commit is on a remote. Make a new commit instead of amending it.".into(),
                );
            }
        }
        Ok(())
    })();
    delete_refs(repo, "refs/tx/verify/")?;
    result
}

fn prepare(repo: &Repo, base: &Path, op: &str, args: &Value) -> Result<Plan, String> {
    let assigned = level(op)?;
    let mut args = args.clone();
    if !args.is_object() {
        return Err("Git action arguments must be an object.".into());
    }
    if repo.operation().is_some()
        && !matches!(
            op,
            "add" | "unstage" | "conflictTake" | "continue" | "abort" | "recover"
        )
    {
        return Err("Finish or abort the current Git operation first.".into());
    }
    let mut details = json!({"beforeHead":repo.head()});
    let summary;
    match op {
        "add" | "unstage" | "discard" => {
            let paths = arguments_paths(repo, &args)?;
            if op == "discard" && args["all"] == true {
                return Err("Choose the files to discard explicitly.".into());
            }
            args["paths"] = json!(paths);
            summary = format!(
                "{} {} file(s).",
                if op == "add" {
                    "Stage"
                } else if op == "unstage" {
                    "Unstage"
                } else {
                    "Discard changes in"
                },
                paths.len()
            );
        }
        "commit" | "amend" => {
            let message = text(&args, "message")?;
            if message.len() > 8000 {
                return Err("Keep the commit message under 8 KB.".into());
            }
            if op == "amend" {
                unpushed(
                    repo,
                    &repo.head().ok_or("Make the first commit before amending")?,
                )?;
            }
            summary = if op == "amend" {
                "Replace the last unpublished commit."
            } else {
                "Commit the staged changes."
            }
            .into();
            details["message"] = json!(message);
        }
        "fetch" => {
            let remote = text(&args, "remote")?;
            let (url, host) = repo.remote(remote, false)?;
            details["remoteIdentity"] = json!(hash(url.as_bytes()));
            details["address"] = json!(remote_address(&url));
            details["host"] = json!(host);
            summary = format!("Fetch from {remote}.");
        }
        "push" | "pull" => {
            let remote = text(&args, "remote")?.to_owned();
            let branch = text(&args, "branch")?.to_owned();
            repo.ref_name(&branch)?;
            let (url, host) = repo.remote(&remote, op == "push")?;
            let reference = format!("refs/heads/{branch}");
            let remote_id = repo.remote_oid(&remote, &reference, op == "push")?;
            if repo
                .git
                .maybe(&[
                    "config",
                    "--bool",
                    "--get",
                    &format!("remote.{remote}.mirror"),
                ])
                .is_some_and(|v| v.trim() == "true")
            {
                return Err("TX does not push to a mirror remote.".into());
            }
            if let Some(id) = &remote_id {
                repo.git.run(&[
                    "fetch",
                    "--no-tags",
                    "--no-write-fetch-head",
                    "--recurse-submodules=no",
                    &url,
                    id,
                ])?;
            }
            details = json!({"remote":remote,"host":host,"address":remote_address(&url),"remoteIdentity":hash(url.as_bytes()),"destination":reference,"before":remote_id});
            if op == "push" {
                let head = repo.head().ok_or("Make a commit before pushing")?;
                if let Some(old) = &remote_id {
                    if repo
                        .git
                        .maybe(&["merge-base", "--is-ancestor", old, &head])
                        .is_none()
                    {
                        return Err("This push would replace remote history. Fetch and merge or rebase first.".into());
                    }
                }
                let range = remote_id
                    .as_ref()
                    .map(|old| format!("{old}..{head}"))
                    .unwrap_or(head.clone());
                let log = repo.git.run(&[
                    "log",
                    "--reverse",
                    "--format=%H%x09%s",
                    "--max-count=1001",
                    &range,
                    "--",
                ])?;
                let commits: Vec<_> = log
                    .lines()
                    .filter_map(|l| l.split_once('\t'))
                    .map(|(id, s)| json!({"oid":id,"subject":s}))
                    .collect();
                if commits.len() > 1000 {
                    return Err("This push has too many commits for one review. Use Git outside TX for this initial upload.".into());
                }
                details["after"] = json!(head);
                details["commits"] = json!(commits);
                summary = format!("Push {} commits to {} / {}.", commits.len(), remote, branch);
            } else {
                if repo.branch().is_none() {
                    return Err("Switch to a branch before pulling.".into());
                }
                ensure_clean(repo)?;
                let target = remote_id.ok_or("That branch is not on the remote")?;
                if let Some(head) = repo.head() {
                    if repo
                        .git
                        .maybe(&["merge-base", "--is-ancestor", &head, &target])
                        .is_none()
                    {
                        return Err(
                            "The histories differ. Choose Merge or Rebase instead of Pull.".into(),
                        );
                    }
                }
                protect_untracked(repo, &target)?;
                args["targetOid"] = json!(target);
                summary = format!("Bring in {remote} / {branch} with a fast-forward.");
            }
        }
        "branchCreate" | "branchSwitch" | "branchRename" | "branchDelete" | "tagCreate"
        | "tagDelete" => {
            let n = text(&args, "name")?.to_owned();
            repo.ref_name(&n)?;
            if matches!(op, "branchSwitch" | "branchRename" | "branchDelete")
                && repo.other_worktree(&n)?
            {
                return Err("This branch is open in another working copy.".into());
            }
            if op == "branchDelete" && repo.branch().as_deref() == Some(&n) {
                return Err("Switch to another branch before deleting this one.".into());
            }
            if op == "branchRename" {
                repo.ref_name(text(&args, "newName")?)?;
            }
            if matches!(op, "branchCreate" | "tagCreate") {
                args["targetOid"] = json!(repo.git.resolve(
                    args["start"]
                        .as_str()
                        .or(args["target"].as_str())
                        .unwrap_or("HEAD")
                )?);
            }
            if op == "branchSwitch" {
                ensure_clean(repo)?;
                protect_untracked(repo, &repo.git.resolve(&format!("refs/heads/{n}"))?)?;
            }
            summary = format!(
                "{} {n}.",
                match op {
                    "branchCreate" => "Create branch",
                    "branchSwitch" => "Switch to branch",
                    "branchRename" => "Rename branch",
                    "branchDelete" => "Delete branch",
                    "tagCreate" => "Create tag",
                    _ => "Delete tag",
                }
            );
        }
        "merge" | "rebase" | "cherryPick" | "revert" => {
            ensure_clean(repo)?;
            let target = repo.git.resolve(text(
                &args,
                if matches!(op, "merge" | "rebase") {
                    "target"
                } else {
                    "commit"
                },
            )?)?;
            protect_untracked(repo, &target)?;
            if matches!(op, "rebase" | "cherryPick" | "revert") {
                protect_replay(repo, op, &target)?;
            }
            let parents = repo
                .git
                .run(&["rev-list", "--parents", "-n", "1", &target])?;
            let count = parents.split_whitespace().count().saturating_sub(1);
            if matches!(op, "cherryPick" | "revert") && count > 1 {
                let main = args["mainline"]
                    .as_u64()
                    .filter(|v| *v > 0 && *v <= count as u64)
                    .ok_or("Choose which parent to use for this merge commit")?;
                details["mainline"] = json!(main);
            }
            args["targetOid"] = json!(target);
            summary = format!(
                "{} this history into the current branch.",
                match op {
                    "merge" => "Merge",
                    "rebase" => "Rebase",
                    "cherryPick" => "Copy the selected commit from",
                    _ => "Revert the selected commit from",
                }
            );
        }
        "conflictTake" => {
            let path = text(&args, "path")?;
            repo.path(path)?;
            if !matches!(text(&args, "side")?, "ours" | "theirs") {
                return Err("Choose one side of the conflict.".into());
            }
            let unresolved = conflicts(repo)?;
            if !unresolved["files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["path"] == path)
            {
                return Err("This file is no longer in conflict.".into());
            }
            summary = format!("Keep {} for {path}.", args["side"].as_str().unwrap());
            details = unresolved;
        }
        "continue" | "abort" => {
            let current = repo.operation().ok_or("No Git operation is waiting")?;
            args["currentOperation"] = json!(current);
            summary = format!(
                "{} the current {current}.",
                if op == "continue" {
                    "Continue"
                } else {
                    "Abort"
                }
            );
        }
        "stashSave" => {
            if args["message"].as_str().unwrap_or("").len() > 4096 {
                return Err("Keep the stash message short.".into());
            }
            summary = "Save tracked and new files in a stash, then clear those changes.".into();
        }
        "stashApply" | "stashDrop" => {
            let stash = text(&args, "stash")?;
            if !stash.starts_with("stash@{")
                || !stash.ends_with('}')
                || !stash[7..stash.len() - 1]
                    .bytes()
                    .all(|b| b.is_ascii_digit())
            {
                return Err("Choose a stash from the list.".into());
            }
            let id = repo.git.resolve(stash)?;
            args["stashOid"] = json!(id);
            summary = if op == "stashApply" {
                "Bring back the stash and keep its saved entry."
            } else {
                "Delete this saved stash entry."
            }
            .into();
        }
        "undoCommit" => {
            let head = repo.head().ok_or("There is no commit to undo")?;
            details["shared"] = json!(shared_at_last_fetch(repo, &head)?);
            args["beforeHead"] = json!(head);
            args["targetOid"] = json!(repo
                .git
                .maybe(&["rev-parse", "--verify", "HEAD^"])
                .map(|s| s.trim().to_owned()));
            if args["targetOid"].is_null() && repo.branch().is_none() {
                return Err("Switch to a branch before undoing this first commit.".into());
            }
            summary = "Undo the last commit and keep all files and staged changes.".into();
        }
        "recover" => {
            let id = text(&args, "checkpointId")?;
            let cp: Checkpoint = load(&checkpoint_dir(repo, id)?.join("record"))?;
            if cp.root != repo.git.root {
                return Err("This checkpoint belongs to another working copy.".into());
            }
            args["paths"] = json!(cp.files.keys().collect::<Vec<_>>());
            summary = format!(
                "Restore {} files and the saved local Git state.",
                cp.files.len()
            );
            details =
                json!({"head":cp.head,"refs":cp.refs,"files":cp.files.keys().collect::<Vec<_>>()});
        }
        _ => return Err("Unsupported Git action.".into()),
    }
    let fingerprint = repo.fingerprint_for(&args)?;
    Ok(Plan {
        plan_id: terminal_bridge::new_uuid()?,
        operation: op.into(),
        args,
        level: assigned.into(),
        expires_at: now() + 600,
        summary,
        details,
        active_ais: active_ais(base, &repo.git.root),
        checkpoint_required: needs_checkpoint(op),
        root: repo.git.root.clone(),
        fingerprint,
    })
}
fn conflicts(repo: &Repo) -> Result<Value, String> {
    let raw = repo.git.run(&["ls-files", "-u", "-z"])?;
    let mut files: BTreeMap<String, Value> = BTreeMap::new();
    for line in raw.split('\0') {
        let Some((meta, path)) = line.split_once('\t') else {
            continue;
        };
        let fields: Vec<_> = meta.split_whitespace().collect();
        if fields.len() != 3 {
            continue;
        }
        let row = files
            .entry(path.into())
            .or_insert(json!({"path":path,"base":null,"ours":null,"theirs":null}));
        if let Some(key) = match fields[2] {
            "1" => Some("base"),
            "2" => Some("ours"),
            "3" => Some("theirs"),
            _ => None,
        } {
            row[key] = json!(fields[1]);
        }
    }
    let rebasing = repo.operation() == Some("rebase");
    Ok(
        json!({"files":files.into_values().collect::<Vec<_>>(),"operation":repo.operation(),"oursMeaning":if rebasing{"The branch being rebased onto"}else{"Your current branch"},"theirsMeaning":if rebasing{"The commit being replayed"}else{"The incoming change"}}),
    )
}
fn mutate(repo: &Repo, plan: &Plan) -> Result<Value, String> {
    let a = &plan.args;
    let op = plan.operation.as_str();
    if matches!(op, "pull" | "merge" | "rebase" | "cherryPick" | "revert") {
        protect_untracked(repo, text(a, "targetOid")?)?;
        if matches!(op, "rebase" | "cherryPick" | "revert") {
            protect_replay(repo, op, text(a, "targetOid")?)?;
        }
    }
    if op == "branchSwitch" {
        protect_untracked(
            repo,
            &repo
                .git
                .resolve(&format!("refs/heads/{}", text(a, "name")?))?,
        )?;
    }
    match op {
        "add" | "unstage" | "discard" => {
            let paths: Vec<String> = a["paths"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            if op == "discard" {
                for path in &paths {
                    let tracked = repo
                        .git
                        .run(&["ls-files", "--error-unmatch", "--", path])
                        .is_ok();
                    if tracked {
                        repo.git.run(&["restore", "--worktree", "--", path])?;
                    } else {
                        let path = repo.path(path)?;
                        if !path.is_file() {
                            return Err("Choose a regular file to discard.".into());
                        }
                        fs::remove_file(path).map_err(|_| "Could not discard this file")?;
                    }
                }
            } else {
                let mut argv: Vec<String> = if op == "add" {
                    vec!["add".into()]
                } else if repo.head().is_some() {
                    vec!["reset".into(), "-q".into(), "HEAD".into()]
                } else {
                    vec![
                        "rm".into(),
                        "-r".into(),
                        "--cached".into(),
                        "--ignore-unmatch".into(),
                    ]
                };
                argv.push("--".into());
                argv.extend(paths);
                repo.git.strings(&argv)?;
            }
        }
        "commit" => {
            repo.git.run(&["commit", "-m", text(a, "message")?])?;
        }
        "amend" => {
            unpushed(repo, &repo.head().ok_or(STALE)?)?;
            repo.git
                .run(&["commit", "--amend", "-m", text(a, "message")?])?;
        }
        "fetch" => {
            repo.git
                .run(&["fetch", "--recurse-submodules=no", "--", text(a, "remote")?])?;
        }
        "pull" => {
            repo.git.run(&[
                "merge",
                "--ff-only",
                "--no-edit",
                "--no-overwrite-ignore",
                text(a, "targetOid")?,
            ])?;
        }
        "push" => {
            let remote = text(a, "remote")?;
            let reference = text(&plan.details, "destination")?;
            let before = plan.details["before"].as_str().unwrap_or("");
            let after = text(&plan.details, "after")?;
            if repo
                .remote_oid(remote, reference, true)?
                .as_deref()
                .unwrap_or("")
                != before
            {
                return Err(STALE.into());
            }
            if !before.is_empty()
                && repo
                    .git
                    .maybe(&["merge-base", "--is-ancestor", before, after])
                    .is_none()
            {
                return Err("This push would replace remote history.".into());
            }
            repo.git.run(&[
                "-c",
                "push.followTags=false",
                "push",
                "--porcelain",
                "--recurse-submodules=no",
                &format!("--force-with-lease={reference}:{before}"),
                remote,
                &format!("{after}:{reference}"),
            ])?;
        }
        "branchCreate" => {
            repo.git
                .run(&["branch", "--", text(a, "name")?, text(a, "targetOid")?])?;
        }
        "branchSwitch" => {
            repo.git
                .run(&["switch", "--no-overwrite-ignore", "--", text(a, "name")?])?;
        }
        "branchRename" => {
            repo.git
                .run(&["branch", "-m", "--", text(a, "name")?, text(a, "newName")?])?;
        }
        "branchDelete" => {
            repo.git.run(&["branch", "-D", "--", text(a, "name")?])?;
        }
        "tagCreate" => {
            repo.git
                .run(&["tag", "--", text(a, "name")?, text(a, "targetOid")?])?;
        }
        "tagDelete" => {
            repo.git.run(&["tag", "-d", "--", text(a, "name")?])?;
        }
        "merge" => {
            repo.git.run(&[
                "merge",
                "--no-edit",
                "--no-overwrite-ignore",
                text(a, "targetOid")?,
            ])?;
        }
        "rebase" => {
            repo.git
                .run(&["rebase", "--no-autostash", text(a, "targetOid")?])?;
        }
        "cherryPick" | "revert" => {
            let mut argv = vec![
                if op == "cherryPick" {
                    "cherry-pick"
                } else {
                    "revert"
                }
                .into(),
                "--no-edit".into(),
            ];
            if let Some(main) = a["mainline"].as_u64() {
                argv.extend(["-m".into(), main.to_string()]);
            }
            argv.push(text(a, "targetOid")?.into());
            repo.git.strings(&argv)?;
        }
        "conflictTake" => {
            let path = text(a, "path")?;
            let side = text(a, "side")?;
            let rows = conflicts(repo)?;
            let row = rows["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["path"] == path)
                .ok_or(STALE)?;
            if row[side].is_null() {
                repo.git.run(&["rm", "--", path])?;
            } else {
                repo.git.run(&[
                    "checkout",
                    if side == "ours" { "--ours" } else { "--theirs" },
                    "--",
                    path,
                ])?;
                repo.git.run(&["add", "--", path])?;
            }
        }
        "continue" | "abort" => {
            let current = text(a, "currentOperation")?;
            if repo.operation() != Some(current) {
                return Err(STALE.into());
            }
            let command = match current {
                "merge" => "merge",
                "rebase" => "rebase",
                "cherryPick" => "cherry-pick",
                "revert" => "revert",
                _ => return Err(STALE.into()),
            };
            if op == "continue" && current == "merge" {
                repo.git.run(&["commit", "--no-edit"])?;
            } else {
                repo.git.run(&[
                    command,
                    if op == "continue" {
                        "--continue"
                    } else {
                        "--abort"
                    },
                ])?;
            }
        }
        "stashSave" => {
            repo.git.run(&[
                "stash",
                "push",
                "--include-untracked",
                "-m",
                a["message"].as_str().unwrap_or("Saved in TX"),
                "--",
            ])?;
        }
        "stashApply" => {
            repo.git
                .run(&["stash", "apply", "--index", text(a, "stashOid")?])?;
        }
        "stashDrop" => {
            if repo.git.resolve(text(a, "stash")?)? != text(a, "stashOid")? {
                return Err(STALE.into());
            }
            repo.git.run(&["stash", "drop", text(a, "stash")?])?;
        }
        "undoCommit" => {
            if let Some(target) = a["targetOid"].as_str() {
                repo.git.run(&["reset", "--soft", target])?;
            } else {
                repo.git.run(&[
                    "update-ref",
                    "-d",
                    &format!("refs/heads/{}", repo.branch().ok_or(STALE)?),
                    text(a, "beforeHead")?,
                ])?;
            }
        }
        "recover" => recover(repo, text(a, "checkpointId")?)?,
        _ => return Err("Unsupported Git action.".into()),
    }
    Ok(json!({"head":repo.head(),"operation":repo.operation()}))
}

fn queries(repo: &Repo, base: &Path, given: &Value) -> Result<Value, String> {
    match text(given, "action")? {
        "status" => status(repo, base),
        "branches" => {
            let raw = repo.git.run(&[
                "for-each-ref",
                "--format=%(refname)%09%(objectname)%09%(HEAD)%09%(upstream:short)",
                "refs/heads",
                "refs/remotes",
            ])?;
            Ok(
                json!({"branches":raw.lines().filter_map(|l|{let p:Vec<_>=l.split('\t').collect();(p.len()>=4).then(||json!({"name":p[0].strip_prefix("refs/heads/").or_else(||p[0].strip_prefix("refs/remotes/")).unwrap_or(p[0]),"oid":p[1],"current":p[2]=="*","remote":p[0].starts_with("refs/remotes/"),"upstream":if p[3].is_empty(){None}else{Some(p[3])}}))}).collect::<Vec<_>>()}),
            )
        }
        "tags" => {
            let raw = repo.git.run(&[
                "for-each-ref",
                "--format=%(refname:strip=2)%09%(objectname)",
                "refs/tags",
            ])?;
            Ok(
                json!({"tags":raw.lines().filter_map(|s|s.split_once('\t')).map(|(n,o)|json!({"name":n,"oid":o})).collect::<Vec<_>>()}),
            )
        }
        "remotes" => {
            let mut rows = vec![];
            for n in repo.git.run(&["remote"])?.lines() {
                let (fetch, push) = std::thread::scope(|s| {
                    let push = s.spawn(|| repo.address(n, true));
                    (repo.address(n, false), push.join().unwrap_or_else(|_| Err("Git could not finish.".into())))
                });
                let ((fetch, host), (push, _)) = (fetch?, push?);
                rows.push(json!({"name":n,"host":host,"fetchAddress":remote_address(&fetch),"pushAddress":remote_address(&push)}));
            }
            Ok(json!({"remotes":rows}))
        }
        "stashes" => {
            let raw = repo
                .git
                .run(&["stash", "list", "--format=%gd%x09%H%x09%gs"])?;
            Ok(
                json!({"stashes":raw.lines().filter_map(|l|{let p:Vec<_>=l.splitn(3,'\t').collect();(p.len()==3).then(||json!({"id":p[0],"oid":p[1],"subject":p[2]}))}).collect::<Vec<_>>()}),
            )
        }
        "conflicts" => conflicts(repo),
        "openConflict" => {
            let p = text(given, "path")?;
            repo.path(p)?;
            Ok(json!({"path":p}))
        }
        "recoveries" => {
            let mut rows = vec![];
            for e in fs::read_dir(&repo.store)
                .map_err(|_| "Cannot read recovery records")?
                .flatten()
            {
                if !e.file_name().to_string_lossy().starts_with("checkpoint-") {
                    continue;
                }
                if let Ok(cp) = load::<Checkpoint>(&e.path().join("record")) {
                    if cp.root == repo.git.root {
                        rows.push(json!({"id":cp.id,"at":cp.at,"label":cp.label,"head":cp.head,"files":cp.files.len(),"operation":cp.operation}));
                    }
                }
            }
            rows.sort_by_key(|v| std::cmp::Reverse(v["at"].as_u64()));
            Ok(json!({"checkpoints":rows}))
        }
        "show" => {
            let id = repo.git.resolve(text(given, "commit")?)?;
            let summary = repo.git.run(&["show", "-s", "--format=%P%x09%s", &id])?;
            let (parents, subject) = summary
                .trim_end()
                .split_once('\t')
                .unwrap_or(("", summary.trim()));
            let names = repo.git.run(&[
                "diff-tree",
                "--root",
                "--first-parent",
                "-m",
                "--no-commit-id",
                "--name-status",
                "--no-renames",
                "-r",
                "-z",
                &id,
                "--",
            ])?;
            let parts: Vec<_> = names.split('\0').filter(|s| !s.is_empty()).collect();
            let changes: Vec<_> = parts
                .chunks(2)
                .filter(|p| p.len() == 2)
                .map(|p| json!({"status":p[0],"path":p[1]}))
                .collect();
            let patch = repo.git.run(&[
                "show",
                "--format=",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                &id,
                "--",
            ]);
            let truncated = patch.as_ref().map_or(true, |p| p.len() > 200000);
            Ok(
                json!({"oid":id,"parents":parents.split_whitespace().collect::<Vec<_>>(),"subject":subject,"changes":changes,"patch":patch.unwrap_or_default().chars().take(200000).collect::<String>(),"truncated":truncated}),
            )
        }
        "log" => {
            let limit = given["limit"].as_u64().unwrap_or(50).clamp(1, 100);
            let (tips, skip, limited) = if let Some(cursor) = given["cursor"].as_str() {
                if !token(cursor) {
                    return Err("Invalid history page.".into());
                }
                let v: Value = load(&repo.store.join(format!("page-{cursor}")))?;
                if v["root"] != repo.git.root.to_string_lossy().as_ref() {
                    return Err("This history page belongs to another working copy.".into());
                }
                (
                    v["tips"]
                        .as_array()
                        .ok_or("History page unavailable")?
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect::<Vec<_>>(),
                    v["skip"].as_u64().unwrap_or(0),
                    v["limited"].as_bool().unwrap_or(false),
                )
            } else {
                let raw = repo.git.run(&[
                    "for-each-ref",
                    "--sort=-committerdate",
                    "--format=%(objectname)",
                    "refs/heads",
                    "refs/remotes",
                ])?;
                let mut seen = BTreeSet::new();
                let mut tips = vec![];
                let mut limited = false;
                for id in raw.lines().filter(|id| oid(id)) {
                    if seen.insert(id.to_owned()) {
                        if tips.len() < 60 {
                            tips.push(id.to_owned());
                        } else {
                            limited = true;
                        }
                    }
                }
                if let Some(head) = repo.head() {
                    if !tips.contains(&head) {
                        tips.push(head);
                    }
                }
                (tips, 0, limited)
            };
            if tips.is_empty() {
                return Ok(json!({"commits":[],"cursor":null,"limited":limited}));
            }
            if tips.len() > 61 || tips.iter().any(|s| !oid(s)) {
                return Err("This repository has too many tips for one history page.".into());
            }
            let mut argv = vec![
                "log".into(),
                "--date-order".into(),
                "--decorate=short".into(),
                "--decorate-refs=HEAD".into(),
                "--decorate-refs=refs/heads/*".into(),
                "--decorate-refs=refs/remotes/*".into(),
                "--decorate-refs=refs/tags/*".into(),
                "--format=%H%x00%P%x00%s%x00%an%x00%at%x00%D%x00".into(),
                format!("--max-count={}", limit + 1),
                format!("--skip={skip}"),
            ];
            argv.extend(tips.clone());
            argv.push("--".into());
            let raw = repo.git.strings(&argv)?;
            let parts: Vec<_> = raw.split('\0').collect();
            let mut commits:Vec<_>=parts.chunks(6).filter(|r|r.len()==6).map(|r|json!({"oid":r[0].trim(),"parents":r[1].split_whitespace().collect::<Vec<_>>(),"subject":r[2],"author":r[3],"at":r[4].parse::<u64>().unwrap_or(0),"refs":r[5].split(", ").filter(|s|!s.is_empty()).collect::<Vec<_>>()})).collect();
            let more = commits.len() > limit as usize;
            commits.truncate(limit as usize);
            let cursor = if more {
                let id = terminal_bridge::new_uuid()?;
                save(
                    &repo.store.join(format!("page-{id}")),
                    &json!({"root":repo.git.root,"tips":tips,"skip":skip+limit,"limited":limited,"at":now()}),
                )?;
                Some(id)
            } else {
                None
            };
            Ok(json!({"commits":commits,"cursor":cursor,"limited":limited}))
        }
        _ => Err("Unknown Git query.".into()),
    }
}
fn finish_job(repo: &Repo, job: &mut Job, result: Result<Value, String>) {
    match result {
        Ok(value) => {
            job.state = "done".into();
            job.message = if value["operation"] == "signIn" {
                "Git reached the remote. Any required sign-in was handled by Git."
            } else {
                "Git finished this action."
            }
            .into();
            job.result = value;
        }
        Err(message) => {
            job.state = if repo.git.cancel.load(Ordering::Acquire) {
                "stopped"
            } else {
                "failed"
            }
            .into();
            job.message = message;
            job.result = json!({"operation":repo.operation()});
        }
    }
    let _ = cleanup_storage(repo, 0, job.checkpoint_id.as_deref());
    let _ = job_path(repo, &job.job_id).and_then(|p| save(&p, job));
    if let Ok(mut jobs) = JOBS.lock() {
        jobs.remove(&job.job_id);
    }
}
fn start_sign_in(mut repo: Repo, remote: &str, lock: fs::File) -> Result<Value, String> {
    let (url, _) = repo.remote(remote, true)?;
    repo.git = repo.git.for_sign_in();
    let job = Job {
        job_id: terminal_bridge::new_uuid()?,
        state: "running".into(),
        message: "Git may open its sign-in window. Finish there, or choose Stop in TX.".into(),
        checkpoint_id: None,
        result: Value::Null,
        root: repo.git.root.clone(),
        at: now(),
    };
    save(&job_path(&repo, &job.job_id)?, &job)?;
    let response = json!({"jobId":job.job_id,"state":"running"});
    JOBS.lock()
        .map_err(|_| BUSY)?
        .insert(job.job_id.clone(), repo.git.cancel.clone());
    std::thread::spawn(move || {
        let _lock = lock;
        let mut job = job;
        let result=repo.git.run(&["ls-remote","--",&url,"HEAD"]).map(|_|json!({"operation":"signIn"})).map_err(|_|{
            if repo.git.cancel.load(Ordering::Acquire){"Git sign-in was stopped.".to_string()}
            else{"Git could not connect. Install Git Credential Manager or sign in with Git outside TX, then try again.".into()}
        });
        finish_job(&repo, &mut job, result);
    });
    Ok(response)
}
/// Main-window route only. The AI control bridge can prepare, but cannot execute/confirm these plans.
/// When this process last cleaned up for a project.
static TIDIED: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
fn tidy(repo: &Repo, patience: Duration) {
    if let Ok(_alone) = repo.locked(patience, |f| fs2::FileExt::try_lock_exclusive(f).is_ok()) { let _ = cleanup_storage(repo, 0, None); }
}
pub fn run(base: &Path, ws: &Workspace, given: &Value) -> Result<Value, String> {
    let mut repo = Repo::open(base, ws, Arc::new(AtomicBool::new(false)))?;
    let action = text(given, "action")?;
    let changing = matches!(action, "prepare" | "execute" | "signIn");
    repo.git.reading = !changing;
    if action == "result" || action == "stop" {
        let id = text(given, "jobId")?;
        let path = job_path(&repo, id)?;
        let mut job: Job = load(&path)?;
        if job.root != repo.git.root {
            return Err("This job belongs to another working copy.".into());
        }
        let live = JOBS.lock().map_err(|_| BUSY)?.get(id).cloned();
        if let Some(cancel) = live {
            if action == "stop" {
                cancel.store(true, Ordering::Release);
                job.message = "Stopping Git…".into();
            }
        } else if job.state == "running" {
            job.state = "interrupted".into();
            job.message="TX closed before this Git action finished. Check Status; it will not be run again.".into();
            save(&path, &job)?;
        }
        return serde_json::to_value(job).map_err(|_| "Could not show Git job".into());
    }
    if !changing {
        // The list of ways back shows only what stays.
        if action == "recoveries" { tidy(&repo, Duration::from_millis(500)); }
        let reading = repo.lock_reading()?;
        let answer = queries(&repo, base, given);
        drop(reading);
        // Nobody waits for the rest of the tidying, so once in a while is enough.
        let due = TIDIED.lock().is_ok_and(|mut all| {
            let due = all.get(&repo.id).is_none_or(|at| at.elapsed() > Duration::from_secs(600));
            if due { all.insert(repo.id.clone(), Instant::now()); }
            due
        });
        if due { tidy(&repo, Duration::ZERO); }
        return answer;
    }
    let lock = repo.lock()?;
    if !cleanup_storage(&repo, 64 * 1024, None)? {
        return Err("Git recovery storage is full of unfinished work. Finish that work before starting another change.".into());
    }
    match action {
        "signIn" => start_sign_in(repo, text(given, "remote")?, lock),
        "prepare" => {
            let plan = prepare(
                &repo,
                base,
                text(given, "operation")?,
                given.get("args").unwrap_or(&json!({})),
            )?;
            save(&plan_path(&repo, &plan.plan_id)?, &plan)?;
            serde_json::to_value(plan).map_err(|_| "Could not show Git preview".into())
        }
        "execute" => {
            let id = text(given, "planId")?;
            let path = plan_path(&repo, id)?;
            let plan: Plan = load(&path).map_err(|_| STALE)?;
            if plan.root != repo.git.root
                || plan.expires_at < now()
                || plan.fingerprint != repo.fingerprint_for(&plan.args)?
            {
                return Err(STALE.into());
            }
            if plan.level == "confirm" && given["confirmed"] != true {
                return Err("Confirm this action in TX first.".into());
            }
            if matches!(plan.operation.as_str(), "push" | "pull" | "fetch") {
                let (url, _) =
                    repo.remote(text(&plan.args, "remote")?, plan.operation == "push")?;
                if plan.details["remoteIdentity"] != hash(url.as_bytes()) {
                    return Err(STALE.into());
                }
                if plan.operation != "fetch"
                    && repo.remote_oid(
                        text(&plan.args, "remote")?,
                        text(&plan.details, "destination")?,
                        plan.operation == "push",
                    )? != plan.details["before"].as_str().map(str::to_owned)
                {
                    return Err(STALE.into());
                }
            }
            if matches!(
                plan.operation.as_str(),
                "pull" | "branchSwitch" | "merge" | "rebase"
            ) && active_ais(base, &repo.git.root) != plan.active_ais
            {
                return Err("The AIs working here changed. Review this action again.".into());
            }
            fs::rename(&path, repo.store.join(format!("used-{id}")))
                .map_err(|_| "This action was already used")?;
            let job = Job {
                job_id: terminal_bridge::new_uuid()?,
                state: "running".into(),
                message: "Git is working…".into(),
                checkpoint_id: None,
                result: Value::Null,
                root: repo.git.root.clone(),
                at: now(),
            };
            save(&job_path(&repo, &job.job_id)?, &job)?;
            let response = json!({"jobId":job.job_id,"state":"running"});
            JOBS.lock()
                .map_err(|_| BUSY)?
                .insert(job.job_id.clone(), repo.git.cancel.clone());
            std::thread::spawn(move || {
                let _lock = lock;
                let mut job = job;
                let result = (|| {
                    if plan.checkpoint_required {
                        let cp = take_checkpoint(&repo, &plan)?;
                        job.checkpoint_id = Some(cp);
                        save(&job_path(&repo, &job.job_id)?, &job)?;
                    }
                    if repo.git.cancel.load(Ordering::Acquire) {
                        return Err("Git was stopped before changing your files.".into());
                    }
                    if repo.fingerprint_for(&plan.args)? != plan.fingerprint {
                        return Err(STALE.into());
                    }
                    mutate(&repo, &plan)
                })();
                finish_job(&repo, &mut job, result);
            });
            Ok(response)
        }
        _ => Err("Unknown Git query.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    #[test]
    fn git_control_remote_addresses_keep_repository_and_remove_authentication() {
        assert_eq!(remote_address("https://example-user:example-password@example.invalid:8443/team/repo.git?token=example#example"),"https://example.invalid:8443/team/repo.git");
        assert_eq!(
            remote_address("example-user@example.invalid:team/repo.git"),
            "example.invalid:team/repo.git"
        );
        assert_eq!(
            remote_address("https://example-user:example-password@bad host/repo"),
            "Address unavailable"
        );
    }
    struct Fixture {
        base: PathBuf,
        root: PathBuf,
    }
    #[test]
    fn git_revision_history_many_refs_caps_branches_and_excludes_private_tips() {
        let f = Fixture::new();
        f.commit("base.txt", "base");
        let head = f.git(&["rev-parse", "HEAD"]);
        let tree = f.git(&["rev-parse", "HEAD^{tree}"]);
        let mut refs = String::new();
        let mut ids = vec![];
        for i in 0..110 {
            let date = format!("@{} +0000", 2_000_000_000 + i);
            let out = Command::new("git")
                .args(["commit-tree", &tree, "-m", &format!("tip-{i}")])
                .env("GIT_AUTHOR_DATE", &date)
                .env("GIT_COMMITTER_DATE", &date)
                .current_dir(&f.root)
                .output()
                .unwrap();
            assert!(out.status.success());
            let id = String::from_utf8(out.stdout).unwrap().trim().to_owned();
            if i < 70 {
                refs.push_str(&format!("update refs/heads/tip-{i} {id}\n"));
            }
            refs.push_str(&format!("update refs/tags/tag-{i} {id}\n"));
            ids.push(id);
        }
        refs.push_str(&format!(
            "update refs/stash {}\nupdate refs/tx/verify/old/tip {}\n",
            ids[109], ids[108]
        ));
        use std::io::Write;
        let mut child = Command::new("git")
            .args(["update-ref", "--stdin"])
            .current_dir(&f.root)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(refs.as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
        let page = f
            .call(json!({"action":"log","limit":100}))
            .expect("Large projects must still show history");
        assert_eq!(page["limited"], true);
        let commits = page["commits"].as_array().unwrap();
        assert_eq!(commits.len(), 61);
        assert!(commits.iter().any(|c| c["oid"] == head));
        assert_eq!(commits[0]["oid"], ids[69]);
        assert!(!commits
            .iter()
            .any(|c| c["oid"] == ids[9] || c["oid"] == ids[109] || c["oid"] == ids[108]));
        assert!(commits[0]["refs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r.as_str().unwrap().contains("tag-69")));
        assert!(!page.to_string().contains("refs/tx/"));
        let first = f.call(json!({"action":"log","limit":1})).unwrap();
        let next = f
            .call(json!({"action":"log","cursor":first["cursor"],"limit":1}))
            .unwrap();
        assert_eq!(next["limited"], true);
    }
    #[test]
    fn git_revision_undo_reports_last_fetched_shared_state_without_refusal() {
        let f = Fixture::new();
        f.commit("file.txt", "first");
        assert_eq!(
            f.prepare("undoCommit", json!({}))["details"]["shared"],
            false
        );
        f.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        assert_eq!(
            f.prepare("undoCommit", json!({}))["details"]["shared"],
            true
        );
        f.perform("undoCommit", json!({}));
    }
    #[test]
    fn git_revision_unpushed_removes_temporary_refs_on_both_results() {
        let f = Fixture::new();
        f.commit("file.txt", "first");
        let bare = f.base.join("remote.git");
        assert!(Command::new("git")
            .args(["init", "--bare", "-q"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        f.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        f.git(&["push", "-q", "origin", "main"]);
        f.git(&["update-ref", "-d", "refs/remotes/origin/main"]);
        f.git(&["update-ref", "refs/tx/verify/old/stale", "HEAD"]);
        assert!(f
            .call(
                json!({"action":"prepare","operation":"amend","args":{"message":"Already shared"}})
            )
            .is_err());
        assert!(f
            .git(&["for-each-ref", "--format=%(refname)", "refs/tx/verify"])
            .is_empty());
        f.commit("new.txt", "new");
        f.prepare("amend", json!({"message":"Not shared"}));
        assert!(f
            .git(&["for-each-ref", "--format=%(refname)", "refs/tx/verify"])
            .is_empty());
    }
    #[test]
    fn git_revision_retention_caps_checkpoints_and_ages_records_but_keeps_unfinished() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        let repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let plan = prepare(&repo, &f.base, "discard", &json!({"paths":["file.txt"]})).unwrap();
        let seed = take_checkpoint(&repo, &plan).unwrap();
        let cp: Checkpoint = load(&checkpoint_dir(&repo, &seed).unwrap().join("record")).unwrap();
        for i in 0..34 {
            let mut item = cp.clone();
            item.id = format!("retention-{i}");
            item.at = 100 + i;
            save(
                &checkpoint_dir(&repo, &item.id).unwrap().join("record"),
                &item,
            )
            .unwrap();
        }
        f.git(&["update-ref", "refs/tx/recovery/retention-1/0", "HEAD"]);
        let old = now() - 8 * 86400;
        for prefix in ["page", "used", "job"] {
            let value = if prefix == "job" {
                json!({"jobId":"old","state":"done","message":"Done","checkpointId":null,"result":{},"root":repo.git.root,"at":old})
            } else {
                json!({"at":old,"expiresAt":old+600})
            };
            save(&repo.store.join(format!("{prefix}-old")), &value).unwrap();
        }
        save(&repo.store.join("job-unfinished"),&json!({"jobId":"unfinished","state":"running","message":"Running","checkpointId":"retention-0","result":{},"root":repo.git.root,"at":old})).unwrap();
        let rows = f.call(json!({"action":"recoveries"})).unwrap();
        assert_eq!(rows["checkpoints"].as_array().unwrap().len(), 30);
        assert!(checkpoint_dir(&repo, "retention-0").unwrap().exists());
        assert!(!checkpoint_dir(&repo, "retention-1").unwrap().exists());
        assert!(f
            .git(&[
                "for-each-ref",
                "--format=%(refname)",
                "refs/tx/recovery/retention-1"
            ])
            .is_empty());
        for prefix in ["page", "used", "job"] {
            assert!(!repo.store.join(format!("{prefix}-old")).exists());
        }
        assert!(repo.store.join("job-unfinished").exists());
    }
    #[cfg(unix)]
    #[test]
    fn git_revision_retention_enforces_gigabyte_without_deleting_unfinished_data() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        let repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let plan = prepare(&repo, &f.base, "discard", &json!({"paths":["file.txt"]})).unwrap();
        let seed = take_checkpoint(&repo, &plan).unwrap();
        let original: Checkpoint =
            load(&checkpoint_dir(&repo, &seed).unwrap().join("record")).unwrap();
        let blobs = repo.store.join("blobs");
        for i in 0..2 {
            let blob = format!("{:064x}", i + 1);
            fs::File::create(blobs.join(&blob))
                .unwrap()
                .set_len(700 * 1024 * 1024)
                .unwrap();
            let mut cp = original.clone();
            cp.id = format!("large-{i}");
            cp.at = 100 + i;
            cp.files.insert(
                "big.txt".into(),
                SavedFile {
                    blob: Some(blob),
                    mode: 0o644,
                },
            );
            save(&checkpoint_dir(&repo, &cp.id).unwrap().join("record"), &cp).unwrap();
        }
        save(&repo.store.join("job-unfinished"),&json!({"jobId":"unfinished","state":"running","message":"Running","checkpointId":"large-0","result":{},"root":repo.git.root,"at":1})).unwrap();
        // The clean-up skips a round while something else holds the lock.
        for _ in 0..50 {
            f.call(json!({"action":"status"})).unwrap();
            if !blobs.join(format!("{:064x}", 2)).exists() { break; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(checkpoint_dir(&repo, "large-0").unwrap().exists());
        assert!(!checkpoint_dir(&repo, "large-1").unwrap().exists());
        assert!(!blobs.join(format!("{:064x}", 2)).exists());
    }
    #[test]
    fn git_revision_sign_in_is_explicit_stoppable_job_without_returning_credentials() {
        let f = Fixture::new();
        let bare = f.base.join("remote.git");
        assert!(Command::new("git")
            .args(["init", "--bare", "-q"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        f.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        assert!(f
            .call(json!({"action":"prepare","operation":"signIn","args":{"remote":"origin"}}))
            .is_err());
        let started = f
            .call(json!({"action":"signIn","remote":"origin"}))
            .expect("Explicit sign-in must be available");
        let job = f.finish(started["jobId"].as_str().unwrap());
        assert_eq!(job["state"], "done");
        assert_eq!(job["result"]["operation"], "signIn");
        assert!(job["checkpointId"].is_null());
    }
    #[cfg(unix)]
    #[test]
    fn git_revision_sign_in_ui_environment_timeout_and_stop() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let mut repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let fake = f.base.join("fake-git");
        fs::write(&fake,"#!/bin/sh\ncase \"$*\" in\n *'remote get-url'*) printf 'https://example.invalid/repository\\n';;\n *'ls-remote'*) printf '%s/%s' \"$GCM_INTERACTIVE\" \"$GIT_TERMINAL_PROMPT\" > signin-started; printf 'FAKE_CREDENTIAL_MARKER' >&2; sleep 30;;\n *'remote'*) printf 'origin\\n';;\n *) printf '%s/%s' \"$GCM_INTERACTIVE\" \"$GIT_TERMINAL_PROMPT\";;\nesac\n").unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
        repo.git.program = fake;
        assert_eq!(repo.git.run(&["version"]).unwrap(), "Never/0");
        let interactive = repo.git.for_sign_in();
        assert!(
            interactive
                .deadline
                .saturating_duration_since(Instant::now())
                .as_secs()
                >= 179
        );
        assert_eq!(interactive.run(&["version"]).unwrap(), "Auto/0");
        let lock = repo.lock().unwrap();
        let started = start_sign_in(repo, "origin", lock).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !f.root.join("signin-started").exists() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(
            fs::read_to_string(f.root.join("signin-started")).unwrap(),
            "Auto/0"
        );
        f.call(json!({"action":"stop","jobId":started["jobId"]}))
            .unwrap();
        let result = f.finish(started["jobId"].as_str().unwrap());
        assert_eq!(result["state"], "stopped");
        assert!(!result.to_string().contains("FAKE_CREDENTIAL_MARKER"));
    }
    #[cfg(unix)]
    #[test]
    fn git_revision_failed_checkpoint_does_not_leave_an_unreadable_record() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        f.commit("file.txt", "base");
        let repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let plan = prepare(&repo, &f.base, "discard", &json!({"paths":["file.txt"]})).unwrap();
        symlink("file.txt", f.root.join("linked.txt")).unwrap();
        assert!(take_checkpoint(&repo, &plan).is_err());
        assert!(!fs::read_dir(&repo.store)
            .unwrap()
            .flatten()
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("checkpoint-")));
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir()
                .join(format!("tx-git-{}", terminal_bridge::new_uuid().unwrap()));
            let root = base.join("project");
            fs::create_dir_all(&root).unwrap();
            let f = Self { base, root };
            f.git(&["init", "-q", "-b", "main"]);
            f.git(&["config", "user.name", "Fixture"]);
            f.git(&["config", "user.email", "fixture@example.invalid"]);
            f.git(&["config", "commit.gpgsign", "false"]);
            f
        }
        fn git(&self, args: &[&str]) -> String {
            let r = Command::new("git")
                .args(args)
                .current_dir(&self.root)
                .output()
                .unwrap();
            assert!(
                r.status.success(),
                "fixture Git failed: {}",
                String::from_utf8_lossy(&r.stderr)
            );
            String::from_utf8_lossy(&r.stdout).trim().into()
        }
        fn ws(&self) -> Workspace {
            Workspace::open(self.root.to_str().unwrap()).unwrap()
        }
        fn call(&self, v: Value) -> Result<Value, String> {
            run(&self.base, &self.ws(), &v)
        }
        fn prepare(&self, op: &str, args: Value) -> Value {
            self.call(json!({"action":"prepare","operation":op,"args":args}))
                .unwrap()
        }
        fn finish(&self, id: &str) -> Value {
            let repo =
                Repo::open(&self.base, &self.ws(), Arc::new(AtomicBool::new(false))).unwrap();
            let deadline = Instant::now() + Duration::from_secs(65);
            loop {
                let job: Job = load(&job_path(&repo, id).unwrap()).unwrap();
                if job.state != "running" {
                    return serde_json::to_value(job).unwrap();
                }
                assert!(Instant::now() < deadline, "Git job hung");
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        fn perform(&self, op: &str, args: Value) -> Value {
            let p = self.prepare(op, args);
            let started = self
                .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
                .unwrap();
            let result = self.finish(started["jobId"].as_str().unwrap());
            assert_eq!(result["state"], "done", "{op}: {result}");
            result
        }
        fn commit(&self, name: &str, value: &str) {
            fs::write(self.root.join(name), value).unwrap();
            self.git(&["add", "--", name]);
            self.git(&["commit", "-qm", value]);
        }
    }
    #[test]
    fn git_control_reading_never_refuses_reading() {
        let f = Fixture::new();
        f.commit("a.txt", "one");
        f.commit("a.txt", "two");
        for _ in 0..4 {
            std::thread::scope(|s| {
                let all: Vec<_> = ["status", "remotes", "log", "branches", "stashes", "tags", "recoveries", "status"]
                    .map(|action| { let f = &f; (action, s.spawn(move || f.call(json!({"action": action})))) })
                    .into_iter()
                    .collect();
                for (action, one) in all {
                    let got = one.join().unwrap();
                    assert!(got.is_ok(), "{action}: {got:?}");
                    if action == "log" { assert_eq!(got.unwrap()["commits"].as_array().unwrap().len(), 2); }
                }
            });
        }
    }
    #[test]
    fn git_control_a_change_waits_briefly_and_stays_alone() {
        let f = Fixture::new();
        f.commit("a.txt", "one");
        fs::write(f.root.join("a.txt"), "two").unwrap();
        let repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        // A change is running: reading waits for its end, and gives up when it goes on.
        let change = repo.lock().unwrap();
        let began = Instant::now();
        assert_eq!(f.call(json!({"action":"status"})).unwrap_err(), BUSY);
        assert!(began.elapsed() >= Duration::from_secs(1) && began.elapsed() < Duration::from_secs(10));
        std::thread::scope(|s| {
            let reading = s.spawn(|| f.call(json!({"action":"status"})));
            std::thread::sleep(Duration::from_millis(300));
            drop(change);
            assert!(reading.join().unwrap().is_ok());
        });
        // Somebody reads: a change waits for that, and never runs beside it.
        let reader = repo.lock_reading().unwrap();
        std::thread::scope(|s| {
            let began = Instant::now();
            let change = s.spawn(|| f.call(json!({"action":"prepare","operation":"add","args":{"all":true}})));
            std::thread::sleep(Duration::from_millis(400));
            drop(reader);
            assert!(change.join().unwrap().is_ok());
            assert!(began.elapsed() >= Duration::from_millis(400));
        });
        let one = repo.lock().unwrap();
        assert_eq!(repo.lock().unwrap_err(), BUSY, "two changes at once");
        drop(one);
    }
    #[test]
    fn git_control_status_in_one_answer_says_the_same_as_before() {
        let f = Fixture::new();
        fs::write(f.root.join("new file.txt"), "x").unwrap();
        let s = f.call(json!({"action":"status"})).unwrap();
        assert_eq!((&s["unborn"], &s["branch"], &s["head"], &s["upstream"]), (&json!(true), &json!("main"), &Value::Null, &Value::Null));
        assert_eq!(s["files"], json!([{"path":"new file.txt","index":"?","worktree":"?","conflict":false}]));
        f.commit("old name.txt", "one long enough line to be seen as the same file\n");
        f.commit("b.txt", "b");
        let far = f.base.join("far.git");
        f.git(&["init", "-q", "--bare", far.to_str().unwrap()]);
        f.git(&["remote", "add", "origin", far.to_str().unwrap()]);
        f.git(&["push", "-qu", "origin", "main"]);
        f.commit("c.txt", "c");
        f.git(&["mv", "old name.txt", "ü new\u{2003}name.txt"]);
        fs::write(f.root.join("b.txt"), "changed").unwrap();
        fs::remove_file(f.root.join("c.txt")).unwrap();
        let s = f.call(json!({"action":"status"})).unwrap();
        assert_eq!((&s["ahead"], &s["behind"], &s["upstream"], &s["detached"]), (&json!(1), &json!(0), &json!("origin/main"), &json!(false)));
        assert_eq!(s["head"], json!(f.git(&["rev-parse", "HEAD"])));
        let row = |p: &str| s["files"].as_array().unwrap().iter().find(|r| r["path"] == p).map(|r| (r["index"].as_str().unwrap().to_owned(), r["worktree"].as_str().unwrap().to_owned()));
        assert_eq!(row("ü new\u{2003}name.txt"), Some(("R".into(), " ".into())));
        assert_eq!(row("old name.txt"), None);
        assert_eq!((row("b.txt"), row("c.txt")), (Some((" ".into(), "M".into())), Some((" ".into(), "D".into()))));
        // The online branch is gone, and then no branch at all.
        f.git(&["update-ref", "-d", "refs/remotes/origin/main"]);
        let s = f.call(json!({"action":"status"})).unwrap();
        assert_eq!((&s["upstream"], &s["ahead"]), (&Value::Null, &Value::Null));
        f.git(&["checkout", "-q", "--detach"]);
        let s = f.call(json!({"action":"status"})).unwrap();
        assert_eq!((&s["detached"], &s["branch"], &s["unborn"]), (&json!(true), &Value::Null, &json!(false)));
    }
    #[test]
    fn git_control_reading_leaves_the_index_of_others_alone() {
        let f = Fixture::new();
        f.commit("a.txt", "one");
        // As when an AI commits at this moment: Git may not need this lock for looking.
        fs::write(f.root.join(".git/index.lock"), "").unwrap();
        fs::write(f.root.join("a.txt"), "one").unwrap();
        for action in ["status", "log", "branches", "remotes"] { f.call(json!({"action": action})).unwrap(); }
        assert!(f.root.join(".git/index.lock").exists());
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    fn git_gets_the_users_environment_without_what_cannot_be_passed_on() {
        let given = [("=C:", "C:\\x"), ("=::", "::\\"), ("", "x"), ("GIT_DIR", "elsewhere"), ("PATH", "p")]
            .map(|(k, v)| (k.to_owned(), v.to_owned())).into_iter()
            .chain((0..300).map(|n| (format!("OWN_{n}"), "v".into())))
            .map(|(k, v)| (k.into(), v.into()));
        let env = inherited(given);
        assert_eq!(env.len(), 301);
        assert!(env.contains_key("PATH") && !env.contains_key("GIT_DIR") && env.keys().all(|k| !k.contains('=')));
        assert!(inherited((0..5000).map(|n| (format!("N{n}").into(), "v".into()))).len() < agent_process::MAX_ENV);
    }
    #[test]
    fn git_control_unborn_unicode_and_staged_only_checkpoint_recovery() {
        let f = Fixture::new();
        fs::write(f.root.join("hello ñ world.txt"), "first").unwrap();
        assert_eq!(f.call(json!({"action":"status"})).unwrap()["unborn"], true);
        f.perform("add", json!({"all":true}));
        let p = f.prepare("commit", json!({"message":"First greeting"}));
        assert!(f
            .call(json!({"action":"execute","planId":p["planId"]}))
            .is_err());
        let started = f
            .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
            .unwrap();
        assert_eq!(
            f.finish(started["jobId"].as_str().unwrap())["state"],
            "done"
        );
        assert!(f
            .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
            .is_err());
        fs::write(f.root.join("hello ñ world.txt"), "staged only").unwrap();
        f.perform("add", json!({"paths":["hello ñ world.txt"]}));
        fs::write(f.root.join("hello ñ world.txt"), "working only").unwrap();
        let unstaged = f.perform("unstage", json!({"paths":["hello ñ world.txt"]}));
        f.git(&["gc", "--prune=now"]);
        f.perform("recover", json!({"checkpointId":unstaged["checkpointId"]}));
        assert_eq!(f.git(&["show", ":hello ñ world.txt"]), "staged only");
        assert_eq!(
            fs::read_to_string(f.root.join("hello ñ world.txt")).unwrap(),
            "working only"
        );
        f.perform("commit", json!({"message":"Staged version"}));
        let head = f.git(&["rev-parse", "HEAD"]);
        assert!(
            !f.call(json!({"action":"show","commit":head})).unwrap()["changes"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        f.perform("undoCommit", json!({}));
        assert_eq!(
            fs::read_to_string(f.root.join("hello ñ world.txt")).unwrap(),
            "working only"
        );
    }
    #[test]
    fn git_control_branches_tags_stashes_and_discard_have_a_way_back() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        f.perform("branchCreate", json!({"name":"feature"}));
        f.perform(
            "branchRename",
            json!({"name":"feature","newName":"renamed"}),
        );
        f.perform("branchSwitch", json!({"name":"renamed"}));
        f.perform("tagCreate", json!({"name":"v-test"}));
        assert_eq!(
            f.call(json!({"action":"tags"})).unwrap()["tags"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        fs::write(f.root.join("file.txt"), "edited").unwrap();
        fs::write(f.root.join("new file.txt"), "new").unwrap();
        f.perform("stashSave", json!({"message":"Saved work"}));
        assert!(!f.root.join("new file.txt").exists());
        f.perform("stashApply", json!({"stash":"stash@{0}"}));
        assert_eq!(
            fs::read_to_string(f.root.join("file.txt")).unwrap(),
            "edited"
        );
        let dropped = f.perform("stashDrop", json!({"stash":"stash@{0}"}));
        assert!(f.call(json!({"action":"stashes"})).unwrap()["stashes"]
            .as_array()
            .unwrap()
            .is_empty());
        f.perform("recover", json!({"checkpointId":dropped["checkpointId"]}));
        assert_eq!(
            f.call(json!({"action":"stashes"})).unwrap()["stashes"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let discarded = f.perform("discard", json!({"paths":["file.txt","new file.txt"]}));
        assert_eq!(fs::read_to_string(f.root.join("file.txt")).unwrap(), "base");
        assert!(!f.root.join("new file.txt").exists());
        f.perform("recover", json!({"checkpointId":discarded["checkpointId"]}));
        assert_eq!(
            fs::read_to_string(f.root.join("new file.txt")).unwrap(),
            "new"
        );
        f.perform("stashSave", json!({}));
        f.perform("branchSwitch", json!({"name":"main"}));
        f.perform("branchDelete", json!({"name":"renamed"}));
        f.perform("tagDelete", json!({"name":"v-test"}));
    }
    #[test]
    fn git_control_push_exact_preview_rejects_remote_race_and_published_amend() {
        let f = Fixture::new();
        f.commit("base.txt", "base");
        let bare = f.base.join("remote.git");
        assert!(Command::new("git")
            .args(["init", "--bare", "-q"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        f.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        let preview = f.prepare("push", json!({"remote":"origin","branch":"main"}));
        assert_eq!(preview["details"]["commits"].as_array().unwrap().len(), 1);
        let started = f
            .call(json!({"action":"execute","planId":preview["planId"],"confirmed":true}))
            .unwrap();
        assert_eq!(
            f.finish(started["jobId"].as_str().unwrap())["state"],
            "done"
        );
        assert!(f
            .call(json!({"action":"prepare","operation":"amend","args":{"message":"No rewrite"}}))
            .is_err());
        f.commit("local.txt", "local");
        f.perform("amend", json!({"message":"Local unpublished change"}));
        let preview = f.prepare("push", json!({"remote":"origin","branch":"main"}));
        let other = Fixture::new();
        other.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        other.git(&["fetch", "origin"]);
        other.git(&["reset", "--hard", "origin/main"]);
        other.commit("remote.txt", "remote");
        other.git(&["push", "-q", "origin", "HEAD:main"]);
        assert_eq!(
            f.call(json!({"action":"execute","planId":preview["planId"],"confirmed":true}))
                .unwrap_err(),
            STALE
        );
        f.perform("fetch", json!({"remote":"origin"}));
        assert!(f.call(json!({"action":"prepare","operation":"pull","args":{"remote":"origin","branch":"main"}})).is_err());
        f.perform("merge", json!({"target":"origin/main"}));
        f.perform("push", json!({"remote":"origin","branch":"main"}));
    }
    #[test]
    fn git_control_conflict_continue_abort_and_rebase_labels() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        f.git(&["checkout", "-qb", "feature"]);
        f.commit("file.txt", "theirs");
        f.git(&["checkout", "-q", "main"]);
        f.commit("file.txt", "ours");
        let p = f.prepare("merge", json!({"target":"feature"}));
        let started = f
            .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
            .unwrap();
        assert_eq!(
            f.finish(started["jobId"].as_str().unwrap())["state"],
            "failed"
        );
        assert_eq!(
            f.call(json!({"action":"conflicts"})).unwrap()["files"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let aborted = f.perform("abort", json!({}));
        assert_eq!(
            f.call(json!({"action":"status"})).unwrap()["operation"],
            Value::Null
        );
        f.perform("recover", json!({"checkpointId":aborted["checkpointId"]}));
        assert_eq!(
            f.call(json!({"action":"status"})).unwrap()["operation"],
            "merge"
        );
        f.perform("conflictTake", json!({"path":"file.txt","side":"ours"}));
        f.perform("continue", json!({}));
        assert_eq!(fs::read_to_string(f.root.join("file.txt")).unwrap(), "ours");
    }
    #[test]
    fn git_control_stale_paths_and_linked_worktree_share_one_lock() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        let p = f.prepare("commit", json!({"message":"stale"}));
        fs::write(f.root.join("file.txt"), "new").unwrap();
        assert_eq!(
            f.call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
                .unwrap_err(),
            STALE
        );
        for path in ["../outside", "-option", ".git/config"] {
            assert!(f
                .call(json!({"action":"prepare","operation":"add","args":{"paths":[path]}}))
                .is_err());
        }
        let copy = f.base.join("linked");
        f.git(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "linked",
            copy.to_str().unwrap(),
        ]);
        let a = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let ws = Workspace::open(copy.to_str().unwrap()).unwrap();
        let b = Repo::open(&f.base, &ws, Arc::new(AtomicBool::new(false))).unwrap();
        assert_eq!(a.id, b.id);
        let guard = a.lock().unwrap();
        assert!(b.lock().is_err());
        drop(guard);
        assert!(f
            .call(json!({"action":"prepare","operation":"branchDelete","args":{"name":"linked"}}))
            .is_err());
    }
    #[test]
    fn git_control_graph_pages_cherry_pick_revert_and_detached_status() {
        let f = Fixture::new();
        f.commit("base.txt", "base");
        f.git(&["checkout", "-qb", "feature"]);
        f.commit("picked.txt", "picked");
        let picked = f.git(&["rev-parse", "HEAD"]);
        f.git(&["checkout", "-q", "main"]);
        f.perform("cherryPick", json!({"commit":picked}));
        f.perform("revert", json!({"commit":"HEAD"}));
        assert!(!f.root.join("picked.txt").exists());
        let page = f.call(json!({"action":"log","limit":1})).unwrap();
        assert_eq!(page["commits"].as_array().unwrap().len(), 1);
        assert!(page["cursor"].is_string());
        let next = f
            .call(json!({"action":"log","cursor":page["cursor"],"limit":1}))
            .unwrap();
        assert_ne!(page["commits"][0]["oid"], next["commits"][0]["oid"]);
        f.git(&["checkout", "-q", "--detach", "HEAD"]);
        assert_eq!(
            f.call(json!({"action":"status"})).unwrap()["detached"],
            true
        );
    }
    #[test]
    fn git_control_fast_forward_pull_and_first_commit_undo() {
        let f = Fixture::new();
        f.commit("base.txt", "base");
        f.perform("undoCommit", json!({}));
        assert_eq!(f.call(json!({"action":"status"})).unwrap()["unborn"], true);
        assert!(f.root.join("base.txt").exists());
        f.perform("commit", json!({"message":"Restored first commit"}));
        let bare = f.base.join("remote.git");
        assert!(Command::new("git")
            .args(["init", "--bare", "-q"])
            .arg(&bare)
            .status()
            .unwrap()
            .success());
        f.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        f.git(&["push", "-q", "origin", "main"]);
        let other = Fixture::new();
        other.git(&["remote", "add", "origin", bare.to_str().unwrap()]);
        other.perform("pull", json!({"remote":"origin","branch":"main"}));
        assert_eq!(
            other.git(&["rev-parse", "HEAD"]),
            f.git(&["rev-parse", "HEAD"])
        );
        f.commit("next.txt", "next");
        f.git(&["push", "-q", "origin", "main"]);
        other.perform("pull", json!({"remote":"origin","branch":"main"}));
        assert_eq!(
            fs::read_to_string(other.root.join("next.txt")).unwrap(),
            "next"
        );
    }
    #[test]
    fn git_control_rebase_conflict_labels_continue_and_abort() {
        let f = Fixture::new();
        f.commit("file.txt", "base");
        f.git(&["checkout", "-qb", "feature"]);
        f.commit("file.txt", "feature");
        f.git(&["checkout", "-q", "main"]);
        f.commit("file.txt", "main");
        let p = f.prepare("rebase", json!({"target":"feature"}));
        let started = f
            .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
            .unwrap();
        assert_eq!(
            f.finish(started["jobId"].as_str().unwrap())["state"],
            "failed"
        );
        let rows = f.call(json!({"action":"conflicts"})).unwrap();
        assert_eq!(rows["operation"], "rebase");
        assert_eq!(rows["theirsMeaning"], "The commit being replayed");
        let aborted = f.perform("abort", json!({}));
        assert_eq!(fs::read_to_string(f.root.join("file.txt")).unwrap(), "main");
        f.perform("recover", json!({"checkpointId":aborted["checkpointId"]}));
        f.perform("conflictTake", json!({"path":"file.txt","side":"theirs"}));
        f.perform("continue", json!({}));
        assert_eq!(
            f.call(json!({"action":"status"})).unwrap()["operation"],
            Value::Null
        );
        assert_eq!(fs::read_to_string(f.root.join("file.txt")).unwrap(), "main");
    }
    #[test]
    fn git_control_push_uses_push_address_and_tags_count_as_published() {
        let f = Fixture::new();
        f.commit("file.txt", "first");
        let fetch = f.base.join("fetch.git");
        let push = f.base.join("push.git");
        for p in [&fetch, &push] {
            assert!(Command::new("git")
                .args(["init", "--bare", "-q"])
                .arg(p)
                .status()
                .unwrap()
                .success());
        }
        f.git(&["remote", "add", "origin", fetch.to_str().unwrap()]);
        f.git(&[
            "remote",
            "set-url",
            "--push",
            "origin",
            push.to_str().unwrap(),
        ]);
        f.perform("push", json!({"remote":"origin","branch":"main"}));
        f.commit("second.txt", "second");
        let p = f.prepare("push", json!({"remote":"origin","branch":"main"}));
        assert_eq!(p["details"]["commits"].as_array().unwrap().len(), 1);
        f.perform("push", json!({"remote":"origin","branch":"main"}));
        f.git(&["tag", "published"]);
        f.git(&["push", "-q", fetch.to_str().unwrap(), "refs/tags/published"]);
        assert!(f.call(json!({"action":"prepare","operation":"amend","args":{"message":"Refuse tagged publication"}})).is_err());
    }
    #[test]
    fn git_control_literal_paths_expiry_and_ignored_collision() {
        let f = Fixture::new();
        f.commit("base.txt", "base");
        fs::write(f.root.join("[file].txt"), "literal").unwrap();
        fs::write(f.root.join("f.txt"), "other").unwrap();
        f.perform("add", json!({"paths":["[file].txt"]}));
        assert!(f
            .git(&["diff", "--cached", "--name-only"])
            .contains("[file].txt"));
        assert!(!f
            .git(&["diff", "--cached", "--name-only"])
            .contains("f.txt"));
        let p = f.prepare("commit", json!({"message":"Expired"}));
        let repo = Repo::open(&f.base, &f.ws(), Arc::new(AtomicBool::new(false))).unwrap();
        let path = plan_path(&repo, p["planId"].as_str().unwrap()).unwrap();
        let mut stored: Plan = load(&path).unwrap();
        stored.expires_at = 0;
        save(&path, &stored).unwrap();
        assert_eq!(
            f.call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
                .unwrap_err(),
            STALE
        );
        f.git(&["reset", "--hard", "HEAD"]);
        f.git(&["checkout", "-qb", "incoming"]);
        f.commit("ignored.txt", "incoming");
        f.git(&["checkout", "-q", "main"]);
        fs::write(f.root.join(".git/info/exclude"), "ignored.txt\n").unwrap();
        fs::write(f.root.join("ignored.txt"), "private local").unwrap();
        assert!(f
            .call(json!({"action":"prepare","operation":"branchSwitch","args":{"name":"incoming"}}))
            .is_err());
        assert_eq!(
            fs::read_to_string(f.root.join("ignored.txt")).unwrap(),
            "private local"
        );
    }
    #[cfg(unix)]
    #[test]
    fn git_control_stop_ends_git_hook_and_never_returns_raw_credentials() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        f.commit("file.txt", "base");
        fs::write(f.root.join("file.txt"), "changed").unwrap();
        f.git(&["add", "file.txt"]);
        let hook = f.root.join(".git/hooks/pre-commit");
        fs::write(
            &hook,
            "#!/bin/sh\nprintf 'CREDENTIAL_TEST_NOT_REAL' >&2\ntouch hook-started\nsleep 30\n",
        )
        .unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
        let p = f.prepare("commit", json!({"message":"Stopped commit"}));
        let job = f
            .call(json!({"action":"execute","planId":p["planId"],"confirmed":true}))
            .unwrap();
        let start = Instant::now();
        while !f.root.join("hook-started").exists() {
            assert!(start.elapsed() < Duration::from_secs(15));
            std::thread::sleep(Duration::from_millis(20));
        }
        f.call(json!({"action":"stop","jobId":job["jobId"]}))
            .unwrap();
        let done = f.finish(job["jobId"].as_str().unwrap());
        assert_eq!(done["state"], "stopped");
        assert!(!done.to_string().contains("CREDENTIAL_TEST"));
        assert!(done["checkpointId"].is_string());
    }
}

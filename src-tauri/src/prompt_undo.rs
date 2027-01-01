//! Selective undo of files changed during one prompt. Never writes Git metadata.
use crate::{services, settings, task_capture, terminal_bridge as bridge, workspace::Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant, UNIX_EPOCH},
};
const MAX_FILE: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 10_000;
const MAX_POINT: usize = 32 * 1024 * 1024;
const MAX_STORE: u64 = 256 * 1024 * 1024;
const KEEP: usize = 30;
const AGE: u64 = 14 * 86400;
fn now() -> u64 {
    crate::terminal_talk::now()
}
fn id() -> Result<String, String> {
    bridge::new_uuid()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn reason(code: &str, text: &str) -> Value {
    json!({"code":code,"text":text})
}
fn chat() -> Value {
    json!({"mode":"filesOnly","text":"Only the files go back. The AI still remembers this prompt."})
}
fn changed() -> Value {
    reason("changed", "This file changed again, so TX will leave it.")
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct Entry {
    hash: String,
    stamp: String,
    mode: u32,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct Image {
    files: BTreeMap<String, Entry>,
    blocked: BTreeSet<String>,
}
impl Image {
    fn blocked(&self, path: &str) -> bool {
        let mut part = String::new();
        path.split('/').any(|p| {
            if !part.is_empty() {
                part.push('/');
            }
            part.push_str(p);
            self.blocked
                .contains(&task_capture::digest(part.as_bytes()))
        })
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Point {
    id: String,
    session_id: u64,
    conversation_id: String,
    turn_id: String,
    source_id: String,
    previous: String,
    copy_name: Option<String>,
    created: u64,
    state: String,
    ambiguous: bool,
    before: Image,
    after: Option<Image>,
    input: u64,
    #[serde(default)]
    prompt_id: String,
    restricted: Option<BTreeSet<String>>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Plan {
    id: String,
    point: String,
    expires: u64,
    files: BTreeMap<String, Option<Entry>>,
}
#[derive(Default, Serialize, Deserialize)]
struct State {
    points: Vec<Point>,
    plans: Vec<Plan>,
    notices: BTreeMap<u64, BTreeSet<String>>,
    #[serde(default)]
    pending: BTreeMap<u64, String>,
}
struct Engine {
    dir: PathBuf,
    root: PathBuf,
    state: State,
    _lock: fs::File,
    copy_guard: Option<(PathBuf, PathBuf, String)>,
}
fn regular(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    m.is_file() && !m.file_type().is_symlink()
}
fn stamp(m: &fs::Metadata) -> (String, u32) {
    let at = m
        .modified()
        .ok()
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |v| v.as_nanos());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (
            format!(
                "{}:{at}:{}:{}:{}:{}",
                m.len(),
                m.ctime(),
                m.ctime_nsec(),
                m.dev(),
                m.ino()
            ),
            m.mode() & 0o777,
        )
    }
    #[cfg(not(unix))]
    {
        (
            format!("{}:{at}:{}", m.len(), m.permissions().readonly()),
            if m.permissions().readonly() {
                0o444
            } else {
                0o644
            },
        )
    }
}
fn safe_name(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 2048
        && path.split('/').all(|p| {
            !p.is_empty()
                && p != "."
                && p != ".."
                && !p.ends_with(['.', ' '])
                && !p
                    .chars()
                    .any(|c| c.is_control() || "\\:<>\"|?*".contains(c))
        })
}
fn excluded(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with(".env")
        || n.contains("credential")
        || n.contains("secret")
        || n.starts_with(".tx-undo-")
        || [
            ".git",
            ".hg",
            ".svn",
            "node_modules",
            "target",
            "dist",
            "build",
            ".next",
            ".cache",
            ".lean-ide-trash",
            ".ssh",
            ".aws",
            ".azure",
            ".gnupg",
            ".npmrc",
            ".pypirc",
            ".docker",
            ".kube",
            "auth.json",
            ".netrc",
            "credentials",
            "credentials.json",
            "secrets.json",
            "secrets.yaml",
            "id_rsa",
            "id_ed25519",
        ]
        .contains(&n.as_str())
        || [".pem", ".key", ".p12", ".pfx", ".keystore"]
            .iter()
            .any(|e| n.ends_with(e))
}
fn glob(pattern: &str, text: &str) -> bool {
    let (p, t) = (pattern.as_bytes(), text.as_bytes());
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < t.len() {
        if i < p.len() && (p[i] == b'?' || p[i] == t[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == b'*' {
            star = Some(i);
            i += 1;
            mark = j;
        } else if let Some(s) = star {
            mark += 1;
            j = mark;
            i = s + 1;
        } else {
            return false;
        }
    }
    while i < p.len() && p[i] == b'*' {
        i += 1;
    }
    i == p.len()
}
fn ignored(path: &str, rules: &[(String, String)]) -> bool {
    rules.iter().any(|(base, rule)| {
        let Some(local) = path.strip_prefix(base).and_then(|s| {
            if base.is_empty() {
                Some(s)
            } else {
                s.strip_prefix('/')
            }
        }) else {
            return false;
        };
        let p = rule
            .trim_start_matches('!')
            .trim_start_matches('/')
            .trim_end_matches('/');
        if p.contains('/') {
            glob(p, local) || local.starts_with(&format!("{p}/"))
        } else {
            local.split('/').any(|c| glob(p, c))
        }
    })
}
pub(crate) fn secret_content(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return true;
    };
    bytes.contains(&0)
        || crate::terminal_control::secret(text)
        || text.lines().any(|l| {
            l.split_once('=')
                .or_else(|| l.split_once(':'))
                .is_some_and(|(k, v)| {
                    crate::terminal_control::secret_name(k) && !v.trim().is_empty()
                })
        })
}
impl Engine {
    fn open(base: &Path, root: &Path) -> Result<Self, String> {
        let root = fs::canonicalize(root).map_err(err)?;
        fs::create_dir_all(base).map_err(err)?;
        let base = fs::canonicalize(base).map_err(err)?;
        let dir = base
            .join("prompt-undo")
            .join(task_capture::digest(root.to_string_lossy().as_bytes()));
        if dir.starts_with(&root) {
            return Err("Undo storage must be outside the project.".into());
        }
        fs::create_dir_all(&dir).map_err(err)?;
        let dir = fs::canonicalize(&dir).map_err(err)?;
        if dir.starts_with(&root) {
            return Err("Undo storage must be outside the project.".into());
        }
        fs::create_dir_all(dir.join("blobs")).map_err(err)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(err)?;
        }
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("lock"))
            .map_err(err)?;
        if !crate::file_guard::lock_soon(&lock) {
            return Err("Another undo operation is running. Try again shortly.".into());
        }
        let text = settings::read_recovery(&dir)?.text;
        let state = if text.is_empty() {
            State::default()
        } else {
            serde_json::from_str(&text)
                .map_err(|_| "Undo records could not be read. No files were changed.")?
        };
        let mut e = Self {
            dir,
            root,
            state,
            _lock: lock,
            copy_guard: None,
        };
        e.cleanup()?;
        Ok(e)
    }
    fn save(&self) -> Result<(), String> {
        let text = serde_json::to_string(&self.state).map_err(err)?;
        if text.len() > 16 * 1024 * 1024 {
            return Err("Undo records reached their size limit.".into());
        }
        settings::write_recovery(&self.dir, &text)
    }
    fn cleanup(&mut self) -> Result<(), String> {
        self.state.plans.retain(|p| p.expires >= now());
        let protected: BTreeSet<_> = self.state.plans.iter().map(|p| p.point.clone()).collect();
        let count = self.state.points.len();
        let mut remove = count.saturating_sub(KEEP);
        self.state.points.retain(|p| {
            let keep = protected.contains(&p.id)
                || matches!(p.state.as_str(), "capturing" | "applying" | "interrupted");
            if !keep && (remove > 0 || now().saturating_sub(p.created) > AGE) {
                remove = remove.saturating_sub(1);
                false
            } else {
                true
            }
        });
        let refs: BTreeSet<_> = self
            .state
            .points
            .iter()
            .flat_map(|p| std::iter::once(&p.before).chain(p.after.iter()))
            .flat_map(|i| i.files.values().map(|e| e.hash.clone()))
            .collect();
        for f in fs::read_dir(self.dir.join("blobs")).map_err(err)? {
            let f = f.map_err(err)?;
            let name = f.file_name().to_string_lossy().into_owned();
            if name.len() == 64
                && name.bytes().all(|c| c.is_ascii_hexdigit())
                && !refs.contains(&name)
                && f.file_type().map_err(err)?.is_file()
            {
                fs::remove_file(f.path()).map_err(err)?;
            }
        }
        self.save()
    }
    fn bytes(&self) -> Result<u64, String> {
        fs::read_dir(self.dir.join("blobs"))
            .map_err(err)?
            .try_fold(0u64, |n, f| {
                Ok(n + f.map_err(err)?.metadata().map_err(err)?.len())
            })
    }
    fn blob(&self, bytes: &[u8]) -> Result<String, String> {
        let hash = task_capture::digest(bytes);
        let path = self.dir.join("blobs").join(&hash);
        if path.exists() {
            return Ok(hash);
        }
        if self.bytes()? + bytes.len() as u64 > MAX_STORE {
            return Err("Undo storage is full. Existing recovery points were kept.".into());
        }
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(err)?;
        f.write_all(bytes).and_then(|_| f.sync_all()).map_err(err)?;
        Ok(hash)
    }
    fn validate_scope(&self) -> Result<(), String> {
        if let Some((base, project, name)) = &self.copy_guard {
            let ws = Workspace::open(project.to_string_lossy().as_ref())?;
            if crate::copies::folder(base, &ws, name)? != self.root {
                return Err("This copy changed. No files were put back.".into());
            }
        }
        Ok(())
    }
    fn snapshot(&self, keep: bool) -> Result<Image, String> {
        self.validate_scope()?;
        let deadline = Instant::now() + Duration::from_secs(12);
        let mut out = Image::default();
        let mut rules = vec![];
        let mut total = 0usize;
        let mut visits = 0usize;
        if self.root.ancestors().any(|p| p.join(".git").exists()) {
            let mut cmd = std::process::Command::new("git");
            cmd.current_dir(&self.root)
                .args([
                    "--no-pager",
                    "-c",
                    "core.fsmonitor=false",
                    "ls-files",
                    "-z",
                    "--cached",
                    "--others",
                    "--ignored",
                    "--exclude-standard",
                ])
                .env("GIT_OPTIONAL_LOCKS", "0")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let ignored = crate::snapshots::output(cmd, deadline)
                .map_err(|_| "TX could not read which files Git ignores. Nothing was captured.")?;
            for path in ignored.split(|b| *b == 0).filter(|p| !p.is_empty()) {
                out.blocked.insert(task_capture::digest(path));
            }
        }
        self.walk(
            "",
            &mut rules,
            &mut out,
            keep,
            &mut total,
            &mut visits,
            deadline,
        )?;
        Ok(out)
    }
    fn walk(
        &self,
        relative: &str,
        rules: &mut Vec<(String, String)>,
        out: &mut Image,
        keep: bool,
        total: &mut usize,
        visits: &mut usize,
        deadline: Instant,
    ) -> Result<(), String> {
        if Instant::now() > deadline {
            return Err("Saving this prompt took too long. No undo point was made.".into());
        }
        let parts: Vec<_> = relative.split('/').filter(|p| !p.is_empty()).collect();
        let held = services::hold(&self.root, &parts)
            .map_err(|_| "TX could not safely read this folder.")?;
        let inherited = rules.len();
        let ignore = held.path.join(".gitignore");
        let ignore_meta = fs::symlink_metadata(&ignore);
        if ignore_meta
            .as_ref()
            .is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound)
        {
            return Err("TX could not read the ignore rules.".into());
        }
        if ignore_meta.is_ok() {
            let text = services::read_bounded(&ignore, 64 * 1024)?
                .ok_or("The ignore file is too large.")?;
            let text =
                std::str::from_utf8(&text).map_err(|_| "The ignore file could not be read.")?;
            for l in text
                .trim_start_matches('\u{feff}')
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
            {
                if l.contains(['[', ']', '\\']) {
                    return Err(
                        "This ignore file needs a rule TX cannot safely capture yet.".into(),
                    );
                }
                rules.push((relative.into(), l.into()));
            }
        }
        for item in fs::read_dir(&held.path).map_err(err)? {
            *visits += 1;
            if *visits > MAX_FILES * 2 || Instant::now() > deadline {
                return Err("This folder has too many files for prompt undo.".into());
            }
            let item = item.map_err(err)?;
            let name = item.file_name().to_string_lossy().into_owned();
            let path = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            let blocked = task_capture::digest(path.as_bytes());
            if !safe_name(&path) || excluded(&name) || ignored(&path, rules) || out.blocked(&path) {
                out.blocked.insert(blocked);
                continue;
            }
            let m = fs::symlink_metadata(item.path()).map_err(err)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    out.blocked.insert(blocked);
                    continue;
                }
            }
            if m.is_dir() && !m.file_type().is_symlink() {
                self.walk(&path, rules, out, keep, total, visits, deadline)?;
                continue;
            }
            if !regular(&m) || m.len() > MAX_FILE as u64 {
                out.blocked.insert(blocked);
                continue;
            }
            let Some(bytes) = services::read_bounded(&item.path(), MAX_FILE)? else {
                out.blocked.insert(blocked);
                continue;
            };
            let next = fs::symlink_metadata(item.path()).map_err(err)?;
            if stamp(&m) != stamp(&next) {
                return Err(
                    "A file changed while TX was saving it. Try again after work finishes.".into(),
                );
            }
            if secret_content(&bytes) {
                out.blocked.insert(blocked);
                continue;
            }
            *total += bytes.len();
            if *total > MAX_POINT || out.files.len() >= MAX_FILES {
                return Err("This prompt is too large to keep an undo point.".into());
            }
            let hash = if keep {
                self.blob(&bytes)?
            } else {
                task_capture::digest(&bytes)
            };
            let (stamp, mode) = stamp(&next);
            out.files.insert(path, Entry { hash, stamp, mode });
        }
        rules.truncate(inherited);
        Ok(())
    }
    fn begin(
        &mut self,
        session: u64,
        conversation: &str,
        previous: &str,
        copy: Option<String>,
        mixed: bool,
    ) -> Result<String, String> {
        if let Some(p) = self.state.points.iter().find(|p| {
            p.session_id == session
                && p.state == "capturing"
                && (p.conversation_id == conversation || p.conversation_id.is_empty())
                && p.previous == previous
        }) {
            return Ok(p.id.clone());
        }
        if self
            .state
            .points
            .iter()
            .filter(|p| p.state == "capturing")
            .count()
            >= 8
        {
            return Err("Too many prompts are waiting to finish.".into());
        }
        self.state.plans.clear();
        let mixed = mixed
            || self
                .state
                .points
                .iter()
                .any(|p| p.state == "capturing" && p.session_id != session);
        if mixed {
            for p in self
                .state
                .points
                .iter_mut()
                .filter(|p| p.state == "capturing")
            {
                p.ambiguous = true;
            }
        }
        let before = self.snapshot(true)?;
        let point = id()?;
        self.state.points.push(Point {
            id: point.clone(),
            session_id: session,
            conversation_id: conversation.into(),
            turn_id: String::new(),
            source_id: String::new(),
            previous: previous.into(),
            copy_name: copy,
            created: now(),
            state: "capturing".into(),
            ambiguous: mixed,
            before,
            after: None,
            input: 0,
            prompt_id: String::new(),
            restricted: None,
        });
        self.save()?;
        Ok(point)
    }
    fn finish(&mut self, id: &str, turn: &str, source: &str, mixed: bool) -> Result<(), String> {
        let index = self
            .state
            .points
            .iter()
            .position(|p| p.id == id)
            .ok_or("This undo point is no longer available.")?;
        if self.state.points[index].state != "capturing" {
            return Ok(());
        }
        let after = if let Some(after) = self.state.points[index].after.clone() {
            after
        } else {
            self.snapshot(true)?
        };
        let p = &mut self.state.points[index];
        p.after = Some(after);
        p.turn_id = turn.into();
        p.source_id = source.into();
        p.ambiguous |= mixed;
        p.state = "ready".into();
        self.save()
    }
    fn paths(point: &Point) -> Vec<String> {
        let Some(after) = &point.after else {
            return vec![];
        };
        point
            .before
            .files
            .keys()
            .chain(after.files.keys())
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .filter(|path| {
                !point.before.blocked(path)
                    && !after.blocked(path)
                    && point.restricted.as_ref().is_none_or(|s| s.contains(path))
                    && point.before.files.get(path).map(|e| (&e.hash, e.mode))
                        != after.files.get(path).map(|e| (&e.hash, e.mode))
            })
            .collect()
    }
    fn preview(&mut self, id: &str, busy: bool) -> Result<Value, String> {
        if busy {
            return Err("This AI may still be working. Wait until it has finished.".into());
        }
        let p = self
            .state
            .points
            .iter()
            .find(|p| p.id == id)
            .ok_or("This undo point is no longer available.")?
            .clone();
        if p.state != "ready" && p.state != "interrupted" {
            return Err("This prompt has no finished undo point.".into());
        }
        let current = self.snapshot(false)?;
        let after = p
            .after
            .as_ref()
            .ok_or("This prompt did not finish saving its files.")?;
        let mut entries = BTreeMap::new();
        let mut files = vec![];
        for path in Self::paths(&p) {
            if current.blocked(&path) {
                continue;
            }
            let expected = after.files.get(&path);
            let eligible = current.files.get(&path) == expected;
            entries.insert(path.clone(), expected.cloned());
            files.push(json!({"path":path,"change":if !p.before.files.contains_key(&path){"created"}else if !after.files.contains_key(&path){"deleted"}else{"modified"},"eligible":eligible,"selected":eligible&&!p.ambiguous,"reason":if !eligible{changed()}else if p.ambiguous{reason("ambiguous","TX cannot tell who changed this file. Choose it only if you want it put back.")}else{reason("ready","This file can be put back.")}}));
        }
        if self.state.plans.len() >= 64 {
            return Err("Close an old undo preview and try again shortly.".into());
        }
        let plan = Plan {
            id: id_gen()?,
            point: p.id.clone(),
            expires: now() + 300,
            files: entries,
        };
        let result = json!({"previewId":plan.id,"pointId":p.id,"expiresAt":plan.expires,"files":files,"chat":chat(),"reason":reason("preview","Choose the files to put back.")});
        self.state.plans.push(plan);
        self.save()?;
        Ok(result)
    }
    fn apply(&mut self, preview: &str, paths: &[String], busy: bool) -> Result<Value, String> {
        if busy {
            return Err("This AI may still be working. Wait until it has finished.".into());
        }
        let pi = self
            .state
            .plans
            .iter()
            .position(|p| p.id == preview && p.expires >= now())
            .ok_or("This preview expired. Review the files again.")?;
        let plan = self.state.plans[pi].clone();
        let original = self
            .state
            .points
            .iter()
            .find(|p| p.id == plan.point)
            .ok_or("This undo point is no longer available.")?
            .clone();
        let selected: BTreeSet<_> = paths.iter().cloned().collect();
        if selected.iter().any(|p| !plan.files.contains_key(p)) {
            return Err("Choose only files from this preview.".into());
        }
        if selected.is_empty() {
            return Ok(
                json!({"operationId":null,"state":"unchanged","restored":[],"left":[],"undoPointId":null,"chat":chat(),"noticePending":self.state.notices.contains_key(&original.session_id)}),
            );
        }
        let before = self.snapshot(true)?;
        let recovery_id = id()?;
        let mut recovery = Point {
            id: recovery_id.clone(),
            session_id: original.session_id,
            conversation_id: original.conversation_id.clone(),
            turn_id: original.turn_id.clone(),
            source_id: original.source_id.clone(),
            previous: String::new(),
            copy_name: original.copy_name.clone(),
            created: now(),
            state: "interrupted".into(),
            ambiguous: false,
            before: before.clone(),
            after: Some(before.clone()),
            input: original.input,
            prompt_id: String::new(),
            restricted: Some(BTreeSet::new()),
        };
        self.state.plans.remove(pi);
        self.state.points.push(recovery.clone());
        self.save()?;
        let mut restored = vec![];
        let mut left = vec![];
        let deadline = Instant::now() + Duration::from_secs(30);
        for path in selected {
            if Instant::now() > deadline {
                left.push(json!({"path":path,"reason":reason("limit","TX stopped at its time limit. This file was left unchanged.")}));
                continue;
            }
            let current = self.snapshot(false)?;
            if current.blocked(&path) {
                continue;
            }
            if current.files.get(&path) != plan.files[&path].as_ref() {
                left.push(json!({"path":path,"reason":changed()}));
                continue;
            }
            recovery.restricted.as_mut().unwrap().insert(path.clone());
            if let Some(target) = original.before.files.get(&path) {
                let mut pending = target.clone();
                pending.stamp = "pending".into();
                recovery
                    .after
                    .as_mut()
                    .unwrap()
                    .files
                    .insert(path.clone(), pending);
            } else {
                recovery.after.as_mut().unwrap().files.remove(&path);
            }
            if let Some(p) = self.state.points.iter_mut().find(|p| p.id == recovery_id) {
                *p = recovery.clone();
            }
            self.save()?;
            let result = self.restore(
                &path,
                plan.files[&path].as_ref(),
                original.before.files.get(&path),
            );
            match result{Ok(())=>{restored.push(path.clone());recovery.restricted.as_mut().unwrap().insert(path.clone());if let Some(e)=self.read_one(&path)?{recovery.after.as_mut().unwrap().files.insert(path.clone(),e);}else{recovery.after.as_mut().unwrap().files.remove(&path);}self.state.notices.entry(original.session_id).or_default().insert(path);},Err(_)=>left.push(json!({"path":path,"reason":reason("changed","TX could not safely put this file back, so it was left for review.")}))}
            if let Some(p) = self.state.points.iter_mut().find(|p| p.id == recovery_id) {
                *p = recovery.clone();
            }
            self.save()?;
        }
        // A completed partial operation is finished too. Only an early return/crash keeps
        // the journal protected as interrupted; ordinary conflicts must not pin it forever.
        recovery.state = "ready".into();
        if let Some(p) = self.state.points.iter_mut().find(|p| p.id == recovery_id) {
            *p = recovery;
        }
        if !restored.is_empty() && left.is_empty() {
            if let Some(p) = self.state.points.iter_mut().find(|p| p.id == original.id) {
                p.state = "applied".into();
            }
        }
        self.save()?;
        Ok(
            json!({"operationId":id()?,"state":if left.is_empty(){"done"}else{"partial"},"restored":restored,"left":left,"undoPointId":recovery_id,"chat":chat(),"noticePending":self.state.notices.contains_key(&original.session_id)}),
        )
    }
    fn read_one(&self, path: &str) -> Result<Option<Entry>, String> {
        let parts: Vec<_> = path.split('/').collect();
        let held = services::hold(&self.root, &parts[..parts.len() - 1]).map_err(err)?;
        let full = held.path.join(parts.last().unwrap());
        let m = match fs::symlink_metadata(&full) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(err(e)),
        };
        if !regular(&m) {
            return Err("This file changed again.".into());
        }
        let b = services::read_bounded(&full, MAX_FILE)?.ok_or("This file changed again.")?;
        let end = fs::symlink_metadata(&full).map_err(err)?;
        if stamp(&m) != stamp(&end) {
            return Err("This file changed again.".into());
        }
        let (stamp, mode) = stamp(&end);
        Ok(Some(Entry {
            hash: task_capture::digest(&b),
            stamp,
            mode,
        }))
    }
    fn restore(
        &self,
        path: &str,
        expected: Option<&Entry>,
        target: Option<&Entry>,
    ) -> Result<(), String> {
        self.validate_scope()?;
        if !safe_name(path) {
            return Err("Invalid file name.".into());
        }
        let parts: Vec<_> = path.split('/').collect();
        let mut built = vec![];
        for part in &parts[..parts.len() - 1] {
            let held = services::hold(&self.root, &built).map_err(err)?;
            match fs::create_dir(held.path.join(part)) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(err(e)),
            }
            built.push(*part);
        }
        let held = services::hold(&self.root, &built).map_err(err)?;
        let full = held.path.join(parts.last().unwrap());
        let displaced = held.path.join(format!(".tx-undo-{}", id()?));
        let bytes = match target {
            None => None,
            Some(t) => {
                if t.hash.len() != 64 || !t.hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Saved file reference is invalid.".into());
                }
                let b = services::read_bounded(&self.dir.join("blobs").join(&t.hash), MAX_FILE)?
                    .ok_or("Saved file is too large.")?;
                if task_capture::digest(&b) != t.hash || secret_content(&b) {
                    return Err("Saved file did not pass its check.".into());
                }
                Some(b)
            }
        };
        if let Some(e) = expected {
            let m = fs::symlink_metadata(&full).map_err(err)?;
            let b = services::read_bounded(&full, MAX_FILE)?.ok_or("File changed.")?;
            if !regular(&m)
                || stamp(&m) != (e.stamp.clone(), e.mode)
                || task_capture::digest(&b) != e.hash
            {
                return Err("File changed.".into());
            }
            services::move_new(&full, &displaced).map_err(err)?;
            let check = fs::symlink_metadata(&displaced)
                .ok()
                .filter(regular)
                .and_then(|m| {
                    services::read_bounded(&displaced, MAX_FILE)
                        .ok()
                        .flatten()
                        .map(|b| (m, b))
                });
            if !check
                .is_some_and(|(m, b)| stamp(&m).1 == e.mode && task_capture::digest(&b) == e.hash)
            {
                let _ = services::move_new(&displaced, &full);
                return Err(
                    "File changed during restore; its original is retained beside it.".into(),
                );
            }
        }
        let temporary = held.path.join(format!(".tx-undo-{}", id()?));
        let install = if let Some(bytes) = bytes {
            let mut opts = fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(target.unwrap().mode);
            }
            opts.open(&temporary)
                .and_then(|mut f| {
                    f.write_all(&bytes)?;
                    f.sync_all()?;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        fs::set_permissions(
                            &temporary,
                            fs::Permissions::from_mode(target.unwrap().mode),
                        )?;
                    }
                    services::move_new(&temporary, &full)
                })
                .map_err(err)
        } else if full.exists() {
            Err("File changed.".into())
        } else {
            Ok(())
        };
        if temporary.exists() {
            let _ = fs::remove_file(&temporary);
        }
        if install.is_err() && expected.is_some() {
            let _ = services::move_new(&displaced, &full);
        }
        if install.is_ok() && expected.is_some() {
            fs::remove_file(displaced).map_err(err)?;
        }
        install
    }

    fn list(&self, session: Option<u64>) -> Value {
        json!({"points":self.state.points.iter().filter(|p|session.is_none_or(|s|s==p.session_id)).map(|p|json!({"id":p.id,"sessionId":p.session_id,"conversationId":p.conversation_id,"turnId":p.turn_id,"sourceId":p.source_id,"copyName":p.copy_name,"created":p.created,"undo":p.restricted.is_some(),"state":p.state,"ambiguous":p.ambiguous,"reason":reason(&p.state,if p.state=="ready"{"You can put back the files changed during this prompt."}else if p.state=="applied"{"You put the files of this prompt back."}else if p.state=="unavailable"{"TX could not follow this prompt to its end, so it cannot be undone."}else if p.state=="interrupted"{"Putting files back was cut off. Look at your files."}else{"This prompt does not have a finished undo point yet."}),"chat":chat()})).collect::<Vec<_>>(),"limits":{"maxFileBytes":MAX_FILE,"maxFiles":MAX_FILES,"maxPointBytes":MAX_POINT,"maxStoreBytes":MAX_STORE,"keep":KEEP,"maxAgeDays":14}})
    }
}
fn id_gen() -> Result<String, String> {
    id()
}

fn session_scope(
    base: &Path,
    ws: &Workspace,
    config: &bridge::Config,
) -> Result<(PathBuf, Option<String>), String> {
    if !crate::workspace::same_place(&config.workspace, ws.root()) {
        return Err("This AI belongs to another project.".into());
    }
    if config
        .work
        .as_deref()
        .is_some_and(|w| !w.is_empty() && w != ".")
    {
        return Err("Prompt undo is not available for a nested project folder yet.".into());
    }
    if let Some(folder) = config
        .folder
        .as_deref()
        .filter(|p| !crate::workspace::same_place(p, ws.root()))
    {
        let name = crate::copies::name_for_folder(base, ws, folder)
            .ok_or("This copy is no longer available.")?;
        return Ok((crate::copies::folder(base, ws, &name)?, Some(name)));
    }
    Ok((ws.root().to_path_buf(), None))
}
fn observed(base: &Path, ws: &Workspace) -> Vec<task_capture::Session> {
    task_capture::read_sessions(&base.join("terminal-sessions"), ws.root())
}
fn busy(point: &Point, sessions: &[task_capture::Session], base: &Path) -> bool {
    if !sessions
        .iter()
        .any(|s| s.config.session == point.session_id)
        && bridge::running(&base.join("terminal-sessions"), point.session_id)
    {
        return true;
    }
    sessions
        .iter()
        .find(|s| s.config.session == point.session_id)
        .is_some_and(|s| {
            s.conversation != point.conversation_id
                || s.turns.last().is_none_or(|t| !t.finished || !t.complete)
        })
}
fn reconcile(e: &mut Engine, sessions: &[task_capture::Session]) -> Result<(), String> {
    e.state.pending.retain(|id, previous| {
        sessions
            .iter()
            .find(|s| s.config.session == *id)
            .is_some_and(|s| {
                s.turns
                    .last()
                    .is_none_or(|t| t.id == *previous || !t.finished || !t.complete)
            })
    });

    let waiting: Vec<_> = e
        .state
        .points
        .iter()
        .filter(|p| p.state == "capturing")
        .cloned()
        .collect();
    for p in waiting {
        let Some(s) = sessions.iter().find(|s| s.config.session == p.session_id) else {
            if let Some(point) = e.state.points.iter_mut().find(|v| v.id == p.id) {
                point.state = "unavailable".into();
            }
            continue;
        };
        let candidate = if !p.prompt_id.is_empty() {
            s.turns.iter().find(|t| t.prompt_id == p.prompt_id)
        } else if p.previous.is_empty() {
            s.turns.first()
        } else {
            s.turns
                .iter()
                .position(|t| t.id == p.previous)
                .and_then(|i| s.turns.get(i + 1))
        };
        let Some(t) = candidate else {
            continue;
        };
        if t.id == p.previous {
            continue;
        }
        if p.after.is_none() && s.turns.last().is_some_and(|last| last.id != t.id) {
            if let Some(point) = e.state.points.iter_mut().find(|v| v.id == p.id) {
                point.state = "unavailable".into();
            }
            continue;
        }
        if s.conversation != p.conversation_id && !p.conversation_id.is_empty() {
            if let Some(point) = e.state.points.iter_mut().find(|v| v.id == p.id) {
                point.state = "unavailable".into();
            }
            continue;
        }
        if !t.finished || !t.complete {
            continue;
        }
        if let Some(point) = e.state.points.iter_mut().find(|v| v.id == p.id) {
            point.conversation_id = s.conversation.clone();
            point.input = crate::terminal_talk::task_input(&s.config).unwrap_or(0);
        }
        // Polling sees completion after the fact. Its change set always requires explicit selection.
        e.finish(&p.id, &t.id, &t.source_id, p.after.is_none())?;
    }
    e.save()
}
/// Main-window only. No arbitrary scope path or supplied completion assertion is accepted.
pub fn run(base: &Path, ws: &Workspace, given: &Value) -> Result<Value, String> {
    let action = given["action"].as_str().unwrap_or("list");
    if action == "beforePrompt" {
        return before_prompt(
            base,
            ws,
            given["sessionId"].as_u64().ok_or("Choose an AI.")?,
        );
    }
    let root = if let Some(name) = given["copyName"].as_str() {
        crate::copies::folder(base, ws, name)?
    } else {
        ws.root().to_path_buf()
    };
    let sessions = observed(base, ws);
    let mut e = Engine::open(base, &root)?;
    if let Some(name) = given["copyName"].as_str() {
        e.copy_guard = Some((base.into(), ws.root().into(), name.into()));
    }
    reconcile(&mut e, &sessions)?;
    match action {
        "list" | "scan" => Ok(e.list(given["sessionId"].as_u64())),
        "preview" => {
            let id = given["pointId"].as_str().ok_or("Choose a prompt.")?;
            let p = e
                .state
                .points
                .iter()
                .find(|p| p.id == id)
                .ok_or("This undo point is no longer available.")?;
            let active = busy(p, &sessions, base)
                || e.state.pending.contains_key(&p.session_id)
                || e.state
                    .points
                    .iter()
                    .any(|v| v.session_id == p.session_id && v.state == "capturing");
            e.preview(id, active)
        }
        "apply" => {
            if given["confirmed"] != true {
                return Err("Review the files and click Put back first.".into());
            }
            let id = given["previewId"]
                .as_str()
                .ok_or("Review the files first.")?;
            let plan = e
                .state
                .plans
                .iter()
                .find(|p| p.id == id)
                .ok_or("Review the files again.")?;
            let point = e
                .state
                .points
                .iter()
                .find(|p| p.id == plan.point)
                .ok_or("This undo point is no longer available.")?;
            let active = busy(point, &sessions, base)
                || e.state.pending.contains_key(&point.session_id)
                || e.state
                    .points
                    .iter()
                    .any(|v| v.session_id == point.session_id && v.state == "capturing");
            let paths: Vec<String> = serde_json::from_value(given["paths"].clone())
                .map_err(|_| "Choose files from the preview.")?;
            e.apply(id, &paths, active)
        }
        "noticeDelivered" => {
            let session = given["sessionId"].as_u64().ok_or("Choose an AI.")?;
            let notice = notice(&e, session);
            if given["token"] != notice["token"] || notice.is_null() {
                return Err("The file notice changed. Read it again.".into());
            };
            e.state.notices.remove(&session);
            e.save()?;
            Ok(json!({"noticePending":false}))
        }
        _ => Err("Unknown prompt undo action.".into()),
    }
}
fn notice(e: &Engine, session: u64) -> Value {
    let Some(paths) = e.state.notices.get(&session).filter(|p| !p.is_empty()) else {
        return Value::Null;
    };
    let Ok(current) = e.snapshot(false) else {
        return Value::Null;
    };
    let safe: Vec<_> = paths
        .iter()
        .filter(|p| safe_name(p) && !p.split('/').any(excluded) && !current.blocked(p))
        .cloned()
        .collect();
    let text=format!("[TX file undo] The user put these files back after an earlier prompt. Re-read them before changing them; the conversation itself was not rewound:\n{}",safe.join("\n"));
    json!({"token":task_capture::digest(text.as_bytes()),"text":text})
}
pub fn before_prompt(base: &Path, ws: &Workspace, session: u64) -> Result<Value, String> {
    let sessions_base = base.join("terminal-sessions");
    let config = bridge::config(&sessions_base, session)
        .filter(|_| bridge::running(&sessions_base, session))
        .ok_or("This AI is no longer open.")?;
    if !matches!(config.provider.as_str(), "claude" | "codex" | "grok") {
        return Err("Prompt undo is only available for a connected AI.".into());
    }
    let (root, copy) = session_scope(base, ws, &config)?;
    let directory = bridge::session_dir(&sessions_base, session);
    fs::write(directory.join("undo-enabled"), "1").map_err(err)?;
    fs::write(directory.join("task-capture-enabled"), "1").map_err(err)?;
    let sessions = observed(base, ws);
    let mut e = Engine::open(base, &root)?;
    if let Some(name) = &copy {
        e.copy_guard = Some((base.into(), ws.root().into(), name.clone()));
    }
    reconcile(&mut e, &sessions)?;
    let current = sessions.iter().find(|s| s.config.session == session);
    let previous = current.and_then(|s| s.turns.last());
    if previous.is_some_and(|t| !t.finished || !t.complete) {
        return Err("This AI may still be working. TX cannot save another prompt yet.".into());
    }
    e.state.plans.clear();
    e.state
        .pending
        .insert(session, previous.map_or("", |t| t.id.as_str()).into());
    e.save()?;
    let conversation = current.map(|s| s.conversation.as_str()).unwrap_or("");
    let mixed = sessions
        .iter()
        .filter(|s| crate::workspace::same_place(task_capture::scope_root(&s.config), &root))
        .count()
        > 1;
    let point = match e.begin(
        session,
        conversation,
        previous.map_or("", |t| t.id.as_str()),
        copy,
        mixed,
    ) {
        Ok(id) => id,
        Err(error) => {
            return Ok(
                json!({"pointId":null,"state":"unavailable","reason":reason("captureUnavailable",&error),"notice":notice(&e,session)}),
            )
        }
    };
    Ok(
        json!({"pointId":point,"state":"capturing","reason":reason("capturing","TX saved the files before this prompt."),"notice":notice(&e,session)}),
    )
}
/// A synchronous CLI prompt hook supplies a genuine before boundary, unlike transcript polling.
pub fn hook(path: &Path, event: &Value) {
    if event["hook_event_name"] != "UserPromptSubmit" || !event["agent_id"].is_null() {
        return;
    }
    let Some(dir) = path.parent() else {
        return;
    };
    if !dir.join("undo-enabled").exists() {
        return;
    }
    let Some(base) = dir.parent().and_then(Path::parent) else {
        return;
    };
    let Ok(config) = fs::read(path)
        .map_err(err)
        .and_then(|b| serde_json::from_slice::<bridge::Config>(&b).map_err(err))
    else {
        return;
    };
    let Ok(ws) = Workspace::open(config.workspace.to_string_lossy().as_ref()) else {
        return;
    };
    let Ok((root, copy)) = session_scope(base, &ws, &config) else {
        return;
    };
    let Ok(mut e) = Engine::open(base, &root) else {
        return;
    };
    if let Some(name) = &copy {
        e.copy_guard = Some((base.into(), ws.root().into(), name.clone()));
    }
    let conversation = event["session_id"].as_str().unwrap_or("");
    let sessions = observed(base, &ws);
    let _ = reconcile(&mut e, &sessions);
    let prompt = event["promptId"]
        .as_str()
        .or_else(|| event["prompt_id"].as_str())
        .unwrap_or("");
    // The CLI may append the incoming user record before it calls this hook.
    // It is the prompt being captured, never the previous prompt.
    let previous = sessions
        .iter()
        .find(|s| s.config.session == config.session)
        .and_then(|s| s.turns.iter().rev().find(|t| prompt.is_empty() || t.prompt_id != prompt))
        .map_or("", |t| t.id.as_str());
    let mixed = sessions
        .iter()
        .filter(|s| crate::workspace::same_place(task_capture::scope_root(&s.config), &root))
        .count()
        > 1;
    if prompt.is_empty()
        || e.state.points.iter().any(|p| {
            p.conversation_id == conversation && p.prompt_id == prompt && p.state != "capturing"
        })
    {
        return;
    }
    e.state.plans.clear();
    e.state.pending.insert(config.session, previous.into());
    if e.save().is_err() {
        return;
    }
    for p in e.state.points.iter_mut().filter(|p| {
        p.session_id == config.session
            && p.state == "capturing"
            && !p.prompt_id.is_empty()
            && p.prompt_id != prompt
    }) {
        p.state = "unavailable".into();
    }
    let refresh = e.state.points.iter().any(|p| {
        p.session_id == config.session && p.state == "capturing" && p.prompt_id.is_empty()
    });
    let fresh = if refresh {
        Some(e.snapshot(true))
    } else {
        None
    };
    if let Ok(id) = e.begin(config.session, conversation, previous, copy, mixed) {
        if let Some(p) = e.state.points.iter_mut().find(|p| p.id == id) {
            if let Some(fresh) = fresh {
                match fresh {
                    Ok(before) => p.before = before,
                    Err(_) => p.state = "unavailable".into(),
                }
            }
            p.conversation_id = conversation.into();
            p.prompt_id = event["promptId"]
                .as_str()
                .or_else(|| event["prompt_id"].as_str())
                .unwrap_or("")
                .into();
        }
        let _ = e.save();
    }
}
/// Save the exact observed end boundary, but leave completion validation to task_capture.
pub fn seal_hook(path: &Path, conversation: &str, prompt: &str) {
    if prompt.is_empty() {
        return;
    }
    let Some(dir) = path.parent() else {
        return;
    };
    if !dir.join("undo-enabled").exists() {
        return;
    }
    let Some(base) = dir.parent().and_then(Path::parent) else {
        return;
    };
    let Ok(config) = fs::read(path)
        .map_err(err)
        .and_then(|b| serde_json::from_slice::<bridge::Config>(&b).map_err(err))
    else {
        return;
    };
    let Ok(ws) = Workspace::open(config.workspace.to_string_lossy().as_ref()) else {
        return;
    };
    let Ok((root, copy)) = session_scope(base, &ws, &config) else {
        return;
    };
    let Ok(mut e) = Engine::open(base, &root) else {
        return;
    };
    if let Some(name) = &copy {
        e.copy_guard = Some((base.into(), ws.root().into(), name.clone()));
    }
    let Some(index) = e.state.points.iter().position(|p| {
        p.session_id == config.session
            && p.state == "capturing"
            && p.conversation_id == conversation
            && p.prompt_id == prompt
            && p.after.is_none()
    }) else {
        return;
    };
    if let Ok(after) = e.snapshot(true) {
        e.state.points[index].after = Some(after);
        let _ = e.save();
    }
}
/// Enter/paste preparation and notice delivery share the same successful terminal write.
pub fn terminal_input(
    base: &Path,
    ws: &Workspace,
    session: u64,
    data: &str,
    mut write: impl FnMut(&str) -> Result<(), String>,
) -> Result<Option<String>, String> {
    if !data.contains(['\r', '\n']) && !data.starts_with("\x1b[200~") {
        return write(data).map(|_| None);
    }
    let Some(config) = bridge::config(&base.join("terminal-sessions"), session)
        .filter(|c| matches!(c.provider.as_str(), "claude" | "codex" | "grok"))
    else {
        return write(data).map(|_| None);
    };
    let prepared = match before_prompt(base, ws, session) {
        Ok(v) => v,
        Err(e) if e.contains("Another undo operation") => return Err(e),
        Err(error) => { write(data)?; return Ok(Some(error)); },
    };
    let warning = prepared["pointId"].is_null().then(|| prepared["reason"]["text"].as_str().unwrap_or("TX could not save the files before this prompt.").to_owned());
    let Some(text) = prepared["notice"]["text"].as_str() else {
        write(data)?;
        return Ok(warning);
    };
    // Bracketed paste adds context to the user's next submission; it never sends Enter itself.
    let text = if text.len() > 1000 {
        let directory = bridge::session_dir(&base.join("terminal-sessions"), session);
        let file = directory.join("files-put-back.txt");
        fs::write(&file, text).map_err(err)?;
        format!("[TX file undo] The user put files back. Re-read the file list at {} before editing. The conversation was not rewound.",file.display())
    } else {
        text.to_owned()
    };
    let payload = format!("\x1b[200~\n\n{text}\n\x1b[201~");
    write(&payload)?;
    if !cfg!(test) {
        std::thread::sleep(Duration::from_millis(1200));
    }
    write(data)?;
    let (root, _) = session_scope(base, ws, &config)?;
    let Ok(mut e) = Engine::open(base, &root) else {
        return Ok(warning);
    };
    if notice(&e, session)["token"] == prepared["notice"]["token"] {
        e.state.notices.remove(&session);
        e.save()?;
    }
    Ok(warning)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};
    struct Fixture {
        root: PathBuf,
        base: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!(
                "tx-prompt-undo-{}",
                crate::terminal_bridge::new_uuid().unwrap()
            ));
            let root = base.join("project");
            fs::create_dir_all(&root).unwrap();
            Self { root, base }
        }
        fn put(&self, p: &str, s: &str) {
            let at = self.root.join(p);
            fs::create_dir_all(at.parent().unwrap()).unwrap();
            fs::write(at, s).unwrap();
        }
        fn engine(&self) -> Engine {
            Engine::open(&self.base.join("data"), &self.root).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    fn undo_one_turn_and_undo_the_undo_without_git() {
        let f = Fixture::new();
        f.put("a.txt", "before");
        let mut e = f.engine();
        let id = e.begin(1, "conversation", "", None, false).unwrap();
        f.put("a.txt", "after");
        f.put("new.txt", "new");
        e.finish(&id, "turn", "source", false).unwrap();
        let plan = e.preview(&id, false).unwrap();
        let result = e
            .apply(
                plan["previewId"].as_str().unwrap(),
                &["a.txt".into(), "new.txt".into()],
                false,
            )
            .unwrap();
        assert_eq!(fs::read_to_string(f.root.join("a.txt")).unwrap(), "before");
        assert!(!f.root.join("new.txt").exists());
        let reverse = result["undoPointId"].as_str().unwrap();
        let plan = e.preview(reverse, false).unwrap();
        e.apply(
            plan["previewId"].as_str().unwrap(),
            &["a.txt".into(), "new.txt".into()],
            false,
        )
        .unwrap();
        assert_eq!(fs::read_to_string(f.root.join("a.txt")).unwrap(), "after");
        assert_eq!(fs::read_to_string(f.root.join("new.txt")).unwrap(), "new");
    }
    #[test]
    fn later_edits_and_busy_builder_are_never_overwritten() {
        let f = Fixture::new();
        f.put("a", "before");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        assert!(e.preview(&id, true).is_err());
        let p = e.preview(&id, false).unwrap();
        assert!(e
            .apply(p["previewId"].as_str().unwrap(), &["a".into()], true)
            .is_err());
        f.put("a", "someone else");
        let r = e
            .apply(p["previewId"].as_str().unwrap(), &["a".into()], false)
            .unwrap();
        assert_eq!(r["restored"].as_array().unwrap().len(), 0);
        assert_eq!(
            fs::read_to_string(f.root.join("a")).unwrap(),
            "someone else"
        );
    }
    #[test]
    fn mixed_files_require_selection_and_deleted_files_return() {
        let f = Fixture::new();
        f.put("gone", "old");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, true).unwrap();
        fs::remove_file(f.root.join("gone")).unwrap();
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        assert_eq!(p["files"][0]["selected"], false);
        e.apply(p["previewId"].as_str().unwrap(), &["gone".into()], false)
            .unwrap();
        assert_eq!(fs::read_to_string(f.root.join("gone")).unwrap(), "old");
    }
    #[test]
    fn secrets_ignored_and_oversized_files_are_not_candidates() {
        let f = Fixture::new();
        f.put(".gitignore", "hidden/\n");
        f.put(".env", "PRIVATE_SENTINEL");
        f.put("hidden/password", "HIDDEN_SENTINEL");
        f.put("large", &"x".repeat(MAX_FILE + 1));
        f.put("a", "before");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put(".env", "changed");
        f.put("hidden/password", "changed");
        f.put("large", "small now");
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        assert_eq!(p["files"].as_array().unwrap().len(), 1);
        assert_eq!(p["files"][0]["path"], "a");
        for entry in fs::read_dir(e.dir.join("blobs")).unwrap() {
            let text = fs::read(entry.unwrap().path()).unwrap();
            assert!(!String::from_utf8_lossy(&text).contains("SENTINEL"));
        }
    }
    #[test]
    fn changed_new_file_and_recreated_deleted_file_are_left() {
        let f = Fixture::new();
        f.put("gone", "before");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        fs::remove_file(f.root.join("gone")).unwrap();
        f.put("new", "ai");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        f.put("gone", "user recreated");
        f.put("new", "user changed");
        let r = e
            .apply(
                p["previewId"].as_str().unwrap(),
                &["gone".into(), "new".into()],
                false,
            )
            .unwrap();
        assert_eq!(r["left"].as_array().unwrap().len(), 2);
        assert_eq!(
            fs::read_to_string(f.root.join("gone")).unwrap(),
            "user recreated"
        );
        assert_eq!(
            fs::read_to_string(f.root.join("new")).unwrap(),
            "user changed"
        );
    }
    #[test]
    fn restart_keeps_recovery_and_a_preview_can_only_be_used_once() {
        let f = Fixture::new();
        f.put("a", "before");
        let id;
        let plan;
        {
            let mut e = f.engine();
            id = e.begin(1, "c", "", None, false).unwrap();
            f.put("a", "after");
            e.finish(&id, "t", "s", false).unwrap();
            plan = e.preview(&id, false).unwrap()["previewId"]
                .as_str()
                .unwrap()
                .to_owned();
        }
        let mut e = f.engine();
        let result = e.apply(&plan, &["a".into()], false).unwrap();
        assert!(e.apply(&plan, &["a".into()], false).is_err());
        assert!(e
            .preview(result["undoPointId"].as_str().unwrap(), false)
            .is_ok());
    }
    #[test]
    fn ignored_after_preview_and_content_secrets_never_reach_the_answer() {
        let f = Fixture::new();
        f.put("a", "before");
        f.put("secret.txt", "password=DO_NOT_STORE_SENTINEL");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        f.put(".gitignore", "a\n");
        let r = e
            .apply(p["previewId"].as_str().unwrap(), &["a".into()], false)
            .unwrap();
        assert!(r["restored"].as_array().unwrap().is_empty());
        assert_eq!(fs::read_to_string(f.root.join("a")).unwrap(), "after");
        assert!(!e.list(None).to_string().contains("secret.txt"));
        for entry in fs::read_dir(e.dir.join("blobs")).unwrap() {
            assert!(
                !String::from_utf8_lossy(&fs::read(entry.unwrap().path()).unwrap())
                    .contains("DO_NOT_STORE")
            );
        }
    }
    #[test]
    fn retention_protects_active_points_and_expires_previews() {
        let f = Fixture::new();
        let mut e = f.engine();
        for n in 0..35 {
            let id = e.begin(n, "c", "", None, false).unwrap();
            e.finish(&id, "t", "s", false).unwrap();
        }
        let active = e.begin(99, "c", "", None, false).unwrap();
        e.cleanup().unwrap();
        assert!(e.state.points.len() <= KEEP);
        assert!(e.state.points.iter().any(|p| p.id == active));
        let old = e
            .state
            .points
            .iter()
            .find(|p| p.state == "ready")
            .unwrap()
            .id
            .clone();
        let preview = e.preview(&old, false).unwrap();
        e.state.plans[0].expires = 0;
        assert!(e
            .apply(preview["previewId"].as_str().unwrap(), &[], false)
            .is_err());
    }
    #[test]
    fn invalid_selection_and_corrupt_blob_change_nothing() {
        let f = Fixture::new();
        f.put("a", "before");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        assert!(e
            .apply(
                p["previewId"].as_str().unwrap(),
                &["../other".into()],
                false
            )
            .is_err());
        let hash = e.state.points[0].before.files["a"].hash.clone();
        fs::write(e.dir.join("blobs").join(hash), "broken").unwrap();
        let r = e
            .apply(p["previewId"].as_str().unwrap(), &["a".into()], false)
            .unwrap();
        assert_eq!(r["left"].as_array().unwrap().len(), 1);
        assert_eq!(fs::read_to_string(f.root.join("a")).unwrap(), "after");
    }
    #[test]
    fn git_index_and_history_are_unchanged_even_for_tracked_ignored_files() {
        let f = Fixture::new();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .current_dir(&f.root)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            out.stdout
        };
        git(&["init", "-q"]);
        f.put("a", "before");
        f.put(".env", "ENV_SENTINEL");
        git(&["add", "a", ".env"]);
        f.put(".gitignore", ".env\n");
        let index = fs::read(f.root.join(".git/index")).unwrap();
        let head = fs::read(f.root.join(".git/HEAD")).unwrap();
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        e.apply(p["previewId"].as_str().unwrap(), &["a".into()], false)
            .unwrap();
        assert_eq!(fs::read(f.root.join(".git/index")).unwrap(), index);
        assert_eq!(fs::read(f.root.join(".git/HEAD")).unwrap(), head);
        assert!(!p.to_string().contains(".env"));
    }
    #[cfg(unix)]
    #[test]
    fn links_are_never_followed_at_capture_or_restore() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let outside = f.base.join("outside");
        fs::write(&outside, "outside").unwrap();
        symlink(&outside, f.root.join("link")).unwrap();
        f.put("a", "before");
        let mut e = f.engine();
        let id = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "after");
        e.finish(&id, "t", "s", false).unwrap();
        let p = e.preview(&id, false).unwrap();
        assert!(!p.to_string().contains("link"));
        fs::remove_file(f.root.join("a")).unwrap();
        symlink(&outside, f.root.join("a")).unwrap();
        let r = e
            .apply(p["previewId"].as_str().unwrap(), &["a".into()], false)
            .unwrap();
        assert!(r["restored"].as_array().unwrap().is_empty());
        assert_eq!(fs::read_to_string(outside).unwrap(), "outside");
    }

    #[test]
    fn real_capture_hook_binds_one_point_and_notice_waits_for_successful_input() {
        let f = Fixture::new();
        f.put("a", "before");
        let data = f.base.join("data");
        let sessions = data.join("terminal-sessions");
        let session = 93_000_000 + u64::from(std::process::id());
        bridge::own_for_test(session);
        let dir = bridge::session_dir(&sessions, session);
        fs::create_dir_all(&dir).unwrap();
        let ws = Workspace::open(f.root.to_str().unwrap()).unwrap();
        let config = dir.join("session.json");
        fs::write(
            &config,
            json!({"workspace":ws.root(),"session":session,"peers":[],"provider":"claude"})
                .to_string(),
        )
        .unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/task-capture/claude-native.json"
        ))
        .unwrap();
        let events = fixture["events"].as_array().unwrap();
        let conversation = events[0]["session_id"].as_str().unwrap();
        bridge::remember(&dir, conversation);
        let start = run(
            &data,
            &ws,
            &json!({"action":"beforePrompt","sessionId":session}),
        )
        .unwrap();
        let point = start["pointId"].as_str().unwrap();
        f.put("a", "user edit before actual prompt");
        // Claude has already written its user record when UserPromptSubmit arrives.
        let transcript = dir.join("synthetic.jsonl");
        fs::write(&transcript, format!("{}\n", fixture["records"][0])).unwrap();
        bridge::remember_file(&dir, conversation, &transcript);
        task_capture::hook(&config, &events[0]).unwrap();
        f.put("a", "after");
        let records = fixture["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| format!("{v}\n"))
            .collect::<String>();
        fs::write(&transcript, records).unwrap();
        bridge::remember_file(&dir, conversation, &transcript);
        for event in &events[1..] {
            task_capture::hook(&config, event).unwrap();
        }
        let mut h: Value = serde_json::from_str(
            &settings::read_recovery(&dir.join("task-hook"))
                .unwrap()
                .text,
        )
        .unwrap();
        h["submitted"] = json!(h["submitted"].as_u64().unwrap() - 3);
        h["stopped"] = json!(h["stopped"].as_u64().unwrap() - 3);
        settings::write_recovery(&dir.join("task-hook"), &h.to_string()).unwrap();
        let list = run(&data, &ws, &json!({"action":"scan"})).unwrap();
        assert_eq!(list["points"].as_array().unwrap().len(), 1);
        assert_eq!(list["points"][0]["state"], "ready");
        assert_eq!(list["points"][0]["ambiguous"], false);
        let preview = run(&data, &ws, &json!({"action":"preview","pointId":point})).unwrap();
        let result=run(&data,&ws,&json!({"action":"apply","previewId":preview["previewId"],"paths":["a"],"confirmed":true})).unwrap();
        assert_eq!(result["noticePending"], true);
        assert_eq!(
            fs::read_to_string(f.root.join("a")).unwrap(),
            "user edit before actual prompt"
        );
        assert!(terminal_input(&data, &ws, session, "\r", |_| Err("write failed".into())).is_err());
        let mut writes = vec![];
        terminal_input(&data, &ws, session, "\r", |s| {
            writes.push(s.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(writes.len(), 2);
        assert!(writes[0].contains("TX file undo"));
        assert!(!writes[0].contains('\r'));
        assert_eq!(writes[1], "\r");
        let e = Engine::open(&data, ws.root()).unwrap();
        assert!(!e.state.notices.contains_key(&session));
        bridge::release(session);
    }
    #[test]
    fn codex_and_grok_record_shapes_keep_before_files_and_require_completion() {
        for provider in ["codex", "grok"] {
            let f = Fixture::new(); f.put("greeting.txt", "before");
            let data=f.base.join("data"); let sessions=data.join("terminal-sessions");
            let session=98_000_000+u64::from(std::process::id()); bridge::own_for_test(session);
            let dir=bridge::session_dir(&sessions,session); fs::create_dir_all(&dir).unwrap();
            let ws=Workspace::open(f.root.to_str().unwrap()).unwrap(); let home=f.base.join("home");
            let config=dir.join("session.json");
            fs::write(&config,json!({"workspace":ws.root(),"session":session,"provider":provider,"peers":[],"home":home}).to_string()).unwrap();
            let fixture:Value=serde_json::from_str(if provider=="codex"{include_str!("../../tests/fixtures/task-capture/codex-native.json")}else{include_str!("../../tests/fixtures/task-capture/grok-native.json")}).unwrap();
            let conversation=if provider=="codex"{"01a2ce8b-d400-7111-8111-111111111111"}else{fixture["events"][0]["session_id"].as_str().unwrap()};
            // A newly opened Codex has a profile home but no conversation id yet.
            let point=before_prompt(&data,&ws,session).unwrap()["pointId"].as_str().unwrap().to_owned();
            bridge::remember(&dir,conversation);
            // Chat capture and terminal paste/Enter converge on exactly one before point.
            terminal_input(&data,&ws,session,"\x1b[200~Update the greeting.\x1b[201~",|_|Ok(())).unwrap();
            assert_eq!(Engine::open(&data,ws.root()).unwrap().state.points.len(),1);
            let transcript=home.join("sessions/2027/01/01").join(format!("rollout-2027-01-01T00-00-00-{conversation}.jsonl"));
            if provider=="codex" {
                fs::create_dir_all(transcript.parent().unwrap()).unwrap();
                fs::write(&transcript,fixture["records"].as_array().unwrap()[..2].iter().map(|v|format!("{v}\n")).collect::<String>()).unwrap();
            }else{task_capture::hook(&config,&fixture["events"][0]).unwrap();}
            f.put("greeting.txt","after");
            assert!(run(&data,&ws,&json!({"action":"preview","pointId":point})).is_err());
            if provider=="codex" {
                fs::OpenOptions::new().append(true).open(&transcript).unwrap().write_all(format!("{}\n",fixture["records"][2]).as_bytes()).unwrap();
            }else{
                for event in &fixture["events"].as_array().unwrap()[1..]{task_capture::hook(&config,event).unwrap();}
                let mut saved:Value=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();
                for key in ["submitted","stopped"]{saved[key]=json!(saved[key].as_u64().unwrap()-3);}
                settings::write_recovery(&dir.join("task-hook"),&saved.to_string()).unwrap();
            }
            let list=run(&data,&ws,&json!({"action":"scan"})).unwrap();
            assert_eq!(list["points"].as_array().unwrap().len(),1,"{provider}");
            if provider=="grok"&&!cfg!(windows){assert_eq!(list["points"][0]["state"],"capturing");}else{
                assert_eq!(list["points"][0]["state"],"ready","{provider}");
                let preview=run(&data,&ws,&json!({"action":"preview","pointId":point})).unwrap();
                let result=run(&data,&ws,&json!({"action":"apply","previewId":preview["previewId"],"paths":["greeting.txt"],"confirmed":true})).unwrap();
                assert_eq!(result["restored"],json!(["greeting.txt"]));
                assert_eq!(fs::read_to_string(f.root.join("greeting.txt")).unwrap(),"before");
            }
            bridge::release(session);
        }
    }
    #[test]
    fn terminal_capture_failure_is_returned_without_dropping_the_prompt() {
        let f=Fixture::new(); f.put(".gitignore","[unsupported]\n");
        let data=f.base.join("data"); let sessions=data.join("terminal-sessions");
        let session=99_000_000+u64::from(std::process::id()); bridge::own_for_test(session);
        let dir=bridge::session_dir(&sessions,session);fs::create_dir_all(&dir).unwrap();
        let ws=Workspace::open(f.root.to_str().unwrap()).unwrap();
        fs::write(dir.join("session.json"),json!({"workspace":ws.root(),"session":session,"provider":"claude","peers":[]}).to_string()).unwrap();
        let mut written=String::new();
        let result=terminal_input(&data,&ws,session,"\r",|text|{written.push_str(text);Ok(())}).unwrap();
        assert_eq!(written,"\r");
        assert_eq!(serde_json::to_value(result).unwrap(),json!("This ignore file needs a rule TX cannot safely capture yet."));
        fs::write(dir.join("session.json"),json!({"workspace":ws.root(),"session":session,"provider":"claude","peers":[],"work":"nested"}).to_string()).unwrap();
        written.clear();
        let result=terminal_input(&data,&ws,session,"\r",|text|{written.push_str(text);Ok(())}).unwrap();
        assert_eq!(written,"\r");
        assert_eq!(result.as_deref(),Some("Prompt undo is not available for a nested project folder yet."));
        bridge::release(session);
    }
    #[test]
    fn missed_end_boundary_never_combines_two_prompts() {
        let f = Fixture::new();
        f.put("a", "before");
        let mut e = f.engine();
        let point = e.begin(1, "c", "", None, false).unwrap();
        f.put("a", "two turns later");
        let config: bridge::Config = serde_json::from_value(
            json!({"workspace":f.root,"session":1,"provider":"codex","peers":[]}),
        )
        .unwrap();
        let turns = vec![
            task_capture::Turn {
                id: "one".into(),
                source_id: "s1".into(),
                finished: true,
                complete: true,
                ..Default::default()
            },
            task_capture::Turn {
                id: "two".into(),
                source_id: "s2".into(),
                finished: true,
                complete: true,
                ..Default::default()
            },
        ];
        let session = task_capture::Session {
            config,
            conversation: "c".into(),
            activity: None,
            version: String::new(),
            length: 0,
            turns,
            capability: Default::default(),
        };
        reconcile(&mut e, &[session]).unwrap();
        assert_eq!(
            e.state.points.iter().find(|p| p.id == point).unwrap().state,
            "unavailable"
        );
    }
    #[test]
    fn managed_copy_undo_stays_in_the_copy_and_missing_copy_is_refused() {
        let f = Fixture::new();
        let data = f.base.join("data");
        fs::create_dir_all(&data).unwrap();
        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .current_dir(&f.root)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
        };
        git(&["init", "-q"]);
        f.put("a", "before");
        git(&["add", "a"]);
        git(&[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ]);
        let ws = Workspace::open(f.root.to_str().unwrap()).unwrap();
        let name = crate::copies::create(&data, &ws, "undo-copy", "").unwrap();
        let copy = crate::copies::folder(&data, &ws, &name).unwrap();
        let point;
        {
            let mut e = Engine::open(&data, &copy).unwrap();
            point = e.begin(77, "c", "", Some(name.clone()), false).unwrap();
            fs::write(copy.join("a"), "copy after").unwrap();
            e.finish(&point, "t", "s", false).unwrap();
        }
        f.put("a", "parent edit");
        let preview = run(
            &data,
            &ws,
            &json!({"action":"preview","pointId":point,"copyName":name}),
        )
        .unwrap();
        run(&data,&ws,&json!({"action":"apply","previewId":preview["previewId"],"copyName":name,"paths":["a"],"confirmed":true})).unwrap();
        assert_eq!(fs::read_to_string(copy.join("a")).unwrap(), "before");
        assert_eq!(fs::read_to_string(f.root.join("a")).unwrap(), "parent edit");
        fs::rename(&copy, f.base.join("moved-copy")).unwrap();
        assert!(run(&data, &ws, &json!({"action":"list","copyName":name})).is_err());
    }
    #[test]
    fn another_window_waits_and_full_storage_keeps_existing_points() {
        let f = Fixture::new();
        let mut e = f.engine();
        assert!(Engine::open(&f.base.join("data"), &f.root).is_err());
        let point = e.begin(1, "c", "", None, false).unwrap();
        let sparse = e.dir.join("blobs").join("f".repeat(64));
        fs::File::create(sparse)
            .unwrap()
            .set_len(MAX_STORE)
            .unwrap();
        f.put("new", "new");
        assert!(e.finish(&point, "t", "s", false).is_err());
        assert_eq!(e.state.points[0].state, "capturing");
    }
    #[cfg(windows)]
    #[test]
    fn native_root_spellings_share_a_store_and_refuse_storage_in_the_project() {
        let f = Fixture::new();
        let canonical = fs::canonicalize(&f.root).unwrap();
        let plain = dunce::simplified(&canonical).to_path_buf();
        assert_ne!(canonical, plain);
        let data = f.base.join("data");
        let first = { Engine::open(&data, &plain).unwrap().dir };
        let second = { Engine::open(&data, &canonical).unwrap().dir };
        assert_eq!(first, second);
        assert!(Engine::open(&plain.join("internal-store"), &canonical).is_err());
        let ws = Workspace::open(plain.to_str().unwrap()).unwrap();
        let config: bridge::Config = serde_json::from_value(
            json!({"workspace":plain,"session":1,"provider":"codex","peers":[]}),
        )
        .unwrap();
        assert!(session_scope(&data, &ws, &config).is_ok());
        let sessions = data.join("terminal-sessions");
        let session = 97_000_000 + u64::from(std::process::id());
        bridge::own_for_test(session);
        let dir = bridge::session_dir(&sessions, session);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("session.json"),
            json!({"workspace":plain,"session":session,"provider":"codex","peers":[]}).to_string(),
        )
        .unwrap();
        assert_eq!(observed(&data, &ws).len(), 1);
        assert!(crate::workspace::same_place(&plain, &canonical));
        assert!(!crate::workspace::same_place(
            &plain.join("missing"),
            &plain.join("missing")
        ));
    }
    #[cfg(windows)]
    #[test]
    fn cmd_probe_really_has_hidden_drive_state_and_a_large_environment() {
        if std::env::var_os("TX_UNDO_CMD_PROBE").is_none() {
            return;
        }
        let names: Vec<_> = std::env::vars_os().map(|(name, _)| name).collect();
        assert!(
            names.len() > 128,
            "cmd probe must exercise more than128 variables"
        );
        assert!(
            names.iter().any(|n| n.to_string_lossy().starts_with('=')),
            "cmd probe must include hidden drive state"
        );
    }
}

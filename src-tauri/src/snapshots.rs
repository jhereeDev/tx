//! Checkpoints of a project's files, so the user can see what changed since one and take a file back.
//!
//! TX keeps its own copy of the contents. Git only lists which files belong to the project, so no Git filter runs,
//! nothing is written to the repository, and a restored file has exactly the bytes it had.
use crate::{services, workspace::Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 20;
/// Larger files are not part of a checkpoint.
const MAX_FILE: usize = 5 * 1024 * 1024;
/// Contents are kept only for text that TX can also show.
const MAX_SHOWN: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 40_000;
const MAX_STORE: u64 = 300 * 1024 * 1024;
const MAX_NAMES: u64 = 8 * 1024 * 1024;
/// All below the 75 seconds after which a WSL request counts as failed, so nothing happens later than reported.
const LIMIT: Duration = Duration::from_secs(40);
const RESTORE_LIMIT: Duration = Duration::from_secs(15);
const LATE: &str = "This took too long, so TX stopped it.";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Snapshot {
    /// Names this one record; two may hold the same files.
    pub id: String,
    pub tree: String,
    pub at: u64,
    pub label: String,
}
#[derive(Debug, Serialize)]
pub struct Change {
    pub path: String,
    pub status: String,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Entry {
    hash: String,
    executable: bool,
}
type Files = BTreeMap<String, Entry>;
/// In place of a hash: the file was there, but its content is not known. That is not the same as absent.
const UNKNOWN: &str = "?";
const NOT_SAVED: &str = "This file was there, but TX did not save its content: it was too large, not readable, a link, or looked like a secret.";
/// What a file looked like on disk when it was last read, to avoid reading it again.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Seen {
    size: u64,
    modified: u64,
    changed: i64,
    text: bool,
    entry: Entry,
}
#[derive(Default, Serialize, Deserialize)]
struct State {
    list: Vec<Snapshot>,
    /// Place and length of each content in the `contents` file.
    contents: HashMap<String, (u64, u64)>,
    seen: HashMap<String, Seen>,
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
fn in_time(deadline: Instant) -> Result<(), String> {
    if Instant::now() < deadline { Ok(()) } else { Err(LATE.into()) }
}

/// What a Git command prints. The command never outlives the deadline.
fn output(mut command: Command, deadline: Instant) -> Result<Vec<u8>, String> {
    let mut child = command.spawn().map_err(|e| format!("Could not start Git: {e}"))?;
    let output = child.stdout.take().ok_or("Git output unavailable.")?;
    let (sender, bytes) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut all = vec![];
        let _ = sender.send(output.take(MAX_NAMES + 1).read_to_end(&mut all).map(|_| all));
    });
    let result = bytes.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    let whole = matches!(&result, Ok(Ok(b)) if b.len() as u64 <= MAX_NAMES);
    let status = loop {
        match child.try_wait().map_err(error)? {
            Some(status) => break Some(status),
            None if whole && Instant::now() < deadline => std::thread::sleep(Duration::from_millis(2)),
            None => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let bytes = result.map_err(|_| LATE)?.map_err(error)?;
    if !whole {
        return Err("This project has too many files for checkpoints.".into());
    }
    if !status.ok_or(LATE)?.success() {
        return Err("Checkpoints need a Git repository in this project.".into());
    }
    Ok(bytes)
}

struct Store<'a> {
    ws: &'a Workspace,
    directory: PathBuf,
    state: State,
    deadline: Instant,
    _lock: fs::File,
}
impl<'a> Store<'a> {
    /// `base` is TX's own data folder on the side where the project is.
    fn open(base: &Path, ws: &'a Workspace, limit: Duration) -> Result<Self, String> {
        let deadline = Instant::now() + limit;
        let directory = base.join("snapshots").join(&hex(ws.root().to_string_lossy().as_bytes())[..32]);
        fs::create_dir_all(&directory).map_err(error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).map_err(error)?;
        }
        let lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(directory.join("lock")).map_err(error)?;
        while fs2::FileExt::try_lock_exclusive(&lock).is_err() {
            in_time(deadline)?;
            std::thread::sleep(Duration::from_millis(20));
        }
        // Damaged records mean no checkpoints, never a wrong restore: contents are checked when they are read.
        let state = fs::read(directory.join("state.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Ok(Store { ws, directory, state, deadline, _lock: lock })
    }
    fn write(&self, name: &str, value: &impl Serialize) -> Result<(), String> {
        let new = self.directory.join("new");
        fs::write(&new, serde_json::to_vec(value).map_err(error)?).map_err(error)?;
        fs::rename(new, self.directory.join(name)).map_err(error)
    }
    /// Files Git tracks, and new ones it does not ignore. False: only the name may be recorded.
    fn names(&self) -> Result<BTreeMap<String, bool>, String> {
        let list = |kind: &[&str]| -> Result<Vec<String>, String> {
            let mut command = Command::new("git");
            command
                .current_dir(dunce::simplified(self.ws.root()))
                .args(["--no-pager", "-c", "core.fsmonitor=false", "ls-files", "-z"])
                .args(kind)
                .env("GIT_OPTIONAL_LOCKS", "0")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            let bytes = output(command, self.deadline)?;
            Ok(bytes.split(|b| *b == 0).filter_map(|n| std::str::from_utf8(n).ok()).filter(|n| !n.is_empty() && !n.ends_with('/')).map(str::to_owned).collect())
        };
        let mut names: BTreeMap<String, bool> = list(&["--others", "--exclude-standard"])?
            .into_iter()
            .filter(|path| !path.starts_with(".lean-ide-trash/"))
            .map(|path| {
                let name = path.rsplit('/').next().unwrap_or("").to_ascii_lowercase();
                let secret = name.starts_with(".env") || [".pem", ".key", ".pfx", ".p12"].iter().any(|e| name.ends_with(e));
                (path, !secret)
            })
            .collect();
        names.extend(list(&["--cached"])?.into_iter().map(|path| (path, true)));
        if names.len() > MAX_FILES {
            return Err("This project has too many files for checkpoints. Add build output to .gitignore.".into());
        }
        Ok(names)
    }
    /// The project's files as they are now. With `keep`, their contents are stored as well.
    fn scan(&mut self, keep: bool) -> Result<Files, String> {
        let names = self.names()?;
        let mut contents = if keep {
            let mut file = fs::OpenOptions::new().create(true).truncate(false).write(true).open(self.directory.join("contents")).map_err(error)?;
            let end = file.seek(SeekFrom::End(0)).map_err(error)?;
            Some((file, end))
        } else {
            None
        };
        let started = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as u64;
        // Files come sorted, so the folder of the last one is usually that of the next.
        // It stays held while they are read, so it cannot be replaced by a link in between.
        let mut folder: Option<(String, std::io::Result<services::Held>)> = None;
        let mut files = Files::new();
        let mut seen = HashMap::new();
        let mut result = Ok(());
        for (path, wanted) in names {
            result = in_time(self.deadline);
            if result.is_err() {
                break;
            }
            let (parent, name) = path.rsplit_once('/').unwrap_or(("", &path));
            if folder.as_ref().is_none_or(|f| f.0 != parent) {
                let parts: Vec<_> = parent.split('/').filter(|p| !p.is_empty()).collect();
                folder = Some((parent.into(), services::hold(self.ws.root(), &parts)));
            }
            let unknown = || Entry { hash: UNKNOWN.into(), executable: false };
            let Some((_, held)) = &folder else { continue };
            // Only a clear "not found" means that the file is not there.
            let (full, meta) = match held {
                Err(_) if services::absent(held) => continue,
                Err(_) => { files.insert(path, unknown()); continue; }
                Ok(held) => {
                    let full = held.path.join(name);
                    let meta = fs::symlink_metadata(&full);
                    if services::absent(&meta) { continue; }
                    let Ok(meta) = meta else { files.insert(path, unknown()); continue; };
                    (full, meta)
                }
            };
            if !wanted || !meta.is_file() || meta.len() > MAX_FILE as u64 { files.insert(path, unknown()); continue; }
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64);
            #[cfg(unix)]
            let (changed, executable) = {
                use std::os::unix::fs::MetadataExt;
                (meta.ctime().wrapping_mul(1_000_000_000).wrapping_add(meta.ctime_nsec()), meta.mode() & 0o100 != 0)
            };
            #[cfg(not(unix))]
            let (changed, executable) = (0, false);
            let known = self.state.seen.get(&path).filter(|s| s.size == meta.len() && s.modified == modified && s.changed == changed && modified != 0);
            if let Some(known) = known.filter(|s| !keep || !s.text || self.state.contents.contains_key(&s.entry.hash)) {
                files.insert(path.clone(), known.entry.clone());
                seen.insert(path, known.clone());
                continue;
            }
            let Ok(Some(bytes)) = services::read_bounded(&full, MAX_FILE) else {
                if !services::absent(&fs::symlink_metadata(&full)) { files.insert(path, unknown()); }
                continue;
            };
            let entry = Entry { hash: hex(&bytes), executable };
            let text = bytes.len() <= MAX_SHOWN && !bytes.contains(&0) && std::str::from_utf8(&bytes).is_ok();
            if let Some((file, end)) = contents.as_mut().filter(|_| text && !self.state.contents.contains_key(&entry.hash)) {
                if *end + bytes.len() as u64 > MAX_STORE {
                    return Err("This project is too large for checkpoints.".into());
                }
                file.write_all(&bytes).map_err(error)?;
                self.state.contents.insert(entry.hash.clone(), (*end, bytes.len() as u64));
                *end += bytes.len() as u64;
            }
            // Just written: a second write could leave the same size and time, so read it again next time.
            if modified + 2_000_000_000 < started {
                seen.insert(path.clone(), Seen { size: meta.len(), modified, changed, text, entry: entry.clone() });
            }
            files.insert(path, entry);
        }
        if let Some((file, _)) = contents {
            file.sync_data().map_err(error)?;
        }
        if result.is_ok() {
            self.state.seen = seen;
        } else {
            // What was read so far makes the next attempt shorter.
            self.state.seen.extend(seen);
        }
        self.write("state.json", &self.state)?;
        result.map(|_| files)
    }
    fn files(&self, tree: &str) -> Result<Files, String> {
        const GONE: &str = "That checkpoint no longer exists.";
        if !self.state.list.iter().any(|s| s.tree == tree) {
            return Err(GONE.into());
        }
        let bytes = fs::read(self.directory.join(format!("{tree}.json"))).map_err(|_| GONE)?;
        serde_json::from_slice(&bytes).map_err(|_| GONE.into())
    }
    fn content(&self, hash: &str) -> Result<String, String> {
        if hash == UNKNOWN { return Err(NOT_SAVED.into()); }
        let (at, length) = *self.state.contents.get(hash).ok_or("Only text files up to 2 MB can be shown and restored here.")?;
        let mut file = fs::File::open(self.directory.join("contents")).map_err(error)?;
        file.seek(SeekFrom::Start(at)).map_err(error)?;
        let mut bytes = vec![];
        file.take(length).read_to_end(&mut bytes).map_err(error)?;
        if hex(&bytes) != hash {
            return Err("The stored version of this file is damaged.".into());
        }
        String::from_utf8(bytes).map_err(error)
    }
    /// Both versions, and a token that stands for exactly this pair.
    fn sides(&self, tree: &str, path: &str) -> Result<(Option<(String, bool)>, Option<String>, String), String> {
        let entry = self.files(tree)?.remove(path);
        let original = entry.map(|e| self.content(&e.hash).map(|t| (t, e.executable))).transpose()?;
        let current = if fs::symlink_metadata(self.ws.root().join(path)).is_ok() { Some(self.ws.read(path)?) } else { None };
        let part = |t: Option<&str>| t.map_or("-".into(), |t| hex(t.as_bytes()));
        let token = hex(format!("{}{}", part(original.as_ref().map(|o| o.0.as_str())), part(current.as_deref())).as_bytes());
        Ok((original, current, token))
    }
}
fn checked(path: &str) -> Result<String, String> {
    let path = path.replace('\\', "/");
    if path.is_empty()
        || path.split('/').any(|p| p.is_empty() || p == "." || p == ".." || p.eq_ignore_ascii_case(".git"))
        || path.starts_with(".lean-ide-trash")
        || Path::new(&path).is_absolute()
        || path.contains(':') && cfg!(windows)
    {
        return Err("Choose a file inside the project.".into());
    }
    Ok(path)
}

/// Every action except restoring, which changes the project and so needs the caller's workspace lock.
pub fn run(base: &Path, ws: &Workspace, given: &Value) -> Result<Value, String> {
    let text = |name: &str| given[name].as_str().ok_or("Invalid checkpoint request.");
    match text("action")? {
        "list" => Ok(json!(Store::open(base, ws, LIMIT)?.state.list)),
        "take" => {
            let limit = given["within"].as_u64().map_or(LIMIT, Duration::from_millis).min(LIMIT);
            {
                let (list, added) = take_new(base, ws, text("label")?, limit)?;
                Ok(json!({"list": list, "added": added}))
            }
        }
        "drop" => Ok(json!(forget(base, ws, text("id")?)?)),
        "changes" => Ok(json!(changes(base, ws, text("tree")?)?)),
        "compare" => compare(base, ws, text("tree")?, text("path")?),
        _ => Err("Invalid checkpoint request.".into()),
    }
}
/// Record the files as they are now, unless the newest checkpoint is the same.
pub fn take(base: &Path, ws: &Workspace, label: &str, limit: Duration) -> Result<Vec<Snapshot>, String> {
    Ok(take_new(base, ws, label, limit)?.0)
}
/// Also the id of the record this call made, if it made one.
fn take_new(base: &Path, ws: &Workspace, label: &str, limit: Duration) -> Result<(Vec<Snapshot>, Option<String>), String> {
    let mut store = Store::open(base, ws, limit)?;
    // Old contents cannot be told apart cheaply, so a store that grew too large starts again.
    if fs::metadata(store.directory.join("contents")).is_ok_and(|m| m.len() > MAX_STORE * 4 / 5) {
        store.state = State::default();
        store.write("state.json", &store.state)?;
        for entry in fs::read_dir(&store.directory).map_err(error)?.flatten() {
            if entry.file_name() != "lock" && entry.file_name() != "state.json" {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let files = store.scan(true)?;
    let tree = hex(&serde_json::to_vec(&files).map_err(error)?)[..40].to_owned();
    let mut added = None;
    if store.state.list.first().is_none_or(|s| s.tree != tree) {
        in_time(store.deadline)?;
        store.write(&format!("{tree}.json"), &files)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        let (at, id) = (now.as_secs(), format!("{}-{}", now.as_nanos(), std::process::id()));
        added = Some(id.clone());
        in_time(store.deadline)?;
        store.state.list.insert(0, Snapshot { id, tree, at, label: label.chars().filter(|c| !c.is_control()).take(80).collect() });
        let old = store.state.list.split_off(store.state.list.len().min(KEEP));
        store.write("state.json", &store.state)?;
        for gone in old.iter().filter(|o| !store.state.list.iter().any(|s| s.tree == o.tree)) {
            let _ = fs::remove_file(store.directory.join(format!("{}.json", gone.tree)));
        }
    }
    Ok((std::mem::take(&mut store.state.list), added))
}
/// Take back a checkpoint that was finished too late to be what its name says.
fn forget(base: &Path, ws: &Workspace, id: &str) -> Result<Vec<Snapshot>, String> {
    let mut store = Store::open(base, ws, LIMIT)?;
    let count = store.state.list.len();
    store.state.list.retain(|s| s.id != id);
    if store.state.list.len() != count {
        store.write("state.json", &store.state)?;
    }
    Ok(std::mem::take(&mut store.state.list))
}
pub fn changes(base: &Path, ws: &Workspace, tree: &str) -> Result<Vec<Change>, String> {
    let mut store = Store::open(base, ws, LIMIT)?;
    let before = store.files(tree)?;
    let now = store.scan(false)?;
    let mut changes: Vec<_> = before
        .iter()
        .filter_map(|(path, entry)| match now.get(path) {
            None => Some((path, "D")),
            Some(e) if e.hash != entry.hash => Some((path, "M")),
            _ => None,
        })
        .chain(now.keys().filter(|p| !before.contains_key(*p)).map(|p| (p, "A")))
        .map(|(path, status)| Change { path: path.clone(), status: status.into() })
        .collect();
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(changes)
}
pub fn compare(base: &Path, ws: &Workspace, tree: &str, path: &str) -> Result<Value, String> {
    let path = checked(path)?;
    let (original, current, token) = Store::open(base, ws, LIMIT)?.sides(tree, &path)?;
    Ok(json!({"existed": original.is_some(), "exists": current.is_some(), "original": original.map(|o| o.0).unwrap_or_default(), "current": current.unwrap_or_default(), "review": token}))
}
/// Put one file back as it was. What is there now goes to the project's trash folder first.
pub fn restore(base: &Path, ws: &Workspace, tree: &str, path: &str, expected: &str) -> Result<Option<String>, String> {
    restore_with(base, ws, tree, path, expected, RESTORE_LIMIT, |_| {})
}
/// `between` lets tests act as another program at each step.
fn restore_with(base: &Path, ws: &Workspace, tree: &str, path: &str, expected: &str, limit: Duration, between: impl Fn(&str)) -> Result<Option<String>, String> {
    const CHANGED: &str = "The file changed after you opened it here. Look at it again first.";
    let path = checked(path)?;
    let store = Store::open(base, ws, limit)?;
    let (original, current, token) = store.sides(tree, &path)?;
    // The user approved one specific change. An AI may have written the file since.
    if token != expected {
        return Err(CHANGED.into());
    }
    if original.as_ref().map(|o| &o.0) == current.as_ref() {
        return Err("This file is the same as in the checkpoint.".into());
    }
    in_time(store.deadline)?;
    let new = original.as_ref().map(|(text, executable)| (text.as_str(), *executable));
    match services::replace_text(ws, &path, current.as_deref(), new, between)? {
        services::Replaced::Done(kept) => Ok(kept),
        services::Replaced::Changed(None) => Err(CHANGED.into()),
        services::Replaced::Changed(Some(kept)) => Err(format!("{CHANGED} The version that was here is kept at {kept}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn git(root: &Path, args: &[&str]) -> String {
        let out = Command::new("git").current_dir(root).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }
    #[test]
    fn a_checkpoint_shows_and_restores_files_without_touching_the_repository() {
        let dir = std::env::temp_dir().join(format!("ax-snap-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (root, base) = (dir.join("a project"), dir.join("data"));
        fs::create_dir_all(root.join("sub")).unwrap();
        let ws = Workspace::open(root.to_str().unwrap()).unwrap();
        assert!(take(&base, &ws, "x", LIMIT).unwrap_err().contains("Git repository"));
        git(&root, &["init", "-q"]);
        fs::write(root.join("a.txt"), "zero\n").unwrap();
        let new = take(&base, &ws, "nothing committed or staged yet", LIMIT).unwrap()[0].tree.clone();
        fs::write(root.join("a.txt"), "other\n").unwrap();
        assert_eq!(changes(&base, &ws, &new).unwrap().len(), 1);
        fs::remove_dir_all(base.join("snapshots")).unwrap();
        let put = |p: &str, t: &str| fs::write(root.join(p), t).unwrap();
        put("a.txt", "one\n"); put("sub/b.txt", "b\n"); put("gone.txt", "gone\n"); put(".gitignore", "ignored\n");
        git(&root, &["add", "."]); git(&root, &["commit", "-qm", "first"]);
        // Unsaved work of every kind is part of the checkpoint: edited, staged and new.
        put("a.txt", "two\n"); put("sub/b.txt", "staged\n"); git(&root, &["add", "sub/b.txt"]); put("new.txt", "new\n"); put("ignored", "x"); put(".env.local", "SECRET=1");
        let before = (git(&root, &["status", "--porcelain"]), git(&root, &["count-objects"]), git(&root, &["ls-files", "--stage"]));
        let index = fs::read(root.join(".git/index")).unwrap();
        let all = take(&base, &ws, "Before\u{1b} work", LIMIT).unwrap();
        assert_eq!(index, fs::read(root.join(".git/index")).unwrap());
        assert_eq!((all.len(), all[0].label.as_str()), (1, "Before work"));
        assert_eq!(take(&base, &ws, "same", LIMIT).unwrap().len(), 1);
        let tree = all[0].tree.clone();
        assert!(changes(&base, &ws, &tree).unwrap().is_empty());
        put("a.txt", "three\n"); fs::remove_file(root.join("gone.txt")).unwrap(); fs::remove_file(root.join("new.txt")).unwrap(); put("later.txt", "later\n");
        let seen: Vec<_> = changes(&base, &ws, &tree).unwrap().into_iter().map(|c| c.status + " " + &c.path).collect();
        assert_eq!(seen, ["M a.txt", "D gone.txt", "A later.txt", "D new.txt"]);
        let look = |p: &str| compare(&base, &ws, &tree, p).unwrap();
        assert_eq!((look("a.txt")["original"].as_str().unwrap().replace('\r', ""), look("a.txt")["current"].clone()), ("two\n".into(), json!("three\n")));
        let back = |p: &str, token: &Value| restore(&base, &ws, &tree, p, token.as_str().unwrap());
        // Written again after the user looked: refused, and nothing moved.
        let old = look("a.txt")["review"].clone();
        put("a.txt", "four\n");
        assert!(back("a.txt", &old).unwrap_err().contains("changed after"));
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "four\n");
        let kept = back("a.txt", &look("a.txt")["review"]).unwrap().unwrap();
        assert_eq!(fs::read_to_string(root.join(kept)).unwrap(), "four\n");
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap().replace('\r', ""), "two\n");
        // Deleted since: comes back. Created since: goes to the trash.
        assert_eq!(back("new.txt", &look("new.txt")["review"]).unwrap(), None);
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap().replace('\r', ""), "new\n");
        assert!(back("later.txt", &look("later.txt")["review"]).unwrap().is_some() && !root.join("later.txt").exists());
        back("gone.txt", &look("gone.txt")["review"]).unwrap();
        assert!(changes(&base, &ws, &tree).unwrap().is_empty());
        for bad in ["../x", "/etc/passwd", ".git/config", "", "sub/../a.txt"] { assert!(compare(&base, &ws, &tree, bad).is_err(), "{bad}"); }
        assert!(changes(&base, &ws, "HEAD").is_err());
        // The repository itself was only read: same status, objects and index.
        assert_eq!(before, (git(&root, &["status", "--porcelain"]), git(&root, &["count-objects"]), git(&root, &["ls-files", "--stage"])));
        // A project that is a folder inside a repository sees only its own files.
        let inner = Workspace::open(root.join("sub").to_str().unwrap()).unwrap();
        let tree = take(&base, &inner, "inner", LIMIT).unwrap()[0].tree.clone();
        put("a.txt", "outside\n"); put("sub/b.txt", "inside\n");
        let seen: Vec<_> = changes(&base, &inner, &tree).unwrap().into_iter().map(|c| c.path).collect();
        assert_eq!(seen, ["b.txt"]);
        assert_eq!(compare(&base, &inner, &tree, "b.txt").unwrap()["original"].as_str().unwrap().replace('\r', ""), "staged\n");
        fs::remove_dir_all(dir).unwrap();
    }
    /// A repository with one commit, and a checkpoint of `a.txt` holding "one".
    fn project(name: &str) -> (PathBuf, PathBuf, Workspace) {
        let dir = std::env::temp_dir().join(format!("ax-snap-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let root = dir.join("p");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q"]);
        fs::write(root.join("a.txt"), "one").unwrap();
        (root.clone(), dir.join("data"), Workspace::open(root.to_str().unwrap()).unwrap())
    }
    #[test]
    fn filters_never_run_and_bytes_come_back_exactly() {
        let (root, base, ws) = project("filter");
        // This filter would leave a trace in the project whenever Git converts a file.
        git(&root, &["config", "filter.trace.clean", "touch ran; cat"]);
        git(&root, &["config", "filter.trace.smudge", "touch ran; cat"]);
        git(&root, &["config", "core.autocrlf", "true"]);
        fs::write(root.join(".gitattributes"), "*.txt filter=trace\n").unwrap();
        let mixed = "a\r\nb\nc\r\n";
        fs::write(root.join("a.txt"), mixed).unwrap();
        fs::write(root.join("bin"), [0u8, 1, 2]).unwrap();
        let tree = take(&base, &ws, "x", LIMIT).unwrap()[0].tree.clone();
        fs::write(root.join("a.txt"), "new").unwrap();
        fs::write(root.join("bin"), [0u8, 1, 3]).unwrap();
        assert_eq!(changes(&base, &ws, &tree).unwrap().len(), 2);
        assert!(compare(&base, &ws, &tree, "bin").is_err());
        let token = compare(&base, &ws, &tree, "a.txt").unwrap()["review"].as_str().unwrap().to_owned();
        restore(&base, &ws, &tree, "a.txt", &token).unwrap();
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), mixed);
        assert!(!root.join("ran").exists());
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    #[test]
    fn a_restore_never_loses_what_another_program_writes_meanwhile() {
        let (root, base, ws) = project("race");
        let file = root.join("a.txt");
        let tree = take(&base, &ws, "x", LIMIT).unwrap()[0].tree.clone();
        let attempt = |step: &'static str, act: &dyn Fn()| {
            fs::write(&file, "two").unwrap();
            let token = compare(&base, &ws, &tree, "a.txt").unwrap()["review"].as_str().unwrap().to_owned();
            restore_with(&base, &ws, &tree, "a.txt", &token, LIMIT, |at| if at == step { act() })
        };
        // Written after the check: it stays where it is.
        assert!(attempt("checked", &|| fs::write(&file, "three").unwrap()).unwrap_err().contains("changed after"));
        assert_eq!(fs::read_to_string(&file).unwrap(), "three");
        // Written again after the old version was moved away: it stays, and the old version is named.
        let failed = attempt("moved", &|| fs::write(&file, "four").unwrap()).unwrap_err();
        assert_eq!(fs::read_to_string(&file).unwrap(), "four");
        let kept = failed.split("kept at ").nth(1).unwrap().trim_end_matches('.');
        assert_eq!(fs::read_to_string(root.join(kept)).unwrap(), "two");
        // Undisturbed: complete, with no other files left in the project.
        attempt("", &|| {}).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "one");
        assert_eq!(changes(&base, &ws, &tree).unwrap().len(), 0);
        // Another window holds the store: it ends in time and nothing happens afterwards.
        fs::write(&file, "five").unwrap();
        let token = compare(&base, &ws, &tree, "a.txt").unwrap()["review"].as_str().unwrap().to_owned();
        let busy = Store::open(&base, &ws, LIMIT).unwrap();
        let started = Instant::now();
        assert_eq!(restore_with(&base, &ws, &tree, "a.txt", &token, Duration::from_millis(200), |_| {}).unwrap_err(), LATE);
        assert!(started.elapsed() < Duration::from_secs(5));
        drop(busy);
        assert_eq!(fs::read_to_string(&file).unwrap(), "five");
        // Out of time while reading: no checkpoint is claimed.
        assert!(take(&base, &ws, "late", Duration::ZERO).is_err());
        assert_eq!(Store::open(&base, &ws, LIMIT).unwrap().state.list.len(), 1);
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    #[test]
    fn a_file_that_was_not_saved_is_never_taken_for_absent() {
        let (root, base, ws) = project("unknown");
        fs::write(root.join("big.txt"), vec![b'x'; MAX_FILE + 1]).unwrap();
        fs::write(root.join(".env"), "SECRET=1").unwrap();
        let tree = take(&base, &ws, "x", LIMIT).unwrap()[0].tree.clone();
        assert!(!fs::read_to_string(walk(&base, "contents")).unwrap().contains("SECRET"));
        assert!(changes(&base, &ws, &tree).unwrap().is_empty());
        fs::write(root.join("big.txt"), "small").unwrap();
        git(&root, &["add", "-f", ".env"]);
        assert_eq!(changes(&base, &ws, &tree).unwrap().iter().map(|c| format!("{} {}", c.status, c.path)).collect::<Vec<_>>(), ["M .env", "M big.txt"]);
        for path in ["big.txt", ".env"] {
            assert_eq!(compare(&base, &ws, &tree, path).unwrap_err(), NOT_SAVED);
            assert_eq!(restore(&base, &ws, &tree, path, "").unwrap_err(), NOT_SAVED);
        }
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    fn walk(base: &Path, name: &str) -> PathBuf {
        fs::read_dir(base.join("snapshots")).unwrap().flatten().next().unwrap().path().join(name)
    }
    #[test]
    fn a_late_checkpoint_can_be_taken_back() {
        let (root, base, ws) = project("late");
        take(&base, &ws, "first", LIMIT).unwrap();
        // Nothing changed, so nothing was added that could be taken back.
        assert_eq!(take_new(&base, &ws, "same", LIMIT).unwrap().1, None);
        fs::write(root.join("a.txt"), "two").unwrap();
        let late = take_new(&base, &ws, "late", LIMIT).unwrap().1.unwrap();
        fs::write(root.join("a.txt"), "three").unwrap();
        take(&base, &ws, "from another window", LIMIT).unwrap();
        assert_eq!(forget(&base, &ws, &late).unwrap().iter().map(|s| s.label.as_str()).collect::<Vec<_>>(), ["from another window", "first"]);
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_git_that_closes_its_output_and_hangs_is_stopped() {
        let mut command = Command::new("sh");
        command.args(["-c", "exec >&-; exec sleep 30"]).stdout(Stdio::piped());
        let started = Instant::now();
        assert_eq!(output(command, Instant::now() + Duration::from_millis(300)).unwrap_err(), LATE);
        assert!(started.elapsed() < Duration::from_secs(5));
    }
    #[test]
    fn a_folder_replaced_by_a_link_during_a_restore_leads_nowhere_else() {
        let (root, base, ws) = project("swap");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub/s.txt"), "one").unwrap();
        let out = root.parent().unwrap().join("outside");
        fs::create_dir_all(&out).unwrap();
        let tree = take(&base, &ws, "x", LIMIT).unwrap()[0].tree.clone();
        for step in ["checked", "moved"] {
            fs::write(root.join("sub/s.txt"), "two").unwrap();
            let token = compare(&base, &ws, &tree, "sub/s.txt").unwrap()["review"].as_str().unwrap().to_owned();
            let result = restore_with(&base, &ws, &tree, "sub/s.txt", &token, LIMIT, |at| {
                if at == step {
                    // Windows refuses this while the folder is in use; Linux allows it.
                    let moved = fs::rename(root.join("sub"), root.join("old"));
                    assert_eq!(moved.is_ok(), cfg!(unix));
                    #[cfg(unix)]
                    std::os::unix::fs::symlink(&out, root.join("sub")).unwrap();
                }
            });
            result.unwrap();
            assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
            #[cfg(unix)]
            {
                assert_eq!(fs::read_to_string(root.join("old/s.txt")).unwrap(), "one");
                fs::remove_file(root.join("sub")).unwrap();
                fs::rename(root.join("old"), root.join("sub")).unwrap();
            }
            assert_eq!(fs::read_to_string(root.join("sub/s.txt")).unwrap(), "one");
        }
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_entered_is_not_taken_for_empty() {
        use std::os::unix::fs::PermissionsExt;
        let (root, base, ws) = project("denied");
        fs::create_dir_all(root.join("shut/in")).unwrap();
        fs::write(root.join("shut/in/s.txt"), "one").unwrap();
        git(&root, &["add", "."]);
        let mode = |m| fs::set_permissions(root.join("shut"), fs::Permissions::from_mode(m)).unwrap();
        mode(0o000);
        if fs::read_dir(root.join("shut")).is_ok() { mode(0o755); return; } // Running as root.
        let taken = take(&base, &ws, "x", LIMIT);
        mode(0o755);
        let tree = taken.unwrap()[0].tree.clone();
        assert_eq!(compare(&base, &ws, &tree, "shut/in/s.txt").unwrap_err(), NOT_SAVED);
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn links_are_never_followed_out_of_the_project() {
        let (root, base, ws) = project("link");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::create_dir_all(root.join("a/b")).unwrap();
        for name in ["sub/s.txt", "a/b/one.txt", "a/b/two.txt"] { fs::write(root.join(name), "inside").unwrap(); }
        git(&root, &["add", "."]);
        let out = root.parent().unwrap().join("outside");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("s.txt"), "secret").unwrap();
        let tree = take(&base, &ws, "x", LIMIT).unwrap()[0].tree.clone();
        fs::remove_dir_all(root.join("sub")).unwrap();
        std::os::unix::fs::symlink(&out, root.join("sub")).unwrap();
        // Two files below a folder that is itself below the link.
        fs::remove_dir_all(root.join("a")).unwrap();
        fs::create_dir_all(out.join("b")).unwrap();
        for name in ["one.txt", "two.txt"] { fs::write(out.join("b").join(name), "secret").unwrap(); }
        std::os::unix::fs::symlink(&out, root.join("a")).unwrap();
        take(&base, &ws, "y", LIMIT).unwrap();
        assert!(!fs::read_to_string(walk(&base, "contents")).unwrap().contains("secret"));
        assert!(changes(&base, &ws, &tree).unwrap().iter().any(|c| c.path == "sub/s.txt" && c.status == "M"));
        if let Ok(seen) = compare(&base, &ws, &tree, "sub/s.txt") {
            assert!(restore(&base, &ws, &tree, "sub/s.txt", seen["review"].as_str().unwrap()).is_err());
        }
        assert_eq!(fs::read_to_string(out.join("s.txt")).unwrap(), "secret");
        fs::remove_dir_all(root.parent().unwrap()).unwrap();
    }
}

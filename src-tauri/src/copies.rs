//! Separate copies: one Git worktree and branch for a task, so two AIs do not edit the same files.
//!
//! They separate source files only. An AI there shares the repository, the installed packages and the computer.
//! Nothing here commits, merges or removes without the user's click, and no conflict is ever resolved by TX.
use crate::{challenge, snapshots, terminal_bridge, workspace::Workspace};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::{fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{atomic::{AtomicU64, Ordering}, Mutex}, time::{Duration, Instant}};

const LIMIT: Duration = Duration::from_secs(30);
const MOST: usize = 12;
const MAX_DIFF: usize = 400_000;
const LOOK_AGAIN: &str = "Something changed after you looked. Look at the changes again.";
/// One change to copies at a time.
static CHANGING: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copy { name: String, branch: String, folder: String, /** Uncommitted files, commits the project lacks, files changed since the common start. */ open: Vec<String>, commits: usize, files: Vec<String>, missing: bool }

fn error(e: impl std::fmt::Display) -> String { e.to_string() }
fn command(root: &Path, args: &[&str]) -> Command {
    let mut c = Command::new("git");
    c.current_dir(dunce::simplified(root)).args(["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false"]).args(args)
        .env("GIT_TERMINAL_PROMPT", "0").env("GIT_EDITOR", "true").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; c.creation_flags(0x08000000); }
    c
}
pub(crate) fn read(root: &Path, args: &[&str]) -> Option<String> { let mut c = command(root, args); c.env("GIT_OPTIONAL_LOCKS", "0"); snapshots::output(c, Instant::now() + LIMIT).ok().map(|b| String::from_utf8_lossy(&b).into_owned()) }
/// A command that changes something runs to its end: stopping it halfway would leave locks and half a merge.
fn write(root: &Path, args: &[&str]) -> Result<(), String> { finish(command(root, args)) }
fn finish(mut c: Command) -> Result<(), String> {
    let out = c.stderr(Stdio::piped()).output().map_err(|e| format!("Could not start Git: {e}"))?;
    if out.status.success() { return Ok(()); }
    let said = format!("{}\n{}", String::from_utf8_lossy(&out.stderr), String::from_utf8_lossy(&out.stdout));
    Err(said.lines().map(str::trim).filter(|l| !l.is_empty()).take(4).collect::<Vec<_>>().join(" ").chars().take(500).collect())
}
fn lines(text: Option<String>) -> Vec<String> { text.unwrap_or_default().lines().filter(|l| !l.is_empty()).map(str::to_owned).collect() }
fn is_link(root: &Path, path: &str) -> bool { let path = path.trim_end_matches('/'); path.rsplit('/').next().is_some_and(|n| ["node_modules", ".venv", "venv"].contains(&n)) && fs::symlink_metadata(root.join(path)).is_ok_and(|m| challenge::link(&m)) }
/// Uncommitted files, and apart from them the links to installed packages that TX put there.
fn state(root: &Path) -> Result<(Vec<String>, Vec<String>), String> {
    let text = read(root, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]).ok_or("Git could not read the state of the files.")?;
    let (links, open): (Vec<_>, Vec<_>) = text.split('\0').filter(|l| l.len() > 3).map(str::to_owned).partition(|l| l.starts_with("??") && is_link(root, &l[3..]));
    Ok((open, links.into_iter().map(|l| l[3..].to_owned()).collect()))
}
fn open_files(root: &Path) -> Result<Vec<String>, String> { Ok(state(root)?.0) }
/// Files that Git ignores there. Removing the folder deletes them too.
fn ignored(root: &Path) -> Result<Vec<String>, String> {
    let text = read(root, &["status", "--porcelain=v1", "-z", "--no-renames", "--ignored=matching", "--untracked-files=normal"]).ok_or("Git could not read the state of the files.")?;
    Ok(text.split('\0').filter_map(|l| l.strip_prefix("!! ")).filter(|p| !is_link(root, p)).map(str::to_owned).collect())
}
/// Every file in the ignored folders with its size and time, as one hash, so new or changed ones are noticed.
fn contents(root: &Path, ignored: &[String]) -> Result<String, String> {
    let (mut todo, mut hash, mut count) = (ignored.iter().map(|p| root.join(p.trim_end_matches('/'))).collect::<Vec<_>>(), sha2::Sha256::new(), 0);
    while let Some(path) = todo.pop() {
        count += 1;
        if count > 300_000 { return Err(format!("There are too many ignored files in {} to check. Delete its build folders first.", root.display())); }
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("TX cannot check {}: {e}. Try again, or delete it yourself.", path.display()))?;
        hash.update(format!("{}|{}|{:?}\n", path.display(), meta.len(), meta.modified().ok()));
        if meta.is_dir() && !challenge::link(&meta) {
            let mut inside = fs::read_dir(&path).and_then(|all| all.map(|e| e.map(|e| e.path())).collect::<Result<Vec<_>, _>>()).map_err(|e| format!("TX cannot check {}: {e}", path.display()))?;
            inside.sort();
            todo.extend(inside);
        }
    }
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
fn slug(name: &str) -> Result<String, String> {
    let text: String = name.trim().to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let text = text.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let text = text.chars().take(40).collect::<String>().trim_matches('-').to_owned();
    if text.is_empty() { Err("Give the task a short name with letters or digits.".into()) } else { Ok(text) }
}
fn store(base: &Path, ws: &Workspace) -> PathBuf {
    let hash: String = sha2::Sha256::digest(ws.root().to_string_lossy().as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    fs::canonicalize(base).unwrap_or_else(|_| base.into()).join("copies").join(hash)
}
fn known(name: &str) -> Result<(), String> { if slug(name).is_ok_and(|s| s == name) { Ok(()) } else { Err("Unknown copy.".into()) } }
/// The folder of an existing copy: exactly the place TX made for it, and still a worktree of this project.
pub fn folder(base: &Path, ws: &Workspace, name: &str) -> Result<PathBuf, String> {
    known(name)?;
    let place = store(base, ws).join(name);
    let folder = fs::canonicalize(&place).map_err(|_| "This copy no longer exists.")?;
    if folder != place { return Err("This copy was replaced by a link to another folder.".into()); }
    let common = |root: &Path| read(root, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).and_then(|t| fs::canonicalize(t.trim()).ok());
    let top = read(&folder, &["rev-parse", "--show-toplevel"]).and_then(|t| fs::canonicalize(t.trim()).ok());
    if top.as_ref() == Some(&folder) && common(&folder).is_some_and(|c| Some(c) == common(ws.root())) && worktrees(ws).iter().any(|w| fs::canonicalize(w).is_ok_and(|w| w == folder)) { Ok(folder) } else { Err("Git no longer knows this copy.".into()) }
}
/// Recognize only a TX-created worktree belonging to this project, never an arbitrary folder.
pub(crate) fn name_for_folder(base:&Path,ws:&Workspace,at:&Path)->Option<String>{
    let name=at.file_name()?.to_str()?;
    folder(base,ws,name).ok().filter(|p|dunce::simplified(p)==dunce::simplified(at)).map(|_|name.to_owned())
}
fn worktrees(ws: &Workspace) -> Vec<String> { read(ws.root(), &["worktree", "list", "--porcelain"]).unwrap_or_default().lines().filter_map(|l| l.strip_prefix("worktree ")).map(str::to_owned).collect() }

pub fn list(base: &Path, ws: &Workspace) -> Result<Vec<Copy>, String> {
    let mut names: Vec<String> = fs::read_dir(store(base, ws)).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| known(n).is_ok()).collect();
    names.sort();
    Ok(names.into_iter().map(|name| {
        let branch = format!("tx/{name}");
        match folder(base, ws, &name) {
            Ok(at) => {
                // The branch may have been changed there by hand; what is checked out is what counts.
                let there = head(&at);
                let branch = branch_of(&at).unwrap_or_else(|| format!("no branch, at {}", &there[..there.len().min(8)]));
                let from = start(ws, &at);
                Copy { open: open_files(&at).unwrap_or_default(), commits: read(ws.root(), &["rev-list", "--count", &format!("HEAD..{there}")]).and_then(|n| n.trim().parse().ok()).unwrap_or(0), files: from.map(|f| lines(read(&at, &["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--no-renames", &f]))).unwrap_or_default(), folder: dunce::simplified(&at).to_string_lossy().into_owned(), name, branch, missing: false }
            }
            Err(_) => Copy { folder: String::new(), open: vec![], commits: 0, files: vec![], name, branch, missing: true },
        }
    }).collect())
}
fn head(root: &Path) -> String { read(root, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_owned() }
fn branch_of(root: &Path) -> Option<String> { read(root, &["symbolic-ref", "--short", "-q", "HEAD"]).map(|b| b.trim().to_owned()).filter(|b| !b.is_empty()) }
/// An index of TX's own, deleted afterwards.
struct Gone(PathBuf);
impl Drop for Gone { fn drop(&mut self) { let _ = fs::remove_file(&self.0); } }
fn git_dir(at: &Path) -> Result<PathBuf, String> { Ok(PathBuf::from(read(at, &["rev-parse", "--path-format=absolute", "--git-dir"]).ok_or("Git is unavailable.")?.trim())) }
fn own_index(git: &Path) -> Result<Gone, String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let index = Gone(git.join(format!("tx-index-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))));
    fs::copy(git.join("index"), &index.0).map_err(error)?;
    // Git looks inside files that changed at the very time the index was written. A newer copy would hide them.
    let written = fs::metadata(git.join("index")).and_then(|m| m.modified()).map_err(error)?;
    fs::OpenOptions::new().write(true).open(&index.0).and_then(|f| f.set_modified(written)).map_err(error)?;
    Ok(index)
}
fn written(at: &Path, index: &Gone) -> Option<String> {
    let mut c = command(at, &["write-tree"]);
    c.env("GIT_INDEX_FILE", &index.0);
    snapshots::output(c, Instant::now() + LIMIT).ok().map(|b| String::from_utf8_lossy(&b).trim().to_owned())
}
/// What is staged right now.
fn staged(at: &Path) -> Result<String, String> { written(at, &own_index(&git_dir(at)?)?).ok_or("Git could not read what is staged in this copy.".into()) }
pub(crate) fn tree(at: &Path) -> Result<String, String> { Ok(take(at)?.1) }
/// All files of the copy as one Git tree, new ones included, without touching its index. Like any `git status`, this
/// runs the clean filters that the user set up in Git.
fn take(at: &Path) -> Result<(Gone, String), String> {
    let index = own_index(&git_dir(at)?)?;
    let links: Vec<String> = state(at)?.1.into_iter().map(|l| format!(":(top,exclude,literal){l}")).collect();
    let mut add = command(at, &["add", "-A", "--", "."]);
    add.args(&links).env("GIT_INDEX_FILE", &index.0);
    finish(add)?;
    let tree = written(at, &index).ok_or("Git could not read all files of this copy.")?;
    Ok((index, tree))
}
/// Put TX's index in the place of Git's, under Git's own lock, if still the same is staged as `before`.
fn replace_index(at: &Path, index: &Gone, before: &str) -> Result<bool, String> {
    let git = git_dir(at)?;
    let lock = git.join("index.lock");
    let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(&lock) else { return Ok(false) };
    let lock = Gone(lock);
    if staged(at)? != before { return Ok(false); }
    std::io::copy(&mut fs::File::open(&index.0).map_err(error)?, &mut file).map_err(error)?;
    file.sync_all().map_err(error)?;
    drop(file);
    fs::rename(&lock.0, git.join("index")).map_err(error)?;
    // The name is free again and may be somebody else's lock by now.
    std::mem::forget(lock);
    Ok(true)
}
/// Names exactly what a user looked at: both sides, their branches and the content of every file.
fn stamp(ws: &Workspace, at: &Path, tree: &str) -> String {
    [branch_of(ws.root()).unwrap_or_default(), head(ws.root()), branch_of(at).unwrap_or_default(), head(at), tree.into()].join("|")
}
/// Where the copy and the project parted.
fn start(ws: &Workspace, at: &Path) -> Option<String> {
    let (here, there) = (read(ws.root(), &["rev-parse", "HEAD"])?, read(at, &["rev-parse", "HEAD"])?);
    read(ws.root(), &["merge-base", here.trim(), there.trim()]).map(|s| s.trim().to_owned())
}
/// Where a copy began. Noted with its branch, because their common history moves when the project's branch does. Git
/// drops the note together with the branch.
fn began(ws: &Workspace, name: &str) -> Option<String> {
    let at = read(ws.root(), &["config", "--local", "--get", &format!("branch.tx/{name}.txstart")])?.trim().to_owned();
    (at.len() >= 40 && at.chars().all(|c| c.is_ascii_hexdigit())).then_some(at)
}
/// `beside`: another copy that this one has to start from the same commit as, whatever was committed since.
pub fn create(base: &Path, ws: &Workspace, name: &str, beside: &str) -> Result<String, String> {
    let name = slug(name)?;
    let from = if beside.is_empty() { read(ws.root(), &["rev-parse", "--verify", "-q", "HEAD"]).map_or_else(|| "HEAD".to_owned(), |h| h.trim().to_owned()) } else { folder(base, ws, beside)?; began(ws, &slug(beside)?).ok_or("TX does not know any more where the first copy began, so another one could differ. Start the task again.")? };
    if read(ws.root(), &["rev-parse", "--show-toplevel"]).and_then(|t| fs::canonicalize(t.trim()).ok()).is_none_or(|t| t != ws.root()) { return Err("Copies need the main folder of a Git repository to be open.".into()); }
    if read(ws.root(), &["rev-parse", "--verify", "-q", "HEAD"]).is_none() { return Err("Make a first commit, so there is something to copy.".into()); }
    let place = store(base, ws);
    fs::create_dir_all(&place).map_err(error)?;
    if fs::canonicalize(&place).map_err(error)?.starts_with(ws.root()) { return Err("TX keeps its data inside this folder. Open a narrower project folder.".into()); }
    if fs::read_dir(&place).map_err(error)?.count() >= MOST { return Err(format!("There are already {MOST} copies. Remove one first.")); }
    let at = place.join(&name);
    if fs::symlink_metadata(&at).is_ok() { return Err(format!("A copy named {name} already exists.")); }
    write(ws.root(), &["worktree", "add", "-q", "-b", &format!("tx/{name}"), &dunce::simplified(&at).to_string_lossy(), &from])?;
    // Without this note the next copy of the same task could begin elsewhere. This one is new and empty, so it can go.
    if let Err(e) = write(ws.root(), &["config", "--local", &format!("branch.tx/{name}.txstart"), &from]) {
        let _ = write(ws.root(), &["worktree", "remove", "--force", &dunce::simplified(&at).to_string_lossy()]);
        let _ = write(ws.root(), &["branch", "-D", &format!("tx/{name}")]);
        return Err(format!("Git could not note where this copy begins: {e}"));
    }
    // Without its packages most projects cannot run their tests. A link that fails is not worth losing the copy.
    let tracked = lines(read(&at, &["ls-files"]));
    for link in challenge::dependencies(ws.root(), tracked.iter()) {
        let to = at.join(&link);
        if fs::symlink_metadata(&to).is_ok() || !to.parent().is_some_and(Path::is_dir) { continue; }
        if let Ok(from) = fs::canonicalize(ws.root().join(&link)) { let _ = challenge::point(&from, &to); }
    }
    Ok(name)
}
/// The work of a copy since it parted from the project, new files included, and the stamp that approves it.
/// `since`: a commit to compare with instead, which has to be in the history of the copy. Work that was brought in
/// is part of the project, so its common start has moved on.
pub fn diff(base: &Path, ws: &Workspace, name: &str, since: &str) -> Result<Value, String> {
    let at = folder(base, ws, name)?;
    let known = since.len() >= 40 && since.chars().all(|c| c.is_ascii_hexdigit()) && read(&at, &["merge-base", "--is-ancestor", since, "HEAD"]).is_some();
    if !since.is_empty() && !known { return Err("This copy no longer has the commit it started from.".into()); }
    let from = if known { since.to_owned() } else { start(ws, &at).ok_or("This copy has no common start with the project.")? };
    let tree = tree(&at)?;
    let stamp = stamp(ws, &at, &tree);
    let text = read(&at, &["diff", "--no-ext-diff", "--no-textconv", "--no-color", &from, &tree]).ok_or("This difference is too large to show. Open the folder instead.")?;
    let mut end = text.len().min(MAX_DIFF);
    while !text.is_char_boundary(end) { end -= 1; }
    Ok(json!({"text": &text[..end], "cut": end < text.len(), "open": open_files(&at)?, "stamp": stamp, "from": from}))
}
/// Commit exactly the contents the user saw, on the copy's branch.
pub fn commit(base: &Path, ws: &Workspace, name: &str, message: &str, seen: &str) -> Result<(), String> {
    let at = folder(base, ws, name)?;
    if message.trim().is_empty() { return Err("Describe the work in a few words.".into()); }
    let before = staged(&at);
    let open = open_files(&at)?;
    if open.is_empty() { return Err("There is nothing to commit in this copy.".into()); }
    if open.iter().any(|l| matches!(&l[..2], "UU" | "AA" | "DD" | "AU" | "UA" | "DU" | "UD")) { return Err("This copy has unresolved conflicts.".into()); }
    // Such a file has two versions, and committing one would silently drop the other.
    if let Some(l) = open.iter().find(|l| !l.starts_with([' ', '?']) && &l[1..2] != " ") { return Err(format!("{} is staged in Git in a different version than the file has now. Stage it again or unstage it first.", &l[3..])); }
    let (index, tree) = take(&at)?;
    if stamp(ws, &at, &tree) != seen { return Err(LOOK_AGAIN.into()); }
    let added = read(&at, &["diff", "--name-only", "-z", "--no-renames", "--diff-filter=A", "HEAD", &tree]).ok_or("Git could not compare this copy.")?;
    let secret: Vec<&str> = added.split('\0').filter(|p| !p.is_empty() && challenge::private(p)).collect();
    if !secret.is_empty() { return Err(format!("These new files look private, so TX will not commit them: {}. Ignore them in Git, or commit them yourself.", secret.join(", "))); }
    // The approved contents from TX's own index, whatever the files or Git's index are by now.
    let (before, parent) = (before?, head(&at));
    let mut c = command(&at, &["commit", "-q", "-m", message.trim()]);
    c.env("GIT_INDEX_FILE", &index.0);
    finish(c)?;
    if read(&at, &["rev-parse", "HEAD^"]).unwrap_or_default().trim() != parent { return Err("The commit was made, but somebody else committed in this copy at the same moment. Look at its last commits.".into()); }
    // Git's index follows, unless somebody staged something since.
    if !replace_index(&at, &index, &before)? { return Err("The commit was made. Something else was staged meanwhile, so TX left the staged files as they are. Check them in this copy.".into()); }
    Ok(())
}
/// Merge the committed work the user saw into the branch that is open in the project.
pub fn bring(base: &Path, ws: &Workspace, name: &str, seen: &str) -> Result<usize, String> {
    let (at, root) = (folder(base, ws, name)?, ws.root());
    if !open_files(&at)?.is_empty() { return Err("This copy has work that is not committed yet. Commit it first.".into()); }
    if !open_files(root)?.is_empty() { return Err("Your project has uncommitted changes. Commit or put them away first, so nothing gets mixed.".into()); }
    let Some(target) = branch_of(root) else { return Err("Your project has no branch open. Switch to one first.".into()) };
    let state = read(root, &["rev-parse", "--absolute-git-dir"]).ok_or("Git is unavailable.")?;
    if ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].iter().any(|n| Path::new(state.trim()).join(n).exists()) { return Err("Finish the merge or rebase in your project first.".into()); }
    let (here, there) = (head(root), head(&at));
    let commits: usize = read(root, &["rev-list", "--count", &format!("{here}..{there}")]).and_then(|n| n.trim().parse().ok()).ok_or("Git could not compare this copy.")?;
    if commits == 0 { return Err("Your project already has all the work of this copy.".into()); }
    if stamp(ws, &at, &tree(&at)?) != seen { return Err(LOOK_AGAIN.into()); }
    // Exits with an error for a conflict, and writes nothing into the project.
    let Some(result) = read(root, &["merge-tree", "--write-tree", "--no-messages", &here, &there]) else { return Err(format!("This would conflict with your project (or your Git is older than 2.38), so nothing was changed. Ask the AI in this copy to merge {target} into its branch and resolve it there.")) };
    if head(root) != here || branch_of(root).as_ref() != Some(&target) || !open_files(root)?.is_empty() { return Err("Your project changed in the meantime, so nothing was brought in. Try again.".into()); }
    let _task_guard=crate::task_records::before_import(base,ws,name,&here,&there,result.trim())?;
    write(root, &["merge", "--no-ff", "-q", "-m", &format!("Bring in {name}"), &there]).map_err(|e| format!("Git stopped the merge: {e} Check your project before you go on."))?;
    if read(root, &["rev-parse", "HEAD^{tree}"]).unwrap_or_default().trim() != result.trim() || !open_files(root)?.is_empty() { return Err("The work is in your project, but the result is not what TX checked before. Look at the last commit and your changes.".into()); }
    Ok(commits)
}
/// Remove the folder. Answers with what would be lost until `seen` approves exactly that. Commits the project lacks
/// always stay on a branch.
pub fn remove(base: &Path, ws: &Workspace, name: &str, seen: &str) -> Result<Value, String> {
    known(name)?;
    let at = match folder(base, ws, name) {
        Ok(at) => at,
        Err(e) => {
            let place = store(base, ws).join(name);
            // Only the link goes, never what it leads to.
            if fs::symlink_metadata(&place).is_ok_and(|m| challenge::link(&m)) {
                challenge::unlink(&place)?;
                let branch = format!("tx/{name}");
                return Ok(json!({"kept": if read(ws.root(), &["rev-parse", "--verify", "-q", &format!("refs/heads/{branch}")]).is_some() { branch } else { String::new() }}));
            }
            // Git does not know it, so it may be anything. An empty folder can go; the rest is for the user.
            return fs::remove_dir(&place).map(|_| json!({"kept": ""})).map_err(|_| format!("{e} Look at {} yourself.", place.display()));
        }
    };
    // Held until the end, so no AI starts there in the meantime.
    let Some(_held) = terminal_bridge::hold_folder(&base.join("terminal-sessions"), &at) else { return Err("Close the AI in this copy first. It may be open in another TX window.".into()) };
    let mut lost = open_files(&at)?;
    let ignored = ignored(&at)?;
    let inside = contents(&at, &ignored)?;
    lost.extend(ignored.into_iter().map(|p| format!("!! {p}")));
    if !lost.is_empty() {
        let all = format!("{}\n{inside}\n{}", stamp(ws, &at, &tree(&at)?), lost.join("\n"));
        let now: String = sha2::Sha256::digest(all.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        if now != seen { return Ok(json!({"lost": lost, "stamp": now})); }
    }
    let there = head(&at);
    let mut branches = vec![format!("tx/{name}")];
    match branch_of(&at) {
        Some(branch) => if !branches.contains(&branch) { branches.push(branch); },
        // Commits without a branch would disappear with the folder.
        None => if read(ws.root(), &["for-each-ref", "--count=1", "--contains", &there]).is_none_or(|t| t.trim().is_empty()) {
            let saved = format!("tx/{name}-{}", &there[..there.len().min(8)]);
            write(ws.root(), &["branch", &saved, &there])?;
            branches.push(saved);
        },
    }
    // The links first, so nothing can follow them into the project's packages.
    let tracked = lines(read(&at, &["ls-files"]));
    for link in challenge::dependencies(&at, tracked.iter()) { if fs::symlink_metadata(at.join(&link)).is_ok_and(|m| challenge::link(&m)) { challenge::unlink(&at.join(&link))?; } }
    write(ws.root(), &if lost.is_empty() { vec!["worktree", "remove"] } else { vec!["worktree", "remove", "--force"] }.into_iter().chain([&*dunce::simplified(&at).to_string_lossy()]).collect::<Vec<_>>())?;
    branches.retain(|branch| {
        let more = read(ws.root(), &["rev-list", "--count", &format!("HEAD..refs/heads/{branch}")]);
        // Gone already, or -d deletes it. That refuses when its work is nowhere else.
        !(more.is_none() || more.is_some_and(|n| n.trim() == "0") && branch.starts_with("tx/") && write(ws.root(), &["branch", "-d", branch]).is_ok())
    });
    Ok(json!({"kept": branches.join(", ")}))
}

pub fn run(base: &Path, ws: &Workspace, given: &Value) -> Result<Value, String> {
    let text = |name: &str| given[name].as_str().unwrap_or("");
    match text("action") {
        "list" => return Ok(json!(list(base, ws)?)),
        "diff" => return diff(base, ws, text("name"), text("since")),
        _ => {}
    }
    let _one = CHANGING.try_lock().map_err(|_| "TX is still busy with another copy. Try again when that is done.")?;
    match text("action") {
        "create" => Ok(json!(create(base, ws, text("name"), text("beside"))?)),
        "commit" => commit(base, ws, text("name"), text("message"), text("seen")).map(|_| Value::Null),
        "bring" => Ok(json!(bring(base, ws, text("name"), text("seen"))?)),
        "remove" => remove(base, ws, text("name"), text("seen")),
        _ => Err("Invalid request.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn git(root: &Path, args: &[&str]) { assert!(Command::new("git").args(args).current_dir(root).stdout(Stdio::null()).status().unwrap().success(), "{args:?}"); }
    fn project(name: &str) -> (PathBuf, Workspace) {
        let base = std::env::temp_dir().join(format!("ax-copies-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let root = base.join("my project");
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/dep"), "x").unwrap();
        for (file, text) in [("a.txt", "one\n"), ("b.txt", "one\n"), ("package.json", "{}"), (".gitignore", "node_modules/\n")] { fs::write(root.join(file), text).unwrap(); }
        git(&root, &["init", "-q", "-b", "main"]);
        for (key, value) in [("user.name", "t"), ("user.email", "t@example.invalid"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] { git(&root, &["config", key, value]); }
        git(&root, &["add", "a.txt", "b.txt", "package.json", ".gitignore"]);
        git(&root, &["commit", "-q", "-m", "start"]);
        (base, Workspace::open(root.to_str().unwrap()).unwrap())
    }
    fn seen(base: &Path, ws: &Workspace, name: &str) -> String { diff(base, ws, name, "").unwrap()["stamp"].as_str().unwrap().to_owned() }
    fn only(base: &Path, ws: &Workspace) -> Copy { list(base, ws).unwrap().pop().unwrap() }
    #[test]
    fn work_in_a_copy_reaches_the_project_only_when_asked() {
        let (base, ws) = project("bring");
        assert_eq!(create(&base, &ws, " Fix: the Coupon! ", "").unwrap(), "fix-the-coupon");
        assert!(create(&base, &ws, "fix the coupon", "").unwrap_err().contains("already exists") && create(&base, &ws, "../..", "").is_err());
        let (name, at) = ("fix-the-coupon", folder(&base, &ws, "fix-the-coupon").unwrap());
        assert_eq!(fs::read_to_string(at.join("node_modules/dep")).unwrap(), "x");
        let c = only(&base, &ws);
        assert!(c.branch == "tx/fix-the-coupon" && c.open.is_empty() && c.commits == 0 && !c.missing, "{c:?}");
        fs::write(at.join("a.txt"), "two\n").unwrap();
        fs::write(at.join("new.txt"), "new\n").unwrap();
        assert!(bring(&base, &ws, name, &seen(&base, &ws, name)).unwrap_err().contains("not committed"));
        assert_eq!(remove(&base, &ws, name, "").unwrap()["lost"], json!([" M a.txt", "?? new.txt"]));
        let shown = diff(&base, &ws, name, "").unwrap();
        assert!(["+two", "+new"].iter().all(|t| shown["text"].as_str().unwrap().contains(t)) && !shown["text"].as_str().unwrap().contains("node_modules"), "{shown}");
        // A version that is only staged is not dropped silently.
        fs::write(at.join("b.txt"), "valuable\n").unwrap();
        git(&at, &["add", "b.txt"]);
        fs::write(at.join("b.txt"), "one\n").unwrap();
        assert!(commit(&base, &ws, name, "Work", &seen(&base, &ws, name)).unwrap_err().contains("b.txt is staged") && read(&at, &["show", ":b.txt"]).unwrap() == "valuable\n");
        git(&at, &["reset", "-q"]);
        // The same names with other contents are not what was approved.
        let before = seen(&base, &ws, name);
        fs::write(at.join("new.txt"), "other\n").unwrap();
        assert!(commit(&base, &ws, name, "Work", &before).unwrap_err().contains("after you looked"));
        fs::write(at.join("new.txt"), "new\n").unwrap();
        fs::write(at.join(".env"), "SECRET=1").unwrap();
        git(&at, &["add", ".env"]);
        assert!(commit(&base, &ws, name, "Work", &seen(&base, &ws, name)).unwrap_err().contains("private"));
        git(&at, &["rm", "-q", "--cached", ".env"]);
        fs::remove_file(at.join(".env")).unwrap();
        assert_eq!(seen(&base, &ws, name), before);
        commit(&base, &ws, name, "Work", &before).unwrap();
        assert!(open_files(&at).unwrap().is_empty());
        assert_eq!((only(&base, &ws).commits, only(&base, &ws).files), (1, vec!["a.txt".to_owned(), "new.txt".into()]));
        assert!(read(&at, &["ls-files"]).unwrap().lines().all(|f| !f.contains("node_modules")));
        fs::write(ws.root().join("b.txt"), "mine\n").unwrap();
        assert!(bring(&base, &ws, name, &seen(&base, &ws, name)).unwrap_err().contains("uncommitted changes"));
        assert_eq!(fs::read_to_string(ws.root().join("a.txt")).unwrap(), "one\n");
        git(ws.root(), &["checkout", "-q", "b.txt"]);
        // A commit made after the user looked is not brought in.
        let early = seen(&base, &ws, name);
        fs::write(at.join("b.txt"), "late\n").unwrap();
        git(&at, &["commit", "-q", "-am", "late"]);
        assert!(bring(&base, &ws, name, &early).unwrap_err().contains("after you looked"));
        git(&at, &["reset", "-q", "--hard", "HEAD^"]);
        // Neither is it brought into another branch than the one that was open.
        git(ws.root(), &["checkout", "-q", "-b", "other"]);
        assert!(bring(&base, &ws, name, &early).unwrap_err().contains("after you looked"));
        git(ws.root(), &["checkout", "-q", "main"]);
        git(ws.root(), &["branch", "-q", "-D", "other"]);
        assert_eq!(bring(&base, &ws, name, &early).unwrap(), 1);
        assert_eq!(fs::read_to_string(ws.root().join("new.txt")).unwrap(), "new\n");
        assert!(bring(&base, &ws, name, "").unwrap_err().contains("already has"));
        assert_eq!(remove(&base, &ws, name, "").unwrap(), json!({"kept": ""}), "all work is in the project, so the branch goes too");
        assert!(!at.exists() && ws.root().join("node_modules/dep").exists() && list(&base, &ws).unwrap().is_empty());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn a_conflict_changes_nothing_and_unmerged_work_keeps_its_branch() {
        let (base, ws) = project("conflict");
        create(&base, &ws, "x", "").unwrap();
        let at = folder(&base, &ws, "x").unwrap();
        fs::write(at.join("a.txt"), "theirs\n").unwrap();
        commit(&base, &ws, "x", "Theirs", &seen(&base, &ws, "x")).unwrap();
        fs::write(ws.root().join("a.txt"), "mine\n").unwrap();
        git(ws.root(), &["commit", "-q", "-am", "mine"]);
        assert!(bring(&base, &ws, "x", &seen(&base, &ws, "x")).unwrap_err().contains("would conflict"));
        assert!(open_files(ws.root()).unwrap().is_empty() && fs::read_to_string(ws.root().join("a.txt")).unwrap() == "mine\n");
        assert_eq!(remove(&base, &ws, "x", "").unwrap(), json!({"kept": "tx/x"}));
        assert!(read(ws.root(), &["log", "-1", "--format=%s", "tx/x"]).unwrap().contains("Theirs"));
        // A folder Git does not know is never emptied by TX.
        let odd = store(&base, &ws).join("odd");
        fs::create_dir(&odd).unwrap();
        fs::write(odd.join("keep"), "x").unwrap();
        assert!(only(&base, &ws).missing && remove(&base, &ws, "odd", "").is_err() && odd.join("keep").exists());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn removing_a_copy_loses_only_what_was_shown() {
        let (base, ws) = project("remove");
        create(&base, &ws, "x", "").unwrap();
        let at = folder(&base, &ws, "x").unwrap();
        // Ignored files are deleted too, so they are named; the linked packages are not.
        fs::write(at.join(".gitignore"), "node_modules\nlocal.txt\ncache/\n").unwrap();
        fs::write(at.join("local.txt"), "mine").unwrap();
        fs::create_dir(at.join("cache")).unwrap();
        fs::write(at.join("cache/one"), "1").unwrap();
        let first = remove(&base, &ws, "x", "").unwrap();
        assert_eq!(first["lost"], json!([" M .gitignore", "!! cache/", "!! local.txt"]));
        // The list stays the same when a file appears in an ignored folder, but the approval does not count any more.
        fs::write(at.join("cache/two"), "2").unwrap();
        let ask = remove(&base, &ws, "x", first["stamp"].as_str().unwrap()).unwrap();
        assert!(ask["lost"] == first["lost"] && ask["stamp"] != first["stamp"] && at.join("cache/two").exists());
        fs::write(at.join("late.txt"), "late").unwrap();
        let again = remove(&base, &ws, "x", ask["stamp"].as_str().unwrap()).unwrap();
        assert!(again["lost"].as_array().unwrap().len() == 4 && at.join("late.txt").exists());
        // What is staged after TX looked stays, and so does a lock of another Git.
        let before = staged(&at).unwrap();
        let mine = own_index(&git_dir(&at).unwrap()).unwrap();
        fs::write(git_dir(&at).unwrap().join("index.lock"), "").unwrap();
        assert!(!replace_index(&at, &mine, &before).unwrap() && git_dir(&at).unwrap().join("index.lock").exists());
        fs::remove_file(git_dir(&at).unwrap().join("index.lock")).unwrap();
        git(&at, &["add", "late.txt"]);
        assert!(!replace_index(&at, &mine, &before).unwrap() && read(&at, &["ls-files", "late.txt"]).unwrap().contains("late.txt"));
        assert!(replace_index(&at, &mine, &staged(&at).unwrap()).unwrap() && read(&at, &["ls-files", "late.txt"]).unwrap().is_empty());
        assert!(!git_dir(&at).unwrap().join("index.lock").exists());
        // Commits that are on no branch get one.
        git(&at, &["checkout", "-q", "--detach"]);
        git(&at, &["commit", "-q", "-am", "Loose work"]);
        assert!(only(&base, &ws).branch.starts_with("no branch") && only(&base, &ws).commits == 1);
        let ask = remove(&base, &ws, "x", "").unwrap();
        let kept = remove(&base, &ws, "x", ask["stamp"].as_str().unwrap()).unwrap()["kept"].as_str().unwrap().to_owned();
        assert!(kept.starts_with("tx/x-") && read(ws.root(), &["log", "-1", "--format=%s", &kept]).unwrap().contains("Loose work"), "{kept}");
        assert!(!at.exists() && ws.root().join("node_modules/dep").exists());
        // Names that Git would quote.
        #[cfg(unix)] {
            create(&base, &ws, "q", "").unwrap();
            let at = folder(&base, &ws, "q").unwrap();
            fs::write(at.join(".gitignore"), "node_modules\nca*/\n").unwrap();
            fs::create_dir(at.join("ca\"o\tld")).unwrap();
            fs::write(at.join("ca\"o\tld/one"), "1").unwrap();
            let ask = remove(&base, &ws, "q", "").unwrap();
            fs::write(at.join("ca\"o\tld/two"), "2").unwrap();
            assert!(remove(&base, &ws, "q", ask["stamp"].as_str().unwrap()).unwrap()["lost"].is_array() && at.exists());
        }
        // A copy that became a link to another worktree is not that worktree.
        create(&base, &ws, "one", "").unwrap();
        create(&base, &ws, "two", "").unwrap();
        let (one, two) = (folder(&base, &ws, "one").unwrap(), folder(&base, &ws, "two").unwrap());
        challenge::unlink(&one.join("node_modules")).unwrap();
        fs::remove_dir_all(&one).unwrap();
        challenge::point(&two, &one).unwrap();
        assert!(folder(&base, &ws, "one").unwrap_err().contains("replaced by a link") && remove(&base, &ws, "one", "").unwrap() == json!({"kept": "tx/one"}) && two.join("a.txt").exists() && fs::symlink_metadata(&one).is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn copies_of_one_task_start_together_although_the_branch_was_changed_between_them() {
        let (base, ws) = project("together");
        let at = |name: &str| read(&store(&base, &ws).join(name), &["rev-parse", "HEAD"]).unwrap();
        fs::write(ws.root().join("a.txt"), "two\n").unwrap();
        git(ws.root(), &["commit", "-q", "-am", "second"]);
        let first = create(&base, &ws, "one a", "").unwrap();
        // The last commit is replaced, so what both have in common is older than where the first copy began.
        fs::write(ws.root().join("a.txt"), "three\n").unwrap();
        git(ws.root(), &["commit", "-q", "-a", "--amend", "-m", "instead"]);
        let second = create(&base, &ws, "one b", &first).unwrap();
        assert_eq!(at(&first), at(&second));
        let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn copies_of_one_task_start_from_the_same_commit() {
        let (base, ws) = project("beside");
        let first = create(&base, &ws, "one a", "").unwrap();
        fs::write(ws.root().join("later.txt"), "later").unwrap();
        git(ws.root(), &["add", "later.txt"]);
        git(ws.root(), &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "later"]);
        let second = create(&base, &ws, "one b", &first).unwrap();
        let third = create(&base, &ws, "one c", "").unwrap();
        let has = |name: &str| folder(&base, &ws, name).unwrap().join("later.txt").exists();
        assert!(!has(&first) && !has(&second) && has(&third));
        assert!(create(&base, &ws, "one d", "missing").is_err());
    }

    #[test]
    fn work_that_was_brought_in_still_shows_against_its_first_commit() {
        let (base, ws) = project("since");
        create(&base, &ws, "won", "").unwrap();
        let from = diff(&base, &ws, "won", "").unwrap()["from"].as_str().unwrap().to_owned();
        let at = folder(&base, &ws, "won").unwrap();
        fs::write(at.join("new.txt"), "winner").unwrap();
        commit(&base, &ws, "won", "work", diff(&base, &ws, "won", "").unwrap()["stamp"].as_str().unwrap()).unwrap();
        bring(&base, &ws, "won", diff(&base, &ws, "won", "").unwrap()["stamp"].as_str().unwrap()).unwrap();
        assert!(!diff(&base, &ws, "won", "").unwrap()["text"].as_str().unwrap().contains("winner"));
        assert!(diff(&base, &ws, "won", &from).unwrap()["text"].as_str().unwrap().contains("winner"));
        assert!(diff(&base, &ws, "won", "--output=x").is_err() && diff(&base, &ws, "won", &"0".repeat(40)).is_err());
    }
}

//! One process per TX window. Slots keep the files that windows must not share apart.
use fs2::FileExt;
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

const MAX_WINDOWS: usize = 16;
/// Shared by every window. The least recently updated records leave first.
const MAX_RECORDS: usize = 128;
const MAX_CHECKPOINTS: usize = 8 * 1024 * 1024;

/// Holds an exclusive lock for the life of the window. Slot 0 uses the original storage location,
/// so drafts and workflow history written by earlier versions are found again.
pub struct Slot {
    index: usize,
    directory: PathBuf,
    _lock: File,
}
impl Slot {
    pub fn acquire(base: &Path) -> Result<Self, String> {
        Self::pick(base, None)
    }
    /// For a window that was asked to show one project: avoid storage holding another one's drafts.
    pub fn acquire_clean(base: &Path) -> Result<Self, String> {
        Self::pick(base, Some(false)).or_else(|_| Self::pick(base, None))
    }
    /// Take over the storage of a window that ended with unsaved drafts, or any free slot.
    pub fn recover(base: &Path) -> Result<Self, String> {
        Self::pick(base, Some(true)).or_else(|_| Self::pick(base, None))
    }
    fn pick(base: &Path, drafts: Option<bool>) -> Result<Self, String> {
        let windows = base.join("windows");
        fs::create_dir_all(&windows).map_err(|e| format!("Cannot create window storage: {e}"))?;
        for index in 0..MAX_WINDOWS {
            let lock = open_lock(&windows.join(format!("{index}.lock")))?;
            if lock.try_lock_exclusive().is_err() {
                continue;
            }
            let directory = slot_directory(base, index);
            if drafts.is_some_and(|wanted| wanted != has_drafts(&directory)) {
                continue;
            }
            fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
            return Ok(Self {
                index,
                directory,
                _lock: lock,
            });
        }
        Err(format!("TX supports {MAX_WINDOWS} open windows."))
    }
    pub fn acquire_index(base: &Path, index: usize) -> Result<Self, String> {
        if index >= MAX_WINDOWS { return Err("Invalid window slot".into()); }
        let windows=base.join("windows"); fs::create_dir_all(&windows).map_err(|e|e.to_string())?;
        let lock=open_lock(&windows.join(format!("{index}.lock")))?;
        lock.try_lock_exclusive().map_err(|_|"The previous TX window has not closed.".to_string())?;
        let directory=slot_directory(base,index); fs::create_dir_all(&directory).map_err(|e|e.to_string())?;
        Ok(Self{index,directory,_lock:lock})
    }
    pub fn index(&self) -> usize {
        self.index
    }
    /// Tell other windows which project this one shows. The record counts only while the lock is held.
    pub fn announce(&self, base: &Path, path: &str, handle: isize) -> Result<(), String> {
        let record = serde_json::json!({ "path": path, "handle": handle, "process": std::process::id() });
        fs::write(project_record(base, self.index), record.to_string()).map_err(|e| e.to_string())
    }
    /// Say that this window is hidden and keeps running, or that it is shown again.
    pub fn set_hidden(&self, base: &Path, hidden: bool) -> Result<(), String> {
        let file = project_record(base, self.index);
        let mut record: Value = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or("This window has no project.")?;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        record["hidden"] = if hidden { now.into() } else { Value::Null };
        let _ = fs::remove_file(show_request(base, self.index));
        fs::write(file, record.to_string()).map_err(|e| e.to_string())
    }
    /// True once after another TX process asked this hidden window to come back.
    pub fn asked_to_show(&self, base: &Path) -> bool {
        fs::remove_file(show_request(base, self.index)).is_ok()
    }
    pub fn directory(&self) -> &Path {
        &self.directory
    }
}

/// Hold every other window slot until the installer exits. This also prevents a new
/// window from opening after the user's close confirmation.
pub fn for_update(base: &Path, own: usize) -> Result<Vec<File>, String> {
    let mut locks = Vec::new();
    for index in 0..MAX_WINDOWS {
        if index == own { continue; }
        let lock = open_lock(&base.join("windows").join(format!("{index}.lock")))?;
        lock.try_lock_exclusive().map_err(|_| "Close the other TX windows, including hidden ones, before updating.".to_string())?;
        locks.push(lock);
    }
    Ok(locks)
}

/// Accounts used by this window. A shared lock lets several windows use one account, and stops any
/// of them from editing or deleting it meanwhile. The system drops the locks if a window crashes.
pub struct AccountUses {
    directory: PathBuf,
    held: std::collections::HashMap<String, File>,
}
impl AccountUses {
    pub fn open(base: &Path) -> Result<Self, String> {
        let directory = base.join("windows").join("accounts");
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        Ok(Self {
            directory,
            held: Default::default(),
        })
    }
    fn file(&self, id: &str) -> Result<File, String> {
        use sha2::Digest;
        // Ids are user text, so they never become file names directly.
        let name: String = sha2::Sha256::digest(id.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        open_lock(&self.directory.join(format!("{name}.lock")))
    }
    pub fn hold(&mut self, id: &str) -> Result<(), String> {
        if !self.held.contains_key(id) {
            let file = self.file(id)?;
            lock_soon(|| FileExt::try_lock_shared(&file))
                .map_err(|_| "This account is being changed in another TX window. Try again.")?;
            self.held.insert(id.into(), file);
        }
        Ok(())
    }
    pub fn keep(&mut self, used: &std::collections::HashSet<String>) {
        self.held.retain(|id, _| used.contains(id));
    }
    /// Call after checking that this window no longer uses the account. Hold the result while editing.
    pub fn change(&mut self, id: &str) -> Result<File, String> {
        self.held.remove(id);
        let file = self.file(id)?;
        lock_soon(|| FileExt::try_lock_exclusive(&file)).map_err(|_| {
            "Another TX window is using this account. Close its AI terminals and workflows first."
        })?;
        Ok(file)
    }
}

fn project_record(base: &Path, index: usize) -> PathBuf {
    base.join("windows").join(format!("{index}.project"))
}
fn show_request(base: &Path, index: usize) -> PathBuf {
    base.join("windows").join(format!("{index}.show"))
}
pub struct Window { pub index: usize, pub handle: isize, pub process: u32, pub hidden: Option<u64> }
/// A record counts only while its window holds the slot.
fn window(base: &Path, index: usize) -> Option<(Window, String)> {
    let record: Value = serde_json::from_slice(&fs::read(project_record(base, index)).ok()?).ok()?;
    let lock = open_lock(&base.join("windows").join(format!("{index}.lock"))).ok()?;
    if lock.try_lock_exclusive().is_ok() { return None; }
    Some((Window { index, handle: record["handle"].as_i64()? as isize, process: record["process"].as_u64()? as u32, hidden: record["hidden"].as_u64() }, record["path"].as_str()?.into()))
}
/// The window that was hidden last and still runs.
pub fn last_hidden(base: &Path) -> Option<Window> {
    (0..MAX_WINDOWS).filter_map(|index| window(base, index)).map(|w| w.0).filter(|w| w.hidden.is_some()).max_by_key(|w| w.hidden)
}
/// Bring another window to the front, first asking its process to show it when it is hidden.
#[cfg(windows)]
pub fn front(base: &Path, found: &Window) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let handle = found.handle as windows_sys::Win32::Foundation::HWND;
    let mut owner = 0;
    // SAFETY: these calls accept any handle value. The owner is checked, because Windows reuses handles.
    unsafe {
        GetWindowThreadProcessId(handle, &mut owner);
        if owner != found.process { return false; }
        if IsWindowVisible(handle) == 0 {
            AllowSetForegroundWindow(found.process);
            if fs::write(show_request(base, found.index), "").is_err() { return false; }
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            while IsWindowVisible(handle) == 0 {
                if std::time::Instant::now() > deadline { return false; }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        if IsIconic(handle) != 0 { ShowWindow(handle, SW_RESTORE); }
        SetForegroundWindow(handle);
        true
    }
}
#[cfg(not(windows))]
pub fn front(_: &Path, _: &Window) -> bool { false }
/// Another open window that shows this project.
pub fn showing(base: &Path, own: usize, path: &str) -> Option<Window> {
    // The folder picker and TX write one Windows folder differently.
    let plain = |p: &str| {
        let p = p.trim_start_matches(r"\\?\").trim_end_matches(['\\', '/']);
        if p.starts_with("wsl://") { p.to_owned() } else { p.replace('/', "\\").to_lowercase() }
    };
    (0..MAX_WINDOWS).filter(|index| *index != own).find_map(|index| {
        let (found, shown) = window(base, index)?;
        (!shown.is_empty() && plain(&shown) == plain(path)).then_some(found)
    })
}

fn slot_directory(base: &Path, index: usize) -> PathBuf {
    if index == 0 {
        base.to_path_buf()
    } else {
        base.join("windows").join(index.to_string())
    }
}

/// An unreadable snapshot counts too: the user should decide what happens to it.
fn has_drafts(directory: &Path) -> bool {
    match crate::settings::read_recovery(directory) {
        Err(_) => true,
        Ok(saved) if saved.text.is_empty() => false,
        Ok(saved) => serde_json::from_str::<Value>(&saved.text).map_or(true, |value| {
            value["tabs"]
                .as_array()
                .is_none_or(|tabs| tabs.iter().any(|t| t["dirty"] == true))
        }),
    }
}

/// Windows that are no longer open but still hold unsaved drafts.
pub fn abandoned_drafts(base: &Path, own: usize) -> usize {
    (0..MAX_WINDOWS)
        .filter(|index| *index != own && has_drafts(&slot_directory(base, *index)))
        .filter(|index| {
            open_lock(&base.join("windows").join(format!("{index}.lock")))
                .is_ok_and(|lock| lock.try_lock_exclusive().is_ok())
        })
        .count()
}

/// A process being started can hold a copy of a lock this window just released, for a few milliseconds.
pub fn lock_soon(attempt: impl Fn() -> std::io::Result<()>) -> std::io::Result<()> {
    for _ in 0..20 {
        if attempt().is_ok() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    attempt()
}

fn open_lock(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("Cannot open lock file: {e}"))
}

/// The folder passed as `--open <path>`. `--new` asks for an empty window and gives an empty string.
pub fn requested_folder(args: impl IntoIterator<Item = String>) -> Option<String> {
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == "--new" {
            return Some(String::new());
        }
        if arg == "--open" {
            return args.next().filter(|p| !p.is_empty() && p.len() <= 4096);
        }
    }
    None
}

fn key(record: &Value) -> Option<(u64, String)> {
    Some((
        record["id"].as_u64()?,
        record["workspace"].as_str()?.to_owned(),
    ))
}

/// Combine this window's checkpoints with those other windows stored since it last read the file.
/// Only `touched` ids are taken from `ours`; anything else there may be a stale copy.
pub fn merge_checkpoints(
    stored: &str,
    ours: &str,
    touched: &[u64],
    removed: &[u64],
) -> Result<String, String> {
    let parse = |text: &str| -> Result<Vec<Value>, String> {
        if text.trim().is_empty() {
            return Ok(vec![]);
        }
        serde_json::from_str(text).map_err(|_| "Saved checkpoints are not valid JSON.".to_string())
    };
    let ours: Vec<Value> = parse(ours)?
        .into_iter()
        .filter(|r| key(r).is_some_and(|(id, _)| touched.contains(&id)))
        .collect();
    let mine: Vec<_> = ours.iter().filter_map(key).collect();
    let mut all: Vec<Value> = parse(stored)?
        .into_iter()
        .filter(|r| key(r).is_some_and(|k| !removed.contains(&k.0) && !mine.contains(&k)))
        .chain(ours)
        .filter(|r| key(r).is_some_and(|k| !removed.contains(&k.0)))
        .collect();
    all.sort_by_key(|r| std::cmp::Reverse(r["updated"].as_f64().unwrap_or(0.0) as u64));
    all.truncate(MAX_RECORDS);
    loop {
        let text = serde_json::to_string(&all).map_err(|e| e.to_string())?;
        if text.len() <= MAX_CHECKPOINTS {
            return Ok(text);
        }
        if all.len() <= 1 {
            return Err("Terminal checkpoint exceeds the storage limit.".into());
        }
        all.pop();
    }
}

/// Read, merge and write while no other window can do the same.
pub fn write_checkpoints(
    directory: &Path,
    ours: &str,
    touched: &[u64],
    removed: &[u64],
) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let lock = open_lock(&directory.join("write.lock"))?;
    lock.lock_exclusive().map_err(|e| e.to_string())?;
    let stored = crate::settings::read_recovery(directory)?.text;
    let merged = merge_checkpoints(&stored, ours, touched, removed)?;
    crate::settings::write_recovery(directory, &merged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ax-windows-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn record(id: u64, updated: u64, screen: &str) -> Value {
        json!({"id":id,"workspace":"w","updated":updated,"screen":screen})
    }
    /// Another test starting a process can hold a copy of a released lock for a moment.
    fn released(base: &Path, index: usize) {
        for _ in 0..80 {
            let lock = open_lock(&base.join("windows").join(format!("{index}.lock"))).unwrap();
            if lock.try_lock_exclusive().is_ok() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        panic!("window {index} is still locked");
    }
    #[test]
    fn update_waits_for_other_windows_and_releases_slots_on_cancel() {
        let base=fixture("update-slots");
        let first=Slot::acquire(&base).unwrap();
        let second=Slot::acquire(&base).unwrap();
        assert!(for_update(&base,first.index()).is_err());
        drop(second);released(&base,1);
        let locks=for_update(&base,first.index()).unwrap();
        assert!(Slot::acquire(&base).is_err(),"no window may start during installation");
        drop(locks);released(&base,1);
        let next=Slot::acquire(&base).unwrap();
        assert_eq!(next.index(),1);
        drop((first,next));fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn windows_get_separate_storage_and_reuse_a_released_slot() {
        let base = fixture("slots");
        let first = Slot::acquire(&base).unwrap();
        let second = Slot::acquire(&base).unwrap();
        assert_eq!(first.directory(), base);
        assert_eq!((first.index(), second.index()), (0, 1));
        assert_ne!(first.directory(), second.directory());
        drop(first);
        assert_eq!(Slot::acquire(&base).unwrap().index(), 0);
        drop(second);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn drafts_of_a_crashed_window_are_found_and_taken_over() {
        let base = fixture("abandoned");
        let first = Slot::acquire(&base).unwrap();
        let _second = Slot::acquire(&base).unwrap();
        let third = Slot::acquire(&base).unwrap();
        let draft = |dirty: bool| json!({"version":1,"tabs":[{"dirty":dirty}]}).to_string();
        crate::settings::write_recovery(third.directory(), &draft(true)).unwrap();
        assert_eq!(abandoned_drafts(&base, first.index()), 0, "still open");
        drop(third);
        released(&base, 2);
        assert_eq!(abandoned_drafts(&base, first.index()), 1);
        assert_eq!(Slot::acquire_clean(&base).unwrap().index(), 3);
        let recovered = Slot::recover(&base).unwrap();
        assert_eq!(recovered.index(), 2);
        crate::settings::write_recovery(recovered.directory(), &draft(false)).unwrap();
        drop(recovered);
        released(&base, 2);
        assert_eq!(abandoned_drafts(&base, first.index()), 0);
        // Looking took the lock for an instant, and a program another test starts just then holds a copy of it.
        released(&base, 2);
        assert_eq!(Slot::recover(&base).unwrap().index(), 2, "any free slot otherwise");
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn an_account_in_use_by_another_window_cannot_be_changed() {
        let base = fixture("accounts");
        let mut one = AccountUses::open(&base).unwrap();
        let mut two = AccountUses::open(&base).unwrap();
        one.hold("../a").unwrap();
        two.hold("../a").unwrap();
        assert!(two.change("../a").is_err());
        one.keep(&Default::default());
        let change = two.change("../a").unwrap();
        assert!(one.hold("../a").is_err());
        one.hold("b").unwrap();
        drop(change);
        one.hold("../a").unwrap();
        drop((one, two));
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn open_argument_is_read_exactly() {
        let args = |v: &[&str]| requested_folder(v.iter().map(|s| s.to_string()));
        assert_eq!(args(&["ax", "--open", "C:\\a b"]), Some("C:\\a b".into()));
        assert_eq!(args(&["ax", "--open"]), None);
        assert_eq!(args(&["ax", "--new"]), Some(String::new()));
        assert_eq!(args(&["ax", "C:\\a"]), None);
    }
    #[test]
    fn another_windows_checkpoints_survive_a_write_and_deletions_stick() {
        let dir = fixture("merge");
        let write = |ours: Value, touched: &[u64], removed: &[u64]| {
            write_checkpoints(&dir, &ours.to_string(), touched, removed).unwrap()
        };
        write(json!([record(1, 10, "one")]), &[1], &[]);
        write(json!([record(2, 20, "two")]), &[2], &[]);
        // Window one still holds an old copy of record two; it must not overwrite the newer one.
        write(
            json!([record(1, 30, "one again"), record(2, 5, "stale")]),
            &[1],
            &[],
        );
        let read = || -> Vec<Value> {
            serde_json::from_str(&crate::settings::read_recovery(&dir).unwrap().text).unwrap()
        };
        assert_eq!(
            read(),
            vec![record(1, 30, "one again"), record(2, 20, "two")]
        );
        write(json!([record(2, 20, "two")]), &[], &[2]);
        assert_eq!(read(), vec![record(1, 30, "one again")]);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn unreadable_checkpoints_are_never_overwritten() {
        let dir = fixture("damaged");
        crate::settings::write_recovery(&dir, "{broken").unwrap_or(());
        let before = fs::read_dir(&dir).unwrap().count();
        assert!(merge_checkpoints("{broken", "[]", &[], &[]).is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), before);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn another_window_showing_a_project_is_found_only_while_open() {
        let base = std::env::temp_dir().join(format!("ax-showing-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let one = Slot::acquire(&base).unwrap();
        let two = Slot::acquire(&base).unwrap();
        one.announce(&base, r"\\?\C:\Dev\Shop", 7).unwrap();
        assert_eq!(showing(&base, two.index(), r"c:\dev\shop\").map(|w| (w.handle, w.process)), Some((7, std::process::id())));
        // Hidden windows are found newest first; a request to show one is seen once.
        assert!(last_hidden(&base).is_none());
        one.set_hidden(&base, true).unwrap();
        assert_eq!(last_hidden(&base).map(|w| w.index), Some(one.index()));
        assert!(!one.asked_to_show(&base));
        fs::write(show_request(&base, one.index()), "").unwrap();
        assert!(one.asked_to_show(&base) && !one.asked_to_show(&base));
        one.set_hidden(&base, false).unwrap();
        assert!(last_hidden(&base).is_none());
        assert!(showing(&base, one.index(), r"C:\Dev\Shop").is_none());
        one.announce(&base, "wsl://arch/home/me/Shop", 7).unwrap();
        assert!(showing(&base, two.index(), "wsl://arch/home/me/shop").is_none() && showing(&base, two.index(), "wsl://arch/home/me/Shop").is_some());
        drop(one);
        assert!(showing(&base, two.index(), "wsl://arch/home/me/Shop").is_none());
        fs::remove_dir_all(base).unwrap();
    }
}

#[cfg(test)] mod display_slot_tests {
    use super::*;
    #[test] fn replacement_takes_only_its_own_slot_after_release(){
        let base=std::env::temp_dir().join(format!("tx-display-slot-{}",crate::terminal_bridge::new_uuid().unwrap()));
        let first=Slot::acquire_index(&base,2).unwrap();
        assert!(Slot::acquire_index(&base,2).is_err());
        let other=Slot::acquire_index(&base,0).unwrap();drop(first);
        let reopened=Slot::acquire_index(&base,2).unwrap();assert_eq!(reopened.index(),2);
        assert!(Slot::acquire_index(&base,16).is_err());drop(reopened);drop(other);fs::remove_dir_all(base).unwrap();
    }
}

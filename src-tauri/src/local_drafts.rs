//! Durable drafts only; never persist runnable work. Transactions are shared by TX processes.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
#[derive(Default, Serialize, Deserialize)]
struct Store {
    drafts: Vec<Value>,
    revisions: BTreeMap<String, String>,
}
pub(super) fn hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
pub(super) fn directory(base: &Path, name: &str) -> Result<PathBuf, String> {
    let parent = base.join("local-ai");
    for p in [&parent, &parent.join(name)] {
        if fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink() || !m.is_dir()) {
            return Err("Local AI data folder is a link or not a folder.".into());
        }
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    Ok(parent.join(name))
}
pub(super) fn open_lock(path: &Path) -> Result<File, String> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink() || !m.is_file()) {
        return Err("Local AI lock is not a regular file.".into());
    }
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| e.to_string())
}
pub(super) fn atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink() || !m.is_file()) {
        return Err("Local AI record is not a regular file.".into());
    }
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", u64::from_le_bytes(random)));
    let result = (|| {
        let mut f = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(bytes)
            .and_then(|_| f.sync_all())
            .map_err(|e| e.to_string())?;
        drop(f);
        fs::rename(&tmp, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
fn transaction<T>(
    base: &Path,
    project: &str,
    write: bool,
    f: impl FnOnce(&mut Store) -> Result<T, String>,
) -> Result<T, String> {
    if project.is_empty() || project.len() > 1024 {
        return Err("Missing project identity.".into());
    }
    let folder = directory(base, "drafts")?;
    let key = hash(project);
    let lock = open_lock(&folder.join(format!("{key}.lock")))?;
    let start = Instant::now();
    loop {
        match fs2::FileExt::try_lock_exclusive(&lock) {
            Ok(()) => break,
            Err(e)
                if (e.kind() == std::io::ErrorKind::WouldBlock || e.raw_os_error() == fs2::lock_contended_error().raw_os_error())
                    && start.elapsed() < Duration::from_secs(2) =>
            {
                std::thread::sleep(Duration::from_millis(10))
            }
            Err(_) => return Err("Local AI drafts are busy in another window. Try again.".into()),
        }
    }
    let path = folder.join(format!("{key}.json"));
    let mut store = match fs::symlink_metadata(&path) {
        Ok(m) => {
            if m.file_type().is_symlink() || !m.is_file() || m.len() > 8 * 1024 * 1024 {
                return Err("Local AI drafts cannot be read safely.".into());
            }
            serde_json::from_slice::<Store>(&fs::read(&path).map_err(|e| e.to_string())?)
                .map_err(|_| "Local AI draft storage is damaged; it was not replaced.")?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Store::default(),
        Err(e) => return Err(e.to_string()),
    };
    if store.drafts.len() > 30
        || store.revisions.len() > 1000
        || store.drafts.iter().any(|j| {
            j["source"]["project"] != project
                || !matches!(j["status"].as_str(), Some("draft" | "outdated"))
        })
    {
        return Err("Local AI draft storage has unexpected records.".into());
    }
    let out = f(&mut store)?;
    if write {
        let bytes = serde_json::to_vec(&store).map_err(|e| e.to_string())?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err("Local AI draft storage is full.".into());
        }
        atomic(&path, &bytes)?;
    }
    Ok(out)
}
pub(super) fn view(base: &Path, project: &str) -> Result<Vec<Value>, String> {
    transaction(base, project, false, |s| Ok(s.drafts.clone()))
}
pub(super) fn revision(base: &Path, source: &Value) -> Result<(), String> {
    let project = source["project"].as_str().ok_or("Missing project")?;
    let id = source["id"].as_str().ok_or("Missing source id")?;
    let rev = source["revision"].as_str().unwrap_or("");
    transaction(base, project, true, |s| {
        if !s.revisions.contains_key(id) && s.revisions.len() >= 1000 {
            return Err(
                "Local draft task history is full; delete all drafts before continuing.".into(),
            );
        }
        s.revisions.insert(id.into(), rev.into());
        for j in &mut s.drafts {
            if j["source"]["id"] == id && j["source"]["revision"].as_str().unwrap_or("") != rev {
                j["status"] = "outdated".into();
            }
        }
        Ok(())
    })
}
pub(super) fn save(base: &Path, job: Value) -> Result<bool, String> {
    let project = job["source"]["project"]
        .as_str()
        .ok_or("Missing project")?
        .to_owned();
    transaction(base, &project, true, |s| {
        let id = job["source"]["id"].as_str().ok_or("Missing id")?;
        let rev = job["source"]["revision"].as_str().unwrap_or("");
        if s.revisions.get(id).map(String::as_str) != Some(rev) {
            return Ok(false);
        }
        s.drafts.retain(|old| old["id"] != job["id"]);
        s.drafts.push(job);
        if s.drafts.len() > 30 {
            s.drafts.drain(..s.drafts.len() - 30);
        }
        Ok(true)
    })
}
pub(super) fn delete(
    base: &Path,
    project: &str,
    job: Option<u64>,
    task: Option<&str>,
) -> Result<(), String> {
    transaction(base, project, true, |s| {
        s.drafts.retain(|j| {
            let same = |id: &str| {
                j["source"]["id"] == id
                    || j["source"]["taskId"] == id
                    || j["source"]["id"]
                        .as_str()
                        .is_some_and(|s| s.starts_with(&format!("{id}:")))
            };
            let remove = job.is_none_or(|id| j["id"] == id) && task.is_none_or(same);
            !remove
        });
        if job.is_none() {
            if let Some(task) = task {
                s.revisions
                    .retain(|id, _| id != task && !id.starts_with(&format!("{task}:")));
            } else {
                s.revisions.clear();
            }
        }
        Ok(())
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn stored_drafts_survive_restart_are_project_scoped_and_bounded() {
        let base = std::env::temp_dir().join(format!("tx-draft-store-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let source = json!({"project":"p","id":"task","revision":"r1"});
        revision(&base, &source).unwrap();
        for id in 1..=35 {
            assert!(save(
                &base,
                json!({"id":id,"source":source,"status":"draft","text":"exact","draft":"label"})
            )
            .unwrap());
        }
        assert_eq!(view(&base, "p").unwrap().len(), 30);
        assert!(view(&base, "other").unwrap().is_empty());
        let mut next = source.clone();
        next["revision"] = "r2".into();
        revision(&base, &next).unwrap();
        assert!(view(&base, "p")
            .unwrap()
            .iter()
            .all(|j| j["status"] == "outdated"));
        assert!(!save(&base, json!({"id":90,"source":source,"status":"draft"})).unwrap());
        delete(&base, "p", Some(35), None).unwrap();
        assert_eq!(view(&base, "p").unwrap().len(), 29);
        delete(&base, "p", None, None).unwrap();
        assert!(view(&base, "p").unwrap().is_empty());
        fs::remove_dir_all(base).unwrap();
    }
}

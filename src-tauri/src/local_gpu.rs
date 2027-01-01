//! File locks and expiring speech leases coordinate separate TX processes on one GPU.
use super::drafts;
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    fs::{self, File},
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub(super) struct Lease {
    file: PathBuf,
}
impl Drop for Lease {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.file);
    }
}
pub(super) fn reserve(base: &Path, owner: &str, busy: bool) -> Result<(), String> {
    if owner.is_empty() || owner.len() > 128 {
        return Err("Missing speech owner".into());
    }
    let folder = drafts::directory(base, "speech-leases")?;
    let file = folder.join(format!("{}.lease", drafts::hash(owner)));
    if busy {
        drafts::atomic(&file, (now() + 150).to_string().as_bytes())
    } else {
        match fs::remove_file(file) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}
pub(super) fn speaking(base: &Path) -> bool {
    let folder = base.join("local-ai/speech-leases");
    fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .take(256)
        .any(|e| {
            if e.path().extension().is_none_or(|s| s != "lease") {
                return false;
            }
            fs::symlink_metadata(e.path())
                .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink() && m.len() < 40)
                && fs::read_to_string(e.path())
                    .ok()
                    .and_then(|s| s.parse::<u64>().ok())
                    .is_some_and(|until| until > now() && until <= now() + 151)
        })
}
pub(super) fn speech(base: &Path) -> Result<Lease, String> {
    let owner = format!("transcribe-{}-{}", std::process::id(), now());
    reserve(base, &owner, true)?;
    Ok(Lease {
        file: base
            .join("local-ai/speech-leases")
            .join(format!("{}.lease", drafts::hash(&owner))),
    })
}
pub(super) fn try_gpu(base: &Path) -> Result<Option<File>, String> {
    let folder = drafts::directory(base, "locks")?;
    let file = drafts::open_lock(&folder.join("gpu.lock"))?;
    match fs2::FileExt::try_lock_exclusive(&file) {
        Ok(()) => Ok(Some(file)),
        Err(e) if (e.kind() == std::io::ErrorKind::WouldBlock || e.raw_os_error() == fs2::lock_contended_error().raw_os_error()) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
pub(super) fn wait_gpu(base: &Path, cancel: &AtomicBool) -> Result<File, String> {
    let start = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        if let Some(file) = try_gpu(base)? {
            return Ok(file);
        }
        if start.elapsed() > Duration::from_secs(185) {
            return Err("Another TX window is using the graphics card. Try again.".into());
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_handles_share_one_gpu_and_leases_expire() {
        let base = std::env::temp_dir().join(format!("tx-gpu-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let guard = try_gpu(&base).unwrap().unwrap();
        assert!(try_gpu(&base).unwrap().is_none());
        drop(guard);
        assert!(try_gpu(&base).unwrap().is_some());
        reserve(&base, "window", true).unwrap();
        assert!(speaking(&base));
        reserve(&base, "window", false).unwrap();
        assert!(!speaking(&base));
        let folder = drafts::directory(&base, "speech-leases").unwrap();
        fs::write(folder.join("expired.lease"), (now() - 1).to_string()).unwrap();
        assert!(!speaking(&base));
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn waiting_for_the_graphics_card_stops_when_cancelled() {
        let base = std::env::temp_dir().join(format!("tx-gpu-cancel-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let held = try_gpu(&base).unwrap().unwrap();
        let cancel = AtomicBool::new(true);
        let started = Instant::now();
        let err = wait_gpu(&base, &cancel).unwrap_err();
        assert!(err.contains("Cancelled"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(held);
        fs::remove_dir_all(base).unwrap();
    }
}

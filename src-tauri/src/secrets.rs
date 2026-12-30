//! Secrets the user gives to an AI. The AI gets the path of a private file, so the value is not in the conversation
//! unless the AI reads it out. It can read the file: this keeps a key out of prompts and logs, not away from the AI.
use std::{fs, io::Write, path::{Path, PathBuf}, time::{Duration, SystemTime}};

pub const MOST: usize = 64 * 1024;
const KEEP: Duration = Duration::from_secs(24 * 3600);

fn named(name: &str) -> bool { !name.is_empty() && name.len() <= 64 && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') }
/// TX's own folders have 16 hexadecimal digits. Anything else in there is not touched.
fn own(name: &str) -> bool { name.len() == 16 && name.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) }
fn private(folder: &Path) -> Result<(), String> {
    #[cfg(unix)]
    { use std::os::unix::fs::DirBuilderExt; fs::DirBuilder::new().recursive(true).mode(0o700).create(folder).map_err(|e| e.to_string()) }
    // The app data folder of a Windows user is closed to other people. Codex's own sandbox account can read it, which
    // a sandboxed Codex needs.
    #[cfg(not(unix))]
    { fs::create_dir_all(folder).map_err(|e| e.to_string()) }
}
/// Store one value and return its file. Those older than a day go.
pub fn save(folder: &Path, name: &str, value: &str) -> Result<PathBuf, String> {
    if !named(name) { return Err("Use a name such as STRIPE_KEY: letters, digits and _, not beginning with a digit.".into()); }
    if value.is_empty() || value.len() > MOST { return Err("Enter a value of up to 64 KB.".into()); }
    sweep(folder, KEEP);
    private(folder)?;
    let mut random = [0_u8; 8];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let place = folder.join(random.iter().map(|b| format!("{b:02x}")).collect::<String>());
    private(&place)?;
    let path = place.join(name);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
    let written = options.open(&path).and_then(|mut f| f.write_all(value.as_bytes()));
    if let Err(e) = written { let _ = fs::remove_dir_all(&place); return Err(e.to_string()); }
    Ok(path)
}
/// A link would lead TX to files that are not its own. It neither writes nor deletes through one.
fn linked(path: &Path) -> bool { fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) }
/// Delete what is older than `age`. Returns how many could not be deleted, or not even be looked at.
pub fn sweep(folder: &Path, age: Duration) -> usize {
    let now = SystemTime::now();
    let entries = match fs::read_dir(folder) { Ok(entries) => entries, Err(e) => return usize::from(e.kind() != std::io::ErrorKind::NotFound) };
    let (known, unknown): (Vec<_>, Vec<_>) = entries.partition(Result::is_ok);
    let unclear = known.iter().flatten().filter(|e| e.file_name().to_str().is_some_and(own) && e.file_type().is_err()).count();
    unknown.len() + unclear + known.into_iter().flatten().filter(|e| e.file_name().to_str().is_some_and(own) && e.file_type().is_ok_and(|t| t.is_dir()))
        // A clock that was set back must not keep one forever.
        .filter(|e| age.is_zero() || e.metadata().and_then(|m| m.modified()).map_or(true, |t| now.duration_since(t).map_or(true, |a| a > age)))
        .filter(|e| fs::remove_dir_all(e.path()).is_err()).count()
}
/// The secrets of one project, so that closing it leaves those of another window alone.
/// `{name, value}` stores one, `{forget: true}` deletes all of them, `{sweep: true}` those older than a day.
pub fn change(base: &Path, project: &str, given: &serde_json::Value) -> Result<serde_json::Value, String> {
    use sha2::Digest;
    let place: String = sha2::Sha256::digest(project.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    let folder = &base.join("secrets").join(place);
    if linked(&base.join("secrets")) || linked(folder) { return Err(format!("{} is a link to another folder, so TX does not use it. Remove the link.", folder.display())); }
    if given["sweep"] == true { sweep(folder, KEEP); return Ok(serde_json::json!({})); }
    if given["forget"] == true {
        return match sweep(folder, Duration::ZERO) { 0 => Ok(serde_json::json!({})), n => Err(format!("{n} secret file{} could not be deleted from {}.", if n == 1 { "" } else { "s" }, folder.display())) };
    }
    let path = save(folder, given["name"].as_str().unwrap_or(""), given["value"].as_str().unwrap_or(""))?;
    Ok(serde_json::json!({"path": path}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_secret_is_private_and_goes_after_a_day_or_on_request() {
        let folder = std::env::temp_dir().join(format!("tx-secrets-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let first = save(&folder, "STRIPE_KEY", "sk_test\n1").unwrap();
        assert!(first.ends_with("STRIPE_KEY") && fs::read_to_string(&first).unwrap() == "sk_test\n1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!((mode(&first), mode(first.parent().unwrap()), mode(&folder)), (0o600, 0o700, 0o700));
        }
        for bad in ["", "../x", "a b", "1A", "a/b", "A\n", &"A".repeat(65)] { assert!(save(&folder, bad, "x").is_err(), "{bad:?}"); }
        assert!(save(&folder, "A", "").is_err() && save(&folder, "A", &"x".repeat(MOST + 1)).is_err());
        fs::create_dir(folder.join("mine")).unwrap();
        // A young one stays when another is added.
        let second = save(&folder, "B", "2").unwrap();
        assert!(first.exists() && second.exists());
        assert_eq!(sweep(&folder, Duration::ZERO), 0);
        assert!(!first.exists() && !second.exists() && folder.join("mine").exists());
        // Each project has its own.
        let give = |project: &str| PathBuf::from(change(&folder, project, &serde_json::json!({"name": "K", "value": "v"})).unwrap()["path"].as_str().unwrap());
        let (a, b) = (give("/a"), give("/b"));
        change(&folder, "/a", &serde_json::json!({"sweep": true})).unwrap();
        assert!(a.exists());
        change(&folder, "/a", &serde_json::json!({"forget": true})).unwrap();
        assert!(!a.exists() && b.exists());
        fs::remove_dir_all(folder).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn an_old_one_goes_with_the_next() {
        let folder = std::env::temp_dir().join(format!("tx-secrets-old-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let old = save(&folder, "OLD", "1").unwrap();
        fs::File::open(old.parent().unwrap()).unwrap().set_modified(SystemTime::now() - KEEP - Duration::from_secs(60)).unwrap();
        let new = save(&folder, "NEW", "2").unwrap();
        assert!(!old.exists() && new.exists());
        fs::remove_dir_all(folder).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn what_cannot_be_looked_at_is_not_called_deleted_and_links_are_not_followed() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("tx-secrets-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let forget = |base: &Path| change(base, "/a", &serde_json::json!({"forget": true}));
        // Nothing there at all is fine.
        forget(&base).unwrap();
        let file = PathBuf::from(change(&base, "/a", &serde_json::json!({"name": "K", "value": "v"})).unwrap()["path"].as_str().unwrap());
        let folder = file.parent().unwrap().parent().unwrap().to_path_buf();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o000)).unwrap();
        let said = forget(&base);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(said.unwrap_err().contains("could not be deleted") && file.exists());
        // The same files, reached through a link.
        let elsewhere = base.join("elsewhere");
        fs::rename(&folder, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &folder).unwrap();
        assert!(forget(&base).unwrap_err().contains("is a link"));
        assert!(change(&base, "/a", &serde_json::json!({"name": "K2", "value": "v"})).is_err());
        assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 1);
        fs::remove_dir_all(base).unwrap();
    }
}

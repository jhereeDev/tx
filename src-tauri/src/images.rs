//! Pictures the user gives to an AI. The AI gets the path, so the file must be where that AI runs.
use std::{fs, path::{Path, PathBuf}, time::{Duration, SystemTime, UNIX_EPOCH}};

pub const MOST: usize = 10 * 1024 * 1024;
const KEEP: Duration = Duration::from_secs(7 * 24 * 3600);

fn kind(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { Some("png") }
    else if bytes.starts_with(b"\xff\xd8\xff") { Some("jpg") }
    else if bytes.starts_with(b"GIF8") { Some("gif") }
    else if bytes.len() > 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" { Some("webp") }
    else { None }
}
/// Store one picture under a name of TX's own, and forget those older than a week.
pub fn save(folder: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() > MOST { return Err("Pictures can be up to 10 MB.".into()); }
    let kind = kind(bytes).ok_or("Only PNG, JPEG, GIF and WebP pictures can be sent.")?;
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let now = SystemTime::now();
    for old in fs::read_dir(folder).into_iter().flatten().flatten() {
        let ours = old.file_name().to_str().is_some_and(|n| n.starts_with("tx-"));
        if ours && old.metadata().is_ok_and(|m| m.is_file() && m.modified().is_ok_and(|t| now.duration_since(t).is_ok_and(|age| age > KEEP))) { let _ = fs::remove_file(old.path()); }
    }
    let mut random = [0_u8; 4];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let path = folder.join(format!("tx-{}-{:08x}.{kind}", now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs(), u32::from_le_bytes(random)));
    use std::io::Write;
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_pictures_are_stored_and_old_ones_go() {
        let folder = std::env::temp_dir().join(format!("tx-images-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let first = save(&folder, b"\x89PNG\r\n\x1a\nrest").unwrap();
        assert!(first.extension().unwrap() == "png" && fs::read(&first).unwrap().ends_with(b"rest"));
        assert!(save(&folder, b"<svg onload=x>").is_err() && save(&folder, b"").is_err() && save(&folder, &vec![0; MOST + 1]).is_err());
        fs::write(folder.join("mine.png"), "x").unwrap();
        let old = SystemTime::now() - KEEP - Duration::from_secs(60);
        for path in [&first, &folder.join("mine.png")] { fs::File::options().write(true).open(path).unwrap().set_modified(old).unwrap(); }
        let second = save(&folder, b"GIF89a").unwrap();
        assert!(!first.exists() && second.exists() && folder.join("mine.png").exists());
        fs::remove_dir_all(folder).unwrap();
    }
}

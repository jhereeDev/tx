//! Fixed official assets only. Resume partial transfers; verify size and SHA-256 before use.
use super::{drafts, error};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Asset {
    pub id: &'static str,
    pub name: &'static str,
    pub url: &'static str,
    pub bytes: u64,
    pub max_bytes: u64,
    pub sha256: Option<&'static str>,
    pub verification: &'static str,
    pub filename: &'static str,
}
// Sources checked 2026-12-31, without downloading the programs:
// OllamaSetup.exe size and SHA-256: GitHub release v0.40.26 asset digest and
// https://github.com/ollama/ollama/releases/download/v0.40.26/sha256sum.txt
// whisper.cpp zips: GitHub release b5907 asset digests
// speech models: Hugging Face LFS oid on ggerganov/whisper.cpp
pub(super) const OLLAMA: Asset = Asset {
    id: "ollama",
    name: "Ollama for Windows",
    url: "https://github.com/ollama/ollama/releases/download/v0.40.26/OllamaSetup.exe",
    bytes: 2_109_369_192,
    max_bytes: 2_109_369_192,
    sha256: Some("c9863bd8abebee1edc956b10513ee80e553e8a9e23c23b3b2ba342e9d4ffcd66"),
    verification: "SHA-256 from the official Ollama v0.40.26 sha256sum.txt. Windows publisher signature must also name Ollama Inc. A file that does not match is never started.",
    filename: "OllamaSetup.exe",
};
pub(super) const SPEECH_CPU: Asset = Asset {
    id: "speech_cpu",
    name: "whisper.cpp b5907 (CPU)",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
    bytes: 9_168_428,
    max_bytes: 9_168_428,
    sha256: Some("ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"),
    verification: "SHA-256 from the official whisper.cpp b5907 GitHub release asset digest.",
    filename: "whisper-cpu.zip",
};
pub(super) const SPEECH_GPU: Asset = Asset {
    id: "speech_gpu",
    name: "whisper.cpp b5907 (NVIDIA)",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip",
    bytes: 735_571_214,
    max_bytes: 735_571_214,
    sha256: Some("34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039"),
    verification: "SHA-256 from the official whisper.cpp b5907 GitHub release asset digest.",
    filename: "whisper-cuda.zip",
};
pub(super) const SPEECH_MODEL: Asset = Asset {
    id: "speech_model",
    name: "Whisper large-v3-turbo q5",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    bytes: 574_041_195,
    max_bytes: 574_041_195,
    sha256: Some("394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"),
    verification: "SHA-256 from the Hugging Face LFS object id for ggml-large-v3-turbo-q5_0.bin.",
    filename: "ggml-large-v3-turbo-q5_0.bin",
};
pub(super) const SPEECH_MODEL_CPU: Asset = Asset {
    id: "speech_model_cpu",
    name: "Whisper small.en q5",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin",
    bytes: 190_098_681,
    max_bytes: 190_098_681,
    sha256: Some("bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30"),
    verification: "SHA-256 from the Hugging Face LFS object id for ggml-small.en-q5_1.bin.",
    filename: "ggml-small.en-q5_1.bin",
};
pub(super) fn allowed(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && matches!(
            url.host_str(),
            Some(
                "ollama.com"
                    | "downloads.ollama.com"
                    | "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "huggingface.co"
                    | "cdn-lfs.huggingface.co"
                    | "cdn-lfs-us-1.hf.co"
                    | "cas-bridge.xethub.hf.co"
                    | "us.aws.cdn.hf.co"
            )
        )
}
fn loopback(url: &url::Url) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.username().is_empty()
        && url.password().is_none()
}
pub(super) fn checked_hash(path: &Path, want: &str) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(error)?;
    let mut hash = Sha256::new();
    let mut bytes = [0u8; 65536];
    loop {
        let n = file.read(&mut bytes).map_err(error)?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
    }
    if format!("{:x}", hash.finalize()) != want {
        let _ = fs::remove_file(path);
        return Err("The downloaded file did not match its published checksum. It was not used and was deleted.".into());
    }
    Ok(())
}
pub(super) fn enough_space(folder: &Path, need: u64) -> Result<(), String> {
    let free = fs2::available_space(folder).map_err(error)?;
    if free < need {
        return Err("Not enough free disk space for this download. Free some space, then try again. Nothing was downloaded.".into());
    }
    Ok(())
}
pub(super) async fn until<T>(
    future: impl std::future::Future<Output = Result<T, String>>,
    cancel: &AtomicBool,
    seconds: u64,
) -> Result<T, String> {
    let mut future = Box::pin(future);
    let start = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled. Partial downloads are kept so Resume can continue.".into());
        }
        if start.elapsed() > Duration::from_secs(seconds) {
            return Err("This step took too long. Check your connection, then Resume.".into());
        }
        if let Ok(result) = tokio::time::timeout(Duration::from_millis(50), &mut future).await {
            return result;
        }
    }
}
fn client(allow_loopback: bool) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let ok = allowed(attempt.url()) || (allow_loopback && loopback(attempt.url()));
            if attempt.previous().len() < 6 && ok {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(error)
}
pub(super) fn download(
    asset: Asset,
    path: &Path,
    cancel: Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<(), String> {
    download_from(asset.url, asset, path, cancel, progress, false)
}
pub(super) fn download_from(
    url: &str,
    asset: Asset,
    path: &Path,
    cancel: Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
    allow_loopback: bool,
) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| "The download address is not valid.")?;
    if !(allowed(&parsed) || (allow_loopback && loopback(&parsed))) {
        return Err("TX only downloads from its fixed official https addresses.".into());
    }
    if let Some(parent) = path.parent() {
        enough_space(parent, asset.bytes.saturating_add(64 * 1024 * 1024))?;
    }
    let client = client(allow_loopback)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(error)?;
    runtime.block_on(until(
        transfer(&client, url, asset, path, cancel.clone(), progress),
        &cancel,
        3600,
    ))?;
    let hash = asset
        .sha256
        .ok_or("This file has no published checksum, so TX will not use it.")?;
    checked_hash(path, hash)?;
    Ok(())
}
async fn transfer(
    client: &reqwest::Client,
    url: &str,
    asset: Asset,
    path: &Path,
    cancel: Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<(), String> {
    let part = path.with_extension("part");
    for p in [&part, path] {
        if fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink() || !m.is_file()) {
            return Err("The download destination is not a regular file.".into());
        }
    }
    let mut have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if have > asset.max_bytes {
        let _ = fs::remove_file(&part);
        return Err("Partial file is too large; it was not used.".into());
    }
    let mut req = client.get(url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut response = req.send().await.map_err(|_| {
        "No internet connection, or the official download is blocked. On a company PC, ask IT."
    })?;
    if response.status().is_redirection() {
        return Err("The download tried to leave the official address. Nothing was saved.".into());
    }
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        return Err(
            "The partial download no longer matches the official file. Use Restart download."
                .into(),
        );
    }
    if !response.status().is_success() {
        return Err(format!(
            "The official download returned {}. Try later, or ask your IT team.",
            response.status()
        ));
    }
    if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
        let range = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .ok_or("Download resume did not include its byte range.")?;
        if !range.starts_with(&format!("bytes {have}-")) {
            return Err("Download resume returned the wrong byte range.".into());
        }
    } else {
        have = 0;
    }
    let total = response
        .content_length()
        .ok_or("The official server did not report the file size. No file was used.")?
        .checked_add(have)
        .ok_or("Download size overflow")?;
    if total != asset.bytes || total > asset.max_bytes {
        return Err("Official download size did not match the size TX expected. Nothing was used.".into());
    }
    let mut out = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(have == 0)
        .append(have > 0)
        .open(&part)
        .map_err(|_| "Could not write the download. Check free space and folder permissions.")?;
    progress(have, total);
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "The connection stopped. Resume keeps the part already downloaded.")?
    {
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled. Partial download kept for Resume.".into());
        }
        have += bytes.len() as u64;
        if have > total || have > asset.max_bytes {
            drop(out);
            let _ = fs::remove_file(&part);
            return Err("Download exceeds its reported size.".into());
        }
        out.write_all(&bytes).map_err(|_| {
            "No space left, or this folder is blocked. Free space and Resume; on a company PC ask IT."
        })?;
        progress(have, total);
    }
    if have != total {
        return Err("Download is incomplete. Resume to finish it.".into());
    }
    out.sync_all().map_err(error)?;
    drop(out);
    fs::rename(part, path).map_err(error)?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    fn fake_asset(bytes: u64, hash: &'static str) -> Asset {
        Asset {
            id: "fake",
            name: "fake",
            url: "http://127.0.0.1/fake",
            bytes,
            max_bytes: bytes,
            sha256: Some(hash),
            verification: "test",
            filename: "fake.bin",
        }
    }
    fn serve(body: &'static [u8], extra: &'static str) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut b = [0u8; 2048];
            let _ = s.read(&mut b);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n",
                body.len()
            );
            s.write_all(header.as_bytes()).unwrap();
            s.write_all(body).unwrap();
        });
        (url, handle)
    }
    #[test]
    fn every_runnable_asset_has_a_pinned_sha256_and_exact_size() {
        for asset in [OLLAMA, SPEECH_CPU, SPEECH_GPU, SPEECH_MODEL, SPEECH_MODEL_CPU] {
            let hash = asset.sha256.expect(asset.id);
            assert_eq!(hash.len(), 64, "{}", asset.id);
            assert!(hash.bytes().all(|b| b.is_ascii_hexdigit()), "{}", asset.id);
            assert!(asset.bytes > 0, "{}", asset.id);
            assert_eq!(asset.max_bytes, asset.bytes, "{}", asset.id);
            assert!(allowed(&url::Url::parse(asset.url).unwrap()), "{}", asset.url);
        }
        assert_eq!(OLLAMA.bytes, 2_109_369_192);
        assert_eq!(
            OLLAMA.sha256,
            Some("c9863bd8abebee1edc956b10513ee80e553e8a9e23c23b3b2ba342e9d4ffcd66")
        );
        assert_eq!(
            OLLAMA.url,
            "https://github.com/ollama/ollama/releases/download/v0.40.26/OllamaSetup.exe"
        );
        assert_eq!(SPEECH_CPU.bytes, 9_168_428);
        assert_eq!(SPEECH_GPU.bytes, 735_571_214);
        assert_eq!(SPEECH_MODEL.bytes, 574_041_195);
        assert_eq!(SPEECH_MODEL_CPU.bytes, 190_098_681);
        assert_eq!(
            SPEECH_MODEL_CPU.sha256,
            Some("bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30")
        );
    }
    #[test]
    fn untrusted_download_addresses_are_never_followed() {
        for u in [
            "http://ollama.com/file",
            "https://evil.example/file",
            "https://ollama.com@evil.example/file",
            "https://github.com:444/a",
        ] {
            assert!(!allowed(&url::Url::parse(u).unwrap()));
        }
        assert!(allowed(&url::Url::parse(OLLAMA.url).unwrap()));
        assert!(download_from(
            "https://evil.example/file",
            SPEECH_CPU,
            Path::new("nope"),
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            false
        )
        .unwrap_err()
        .contains("official"));
    }
    #[test]
    fn fake_download_resumes_and_checks_hash() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut b = [0u8; 2048];
            let n = s.read(&mut b).unwrap();
            assert!(String::from_utf8_lossy(&b[..n])
                .to_lowercase()
                .contains("range: bytes=3-"));
            s.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 3-5/6\r\nConnection: close\r\n\r\ndef").unwrap();
        });
        let base = std::env::temp_dir().join(format!("tx-fake-download-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let path = base.join("fake.bin");
        fs::write(path.with_extension("part"), b"abc").unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let client = client(true).unwrap();
        runtime
            .block_on(transfer(
                &client,
                &url,
                fake_asset(6, "unused"),
                &path,
                Arc::new(AtomicBool::new(false)),
                &|_, _| {},
            ))
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"abcdef");
        checked_hash(&path, &drafts::hash("abcdef")).unwrap();
        fs::write(&path, b"abcdef").unwrap();
        assert!(checked_hash(&path, &drafts::hash("wrong")).is_err());
        assert!(!path.exists());
        server.join().unwrap();
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn wrong_checksum_deletes_the_file_and_is_never_kept() {
        let hash: &'static str = Box::leak(drafts::hash("abcdef").into_boxed_str());
        let (url, server) = serve(b"abcdef", "");
        let base = std::env::temp_dir().join(format!("tx-bad-hash-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let path = base.join("fake.bin");
        let bad: &'static str = Box::leak(drafts::hash("nope!!").into_boxed_str());
        let err = download_from(
            &url,
            fake_asset(6, bad),
            &path,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            true,
        )
        .unwrap_err();
        assert!(err.contains("checksum"));
        assert!(!path.exists());
        server.join().unwrap();
        let _ = hash;
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn redirect_to_another_host_is_refused() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut b = [0u8; 2048];
            let _ = s.read(&mut b);
            s.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://evil.example/file\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let base = std::env::temp_dir().join(format!("tx-redir-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let path = base.join("fake.bin");
        let err = download_from(
            &url,
            fake_asset(6, "00"),
            &path,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            true,
        )
        .unwrap_err();
        assert!(err.contains("official") || err.contains("leave") || err.contains("returned"));
        assert!(!path.exists());
        server.join().unwrap();
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn interrupted_download_keeps_the_partial_file() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut b = [0u8; 2048];
            let _ = s.read(&mut b);
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nabc").unwrap();
        });
        let base = std::env::temp_dir().join(format!("tx-cut-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let path = base.join("fake.bin");
        let err = download_from(
            &url,
            fake_asset(6, "00"),
            &path,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            true,
        )
        .unwrap_err();
        assert!(err.contains("incomplete") || err.contains("stopped") || err.contains("Resume"));
        assert!(!path.exists());
        assert!(path.with_extension("part").is_file());
        server.join().unwrap();
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn full_disk_refuses_before_download() {
        let err = enough_space(&std::env::temp_dir(), u64::MAX).unwrap_err();
        assert!(err.contains("free disk"));
    }
    #[test]
    fn size_mismatch_writes_nothing() {
        let (url, server) = serve(b"abcdef", "");
        let base = std::env::temp_dir().join(format!("tx-size-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        let path = base.join("fake.bin");
        let err = download_from(
            &url,
            fake_asset(7, "00"),
            &path,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            true,
        )
        .unwrap_err();
        assert!(err.contains("size"));
        assert!(!path.exists());
        server.join().unwrap();
        fs::remove_dir_all(base).unwrap();
    }
}

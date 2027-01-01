//! User-clicked local onboarding. No install/download/removal is triggered by observation.
use super::{drafts, error, gpu, setup as read_setup, stays_here, Setup, HOST};
#[path = "local_download.rs"]
mod download;
use download::{Asset, OLLAMA, SPEECH_CPU, SPEECH_GPU, SPEECH_MODEL, SPEECH_MODEL_CPU};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::Duration,
};
const MODEL: &str = "qwen3.5:4b";
// Official registry digest for library/qwen3.5:4b, header ollama-content-digest
// and SHA-256 of the manifest from https://registry.ollama.ai/v2/library/qwen3.5/manifests/4b
// checked 2026-12-31. The public library page shows the same short id d8b0f5e9760c.
const MODEL_DIGEST: &str = "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04";
const MODEL_BYTES: u64 = 3_324_173_934; // config + layers from https://registry.ollama.ai/v2/library/qwen3.5/manifests/4b on 2026-12-31
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    windows: bool,
    memory: u64,
    free: u64,
    gpu: u64,
    nvidia: bool,
    recommended: bool,
    reasons: Vec<String>,
    warnings: Vec<String>,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    machine: Machine,
    installed: bool,
    running: bool,
    model_bytes: u64,
    model_digest: String,
    speech: bool,
    speech_program: bool,
    speech_model: bool,
    model_location: String,
    install_location: String,
    download_location: String,
    tested: bool,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    bytes: u64,
    total: u64,
    message: String,
}
struct Session {
    id: String,
    cancel: Arc<AtomicBool>,
    busy: bool,
    snapshot: Snapshot,
    progress: Progress,
    error: String,
    step: String,
    skip_speech: bool,
    removal: Option<(String, String, u64)>,
}
static SESSIONS: OnceLock<Mutex<HashMap<PathBuf, Session>>> = OnceLock::new();
fn sessions() -> &'static Mutex<HashMap<PathBuf, Session>> {
    SESSIONS.get_or_init(Default::default)
}
fn random() -> Result<String, String> {
    let mut b = [0; 16];
    getrandom::fill(&mut b).map_err(error)?;
    Ok(b.iter().map(|n| format!("{n:02x}")).collect())
}
fn model(tags: &Value) -> Option<&Value> {
    tags["models"]
        .as_array()?
        .iter()
        .find(|m| m["name"] == MODEL && stays_here(m))
}
fn next(s: &Session) -> &str {
    let v = &s.snapshot;
    if !v.machine.recommended {
        return "not_recommended";
    }
    if !v.installed {
        return "install";
    }
    if !v.running {
        return "start";
    }
    if !model_ready(v) {
        return "model";
    }
    if !s.skip_speech && !v.speech {
        if !v.speech_program {
            return "speech_program";
        }
        if !v.speech_model {
            return "speech_model";
        }
    }
    if !v.tested {
        return "test";
    }
    "done"
}
fn offer(s: &Session) -> Value {
    let step = next(s);
    let asset = match step {
        "install" => Some(OLLAMA),
        "speech_program" => Some(if s.snapshot.machine.nvidia {
            SPEECH_GPU
        } else {
            SPEECH_CPU
        }),
        "speech_model" => Some(speech_model_asset(s.snapshot.machine.nvidia)),
        _ => None,
    };
    let download=asset.map(|a|json!({"name":a.name,"source":a.url,"bytes":a.bytes,"sizeNote":"Exact size TX will accept. A different size is refused.","where":s.snapshot.download_location,"verification":a.verification})).or_else(||(step=="model").then(||json!({"name":MODEL,"source":"https://ollama.com/library/qwen3.5:4b","bytes":MODEL_BYTES,"sizeNote":"Exact size of the official qwen3.5:4b layers. Ollama downloads them; TX then checks the model digest.","where":s.snapshot.model_location,"verification":"After the pull, TX requires digest d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04 from registry.ollama.ai for qwen3.5:4b."})));
    json!({"id":s.id,"busy":s.busy,"step":step,"activeStep":s.step,"snapshot":s.snapshot,"progress":s.progress,"error":s.error,"download":download,"plan":plan(s),"canRemove":s.snapshot.model_bytes>0,"skipSpeech":s.skip_speech})
}
fn speech_model_asset(nvidia: bool) -> Asset {
    if nvidia { SPEECH_MODEL } else { SPEECH_MODEL_CPU }
}
fn digest_ok(digest: &str) -> bool {
    digest.trim_start_matches("sha256:") == MODEL_DIGEST
}
fn model_ready(v: &Snapshot) -> bool {
    v.model_bytes > 0 && digest_ok(&v.model_digest)
}
fn plan(s: &Session) -> Vec<Value> {
    let mut items = Vec::new();
    let v = &s.snapshot;
    if !v.installed {
        items.push(json!({"step":"install","name":OLLAMA.name,"source":OLLAMA.url,"bytes":OLLAMA.bytes,"where":v.download_location,"install":v.install_location,"verification":OLLAMA.verification}));
    }
    if !model_ready(v) {
        items.push(json!({"step":"model","name":MODEL,"source":"https://ollama.com/library/qwen3.5:4b","bytes":MODEL_BYTES,"where":v.model_location,"verification":"Digest checked after Ollama finishes."}));
    }
    if !s.skip_speech && !v.speech {
        if !v.speech_program {
            let a = if v.machine.nvidia { SPEECH_GPU } else { SPEECH_CPU };
            items.push(json!({"step":"speech_program","name":a.name,"source":a.url,"bytes":a.bytes,"where":v.download_location,"verification":a.verification}));
        }
        if !v.speech_model {
            let a = speech_model_asset(v.machine.nvidia);
            items.push(json!({"step":"speech_model","name":a.name,"source":a.url,"bytes":a.bytes,"where":v.download_location,"verification":a.verification}));
        }
    }
    items
}
trait Host: Send + Sync {
    fn inspect(&self, base: &Path) -> Result<Snapshot, String>;
    fn fetch(
        &self,
        asset: Asset,
        path: &Path,
        cancel: Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<(), String>;
    fn install(&self, path: &Path, cancel: Arc<AtomicBool>) -> Result<(), String>;
    fn start(&self, cancel: Arc<AtomicBool>) -> Result<(), String>;
    fn extract(&self, archive: &Path, folder: &Path, cancel: Arc<AtomicBool>)
        -> Result<(), String>;
    fn pull(&self, cancel: Arc<AtomicBool>, progress: &dyn Fn(u64, u64)) -> Result<(), String>;
    fn test(&self, base: &Path, cancel: Arc<AtomicBool>) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}
struct Native;
fn folder(base: &Path) -> Result<PathBuf, String> {
    drafts::directory(base, "setup")
}
fn binary() -> Option<PathBuf> {
    [
        std::env::var_os("LOCALAPPDATA")
            .map(|p| PathBuf::from(p).join("Programs/Ollama/ollama.exe")),
        std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Ollama/ollama.exe")),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.is_file())
}
fn shell() -> Result<PathBuf, String> {
    Ok(PathBuf::from(
        std::env::var_os("SystemRoot").ok_or("Set up local AI is available on Windows.")?,
    )
    .join("System32/WindowsPowerShell/v1.0/powershell.exe"))
}
fn process(
    program: PathBuf,
    args: Vec<String>,
    env: HashMap<String, String>,
    cancel: Arc<AtomicBool>,
    seconds: u64,
) -> Result<crate::agent_process::ProcessResult, String> {
    let mut environment = crate::agent_cli::runtime_environment();
    environment.extend(env);
    crate::agent_process::run(crate::agent_process::Request{program,args,cwd:std::env::temp_dir(),env:environment,remove_env:vec![],stdin:String::new(),timeout_seconds:seconds},cancel).map_err(|_|"Windows could not run this step. A company PC may require IT approval; TX did not elevate permissions.".into())
}
fn powershell(
    script: &str,
    env: HashMap<String, String>,
    cancel: Arc<AtomicBool>,
    seconds: u64,
) -> Result<String, String> {
    let r = process(
        shell()?,
        ["-NoProfile", "-NonInteractive", "-Command", script]
            .map(str::to_owned)
            .to_vec(),
        env,
        cancel,
        seconds,
    )?;
    if r.cancelled {
        return Err("Cancelled. Files already installed may remain.".into());
    }
    if r.exit_code != 0 {
        return Err("Windows blocked this step, or a required runtime is missing. Check free space and ask IT on a company PC. TX did not request administrator rights.".into());
    }
    Ok(r.stdout)
}
fn local_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(error)
}
fn tags() -> Option<Value> {
    local_client()
        .ok()?
        .get(format!("{HOST}/api/tags"))
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .ok()
}
fn configured(base: &Path) -> Setup {
    read_setup(&base.join("local-ai")).unwrap_or_default()
}
fn speech_dir(base: &Path, nvidia: bool) -> Result<PathBuf, String> {
    Ok(folder(base)?.join(if nvidia {
        "speech-b5907-cuda"
    } else {
        "speech-b5907-cpu"
    }))
}
fn whisper_at(folder: &Path) -> Option<PathBuf> {
    [
        folder.join("Release/whisper-cli.exe"),
        folder.join("whisper-cli.exe"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}
impl Host for Native {
    fn inspect(&self, base: &Path) -> Result<Snapshot, String> {
        let downloads = folder(base)?;
        let mut m = Machine {
            windows: cfg!(windows) && cfg!(target_arch = "x86_64"),
            free: fs2::available_space(&downloads).map_err(error)?,
            ..Default::default()
        };
        if m.windows {
            // The first PowerShell of a slow or busy PC alone can take more than 15 seconds.
            let text=powershell("$ErrorActionPreference='Stop'; @{memory=[uint64](Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory;build=[int](Get-CimInstance Win32_OperatingSystem).BuildNumber}|ConvertTo-Json -Compress",HashMap::new(),Arc::new(AtomicBool::new(false)),60)?;
            let pc: Value = serde_json::from_str(text.trim())
                .map_err(|_| "Could not check this PC's memory.")?;
            m.memory = pc["memory"].as_u64().unwrap_or(0);
            if pc["build"].as_u64().unwrap_or(0) < 19045 {
                m.windows = false;
            }
            let candidates = [
                std::env::var_os("SystemRoot")
                    .map(|p| PathBuf::from(p).join("System32/nvidia-smi.exe")),
                std::env::var_os("ProgramFiles")
                    .map(|p| PathBuf::from(p).join("NVIDIA Corporation/NVSMI/nvidia-smi.exe")),
            ];
            if let Some(smi) = candidates.into_iter().flatten().find(|p| p.is_file()) {
                if let Ok(r) = process(
                    smi,
                    vec![
                        "--query-gpu=memory.total".into(),
                        "--format=csv,noheader,nounits".into(),
                    ],
                    HashMap::new(),
                    Arc::new(AtomicBool::new(false)),
                    10,
                ) {
                    if r.exit_code == 0 {
                        m.gpu = r
                            .stdout
                            .lines()
                            .filter_map(|l| l.trim().parse::<u64>().ok())
                            .max()
                            .unwrap_or(0)
                            * 1024
                            * 1024;
                        m.nvidia = m.gpu > 0;
                    }
                }
            }
        }
        let model_location = std::env::var_os("OLLAMA_MODELS")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".ollama/models"))
            })
            .unwrap_or_default();
        let install = std::env::var_os("LOCALAPPDATA")
            .map(|p| PathBuf::from(p).join("Programs/Ollama"))
            .unwrap_or_default();
        for root in [&model_location, &install] {
            let mut existing = root.as_path();
            while !existing.exists() {
                let Some(parent) = existing.parent() else {
                    break;
                };
                existing = parent;
            }
            if let Ok(free) = fs2::available_space(existing) {
                m.free = m.free.min(free);
            }
        }
        if !m.windows {
            m.reasons
                .push("This setup needs 64-bit Windows 10 22H2 or newer.".into());
        }
        if m.memory < 8 * 1024 * 1024 * 1024 {
            m.reasons.push("This PC has less than 8 GB of memory, so local AI is not set up here.".into());
        } else if m.memory < 16 * 1024 * 1024 * 1024 {
            m.warnings.push("16 GB of memory is more comfortable. Setup can still continue.".into());
        }
        if m.free < 12 * 1024 * 1024 * 1024 {
            m.reasons.push("Not enough free space for a new setup: allow 12 GB across the download, install and model drives.".into());
        }
        if m.gpu < 6 * 1024 * 1024 * 1024 {
            m.warnings.push("No graphics card with 6 GB was detected. Local AI can still run on the processor, more slowly. Speech will use the smaller model.".into());
        }
        m.recommended = m.reasons.is_empty();
        let tags = tags();
        let found = tags.as_ref().and_then(model);
        let setup = configured(base);
        let speech_program = Path::new(&setup.whisper).is_file()
            || whisper_at(&speech_dir(base, m.nvidia)?).is_some();
        let speech_asset = speech_model_asset(m.nvidia);
        let speech_model =
            Path::new(&setup.speech).is_file() || downloads.join(speech_asset.filename).is_file();
        let digest = found
            .and_then(|m| m["digest"].as_str())
            .unwrap_or("")
            .to_owned();
        let tested = fs::read_to_string(downloads.join("self-test.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .is_some_and(|v| {
                digest_ok(&digest)
                    && v["modelDigest"] == digest
                    && v["speech"]
                        == json!(
                            Path::new(&setup.whisper).is_file()
                                && Path::new(&setup.speech).is_file()
                        )
            });
        Ok(Snapshot{machine:m,installed:binary().is_some()||tags.is_some(),running:tags.is_some(),model_bytes:found.and_then(|m|m["size"].as_u64()).unwrap_or(0),model_digest:digest,speech:Path::new(&setup.whisper).is_file()&&Path::new(&setup.speech).is_file(),speech_program,speech_model,model_location:format!("{} (Ollama's configured model folder; a separately started server may use OLLAMA_MODELS)",model_location.display()),install_location:install.display().to_string(),download_location:downloads.display().to_string(),tested})
    }
    fn fetch(
        &self,
        asset: Asset,
        path: &Path,
        cancel: Arc<AtomicBool>,
        progress: &dyn Fn(u64, u64),
    ) -> Result<(), String> {
        if path.is_file() {
            if let Some(hash) = asset.sha256 {
                if download::checked_hash(path, hash).is_err() {
                    let _ = fs::remove_file(path);
                }
            }
        }
        if !path.is_file() {
            download::download(asset, path, cancel, progress)?;
        }
        let hash = asset.sha256.ok_or("This file has no published checksum, so TX will not start it.")?;
        download::checked_hash(path, hash)?;
        if fs::metadata(path).map(|m| m.len()).unwrap_or(0) != asset.bytes {
            let _ = fs::remove_file(path);
            return Err("The downloaded file size did not match. It was not started.".into());
        }
        Ok(())
    }
    fn install(&self, path: &Path, cancel: Arc<AtomicBool>) -> Result<(), String> {
        if binary().is_some() {
            return Ok(());
        }
        let env = HashMap::from([(
            "TX_LOCAL_INSTALLER".into(),
            path.to_string_lossy().into_owned(),
        )]);
        powershell("$ErrorActionPreference='Stop'; $s=Get-AuthenticodeSignature -LiteralPath $env:TX_LOCAL_INSTALLER; if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false) -ne 'Ollama Inc.'){throw 'Publisher signature did not match Ollama Inc.'}",env,cancel.clone(),30)?;
        let r = process(
            path.into(),
            vec![
                "/SP-".into(),
                "/VERYSILENT".into(),
                "/SUPPRESSMSGBOXES".into(),
                "/NORESTART".into(),
                "/CURRENTUSER".into(),
            ],
            HashMap::new(),
            cancel,
            900,
        )?;
        if r.cancelled {
            return Err("Cancelled. Already-installed files may remain.".into());
        }
        if ![0, 3010].contains(&r.exit_code) || binary().is_none() {
            return Err("Ollama installation did not finish. Check disk space, or ask IT if this company PC blocks installation. TX did not request administrator rights.".into());
        }
        Ok(())
    }
    fn start(&self, cancel: Arc<AtomicBool>) -> Result<(), String> {
        if tags().is_some() {
            return Ok(());
        }
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        let mut cmd = std::process::Command::new(
            binary().ok_or("Start your installed Ollama from the Start menu, then Check again.")?,
        );
        cmd.arg("serve")
            .env("OLLAMA_HOST", "127.0.0.1:11434")
            .env("OLLAMA_NO_CLOUD", "1")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|_| "Windows could not start Ollama. Open it from the Start menu.")?;
        for _ in 0..20 {
            if cancel.load(Ordering::SeqCst) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Cancelled".into());
            }
            if tags().is_some() {
                return Ok(());
            }
            if child.try_wait().map_err(error)?.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        let _ = child.kill();
        let _ = child.wait();
        Err("Ollama did not start. Open it from the Start menu, then Check again.".into())
    }
    fn extract(
        &self,
        archive: &Path,
        destination: &Path,
        cancel: Arc<AtomicBool>,
    ) -> Result<(), String> {
        if fs::symlink_metadata(destination).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err("Speech destination is a link; it was not used.".into());
        }
        let env = HashMap::from([
            (
                "TX_LOCAL_ZIP".into(),
                archive.to_string_lossy().into_owned(),
            ),
            (
                "TX_LOCAL_SPEECH".into(),
                destination.to_string_lossy().into_owned(),
            ),
        ]);
        powershell(EXTRACT, env, cancel, 120)?;
        if whisper_at(destination).is_none() {
            return Err(
                "The checked speech archive did not contain whisper-cli.exe where TX expected it."
                    .into(),
            );
        }
        Ok(())
    }
    fn pull(&self, cancel: Arc<AtomicBool>, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(error)?;
        runtime.block_on(download::until(pull_from(HOST, progress), &cancel, 3600))
    }
    fn test(&self, base: &Path, cancel: Arc<AtomicBool>) -> Result<(), String> {
        let _gpu = gpu::wait_gpu(base, &cancel)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(error)?;
        runtime.block_on(download::until(test_from(HOST), &cancel, 180))?;
        let setup = configured(base);
        if Path::new(&setup.whisper).is_file() && Path::new(&setup.speech).is_file() {
            let r = process(
                PathBuf::from(&setup.whisper),
                vec!["-h".into()],
                HashMap::new(),
                cancel,
                15,
            )?;
            if r.exit_code != 0 {
                return Err("Speech could not start. The Microsoft Visual C++ x64 runtime or a GPU driver may be missing; ask IT if this PC restricts installation. Microphone recording has not been tested.".into());
            }
        }
        Ok(())
    }
    fn delete(&self) -> Result<(), String> {
        local_client()?
            .delete(format!("{HOST}/api/delete"))
            .json(&json!({"model":MODEL}))
            .send()
            .map_err(|_| "Ollama stopped. No removal was confirmed.")?
            .error_for_status()
            .map_err(|_| "Ollama could not remove the model. It may be in use.")?;
        Ok(())
    }
}
const EXTRACT: &str = r#"$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $root=[IO.Path]::GetFullPath($env:TX_LOCAL_SPEECH).TrimEnd('\')+'\'; [IO.Directory]::CreateDirectory($root)|Out-Null; $zip=[IO.Compression.ZipFile]::OpenRead($env:TX_LOCAL_ZIP); try { if($zip.Entries.Count -gt 2048){throw 'Too many files'}; [long]$total=0; foreach($entry in $zip.Entries){$total+=$entry.Length;if($total -gt 4000000000){throw 'Too much unpacked data'};$target=[IO.Path]::GetFullPath([IO.Path]::Combine($root,$entry.FullName));if(-not $target.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) -or (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000){throw 'Unsafe archive path'};$parent=[IO.Path]::GetDirectoryName($target);$check=$parent;while($check.Length -ge $root.TrimEnd('\').Length){if([IO.Directory]::Exists($check) -and (([IO.File]::GetAttributes($check) -band [IO.FileAttributes]::ReparsePoint) -ne 0)){throw 'Linked directory'};$next=[IO.Path]::GetDirectoryName($check);if($next -eq $check){break};$check=$next};[IO.Directory]::CreateDirectory($parent)|Out-Null;if($entry.Name -eq ''){continue};if([IO.File]::Exists($target) -and (([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0)){throw 'Linked file'};$input=$entry.Open();try{$output=[IO.File]::Open($target,[IO.FileMode]::Create,[IO.FileAccess]::Write);try{$input.CopyTo($output)}finally{$output.Dispose()}}finally{$input.Dispose()}}} finally {$zip.Dispose()}"#;
async fn pull_from(host: &str, progress: &dyn Fn(u64, u64)) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(error)?;
    let mut reply=client.post(format!("{host}/api/pull")).json(&json!({"model":MODEL,"stream":true,"insecure":false})).send().await.map_err(|_|"Ollama is not running. Start it, then Resume.")?.error_for_status().map_err(|_|"Ollama could not download this model. Check your internet connection or company policy.")?;
    let mut pending = Vec::new();
    let mut success = false;
    while let Some(bytes) = reply
        .chunk()
        .await
        .map_err(|_| "Download stopped. Resume reuses the layers already downloaded.")?
    {
        pending.extend_from_slice(&bytes);
        if pending.len() > 65536 {
            return Err("Ollama returned an oversized progress message.".into());
        }
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line = pending.drain(..=end).collect::<Vec<_>>();
            let v: Value = serde_json::from_slice(&line)
                .map_err(|_| "Ollama returned unreadable progress.")?;
            if v.get("error").is_some() {
                return Err("Ollama could not download the model. Check free space, internet access and company restrictions, then Resume.".into());
            }
            progress(
                v["completed"].as_u64().unwrap_or(0),
                v["total"].as_u64().unwrap_or(0),
            );
            success |= v["status"] == "success";
        }
    }
    if !pending.iter().all(u8::is_ascii_whitespace) {
        let v: Value =
            serde_json::from_slice(&pending).map_err(|_| "Ollama returned incomplete progress")?;
        success |= v["status"] == "success";
    }
    if !success {
        return Err("The model download did not finish. Resume to continue.".into());
    }
    let tags: Value = client
        .get(format!("{host}/api/tags"))
        .send()
        .await
        .map_err(error)?
        .json()
        .await
        .map_err(error)?;
    let found = model(&tags).ok_or(
        "The downloaded model is missing or points to a cloud service. TX will not use it.",
    )?;
    if !digest_ok(found["digest"].as_str().unwrap_or("")) {
        return Err("The downloaded model digest did not match the official qwen3.5:4b digest. TX will not use it.".into());
    }
    Ok(())
}
async fn test_from(host: &str) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .build()
        .map_err(error)?;
    let tags: Value = client
        .get(format!("{host}/api/tags"))
        .send()
        .await
        .map_err(error)?
        .json()
        .await
        .map_err(error)?;
    let found = model(&tags).ok_or(
        "The installed local model is missing; a cloud model cannot run this test.",
    )?;
    if !digest_ok(found["digest"].as_str().unwrap_or("")) {
        return Err(
            "The installed model digest did not match the official qwen3.5:4b digest. TX will not use it.".into(),
        );
    }
    let reply:Value=client.post(format!("{host}/api/chat")).json(&json!({"model":MODEL,"stream":false,"think":false,"keep_alive":0,"options":{"temperature":0,"num_predict":32,"num_ctx":8192},"messages":[{"role":"user","content":"Reply with only TX_LOCAL_OK and nothing else."}]})).send().await.map_err(|_|"The local self-test did not answer. Try again after closing other GPU applications.")?.error_for_status().map_err(error)?.json().await.map_err(error)?;
    if reply["message"]["content"].as_str().unwrap_or("").trim() != "TX_LOCAL_OK" {
        return Err(
            "The model answered, but did not pass the short self-test. No task role was enabled."
                .into(),
        );
    }
    Ok(())
}
fn configure_speech(base: &Path, snapshot: &Snapshot) -> Result<(), String> {
    let mut setup = read_setup(&base.join("local-ai"))?;
    let program = whisper_at(&speech_dir(base, snapshot.machine.nvidia)?);
    let model = folder(base)?.join(speech_model_asset(snapshot.machine.nvidia).filename);
    if setup.whisper.is_empty() || !Path::new(&setup.whisper).is_file() {
        if let Some(program) = program {
            setup.whisper = program.to_string_lossy().into_owned();
        }
    }
    if setup.speech.is_empty() || !Path::new(&setup.speech).is_file() {
        if model.is_file() {
            download::checked_hash(&model, speech_model_asset(snapshot.machine.nvidia).sha256.unwrap())?;
            setup.speech = model.to_string_lossy().into_owned();
        }
    }
    drafts::atomic(
        &base.join("local-ai/setup.json"),
        &serde_json::to_vec_pretty(&setup).map_err(error)?,
    )
}
fn execute(
    host: &impl Host,
    base: &Path,
    step: &str,
    confirmed: bool,
    cancel: Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
) -> Result<(), String> {
    if !confirmed {
        return Err(
            "Click the named step to allow it. Nothing was downloaded or installed.".into(),
        );
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("Cancelled".into());
    }
    let snapshot = host.inspect(base)?;
    if !snapshot.machine.recommended {
        return Err(snapshot.machine.reasons.join(" "));
    }
    let directory = folder(base)?;
    match step {
        "install" => {
            if !snapshot.installed {
                let path = directory.join(OLLAMA.filename);
                host.fetch(OLLAMA, &path, cancel.clone(), progress)?;
                if cancel.load(Ordering::SeqCst) {
                    return Err("Cancelled".into());
                }
                host.install(&path, cancel)?;
            }
        }
        "start" => host.start(cancel)?,
        "model" => {
            if !model_ready(&snapshot) {
                host.pull(cancel.clone(), progress)?;
            }
            if cancel.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            let after = host.inspect(base)?;
            if !model_ready(&after) {
                return Err(
                    "The model digest did not match the official qwen3.5:4b digest. TX will not use it.".into(),
                );
            }
            fs::create_dir_all(base.join("local-ai")).map_err(error)?;
            let mut setup = read_setup(&base.join("local-ai"))?;
            setup.model = MODEL.into();
            drafts::atomic(
                &base.join("local-ai/setup.json"),
                &serde_json::to_vec_pretty(&setup).map_err(error)?,
            )?;
        }
        "speech_program" => {
            let asset = if snapshot.machine.nvidia {
                SPEECH_GPU
            } else {
                SPEECH_CPU
            };
            let path = directory.join(asset.filename);
            host.fetch(asset, &path, cancel.clone(), progress)?;
            if cancel.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            let destination = speech_dir(base, snapshot.machine.nvidia)?;
            fs::create_dir_all(&destination).map_err(error)?;
            if let Err(e) = host.extract(&path, &destination, cancel.clone()) {
                let _ = fs::remove_dir_all(&destination);
                return Err(e);
            }
            if cancel.load(Ordering::SeqCst) {
                let _ = fs::remove_dir_all(&destination);
                return Err("Cancelled".into());
            }
            drafts::atomic(&destination.join("complete.json"), b"true")?;
            configure_speech(base, &snapshot)?;
        }
        "speech_model" => {
            let asset = speech_model_asset(snapshot.machine.nvidia);
            host.fetch(
                asset,
                &directory.join(asset.filename),
                cancel.clone(),
                progress,
            )?;
            if cancel.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            configure_speech(base, &snapshot)?;
        }
        "test" => {
            host.test(base, cancel.clone())?;
            if cancel.load(Ordering::SeqCst) {
                return Err("Cancelled".into());
            }
            let after = host.inspect(base)?;
            if !model_ready(&after) {
                return Err("The model digest did not match before the self-test could be saved.".into());
            }
            drafts::atomic(
                &directory.join("self-test.json"),
                &serde_json::to_vec(
                    &json!({"modelDigest":after.model_digest,"speech":after.speech}),
                )
                .map_err(error)?,
            )?;
        }
        _ => return Err("Unknown local setup step.".into()),
    }
    Ok(())
}

fn scrub_incomplete(base: &Path) -> Result<(), String> {
    for nvidia in [false, true] {
        let dest = speech_dir(base, nvidia)?;
        if dest.exists() && !dest.join("complete.json").is_file() {
            fs::remove_dir_all(&dest).map_err(error)?;
        }
    }
    Ok(())
}
fn execute_all(
    host: &impl Host,
    base: &Path,
    confirmed: bool,
    cancel: Arc<AtomicBool>,
    progress: &dyn Fn(u64, u64),
    skip_speech: bool,
) -> Result<(), String> {
    if !confirmed {
        return Err("Click Yes to allow the downloads and installation. Nothing was downloaded or installed.".into());
    }
    for _ in 0..8 {
        if cancel.load(Ordering::SeqCst) {
            return Err("Cancelled".into());
        }
        let snapshot = host.inspect(base)?;
        let session = Session {
            id: String::new(),
            cancel: cancel.clone(),
            busy: true,
            snapshot,
            progress: Progress::default(),
            error: String::new(),
            step: String::new(),
            skip_speech,
            removal: None,
        };
        let step = next(&session);
        if matches!(step, "done" | "not_recommended") {
            return if step == "done" { Ok(()) } else { Err(session.snapshot.machine.reasons.join(" ")) };
        }
        execute(host, base, step, true, cancel.clone(), progress)?;
    }
    Err("Setup did not finish. Check again.".into())
}
fn setup_lock(base: &Path) -> Result<std::fs::File, String> {
    let file = drafts::open_lock(&folder(base)?.join("operation.lock"))?;
    crate::windows::lock_soon(|| fs2::FileExt::try_lock_exclusive(&file))
        .map_err(|_| "Local AI setup is already running in another TX window.".to_owned())?;
    Ok(file)
}
fn removal(
    host: &impl Host,
    base: &Path,
    expected: &(String, String, u64),
    token: &str,
    confirmed: bool,
) -> Result<(), String> {
    if !confirmed || token != expected.0 {
        return Err("Confirm Remove model a second time.".into());
    }
    let _operation = setup_lock(base)?;
    let never = AtomicBool::new(false);
    let _gpu = gpu::wait_gpu(base, &never)?;
    let now = host.inspect(base)?;
    if now.model_digest != expected.1
        || now.model_bytes != expected.2
        || now.model_digest.is_empty()
    {
        return Err(
            "The model changed. Check again and confirm its current size before removal.".into(),
        );
    }
    host.delete()
}
pub(super) fn change(base: &Path, given: &Value) -> Result<Value, String> {
    let action = given["action"].as_str().unwrap_or("");
    let id = given["session"].as_str().unwrap_or("");
    if id.len() < 8 || id.len() > 80 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("Invalid local setup session.".into());
    }
    if action == "wizard_begin" {
        {
            let mut all = sessions().lock().map_err(error)?;
            if let Some(old) = all.get(base) {
                old.cancel.store(true, Ordering::SeqCst);
            }
            if all.len() >= 16 && !all.contains_key(base) {
                return Err("Too many setup windows.".into());
            }
            all.insert(
                base.into(),
                Session {
                    id: id.into(),
                    cancel: Arc::new(AtomicBool::new(false)),
                    busy: false,
                    snapshot: Snapshot::default(),
                    progress: Progress::default(),
                    error: String::new(),
                    step: String::new(),
                    skip_speech: false,
                    removal: None,
                },
            );
        }
        let snapshot = Native.inspect(base)?;
        let mut all = sessions().lock().map_err(error)?;
        let s = all
            .get_mut(base)
            .filter(|s| s.id == id)
            .ok_or("Setup was replaced")?;
        s.snapshot = snapshot;
        return Ok(offer(s));
    }
    let mut all = sessions().lock().map_err(error)?;
    let s = all
        .get_mut(base)
        .filter(|s| s.id == id)
        .ok_or("Setup was closed or replaced. Reopen Set up local AI.")?;
    match action {
        "wizard_view" => Ok(offer(s)),
        "wizard_cancel" => {
            s.cancel.store(true, Ordering::SeqCst);
            Ok(offer(s))
        }
        "wizard_skip_speech" => {
            if s.busy {
                return Err("Cancel the current step first.".into());
            }
            s.skip_speech = true;
            Ok(offer(s))
        }
        "wizard_refresh" => {
            if s.busy {
                return Ok(offer(s));
            }
            drop(all);
            let snapshot = Native.inspect(base)?;
            let mut all = sessions().lock().map_err(error)?;
            let s = all
                .get_mut(base)
                .filter(|s| s.id == id)
                .ok_or("Setup changed")?;
            s.snapshot = snapshot;
            s.error.clear();
            Ok(offer(s))
        }
        "wizard_reset_download" => {
            if s.busy || given["confirmed"] != true {
                return Err("Cancel first, then choose Restart download.".into());
            }
            let asset = match next(s) {
                "install" => OLLAMA,
                "speech_program" => {
                    if s.snapshot.machine.nvidia {
                        SPEECH_GPU
                    } else {
                        SPEECH_CPU
                    }
                }
                "speech_model" => speech_model_asset(s.snapshot.machine.nvidia),
                _ => return Err("This step has no TX download to restart.".into()),
            };
            let _operation = setup_lock(base)?;
            let path = folder(base)?.join(asset.filename);
            for p in [path.with_extension("part"), path] {
                match fs::remove_file(&p) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(_) => {
                        return Err(
                            "Could not remove the cached download. Check folder permissions."
                                .into(),
                        )
                    }
                }
            }
            s.error.clear();
            Ok(offer(s))
        }
        "wizard_remove_prepare" => {
            if s.busy || given["confirmed"] != true || s.snapshot.model_digest.is_empty() {
                return Err("Choose Remove model after checking the installed model.".into());
            }
            let token = random()?;
            s.removal = Some((
                token.clone(),
                s.snapshot.model_digest.clone(),
                s.snapshot.model_bytes,
            ));
            Ok(
                json!({"token":token,"bytes":s.snapshot.model_bytes,"model":MODEL,"note":"Up to this much space may be freed; Ollama keeps layers shared with other models. Other programs using this model will need it downloaded again."}),
            )
        }
        "wizard_remove" => {
            if s.busy {
                return Err("Another setup step is still running.".into());
            }
            let expected = s.removal.take().ok_or("Confirm Remove model twice.")?;
            let token = given["token"].as_str().unwrap_or("").to_owned();
            let confirmed = given["confirmed"] == true;
            s.busy = true;
            drop(all);
            let result = removal(&Native, base, &expected, &token, confirmed);
            let snapshot = Native.inspect(base);
            let mut all = sessions().lock().map_err(error)?;
            let s = all
                .get_mut(base)
                .filter(|s| s.id == id)
                .ok_or("Setup changed")?;
            s.busy = false;
            if let Ok(snapshot) = snapshot {
                s.snapshot = snapshot;
            }
            if let Err(e) = result {
                s.error = e;
            }
            Ok(offer(s))
        }
        "wizard_start" => {
            if s.busy {
                return Err("This setup step is already running.".into());
            }
            if given["confirmed"] != true {
                return Err("Click this step to allow its download or installation.".into());
            }
            let step = given["step"].as_str().unwrap_or("");
            if step != "all"
                && (step != next(s)
                    || !matches!(
                        step,
                        "install" | "start" | "model" | "speech_program" | "speech_model" | "test"
                    ))
            {
                return Err("The next setup step changed. Check again.".into());
            }
            s.cancel = Arc::new(AtomicBool::new(false));
            s.busy = true;
            s.step = step.into();
            s.error.clear();
            s.progress = Progress {
                message: "Starting…".into(),
                ..Default::default()
            };
            let cancel = s.cancel.clone();
            let skip_speech = s.skip_speech;
            let base = base.to_owned();
            let id = id.to_owned();
            let step = step.to_owned();
            let initial = offer(s);
            drop(all);
            std::thread::spawn(move || {
                let progress = |bytes, total| {
                    if let Ok(mut all) = sessions().lock() {
                        if let Some(s) = all.get_mut(&base).filter(|s| s.id == id) {
                            s.progress = Progress {
                                bytes,
                                total,
                                message: if total > 0 {
                                    "Downloading current file".into()
                                } else {
                                    "Working…".into()
                                },
                            }
                        }
                    }
                };
                let result = (|| {
                    let _operation = setup_lock(&base)?;
                    scrub_incomplete(&base)?;
                    if step == "all" {
                        execute_all(&Native, &base, true, cancel, &progress, skip_speech)
                    } else {
                        execute(&Native, &base, &step, true, cancel, &progress)
                    }
                })();
                let snapshot = Native.inspect(&base);
                if let Ok(mut all) = sessions().lock() {
                    if let Some(s) = all.get_mut(&base).filter(|s| s.id == id) {
                        s.busy = false;
                        s.error = result.err().unwrap_or_default();
                        if let Ok(snapshot) = snapshot {
                            s.snapshot = snapshot;
                        }
                        s.progress.message = if s.error.is_empty() {
                            "Step finished.".into()
                        } else {
                            s.error.clone()
                        };
                    }
                }
            });
            Ok(initial)
        }
        _ => Err("Unknown local setup action.".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    struct Fake {
        snapshot: Mutex<Snapshot>,
        calls: Mutex<Vec<String>>,
        fail: bool,
        removed: AtomicUsize,
    }
    impl Fake {
        fn new() -> Self {
            Self {
                snapshot: Mutex::new(Snapshot {
                    machine: Machine {
                        recommended: true,
                        ..Default::default()
                    },
                    ..Default::default()
                }),
                calls: Mutex::new(vec![]),
                fail: false,
                removed: AtomicUsize::new(0),
            }
        }
        fn record(&self, what: String) -> Result<(), String> {
            self.calls.lock().unwrap().push(what);
            if self.fail {
                Err("fake failure".into())
            } else {
                Ok(())
            }
        }
    }
    impl Host for Fake {
        fn inspect(&self, _: &Path) -> Result<Snapshot, String> {
            Ok(self.snapshot.lock().unwrap().clone())
        }
        fn fetch(
            &self,
            a: Asset,
            _: &Path,
            _: Arc<AtomicBool>,
            p: &dyn Fn(u64, u64),
        ) -> Result<(), String> {
            p(1, 10);
            self.record(a.url.into())?;
            let mut s = self.snapshot.lock().unwrap();
            if a.id.starts_with("speech_model") {
                s.speech_model = true;
            }
            if a.id.starts_with("speech_") && a.id != "speech_model" && a.id != "speech_model_cpu" {
                s.speech_program = true;
            }
            Ok(())
        }
        fn install(&self, _: &Path, _: Arc<AtomicBool>) -> Result<(), String> {
            self.record("install".into())?;
            self.snapshot.lock().unwrap().installed = true;
            Ok(())
        }
        fn start(&self, _: Arc<AtomicBool>) -> Result<(), String> {
            self.record("start".into())?;
            self.snapshot.lock().unwrap().running = true;
            Ok(())
        }
        fn extract(&self, _: &Path, _: &Path, _: Arc<AtomicBool>) -> Result<(), String> {
            self.record("extract".into())?;
            self.snapshot.lock().unwrap().speech_program = true;
            Ok(())
        }
        fn pull(&self, _: Arc<AtomicBool>, _: &dyn Fn(u64, u64)) -> Result<(), String> {
            self.record(format!("pull {MODEL}"))?;
            let mut s = self.snapshot.lock().unwrap();
            s.model_bytes = MODEL_BYTES;
            s.model_digest = MODEL_DIGEST.into();
            Ok(())
        }
        fn test(&self, _: &Path, _: Arc<AtomicBool>) -> Result<(), String> {
            self.record("test".into())?;
            let mut s = self.snapshot.lock().unwrap();
            s.tested = true;
            s.speech = s.speech_program && s.speech_model;
            Ok(())
        }
        fn delete(&self) -> Result<(), String> {
            self.removed.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }
    fn base(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("tx-local-setup-{name}-{}", std::process::id()))
    }
    #[test]
    fn no_download_or_install_without_a_click() {
        let f = Fake::new();
        assert!(execute(
            &f,
            &base("consent"),
            "install",
            false,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {}
        )
        .is_err());
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn fixed_installer_and_existing_install_are_respected() {
        let f = Fake::new();
        execute(
            &f,
            &base("install"),
            "install",
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
        )
        .unwrap();
        assert_eq!(*f.calls.lock().unwrap(), [OLLAMA.url, "install"]);
        f.snapshot.lock().unwrap().installed = true;
        f.calls.lock().unwrap().clear();
        execute(
            &f,
            &base("installed"),
            "install",
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
        )
        .unwrap();
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn weak_pc_and_cancel_do_not_download() {
        let f = Fake::new();
        f.snapshot.lock().unwrap().machine.recommended = false;
        assert!(execute(
            &f,
            &base("weak"),
            "model",
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {}
        )
        .is_err());
        f.snapshot.lock().unwrap().machine.recommended = true;
        assert!(execute(
            &f,
            &base("cancel"),
            "install",
            true,
            Arc::new(AtomicBool::new(true)),
            &|_, _| {}
        )
        .is_err());
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn removal_needs_second_confirmation_and_same_model() {
        let f = Fake::new();
        f.snapshot.lock().unwrap().model_digest = MODEL_DIGEST.into();
        f.snapshot.lock().unwrap().model_bytes = 33;
        let expected = ("token".into(), MODEL_DIGEST.into(), 33);
        assert!(removal(&f, &base("remove"), &expected, "token", false).is_err());
        assert!(removal(&f, &base("remove"), &expected, "wrong", true).is_err());
        f.snapshot.lock().unwrap().model_digest = "changed".into();
        assert!(removal(&f, &base("remove"), &expected, "token", true).is_err());
        assert_eq!(f.removed.load(Ordering::SeqCst), 0);
        f.snapshot.lock().unwrap().model_digest = MODEL_DIGEST.into();
        removal(&f, &base("remove"), &expected, "token", true).unwrap();
        assert_eq!(f.removed.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn second_setup_window_cannot_take_the_lock() {
        let dir = base("lock");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("local-ai/setup")).unwrap();
        let first = setup_lock(&dir).unwrap();
        let second = setup_lock(&dir);
        assert!(second.unwrap_err().contains("already running"));
        drop(first);
        setup_lock(&dir).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn cloud_alias_does_not_count_as_an_installed_local_model() {
        assert!(model(&json!({"models":[{"name":MODEL,"size":4_000_000_000u64,"remote_host":"https://ollama.com"}]})).is_none());
    }
    #[test]
    fn one_yes_runs_the_remaining_steps() {
        let f = Fake::new();
        let result = execute_all(
            &f,
            &base("all"),
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            false,
        );
        result.unwrap();
        let calls = f.calls.lock().unwrap().clone();
        assert!(calls.iter().any(|c| c == OLLAMA.url));
        assert!(calls.iter().any(|c| c == "install"));
        assert!(calls.iter().any(|c| c == "start"));
        assert!(calls.iter().any(|c| c.starts_with("pull")));
        assert!(calls.iter().any(|c| c == "test"));
    }
    #[test]
    fn one_yes_without_confirm_does_nothing() {
        let f = Fake::new();
        assert!(execute_all(
            &f,
            &base("all-no"),
            false,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            false,
        )
        .is_err());
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn stop_during_install_does_not_continue() {
        struct Halt(Fake);
        impl Host for Halt {
            fn inspect(&self, b: &Path) -> Result<Snapshot, String> { self.0.inspect(b) }
            fn fetch(&self, a: Asset, p: &Path, c: Arc<AtomicBool>, pr: &dyn Fn(u64, u64)) -> Result<(), String> { self.0.fetch(a, p, c, pr) }
            fn install(&self, _: &Path, cancel: Arc<AtomicBool>) -> Result<(), String> {
                cancel.store(true, Ordering::SeqCst);
                Err("Cancelled".into())
            }
            fn start(&self, c: Arc<AtomicBool>) -> Result<(), String> { self.0.start(c) }
            fn extract(&self, a: &Path, f: &Path, c: Arc<AtomicBool>) -> Result<(), String> { self.0.extract(a, f, c) }
            fn pull(&self, c: Arc<AtomicBool>, p: &dyn Fn(u64, u64)) -> Result<(), String> { self.0.pull(c, p) }
            fn test(&self, b: &Path, c: Arc<AtomicBool>) -> Result<(), String> { self.0.test(b, c) }
            fn delete(&self) -> Result<(), String> { self.0.delete() }
        }
        let f = Halt(Fake::new());
        let err = execute_all(&f, &base("halt"), true, Arc::new(AtomicBool::new(false)), &|_, _| {}, false).unwrap_err();
        assert!(err.contains("Cancelled"));
        assert!(!f.0.calls.lock().unwrap().iter().any(|c| c == "start" || c.starts_with("pull")));
    }
    #[test]
    fn existing_ollama_and_model_are_not_installed_again() {
        let f = Fake::new();
        {
            let mut s = f.snapshot.lock().unwrap();
            s.installed = true;
            s.running = true;
            s.model_bytes = MODEL_BYTES;
            s.model_digest = MODEL_DIGEST.into();
            s.speech = true;
            s.speech_program = true;
            s.speech_model = true;
        }
        execute_all(&f, &base("reuse"), true, Arc::new(AtomicBool::new(false)), &|_, _| {}, false).unwrap();
        assert_eq!(*f.calls.lock().unwrap(), ["test"]);
    }
    fn ready_machine() -> Machine {
        Machine {
            recommended: true,
            ..Default::default()
        }
    }
    fn session_for(snapshot: Snapshot) -> Session {
        Session {
            id: "session".into(),
            cancel: Arc::new(AtomicBool::new(false)),
            busy: false,
            snapshot,
            progress: Progress::default(),
            error: String::new(),
            step: String::new(),
            skip_speech: false,
            removal: None,
        }
    }
    fn speech_leftover(dir: &Path) -> PathBuf {
        let dest = dir.join("local-ai/setup/speech-b5907-cpu");
        fs::create_dir_all(&dest).unwrap();
        fs::write(dest.join("partial.bin"), b"extracting").unwrap();
        dest
    }
    #[test]
    fn looking_does_not_delete_an_unfinished_speech_folder() {
        let dir = base("look");
        let _ = fs::remove_dir_all(&dir);
        let dest = speech_leftover(&dir);
        Native.inspect(&dir).unwrap();
        assert!(
            dest.join("partial.bin").is_file(),
            "looking deleted an unfinished speech folder"
        );
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn child_process_look() {
        let Some(dir) = std::env::var_os("TX_SETUP_LOOK") else {
            return;
        };
        Native.inspect(Path::new(&dir)).unwrap();
    }
    #[test]
    fn another_process_looking_does_not_delete_speech_the_first_is_extracting() {
        let dir = base("look-two");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("local-ai/setup")).unwrap();
        let dest = speech_leftover(&dir);
        let held = setup_lock(&dir).unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "local_ai::wizard::tests::child_process_look",
                "--nocapture",
            ])
            .env("TX_SETUP_LOOK", &dir)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            dest.join("partial.bin").is_file(),
            "the other process deleted speech that was still being extracted"
        );
        drop(held);
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn a_model_with_the_wrong_digest_is_not_ready() {
        let session = session_for(Snapshot {
            machine: ready_machine(),
            installed: true,
            running: true,
            model_bytes: MODEL_BYTES,
            model_digest: "00".repeat(32),
            speech: true,
            speech_program: true,
            speech_model: true,
            tested: true,
            ..Default::default()
        });
        assert_eq!(next(&session), "model");
        assert!(plan(&session).iter().any(|item| item["step"] == "model"));
    }
    #[test]
    fn try_again_pulls_again_when_the_installed_digest_does_not_match() {
        let f = Fake::new();
        {
            let mut s = f.snapshot.lock().unwrap();
            s.installed = true;
            s.running = true;
            s.model_bytes = MODEL_BYTES;
            s.model_digest = "00".repeat(32);
            s.speech = true;
            s.speech_program = true;
            s.speech_model = true;
        }
        let result = execute_all(
            &f,
            &base("bad-digest"),
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            false,
        );
        assert!(
            f.calls.lock().unwrap().iter().any(|c| c.starts_with("pull")),
            "retry used the model whose digest did not match: {result:?} {:?}",
            f.calls.lock().unwrap()
        );
    }
    fn serve_tags(digest: &str, chat_ok: bool) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let digest = digest.to_owned();
        std::thread::spawn(move || {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let n = std::io::Read::read(&mut stream, &mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = if req.starts_with("GET /api/tags") {
                    format!(
                        "{{\"models\":[{{\"name\":\"{MODEL}\",\"size\":{MODEL_BYTES},\"digest\":\"{digest}\"}}]}}"
                    )
                } else if chat_ok {
                    "{\"message\":{\"content\":\"TX_LOCAL_OK\"}}".into()
                } else {
                    "{\"message\":{\"content\":\"no\"}}".into()
                };
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = std::io::Write::write_all(&mut stream, reply.as_bytes());
            }
        });
        format!("http://{addr}")
    }
    #[test]
    fn self_test_refuses_a_model_whose_digest_does_not_match() {
        let host = serve_tags(&"00".repeat(32), true);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let err = runtime.block_on(test_from(&host)).unwrap_err();
        assert!(
            err.contains("digest"),
            "self-test used a model whose digest did not match: {err}"
        );
    }

    #[test]
    fn leftover_speech_is_removed_only_while_the_setup_lock_is_held() {
        let dir = base("scrub");
        let _ = fs::remove_dir_all(&dir);
        let dest = speech_leftover(&dir);
        let kept = dir.join("local-ai/setup/speech-b5907-cuda");
        fs::create_dir_all(&kept).unwrap();
        fs::write(kept.join("complete.json"), b"true").unwrap();
        Native.inspect(&dir).unwrap();
        assert!(dest.join("partial.bin").is_file());
        let held = setup_lock(&dir).unwrap();
        scrub_incomplete(&dir).unwrap();
        drop(held);
        assert!(!dest.exists(), "leftover speech stayed after locked cleanup");
        assert!(kept.join("complete.json").is_file());
        let _ = fs::remove_dir_all(&dir);
    }
    #[test]
    fn one_yes_keeps_a_speech_skip() {
        let f = Fake::new();
        execute_all(
            &f,
            &base("skip-speech"),
            true,
            Arc::new(AtomicBool::new(false)),
            &|_, _| {},
            true,
        )
        .unwrap();
        let calls = f.calls.lock().unwrap().clone();
        assert!(calls.iter().any(|c| c.starts_with("pull")));
        assert!(calls.iter().any(|c| c == "test"));
        assert!(
            !calls.iter().any(|c| c.contains("whisper") || c == "extract"),
            "skipping speech still downloaded it: {calls:?}"
        );
    }
}

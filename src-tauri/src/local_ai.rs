//! Small AIs on this PC, as an experiment. Ollama runs the language model, whisper.cpp turns speech into text. Both
//! are programs the user installed. Nothing here talks to another computer, starts a command from an answer, or
//! changes a file of the project: the user gets text and decides.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::Mutex, time::Duration};

#[path = "local_jobs.rs"]
mod jobs;
#[path = "local_drafts.rs"] mod drafts;
#[path = "local_gpu.rs"] mod gpu;
#[path = "local_setup.rs"] mod wizard;
const HOST: &str = "http://127.0.0.1:11434";
/// Tokens the model sees at once. More does not fit beside other programs on an 8 GB card.
const CONTEXT: u64 = 8192;
/// Of 32767. A quiet voice is far above it.
const QUIET: f64 = 100.0;
const SOUND: usize = 16 * 1024 * 1024;
/// Only skills that passed the exam in local-ai/exam.mjs, whose answers a person read. "commit" mixed up added and
/// removed lines (6 of 10), and "helper" has no exam yet, so neither is offered.
const SKILLS: [(&str, &str); 3] = [
    ("tidy", include_str!("../../local-ai/skills/tidy.md")),
    ("document", include_str!("../../local-ai/skills/document.md")), ("summary", include_str!("../../local-ai/skills/summary.md")),
];
/// One at a time: they share one graphics card.
static BUSY: Mutex<()> = Mutex::new(());

#[derive(Default, Serialize, Deserialize)]
struct Setup { #[serde(default)] model: String, /** whisper-cli */ #[serde(default)] whisper: String, /** The file of the speech model. */ #[serde(default)] speech: String }
struct Skill { name: String, input: String, most: usize, text: String }

fn error(e: impl std::fmt::Display) -> String { e.to_string() }
fn skill(folder: &Path, id: &str) -> Result<Skill, String> {
    let own = SKILLS.iter().find(|s| s.0 == id).ok_or("Unknown skill.")?.1;
    // The user's own version of a skill wins.
    let text = match fs::read_to_string(folder.join("skills").join(format!("{id}.md"))) { Ok(text) => text, Err(e) if e.kind() == std::io::ErrorKind::NotFound => own.into(), Err(e) => return Err(format!("The skill {id} could not be read. {e}")) }.replace("\r\n", "\n");
    let (head, body) = text.strip_prefix("---\n").and_then(|t| t.split_once("\n---\n")).ok_or_else(|| format!("The skill {id} has to begin with its settings between two lines of ---."))?;
    let of = |key: &str| head.lines().find_map(|l| l.strip_prefix(key)?.strip_prefix(':')).map(|v| v.trim().to_owned()).unwrap_or_default();
    if body.trim().is_empty() { return Err(format!("The skill {id} has no instructions.")); }
    Ok(Skill { name: of("name"), input: of("input"), most: of("max_input").parse::<usize>().unwrap_or(12_000).min(20_000), text: body.trim().into() })
}
fn setup(folder: &Path) -> Result<Setup, String> {
    match fs::read(folder.join("setup.json")) { Ok(b) => serde_json::from_slice(&b).map_err(error), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Setup::default()), Err(e) => Err(error(e)) }
}
fn client(seconds: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(2)).timeout(Duration::from_secs(seconds)).build().map_err(error)
}
fn models(host: &str) -> Option<Vec<String>> {
    let all: Value = client(4).ok()?.get(format!("{host}/api/tags")).send().ok()?.json().ok()?;
    Some(all["models"].as_array()?.iter().filter(|m| stays_here(m)).filter_map(|m| m["name"].as_str().map(str::to_owned)).collect())
}
/// Ollama also lists models that run on its own servers. They name their real host, and nearly nothing of them is on
/// this PC. The text of the user must not go there, so TX offers only what surely runs here.
fn stays_here(model: &Value) -> bool {
    let empty = |key: &str| model[key].as_str().unwrap_or("").is_empty();
    let name = model["name"].as_str().unwrap_or("");
    empty("remote_host") && empty("remote_model") && !name.is_empty() && !name.rsplit(':').next().unwrap_or("").ends_with("cloud") && model["size"].as_u64().unwrap_or(0) > 20_000_000
}
fn ask(base: &Path, host: &str, model: &str, skill: &Skill, input: &str) -> Result<String, String> {
    if model.is_empty() { return Err("Choose a model first.".into()); }
    let (input, long) = (input.trim(), input.trim().chars().count());
    if input.is_empty() { return Err("There is no text to work on.".into()); }
    if long > skill.most { return Err(format!("This text has {long} characters. “{}” takes at most {}, and TX does not shorten it silently.", skill.name, skill.most)); }
    // Looked at every time: a name can lead to another model than when it was chosen.
    if !models(host).ok_or("Ollama does not answer. Start it, then try again.")?.iter().any(|m| m == model) { return Err(format!("{model} is not on this PC, or runs on a server of Ollama. Choose another model.")); }
    let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(2)).timeout(Duration::from_secs(180)).build().map_err(error)?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(error)?;
    runtime.block_on(jobs::manual_wait(base, async {
        let answer = client.post(format!("{host}/api/chat")).json(&json!({"model": model, "stream": false, "think": false, "keep_alive": 0,
            "options": {"temperature": 0, "num_ctx": CONTEXT, "num_predict": 1500},
            "messages": [{"role": "system", "content": skill.text}, {"role": "user", "content": input}]})).send().await
            .map_err(|e| if e.is_timeout() { "The local AI took longer than 3 minutes.".to_owned() } else { "Ollama does not answer. Start it, then try again.".to_owned() })?;
        let good = answer.status().is_success();
        let answer: Value = answer.json().await.map_err(error)?;
        if !good { return Err(format!("Ollama: {}", answer["error"].as_str().unwrap_or("unknown error"))); }
        if answer["prompt_eval_count"].as_u64().is_some_and(|n| n + 1500 >= CONTEXT) || answer["done_reason"] == "length" { return Err("This text is too long for the local AI. Give it a smaller part.".into()); }
        let text = answer["message"]["content"].as_str().unwrap_or("").trim();
        if text.is_empty() { return Err("The local AI gave no answer.".into()); }
        Ok(text.into())
    }))
}
/// 16-bit mono sound at 16 kHz, which is what the window records.
fn sound(data: &[u8]) -> Result<(), String> {
    if data.len() < 44 || data.len() > SOUND || &data[..4] != b"RIFF" || &data[8..12] != b"WAVE" { return Err("This is not a recording TX can use.".into()); }
    if data.len() < 44 + 16_000 * 2 * 3 / 10 { return Err("Too short. Hold the key while you speak.".into()); }
    // From silence the speech model makes up words such as "you". The loudest tenth of a second decides.
    let loudest = data[44..].chunks(3200).map(|part| { let n = (part.len() / 2).max(1) as f64; (part.chunks_exact(2).map(|b| f64::from(i16::from_le_bytes([b[0], b[1]])).powi(2)).sum::<f64>() / n).sqrt() }).fold(0.0, f64::max);
    if loudest < QUIET { return Err("I heard nothing. Check which microphone Windows uses.".into()); }
    Ok(())
}
/// What the speech model writes about silence and noise is not something the user said.
fn spoken(text: &str) -> String {
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let noise = words.starts_with(['[', '(', '*']) && words.ends_with([']', ')', '*']);
    if noise || !words.chars().any(char::is_alphanumeric) { String::new() } else { words }
}
fn hear(folder: &Path, setup: &Setup, data: &[u8], hints: &str) -> Result<String, String> {
    sound(data)?;
    let (program, model) = (PathBuf::from(&setup.whisper), PathBuf::from(&setup.speech));
    if !program.is_file() || !model.is_file() { return Err("Speech is not set up yet. Open Local AI and choose the program and the model.".into()); }
    let mut random = [0_u8; 8];
    getrandom::fill(&mut random).map_err(error)?;
    let file = folder.join(format!("voice-{}.wav", random.iter().map(|b| format!("{b:02x}")).collect::<String>()));
    /// The recording goes whatever happens.
    struct Gone<'a>(&'a Path);
    impl Drop for Gone<'_> { fn drop(&mut self) { let _ = fs::remove_file(self.0); } }
    let _gone = Gone(&file);
    fs::write(&file, data).map_err(error)?;
    let path = |p: &Path| p.to_str().map(str::to_owned).ok_or("The place of the speech files has unusual characters. Move them.");
    let mut args = vec!["-m".into(), path(&model)?, "-f".into(), path(&file)?];
    args.extend(["-l", "en", "-nt", "-np"].map(str::to_owned));
    let hints: String = hints.chars().filter(|c| !c.is_control()).take(600).collect();
    if !hints.is_empty() { args.extend(["--prompt".into(), hints, "--carry-initial-prompt".into()]); }
    let at = program.parent().ok_or("Choose the speech program again.")?.to_path_buf();
    // This runner owns the program and everything it starts from the first moment, and ends all of it.
    let done = crate::agent_process::run(crate::agent_process::Request { program, args, cwd: at, env: crate::agent_cli::runtime_environment(), remove_env: vec![], stdin: String::new(), timeout_seconds: 90 }, Default::default())
        .map_err(|e| if e.contains("time") { "Turning the recording into text took too long.".to_owned() } else { format!("The speech program failed. {e}") })?;
    let (text, complaints) = (done.stdout.into_bytes(), done.stderr);
    // It can fail and still end with 0, for example at an option it does not know.
    let complaint = complaints.lines().find(|l| l.trim_start().starts_with("error")).map(|l| l.trim().chars().take(200).collect::<String>());
    if done.exit_code != 0 || text.iter().all(u8::is_ascii_whitespace) && complaint.is_some() { return Err(format!("The speech program failed. {}", complaint.unwrap_or_else(|| format!("It ended with {:#x}.", done.exit_code)))); }
    let text = spoken(&String::from_utf8_lossy(&text));
    if text.is_empty() { Err("I heard no words.".into()) } else { Ok(text) }
}
/// Recordings a crash left behind.
fn sweep(folder: &Path) {
    for e in fs::read_dir(folder).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|a| a > Duration::from_secs(600)));
        if old && e.file_name().to_str().is_some_and(|n| n.starts_with("voice-") && n.ends_with(".wav")) { let _ = fs::remove_file(e.path()); }
    }
}
pub fn change(base: &Path, given: &Value) -> Result<Value, String> {
    if given["action"].as_str().is_some_and(|a| a.starts_with("wizard_")) { return wizard::change(base,given); }
    if matches!(given["action"].as_str(), Some("finished" | "enqueue" | "jobs" | "cancel" | "forget" | "delete_draft" | "speech_busy")) { return jobs::action(base, given); }
    at(base, HOST, given)
}
fn at(base: &Path, host: &str, given: &Value) -> Result<Value, String> {
    let folder = &base.join("local-ai");
    fs::create_dir_all(folder).map_err(error)?;
    let said = |key: &str| given[key].as_str().unwrap_or("");
    match said("action") {
        "view" => {
            sweep(folder);
            let (now, found) = (setup(folder)?, models(host));
            let skills = SKILLS.iter().map(|(id, _)| skill(folder, id).map(|s| json!({"id": id, "name": s.name, "input": s.input, "most": s.most}))).collect::<Result<Vec<_>, _>>()?;
            Ok(json!({"running": found.is_some(), "models": found.unwrap_or_default(), "skills": skills, "folder": folder.join("skills"), "hears": Path::new(&now.whisper).is_file() && Path::new(&now.speech).is_file(), "setup": now}))
        }
        "setup" => {
            let new: Setup = serde_json::from_value(given["setup"].clone()).map_err(error)?;
            for (what, path) in [("speech program", &new.whisper), ("speech model", &new.speech)] { if !path.is_empty() && !Path::new(path).is_file() { return Err(format!("There is no {what} at {path}.")); } }
            fs::write(folder.join("setup.json"), serde_json::to_vec_pretty(&new).map_err(error)?).map_err(error)?;
            Ok(json!({}))
        }
        "run" => { let skill = skill(folder, said("skill"))?; let _one = BUSY.lock().map_err(error)?; let gpu_idle = std::sync::atomic::AtomicBool::new(false); let _gpu = gpu::wait_gpu(base, &gpu_idle)?; Ok(json!({"text": ask(base, host, &setup(folder)?.model, &skill, said("input"))?})) }
        "hear" => { let _speech = gpu::speech(base)?; jobs::speech(true); struct Release; impl Drop for Release { fn drop(&mut self) { jobs::speech(false); } } let _release = Release; let data = crate::wsl::decode(said("sound")).ok_or("This is not a recording TX can use.")?; let _one = BUSY.lock().map_err(error)?; let gpu_idle = std::sync::atomic::AtomicBool::new(false); let _gpu = gpu::wait_gpu(base, &gpu_idle)?; Ok(json!({"text": hear(folder, &setup(folder)?, &data, said("hints"))?})) }
        _ => Err("Unknown action.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read, Write}, net::TcpListener, time::Instant};
    fn place(name: &str) -> PathBuf { let p = std::env::temp_dir().join(format!("tx-local-{name}-{}", std::process::id())); let _ = fs::remove_dir_all(&p); fs::create_dir_all(&p).unwrap(); p }
    /// Answers once and gives back what it was asked.
    fn ollama(status: &'static str, answer: Value) -> (String, std::thread::JoinHandle<String>) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = format!("http://{}", server.local_addr().unwrap());
        (host, std::thread::spawn(move || once(&server, status, &answer)))
    }
    fn once(server: &TcpListener, status: &str, answer: &Value) -> String {
        let (mut s, _) = server.accept().unwrap(); let (mut all, mut part) = (Vec::new(), [0; 4096]);
            loop {
                let n = s.read(&mut part).unwrap(); all.extend_from_slice(&part[..n]);
                let text = String::from_utf8_lossy(&all).into_owned();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let long = head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|n| n.trim().parse::<usize>().unwrap())).unwrap_or(0);
                    if body.len() >= long || n == 0 { let a = answer.to_string(); write!(s, "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{a}", a.len()).unwrap(); return body.into(); }
                }
            }
    }
    /// Answers the question which models there are, and then one more.
    fn with_model(status: &'static str, answer: Value) -> (String, std::thread::JoinHandle<String>) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap(); let host = format!("http://{}", server.local_addr().unwrap());
        (host, std::thread::spawn(move || { let mut last = String::new(); for (status, answer) in [("200 OK", json!({"models": [{"name": "small", "size": 3_000_000_000_u64}]})), (status, answer)] { last = once(&server, status, &answer); } last }))
    }
    #[test]
    fn a_model_on_a_server_is_neither_offered_nor_asked() {
        let _serial = jobs::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let here = json!({"name": "qwen3.5:4b", "size": 3_300_000_000_u64}); assert!(stays_here(&here));
        for (key, value) in [("remote_host", json!("https://ollama.com:443")), ("remote_model", json!("big")), ("name", json!("big:120b-cloud")), ("name", json!("big:cloud")), ("size", json!(384)), ("size", json!(null))] { let mut m = here.clone(); m[key] = value; assert!(!stays_here(&m), "{key}"); }
        let base = place("cloud"); chosen(&base);
        let (host, asked) = ollama("200 OK", json!({"models": [{"name": "small", "size": 300, "remote_host": "https://ollama.com"}]}));
        assert!(at(&base, &host, &json!({"action": "run", "skill": "tidy", "input": "private"})).unwrap_err().contains("not on this PC")); assert!(!asked.join().unwrap().contains("private"));
    }
    fn chosen(base: &Path) { fs::create_dir_all(base.join("local-ai")).unwrap(); fs::write(base.join("local-ai/setup.json"), r#"{"model":"small"}"#).unwrap(); }
    #[test]
    fn every_skill_has_a_name_a_limit_and_instructions() {
        let base = place("skills");
        for (id, _) in SKILLS { let s = skill(&base, id).unwrap(); assert!(!s.name.is_empty() && !s.input.is_empty() && s.most >= 1000 && s.text.contains("Never:"), "{id}"); }
        fs::create_dir_all(base.join("skills")).unwrap();
        fs::write(base.join("skills/tidy.md"), "---\r\nname: Mine\r\n---\r\nDo it my way.").unwrap();
        assert_eq!(skill(&base, "tidy").unwrap().text, "Do it my way.");
        fs::write(base.join("skills/tidy.md"), "no settings").unwrap(); assert!(skill(&base, "tidy").is_err());
        assert!(skill(&base, "../setup").is_err());
    }
    #[test]
    fn a_skill_runs_with_its_instructions_and_a_cut_text_is_refused() {
        let _serial = jobs::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let base = place("run"); chosen(&base);
        let (host, asked) = with_model("200 OK", json!({"message": {"content": " Fixed text. "}, "prompt_eval_count": 90, "done_reason": "stop"}));
        assert_eq!(at(&base, &host, &json!({"action": "run", "skill": "tidy", "input": "um text"})).unwrap()["text"], "Fixed text.");
        let asked: Value = serde_json::from_str(&asked.join().unwrap()).unwrap();
        assert_eq!((asked["model"].as_str(), asked["messages"][1]["content"].as_str()), (Some("small"), Some("um text")));
        assert!(asked["messages"][0]["content"].as_str().unwrap().starts_with("You clean up dictated text"));
        let (host, _) = with_model("200 OK", json!({"message": {"content": "half"}, "prompt_eval_count": 8000}));
        assert!(at(&base, &host, &json!({"action": "run", "skill": "tidy", "input": "x"})).unwrap_err().contains("too long"));
        let (host, _) = with_model("404 Not Found", json!({"error": "model 'small' not found"}));
        assert!(at(&base, &host, &json!({"action": "run", "skill": "tidy", "input": "x"})).unwrap_err().contains("not found"));
        assert!(at(&base, HOST, &json!({"action": "run", "skill": "tidy", "input": "x".repeat(6001)})).unwrap_err().contains("at most 6000"));
        assert!(at(&base, HOST, &json!({"action": "run", "skill": "tidy", "input": "  "})).is_err());
    }
    #[test]
    fn noise_is_not_speech_and_a_bad_recording_is_refused() {
        assert_eq!(spoken(" [BLANK_AUDIO]\n"), ""); assert_eq!(spoken("(wind blowing)"), ""); assert_eq!(spoken(" . "), "");
        assert_eq!(spoken(" Rename the\n file. "), "Rename the file.");
        assert!(sound(b"hello").is_err());
        let mut short = b"RIFF0000WAVE".to_vec(); short.resize(200, 0); assert!(sound(&short).unwrap_err().contains("Too short"));
        let mut silent = b"RIFF0000WAVE".to_vec(); silent.resize(40_000, 0); assert!(sound(&silent).unwrap_err().contains("heard nothing"));
        for b in silent[20_000..24_000].chunks_exact_mut(2) { b.copy_from_slice(&600_i16.to_le_bytes()); } assert!(sound(&silent).is_ok());
    }
    #[cfg(unix)]
    #[test]
    fn a_program_left_behind_ends_with_the_speech_program() {
        use std::os::unix::fs::PermissionsExt;
        let base = place("family"); let folder = base.join("local-ai"); fs::create_dir_all(&folder).unwrap(); let mut wav = b"RIFF0000WAVE".to_vec(); wav.resize(40_000, 1);
        let (program, model, mark) = (base.join("whisper"), base.join("model"), base.join("pid"));
        fs::write(&program, format!("#!/bin/sh\nsleep 60 &\necho $! > '{}'\necho hello\n", mark.display())).unwrap(); fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap(); fs::write(&model, "m").unwrap();
        let begun = Instant::now(); let _ = hear(&folder, &Setup { whisper: program.to_string_lossy().into(), speech: model.to_string_lossy().into(), ..Default::default() }, &wav, "");
        assert!(begun.elapsed() < Duration::from_secs(8)); let pid: i32 = fs::read_to_string(&mark).unwrap().trim().parse().unwrap();
        let alive = || fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.contains(") Z")); for _ in 0..50 { if !alive() { break; } std::thread::sleep(Duration::from_millis(20)); } assert!(!alive());
    }
    #[cfg(unix)]
    #[test]
    fn the_recording_is_deleted_also_after_a_failure() {
        use std::os::unix::fs::PermissionsExt;
        let base = place("hear"); let folder = base.join("local-ai"); fs::create_dir_all(&folder).unwrap();
        let mut wav = b"RIFF0000WAVE".to_vec(); wav.resize(40_000, 1);
        let left = || fs::read_dir(&folder).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".wav")).count();
        for (script, good) in [
            // As whisper-cli: an option it does not know is an error, with 0 at the end.
            ("#!/bin/sh\nwhile [ $# -gt 0 ]; do case \"$1\" in -m|-f|-l|--prompt) shift 2;; -nt|-np|--carry-initial-prompt) shift;; *) echo \"error: unknown argument: $1\" >&2; exit 0;; esac; done\necho ' Hello there. '\n", true),
            ("#!/bin/sh\necho 'error: unknown argument: x' >&2\nexit 0\n", false), ("#!/bin/sh\nexit 3\n", false)] {
            let (program, model) = (base.join("whisper"), base.join("model")); fs::write(&program, script).unwrap(); fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap(); fs::write(&model, "m").unwrap();
            let setup = Setup { whisper: program.to_string_lossy().into(), speech: model.to_string_lossy().into(), ..Default::default() };
            let heard = hear(&folder, &setup, &wav, "TypeScript"); assert_eq!(heard.is_ok(), good, "{heard:?}"); if good { assert_eq!(heard.unwrap(), "Hello there."); } else { assert!(heard.unwrap_err().contains("failed")); }
            assert_eq!(left(), 0);
        }
    }
}

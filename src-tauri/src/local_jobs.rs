//! Memory-only local drafts. No project writes and no delivery to another AI.
use super::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
    time::Instant,
};
const MODEL: &str = "qwen3.5:4b";
const LIMIT: usize = 32;
const HISTORY: usize = 100;
// Remains false until the frozen exam AND a read of its answers pass.
const TASK_PASSED: bool = false;
#[cfg(test)]
pub(super) static TEST_SERIAL: Mutex<()> = Mutex::new(());
static SPEECH: AtomicBool = AtomicBool::new(false);
static RESERVATIONS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
static QUEUE: OnceLock<Arc<Mutex<Queue>>> = OnceLock::new();
#[derive(Clone, Serialize)]
pub struct Job {
    id: u64,
    kind: String,
    text: String,
    source: Value,
    status: String,
    draft: Option<String>,
    #[serde(rename = "notCovered")]
    not_covered: Value,
    error: Option<String>,
    #[serde(skip)]
    base: PathBuf,
    #[serde(skip)]
    cancel: Arc<AtomicBool>,
}
#[derive(Default)]
struct Queue {
    next: u64,
    jobs: VecDeque<Job>,
    availability: String,
}
fn live(s: &str) -> bool {
    matches!(s, "queued" | "running")
}
fn queue() -> &'static Arc<Mutex<Queue>> {
    QUEUE.get_or_init(|| {
        let mut random = [0u8; 8];
        let _ = getrandom::fill(&mut random);
        let q = Arc::new(Mutex::new(Queue {
            next: u64::from_le_bytes(random) & ((1u64 << 48) - 1),
            ..Default::default()
        }));
        let worker = q.clone();
        std::thread::spawn(move || work(worker));
        q
    })
}
pub fn speech(busy: bool) {
    SPEECH.store(busy, Ordering::SeqCst);
}
fn speech_requested() -> bool {
    if SPEECH.load(Ordering::SeqCst) {
        return true;
    }
    let Ok(mut reservations) = RESERVATIONS.get_or_init(Default::default).lock() else {
        return true;
    };
    reservations.retain(|_, until| *until > Instant::now());
    !reservations.is_empty()
}
fn reserve(owner: &str, busy: bool) -> Result<(), String> {
    if owner.is_empty() || owner.len() > 128 {
        return Err("Missing speech owner".into());
    }
    let mut reservations = RESERVATIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(error)?;
    reservations.retain(|_, until| *until > Instant::now());
    if busy {
        if reservations.len() >= 16 && !reservations.contains_key(owner) {
            return Err("Too many speech reservations".into());
        }
        reservations.insert(owner.into(), Instant::now() + Duration::from_secs(150));
    } else {
        reservations.remove(owner);
    }
    Ok(())
}
pub fn action(base: &Path, given: &Value) -> Result<Value, String> {
    let action = given["action"].as_str().unwrap_or("");
    if action == "finished" {
        return finished(base, given);
    }
    if action == "speech_busy" {
        gpu::reserve(
            base,
            given["owner"].as_str().unwrap_or(""),
            given["busy"].as_bool().ok_or("Missing busy flag")?,
        )?;
        reserve(
            given["owner"].as_str().unwrap_or(""),
            given["busy"].as_bool().ok_or("Missing busy flag")?,
        )?;
        return Ok(json!({}));
    }
    let mut q = queue().lock().map_err(error)?;
    match action {
        "jobs" => {
            let project = given["project"].as_str().ok_or("Missing project")?;
            let mut all = drafts::view(base, project)?;
            all.extend(
                q.jobs
                    .iter()
                    .filter(|j| {
                        j.base == base
                            && j.source["project"] == project
                            && !matches!(j.status.as_str(), "draft" | "outdated")
                    })
                    .map(|j| serde_json::to_value(j).unwrap()),
            );
            Ok(json!({"jobs":all,"availability":q.availability,"task_enabled":TASK_PASSED}))
        }
        "delete_draft" => {
            let project = given["project"].as_str().ok_or("Missing project")?;
            let id = given["id"].as_u64().ok_or("Missing draft id")?;
            drafts::delete(base, project, Some(id), None)?;
            q.jobs
                .retain(|j| !(j.base == base && j.source["project"] == project && j.id == id));
            Ok(json!({}))
        }
        "forget" => {
            let project = given["project"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("Missing project")?;
            let task = given
                .get("taskId")
                .map(|v| {
                    v.as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("Invalid task id")
                })
                .transpose()?;
            drafts::delete(base, project, None, task)?;
            q.jobs.retain(|job| {
                let remove = job.base == base
                    && job.source["project"] == project
                    && task.is_none_or(|id| {
                        job.source["id"] == id
                            || job.source["taskId"] == id
                            || job.source["id"]
                                .as_str()
                                .is_some_and(|s| s.starts_with(&format!("{id}:")))
                    });
                if remove {
                    job.cancel.store(true, Ordering::SeqCst);
                }
                !remove
            });
            Ok(json!({}))
        }
        "cancel" => {
            let id = given["id"].as_u64().ok_or("Missing job id")?;
            let job = q
                .jobs
                .iter_mut()
                .find(|j| j.id == id && j.base == base && j.source["project"] == given["project"])
                .ok_or("Unknown job")?;
            if live(&job.status) {
                job.cancel.store(true, Ordering::SeqCst);
                job.status = "cancelled".into();
            }
            Ok(json!({}))
        }
        "enqueue" => {
            let kind = given["kind"].as_str().ok_or("Missing kind")?;
            let text = given["text"].as_str().ok_or("Missing text")?;
            let source = &given["source"];
            validate(kind, text, source)?;
            let coverage = given.get("notCovered").cloned().unwrap_or(json!([]));
            if !coverage.is_array() || coverage.to_string().len() > 65536 {
                return Err("Documentation coverage list is too large.".into());
            }
            if kind == "document"
                && source["path"]
                    .as_str()
                    .is_some_and(|p| file_reason(p, text).is_some())
            {
                return Err("This file is excluded from local documentation.".into());
            }
            drafts::revision(base, source)?;
            for old in q.jobs.iter_mut().filter(|j| {
                j.base == base
                    && j.source["project"] == source["project"]
                    && j.source["id"] == source["id"]
                    && j.source["revision"] != source["revision"]
            }) {
                if live(&old.status) {
                    old.cancel.store(true, Ordering::SeqCst);
                    old.status = "cancelled".into();
                }
            }
            if let Some(old) = drafts::view(base, source["project"].as_str().unwrap())?
                .into_iter()
                .find(|j| {
                    j["kind"] == kind
                        && j["source"]["id"] == source["id"]
                        && j["source"]["revision"] == source["revision"]
                        && j["source"]["path"] == source["path"]
                })
            {
                return Ok(json!({"accepted":true,"id":old["id"],"duplicate":true}));
            }
            if kind == "task" && !TASK_PASSED {
                return Ok(
                    json!({"accepted": false, "reason": "Task labels are off: their exam has not passed."}),
                );
            }
            if let Some(old) = q.jobs.iter().find(|j| {
                j.base == base
                    && j.kind == kind
                    && j.source["project"] == source["project"]
                    && j.source["id"] == source["id"]
                    && j.source["revision"] == source["revision"]
                    && j.source["path"] == source["path"]
            }) {
                if old.text != text || old.source != *source {
                    return Err(
                        "Source id was reused for different evidence; use a new revision id."
                            .into(),
                    );
                }
                return Ok(json!({"accepted": true, "id": old.id, "duplicate": true}));
            }
            if q.jobs.iter().filter(|j| live(&j.status)).count() >= LIMIT {
                return Err("Local job queue is full.".into());
            }
            while q.jobs.len() >= HISTORY {
                if let Some(at) = q.jobs.iter().position(|j| !live(&j.status)) {
                    q.jobs.remove(at);
                } else {
                    break;
                }
            }
            q.next += 1;
            let id = q.next;
            q.jobs.push_back(Job {
                id,
                kind: kind.into(),
                text: text.into(),
                source: source.clone(),
                status: "queued".into(),
                draft: None,
                not_covered: given.get("notCovered").cloned().unwrap_or(json!([])),
                error: None,
                base: base.into(),
                cancel: Arc::new(AtomicBool::new(false)),
            });
            Ok(json!({"accepted": true, "id": id}))
        }
        _ => Err("Unknown queue action".into()),
    }
}
fn validate(kind: &str, text: &str, source: &Value) -> Result<(), String> {
    let max = match kind {
        "tidy" => 6000,
        "document" | "summary" => 20000,
        "task" => 12000,
        _ => return Err("Unknown local job kind".into()),
    };
    if text.trim().is_empty() || text.chars().count() > max {
        return Err(format!(
            "Local job input must contain 1 to {max} characters; it was not shortened."
        ));
    }
    if !source.is_object()
        || source.to_string().len() > 4096
        || ["project", "id"].iter().any(|key| {
            source[*key]
                .as_str()
                .is_none_or(|s| s.is_empty() || s.len() > 1024)
        })
    {
        return Err("Source requires project and id, within 4096 bytes.".into());
    }
    Ok(())
}
fn task_draft(input: &str, text: &str) -> Result<(), String> {
    let v: Value = serde_json::from_str(text).map_err(|_| "Task draft is not JSON")?;
    if v.as_object()
        .is_none_or(|o| o.len() != 2 || !o.contains_key("title") || !o.contains_key("corrections"))
    {
        return Err("Unexpected task draft fields".into());
    }
    let title = v["title"]
        .as_str()
        .filter(|t| !t.trim().is_empty() && t.chars().count() <= 120 && input.contains(*t))
        .ok_or("Task title is not an exact source excerpt")?;
    let _ = title;
    let corrections = v["corrections"]
        .as_array()
        .ok_or("Task corrections are missing")?;
    let mut end = 0;
    for correction in corrections {
        let c = correction
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("Invalid correction")?;
        let at = input[end..]
            .find(c)
            .ok_or("Correction is invented, duplicated or out of order")?;
        end += at + c.len();
    }
    Ok(())
}
fn work(queue: Arc<Mutex<Queue>>) {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut checked = Instant::now() - Duration::from_secs(31);
    loop {
        if checked.elapsed() >= Duration::from_secs(30) {
            let line = match models(HOST) {
                None => "Local AI: Ollama is not running.",
                Some(ms) if !ms.iter().any(|m| m == MODEL) => {
                    "Local AI: local qwen3.5:4b is missing."
                }
                _ => "",
            };
            if let Ok(mut q) = queue.lock() {
                q.availability = line.into();
            }
            checked = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(60));
        if speech_requested() {
            continue;
        }
        let Ok(lease) = BUSY.try_lock() else {
            continue;
        };
        if speech_requested() {
            continue;
        }
        let job = {
            let Ok(mut q) = queue.lock() else { return };
            let Some(j) = q.jobs.iter_mut().find(|j| j.status == "queued") else {
                continue;
            };
            j.status = "running".into();
            j.clone()
        };
        let result = match gpu::try_gpu(&job.base) {
            Ok(Some(_gpu)) => runtime.block_on(generate(HOST, &job)),
            Ok(None) => Err("speech".into()),
            Err(e) => Err(e),
        };
        drop(lease);
        let Ok(mut q) = queue.lock() else { return };
        let Some(at) = q.jobs.iter().position(|j| j.id == job.id) else {
            continue;
        };
        if q.jobs[at].cancel.load(Ordering::SeqCst) {
            q.jobs[at].status = "cancelled".into();
            continue;
        }
        match result {
            Err(e) if e == "speech" => q.jobs[at].status = "queued".into(),
            Err(e) => {
                q.availability = e.clone();
                q.jobs[at].status = "failed".into();
                q.jobs[at].error = Some(e);
            }
            Ok(text) => {
                q.jobs[at].status = "draft".into();
                q.jobs[at].draft = Some(text);
                match drafts::save(&job.base, serde_json::to_value(&q.jobs[at]).unwrap()) {
                    Ok(true) => q.availability.clear(),
                    Ok(false) => {
                        q.jobs[at].status = "cancelled".into();
                        q.jobs[at].draft = None;
                    }
                    Err(e) => {
                        q.jobs[at].status = "failed".into();
                        q.jobs[at].error = Some(e.clone());
                        q.availability = e;
                    }
                }
            }
        }
    }
}
/// Manual use shares speech priority, but is not silently retried after the user closes it.
pub(super) async fn manual_wait(
    base: &Path,
    future: impl std::future::Future<Output = Result<String, String>>,
) -> Result<String, String> {
    let mut future = Box::pin(future);
    let started = Instant::now();
    loop {
        if speech_requested() || gpu::speaking(base) {
            return Err(
                "Local AI paused for dictation. Run it again when you finish speaking.".into(),
            );
        }
        if started.elapsed() >= Duration::from_secs(180) {
            return Err("The local AI took longer than 3 minutes.".into());
        }
        if let Ok(result) = tokio::time::timeout(Duration::from_millis(50), &mut future).await {
            return result;
        }
    }
}
async fn generate(host: &str, job: &Job) -> Result<String, String> {
    generate_for(host, job, Duration::from_secs(180)).await
}
async fn generate_for(host: &str, job: &Job, deadline: Duration) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(error)?;
    let request = async {
        let tags: Value = client
            .get(format!("{host}/api/tags"))
            .send()
            .await
            .map_err(|_| "Local AI: Ollama is not running.")?
            .error_for_status()
            .map_err(error)?
            .json()
            .await
            .map_err(error)?;
        if !tags["models"]
            .as_array()
            .is_some_and(|ms| ms.iter().any(|m| m["name"] == MODEL && stays_here(m)))
        {
            return Err("Local AI: local qwen3.5:4b is missing.".into());
        }
        let instructions = if job.kind == "task" {
            include_str!("../../local-ai/skills/task.md")
                .split("\n---\n")
                .last()
                .unwrap_or("")
                .trim()
                .to_owned()
        } else {
            let s = skill(&job.base.join("local-ai"), &job.kind)?;
            if job.text.chars().count() > s.most {
                return Err("Local AI: input exceeds this skill limit.".into());
            }
            s.text
        };
        let reply = client.post(format!("{host}/api/chat")).json(&json!({"model": MODEL, "stream": false, "think": false, "keep_alive": 0,
            "options": {"temperature": 0, "num_ctx": CONTEXT, "num_predict": 1500}, "messages": [{"role":"system","content":instructions},{"role":"user","content":job.text}]})).send().await.map_err(error)?;
        if !reply.status().is_success() {
            return Err(format!("Local AI: Ollama returned {}", reply.status()));
        }
        let reply: Value = reply.json().await.map_err(error)?;
        if reply["done_reason"] == "length"
            || reply["prompt_eval_count"]
                .as_u64()
                .is_some_and(|n| n + 1500 >= CONTEXT)
        {
            return Err("Local AI: source exceeds model context; nothing was shortened.".into());
        }
        let text = reply["message"]["content"].as_str().unwrap_or("").trim();
        if text.is_empty() || text.len() > 32000 {
            return Err("Local AI: empty or oversized answer.".into());
        }
        if job.kind == "task" {
            task_draft(&job.text, text)?;
        }
        Ok(text.to_owned())
    };
    let mut request = Box::pin(request);
    let started = Instant::now();
    loop {
        if job.cancel.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        if speech_requested() || gpu::speaking(&job.base) {
            return Err("speech".into());
        }
        if started.elapsed() >= deadline {
            return Err("Local AI: job timed out after 180 seconds.".into());
        }
        if let Ok(answer) = tokio::time::timeout(Duration::from_millis(50), &mut request).await {
            return answer;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_do_not_silently_shorten_source() {
        let source = json!({"project":"p","id":"one"});
        assert!(validate("summary", &"é".repeat(20000), &source).is_ok());
        assert!(validate("summary", &"a".repeat(20001), &source).is_err());
        assert!(validate("commit", "a", &source).is_err());
        assert!(validate("task", "a", &json!({"id":"one"})).is_err());
    }
    #[test]
    fn task_drafts_cannot_invent_or_reorder_words() {
        let input = "Fix menu. No, fix icon. Actually, leave it.";
        assert!(task_draft(
            input,
            r#"{"title":"Fix menu.","corrections":["No, fix icon.","Actually, leave it."]}"#
        )
        .is_ok());
        for text in [
            r#"{"title":"Fixed menu.","corrections":[]}"#,
            r#"{"title":"Fix menu.","corrections":["Actually, leave it.","No, fix icon."]}"#,
            r#"{"title":"Fix menu.","corrections":["No, fix icon.","No, fix icon."]}"#,
        ] {
            assert!(task_draft(input, text).is_err());
        }
    }
    #[test]
    fn task_is_disabled_until_exam_review() {
        assert!(!TASK_PASSED);
    }
}

#[cfg(test)]
mod queue_tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    fn job() -> Job {
        Job {
            id: 1,
            kind: "summary".into(),
            text: "41 passed, one failed".into(),
            source: json!({"project":"p","id":"one"}),
            status: "running".into(),
            draft: None,
            not_covered: json!([]),
            error: None,
            base: std::env::temp_dir().join("tx-local-queue-tests"),
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }
    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }
    fn server(cloud: bool, hang: bool) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            for n in 0..if cloud { 1 } else { 2 } {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut bytes = Vec::new();
                let mut buf = [0; 4096];
                loop {
                    let len = stream.read(&mut buf).unwrap();
                    if len == 0 {
                        break;
                    }
                    bytes.extend_from_slice(&buf[..len]);
                    if let Some(at) = bytes.windows(4).position(|b| b == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&bytes[..at]);
                        let size = head
                            .lines()
                            .find_map(|s| {
                                s.to_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|n| n.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if bytes.len() >= at + 4 + size {
                            break;
                        }
                    }
                }
                if n == 1 && hang {
                    std::thread::sleep(Duration::from_millis(400));
                    return;
                }
                let body=if n==0 {json!({"models":[{"name":MODEL,"size":3000000000_u64,"remote_host":if cloud {"https://ollama.com"} else {""}}]})} else {json!({"message":{"content":"Draft: one test failed."},"done_reason":"stop"})}.to_string();
                let response=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",body.len(),body);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (host, handle)
    }
    #[test]
    fn local_generation_returns_draft_and_cloud_never_gets_text() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(false);
        for cloud in [false, true] {
            let (host, server) = server(cloud, false);
            let result = runtime().block_on(generate(&host, &job()));
            assert_eq!(result.is_ok(), !cloud);
            if !cloud {
                assert_eq!(result.unwrap(), "Draft: one test failed.");
            }
            server.join().unwrap();
        }
    }
    #[test]
    fn cancellation_interrupts_a_pending_http_request() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(false);
        let (host, server) = server(false, true);
        let j = job();
        let cancel = j.cancel.clone();
        let trigger = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            cancel.store(true, Ordering::SeqCst);
        });
        let start = Instant::now();
        assert_eq!(
            runtime().block_on(generate(&host, &j)).unwrap_err(),
            "cancelled"
        );
        assert!(start.elapsed() < Duration::from_millis(350));
        trigger.join().unwrap();
        server.join().unwrap();
    }
    #[test]
    fn speech_interrupts_a_pending_http_request() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(false);
        let (host, server) = server(false, true);
        let trigger = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(100));
            speech(true);
        });
        let start = Instant::now();
        assert_eq!(
            runtime().block_on(generate(&host, &job())).unwrap_err(),
            "speech"
        );
        assert!(start.elapsed() < Duration::from_millis(350));
        trigger.join().unwrap();
        server.join().unwrap();
        speech(false);
    }
    #[test]
    fn manual_generation_yields_to_speech() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(true);
        let result = runtime().block_on(manual_wait(
            &std::env::temp_dir().join("tx-manual-test"),
            std::future::pending(),
        ));
        assert!(result.unwrap_err().contains("dictation"));
        speech(false);
    }
    #[test]
    fn one_window_cannot_release_another_windows_speech_reservation() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(false);
        reserve("window-a", true).unwrap();
        reserve("window-b", true).unwrap();
        reserve("window-a", false).unwrap();
        assert!(speech_requested());
        reserve("window-b", false).unwrap();
        assert!(!speech_requested());
        RESERVATIONS
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .insert("crashed".into(), Instant::now() - Duration::from_secs(1));
        assert!(!speech_requested());
    }
    #[test]
    fn a_job_deadline_interrupts_waiting_for_ollama() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(false);
        let (host, server) = server(false, true);
        let start = Instant::now();
        assert!(runtime()
            .block_on(generate_for(&host, &job(), Duration::from_millis(100)))
            .unwrap_err()
            .contains("timed out"));
        assert!(start.elapsed() < Duration::from_millis(350));
        server.join().unwrap();
    }
    #[test]
    fn bounded_queue_deduplicates_preserves_sources_and_scopes_cancellation() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        // Jobs that other tests cancelled end a moment later, and they count until then.
        for _ in 0..500 {
            if !queue().lock().unwrap().jobs.iter().any(|j| live(&j.status)) { break; }
            std::thread::sleep(Duration::from_millis(10));
        }
        speech(true);
        let base = std::env::temp_dir().join(format!("tx-queue-bound-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let request = |n| json!({"action":"enqueue","kind":"summary","text":" exact source \n","source":{"project":"queue-test","id":format!("id-{n}")}});
        let first = action(&base, &request(0)).unwrap();
        let mut changed = request(0);
        changed["text"] = json!("other evidence");
        assert!(action(&base, &changed).is_err());
        assert_eq!(action(&base, &request(0)).unwrap()["id"], first["id"]);
        for n in 1..LIMIT {
            action(&base, &request(n)).unwrap();
        }
        assert!(action(&base, &request(LIMIT)).is_err());
        let view = action(&base, &json!({"action":"jobs","project":"queue-test"})).unwrap();
        assert_eq!(view["jobs"].as_array().unwrap().len(), LIMIT);
        assert_eq!(view["jobs"][0]["text"], " exact source \n");
        assert!(action(
            &base,
            &json!({"action":"cancel","id":first["id"],"project":"wrong"})
        )
        .is_err());
        assert_eq!(
            action(&base, &json!({"action":"jobs","project":"wrong"})).unwrap()["jobs"],
            json!([])
        );
        for item in view["jobs"].as_array().unwrap() {
            action(
                &base,
                &json!({"action":"cancel","id":item["id"],"project":"queue-test"}),
            )
            .unwrap();
        }
        assert!(!action(&base,&json!({"action":"enqueue","kind":"task","text":"Fix it.","source":{"project":"queue-test","id":"task"}})).unwrap()["accepted"].as_bool().unwrap());
        action(&base, &json!({"action":"forget","project":"queue-test"})).unwrap();
        assert_eq!(
            action(&base, &json!({"action":"jobs","project":"queue-test"})).unwrap()["jobs"],
            json!([])
        );
        speech(false);
    }
}

/// Same private-file rule as Challenge, made stricter for background documentation.
fn file_reason(path: &str, text: &str) -> Option<&'static str> {
    let p = path.replace('\\', "/");
    let lower = p.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or("");
    if p.is_empty()
        || p.len() > 512
        || p.starts_with('/')
        || p.contains(':')
        || p.split('/').any(|s| s == "..")
    {
        return Some("invalid path");
    }
    if crate::challenge::private(&p)
        || p.split('/')
            .any(|s| s.to_ascii_lowercase().starts_with(".env"))
    {
        return Some("private file");
    }
    if lower.split('/').any(|s| {
        [
            "node_modules",
            "vendor",
            "target",
            "dist",
            "build",
            "generated",
            ".git",
            ".next",
            "coverage",
            "__pycache__",
        ]
        .contains(&s)
    }) || name.ends_with(".lock")
        || name.contains("lock.json")
        || name.contains("lock.yaml")
        || name.ends_with(".min.js")
        || name.ends_with(".map")
        || name.contains(".generated.")
        || name.ends_with(".g.cs")
    {
        return Some("generated or lock file");
    }
    let ext = name.rsplit('.').next().unwrap_or("");
    if ![
        "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "java", "kt", "swift", "c", "h",
        "cpp", "hpp", "cs", "css", "scss", "html", "md", "txt", "json", "toml", "yaml", "yml",
        "sql", "sh", "ps1", "rb", "php", "vue", "svelte",
    ]
    .contains(&ext)
        || text.contains('\0')
    {
        return Some("binary or unsupported file");
    }
    if text.trim().is_empty() {
        return Some("empty file");
    }
    if text.chars().count() > 20000 {
        return Some("over the input limit");
    }
    None
}
fn finished(base: &Path, given: &Value) -> Result<Value, String> {
    let source = &given["source"];
    validate("summary", given["text"].as_str().unwrap_or(""), source)?;
    let files = given["files"].as_array().ok_or("Missing changed files")?;
    if files.len() > 200 {
        return Err(
            "At most 200 changed-file entries can be considered; nothing was shortened.".into(),
        );
    }
    let total: usize = files
        .iter()
        .map(|f| f["text"].as_str().unwrap_or("").len())
        .sum();
    if total > 2 * 1024 * 1024 {
        return Err("Changed-file evidence exceeds 2 MiB; nothing was shortened.".into());
    }
    let mut files = files.iter().collect::<Vec<_>>();
    files.sort_by(|a, b| {
        a["path"]
            .as_str()
            .unwrap_or("")
            .cmp(b["path"].as_str().unwrap_or(""))
    });
    let (mut selected, mut omitted) = (Vec::new(), Vec::new());
    let mut seen = std::collections::HashSet::new();
    for file in files {
        let path = file["path"].as_str().unwrap_or("");
        let text = file["text"].as_str().unwrap_or("");
        let reason = file_reason(path, text)
            .or_else(|| (!seen.insert(path)).then_some("duplicate path"))
            .or_else(|| (selected.len() >= 3).then_some("three-file limit"));
        if let Some(reason) = reason {
            omitted.push(json!({"path":path,"reason":reason}));
        } else {
            selected.push(file);
        }
    }
    if serde_json::to_vec(&omitted).unwrap().len() > 65536 {
        return Err("Not-covered list exceeds its limit; nothing was shortened.".into());
    }
    let summary = action(
        base,
        &json!({"action":"enqueue","kind":"summary","text":given["text"],"source":source,"notCovered":omitted}),
    )?;
    let mut documents = Vec::new();
    for file in selected {
        let mut s = source.clone();
        s["path"] = file["path"].clone();
        documents.push(action(base,&json!({"action":"enqueue","kind":"document","text":file["text"],"source":s,"notCovered":omitted})).unwrap_or_else(|error|json!({"accepted":false,"reason":error})));
    }
    Ok(
        json!({"summary":summary,"documents":documents,"notCovered":omitted,"selectionRule":"First three eligible paths in case-sensitive lexical order"}),
    )
}
#[cfg(test)]
mod coverage_tests {
    use super::*;
    #[test]
    fn finished_same_source_and_revision_is_refused() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(true);
        let base = std::env::temp_dir().join(format!("tx-finished-dup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let given = json!({"source":{"project":"dup","id":"t1:r1","taskId":"t1","revision":"r1"},"text":"What you asked:\nRename cart.ts.","files":[]});
        let first = finished(&base, &given).unwrap();
        assert_eq!(first["summary"]["accepted"], true);
        assert_ne!(first["summary"]["duplicate"], true);
        let second = finished(&base, &given).unwrap();
        assert_eq!(second["summary"]["duplicate"], true);
        assert_eq!(second["summary"]["id"], first["summary"]["id"]);
        // All tests share one queue.
        action(&base, &json!({"action":"forget","project":"dup"})).unwrap();
        speech(false);
        let _ = fs::remove_dir_all(&base);
    }
    #[test]
    fn forget_one_task_leaves_the_other_task() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(true);
        let base = std::env::temp_dir().join(format!("tx-forget-task-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        for (id, task) in [("t1:r1", "t1"), ("t2:r2", "t2")] {
            finished(&base, &json!({"source":{"project":"forget-one","id":id,"taskId":task,"revision":"r1"},"text":"What you asked:\nDo it.","files":[]})).unwrap();
        }
        action(&base, &json!({"action":"forget","project":"forget-one","taskId":"t1"})).unwrap();
        let left = action(&base, &json!({"action":"jobs","project":"forget-one"})).unwrap();
        let jobs = left["jobs"].as_array().unwrap();
        assert!(jobs.iter().all(|j| j["source"]["taskId"] != "t1" && j["source"]["id"] != "t1:r1"));
        assert!(jobs.iter().any(|j| j["source"]["taskId"] == "t2" || j["source"]["id"] == "t2:r2"));
        action(&base, &json!({"action":"forget","project":"forget-one"})).unwrap();
        speech(false);
        let _ = fs::remove_dir_all(&base);
    }
    #[test]
    fn forty_files_make_only_three_document_jobs_and_list_every_omission() {
        let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        speech(true);
        let base = std::env::temp_dir().join(format!("tx-docs-cap-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let files = (0..40)
            .map(|n| json!({"path":format!("src/{n:02}.ts"),"text":"export const n=1;"}))
            .collect::<Vec<_>>();
        let result=finished(&base,&json!({"source":{"project":"coverage","id":"task","revision":"r1"},"text":"Changed files","files":files})).unwrap();
        assert_eq!(result["documents"].as_array().unwrap().len(), 3);
        assert_eq!(result["notCovered"].as_array().unwrap().len(), 37);
        action(&base, &json!({"action":"forget","project":"coverage"})).unwrap();
        speech(false);
    }
    #[test]
    fn background_documentation_excludes_private_generated_and_binary_inputs() {
        for path in [
            ".env",
            ".env.example",
            "x/id_rsa",
            "cert.pem",
            "package-lock.json",
            "Cargo.lock",
            "src/generated/x.ts",
            "dist/main.js",
            "photo.png",
            "src/a.min.js",
        ] {
            assert!(file_reason(path, "text").is_some(), "{path}");
        }
        assert!(file_reason("src/menu.ts", "code").is_none());
        assert!(file_reason("src/menu.ts", "\0binary").is_some());
    }
}

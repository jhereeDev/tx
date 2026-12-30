//! Optional local display feed. No remote routes, persisted text, or text logging.
use crate::terminal_bridge::{self as bridge, Config};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const BODY: usize = 256 * 1024;
const DELTA: usize = 64 * 1024;
#[derive(Clone, Debug, Serialize)]
pub struct Event {
    pub id: u64,
    pub message: String,
    pub index: u64,
    pub delta: String,
    #[serde(rename = "final")]
    pub final_batch: bool,
}
#[derive(Clone)]
struct Admission {
    token: String,
    base: PathBuf,
    project: PathBuf,
}
struct Batch {
    id: u64,
    token: String,
    body: Value,
}
type Sink = Arc<dyn Fn(&Path, Event) + Send + Sync>;
struct Server {
    port: u16,
    entries: Arc<Mutex<HashMap<u64, Admission>>>,
    stopped: Arc<AtomicBool>,
}
static SERVER: Mutex<Option<Server>> = Mutex::new(None);
static VERSIONS: Mutex<Vec<(PathBuf, u64, bool)>> = Mutex::new(Vec::new());

pub fn install(sink: Sink) {
    if let Ok(mut server) = SERVER.lock() {
        if server.is_none() {
            *server = Server::start(sink).ok();
        }
    }
}
pub fn remove(id: u64) {
    if let Ok(server) = SERVER.lock() {
        if let Some(server) = server.as_ref() {
            if let Ok(mut entries) = server.entries.lock() {
                entries.remove(&id);
            }
        }
    }
}
fn supported(version: &str) -> bool {
    let Some(word) = version.split_whitespace().next() else {
        return false;
    };
    let Ok(version) = semver::Version::parse(word) else {
        return false;
    };
    version.major == 2 && version >= semver::Version::new(2, 1, 358) && version.pre.is_empty()
}
/// Probe once per executable revision, before adding an event older CLIs might warn about.
fn capable(root: &Path) -> bool {
    let Ok(program) = crate::agent_process::resolve_builtin("claude", root) else {
        return false;
    };
    let Ok(meta) = std::fs::metadata(&program) else {
        return false;
    };
    let stamp = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |t| t.as_secs())
        ^ meta.len();
    let Ok(mut cache) = VERSIONS.lock() else {
        return false;
    };
    if let Some((_, _, yes)) = cache.iter().find(|(p, s, _)| p == &program && *s == stamp) {
        return *yes;
    }
    let request = crate::agent_process::Request {
        program: program.clone(),
        args: vec!["--version".into()],
        cwd: root.into(),
        env: [
            "PATH",
            "SystemRoot",
            "WINDIR",
            "HOME",
            "USERPROFILE",
            "TEMP",
            "TMP",
            "PATHEXT",
        ]
        .into_iter()
        .filter_map(|k| std::env::var(k).ok().map(|v| (k.into(), v)))
        .collect(),
        remove_env: vec![],
        stdin: String::new(),
        timeout_seconds: 2,
    };
    let yes = crate::agent_process::run(request, Arc::new(AtomicBool::new(false)))
        .is_ok_and(|r| r.exit_code == 0 && supported(&r.stdout));
    cache.retain(|(p, _, _)| p != &program);
    if cache.len() >= 8 {
        cache.remove(0);
    }
    cache.push((program, stamp, yes));
    yes
}
/// Scope loopback bypass to the launched CLI; do not change global proxy settings.
pub fn local_environment(environment: &mut Option<std::collections::BTreeMap<String, String>>) {
    let environment = environment.get_or_insert_with(|| {
        std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect()
    });
    let existing = [environment.get("NO_PROXY"), environment.get("no_proxy")]
        .into_iter()
        .flatten()
        .cloned()
        .collect::<Vec<_>>()
        .join(",");
    let value = if existing.is_empty() {
        "127.0.0.1,localhost,::1".to_string()
    } else {
        format!("{existing},127.0.0.1,localhost,::1")
    };
    environment.insert("NO_PROXY".into(), value.clone());
    environment.insert("no_proxy".into(), value);
}
/// This is called only while writing TX's own per-session settings, never the user's settings.
pub fn hook(base: &Path, config: &Config) -> Option<Value> {
    if SERVER.lock().ok()?.is_none() {
        return None;
    }
    if !capable(config.at()) {
        return None;
    }
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    let token = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let server = SERVER.lock().ok()?;
    let server = server.as_ref()?;
    server.entries.lock().ok()?.insert(
        config.session,
        Admission {
            token: token.clone(),
            base: base.into(),
            project: config.workspace.clone(),
        },
    );
    Some(
        json!({"type":"http","url":format!("http://127.0.0.1:{}/display/{}",server.port,config.session),"headers":{"X-TX-Display":token},"timeout":0.25,"onFailure":"continue"}),
    )
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        // Wake a blocking accept so this listener is released without a polling loop.
        let _ = TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], self.port)),
            Duration::from_millis(20),
        );
    }
}
impl Server {
    fn start(sink: Sink) -> std::io::Result<Self> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();

        let entries = Arc::new(Mutex::new(HashMap::<u64, Admission>::new()));
        let stopped = Arc::new(AtomicBool::new(false));
        let (send, recv) = mpsc::sync_channel::<Batch>(32);
        let own = entries.clone();
        let stop = stopped.clone();
        thread::spawn(move || {
            let mut order: HashMap<(u64, String, String), (u64, bool)> = HashMap::new();
            while !stop.load(Ordering::Acquire) {
                let Ok(batch) = recv.recv_timeout(Duration::from_millis(100)) else {
                    continue;
                };
                let Some(entry) = snapshot(&own, &batch) else {
                    continue;
                };
                let Some(event) = event(batch.id, &batch.body) else {
                    continue;
                };
                if !bridge::owns(batch.id)
                    || bridge::config(&entry.base, batch.id)
                        .is_none_or(|c| c.workspace != entry.project || c.provider != "claude")
                {
                    continue;
                }
                let Some(conversation) = bridge::conversation(&entry.base, batch.id) else {
                    continue;
                };
                if batch.body["session_id"] != conversation {
                    continue;
                }
                // Recheck removal/replacement after filesystem reads; only dispatch holds admission.
                let Ok(entries) = own.lock() else {
                    continue;
                };
                if entries
                    .get(&batch.id)
                    .is_none_or(|e| e.token != entry.token)
                {
                    continue;
                }
                let key = (batch.id, conversation, event.message.clone());
                if order
                    .get(&key)
                    .is_some_and(|(index, done)| *done || event.index <= *index)
                {
                    continue;
                }
                if order.len() >= 256 {
                    order.clear();
                }
                order.insert(key, (event.index, event.final_batch));
                // Admission remains held through dispatch: remove cannot return while an admitted event is dispatched.
                sink(&entry.project, event);
            }
        });
        let own = entries.clone();
        let stop = stopped.clone();
        thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, address)) if address.ip().is_loopback() => {
                        if !stop.load(Ordering::Acquire) {
                            serve(stream, port, &own, &send);
                        }
                    }
                    Ok(_) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2))
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            port,
            entries,
            stopped,
        })
    }
}
fn snapshot(entries: &Mutex<HashMap<u64, Admission>>, batch: &Batch) -> Option<Admission> {
    entries
        .lock()
        .ok()?
        .get(&batch.id)
        .filter(|e| e.token == batch.token)
        .cloned()
}
fn event(id: u64, value: &Value) -> Option<Event> {
    if value["hook_event_name"] != "MessageDisplay"
        || !bridge::conversation_ok(value["turn_id"].as_str()?)
        || !bridge::conversation_ok(value["message_id"].as_str()?)
    {
        return None;
    }
    let delta = value["delta"].as_str()?;
    if delta.len() > DELTA {
        return None;
    }
    let index = value["index"].as_u64()?;
    if index > 1_000_000 {
        return None;
    }
    Some(Event {
        id,
        message: value["message_id"].as_str()?.into(),
        index,
        delta: delta.into(),
        final_batch: value["final"].as_bool()?,
    })
}
fn serve(
    mut stream: TcpStream,
    port: u16,
    entries: &Mutex<HashMap<u64, Admission>>,
    send: &SyncSender<Batch>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(100)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(50)));
    let batch = receive(&mut stream, port, entries);
    if let Some(batch) = batch {
        let _ = send.try_send(batch);
    }
    // Never transform display text, add model context, redirect, or reflect input into an error.
    let _=stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
}
fn receive(
    stream: &mut TcpStream,
    port: u16,
    entries: &Mutex<HashMap<u64, Admission>>,
) -> Option<Batch> {
    let deadline = Instant::now() + Duration::from_millis(150);
    let mut data = Vec::new();
    let end;
    loop {
        if Instant::now() > deadline || data.len() > 8192 {
            return None;
        }
        let mut part = [0; 1024];
        let n = stream.read(&mut part).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&part[..n]);
        if let Some(n) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            end = n + 4;
            break;
        }
    }
    let header = std::str::from_utf8(&data[..end]).ok()?;
    let mut lines = header.split("\r\n");
    let request = lines
        .next()?
        .strip_prefix("POST /display/")?
        .strip_suffix(" HTTP/1.1")?;
    let id = request.parse::<u64>().ok()?;
    let mut fields = HashMap::new();
    for line in lines.filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(':')?;
        if fields
            .insert(name.to_ascii_lowercase(), value.trim())
            .is_some()
        {
            return None;
        }
    }
    if fields.contains_key("origin")
        || fields.contains_key("transfer-encoding")
        || fields.get("host")? != &format!("127.0.0.1:{port}")
        || !fields.get("content-type")?.starts_with("application/json")
    {
        return None;
    }
    let token = fields.get("x-tx-display")?.to_string();
    {
        let entries = entries.try_lock().ok()?;
        if entries.get(&id)?.token != token {
            return None;
        }
    }
    let length = fields.get("content-length")?.parse::<usize>().ok()?;
    if length > BODY {
        return None;
    }
    while data.len() < end + length {
        if Instant::now() > deadline {
            return None;
        }
        let mut part = [0; 4096];
        let remaining = (end + length - data.len()).min(part.len());
        let n = stream.read(&mut part[..remaining]).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&part[..n]);
    }
    let body = serde_json::from_slice(&data[end..end + length]).ok()?;
    Some(Batch { id, token, body })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn payload() -> Value {
        json!({"hook_event_name":"MessageDisplay","turn_id":"7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5","message_id":"7c51e1bb-fcdc-4f7a-baa8-a572e2053ca6","index":0,"delta":"A synthetic line.\n","final":false})
    }
    #[test]
    fn public_shape_is_small_and_final_empty_batch_is_kept() {
        let mut v = payload();
        v["delta"] = "".into();
        v["final"] = true.into();
        let e = event(2, &v).unwrap();
        assert!(e.final_batch && e.delta.is_empty());
        let keys = serde_json::to_value(e).unwrap();
        assert_eq!(keys.as_object().unwrap().len(), 5);
    }
    #[test]
    fn only_known_cli_versions_get_the_new_event() {
        assert!(supported("2.1.358 (Claude Code)"));
        assert!(!supported("2.1.357 (Claude Code)"));
        assert!(!supported("3.0.0"));
        assert!(!supported("unknown"));
    }
    fn request(port: u16, token: &str, body: &Value) -> String {
        let text = body.to_string();
        format!("POST /display/1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nX-TX-Display: {token}\r\nContent-Length: {}\r\n\r\n{text}",text.len())
    }
    #[test]
    fn local_delivery_returns_no_transform_and_needs_no_ui_reply() {
        let server = Server::start(Arc::new(|_, _| {})).unwrap();
        server.entries.lock().unwrap().insert(
            1,
            Admission {
                token: "fixture-token".into(),
                base: PathBuf::new(),
                project: PathBuf::new(),
            },
        );
        let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        stream
            .write_all(request(server.port, "fixture-token", &payload()).as_bytes())
            .unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.ends_with("\r\n\r\n{}"));
        assert!(!answer.contains("synthetic"));
    }
    #[test]
    fn a_real_session_registration_delivers_public_text_in_order() {
        let root = std::env::temp_dir().join(format!("tx-live-fixture-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let base = root.join("sessions");
        let id = 84_444;
        bridge::attach(
            &base,
            id,
            &root,
            None,
            "claude",
            None,
            vec![],
            None,
            &mut vec![],
        )
        .unwrap();
        let project = bridge::config(&base, id).unwrap().workspace;
        let session = "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5";
        bridge::remember(&bridge::session_dir(&base, id), session);
        let (send, received) = mpsc::channel();
        let server = Server::start(Arc::new(move |_, e| {
            let _ = send.send(e);
        }))
        .unwrap();
        server.entries.lock().unwrap().insert(
            id,
            Admission {
                token: "fixture-token".into(),
                base: base.clone(),
                project,
            },
        );
        let mut value = payload();
        value["session_id"] = session.into();
        for index in 0..2 {
            value["index"] = index.into();
            value["final"] = (index == 1).into();
            let message = request(server.port, "fixture-token", &value)
                .replace("/display/1 ", &format!("/display/{id} "));
            let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
            stream.write_all(message.as_bytes()).unwrap();
            let mut response = vec![];
            stream.read_to_end(&mut response).unwrap();
            let event = received.recv_timeout(Duration::from_secs(1)).unwrap();
            assert_eq!(event.id, id);
            assert_eq!(event.index, index);
            assert_eq!(event.final_batch, index == 1);
            assert_eq!(event.delta, "A synthetic line.\n");
        }
        drop(server);
        bridge::release(id);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn loopback_bypass_preserves_existing_proxy_exceptions() {
        let mut env = Some(std::collections::BTreeMap::from([
            ("NO_PROXY".into(), "example.test".into()),
            ("HTTPS_PROXY".into(), "fixture-proxy".into()),
        ]));
        local_environment(&mut env);
        let env = env.unwrap();
        assert_eq!(env["HTTPS_PROXY"], "fixture-proxy");
        assert!(env["NO_PROXY"].contains("example.test"));
        assert!(env["NO_PROXY"].contains("127.0.0.1"));
        assert_eq!(env["NO_PROXY"], env["no_proxy"]);
    }
    #[test]
    fn admission_snapshot_does_not_keep_the_registry_locked_for_file_reads() {
        let entries = Mutex::new(HashMap::from([(
            1,
            Admission {
                token: "fixture-token".into(),
                base: "fixture-base".into(),
                project: "fixture-project".into(),
            },
        )]));
        let batch = Batch {
            id: 1,
            token: "fixture-token".into(),
            body: payload(),
        };
        let copied = snapshot(&entries, &batch).unwrap();
        let mut unlocked = entries
            .try_lock()
            .expect("filesystem reads must not hold admission");
        assert_eq!(copied.base, PathBuf::from("fixture-base"));
        unlocked.remove(&1);
        drop(unlocked);
        assert!(snapshot(&entries, &batch).is_none());
    }
    #[test]
    #[ignore]
    fn transport_measurement() {
        let server = Server::start(Arc::new(|_, _| {})).unwrap();
        server.entries.lock().unwrap().insert(
            1,
            Admission {
                token: "fixture-token".into(),
                base: PathBuf::new(),
                project: PathBuf::new(),
            },
        );
        let start = Instant::now();
        for _ in 0..40 {
            let mut s = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
            s.write_all(request(server.port, "fixture-token", &payload()).as_bytes())
                .unwrap();
            let mut out = vec![];
            s.read_to_end(&mut out).unwrap();
        }
        let http = start.elapsed();
        let start = Instant::now();
        for _ in 0..40 {
            assert!(std::process::Command::new(std::env::current_exe().unwrap())
                .arg("--list")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .unwrap()
                .success());
        }
        println!("40 synthetic batches: loopback {:?}; test executable launch baseline {:?}. Not native Windows or Claude latency.",http,start.elapsed());
    }
}

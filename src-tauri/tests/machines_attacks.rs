//! Task 114: ordinary recovery and reliability acceptance tests.
//! No live network, Tailscale, providers, installed TX, or misuse reproduction.
use lean_ide::{
    machines::{fail, Clock, Coordinator, Emit, Result},
    machines_store::{Lease, MemoryStore, Storage, Store, Transaction},
    remote_access::Network,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering}, Arc, Mutex},
    time::Duration,
};

#[derive(Default)]
struct FakeClock(AtomicU64);
impl Clock for FakeClock {
    fn now(&self) -> Duration { Duration::from_secs(self.0.load(Ordering::SeqCst)) }
    fn unix_seconds(&self) -> u64 { 1_800_000_000 + self.now().as_secs() }
}

#[derive(Default)]
struct FaultStore {
    memory: MemoryStore,
    fail_save: AtomicBool,
    saves: AtomicUsize,
}
struct FaultTransaction<'a> {
    inner: Box<dyn Transaction + 'a>,
    store: &'a FaultStore,
}
impl Transaction for FaultTransaction<'_> {
    fn load(&self) -> Result<Option<Value>> { self.inner.load() }
    fn save(&self, value: &Value) -> Result<()> {
        self.store.saves.fetch_add(1, Ordering::SeqCst);
        if self.store.fail_save.load(Ordering::SeqCst) { return Err(fail("storage")); }
        self.inner.save(value)
    }
}
impl Storage for FaultStore {
    fn transaction(&self) -> Result<Box<dyn Transaction + '_>> {
        Ok(Box::new(FaultTransaction { inner: self.memory.transaction()?, store: self }))
    }
    fn share(&self, label: &str) -> Result<Box<dyn Lease>> { self.memory.share(label) }
}
impl FaultStore {
    fn snapshot(&self) -> Value { self.memory.transaction().unwrap().load().unwrap().unwrap() }
}

type Events = Arc<Mutex<Vec<(String, Value)>>>;
fn open(store: Arc<dyn Storage>, clock: Arc<FakeClock>, events: Events) -> Result<Arc<Coordinator>> {
    let emit: Arc<Emit> = Arc::new(move |name, value| events.lock().unwrap().push((name.into(), value)));
    Coordinator::with(store, clock, emit, Arc::new(|_, _, _| None))
}
fn net() -> Network {
    Network { host: "fixture.tail.test".into(), owner: "user@test.invalid".into(), name: "fixture".into(), id: "fixture-network".into() }
}
fn project(host: &Coordinator, path: &str, remember: bool) -> String {
    let v = host.local(&json!({"action":"project", "project":path, "name":path.rsplit('/').next().unwrap(), "shared":true, "remember":remember})).unwrap();
    v["projects"].as_array().unwrap().iter().find(|p| p["name"] == path.rsplit('/').next().unwrap()).unwrap()["id"].as_str().unwrap().into()
}
fn pair(host: &Coordinator, project: &str, id: &str, digit: char) -> String {
    let code = host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
    let key = digit.to_string().repeat(64); // Synthetic fixture credential, never a real login.
    let pending = host.receive(&json!({"action":"pair_request", "code":code, "machine":{"id":id,"name":id}}), &key).unwrap();
    host.local(&json!({"action":"pair_decide", "ticket":pending["ticket"], "allow":true, "grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();
    assert_eq!(host.receive(&json!({"action":"pair_poll","ticket":pending["ticket"]}), &key).unwrap()["state"], "paired");
    key
}
fn no_input(events: &Events) {
    assert!(events.lock().unwrap().iter().all(|(name, _)| name != "machines-input"));
}

#[test]
fn restart_defaults_off_and_keeps_saved_identity_and_grants() {
    let store = Arc::new(FaultStore::default());
    let events = Events::default();
    let host = open(store.clone(), Arc::default(), events.clone()).unwrap();
    host.enable(net()).unwrap();
    let id = project(&host, "/fixture/normal", false);
    pair(&host, &id, "laptop", 'a');
    let before = host.view().unwrap();
    drop(host);
    let restored = open(store, Arc::default(), events.clone()).unwrap();
    let after = restored.view().unwrap();
    assert_eq!(after["machine"]["id"], before["machine"]["id"]);
    assert_eq!(after["grants"], before["grants"]);
    assert_eq!(after["on"], false);
    assert_eq!(after["projects"][0]["shared"], false);
    assert!(restored.remembered_network("/fixture/normal").unwrap().is_none());
    no_input(&events);
}

#[test]
fn opted_in_project_restores_existing_grants_after_explicit_network_setup() {
    let store = Arc::new(FaultStore::default());
    let events = Events::default();
    let host = open(store.clone(), Arc::default(), events.clone()).unwrap();
    host.enable(net()).unwrap();
    project(&host, "/fixture/manual", false);
    let remembered = project(&host, "/fixture/remembered", true);
    pair(&host, &remembered, "laptop", 'b');
    let grants = host.view().unwrap()["grants"].clone();
    drop(host);
    let restored = open(store, Arc::default(), events.clone()).unwrap();
    assert_eq!(restored.view().unwrap()["on"], false);
    assert_eq!(restored.remembered_network("/fixture/remembered").unwrap(), Some(("fixture-network".into(), "user@test.invalid".into())));
    restored.enable(net()).unwrap(); // In-process coordinator only; no listener or Serve.
    let v = restored.restore_project("/fixture/remembered", || true).unwrap();
    assert_eq!(v["grants"], grants);
    for p in v["projects"].as_array().unwrap() {
        assert_eq!(p["shared"], p["id"] == remembered);
    }
    no_input(&events);
}

#[test]
fn failed_project_save_preserves_the_durable_snapshot() {
    let store = Arc::new(FaultStore::default());
    let events = Events::default();
    let host = open(store.clone(), Arc::default(), events.clone()).unwrap();
    host.enable(net()).unwrap();
    project(&host, "/fixture/normal", false);
    let before = store.snapshot();
    store.fail_save.store(true, Ordering::SeqCst);
    let result = host.local(&json!({"action":"project", "project":"/fixture/normal", "name":"normal", "shared":true, "remember":true}));
    assert_eq!(result.unwrap_err().code, "storage");
    assert_eq!(store.snapshot(), before);
    store.fail_save.store(false, Ordering::SeqCst);
    assert_eq!(host.view().unwrap()["projects"][0]["shared"], false);
    assert_eq!(host.view().unwrap()["projects"][0]["remember"], false);
    no_input(&events);
}

#[test]
fn failed_initial_save_returns_storage_error_without_events() {
    let store = Arc::new(FaultStore::default());
    store.fail_save.store(true, Ordering::SeqCst);
    let events = Events::default();
    let result = open(store.clone(), Arc::default(), events.clone());
    assert!(matches!(result, Err(e) if e.code == "storage"));
    assert!(store.memory.transaction().unwrap().load().unwrap().is_none());
    assert!(events.lock().unwrap().is_empty());
}

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("tx-machines-recovery-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        fs::create_dir(&p).unwrap(); // Never reuse or remove a pre-existing directory.
        Self(p)
    }
}
impl Drop for Temp { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

#[test]
fn damaged_disposable_store_is_not_replaced() {
    let dir = Temp::new();
    let store = Arc::new(Store::open(&dir.0).unwrap());
    let path = dir.0.join("machines-v1/state.json");
    let broken = b"{incomplete metadata";
    fs::write(&path, broken).unwrap();
    let events = Events::default();
    assert!(matches!(open(store, Arc::default(), events.clone()), Err(e) if e.code == "storage"));
    assert_eq!(fs::read(path).unwrap(), broken);
    assert!(events.lock().unwrap().is_empty());
}

#[test]
fn two_ordinary_controllers_read_the_same_published_session() {
    let clock = Arc::new(FakeClock::default());
    let events = Events::default();
    let host = open(Arc::new(FaultStore::default()), clock.clone(), events.clone()).unwrap();
    host.enable(net()).unwrap();
    let p = project(&host, "/fixture/shared", false);
    let first = pair(&host, &p, "laptop", 'c');
    let second = pair(&host, &p, "tablet", 'd');
    let publish = || host.local(&json!({"action":"publish", "project_id":p, "ais":[{"terminal_id":1,"name":"Fixture AI","provider":"codex","status":"ready","screen":1,"text":"Public fixture output"}]})).unwrap();
    publish();
    let list = host.receive(&json!({"action":"list"}), &first).unwrap();
    let session = list["ais"][0]["id"].clone();
    for key in [&first, &second] {
        assert_eq!(host.receive(&json!({"action":"session","session_id":session}), key).unwrap()["text"], "Public fixture output");
    }
    // A normal host feed refresh after a long idle interval, without real sleep.
    clock.0.store(900, Ordering::SeqCst);
    publish();
    let latest = host.receive(&json!({"action":"list"}), &first).unwrap();
    assert_eq!(latest["ais"][0]["id"], session);
    // The start of the host, then the time.
    assert!(latest["ais"][0]["request_epoch"].as_str().unwrap().ends_with(&format!(".{}", clock.unix_seconds()/600)));
    no_input(&events);
}

struct Connection {
    host: Arc<Coordinator>,
    client: Arc<Coordinator>,
    network: lean_ide::machines_net::Network,
    clock: Arc<FakeClock>,
    peer: Value,
    project: String,
    events: Events,
}
impl Connection {
    fn new() -> Self {
        let clock = Arc::new(FakeClock::default());
        let events = Events::default();
        let host = open(Arc::new(FaultStore::default()), clock.clone(), events.clone()).unwrap();
        let client = open(Arc::new(FaultStore::default()), clock.clone(), Events::default()).unwrap();
        host.enable(net()).unwrap();
        let project = project(&host, "/fixture/connected", false);
        let network = lean_ide::machines_net::Network::parse(&json!({"BackendState":"Running", "Self":{"UserID":1,"DNSName":"laptop.test.ts.net."}, "User":{"1":{"LoginName":"user@test.invalid"}}, "CurrentTailnet":{"StableID":"fixture-network","Name":"fixture"}, "Peer":{}})).unwrap();
        let code = host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
        let send = |_: &str, key: &str, body: &Value| host.receive(body, key);
        let pending = client.client_with(&json!({"action":"pair_request", "address":"http://fixture.tail.test:47832", "code":code, "name":"Laptop"}), &network, send).unwrap();
        host.local(&json!({"action":"pair_decide", "ticket":pending["ticket"], "allow":true, "grants":[{"project_id":project,"permission":"control","start":false}]})).unwrap();
        let paired = client.client_with(&json!({"action":"pair_poll","ticket":pending["ticket"]}), &network, send).unwrap();
        Self { host, client, network, clock, peer: paired["peer"]["id"].clone(), project, events }
    }
    fn publish(&self) {
        self.host.local(&json!({"action":"publish", "project_id":self.project, "ais":[{"terminal_id":5,"name":"Fixture","provider":"codex","status":"ready","screen":1,"text":"Output"}]})).unwrap();
    }
    fn list(&self) -> Value {
        self.client.client_with(&json!({"action":"list","peer_id":self.peer}), &self.network, |_, key, body| self.host.receive(body, key)).unwrap()
    }
}

#[test]
fn dropped_read_marks_unreachable_and_reconnect_uses_existing_session() {
    let c = Connection::new();
    c.publish();
    let before = c.list();
    let calls = AtomicUsize::new(0);
    let result = c.client.client_with(&json!({"action":"list","peer_id":c.peer}), &c.network, |_, _, _| {
        calls.fetch_add(1, Ordering::SeqCst);
        Err(fail("unreachable"))
    });
    assert_eq!(result.unwrap_err().code, "unreachable");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(c.client.view().unwrap()["peers"][0]["state"], "unreachable");
    c.clock.0.store(3600, Ordering::SeqCst); // Simulated sleep; no real wait.
    c.publish();
    let after = c.list();
    assert_eq!(after["ais"][0]["id"], before["ais"][0]["id"]);
    assert_eq!(c.client.view().unwrap()["peers"][0]["state"], "paired");
    no_input(&c.events);
}

#[test]
fn disconnected_prompt_returns_uncertain_without_automatic_retry() {
    let c = Connection::new();
    c.publish();
    let list = c.list();
    let session = &list["ais"][0];
    let calls = AtomicUsize::new(0);
    let result = c.client.client_with(&json!({"action":"prompt", "peer_id":c.peer, "session_id":session["id"], "request_id":format!("{}:fixture-action",session["request_epoch"]), "text":"A normal fixture prompt"}), &c.network, |_, _, _| {
        calls.fetch_add(1, Ordering::SeqCst);
        Err(fail("unreachable"))
    }).unwrap();
    assert_eq!(result["state"], "uncertain");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(c.client.view().unwrap()["peers"][0]["state"], "unreachable");
    no_input(&c.events);
}

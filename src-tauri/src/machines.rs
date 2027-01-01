//! Two installations belonging to one user. The host owns authorization and delivery lifetimes.
use crate::machines_store::{Lease, Storage, Store, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Serialize)]
pub struct Error {
    pub code: String,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, Error>;
pub fn fail(code: &str) -> Error {
    Error {
        code: code.into(),
        message: match code {
            "host_busy" => "Another TX window owns Machines. Use that window.",
            "network_changed" => "Check your personal Tailscale network again.",
            "link_key_damaged" => "TX cannot read this PC's Link key. Close TX, restore its link-key file from a backup or move the damaged file aside, then pair again.",
            "storage" => "TX could not safely read or save machine permissions.",
            "unsupported" => "This action is not available in this slice.",
            "unreachable" => "The other machine could not be reached.",
            "conflict" => "This request ID already belongs to another action.",
            "restarted" => "This PC was restarted, look at the AI first",
            "already_paired" => "Remove this machine first, then pair again.",
            "stale_screen" => "Refresh the complete question before answering.",
            "expired" => "This request expired. Look at the current state.",
            "not_shared" => "This project is not shared.",
            "not_paired" => "Pair these machines first.",
            "busy" => "Wait for the pending request to finish.",
            "denied" => "This machine does not have permission for that action.",
            _ => "TX could not complete this machine request.",
        }
        .into(),
    }
}
pub fn envelope(result: Result<Value>) -> Value {
    match result {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(error) => json!({"ok":false,"error":error}),
    }
}
/// The actual pair-request IPC payload. Kept callable so UI contract fixtures exercise this serializer.
pub fn pairing_response(ticket: &str, host: &Value, digits: &str) -> Value {
    let result = json!({"ticket":ticket,"host":host,"digits":digits});
    result
}
pub(crate) fn random() -> Result<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|_| fail("internal"))?;
    Ok(b.iter().map(|b| format!("{b:02x}")).collect())
}
fn computer_name() -> String {
    let raw = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "My TX".into());
    raw.chars().filter(|c| !c.is_control()).take(120).collect()
}
fn confirmation(ticket: &str, host: &str, peer: &str, key_hash: &str) -> String {
    let digest =
        Sha256::digest(serde_json::to_vec(&[ticket, host, peer, key_hash]).unwrap_or_default());
    format!(
        "{:06}",
        u32::from_be_bytes(digest[..4].try_into().unwrap()) % 1_000_000
    )
}
fn hash(s: &str) -> String {
    Sha256::digest(s.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn equal(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |n, (a, b)| n | (a ^ b)) == 0
}
fn text(v: &Value, key: &str, max: usize) -> Result<String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
        .map(str::to_owned)
        .ok_or_else(|| fail("invalid_request"))
}
fn name(v: &Value, key: &str) -> Result<String> {
    text(v, key, 120)
}
fn plain(s: &str) -> bool {
    !s.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
}

#[derive(Clone, Serialize, Deserialize)]
struct Project {
    id: String,
    name: String,
    path: String,
    remember: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Inbound {
    #[serde(default)]
    link_endpoint: Option<String>,
    network: String,
    owner: String,
    peer_id: String,
    name: String,
    key_hash: String,
    grants: Vec<Grant>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Grant {
    project_id: String,
    permission: String,
    start: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Peer {
    id: String,
    name: String,
    address: String,
    network: String,
    owner: String,
    #[serde(default)]
    sealed: Vec<u8>,
}
#[derive(Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    network: Option<String>,
    #[serde(default)]
    owner: Option<String>,
    version: u32,
    machine: Value,
    projects: Vec<Project>,
    inbound: Vec<Inbound>,
    peers: Vec<Peer>,
}
struct Pair {
    link_endpoint: Option<String>,
    network: String,
    owner: String,
    machine: Value,
    key_hash: String,
    born: Duration,
    answer: Option<bool>,
}
struct Attempt {
    address: String,
    network: String,
    host: Value,
    key: String,
    born: Duration,
}
struct Session {
    value: Value,
    terminal: u64,
    updated: Duration,
}
struct Pending {
    peer: String,
    session: String,
    fingerprint: String,
    token: String,
    born: Duration,
    screen: Option<u64>,
    sender: Option<mpsc::SyncSender<Value>>,
    outcome: Option<Value>,
}
struct Inner {
    saved: Saved,
    on: bool,
    network: Option<crate::remote_access::Network>,
    shared: Vec<String>,
    code: Option<(String, Duration, u8, bool)>,
    link_address: Option<String>,
    pairs: HashMap<String, Pair>,
    attempts: HashMap<String, Attempt>,
    keys: HashMap<String, String>,
    peer_states: HashMap<String, String>,
    current: Option<String>,
    sessions: HashMap<String, Session>,
    requests: HashMap<String, Pending>,
}
pub trait Clock: Send + Sync {
    fn now(&self) -> Duration;
    fn unix_seconds(&self) -> u64;
}
pub struct SystemClock {
    began: Instant,
    unix: u64,
}
impl Default for SystemClock {
    fn default() -> Self {
        Self {
            began: Instant::now(),
            unix: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        }
    }
}
impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.began.elapsed()
    }
    fn unix_seconds(&self) -> u64 {
        self.unix + self.began.elapsed().as_secs()
    }
}
/// Injectable conversation reader; the coordinator checks grants before and after this call.
pub type ChatReader = dyn Fn(&str, u64, &str) -> Option<Value> + Send + Sync;
pub type RichReader = dyn Fn(&str, u64, &Value, bool) -> Option<Value> + Send + Sync;
pub type Emit = dyn Fn(&str, Value) + Send + Sync;
pub struct Coordinator {
    inner: Mutex<Inner>,
    store: Arc<dyn Storage>,
    host_lease: Mutex<Option<Box<dyn Lease>>>,
    clock: Arc<dyn Clock>,
    boot: String,
    chat: Arc<ChatReader>,
    rich: Arc<RichReader>,
    emit: Arc<Emit>,
}
struct Locked<'a> {
    inner: std::sync::MutexGuard<'a, Inner>,
    _disk: Box<dyn Transaction + 'a>,
}
impl std::ops::Deref for Locked<'_> {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.inner
    }
}
impl std::ops::DerefMut for Locked<'_> {
    fn deref_mut(&mut self) -> &mut Inner {
        &mut self.inner
    }
}
impl Coordinator {
    pub fn open(base: &Path, emit: Arc<Emit>) -> Result<Arc<Self>> {
        Self::with(
            Arc::new(Store::open(base)?),
            Arc::new(SystemClock::default()),
            emit,
            Arc::new(|_, _, _| None),
        )
    }
    pub fn with(
        store: Arc<dyn Storage>,
        clock: Arc<dyn Clock>,
        emit: Arc<Emit>,
        chat: Arc<ChatReader>,
    ) -> Result<Arc<Self>> {
        Self::with_rich(store,clock,emit,chat,Arc::new(|_,_,_,_|None))
    }
    pub fn with_rich(store:Arc<dyn Storage>,clock:Arc<dyn Clock>,emit:Arc<Emit>,chat:Arc<ChatReader>,rich:Arc<RichReader>)->Result<Arc<Self>> {
        let disk = store.transaction()?;
        let saved: Saved = match disk.load()? {
            Some(v) => serde_json::from_value(v).map_err(|_| fail("storage"))?,
            None => Saved {
                network: None,
                owner: None,
                version: 1,
                machine: json!({"id":random()?,"name":computer_name()}),
                projects: vec![],
                inbound: vec![],
                peers: vec![],
            },
        };
        if saved.version != 1 || saved.machine["id"].as_str().is_none() {
            return Err(fail("storage"));
        }
        let mut keys = HashMap::new();
        #[cfg(windows)]
        for p in &saved.peers {
            if !p.sealed.is_empty() {
                let bytes = crate::machines_store::protect(&p.sealed, false)?;
                keys.insert(
                    p.id.clone(),
                    String::from_utf8(bytes).map_err(|_| fail("storage"))?,
                );
            }
        }
        #[cfg(not(windows))]
        let _ = &mut keys;
        disk.save(&serde_json::to_value(&saved).map_err(|_| fail("storage"))?)?;
        drop(disk);
        Ok(Arc::new(Self {
            store,
            clock,
            boot: random()?,
            chat,
            rich,
            host_lease: Mutex::new(None),
            emit,
            inner: Mutex::new(Inner {
                saved,
                on: false,
                network: None,
                shared: vec![],
                code: None,
                link_address: None,
                pairs: HashMap::new(),
                attempts: HashMap::new(),
                keys,
                peer_states: HashMap::new(),
                current: None,
                sessions: HashMap::new(),
                requests: HashMap::new(),
            }),
        }))
    }
    fn lock(&self) -> Result<Locked<'_>> {
        let mut inner = self.inner.lock().map_err(|_| fail("internal"))?;
        let disk = self.store.transaction()?;
        let saved: Saved = serde_json::from_value(disk.load()?.ok_or_else(|| fail("storage"))?)
            .map_err(|_| fail("storage"))?;
        #[cfg(windows)]
        {
            let mut keys = HashMap::new();
            for p in &saved.peers {
                if !p.sealed.is_empty() {
                    keys.insert(
                        p.id.clone(),
                        String::from_utf8(crate::machines_store::protect(&p.sealed, false)?)
                            .map_err(|_| fail("storage"))?,
                    );
                }
            }
            let stable: Vec<String> = inner
                .keys
                .iter()
                .filter(|(id, key)| keys.get(*id) == Some(*key))
                .map(|(id, _)| id.clone())
                .collect();
            inner.peer_states.retain(|id, _| stable.contains(id));
            inner.keys = keys;
        }
        #[cfg(not(windows))]
        inner
            .keys
            .retain(|id, _| saved.peers.iter().any(|p| &p.id == id));
        inner.saved = saved;
        let now = self.clock.now();
        let mut expired = vec![];
        for p in inner.requests.values_mut() {
            if p.outcome.is_none() && now.saturating_sub(p.born) >= Duration::from_secs(40) {
                let result = json!({"state":"uncertain","why":"Delivery confirmation expired."});
                if let Some(sender) = p.sender.take() {
                    let _ = sender.send(result.clone());
                }
                p.outcome = Some(result);
                expired.push(p.token.clone());
            }
        }
        inner.requests.retain(|_, p| {
            p.outcome.is_none() || now.saturating_sub(p.born) < Duration::from_secs(1200)
        });
        if !expired.is_empty() {
            (self.emit)(
                "machines-cancel",
                json!({"tokens":expired,"reason":"expired"}),
            );
        }
        Ok(Locked { inner, _disk: disk })
    }
    /// Opaque scope for this coordinator boot and host time bucket.
    pub fn request_epoch(&self) -> String {
        format!("{}.{}", self.boot, self.clock.unix_seconds() / 600)
    }
    fn check_request_epoch(&self, v: &Value) -> Result<()> {
        let request = text(v, "request_id", 160)?;
        let (scope, _) = request
            .split_once(':')
            .filter(|(_, nonce)| !nonce.is_empty())
            .ok_or_else(|| fail("invalid_request"))?;
        let (boot, issued) = scope
            .split_once('.')
            .ok_or_else(|| fail("invalid_request"))?;
        let issued = issued.parse::<u64>().map_err(|_| fail("invalid_request"))?;
        if boot != self.boot {
            return Err(fail("restarted"));
        }
        let epoch = self.clock.unix_seconds() / 600;
        if issued > epoch || epoch - issued > 1 {
            return Err(fail("expired"));
        }
        Ok(())
    }
    pub fn maintain(&self) -> Result<()> {
        drop(self.lock()?);
        Ok(())
    }
    pub fn owns_host(&self) -> bool {
        self.host_lease.lock().is_ok_and(|lease| lease.is_some())
    }
    pub fn claim_host(&self, folder: &str) -> Result<()> {
        let mut lease = self.host_lease.lock().map_err(|_| fail("internal"))?;
        if lease.is_none() {
            *lease = Some(self.store.share(folder)?);
        }
        Ok(())
    }
    /// Starts sharing under this window's claim. When any step fails, the claim is given back,
    /// so another window can share. It stays only while the forwarding could not be closed.
    pub fn start_host<T>(
        &self,
        folder: &str,
        start: impl FnOnce() -> Result<T>,
        undo: impl FnOnce() -> Result<()>,
    ) -> Result<T> {
        self.claim_host(folder)?;
        start().map_err(|e| {
            self.stop();
            if undo().is_ok() {
                self.release_host();
            }
            e
        })
    }
    /// Call only after the listener and forwarding are closed.
    pub fn release_host(&self) {
        if let Ok(mut lease) = self.host_lease.lock() {
            lease.take();
        }
    }
    fn save(&self, s: &Locked<'_>) -> Result<()> {
        s._disk
            .save(&serde_json::to_value(&s.saved).map_err(|_| fail("storage"))?)
    }
    fn changed(&self, reason: &str) {
        (self.emit)("machines-changed", json!({"reason":reason}));
    }
    fn cancel(&self, s: &mut Inner, reason: &str) {
        let mut tokens = vec![];
        for p in s.requests.values_mut().filter(|p| p.outcome.is_none()) {
            tokens.push(p.token.clone());
            let outcome = json!({"state":"uncertain","why":"Permission or session changed. Check the terminal before trying again."});
            if let Some(sender) = p.sender.take() {
                let _ = sender.send(outcome.clone());
            }
            p.outcome = Some(outcome);
        }
        (self.emit)("machines-cancel", json!({"tokens":tokens,"reason":reason}));
    }
    pub fn stop(&self) {
        if let Ok(mut s) = self.lock() {
            s.on = false;
            s.link_address = None;
            s.network = None;
            s.attempts.clear();
            s.code = None;
            s.pairs.clear();
            s.sessions.clear();
            s.shared.clear();
            s.current = None;
            self.cancel(&mut s, "shutdown");
        }
        self.changed("shutdown");
    }
    pub fn enable_link(&self, address: &str) -> Result<Value> {
        self.enable_link_guarded(address,||true)
    }
    pub fn enable_link_guarded(&self,address:&str,wanted:impl Fn()->bool)->Result<Value>{
        if !wanted(){return Err(fail("expired"));}
        self.claim_host("TX")?;
        let mut s=self.lock()?;
        // The window's cancellation generation is checked under the same lock as Off.
        if !wanted(){return Err(fail("expired"));}
        s.link_address=Some(address.into());s.on=true;
        drop(s);self.changed("link");self.view()
    }
    pub fn disable_link(&self) -> Result<Value> {
        let mut s=self.lock()?;
        s.link_address=None;
        s.on=s.network.is_some();
        s.code=None; s.pairs.clear(); s.attempts.retain(|_,a|a.network!="tx-link-v1");
        self.cancel(&mut s,"link_off");
        drop(s); self.changed("link"); self.view()
    }
    pub fn link_enabled(&self) -> bool {self.lock().is_ok_and(|s|s.on && s.link_address.is_some())}
    pub fn receive_link(&self, v: &Value, key: &str, endpoint: &str) -> Result<Value> {
        self.receive_via(v,key,Some(endpoint))
    }
    pub fn uses_link(&self, v:&Value) -> Result<bool> {
        let s=self.lock()?;
        if let Some(ticket)=v["ticket"].as_str(){return Ok(s.attempts.get(ticket).is_some_and(|a|a.network=="tx-link-v1"));}
        Ok(s.saved.peers.iter().any(|p|v["peer_id"]==p.id && p.network=="tx-link-v1"))
    }
    pub fn link_pairing_allowed(&self, endpoint:&str) -> bool {
        self.lock().is_ok_and(|s| {
            let now=self.clock.now();
            s.on && s.link_address.is_some() && (
                s.code.as_ref().is_some_and(|(_,born,tries,link)| *link && *tries<5 && now.saturating_sub(*born)<Duration::from_secs(120))
                // A submitted code is consumed. Only its bound endpoint can continue polling.
                || s.pairs.values().any(|p| p.link_endpoint.as_deref()==Some(endpoint)
                    && now.saturating_sub(p.born)<Duration::from_secs(120)))
        })
    }
    pub fn link_peer_allowed(&self, endpoint:&str) -> bool {
        self.lock().is_ok_and(|s|s.on && s.link_address.is_some() && s.saved.inbound.iter().any(|p|p.link_endpoint.as_deref()==Some(endpoint)))
    }
    pub fn network(&self) -> Result<crate::remote_access::Network> {
        let s = self.lock()?;
        if !s.on {
            return Err(fail("denied"));
        }
        s.network.clone().ok_or_else(|| fail("network_changed"))
    }
    pub fn enable(&self, net: crate::remote_access::Network) -> Result<Value> {
        self.claim_host("TX")?;
        let mut s = self.lock()?;
        self.cancel(&mut s, "network");
        s.on = false;
        s.sessions.clear();
        s.saved.network = Some(net.id.clone());
        s.saved.owner = Some(net.owner.clone());
        self.save(&s)?;
        s.network = Some(net);
        s.on = true;
        drop(s);
        self.changed("sharing");
        self.view()
    }
    pub fn view(&self) -> Result<Value> {
        let s = self.lock()?;
        let peers:Vec<Value>=s.saved.peers.iter().map(|p| json!({"id":p.id,"name":p.name,"address":p.address,"state":s.peer_states.get(&p.id).map(String::as_str).unwrap_or(if s.keys.contains_key(&p.id) {"paired"} else {"unreachable"}),"persistent":cfg!(windows),"road":if p.network=="tx-link-v1"{"link"}else{"ownNetwork"}})).collect();
        let projects:Vec<Value>=s.saved.projects.iter().map(|p|json!({"id":p.id,"name":p.name,"shared":s.shared.contains(&p.id),"remember":p.remember})).collect();
        let grants: Vec<Value> = s
            .saved
            .inbound
            .iter()
            .map(|p| json!({"peer_id":p.peer_id,"name":p.name,"grants":p.grants}))
            .collect();
        let requests:Vec<Value>=s.pairs.iter().filter(|(_,p)|p.answer.is_none() && self.clock.now().saturating_sub(p.born).as_secs()<120).map(|(t,p)|json!({"ticket":t,"machine":p.machine,"digits":confirmation(t,s.saved.machine["id"].as_str().unwrap_or(""),p.machine["id"].as_str().unwrap_or(""),&p.key_hash),"expires_in":120-self.clock.now().saturating_sub(p.born).as_secs()})).collect();
        Ok(
            json!({"machine":s.saved.machine,"current_project_id":s.current,"on":s.on,"address":s.network.as_ref().map(|n|format!("http://{}:47832",n.host)),"network_id":s.network.as_ref().map(|n|&n.id),"projects":projects,"peers":peers,"requests":requests,"grants":grants,"capabilities":{"start":false,"rich":true},"link":{"enabled":s.link_address.is_some(),"state":if s.link_address.is_some(){"ready"}else{"off"},"address":s.link_address},"transport":if s.link_address.is_some(){"TX Link enabled."}else if s.on {"Private Tailscale forwarding enabled."} else {"Sharing is off."}}),
        )
    }
    /// Local IPC only. main.rs validates the owning workspace before project/publish.
    pub fn local(&self, v: &Value) -> Result<Value> {
        self.local_guarded(v, || true)
    }
    pub fn local_guarded(&self, v: &Value, wanted: impl Fn() -> bool) -> Result<Value> {
        let action = v["action"].as_str().unwrap_or("");
        if action == "view" {
            return self.view();
        }
        if action == "host_off" {
            self.stop();
            return self.view();
        }
        let mut s = self.lock()?;
        if !wanted() {
            return Err(fail("expired"));
        }
        match action {
            "rename" => {
                s.saved.machine["name"] = name(v, "name")?.into();
                self.save(&s)?;
            }
            "project" => {
                let path = text(v, "project", 4096)?;
                let label = name(v, "name")?;
                let shared = v["shared"]
                    .as_bool()
                    .ok_or_else(|| fail("invalid_request"))?;
                let remember = v["remember"]
                    .as_bool()
                    .ok_or_else(|| fail("invalid_request"))?;
                let id = match s.saved.projects.iter_mut().find(|p| p.path == path) {
                    Some(p) => {
                        p.name = label;
                        p.remember = remember;
                        p.id.clone()
                    }
                    None => {
                        let id = random()?;
                        s.saved.projects.push(Project {
                            id: id.clone(),
                            name: label,
                            path,
                            remember,
                        });
                        id
                    }
                };
                s.current = Some(id.clone());
                // Fail closed if the change cannot be recorded.
                s.shared.retain(|p| p != &id);
                s.sessions.retain(|_, a| a.value["project_id"] != id);
                self.cancel(&mut s, "sharing");
                self.save(&s)?;
                if shared {
                    s.shared.push(id);
                }
                drop(s);
                self.changed("sharing");
                return self.view();
            }
            "publish" => {
                let project = text(v, "project_id", 128)?;
                if !s.shared.contains(&project) {
                    return Err(fail("not_shared"));
                }
                let ais = v["ais"]
                    .as_array()
                    .filter(|a| a.len() <= 64)
                    .ok_or_else(|| fail("invalid_request"))?;
                let mut next = HashMap::new();
                for ai in ais {
                    let terminal = ai["terminal_id"]
                        .as_u64()
                        .ok_or_else(|| fail("invalid_request"))?;
                    let label = name(ai, "name")?;
                    let provider = name(ai, "provider")?;
                    let title:String=ai["title"].as_str().unwrap_or("").chars().filter(|c|!c.is_control()).take(80).collect();
                    if !["claude", "codex", "grok", "gemini", "local"].contains(&provider.as_str())
                    {
                        return Err(fail("invalid_request"));
                    }
                    let status = text(ai, "status", 20)?;
                    if ![
                        "starting", "working", "waiting", "ready", "unknown", "exited",
                    ]
                    .contains(&status.as_str())
                    {
                        return Err(fail("invalid_request"));
                    }
                    let screen = ai["screen"]
                        .as_u64()
                        .ok_or_else(|| fail("invalid_request"))?;
                    let raw = ai["text"].as_str().ok_or_else(|| fail("invalid_request"))?;
                    if raw.len() > 32768 || raw.lines().count() > 200 || !plain(raw) {
                        return Err(fail("invalid_request"));
                    }
                    let id = s
                        .sessions
                        .iter()
                        .find(|(_, a)| a.terminal == terminal && a.value["project_id"] == project)
                        .map(|(id, _)| id.clone())
                        .unwrap_or(random()?);
                    if next.values().any(|a: &Session| a.terminal == terminal) {
                        return Err(fail("invalid_request"));
                    }
                    next.insert(id.clone(),Session{terminal,updated:self.clock.now(),value:json!({"id":id,"project_id":project,"name":label,"title":title,"provider":provider,"status":status,"screen":screen,"request_epoch":self.request_epoch(),"text":raw,"incomplete":ai["incomplete"]==true})});
                }
                s.sessions.retain(|_, a| a.value["project_id"] != project);
                s.sessions.extend(next);
                return Ok(json!({"on":s.on}));
            }
            "pair_code" | "link_code" => {
                let link=action=="link_code";
                if !s.on || (link && s.link_address.is_none()) || (!link && s.network.is_none()) {
                    return Err(fail("denied"));
                }
                let code = random()?[..12].to_ascii_uppercase();
                s.code = Some((hash(&code), self.clock.now(), 0,link));
                s.pairs.clear();
                return Ok(
                    json!({"code":code,"expires_in":120,"address":if link{s.link_address.clone().unwrap()}else{format!("http://{}:47832",s.network.as_ref().unwrap().host)}}),
                );
            }
            "pair_decide" => {
                let ticket = text(v, "ticket", 128)?;
                let allow = v["allow"]
                    .as_bool()
                    .ok_or_else(|| fail("invalid_request"))?;
                let grants: Vec<Grant> = serde_json::from_value(v["grants"].clone())
                    .map_err(|_| fail("invalid_request"))?;
                if grants.len() > 64
                    || grants.iter().any(|g| {
                        g.start
                            || !["view", "control"].contains(&g.permission.as_str())
                            || !s.shared.contains(&g.project_id)
                    })
                {
                    return Err(fail("denied"));
                }
                let p = s
                    .pairs
                    .get(&ticket)
                    .filter(|p| {
                        p.answer.is_none()
                            && self.clock.now().saturating_sub(p.born) < Duration::from_secs(120)
                    })
                    .ok_or_else(|| fail("expired"))?;
                let peer_id = text(&p.machine, "id", 128)?;
                let label = name(&p.machine, "name")?;
                let key_hash = p.key_hash.clone();
                let network=p.network.clone();let owner=p.owner.clone();let link_endpoint=p.link_endpoint.clone();
                if allow {
                    if s.saved.inbound.iter().any(|p| p.peer_id == peer_id) {
                        let mut e = fail("already_paired");
                        e.message = "Remove this machine first, then pair again.".into();
                        return Err(e);
                    }
                    s.saved.inbound.push(Inbound {
                        link_endpoint,
                        network,
                        owner,
                        peer_id: peer_id.clone(),
                        name: label,
                        key_hash,
                        grants,
                    });
                    if let Err(e) = self.save(&s) {
                        s.saved.inbound.retain(|p| p.peer_id != peer_id);
                        return Err(e);
                    }
                }
                s.pairs.get_mut(&ticket).unwrap().answer = Some(allow);
            }
            "revoke" => {
                let peer = text(v, "peer_id", 128)?;
                s.saved.inbound.retain(|p| p.peer_id != peer);
                s.pairs.clear();
                self.cancel(&mut s, "revoked");
                // A failed disk write closes admission: no restart promise is made.
                if let Err(mut e) = self.save(&s) {
                    s.on = false;
                    e.message="Sharing is closed. TX could not confirm that removal was saved. Check Machines before sharing again.".into();
                    return Err(e);
                }
            }
            "forget" => {
                s.attempts.clear();
                let peer = text(v, "peer_id", 128)?;
                s.keys.remove(&peer);
                s.peer_states.remove(&peer);
                s.saved.peers.retain(|p| p.id != peer);
                self.save(&s)?;
            }
            "still" => {
                let token = text(v, "token", 128)?;
                return Ok(json!({"may":valid(&s,&token,self.clock.now())}));
            }
            "complete" => {
                let token = text(v, "token", 128)?;
                let state = text(v, "state", 20)?;
                if !["refused", "pasted", "sent", "uncertain"].contains(&state.as_str()) {
                    return Err(fail("invalid_request"));
                }
                if let Some(p) = s
                    .requests
                    .values_mut()
                    .find(|p| p.token == token && p.outcome.is_none())
                {
                    let mut outcome = json!({"state":state});
                    if let Some(why) = v["why"].as_str() {
                        let why: String =
                            why.chars().filter(|c| !c.is_control()).take(300).collect();
                        if !why.is_empty() {
                            outcome["why"] = why.into();
                        }
                    }
                    if let Some(sender) = p.sender.take() {
                        let _ = sender.send(outcome.clone());
                    }
                    p.outcome = Some(outcome);
                }
                return Ok(Value::Null);
            }
            "start" => return Err(fail("unsupported")),
            _ => return Err(fail("invalid_request")),
        }
        drop(s);
        self.changed(action);
        self.view()
    }
    pub fn current_project(&self, path: Option<&str>) -> Result<()> {
        let mut s = self.lock()?;
        s.current = path.and_then(|path| {
            s.saved
                .projects
                .iter()
                .find(|p| p.path == path)
                .map(|p| p.id.clone())
        });
        Ok(())
    }
    pub fn remembered_network(&self, path: &str) -> Result<Option<(String, String)>> {
        let s = self.lock()?;
        Ok(
            if s.saved
                .projects
                .iter()
                .any(|p| p.path == path && p.remember)
            {
                s.saved.network.clone().zip(s.saved.owner.clone())
            } else {
                None
            },
        )
    }
    pub fn restore_project(&self, path: &str, wanted: impl Fn() -> bool) -> Result<Value> {
        let mut s = self.lock()?;
        if !wanted() || !s.on {
            return Err(fail("expired"));
        }
        let id = s
            .saved
            .projects
            .iter()
            .find(|p| p.path == path && p.remember)
            .map(|p| p.id.clone())
            .ok_or_else(|| fail("not_shared"))?;
        s.current = Some(id.clone());
        if !s.shared.contains(&id) {
            s.shared.push(id);
        }
        drop(s);
        self.view()
    }
    pub fn owns_project(&self, id: &str, path: &str) -> bool {
        self.lock().is_ok_and(|s| {
            s.saved
                .projects
                .iter()
                .any(|p| p.id == id && p.path == path)
        })
    }
    /// Called only after native HTTP transport has validated network and headers.
    pub fn receive(&self, v: &Value, key: &str) -> Result<Value> {self.receive_via(v,key,None)}
    fn receive_via(&self, v: &Value, key: &str, endpoint:Option<&str>) -> Result<Value> {
        let mut s = self.lock()?;
        if !s.on || (endpoint.is_some() && s.link_address.is_none()) || (endpoint.is_none() && s.network.is_none()) {
            return Err(fail("denied"));
        }
        match v["action"].as_str().unwrap_or("") {
            "hello" if endpoint.is_none() => return Ok(s.saved.machine.clone()),
            "pair_request" => {
                let machine = v["machine"].clone();
                text(&machine, "id", 128)?;
                name(&machine, "name")?;
                if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(fail("invalid_request"));
                }
                let code = text(v, "code", 32)?
                    .replace([' ', '-'], "")
                    .to_ascii_uppercase();
                let (expected, born, tries, link) = s.code.as_mut().ok_or_else(|| fail("expired"))?;
                if *link != endpoint.is_some(){return Err(fail("denied"));}
                if self.clock.now().saturating_sub(*born) > Duration::from_secs(120) || *tries >= 5
                {
                    return Err(fail("expired"));
                }
                *tries += 1;
                if !equal(expected, &hash(&code)) {
                    return Err(fail("denied"));
                }
                s.code = None;
                let ticket = random()?;
                let (network,owner)=if endpoint.is_some(){("tx-link-v1".into(),"tx-link".into())}else{let net=s.network.as_ref().ok_or_else(||fail("denied"))?;(net.id.clone(),net.owner.clone())};
                s.pairs.insert(
                    ticket.clone(),
                    Pair {
                        network,owner,link_endpoint:endpoint.map(str::to_owned),
                        machine,
                        key_hash: hash(key),
                        born: self.clock.now(),
                        answer: None,
                    },
                );
                let result = pairing_response(&ticket,&s.saved.machine,&confirmation(&ticket,s.saved.machine["id"].as_str().unwrap_or(""),s.pairs[&ticket].machine["id"].as_str().unwrap_or(""),&s.pairs[&ticket].key_hash));
                drop(s);
                self.changed("pairing");
                return Ok(result);
            }
            "pair_poll" => {
                let ticket = text(v, "ticket", 128)?;
                let p = s
                    .pairs
                    .get(&ticket)
                    .filter(|p| {
                        equal(&p.key_hash, &hash(key))
                            && p.link_endpoint.as_deref()==endpoint
                            && self.clock.now().saturating_sub(p.born) < Duration::from_secs(120)
                    })
                    .ok_or_else(|| fail("expired"))?;
                return Ok(
                    json!({"state":match p.answer{None=>"pending",Some(true)=>"paired",Some(false)=>"denied"},"host":s.saved.machine}),
                );
            }
            _ => {}
        }
        let peer = s
            .saved
            .inbound
            .iter()
            .find(|p| {
                equal(&p.key_hash, &hash(key))
                    && match endpoint {
                        Some(id)=>p.network=="tx-link-v1" && p.link_endpoint.as_deref()==Some(id),
                        None=>p.link_endpoint.is_none() && s.network.as_ref().is_some_and(|net|p.network==net.id && p.owner==net.owner)
                    }
            })
            .cloned()
            .ok_or_else(|| fail("not_paired"))?;
        let allowed = |project: &str, control: bool| {
            s.shared.iter().any(|p| p == project)
                && peer
                    .grants
                    .iter()
                    .any(|g| g.project_id == project && (!control || g.permission == "control"))
        };
        if v["action"] == "list" {
            let projects: Vec<Value> = s
                .saved
                .projects
                .iter()
                .filter(|p| allowed(&p.id, false))
                .map(|p| json!({"id":p.id,"name":p.name,"shared":true,"remember":p.remember,"permission":peer.grants.iter().find(|g|g.project_id==p.id).map(|g|&g.permission)}))
                .collect();
            let ais: Vec<Value> = s
                .sessions
                .values()
                .filter(|a| allowed(a.value["project_id"].as_str().unwrap_or(""), false))
                .map(|a| {
                    let mut v = a.value.clone();
                    v.as_object_mut().unwrap().remove("text");
                    v
                })
                .collect();
            return Ok(
                json!({"machine":s.saved.machine,"request_epoch":self.request_epoch(),"projects":projects,"ais":ais,"capabilities":{"start":false,"rich":true}}),
            );
        }
        if v["action"] == "start" {
            return Err(fail("unsupported"));
        }
        if ["prompt", "answer", "stop"].contains(&v["action"].as_str().unwrap_or("")) {
            self.check_request_epoch(v)?;
        }
        let session = text(v, "session_id", 128)?;
        let ai = s
            .sessions
            .get(&session)
            .filter(|a| self.clock.now().saturating_sub(a.updated) < Duration::from_secs(5))
            .ok_or_else(|| fail("expired"))?;
        let project = ai.value["project_id"].as_str().unwrap_or("").to_owned();
        if !allowed(&project, v["action"] != "session" && v["action"] != "chat" && v["action"] != "conversation") {
            return Err(fail("denied"));
        }
        if v["action"] == "session" {
            return Ok(ai.value.clone());
        }
        if ["conversation","step","picture"].contains(&v["action"].as_str().unwrap_or("")) {
            let action=v["action"].as_str().unwrap();
            if action=="conversation" {v["seen"].as_str().filter(|s|s.len()<=256&&plain(s)).ok_or_else(||fail("invalid_request"))?;}
            else {text(v,"key",256)?;}
            if action=="picture" && v["part"].as_u64().is_none_or(|n|n>30){return Err(fail("invalid_request"));}
            let control=allowed(&project,true);
            let terminal=ai.terminal;
            let path=s.saved.projects.iter().find(|p|p.id==project).ok_or_else(||fail("not_shared"))?.path.clone();
            drop(s);
            let result=(self.rich)(&path,terminal,v,control);
            let s=self.lock()?;
            let authorized=s.on
                && (if endpoint.is_some(){s.link_address.is_some()}else{s.network.is_some()})
                && s.sessions.get(&session).is_some_and(|a|a.terminal==terminal&&a.value["project_id"]==project&&self.clock.now().saturating_sub(a.updated)<Duration::from_secs(5))
                && s.shared.contains(&project)
                && s.saved.projects.iter().any(|p|p.id==project&&p.path==path)
                && s.saved.inbound.iter().any(|p|p.peer_id==peer.peer_id&&equal(&p.key_hash,&hash(key))&&match endpoint {Some(id)=>p.network=="tx-link-v1"&&p.link_endpoint.as_deref()==Some(id),None=>p.link_endpoint.is_none()&&s.network.as_ref().is_some_and(|net|p.network==net.id&&p.owner==net.owner)}&&p.grants.iter().any(|g|g.project_id==project&&(!control||g.permission=="control")));
            if !authorized{return Err(fail("denied"));}
            let result=result.ok_or_else(||Error{code:"unavailable".into(),message:"This conversation item is not available now.".into()})?;
            let limit=if action=="step"{64*1024}else{700*1024};
            if serde_json::to_vec(&result).map_err(|_|fail("internal"))?.len()>=limit{return Err(fail("invalid_request"));}
            return Ok(result);
        }
        if v["action"] == "chat" {
            let seen = v["seen"]
                .as_str()
                .filter(|s| s.len() <= 256 && plain(s))
                .ok_or_else(|| fail("invalid_request"))?;
            let terminal = ai.terminal;
            let path = s
                .saved
                .projects
                .iter()
                .find(|p| p.id == project)
                .ok_or_else(|| fail("not_shared"))?
                .path
                .clone();
            drop(s);
            let result = (self.chat)(&path, terminal, seen).unwrap_or(Value::Null);
            let s = self.lock()?;
            let authorized = s.on
                && s.sessions
                    .get(&session)
                    .is_some_and(|a| a.terminal == terminal && a.value["project_id"] == project)
                && s.shared.contains(&project)
                && s.saved.inbound.iter().any(|p| {
                    p.peer_id == peer.peer_id
                        && equal(&p.key_hash, &hash(key))
                        && p.grants.iter().any(|g| g.project_id == project)
                });
            return if authorized {
                Ok(result)
            } else {
                Err(fail("denied"))
            };
        }

        let terminal = ai.terminal;
        let screen = ai.value["screen"].clone();
        let status = ai.value["status"].clone();
        let incomplete = ai.value["incomplete"] == true;
        let action = v["action"].as_str().unwrap_or("");
        if !["prompt", "answer", "stop"].contains(&action) {
            return Err(fail("invalid_request"));
        }
        let request = text(v, "request_id", 160)?;
        let unique = format!("{}:{request}", peer.peer_id);
        let fingerprint = hash(&serde_json::to_string(v).map_err(|_| fail("invalid_request"))?);
        if let Some(old) = s.requests.get(&unique) {
            if old.fingerprint != fingerprint {
                return Err(fail("conflict"));
            }
            return Ok(old.outcome.clone().unwrap_or(
                json!({"state":"uncertain","why":"The original request is still pending."}),
            ));
        }
        if s.requests.len() >= 512 {
            return Err(fail("busy"));
        }
        if s.requests.values().any(|p| {
            p.session == session
                && p.outcome.is_none()
                && self.clock.now().saturating_sub(p.born) < Duration::from_secs(40)
        }) {
            return Err(fail("busy"));
        }
        let mut event = json!({"token":random()?,"kind":action,"project_id":project,"terminal_id":terminal,"expires_in":40});
        if action == "answer" {
            if v["screen"] != screen || incomplete || status != "waiting" {
                return Err(fail("stale_screen"));
            }
            let k = text(v, "key", 10)?;
            if ![
                "enter", "esc", "up", "down", "1", "2", "3", "4", "5", "6", "7", "8", "9", "y", "n",
            ]
            .contains(&k.as_str())
            {
                return Err(fail("invalid_request"));
            }
            event["key"] = k.into();
            event["screen"] = screen;
        } else if action == "stop" {
            if status != "working" {
                let outcome=json!({"state":"refused","why":"This AI is not working now."});
                s.requests.insert(unique,Pending{peer:peer.peer_id,session,fingerprint,token:event["token"].as_str().unwrap().to_owned(),born:self.clock.now(),screen:None,sender:None,outcome:Some(outcome.clone())});
                return Ok(outcome);
            }
        } else {
            let prompt = v["text"]
                .as_str()
                .filter(|t| !t.trim().is_empty() && t.len() <= 32768 && plain(t))
                .ok_or_else(|| fail("invalid_request"))?;
            if status != "ready" {
                return Ok(json!({"state":"refused","why":"The AI is not ready."}));
            }
            event["text"] = prompt.into();
        }
        let token = event["token"].as_str().unwrap().to_owned();
        let (sender, receiver) = mpsc::sync_channel(1);
        s.requests.insert(
            unique.clone(),
            Pending {
                peer: peer.peer_id,
                session,
                fingerprint,
                token,
                born: self.clock.now(),
                screen: if action == "answer" {
                    v["screen"].as_u64()
                } else {
                    None
                },
                sender: Some(sender),
                outcome: None,
            },
        );
        drop(s);
        (self.emit)("machines-input", event);
        let outcome=receiver.recv_timeout(Duration::from_secs(40)).unwrap_or(json!({"state":"uncertain","why":"The host did not confirm delivery. Inspect the terminal before trying again."}));
        let mut s = self.lock()?;
        if let Some(p) = s.requests.get_mut(&unique) {
            p.outcome = Some(outcome.clone());
            p.sender = None;
        }
        Ok(outcome)
    }
    pub fn client(&self, v: &Value, net: &crate::machines_net::Network) -> Result<Value> {
        self.client_with(v, net, |address, key, body| {
            crate::machines_net::request(net, address, key, body)
        })
    }
    pub fn client_with(
        &self,
        v: &Value,
        net: &crate::machines_net::Network,
        send: impl Fn(&str, &str, &Value) -> Result<Value>,
    ) -> Result<Value> {
        self.client_via(v,&net.identity.id,&net.identity.owner,send)
    }
    pub fn client_link(&self,v:&Value,send:impl Fn(&str,&str,&Value)->Result<Value>)->Result<Value>{
        if !self.link_enabled(){return Err(fail("denied"));}
        self.client_via(v,"tx-link-v1","tx-link",send)
    }
    fn client_via(&self,v:&Value,network_id:&str,owner:&str,send:impl Fn(&str,&str,&Value)->Result<Value>)->Result<Value>{
        let action = v["action"].as_str().unwrap_or("");
        if action == "pair_request" {
            let address = text(v, "address", if network_id=="tx-link-v1"{4096}else{256})?;
            let key = random()?;
            let label = name(v, "name")?;
            let machine = {
                let s = self.lock()?;
                json!({"id":s.saved.machine["id"],"name":label})
            };
            let result = send(
                &address,
                &key,
                &json!({"action":"pair_request","machine":machine,"code":v["code"]}),
            )?;
            let ticket = text(&result, "ticket", 128)?;
            if result["digits"]
                != confirmation(
                    &ticket,
                    result["host"]["id"].as_str().unwrap_or(""),
                    machine["id"].as_str().unwrap_or(""),
                    &hash(&key),
                )
            {
                return Err(fail("denied"));
            }
            text(&result["host"], "id", 128)?;
            name(&result["host"], "name")?;
            let mut s = self.lock()?;
            if network_id=="tx-link-v1" && (!s.on || s.link_address.is_none()){return Err(fail("expired"));}
            s.attempts
                .retain(|_, a| self.clock.now().saturating_sub(a.born) < Duration::from_secs(120));
            if s.attempts.len() >= 8 {
                return Err(fail("busy"));
            }
            s.attempts.insert(
                ticket.clone(),
                Attempt {
                    address,
                    network: network_id.to_owned(),
                    host: result["host"].clone(),
                    key,
                    born: self.clock.now(),
                },
            );
            return Ok(result);
        }
        if action == "pair_poll" {
            let ticket = text(v, "ticket", 128)?;
            let (address, key, host, network) = {
                let s = self.lock()?;
                let a = s
                    .attempts
                    .get(&ticket)
                    .filter(|a| self.clock.now().saturating_sub(a.born) < Duration::from_secs(120))
                    .ok_or_else(|| fail("expired"))?;
                (
                    a.address.clone(),
                    a.key.clone(),
                    a.host.clone(),
                    a.network.clone(),
                )
            };
            if network != network_id {
                return Err(fail("network_changed"));
            }
            let result = send(
                &address,
                &key,
                &json!({"action":"pair_poll","ticket":ticket}),
            )?;
            if result["host"] != host {
                return Err(fail("denied"));
            }
            if result["state"] != "paired" {
                return Ok(json!({"state":result["state"]}));
            }
            let id = text(&host, "id", 128)?;
            let label = name(&host, "name")?;
            #[cfg(windows)]
            let sealed = crate::machines_store::protect(key.as_bytes(), true)?;
            #[cfg(not(windows))]
            let sealed = vec![];
            let mut s = self.lock()?;
            // Forget/cancel while the network call was pending must win.
            if !s.attempts.contains_key(&ticket) {
                return Err(fail("expired"));
            }
            s.saved.peers.retain(|p| p.id != id);
            s.saved.peers.push(Peer {
                id: id.clone(),
                name: label.clone(),
                address: address.clone(),
                network,
                owner: owner.to_owned(),
                sealed,
            });
            self.save(&s)?;
            s.keys.insert(id.clone(), key);
            s.peer_states.remove(&id);
            s.attempts.remove(&ticket);
            drop(s);
            self.changed("pairing");
            return Ok(
                json!({"state":"paired","peer":{"id":id,"name":label,"address":address,"state":"paired","persistent":cfg!(windows),"road":if network_id=="tx-link-v1"{"link"}else{"ownNetwork"},"connection":"unknown"}}),
            );
        }
        let id = text(v, "peer_id", 128)?;
        let (peer, key) = {
            let s = self.lock()?;
            (
                s.saved
                    .peers
                    .iter()
                    .find(|p| p.id == id)
                    .cloned()
                    .ok_or_else(|| fail("not_paired"))?,
                s.keys.get(&id).cloned().ok_or_else(|| fail("not_paired"))?,
            )
        };
        if peer.network != network_id || peer.owner != owner {
            return Err(fail("network_changed"));
        }
        let mut body = v.clone();
        body.as_object_mut()
            .ok_or_else(|| fail("invalid_request"))?
            .remove("peer_id");
        let result = send(&peer.address, &key, &body);
        if let Ok(mut s) = self.lock() {
            if s.keys.get(&id) == Some(&key) {
                s.peer_states.insert(
                    id,
                    match &result {
                        Ok(_) => "paired",
                        Err(e) if e.code == "not_paired" => "revoked",
                        Err(e) if e.code == "unreachable" => "unreachable",
                        _ => "paired",
                    }
                    .into(),
                );
            }
        }
        match result {
            Err(e) if ["prompt", "answer", "stop"].contains(&action) && e.code == "unreachable" => Ok(
                json!({"state":"uncertain","why":"Connection ended without a confirmed outcome."}),
            ),
            other => other,
        }
    }
}
fn valid(s: &Inner, token: &str, now: Duration) -> bool {
    s.on && s.requests.values().any(|p| {
        p.token == token
            && p.outcome.is_none()
            && now.saturating_sub(p.born) < Duration::from_secs(40)
            && s.sessions.get(&p.session).is_some_and(|a| {
                now.saturating_sub(a.updated) < Duration::from_secs(5)
                    && p.screen.is_none_or(|screen| {
                        a.value["screen"] == screen
                            && a.value["incomplete"] != true
                            && a.value["status"] == "waiting"
                    })
                    && s.shared.iter().any(|id| a.value["project_id"] == *id)
                    && s.saved.inbound.iter().any(|peer| {
                        peer.peer_id == p.peer
                            && peer.grants.iter().any(|g| {
                                a.value["project_id"] == g.project_id && g.permission == "control"
                            })
                    })
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        base: std::path::PathBuf,
        host: Arc<Coordinator>,
        events: Arc<Mutex<Vec<(String, Value)>>>,
    }
    impl Fixture {
        fn new() -> Self {
            Self::with_chat(Arc::new(|_, _, _| None))
        }
        fn with_chat(chat: Arc<ChatReader>) -> Self { Self::with_readers(chat,Arc::new(|_,_,_,_|None)) }
        fn with_readers(chat:Arc<ChatReader>,rich:Arc<RichReader>)->Self {
            let base = std::env::temp_dir().join(format!("tx-machines-test-{}", random().unwrap()));
            let events = Arc::new(Mutex::new(vec![]));
            let capture = events.clone();
            let host = Coordinator::with_rich(
                Arc::new(Store::open(&base).unwrap()),
                Arc::new(SystemClock::default()),
                Arc::new(move |name, value| capture.lock().unwrap().push((name.into(), value))),
                chat,
                rich,
            )
            .unwrap();
            host.enable(crate::remote_access::Network {
                host: "host.tail.test".into(),
                owner: "user@test.invalid".into(),
                name: "test".into(),
                id: "network".into(),
            })
            .unwrap();
            Self { base, host, events }
        }
        fn project(&self) -> String {
            let value=self.host.local(&json!({"action":"project","project":"/disposable/project","name":"Demo","shared":true,"remember":false})).unwrap();
            value["projects"][0]["id"].as_str().unwrap().into()
        }
        fn pair(&self, project: &str, permission: &str) -> String {
            let code = self.host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
            let key = random().unwrap();
            let ask=self.host.receive(&json!({"action":"pair_request","machine":{"id":"other","name":"Laptop"},"code":code}),&key).unwrap();
            self.host.local(&json!({"action":"pair_decide","ticket":ask["ticket"],"allow":true,"grants":[{"project_id":project,"permission":permission,"start":false}]})).unwrap();
            assert_eq!(
                self.host
                    .receive(&json!({"action":"pair_poll","ticket":ask["ticket"]}), &key)
                    .unwrap()["state"],
                "paired"
            );
            key
        }
        fn publish(&self, project: &str, status: &str) -> String {
            self.host.local(&json!({"action":"publish","project_id":project,"ais":[{"terminal_id":4,"name":"Claude","provider":"claude","status":status,"screen":1,"text":"hello"}]})).unwrap();
            self.host
                .lock()
                .unwrap()
                .sessions
                .keys()
                .next()
                .unwrap()
                .clone()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            self.host.stop();
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    fn identity_is_stable_and_second_coordinator_is_refused() {
        let f = Fixture::new();
        let id = f.host.view().unwrap()["machine"]["id"].clone();
        let other = Coordinator::open(&f.base, Arc::new(|_, _| {})).unwrap();
        assert_eq!(other.view().unwrap()["machine"]["id"], id);
        assert_eq!(other.claim_host("Other").unwrap_err().code, "host_busy");
        f.host.stop();
        f.host.release_host();
        // Other parallel tests fork children: CLOEXEC closes inherited descriptors at exec,
        // not in the short interval after fork. Only wait after our holder was released.
        let until=std::time::Instant::now()+std::time::Duration::from_secs(1);
        loop {match other.claim_host("Other") {
            Ok(())=>break,
            Err(e) if e.code=="host_busy" && std::time::Instant::now()<until=>std::thread::sleep(std::time::Duration::from_millis(5)),
            Err(e)=>panic!("released sharing lock did not become available: {}",e.code),
        }}
        let saved = f.host.store.transaction().unwrap().load().unwrap().unwrap();
        assert_eq!(saved["machine"]["id"], id);
    }
    #[test]
    fn pair_and_list_have_only_granted_project_and_no_path() {
        let f = Fixture::new();
        let project = f.project();
        let key = f.pair(&project, "view");
        f.publish(&project, "ready");
        let list = f.host.receive(&json!({"action":"list"}), &key).unwrap();
        assert_eq!(list["ais"].as_array().unwrap().len(), 1);
        assert!(list["projects"][0].get("path").is_none());
        assert!(list["ais"][0].get("text").is_none());
        assert_eq!(list["capabilities"]["start"], false);
    }
    #[test]
    fn sharing_off_removes_listing_but_keeps_saved_grant() {
        let f = Fixture::new();
        let project = f.project();
        let key = f.pair(&project, "view");
        f.publish(&project, "ready");
        f.host.local(&json!({"action":"project","project":"/disposable/project","name":"Demo","shared":false,"remember":false})).unwrap();
        let list = f.host.receive(&json!({"action":"list"}), &key).unwrap();
        assert_eq!(list["ais"], json!([]));
        assert_eq!(list["projects"], json!([]));
        assert_eq!(
            f.host.view().unwrap()["grants"].as_array().unwrap().len(),
            1
        );
    }
    #[test]
    fn stop_completion_is_reported_and_repeated_request_keeps_outcome() {
        let f = Fixture::new();
        let project = f.project();
        let key = f.pair(&project, "control");
        let session = f.publish(&project, "working");
        let body = json!({"action":"stop","session_id":session,"request_id":format!("{}:one",f.host.request_epoch())});
        let host = f.host.clone();
        let request = body.clone();
        let secret = key.clone();
        let thread = std::thread::spawn(move || host.receive(&request, &secret));
        let deadline = Instant::now() + Duration::from_secs(2);
        let token = loop {
            if let Some((_, e)) = f
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|(n, _)| n == "machines-input")
            {
                break e["token"].clone();
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(
            f.host
                .local(&json!({"action":"still","token":token}))
                .unwrap()["may"],
            true
        );
        f.host
            .local(&json!({"action":"complete","token":token,"state":"sent"}))
            .unwrap();
        assert_eq!(thread.join().unwrap().unwrap()["state"], "sent");
        assert_eq!(f.host.receive(&body, &key).unwrap()["state"], "sent");
        assert_eq!(
            f.events
                .lock()
                .unwrap()
                .iter()
                .filter(|(n, _)| n == "machines-input")
                .count(),
            1
        );
    }

    #[test]
    fn stop_refuses_an_idle_ai_and_requires_control_and_current_epoch() {
        let f=Fixture::new();let project=f.project();let key=f.pair(&project,"control");
        let session=f.publish(&project,"ready");
        let body=json!({"action":"stop","session_id":session,"request_id":format!("{}:idle",f.host.request_epoch())});
        assert_eq!(f.host.receive(&body,&key).unwrap()["state"],"refused");
        f.publish(&project,"working");
        assert_eq!(f.host.receive(&body,&key).unwrap()["state"],"refused");
        let mut stale=body.clone();stale["request_id"]="old:idle".into();
        assert!(f.host.receive(&stale,&key).is_err());
        let g=Fixture::new();let project=g.project();let key=g.pair(&project,"view");let session=g.publish(&project,"working");
        assert_eq!(g.host.receive(&json!({"action":"stop","session_id":session,"request_id":format!("{}:view",g.host.request_epoch())}),&key).unwrap_err().code,"denied");
    }
    #[test]
    fn list_includes_only_a_short_title_not_screen_contents() {
        let f=Fixture::new();let project=f.project();let key=f.pair(&project,"view");
        f.host.local(&json!({"action":"publish","project_id":project,"ais":[{"terminal_id":4,"name":"Claude","provider":"claude","status":"working","screen":1,"text":"private file contents","title":"界".repeat(90)}]})).unwrap();
        let list=f.host.receive(&json!({"action":"list"}),&key).unwrap();
        assert_eq!(list["ais"][0]["title"].as_str().unwrap(),"界".repeat(80));
        assert!(list["ais"][0].get("text").is_none());
    }
    #[test]
    fn prompt_completion_is_reported_and_repeated_request_keeps_outcome() {
        let f = Fixture::new();
        let project = f.project();
        let key = f.pair(&project, "control");
        let session = f.publish(&project, "ready");
        let body = json!({"action":"prompt","session_id":session,"request_id":format!("{}:one",f.host.request_epoch()),"text":"Explain this project."});
        let host = f.host.clone();
        let request = body.clone();
        let secret = key.clone();
        let thread = std::thread::spawn(move || host.receive(&request, &secret));
        let deadline = Instant::now() + Duration::from_secs(2);
        let token = loop {
            if let Some((_, e)) = f
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|(n, _)| n == "machines-input")
            {
                break e["token"].clone();
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(
            f.host
                .local(&json!({"action":"still","token":token}))
                .unwrap()["may"],
            true
        );
        f.host
            .local(&json!({"action":"complete","token":token,"state":"sent"}))
            .unwrap();
        assert_eq!(thread.join().unwrap().unwrap()["state"], "sent");
        assert_eq!(f.host.receive(&body, &key).unwrap()["state"], "sent");
        assert_eq!(
            f.events
                .lock()
                .unwrap()
                .iter()
                .filter(|(n, _)| n == "machines-input")
                .count(),
            1
        );
    }
    #[test]
    fn stopped_host_invalidates_pending_lifetimes() {
        let f = Fixture::new();
        let project = f.project();
        let key = f.pair(&project, "control");
        let session = f.publish(&project, "ready");
        let mut s = f.host.lock().unwrap();
        s.requests.insert(
            "request".into(),
            Pending {
                peer: "other".into(),
                session,
                fingerprint: "body".into(),
                token: "token".into(),
                born: f.host.clock.now(),
                screen: None,
                sender: None,
                outcome: None,
            },
        );
        drop(s);
        assert_eq!(
            f.host
                .local(&json!({"action":"still","token":"token"}))
                .unwrap()["may"],
            true
        );
        f.host.stop();
        assert_eq!(
            f.host
                .local(&json!({"action":"still","token":"token"}))
                .unwrap()["may"],
            false
        );
        assert_eq!(
            f.host
                .receive(&json!({"action":"list"}), &key)
                .unwrap_err()
                .code,
            "denied"
        );
    }
    #[test]
    fn empty_publish_withdraws_incarnation() {
        let f = Fixture::new();
        let project = f.project();
        let old = f.publish(&project, "ready");
        f.host
            .local(&json!({"action":"publish","project_id":project,"ais":[]}))
            .unwrap();
        let new = f.publish(&project, "ready");
        assert_ne!(old, new);
    }
    #[test]
    fn start_is_explicitly_unavailable() {
        let f = Fixture::new();
        assert_eq!(
            f.host.local(&json!({"action":"start"})).unwrap_err().code,
            "unsupported"
        );
    }
    #[test]
    fn damaged_metadata_is_not_replaced() {
        let base = std::env::temp_dir().join(format!("tx-machines-test-{}", random().unwrap()));
        std::fs::create_dir_all(base.join("machines-v1")).unwrap();
        std::fs::write(base.join("machines-v1/state.json"), b"broken").unwrap();
        assert_eq!(
            Coordinator::open(&base, Arc::new(|_, _| {}))
                .err()
                .unwrap()
                .code,
            "storage"
        );
        assert_eq!(
            std::fs::read(base.join("machines-v1/state.json")).unwrap(),
            b"broken"
        );
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn native_client_pairs_and_reads_through_a_fake_transport() {
        let server = Fixture::new();
        let laptop = Fixture::new();
        let project = server.project();
        server.publish(&project, "ready");
        let net=crate::machines_net::Network::parse(&json!({"BackendState":"Running","Self":{"UserID":1,"DNSName":"laptop.test.ts.net."},"User":{"1":{"LoginName":"user@test.invalid"}},"CurrentTailnet":{"StableID":"network","Name":"test"},"Peer":{}})).unwrap();
        let code = server.host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
        let send = |_: &str, key: &str, body: &Value| server.host.receive(body, key);
        let ask=laptop.host.client_with(&json!({"action":"pair_request","address":"http://host.test.ts.net:47832","code":code,"name":"Laptop"}),&net,send).unwrap();
        assert_eq!(
            laptop
                .host
                .client_with(
                    &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                    &net,
                    send
                )
                .unwrap()["state"],
            "pending"
        );
        server.host.local(&json!({"action":"pair_decide","ticket":ask["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();
        let paired = laptop
            .host
            .client_with(
                &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                &net,
                send,
            )
            .unwrap();
        assert_eq!(paired["state"], "paired");
        let list = laptop
            .host
            .client_with(
                &json!({"action":"list","peer_id":paired["peer"]["id"]}),
                &net,
                send,
            )
            .unwrap();
        assert_eq!(list["ais"].as_array().unwrap().len(), 1);
        assert!(paired.get("key").is_none());
        let persisted = laptop
            .host
            .store
            .transaction()
            .unwrap()
            .load()
            .unwrap()
            .unwrap();
        let secrets = laptop.host.lock().unwrap().keys.clone();
        for key in secrets.values() {
            assert!(!persisted.to_string().contains(key));
        }
    }
    #[test]
    fn remember_is_explicit_and_restores_only_registered_project() {
        let f = Fixture::new();
        let project = f.project();
        assert_eq!(
            f.host.remembered_network("/disposable/project").unwrap(),
            None
        );
        f.host.local(&json!({"action":"project","project":"/disposable/project","name":"Demo","shared":true,"remember":true})).unwrap();
        assert_eq!(
            f.host.remembered_network("/disposable/project").unwrap(),
            Some(("network".into(), "user@test.invalid".into()))
        );
        f.host.stop();
        assert_eq!(f.host.view().unwrap()["projects"][0]["shared"], false);
        f.host
            .enable(crate::remote_access::Network {
                host: "host.tail.test".into(),
                owner: "user@test.invalid".into(),
                name: "test".into(),
                id: "network".into(),
            })
            .unwrap();
        let restored = f
            .host
            .restore_project("/disposable/project", || true)
            .unwrap();
        assert_eq!(restored["projects"][0]["id"], project);
        assert_eq!(restored["projects"][0]["shared"], true);
    }
    #[test]
    fn completion_accepts_screen_updated_by_successful_answer() {
        let f = Fixture::new();
        let project = f.project();
        f.pair(&project, "control");
        let session = f.publish(&project, "waiting");
        {
            let mut s = f.host.lock().unwrap();
            s.requests.insert(
                "answer".into(),
                Pending {
                    peer: "other".into(),
                    session,
                    fingerprint: "body".into(),
                    token: "answer-token".into(),
                    born: f.host.clock.now(),
                    screen: Some(1),
                    sender: None,
                    outcome: None,
                },
            );
        }
        assert_eq!(
            f.host
                .local(&json!({"action":"still","token":"answer-token"}))
                .unwrap()["may"],
            true
        );
        f.host.local(&json!({"action":"publish","project_id":project,"ais":[{"terminal_id":4,"name":"Claude","provider":"claude","status":"working","screen":2,"text":"Working"}]})).unwrap();
        f.host
            .local(&json!({"action":"complete","token":"answer-token","state":"sent"}))
            .unwrap();
        assert_eq!(
            f.host.lock().unwrap().requests["answer"]
                .outcome
                .as_ref()
                .unwrap()["state"],
            "sent"
        );
    }
    #[test]
    fn independent_windows_refresh_metadata_without_taking_sharing() {
        let store = Arc::new(crate::machines_store::MemoryStore::default());
        let open = || {
            Coordinator::with(
                store.clone(),
                Arc::new(SystemClock::default()),
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| None),
            )
            .unwrap()
        };
        let first = open();
        let second = open();
        first.claim_host("Personal").unwrap();
        first
            .local(&json!({"action":"rename","name":"Office PC"}))
            .unwrap();
        assert_eq!(second.view().unwrap()["machine"]["name"], "Office PC");
        second.local(&json!({"action":"project","project":"/second","name":"Second","shared":false,"remember":false})).unwrap();
        first.local(&json!({"action":"project","project":"/first","name":"First","shared":false,"remember":false})).unwrap();
        assert_eq!(
            second.view().unwrap()["projects"].as_array().unwrap().len(),
            2
        );
        assert!(second
            .claim_host("Work")
            .unwrap_err()
            .message
            .contains("Personal"));
        first.release_host();
        second.claim_host("Work").unwrap();
    }
    #[test]
    fn a_failed_start_gives_the_claim_back_unless_forwarding_is_left() {
        let store = Arc::new(crate::machines_store::MemoryStore::default());
        let open = || {
            Coordinator::with(
                store.clone(),
                Arc::new(SystemClock::default()),
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| None),
            )
            .unwrap()
        };
        let (first, second) = (open(), open());
        let failed = first.start_host("TX", || Err::<(), _>(fail("unreachable")), || Ok(()));
        assert_eq!(failed.unwrap_err().code, "unreachable");
        assert!(!first.owns_host());
        second.start_host("TX", || Ok(()), || panic!("nothing to undo")).unwrap();
        assert!(second.owns_host());
        let left = second.start_host("TX", || Err::<(), _>(fail("expired")), || Err(fail("host_busy")));
        assert_eq!(left.unwrap_err().code, "expired");
        assert!(second.owns_host());
        assert_eq!(first.claim_host("TX").unwrap_err().code, "host_busy");
    }
    #[test]
    fn chat_reader_returns_messages_for_a_view_grant() {
        let f = Fixture::with_chat(Arc::new(|project, id, seen| {
            assert_eq!(project, "/disposable/project");
            assert_eq!(id, 4);
            assert_eq!(seen, "");
            Some(json!({"rev":"one","messages":[{"who":"ai","text":"Hello"}]}))
        }));
        let project = f.project();
        let key = f.pair(&project, "view");
        let session = f.publish(&project, "ready");
        let chat = f
            .host
            .receive(
                &json!({"action":"chat","session_id":session,"seen":""}),
                &key,
            )
            .unwrap();
        assert_eq!(chat["messages"][0]["text"], "Hello");
    }

    #[test]
    fn rich_reads_respect_each_right_and_advertise_capability() {
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(|_,_,v,control|Some(json!({"action":v["action"],"detail_hidden":!control}))));
        let project=f.project();let key=f.pair(&project,"view");let session=f.publish(&project,"ready");
        assert_eq!(f.host.receive(&json!({"action":"list"}),&key).unwrap()["capabilities"]["rich"],true);
        let got=f.host.receive(&json!({"action":"conversation","session_id":session,"seen":""}),&key).unwrap();assert_eq!(got["detail_hidden"],true);
        for action in ["step","picture"] {assert_eq!(f.host.receive(&json!({"action":action,"session_id":session,"key":"k","part":0}),&key).unwrap_err().code,"denied");}
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(|_,_,v,control|Some(json!({"action":v["action"],"detail_hidden":!control}))));
        let project=f.project();let key=f.pair(&project,"control");let session=f.publish(&project,"ready");
        for action in ["conversation","step","picture"] {assert!(f.host.receive(&json!({"action":action,"session_id":session,"seen":"","key":"k","part":0}),&key).is_ok());}
    }
    #[test]
    fn rich_read_discards_result_when_device_is_removed_during_read() {
        for action in ["conversation","step","picture"] {
        let slot:Arc<Mutex<Option<std::sync::Weak<Coordinator>>>>=Arc::new(Mutex::new(None));let inside=slot.clone();
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(move|_,_,_,_|{
            let host=inside.lock().unwrap().as_ref().unwrap().upgrade().unwrap();
            let mut state=host.lock().unwrap();state.saved.inbound.clear();host.save(&state).unwrap();
            Some(json!({"private":"MUST_NOT_RETURN"}))
        }));*slot.lock().unwrap()=Some(Arc::downgrade(&f.host));
        let project=f.project();let key=f.pair(&project,"control");let session=f.publish(&project,"ready");
        assert_eq!(f.host.receive(&json!({"action":action,"session_id":session,"seen":"","key":"k","part":0}),&key).unwrap_err().code,"denied");
        }
    }

    #[test]
    fn rich_control_read_is_discarded_after_downgrade_and_oversized_answers_are_refused(){
        let slot:Arc<Mutex<Option<std::sync::Weak<Coordinator>>>>=Arc::new(Mutex::new(None));let inside=slot.clone();
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(move|_,_,_,_|{
            let host=inside.lock().unwrap().as_ref().unwrap().upgrade().unwrap();let mut state=host.lock().unwrap();
            for p in &mut state.saved.inbound{for g in &mut p.grants{g.permission="view".into();}}host.save(&state).unwrap();Some(json!({"detail":"PRIVATE"}))
        }));*slot.lock().unwrap()=Some(Arc::downgrade(&f.host));let project=f.project();let key=f.pair(&project,"control");let session=f.publish(&project,"ready");
        assert_eq!(f.host.receive(&json!({"action":"step","session_id":session,"key":"k"}),&key).unwrap_err().code,"denied");
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(|_,_,_,_|Some(json!({"detail":"x".repeat(700*1024)}))));let project=f.project();let key=f.pair(&project,"control");let session=f.publish(&project,"ready");
        for action in ["conversation","step","picture"]{assert_eq!(f.host.receive(&json!({"action":action,"session_id":session,"seen":"","key":"k","part":0}),&key).unwrap_err().code,"invalid_request");}
    }
    #[test]
    fn link_rich_conversation_uses_the_same_grants(){
        let f=Fixture::with_readers(Arc::new(|_,_,_|None),Arc::new(|_,_,_,control|Some(json!({"detail_hidden":!control,"messages":[]}))));let project=f.project();f.host.enable_link("iroh:fixture").unwrap();
        let code=f.host.local(&json!({"action":"link_code"})).unwrap()["code"].clone();let key=random().unwrap();
        let request=f.host.receive_link(&json!({"action":"pair_request","machine":{"id":"link-peer","name":"Phone"},"code":code}),&key,"endpoint").unwrap();
        f.host.local(&json!({"action":"pair_decide","ticket":request["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();let session=f.publish(&project,"ready");
        let body=json!({"action":"conversation","session_id":session,"seen":""});
        assert_eq!(f.host.receive_link(&body,&key,"endpoint").unwrap()["detail_hidden"],true);
        assert!(f.host.receive_link(&json!({"action":"picture","session_id":session,"key":"k","part":0}),&key,"endpoint").is_err());
        f.host.local(&json!({"action":"revoke","peer_id":"link-peer"})).unwrap();assert!(f.host.receive_link(&body,&key,"endpoint").is_err());
    }
    struct TestClock(std::sync::atomic::AtomicU64);
    impl Clock for TestClock {
        fn now(&self) -> Duration {
            Duration::from_secs(self.0.load(std::sync::atomic::Ordering::SeqCst))
        }
        fn unix_seconds(&self) -> u64 {
            1_800_000_000 + self.now().as_secs()
        }
    }
    #[test]
    fn settled_receipts_expire_without_sleeping() {
        let clock = Arc::new(TestClock(std::sync::atomic::AtomicU64::new(0)));
        let host = Coordinator::with(
            Arc::new(crate::machines_store::MemoryStore::default()),
            clock.clone(),
            Arc::new(|_, _| {}),
            Arc::new(|_, _, _| None),
        )
        .unwrap();
        {
            let mut s = host.lock().unwrap();
            s.requests.insert(
                "finished".into(),
                Pending {
                    peer: "peer".into(),
                    session: "session".into(),
                    fingerprint: "body".into(),
                    token: "token".into(),
                    born: Duration::ZERO,
                    screen: None,
                    sender: None,
                    outcome: Some(json!({"state":"sent"})),
                },
            );
        }
        clock.0.store(1201, std::sync::atomic::Ordering::SeqCst);
        host.maintain().unwrap();
        assert!(host.lock().unwrap().requests.is_empty());
    }
    #[test]
    fn a_new_coordinator_renews_request_epoch_but_keeps_machine_identity() {
        let store = Arc::new(crate::machines_store::MemoryStore::default());
        let clock = Arc::new(TestClock(std::sync::atomic::AtomicU64::new(0)));
        let open = || {
            Coordinator::with(
                store.clone(),
                clock.clone(),
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| None),
            )
            .unwrap()
        };
        let first = open();
        let identity = first.view().unwrap()["machine"]["id"].clone();
        let epoch = first.request_epoch();
        drop(first);
        let next = open();
        assert_eq!(next.view().unwrap()["machine"]["id"], identity);
        assert_ne!(next.request_epoch(), epoch);
    }
    #[test]
    fn injected_clock_and_maintain_complete_the_wait_without_a_real_timeout() {
        let clock = Arc::new(TestClock(std::sync::atomic::AtomicU64::new(0)));
        let host = Coordinator::with(
            Arc::new(crate::machines_store::MemoryStore::default()),
            clock.clone(),
            Arc::new(|_, _| {}),
            Arc::new(|_, _, _| None),
        )
        .unwrap();
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut state = host.lock().unwrap();
            state.requests.insert(
                "pending".into(),
                Pending {
                    peer: "peer".into(),
                    session: "session".into(),
                    fingerprint: "body".into(),
                    token: "token".into(),
                    born: Duration::ZERO,
                    screen: None,
                    sender: Some(sender),
                    outcome: None,
                },
            );
        }
        clock.0.store(41, std::sync::atomic::Ordering::SeqCst);
        host.maintain().unwrap();
        assert_eq!(receiver.try_recv().unwrap()["state"], "uncertain");
    }
    #[test]
    fn revoke_closes_admission_when_save_committed_but_sync_reports_failure() {
        use std::sync::atomic::{AtomicBool, Ordering};
        #[derive(Default)]
        struct FaultStore {
            inner: crate::machines_store::MemoryStore,
            fail: AtomicBool,
        }
        struct Tx<'a> {
            inner: Box<dyn Transaction + 'a>,
            fail: &'a AtomicBool,
        }
        impl Transaction for Tx<'_> {
            fn load(&self) -> Result<Option<Value>> {
                self.inner.load()
            }
            fn save(&self, v: &Value) -> Result<()> {
                self.inner.save(v)?;
                if self.fail.load(Ordering::SeqCst) {
                    Err(fail("storage"))
                } else {
                    Ok(())
                }
            }
        }
        impl Storage for FaultStore {
            fn transaction(&self) -> Result<Box<dyn Transaction + '_>> {
                Ok(Box::new(Tx {
                    inner: self.inner.transaction()?,
                    fail: &self.fail,
                }))
            }
            fn share(&self, label: &str) -> Result<Box<dyn Lease>> {
                self.inner.share(label)
            }
        }
        let store = Arc::new(FaultStore::default());
        let host = Coordinator::with(
            store.clone(),
            Arc::new(SystemClock::default()),
            Arc::new(|_, _| {}),
            Arc::new(|_, _, _| None),
        )
        .unwrap();
        host.enable(crate::remote_access::Network {
            host: "pc.test".into(),
            owner: "user@test.invalid".into(),
            name: "test".into(),
            id: "network".into(),
        })
        .unwrap();
        let code = host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
        let key = random().unwrap();
        let ask=host.receive(&json!({"action":"pair_request","machine":{"id":"laptop","name":"Laptop"},"code":code}),&key).unwrap();
        host.local(
            &json!({"action":"pair_decide","ticket":ask["ticket"],"allow":true,"grants":[]}),
        )
        .unwrap();
        store.fail.store(true, Ordering::SeqCst);
        let error = host
            .local(&json!({"action":"revoke","peer_id":"laptop"}))
            .unwrap_err();
        assert!(error.message.contains("could not confirm"));
        assert_eq!(host.view().unwrap()["on"], false);
        assert_eq!(
            store.transaction().unwrap().load().unwrap().unwrap()["inbound"],
            json!([])
        );
    }
    #[test]
    fn pairing_again_refreshes_the_cached_peer_state_and_forget_removes_it() {
        let server = Fixture::new();
        let laptop = Fixture::new();
        let project = server.project();
        let net=crate::machines_net::Network::parse(&json!({"BackendState":"Running","Self":{"UserID":1,"DNSName":"laptop.test.ts.net."},"User":{"1":{"LoginName":"user@test.invalid"}},"CurrentTailnet":{"StableID":"network","Name":"test"},"Peer":{}})).unwrap();
        let send = |_: &str, key: &str, body: &Value| server.host.receive(body, key);
        let pair = || {
            let code = server.host.local(&json!({"action":"pair_code"})).unwrap()["code"].clone();
            let ask=laptop.host.client_with(&json!({"action":"pair_request","address":"http://host.test.ts.net:47832","code":code,"name":"Laptop"}),&net,send).unwrap();
            assert_eq!(
                ask["digits"],
                server.host.view().unwrap()["requests"][0]["digits"]
            );
            server.host.local(&json!({"action":"pair_decide","ticket":ask["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();
            laptop
                .host
                .client_with(
                    &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                    &net,
                    send,
                )
                .unwrap()["peer"]["id"]
                .clone()
        };
        let peer = pair();
        let laptop_id = laptop.host.view().unwrap()["machine"]["id"].clone();
        server
            .host
            .local(&json!({"action":"revoke","peer_id":laptop_id}))
            .unwrap();
        assert_eq!(
            laptop
                .host
                .client_with(&json!({"action":"list","peer_id":peer}), &net, send)
                .unwrap_err()
                .code,
            "not_paired"
        );
        assert_eq!(laptop.host.view().unwrap()["peers"][0]["state"], "revoked");
        assert_eq!(pair(), peer);
        assert_eq!(laptop.host.view().unwrap()["peers"][0]["state"], "paired");
        laptop
            .host
            .local(&json!({"action":"forget","peer_id":peer}))
            .unwrap();
        assert_eq!(laptop.host.view().unwrap()["peers"], json!([]));
        assert!(laptop.host.lock().unwrap().peer_states.is_empty());
    }
    #[test]
    fn completion_preserves_a_bounded_plain_text_reason() {
        let f = Fixture::new();
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut s = f.host.lock().unwrap();
            s.requests.insert(
                "request".into(),
                Pending {
                    peer: "peer".into(),
                    session: "session".into(),
                    fingerprint: "body".into(),
                    token: "reason-token".into(),
                    born: f.host.clock.now(),
                    screen: None,
                    sender: Some(sender),
                    outcome: None,
                },
            );
        }
        let reason = format!("Not ready.\n{}\u{001b}", "ü".repeat(350));
        f.host
            .local(
                &json!({"action":"complete","token":"reason-token","state":"refused","why":reason}),
            )
            .unwrap();
        let got = receiver.try_recv().unwrap();
        let why = got["why"].as_str().unwrap();
        assert_eq!(got["state"], "refused");
        assert!(why.starts_with("Not ready."));
        assert_eq!(why.chars().count(), 300);
        assert!(!why.chars().any(char::is_control));
    }
    #[test]
    fn pairing_digits_include_the_requesting_credential() {
        let a = confirmation("ticket", "host", "laptop", &hash("first-test-key"));
        let b = confirmation("ticket", "host", "laptop", &hash("replacement-test-key"));
        assert_eq!(a.len(), 6);
        assert!(a.bytes().all(|c| c.is_ascii_digit()));
        assert_ne!(a, b);
    }
    #[test]
    fn link_pair_uses_existing_grants_and_removal() {
        let f=Fixture::new(); let project=f.project();
        f.host.enable_link("iroh:fixture").unwrap();
        assert!(f.host.receive_link(&json!({"action":"list"}),"","endpoint").is_err());
        assert!(f.host.receive_link(&json!({"action":"hello"}),"","endpoint").is_err());
        let code=f.host.local(&json!({"action":"link_code"})).unwrap()["code"].clone();
        let key=random().unwrap();
        let request=f.host.receive_link(&json!({"action":"pair_request","machine":{"id":"link-peer","name":"Laptop"},"code":code}),&key,"endpoint").unwrap();
        assert_eq!(request["digits"].as_str().unwrap().len(),6);
        f.host.local(&json!({"action":"pair_decide","ticket":request["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();
        assert_eq!(f.host.receive_link(&json!({"action":"list"}),&key,"endpoint").unwrap()["projects"].as_array().unwrap().len(),1);
        assert!(f.host.receive_link(&json!({"action":"list"}),&key,"other-endpoint").is_err());
        f.host.local(&json!({"action":"revoke","peer_id":"link-peer"})).unwrap();
        assert!(f.host.receive_link(&json!({"action":"list"}),&key,"endpoint").is_err());
        assert!(f.host.network().is_ok());
    }

    #[test]
    fn link_cancelled_enable_never_reopens_sharing(){
        let f=Fixture::new();
        assert!(f.host.enable_link_guarded("iroh:fixture",||false).is_err());
        assert!(!f.host.link_enabled());
        assert!(f.host.network().is_ok());
    }

}

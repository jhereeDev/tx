//! Iroh is a transport, never a second permission store.
use crate::machines::{envelope, fail, random, Coordinator, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use iroh::{
    endpoint::{presets, Connection, RecvStream, SendStream},
    Endpoint, EndpointAddr, RelayMap, RelayMode, RelayUrl, SecretKey,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{runtime::Runtime, sync::Semaphore, time::timeout};
const ALPN: &[u8] = b"tx-machines/1";
const MAX_REQUEST: usize = 64 * 1024;
const MAX_RESPONSE: usize = 1024 * 1024;
const LIMIT: usize = 16;
pub const DISCLOSURE:&str="When you turn this on, public relay servers can see your internet address, device connection ID and connection times and traffic size. They cannot read the encrypted content. Your DNS service sees the relay-name lookups. Your other PC can see your address. Turn this off to disconnect.";
/// Configuration and invitation allowlist have this one source of truth.
pub fn relays() -> Vec<RelayUrl> {
    [
        "https://use1-1.relay.n0.iroh.link.",
        "https://usw1-1.relay.n0.iroh.link.",
        "https://euc1-1.relay.n0.iroh.link.",
        "https://aps1-1.relay.n0.iroh.link.",
    ]
    .iter()
    .map(|s| s.parse().expect("static relay URL"))
    .collect()
}
#[derive(Serialize, Deserialize)]
struct Invitation {
    v: u8,
    address: String,
    code: String,
    expires: u64,
}
fn unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn encode_address(addr: &EndpointAddr) -> Result<String> {
    let value = serde_json::to_vec(addr).map_err(|_| fail("internal"))?;
    let result = format!("iroh:{}", URL_SAFE_NO_PAD.encode(value));
    if result.len() > 4096 {
        return Err(fail("invalid_request"));
    }
    Ok(result)
}
fn decode_address(text: &str) -> Result<EndpointAddr> {
    if text.len() > 4096 {
        return Err(fail("invalid_request"));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(
            text.strip_prefix("iroh:")
                .ok_or_else(|| fail("invalid_request"))?,
        )
        .map_err(|_| fail("invalid_request"))?;
    let addr: EndpointAddr = serde_json::from_slice(&bytes).map_err(|_| fail("invalid_request"))?;
    if addr.ip_addrs().count() > 16
        || addr.relay_urls().count() > 4
        || addr.relay_urls().any(|url| !relays().contains(url))
    {
        return Err(fail("invalid_request"));
    }
    Ok(addr)
}
pub fn decode_invitation(text: &str) -> Result<(String, String)> {
    if text.len() > 4096 {
        return Err(fail("invalid_request"));
    }
    let raw = URL_SAFE_NO_PAD
        .decode(
            text.trim()
                .strip_prefix("txlink1:")
                .ok_or_else(|| fail("invalid_request"))?,
        )
        .map_err(|_| fail("invalid_request"))?;
    let invitation: Invitation =
        serde_json::from_slice(&raw).map_err(|_| fail("invalid_request"))?;
    if invitation.v != 1
        || invitation.expires < unix()
        || invitation.expires > unix() + 125
        || invitation.code.len() != 12
    {
        return Err(fail("expired"));
    }
    decode_address(&invitation.address)?;
    Ok((invitation.address, invitation.code))
}
#[cfg(any(windows, test))]
fn publish_key(
    path: &Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> Result<()> {
    // The Machines host lease serializes key creation across TX windows/processes.
    let temporary = path.with_extension(format!("{}.tmp", random()?));
    let result = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| fail("storage"))?;
        write(&mut file)
            .and_then(|_| file.sync_all())
            .map_err(|_| fail("storage"))?;
        drop(file);
        if path.try_exists().map_err(|_| fail("storage"))? {
            return Err(fail("storage"));
        }
        std::fs::rename(&temporary, path).map_err(|_| fail("storage"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}
fn key(base: &Path) -> Result<SecretKey> {
    #[cfg(windows)]
    {
        let path = base.join("machines-v1/link-key");
        if path.try_exists().map_err(|_| fail("link_key_damaged"))? {
            let m = std::fs::symlink_metadata(&path).map_err(|_| fail("link_key_damaged"))?;
            if !m.is_file() || m.file_type().is_symlink() || m.len() > 8192 {
                return Err(fail("link_key_damaged"));
            }
            let bytes = crate::machines_store::protect(
                &std::fs::read(path).map_err(|_| fail("link_key_damaged"))?,
                false,
            )
            .map_err(|_| fail("link_key_damaged"))?;
            let raw: [u8; 32] = bytes.try_into().map_err(|_| fail("link_key_damaged"))?;
            return Ok(SecretKey::from_bytes(&raw));
        }
        let mut raw = [0u8; 32];
        getrandom::fill(&mut raw).map_err(|_| fail("internal"))?;
        let protected = crate::machines_store::protect(&raw, true)?;
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|_| fail("storage"))?;
        use std::io::Write;
        publish_key(&path, |file| file.write_all(&protected))?;
        Ok(SecretKey::from_bytes(&raw))
    }
    #[cfg(not(windows))]
    {
        let _ = base;
        let mut raw = [0u8; 32];
        getrandom::fill(&mut raw).map_err(|_| fail("internal"))?;
        Ok(SecretKey::from_bytes(&raw))
    }
}
async fn write(send: &mut SendStream, value: &Value, max: usize) -> Result<()> {
    let bytes = serde_json::to_vec(value).map_err(|_| fail("invalid_request"))?;
    if bytes.len() > max {
        return Err(fail("invalid_request"));
    }
    timeout(Duration::from_secs(5), send.write_all(&bytes))
        .await
        .map_err(|_| fail("unreachable"))?
        .map_err(|_| fail("unreachable"))?;
    send.finish().map_err(|_| fail("unreachable"))?;
    Ok(())
}
async fn read(recv: &mut RecvStream, max: usize) -> Result<Value> {
    if recv.is_0rtt() {
        return Err(fail("denied"));
    }
    let bytes = timeout(Duration::from_secs(5), recv.read_to_end(max))
        .await
        .map_err(|_| fail("unreachable"))?
        .map_err(|_| fail("invalid_request"))?;
    serde_json::from_slice(&bytes).map_err(|_| fail("invalid_request"))
}
async fn exchange(conn: &Connection, value: &Value, max: usize) -> Result<Value> {
    timeout(Duration::from_secs(45), async {
        let (mut send, mut recv) = conn.open_bi().await.map_err(|_| fail("unreachable"))?;
        write(&mut send, value, MAX_REQUEST).await?;
        // An authenticated action may wait up to forty seconds for the local input queue.
        let bytes = recv
            .read_to_end(max)
            .await
            .map_err(|_| fail("unreachable"))?;
        serde_json::from_slice(&bytes).map_err(|_| fail("unreachable"))
    })
    .await
    .map_err(|_| fail("unreachable"))?
}
fn selected(conn: &Connection) -> &'static str {
    for p in conn.paths().iter().filter(|p| p.is_selected()) {
        if p.is_ip() {
            return "direct";
        }
        if p.is_relay() {
            return "relay";
        }
    }
    "unknown"
}
#[derive(Clone)]
struct Client {
    conn: Connection,
    gate: Arc<tokio::sync::Mutex<()>>,
}
pub struct Link {
    runtime: Option<Runtime>,
    endpoint: Endpoint,
    own: Arc<Coordinator>,
    stopped: Arc<AtomicBool>,
    inbound: Arc<Mutex<Vec<Connection>>>,
    clients: Mutex<HashMap<String, Client>>,
    client_slots: Arc<Semaphore>,
    dial_gates: Mutex<HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
}
impl Link {
    fn dial_for(&self, address: &str) -> Result<Arc<tokio::sync::Mutex<()>>> {
        let mut gates = self.dial_gates.lock().map_err(|_| fail("internal"))?;
        gates.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = gates.get(address).and_then(std::sync::Weak::upgrade) {
            return Ok(gate);
        }
        if gates.len() >= LIMIT {
            return Err(fail("busy"));
        }
        let gate = Arc::new(tokio::sync::Mutex::new(()));
        gates.insert(address.into(), Arc::downgrade(&gate));
        Ok(gate)
    }
    fn cached(&self, address: &str) -> Result<Option<Client>> {
        Ok(self
            .clients
            .lock()
            .map_err(|_| fail("internal"))?
            .get(address)
            .filter(|c| c.conn.close_reason().is_none())
            .cloned())
    }
    pub fn start(base: &Path, own: Arc<Coordinator>) -> Result<Self> {
        Self::start_mode(base, own, true, false, || true)
    }
    pub fn start_guarded(
        base: &Path,
        own: Arc<Coordinator>,
        wanted: impl Fn() -> bool,
    ) -> Result<Self> {
        Self::start_mode(base, own, true, false, wanted)
    }
    pub fn is_closed(&self) -> bool {
        self.endpoint.is_closed() || self.stopped.load(Ordering::Acquire)
    }
    /// Local-only fixture mode never contacts public relays. Used by the two-process probe.
    #[cfg(test)]
    fn start_local(base: &Path, own: Arc<Coordinator>) -> Result<Self> {
        Self::start_mode(base, own, false, false, || true)
    }
    fn start_mode(
        base: &Path,
        own: Arc<Coordinator>,
        public: bool,
        relay_only: bool,
        wanted: impl Fn() -> bool,
    ) -> Result<Self> {
        if !wanted() {
            return Err(fail("expired"));
        }
        if !own.owns_host() {
            return Err(fail("host_busy"));
        }
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(20)
            .enable_all()
            .build()
            .map_err(|_| fail("internal"))?;
        let secret = key(base)?;
        let endpoint = runtime.block_on(async {
            let builder = Endpoint::builder(presets::Minimal)
                .dns_resolver(
                    iroh::dns::DnsResolver::builder()
                        .with_system_defaults()
                        .disable_fallback()
                        .build(),
                )
                .portmapper_config(iroh::endpoint::PortmapperConfig::Disabled)
                .secret_key(secret)
                .alpns(vec![ALPN.to_vec()])
                .relay_mode(if public {
                    RelayMode::Custom(RelayMap::from_iter(relays()))
                } else {
                    RelayMode::Disabled
                });
            let builder = if relay_only {
                builder.clear_ip_transports()
            } else {
                builder
            };
            let endpoint = builder.bind().await.map_err(|_| fail("unreachable"))?;
            if public
                && timeout(Duration::from_secs(20), endpoint.online())
                    .await
                    .is_err()
            {
                endpoint.close().await;
                return Err(fail("unreachable"));
            }
            Ok(endpoint)
        })?;
        let address = encode_address(&endpoint.addr())?;
        if let Err(error) = own.enable_link_guarded(&address, wanted) {
            runtime.block_on(endpoint.close());
            return Err(error);
        }
        let stopped = Arc::new(AtomicBool::new(false));
        let inbound = Arc::new(Mutex::new(Vec::<Connection>::new()));
        let ep = endpoint.clone();
        let end = stopped.clone();
        let host = own.clone();
        let active = inbound.clone();
        runtime.spawn(async move {
            let slots = Arc::new(Semaphore::new(LIMIT));
            let unpaired = Arc::new(Semaphore::new(4));
            while !end.load(Ordering::Acquire) {
                if !host.link_enabled() {
                    end.store(true, Ordering::Release);
                    ep.close().await;
                    break;
                }
                let incoming = match timeout(Duration::from_millis(200), ep.accept()).await {
                    Ok(Some(incoming)) => incoming,
                    Ok(None) => {
                        end.store(true, Ordering::Release);
                        break;
                    }
                    Err(_) => continue,
                };
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    incoming.refuse();
                    continue;
                };
                let host = host.clone();
                let active = active.clone();
                let end = end.clone();
                let unpaired = unpaired.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let Ok(Ok(conn)) = timeout(Duration::from_secs(2), incoming).await else {
                        return;
                    };
                    let remote = conn.remote_id().to_string();
                    let pairing = match admit_pairing(&host, &remote, &unpaired) {
                        Ok(permit) => permit,
                        Err(_) => {
                            conn.close(1u32.into(), b"pairing unavailable");
                            return;
                        }
                    };
                    if let Ok(mut all) = active.lock() {
                        all.retain(|c| c.close_reason().is_none());
                        all.push(conn.clone());
                    }
                    let _ = serve(&conn, host, end, pairing).await;
                    conn.close(0u32.into(), b"closed");
                });
            }
        });
        let result = Self {
            runtime: Some(runtime),
            endpoint,
            own,
            stopped,
            inbound,
            clients: Mutex::new(HashMap::new()),
            client_slots: Arc::new(Semaphore::new(LIMIT)),
            dial_gates: Mutex::new(HashMap::new()),
        };
        Ok(result)
    }
    pub fn address(&self) -> Result<String> {
        encode_address(&self.endpoint.addr())
    }
    pub fn invitation(&self) -> Result<Value> {
        let pair = self.own.local(&json!({"action":"link_code"}))?;
        let address = self.address()?;
        let value = Invitation {
            v: 1,
            address: address.clone(),
            code: pair["code"]
                .as_str()
                .ok_or_else(|| fail("internal"))?
                .into(),
            expires: unix() + 120,
        };
        let code = format!(
            "txlink1:{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&value).map_err(|_| fail("internal"))?)
        );
        if code.len() > 4096 {
            return Err(fail("invalid_request"));
        }
        Ok(json!({"code":code,"address":address,"expires_in":120}))
    }
    pub fn view(&self, mut value: Value) -> Value {
        decorate(&mut value);
        if let Some(peers) = value["peers"].as_array_mut() {
            if let Ok(clients) = self.clients.lock() {
                for p in peers {
                    if p["road"] == "link" {
                        p["connection"] = clients
                            .get(p["address"].as_str().unwrap_or(""))
                            .filter(|c| c.conn.close_reason().is_none())
                            .map(|c| selected(&c.conn))
                            .unwrap_or("unknown")
                            .into();
                    }
                }
            }
        }
        value
    }
    pub fn close(&self) {
        self.stopped.store(true, Ordering::Release);
        self.runtime
            .as_ref()
            .unwrap()
            .block_on(self.endpoint.close());
    }
    pub fn prune_removed(&self) {
        if let Ok(all) = self.inbound.lock() {
            for conn in all.iter() {
                if !self.own.link_peer_allowed(&conn.remote_id().to_string()) {
                    conn.close(1u32.into(), b"permission changed");
                }
            }
        }
    }
    pub fn prune_clients(&self) {
        let Ok(view) = self.own.view() else { return };
        let addresses: Vec<_> = view["peers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| p["address"].as_str())
            .collect();
        if let Ok(mut all) = self.clients.lock() {
            all.retain(|address, client| {
                if addresses.contains(&address.as_str()) {
                    true
                } else {
                    client.conn.close(1u32.into(), b"forgotten");
                    false
                }
            });
        }
    }
    pub fn request(&self, address: &str, key: &str, body: &Value) -> Result<Value> {
        if self.stopped.load(Ordering::Acquire) || !self.own.link_enabled() {
            return Err(fail("unreachable"));
        }
        let _slot = self
            .client_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| fail("busy"))?;
        let addr = decode_address(address)?;
        let result = self.runtime.as_ref().unwrap().block_on(async {
            timeout(Duration::from_secs(45), async {
                // Cached peers never wait behind connection establishment.
                let client = if let Some(c) = self.cached(address)? {
                    c
                } else {
                    let gate = self.dial_for(address)?;
                    let _dial = timeout(Duration::from_secs(12), gate.lock())
                        .await
                        .map_err(|_| fail("busy"))?;
                    if let Some(c) = self.cached(address)? {
                        c
                    } else {
                        {
                            let mut all = self.clients.lock().map_err(|_| fail("internal"))?;
                            all.retain(|_, c| c.conn.close_reason().is_none());
                            if all.len() >= LIMIT {
                                return Err(fail("busy"));
                            }
                        }
                        // Retry connection establishment only, never an application frame. A saved
                        // home relay may change after roaming; all candidates come from our fixed list.
                        let mut candidates = vec![addr.clone()];
                        for relay in relays() {
                            if !addr.relay_urls().any(|r| r == &relay)
                                && addr.relay_urls().next().is_some()
                            {
                                let mut candidate =
                                    EndpointAddr::new(addr.id).with_relay_url(relay);
                                for ip in addr.ip_addrs() {
                                    candidate = candidate.with_ip_addr(*ip);
                                }
                                candidates.push(candidate);
                            }
                        }
                        let mut connected = None;
                        for candidate in candidates {
                            if let Ok(Ok(c)) = timeout(
                                Duration::from_secs(3),
                                self.endpoint.connect(candidate, ALPN),
                            )
                            .await
                            {
                                connected = Some(c);
                                break;
                            }
                        }
                        let conn = connected.ok_or_else(|| fail("unreachable"))?;
                        let challenge =
                            exchange(&conn, &json!({"v":1,"action":"ready"}), 1024).await?;
                        let nonce = challenge["challenge"]
                            .as_str()
                            .filter(|s| s.len() == 64)
                            .ok_or_else(|| fail("denied"))?;
                        let response =
                            exchange(&conn, &json!({"v":1,"challenge":nonce}), 1024).await?;
                        if response["ready"] != true {
                            return Err(fail("denied"));
                        }
                        let c = Client {
                            conn,
                            gate: Arc::new(tokio::sync::Mutex::new(())),
                        };
                        let mut all = self.clients.lock().map_err(|_| fail("internal"))?;
                        all.retain(|_, c| c.conn.close_reason().is_none());
                        if all.len() >= LIMIT {
                            c.conn.close(0u32.into(), b"connection limit");
                            return Err(fail("busy"));
                        }
                        all.insert(address.into(), c.clone());
                        c
                    }
                };
                let _guard = timeout(Duration::from_secs(1), client.gate.lock())
                    .await
                    .map_err(|_| fail("busy"))?;
                let response = exchange(
                    &client.conn,
                    &json!({"v":1,"key":key,"body":body}),
                    MAX_RESPONSE,
                )
                .await?;
                if response["ok"] == true {
                    Ok(response["value"].clone())
                } else {
                    Err(fail(
                        response["error"]["code"].as_str().unwrap_or("unreachable"),
                    ))
                }
            })
            .await
            .unwrap_or_else(|_| Err(fail("unreachable")))
        });
        if result.as_ref().is_err_and(|e| e.code == "unreachable") {
            if let Ok(mut clients) = self.clients.lock() {
                if let Some(c) = clients.remove(address) {
                    c.conn.close(0u32.into(), b"disconnected");
                }
            }
        }
        result
    }
}
impl Drop for Link {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        if let Some(rt) = self.runtime.take() {
            let ep = self.endpoint.clone();
            rt.spawn(async move {
                ep.close().await;
            });
            rt.shutdown_background();
        }
    }
}
pub fn decorate(value: &mut Value) {
    value["link"]["disclosure"] = DISCLOSURE.into();
    value["link"]["relays"] = json!(relays().iter().map(ToString::to_string).collect::<Vec<_>>());
    if let Some(peers) = value["peers"].as_array_mut() {
        for peer in peers {
            if peer["road"] == "link" && peer["connection"].is_null() {
                peer["connection"] = "unknown".into();
            }
        }
    }
}
fn fresh_answer(answer: &Value, nonce: &str) -> bool {
    answer["v"] == 1 && nonce.len() == 64 && answer["challenge"] == nonce
}
fn admit_pairing(
    own: &Coordinator,
    remote: &str,
    slots: &Arc<Semaphore>,
) -> Result<Option<tokio::sync::OwnedSemaphorePermit>> {
    if own.link_peer_allowed(remote) {
        return Ok(None);
    }
    if !own.link_pairing_allowed(remote) {
        return Err(fail("not_paired"));
    }
    slots
        .clone()
        .try_acquire_owned()
        .map(Some)
        .map_err(|_| fail("busy"))
}
async fn serve(
    conn: &Connection,
    own: Arc<Coordinator>,
    stopped: Arc<AtomicBool>,
    mut pairing: Option<tokio::sync::OwnedSemaphorePermit>,
) -> Result<()> {
    let nonce = random()?;
    let (mut send, mut recv) = timeout(Duration::from_secs(5), conn.accept_bi())
        .await
        .map_err(|_| fail("expired"))?
        .map_err(|_| fail("unreachable"))?;
    let ready = read(&mut recv, 1024).await?;
    if ready["v"] != 1 || ready["action"] != "ready" {
        return Err(fail("denied"));
    }
    write(&mut send, &json!({"v":1,"challenge":nonce}), 1024).await?;
    let (mut send, mut recv) = timeout(Duration::from_secs(5), conn.accept_bi())
        .await
        .map_err(|_| fail("expired"))?
        .map_err(|_| fail("unreachable"))?;
    let answer = read(&mut recv, 1024).await?;
    if !fresh_answer(&answer, &nonce) {
        return Err(fail("denied"));
    }
    write(&mut send, &json!({"v":1,"ready":true}), 1024).await?;
    let remote = conn.remote_id().to_string();
    let started = Instant::now();
    let mut authorized = false;
    while !stopped.load(Ordering::Acquire) {
        if !own.link_enabled() {
            break;
        }
        if own.link_peer_allowed(&remote) {
            authorized = true;
            pairing.take();
        } else if authorized
            || !own.link_pairing_allowed(&remote)
            || started.elapsed() > Duration::from_secs(120)
        {
            break;
        }
        let (mut send, mut recv) = match timeout(Duration::from_millis(250), conn.accept_bi()).await
        {
            Ok(Ok(s)) => s,
            Err(_) => continue,
            _ => break,
        };
        let request = read(&mut recv, MAX_REQUEST).await?;
        if request["v"] != 1 {
            return Err(fail("unsupported"));
        }
        let key = request["key"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .ok_or_else(|| fail("invalid_request"))?
            .to_owned();
        let body = request["body"].clone();
        let host = own.clone();
        let endpoint = remote.clone();
        let result = tokio::task::spawn_blocking(move || host.receive_link(&body, &key, &endpoint))
            .await
            .map_err(|_| fail("internal"))?;
        write(&mut send, &envelope(result), MAX_RESPONSE).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machines_store::MemoryStore;
    struct Fixture {
        base: std::path::PathBuf,
        own: Arc<Coordinator>,
        link: Link,
        events: Arc<Mutex<Vec<(String, Value)>>>,
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!("tx-link-test-{}", random().unwrap()));
            std::fs::create_dir_all(&base).unwrap();
            let events = Arc::new(Mutex::new(vec![]));
            let capture = events.clone();
            let own = Coordinator::with(
                Arc::new(MemoryStore::default()),
                Arc::new(crate::machines::SystemClock::default()),
                Arc::new(move |n, v| capture.lock().unwrap().push((n.into(), v))),
                Arc::new(|_, _, _| None),
            )
            .unwrap();
            own.claim_host("test").unwrap();
            let link = Link::start_local(&base, own.clone()).unwrap();
            Self {
                base,
                own,
                link,
                events,
            }
        }
        fn project(&self) -> String {
            self.own.local(&json!({"action":"project","project":"/fixture/project","name":"Fixture","shared":true,"remember":false})).unwrap()["projects"][0]["id"].as_str().unwrap().into()
        }
        fn pair(&self, client: &Fixture, project: &str) -> String {
            let invitation = self.link.invitation().unwrap();
            let (address, code) = decode_invitation(invitation["code"].as_str().unwrap()).unwrap();
            let ask = client
                .own
                .client_link(
                    &json!({"action":"pair_request","address":address,"code":code,"name":"Laptop"}),
                    |a, k, b| client.link.request(a, k, b),
                )
                .unwrap();
            assert_eq!(
                self.own.view().unwrap()["requests"][0]["digits"],
                ask["digits"]
            );
            assert!(self
                .own
                .link_pairing_allowed(&client.link.endpoint.id().to_string()));
            assert!(!self.own.link_pairing_allowed("another endpoint"));
            let pending = client
                .own
                .client_link(
                    &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                    |a, k, b| client.link.request(a, k, b),
                )
                .unwrap();
            assert_eq!(pending["state"], "pending");
            self.own.local(&json!({"action":"pair_decide","ticket":ask["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"control","start":false}]})).unwrap();
            let result = client
                .own
                .client_link(
                    &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                    |a, k, b| client.link.request(a, k, b),
                )
                .unwrap();
            result["peer"]["id"].as_str().unwrap().into()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            self.link.close();
            self.own.stop();
            self.own.release_host();
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }
    #[test]
    fn pairing_admission_has_four_slots_and_releases_them() {
        let f = Fixture::new();
        f.link.invitation().unwrap();
        let slots = Arc::new(Semaphore::new(4));
        let mut permits = Vec::new();
        for _ in 0..4 {
            permits.push(admit_pairing(&f.own, "fixture endpoint", &slots).unwrap());
        }
        assert_eq!(
            admit_pairing(&f.own, "fixture endpoint", &slots)
                .err()
                .unwrap()
                .code,
            "busy"
        );
        permits.pop();
        assert!(admit_pairing(&f.own, "fixture endpoint", &slots).is_ok());
    }
    #[test]
    fn closed_endpoint_finishes_the_accept_loop() {
        let f = Fixture::new();
        f.link
            .runtime
            .as_ref()
            .unwrap()
            .block_on(f.link.endpoint.close());
        let deadline = Instant::now() + Duration::from_secs(1);
        while !f.link.stopped.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(f.link.stopped.load(Ordering::Acquire));
    }
    #[test]
    fn cached_peer_does_not_wait_for_an_unrelated_dial() {
        let host = Fixture::new();
        let client = Fixture::new();
        let project = host.project();
        let peer = host.pair(&client, &project);
        let gate = client.link.dial_for("another address").unwrap();
        let _held = gate.blocking_lock();
        let result = client
            .own
            .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| {
                client.link.request(a, k, b)
            });
        assert!(result.is_ok(), "cached peer waited for a dial: {result:?}");
    }
    #[test]
    fn dial_gates_are_independent_and_reused() {
        let f = Fixture::new();
        let a = f.link.dial_for("a").unwrap();
        assert!(Arc::ptr_eq(&a, &f.link.dial_for("a").unwrap()));
        assert!(!Arc::ptr_eq(&a, &f.link.dial_for("b").unwrap()));
    }
    #[test]
    fn unpaired_admission_requires_a_live_invitation() {
        let f = Fixture::new();
        assert!(!f.own.link_pairing_allowed("new endpoint"));
        f.link.invitation().unwrap();
        assert!(f.own.link_pairing_allowed("new endpoint"));
        f.own.disable_link().unwrap();
        assert!(!f.own.link_pairing_allowed("new endpoint"));
    }
    #[test]
    fn interrupted_key_save_does_not_publish_a_partial_file() {
        let root = std::env::temp_dir().join(format!("tx-link-save-{}", random().unwrap()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("key");
        let result = publish_key(&path, |file| {
            use std::io::Write;
            file.write_all(b"fixture")?;
            Err(std::io::Error::other("interrupted fixture"))
        });
        assert!(result.is_err());
        assert!(!path.exists());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        publish_key(&path, |file| {
            use std::io::Write;
            file.write_all(b"complete fixture")
        })
        .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"complete fixture");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn damaged_key_has_a_recovery_message_and_is_preserved() {
        let root = std::env::temp_dir().join(format!("tx-link-key-{}", random().unwrap()));
        std::fs::create_dir_all(root.join("machines-v1")).unwrap();
        let path = root.join("machines-v1/link-key");
        std::fs::write(&path, b"damaged fixture").unwrap();
        let error = key(&root).err().unwrap();
        assert_eq!(error.code, "link_key_damaged");
        assert!(error.message.contains("pair again"));
        assert_eq!(std::fs::read(&path).unwrap(), b"damaged fixture");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn local_pairing_and_removed_device_use_one_authority() {
        let host = Fixture::new();
        let client = Fixture::new();
        let project = host.project();
        assert!(client
            .link
            .request(&host.link.address().unwrap(), "", &json!({"action":"list"}))
            .is_err());
        let peer = host.pair(&client, &project);
        let list = client
            .own
            .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| {
                client.link.request(a, k, b)
            })
            .unwrap();
        assert_eq!(list["projects"].as_array().unwrap().len(), 1);
        let inbound = host.own.view().unwrap()["grants"][0]["peer_id"].clone();
        host.own
            .local(&json!({"action":"revoke","peer_id":inbound}))
            .unwrap();
        host.link.prune_removed();
        assert!(client
            .own
            .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| client
                .link
                .request(a, k, b))
            .is_err());
    }
    #[test]
    fn wrong_comparison_digits_never_save_a_peer() {
        let host = Fixture::new();
        let client = Fixture::new();
        let code = host.own.local(&json!({"action":"link_code"})).unwrap()["code"].clone();
        let result=client.own.client_link(&json!({"action":"pair_request","address":host.link.address().unwrap(),"code":code,"name":"Laptop"}),|a,k,b|{
            let mut response=client.link.request(a,k,b)?;
            let digits=response["digits"].as_str().unwrap();
            assert_eq!(digits.len(),6);
            let different=format!("{}{}",(digits.as_bytes()[0]-b'0'+1)%10,&digits[1..]);
            response["digits"]=different.into();Ok(response)
        });
        assert_eq!(result.unwrap_err().code, "denied");
        assert_eq!(
            host.own.view().unwrap()["requests"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(client.own.view().unwrap()["peers"]
            .as_array()
            .unwrap()
            .is_empty());
    }
    #[test]
    fn second_window_cannot_start_an_endpoint() {
        let store = Arc::new(MemoryStore::default());
        let make = || {
            Coordinator::with(
                store.clone(),
                Arc::new(crate::machines::SystemClock::default()),
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| None),
            )
            .unwrap()
        };
        let first = make();
        let second = make();
        first.claim_host("first").unwrap();
        assert!(second.claim_host("second").is_err());
        assert!(Link::start_local(Path::new("unused-test-path"), second).is_err());
        first.release_host();
    }
    #[test]
    fn loss_of_reply_and_reconnect_never_dispatch_twice() {
        let host = Fixture::new();
        let client = Fixture::new();
        let project = host.project();
        let peer = host.pair(&client, &project);
        host.own.local(&json!({"action":"publish","project_id":project,"ais":[{"terminal_id":4,"name":"Fake AI","provider":"codex","status":"ready","screen":1,"text":"fixture"}]})).unwrap();
        let list = client
            .own
            .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| {
                client.link.request(a, k, b)
            })
            .unwrap();
        let request = json!({"action":"prompt","peer_id":peer,"session_id":list["ais"][0]["id"],"request_id":format!("{}:fixture",list["request_epoch"].as_str().unwrap()),"text":"unpaid fake input"});
        std::thread::scope(|scope| {
            let result = scope.spawn(|| {
                client
                    .own
                    .client_link(&request, |a, k, b| client.link.request(a, k, b))
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            let token = loop {
                if let Some((_, v)) = host
                    .events
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|(n, _)| n == "machines-input")
                {
                    break v["token"].clone();
                }
                assert!(Instant::now() < deadline, "fake input not dispatched");
                std::thread::sleep(Duration::from_millis(10));
            };
            // End the transport after dispatch; the only effect is a counted fake input event.
            for c in client.link.clients.lock().unwrap().values() {
                c.conn.close(0u32.into(), b"test network loss");
            }
            host.own
                .local(&json!({"action":"complete","token":token,"state":"sent"}))
                .unwrap();
            let reply = result.join().unwrap().unwrap();
            assert!(["sent", "uncertain"].contains(&reply["state"].as_str().unwrap()));
        });
        let reply = client
            .own
            .client_link(&request, |a, k, b| client.link.request(a, k, b))
            .unwrap();
        assert_eq!(reply["state"], "sent");
        assert_eq!(
            host.events
                .lock()
                .unwrap()
                .iter()
                .filter(|(n, _)| n == "machines-input")
                .count(),
            1
        );
    }
    #[test]
    fn off_view_does_not_create_any_transport() {
        let own = Coordinator::with(
            Arc::new(MemoryStore::default()),
            Arc::new(crate::machines::SystemClock::default()),
            Arc::new(|_, _| {}),
            Arc::new(|_, _, _| None),
        )
        .unwrap();
        let mut view = own.view().unwrap();
        decorate(&mut view);
        assert_eq!(view["link"]["enabled"], false);
        assert!(view["link"]["address"].is_null());
        assert!(!own.owns_host());
        assert!(decode_invitation("txlink1:bad").is_err());
        assert!(decode_invitation(&"a".repeat(4097)).is_err());
    }
    #[test]
    #[ignore = "child entry point for two_process_connection"]
    fn process_host() {
        let Some(base) = std::env::var_os("TX_LINK_TEST_DIR").map(std::path::PathBuf::from) else {
            return;
        };
        let mut host = Fixture::new();
        if std::env::var_os("TX_LINK_PUBLIC_PROBE").is_some() {
            host.link.close();
            host.link = Link::start_mode(
                &host.base,
                host.own.clone(),
                true,
                std::env::var_os("TX_LINK_RELAY_ONLY").is_some(),
                || true,
            )
            .unwrap();
        }
        let project = host.project();
        std::fs::write(
            base.join("invitation.json"),
            serde_json::to_vec(&host.link.invitation().unwrap()).unwrap(),
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(45);
        while !base.join("done").exists() {
            assert!(Instant::now() < deadline, "probe timed out");
            for request in host.own.view().unwrap()["requests"].as_array().unwrap() {
                host.own.local(&json!({"action":"pair_decide","ticket":request["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"view","start":false}]})).unwrap();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    /// A host with three made-up AIs that a real phone or an emulator can use. Every sent action goes to log.txt.
    #[test]
    #[ignore = "started by hand for the phone app"]
    fn phone_playground() {
        let Some(base) = std::env::var_os("TX_LINK_TEST_DIR").map(std::path::PathBuf::from) else {
            return;
        };
        let seconds = std::env::var("TX_LINK_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(300);
        let mut host = Fixture::new();
        host.link.close();
        host.link = Link::start_mode(&host.base, host.own.clone(), true, false, || true).unwrap();
        let project = host.project();
        let question = "Which file should I open?\n\n 1. status.md\n 2. MEMORY.md\n";
        let mut ais = [
            (1, "Claude", "claude", "waiting", question.to_owned(), "Choose a file"),
            (2, "Codex", "codex", "ready", "Ready for the next task.".to_owned(), "Review the login"),
            (3, "Grok", "grok", "working", "Reading 12 files…".to_owned(), "Write the notes"),
        ];
        let deadline = Instant::now() + Duration::from_secs(seconds);
        let (mut screen, mut done, mut log, mut invited, mut published) =
            (1, 0, String::new(), None::<Instant>, None::<Instant>);
        while !base.join("done").exists() && Instant::now() < deadline {
            if invited.is_none_or(|t| t.elapsed() > Duration::from_secs(100)) {
                std::fs::write(
                    base.join("invitation.json"),
                    serde_json::to_vec(&host.link.invitation().unwrap()).unwrap(),
                )
                .unwrap();
                invited = Some(Instant::now());
            }
            for r in host.own.view().unwrap()["requests"].as_array().unwrap() {
                log += &format!("pairing {} digits {}\n", r["machine"]["name"], r["digits"]);
                std::fs::write(base.join("log.txt"), &log).unwrap();
                if base.join("allow").exists() {
                    host.own.local(&json!({"action":"pair_decide","ticket":r["ticket"],"allow":true,"grants":[{"project_id":project,"permission":"control","start":false}]})).unwrap();
                }
            }
            let new: Vec<Value> = {
                let events = host.events.lock().unwrap();
                let inputs: Vec<Value> = events
                    .iter()
                    .filter(|(n, _)| n == "machines-input")
                    .map(|(_, v)| v.clone())
                    .collect();
                inputs[done..].to_vec()
            };
            for event in new {
                done += 1;
                screen += 1;
                let ai = ais
                    .iter_mut()
                    .find(|a| a.0 == event["terminal_id"])
                    .unwrap();
                match event["kind"].as_str().unwrap() {
                    "stop" => (ai.3, ai.4) = ("ready", "Stopped. The AI stays open.".into()),
                    kind => {
                        ai.3 = "ready";
                        ai.4 = format!("Got your {kind}: {}{}", event["text"].as_str().unwrap_or(""), event["key"].as_str().unwrap_or(""));
                    }
                }
                log += &format!("{} {} {}{}\n", ai.1, event["kind"], event["text"], event["key"]);
                std::fs::write(base.join("log.txt"), &log).unwrap();
                // A file `slow` keeps the PC silent after the words arrived, to close the phone app in between.
                if base.join("slow").exists() { std::thread::sleep(Duration::from_secs(4)); }
                host.own.local(&json!({"action":"complete","token":event["token"],"state":"sent"})).unwrap();
                published = None;
            }
            if published.is_none_or(|t| t.elapsed() > Duration::from_secs(1)) {
                let list: Vec<Value> = ais.iter().map(|a| json!({"terminal_id":a.0,"name":a.1,"provider":a.2,"status":a.3,"screen":screen,"text":a.4,"title":a.5})).collect();
                host.own.local(&json!({"action":"publish","project_id":project,"ais":list})).unwrap();
                published = Some(Instant::now());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    #[test]
    fn two_process_connection() {
        let mut client = Fixture::new();
        if std::env::var_os("TX_LINK_PUBLIC_PROBE").is_some() {
            client.link.close();
            client.link = Link::start_mode(
                &client.base,
                client.own.clone(),
                true,
                std::env::var_os("TX_LINK_RELAY_ONLY").is_some(),
                || true,
            )
            .unwrap();
        }
        let mut child = std::process::Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "machines_link::tests::process_host",
                "--ignored",
                "--nocapture",
            ])
            .env("TX_LINK_TEST_DIR", &client.base)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            child.creation_flags(0x08000000);
        }
        let mut child = child.spawn().unwrap();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let deadline = Instant::now() + Duration::from_secs(35);
            while !client.base.join("invitation.json").exists() {
                assert!(Instant::now() < deadline, "server not ready");
                assert!(child.try_wait().unwrap().is_none(), "server exited");
                std::thread::sleep(Duration::from_millis(20));
            }
            let value: Value = serde_json::from_slice(
                &std::fs::read(client.base.join("invitation.json")).unwrap(),
            )
            .unwrap();
            let (address, code) = decode_invitation(value["code"].as_str().unwrap()).unwrap();
            let ask=client.own.client_link(&json!({"action":"pair_request","address":address,"code":code,"name":"Second process"}),|a,k,b|client.link.request(a,k,b)).unwrap();
            let peer = loop {
                let reply = client
                    .own
                    .client_link(
                        &json!({"action":"pair_poll","ticket":ask["ticket"]}),
                        |a, k, b| client.link.request(a, k, b),
                    )
                    .unwrap();
                if reply["state"] == "paired" {
                    break reply["peer"]["id"].clone();
                }
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(30));
            };
            let list = client
                .own
                .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| {
                    client.link.request(a, k, b)
                })
                .unwrap();
            assert_eq!(list["projects"].as_array().unwrap().len(), 1);
            for c in client.link.clients.lock().unwrap().values() {
                c.conn.close(0u32.into(), b"ordinary reconnect");
            }
            client
                .own
                .client_link(&json!({"action":"list","peer_id":peer}), |a, k, b| {
                    client.link.request(a, k, b)
                })
                .unwrap();
            let view = client.link.view(client.own.view().unwrap());
            println!(
                "two-process path={}",
                view["peers"][0]["connection"].as_str().unwrap_or("unknown")
            );
            std::fs::write(client.base.join("done"), "1").unwrap();
        }));
        if result.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().unwrap();
        if let Err(panic) = result {
            std::panic::resume_unwind(panic);
        }
        assert!(status.success());
    }
    #[test]
    fn connection_freshness_never_reuses_a_previous_connection_answer() {
        let current = "a".repeat(64);
        let previous = "b".repeat(64);
        assert!(fresh_answer(&json!({"v":1,"challenge":current}), &current));
        assert!(!fresh_answer(
            &json!({"v":1,"challenge":previous}),
            &current
        ));
        assert!(!fresh_answer(&json!({"v":1,"action":"prompt"}), &current));
        assert!(!fresh_answer(&json!({"v":2,"challenge":current}), &current));
    }
    #[test]
    fn coordinator_stop_closes_the_actual_endpoint() {
        let host = Fixture::new();
        assert!(!host.link.endpoint.is_closed());
        host.own.stop();
        let deadline = Instant::now() + Duration::from_secs(2);
        while !host.link.endpoint.is_closed() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            host.link.endpoint.is_closed(),
            "sharing off must close the UDP and relay endpoint"
        );
    }
}

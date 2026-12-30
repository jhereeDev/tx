//! Native-only HTTP over a verified personal Tailscale network. No redirect or proxy fallback.
use crate::machines::{envelope, fail, Coordinator, Result};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, Response};
use serde_json::Value;
use std::{
    collections::HashMap,
    io::Read,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
pub const PORT: u16 = 47832;
#[derive(Clone)]
pub struct Network {
    pub identity: crate::remote_access::Network,
    peers: HashMap<String, Vec<IpAddr>>,
}
impl Network {
    pub fn parse(v: &Value) -> Result<Self> {
        let identity = crate::remote_access::network(v).map_err(|_| fail("network_changed"))?;
        let mut peers = HashMap::new();
        if let Some(all) = v["Peer"].as_object() {
            for p in all.values() {
                let name = p["DNSName"]
                    .as_str()
                    .unwrap_or("")
                    .trim_end_matches('.')
                    .to_ascii_lowercase();
                let ips: Vec<IpAddr> = p["TailscaleIPs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|i| i.as_str()?.parse().ok())
                    .filter(private_ip)
                    .collect();
                if !name.is_empty() && !ips.is_empty() {
                    peers.insert(name, ips);
                }
            }
        }
        Ok(Self { identity, peers })
    }
    fn destination(&self, address: &str) -> Result<(url::Url, SocketAddr)> {
        let url = url::Url::parse(address).map_err(|_| fail("invalid_request"))?;
        if url.scheme() != "http"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
            || url.port() != Some(PORT)
        {
            return Err(fail("denied"));
        }
        let host = url.host_str().ok_or_else(|| fail("denied"))?;
        let ip = self
            .peers
            .get(host)
            .and_then(|ips| ips.first())
            .ok_or_else(|| fail("network_changed"))?;
        Ok((url, SocketAddr::new(*ip, PORT)))
    }
}
fn private_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            o[0] == 100 && (64..=127).contains(&o[1])
        }
        IpAddr::V6(v) => {
            let o = v.octets();
            o[..6] == [0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0]
        }
    }
}
/// Read-only status query, with bounded output and wait. Never runs Serve.
pub fn run(args: &[&str]) -> Result<Vec<u8>> {
    #[cfg(windows)]
    let program =
        PathBuf::from(std::env::var_os("ProgramFiles").ok_or_else(|| fail("unreachable"))?)
            .join("Tailscale/tailscale.exe");
    #[cfg(not(windows))]
    let program = ["/usr/bin/tailscale", "/usr/local/bin/tailscale"]
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_file())
        .ok_or_else(|| fail("unreachable"))?;
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_| fail("unreachable"))?;
    let stdout = child.stdout.take().ok_or_else(|| fail("unreachable"))?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(1024 * 1024 + 1).read_to_end(&mut bytes);
        let _ = tx.send((result, bytes));
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err(fail("unreachable"));
                }
                break;
            }
            Ok(None) if start.elapsed() < Duration::from_secs(4) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(fail("unreachable"));
            }
        }
    }
    let (result, bytes) = rx
        .recv_timeout(Duration::from_millis(100))
        .map_err(|_| fail("unreachable"))?;
    if result.is_err() || bytes.len() > 1024 * 1024 {
        return Err(fail("unreachable"));
    }
    Ok(bytes)
}
fn read_status() -> Result<Network> {
    Network::parse(
        &serde_json::from_slice(&run(&["status", "--json"])?)
            .map_err(|_| fail("network_changed"))?,
    )
}
/// Process-shared status. A fresh call is mandatory for pairing, sharing and writes.
pub struct StatusCache {
    clock: Arc<dyn crate::machines::Clock>,
    saved: std::sync::Mutex<Option<(Duration, Network)>>,
}
impl StatusCache {
    pub fn new(clock: Arc<dyn crate::machines::Clock>) -> Self {
        Self {
            clock,
            saved: std::sync::Mutex::new(None),
        }
    }
    pub fn get(&self, fresh: bool, read: impl FnOnce() -> Result<Network>) -> Result<Network> {
        let mut saved = self.saved.lock().map_err(|_| fail("internal"))?;
        if !fresh {
            if let Some((at, net)) = saved.as_ref() {
                if self.clock.now().saturating_sub(*at) < Duration::from_secs(10) {
                    return Ok(net.clone());
                }
            }
        }
        match read() {
            Ok(net) => {
                *saved = Some((self.clock.now(), net.clone()));
                Ok(net)
            }
            Err(e) => {
                *saved = None;
                Err(e)
            }
        }
    }
}
static STATUS: std::sync::LazyLock<StatusCache> = std::sync::LazyLock::new(|| {
    StatusCache::new(Arc::new(crate::machines::SystemClock::default()))
});
pub fn look() -> Result<Network> {
    STATUS.get(true, read_status)
}
pub fn cached() -> Result<Network> {
    STATUS.get(false, read_status)
}
pub fn request(net: &Network, address: &str, key: &str, body: &Value) -> Result<Value> {
    let (url, ip) = net.destination(address)?;
    let host = url.host_str().ok_or_else(|| fail("denied"))?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(45))
        .resolve(host, ip)
        .build()
        .map_err(|_| fail("unreachable"))?;
    let response = client
        .post(format!("{}v1", url.as_str()))
        .header("X-TX-Machine-Key", key)
        .json(body)
        .send()
        .map_err(|_| fail("unreachable"))?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(fail("unreachable"));
    }
    let mut bytes = Vec::new();
    response
        .take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| fail("unreachable"))?;
    if bytes.len() > 1024 * 1024 {
        return Err(fail("unreachable"));
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| fail("unreachable"))?;
    if value["ok"] == true {
        return Ok(value["value"].clone());
    }
    let code = value["error"]["code"].as_str().unwrap_or("unreachable");
    // Never reflect arbitrary server error text to a prompt or log.
    Err(fail(
        if [
            "denied",
            "expired",
            "busy",
            "not_paired",
            "already_paired",
            "restarted",
            "restarted",
            "not_shared",
            "stale_screen",
            "conflict",
            "unsupported",
            "invalid_request",
        ]
        .contains(&code)
        {
            code
        } else {
            "unreachable"
        },
    ))
}
pub struct Listener {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}
/// Loopback binding is distinct from exposing it through Tailscale. This does not call Serve.
pub fn listen(host: Arc<Coordinator>) -> Result<Listener> {
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, PORT))
        .map_err(|_| fail("host_busy"))?;
    listener
        .set_nonblocking(true)
        .map_err(|_| fail("internal"))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .max_blocking_threads(24)
        .enable_all()
        .build()
        .map_err(|_| fail("internal"))?;
    let stop = Arc::new(AtomicBool::new(false));
    let end = stop.clone();
    let thread = std::thread::spawn(move || {
        runtime.block_on(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
                return;
            };
            let slots = Arc::new(tokio::sync::Semaphore::new(16));
            while !end.load(Ordering::Acquire) {
                let Ok(Ok((socket, _))) =
                    tokio::time::timeout(Duration::from_millis(100), listener.accept()).await
                else {
                    continue;
                };
                let Ok(permit) = slots.clone().try_acquire_owned() else {
                    continue;
                };
                let own = host.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let service = hyper::service::service_fn(
                        move |req: hyper::Request<hyper::body::Incoming>| {
                            let own = own.clone();
                            async move {
                                let (parts, body) = req.into_parts();
                                let net = own.network();
                                let header =
                                    |n: &str| parts.headers.get(n).and_then(|h| h.to_str().ok());
                                let safe = net.as_ref().is_ok_and(|n| {
                                    header("host") == Some(format!("{}:{PORT}", n.host).as_str())
                                        && header("tailscale-user-login")
                                            .is_some_and(|h| h.to_ascii_lowercase() == n.owner)
                                }) && !parts
                                    .headers
                                    .contains_key("tailscale-funnel-request")
                                    && !parts.headers.contains_key("origin")
                                    && !parts.headers.contains_key("sec-fetch-site")
                                    && parts.method == hyper::Method::POST
                                    && parts.uri.path() == "/v1"
                                    && parts.uri.query().is_none()
                                    && header("content-type")
                                        .is_some_and(|s| s.starts_with("application/json"));
                                let key = header("x-tx-machine-key").unwrap_or("").to_owned();
                                let result = if !safe {
                                    Err(fail("denied"))
                                } else {
                                    match tokio::time::timeout(
                                        Duration::from_secs(5),
                                        Limited::new(body, 64 * 1024).collect(),
                                    )
                                    .await
                                    {
                                        Ok(Ok(b)) => {
                                            match serde_json::from_slice::<Value>(&b.to_bytes()) {
                                                Ok(v) => tokio::task::spawn_blocking(move || {
                                                    let current = if ["list", "session", "chat"]
                                                        .contains(
                                                            &v["action"].as_str().unwrap_or(""),
                                                        ) {
                                                        cached()?
                                                    } else {
                                                        look()?
                                                    };
                                                    if own.network()? != current.identity {
                                                        own.stop();
                                                        return Err(fail("network_changed"));
                                                    }
                                                    own.receive(&v, &key)
                                                })
                                                .await
                                                .unwrap_or_else(|_| Err(fail("internal"))),
                                                Err(_) => Err(fail("invalid_request")),
                                            }
                                        }
                                        _ => Err(fail("invalid_request")),
                                    }
                                };
                                let bytes =
                                    serde_json::to_vec(&envelope(result)).unwrap_or_default();
                                let response = Response::builder()
                                    .status(200)
                                    .header("Content-Type", "application/json")
                                    .header("Cache-Control", "no-store")
                                    .header("X-Content-Type-Options", "nosniff")
                                    .body(Full::new(Bytes::from(bytes)))
                                    .unwrap();
                                Ok::<_, std::convert::Infallible>(response)
                            }
                        },
                    );
                    let connection = hyper::server::conn::http1::Builder::new()
                        .keep_alive(false)
                        .serve_connection(hyper_util::rt::TokioIo::new(socket), service);
                    let _ = tokio::time::timeout(Duration::from_secs(50), connection).await;
                });
            }
        });
        runtime.shutdown_timeout(Duration::from_millis(200));
    });
    Ok(Listener {
        stop,
        thread: Some(thread),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn status() -> Value {
        json!({"BackendState":"Running","Self":{"UserID":1,"DNSName":"pc.test.ts.net."},"User":{"1":{"LoginName":"user@test.invalid"}},"CurrentTailnet":{"Name":"Personal","StableID":"test-network"},"Peer":{"peer":{"UserID":1,"DNSName":"laptop.test.ts.net.","TailscaleIPs":["100.64.0.2"]}}})
    }
    #[test]
    fn known_machine_resolves_to_private_peer_ip() {
        let net = Network::parse(&status()).unwrap();
        let (url, ip) = net.destination("http://laptop.test.ts.net:47832").unwrap();
        assert_eq!(url.host_str(), Some("laptop.test.ts.net"));
        assert_eq!(ip.to_string(), "100.64.0.2:47832");
    }
    #[test]
    fn network_identity_is_carried_from_tailscale() {
        let net = Network::parse(&status()).unwrap();
        assert_eq!(net.identity.id, "test-network");
        assert_eq!(net.identity.host, "pc.test.ts.net");
    }
    #[test]
    fn view_status_is_reused_but_expiry_and_writes_refresh_it() {
        struct Clock(std::sync::atomic::AtomicU64);
        impl crate::machines::Clock for Clock {
            fn now(&self) -> Duration {
                Duration::from_secs(self.0.load(Ordering::SeqCst))
            }
            fn unix_seconds(&self) -> u64 {
                0
            }
        }
        let clock = Arc::new(Clock(std::sync::atomic::AtomicU64::new(0)));
        let cache = StatusCache::new(clock.clone());
        let calls = std::cell::Cell::new(0);
        let read = || {
            calls.set(calls.get() + 1);
            Network::parse(&status())
        };
        cache.get(false, read).unwrap();
        cache.get(false, read).unwrap();
        assert_eq!(calls.get(), 1);
        cache.get(true, read).unwrap();
        assert_eq!(calls.get(), 2);
        clock.0.store(11, Ordering::SeqCst);
        cache.get(false, read).unwrap();
        assert_eq!(calls.get(), 3);
    }
}

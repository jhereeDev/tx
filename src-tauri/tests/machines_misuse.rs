//! What another machine must never reach, tried at the worst moment: between the host's yes and the write itself. The sink
//! stands for the terminal and writes only what `still` allows, as the window does. Nothing here waits for time.
use lean_ide::{machines::{Coordinator, SystemClock}, machines_store::Store, remote_access::Network};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex, OnceLock}};

type Moment = Box<dyn FnMut(&Coordinator) + Send>;
struct Desk { base: PathBuf, host: Arc<Coordinator>, written: Arc<Mutex<Vec<String>>>, before: Arc<Mutex<Option<Moment>>>, /** As the other machine knew it last. */ mark: Mutex<String> }
fn network() -> Network { Network { host: "host.tail.test".into(), owner: "me@test.invalid".into(), name: "test".into(), id: "network".into() } }
fn place() -> PathBuf { static N: AtomicU64 = AtomicU64::new(0); std::env::temp_dir().join(format!("tx-misuse-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed))) }
/// Every start of the host and every ten minutes have a mark of their own, which comes with the list of AIs.
fn mark(host: &Coordinator, key: &str) -> Option<String> { host.receive(&json!({"action": "list"}), key).ok()?["ais"][0]["request_epoch"].as_str().map(str::to_owned) }
impl Desk {
    fn new() -> Self { let base = place(); let _ = std::fs::remove_dir_all(&base); Self::at(base) }
    fn at(base: PathBuf) -> Self {
        let (written, before) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(None::<Moment>)));
        let me: Arc<OnceLock<Arc<Coordinator>>> = Arc::default();
        let (sink, moment, own) = (written.clone(), before.clone(), me.clone());
        let emit = move |event: &str, v: Value| {
            if event != "machines-input" { return; }
            let host = own.get().unwrap();
            // The host said yes. Now something happens, and only then the terminal would be written to.
            if let Some(mut act) = moment.lock().unwrap().take() { act(host); }
            if host.local(&json!({"action": "still", "token": v["token"]})).unwrap()["may"] != true { return; }
            sink.lock().unwrap().push(v["text"].as_str().or(v["key"].as_str()).unwrap().to_owned());
            host.local(&json!({"action": "complete", "token": v["token"], "state": "sent"})).unwrap();
        };
        let host = Coordinator::with(Arc::new(Store::open(&base).unwrap()), Arc::new(SystemClock::default()), Arc::new(emit), Arc::new(|_, _, _| Some(json!({"rev": "1", "messages": []})))).unwrap();
        assert!(me.set(host.clone()).is_ok()); host.enable(network()).unwrap();
        Self { base, host, written, before, mark: Mutex::default() }
    }
    fn local(&self, v: Value) -> Value { self.host.local(&v).unwrap() }
    fn project(&self, name: &str, shared: bool) -> String {
        let all = self.local(json!({"action": "project", "project": format!("/test/{name}"), "name": name, "shared": shared, "remember": false}));
        all["projects"].as_array().unwrap().iter().find(|p| p["name"] == name).unwrap()["id"].as_str().unwrap().to_owned()
    }
    fn publish(&self, project: &str, terminal: u64, status: &str, screen: u64) {
        self.local(json!({"action": "publish", "project_id": project, "ais": [{"terminal_id": terminal, "name": "Claude", "provider": "claude", "status": status, "screen": screen, "text": "1. Yes", "incomplete": false}]}));
    }
    fn pair(&self, id: &str, grants: &[(&str, &str)]) -> String {
        let key = format!("{:064x}", id.bytes().fold(7_u128, |n, b| n * 131 + u128::from(b)));
        let code = self.local(json!({"action": "pair_code"}))["code"].clone();
        let ask = self.host.receive(&json!({"action": "pair_request", "machine": {"id": id, "name": id}, "code": code}), &key).unwrap();
        let grants: Vec<Value> = grants.iter().map(|(p, may)| json!({"project_id": p, "permission": may, "start": false})).collect();
        self.local(json!({"action": "pair_decide", "ticket": ask["ticket"], "allow": true, "grants": grants})); key
    }
    fn session(&self, key: &str) -> String { self.host.receive(&json!({"action": "list"}), key).unwrap()["ais"][0]["id"].as_str().unwrap().to_owned() }
    fn id(&self, key: &str, id: &str) -> String { if let Some(now) = mark(&self.host, key) { *self.mark.lock().unwrap() = now; } format!("{}:{id}", self.mark.lock().unwrap()) }
    fn send(&self, key: &str, session: &str, id: &str, text: &str) -> Result<String, String> {
        self.host.receive(&json!({"action": "prompt", "session_id": session, "request_id": self.id(key, id), "text": text}), key).map(|v| v["state"].as_str().unwrap().to_owned()).map_err(|e| e.code)
    }
    fn then(&self, act: impl FnMut(&Coordinator) + Send + 'static) { *self.before.lock().unwrap() = Some(Box::new(act)); }
    fn written(&self) -> Vec<String> { self.written.lock().unwrap().clone() }
}
impl Drop for Desk { fn drop(&mut self) { self.host.stop(); let _ = std::fs::remove_dir_all(&self.base); } }
fn no(r: Result<String, String>, code: &str) { assert_eq!(r.unwrap_err(), code); }

#[test]
fn what_was_allowed_a_moment_ago_writes_nothing_once_it_is_taken_back() {
    let acts: [fn(&Coordinator); 3] = [
        |h| { h.local(&json!({"action": "revoke", "peer_id": "laptop"})).unwrap(); },
        |h| { h.local(&json!({"action": "project", "project": "/test/shop", "name": "shop", "shared": false, "remember": false})).unwrap(); },
        |h| { h.local(&json!({"action": "host_off"})).unwrap(); },
    ];
    for (n, act) in acts.into_iter().enumerate() {
        let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "ready", 1); let key = d.pair("laptop", &[(&p, "control")]); let s = d.session(&key);
        assert_eq!(d.send(&key, &s, "a", "works").unwrap(), "sent");
        d.publish(&p, 4, "ready", 2); d.then(move |h| act(h));
        assert_ne!(d.send(&key, &s, "b", "late"), Ok("sent".into()), "case {n}");
        assert_eq!(d.written(), ["works"], "case {n}");
        assert!(d.send(&key, &s, "c", "later").is_err(), "case {n}"); assert_eq!(d.written(), ["works"], "case {n}");
    }
}
#[test]
fn another_project_and_an_old_terminal_stay_out_of_reach() {
    let d = Desk::new(); let (shop, work) = (d.project("shop", true), d.project("work", true)); d.publish(&shop, 4, "ready", 1); d.publish(&work, 5, "ready", 1);
    let (key, all) = (d.pair("laptop", &[(&shop, "control")]), d.pair("other", &[(&work, "control")])); let (own, foreign) = (d.session(&key), d.session(&all));
    let list = d.host.receive(&json!({"action": "list"}), &key).unwrap().to_string(); assert!(!list.contains(&work) && !list.contains("/test/"));
    no(d.send(&key, &foreign, "a", "x"), "denied");
    for action in ["session", "chat"] { assert_eq!(d.host.receive(&json!({"action": action, "session_id": foreign, "seen": ""}), &key).unwrap_err().code, "denied"); }
    // The terminal closes and another one opens: the old id does not lead to the new one.
    d.publish(&shop, 9, "ready", 1); no(d.send(&key, &own, "b", "x"), "expired"); assert_ne!(d.session(&key), own);
    no(d.send(&"0".repeat(64), &d.session(&key), "c", "x"), "not_paired"); no(d.send("", &d.session(&key), "c", "x"), "not_paired");
    assert!(d.written().is_empty());
}
#[test]
fn who_may_only_look_writes_nothing() {
    let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "ready", 1); let key = d.pair("laptop", &[(&p, "view")]); let s = d.session(&key);
    no(d.send(&key, &s, "a", "x"), "denied"); d.publish(&p, 4, "waiting", 2);
    let answer = json!({"action": "answer", "session_id": s, "request_id": d.id(&key, "b"), "screen": 2, "key": "1"}); assert_eq!(d.host.receive(&answer, &key).unwrap_err().code, "denied");
    for local in ["revoke", "publish", "project", "pair_code", "pair_decide", "still", "complete", "host_off", "start"] { assert!(d.host.receive(&json!({"action": local, "peer_id": "laptop", "session_id": s, "allow": true}), &key).is_err(), "{local}"); }
    assert!(d.written().is_empty());
}
#[test]
fn a_second_request_cannot_take_the_yes_of_the_first() {
    let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "ready", 1); let (a, b) = ("a".repeat(64), "b".repeat(64));
    let ask = |code: &Value, id: &str, key: &str| d.host.receive(&json!({"action": "pair_request", "machine": {"id": id, "name": id}, "code": code}), key);
    let code = d.local(json!({"action": "pair_code"}))["code"].clone(); let first = ask(&code, "laptop", &a).unwrap();
    // The code works once, and the ticket only with the key that asked.
    assert!(ask(&code, "stranger", &b).is_err()); assert!(d.host.receive(&json!({"action": "pair_poll", "ticket": first["ticket"]}), &b).is_err());
    // A new code ends the first request: a late yes for it counts for nobody.
    let code = d.local(json!({"action": "pair_code"}))["code"].clone(); ask(&code, "stranger", &b).unwrap();
    let yes = json!({"action": "pair_decide", "ticket": first["ticket"], "allow": true, "grants": [{"project_id": p, "permission": "control", "start": false}]}); assert!(d.host.local(&yes).is_err());
    for key in [&a, &b] { assert_eq!(d.host.receive(&json!({"action": "list"}), key).unwrap_err().code, "not_paired"); }
    // Five wrong codes and the right one is worth nothing any more.
    let code = d.local(json!({"action": "pair_code"}))["code"].clone(); for _ in 0..5 { assert!(ask(&json!("000000000000"), "stranger", &b).is_err()); } assert!(ask(&code, "laptop", &a).is_err());
}
#[test]
fn one_request_writes_once_and_cannot_change_its_words() {
    let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "ready", 1); let (key, other) = (d.pair("laptop", &[(&p, "control")]), d.pair("other", &[(&p, "control")])); let s = d.session(&key);
    for _ in 0..3 { assert_eq!(d.send(&key, &s, "a", "once").unwrap(), "sent"); }
    no(d.send(&key, &s, "a", "something else"), "conflict"); assert_eq!(d.written(), ["once"]);
    // The number belongs to the machine that made it.
    assert_eq!(d.send(&other, &s, "a", "mine").unwrap(), "sent"); assert_eq!(d.written(), ["once", "mine"]);
    let old = json!({"action": "prompt", "session_id": s, "request_id": "0123456789:z", "text": "old"}); assert!(d.host.receive(&old, &key).is_err()); assert_eq!(d.written().len(), 2);
}
#[test]
fn an_answer_is_only_for_the_question_that_was_seen() {
    let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "waiting", 7); let key = d.pair("laptop", &[(&p, "control")]); let s = d.session(&key);
    let answer = |id: &str, screen: u64, k: &str| d.host.receive(&json!({"action": "answer", "session_id": s, "request_id": d.id(&key, id), "screen": screen, "key": k}), &key);
    assert_eq!(answer("a", 6, "1").unwrap_err().code, "stale_screen"); assert!(answer("b", 7, "rm -rf").is_err());
    // Another question comes up between the yes and the key.
    let project = p.clone();
    d.then(move |h| { h.local(&json!({"action": "publish", "project_id": project, "ais": [{"terminal_id": 4, "name": "Claude", "provider": "claude", "status": "waiting", "screen": 8, "text": "Delete everything?", "incomplete": false}]})).unwrap(); });
    let (tx, rx) = std::sync::mpsc::channel(); std::thread::scope(|scope| { scope.spawn(|| { let r = answer("c", 7, "1"); let _ = tx.send(r.map(|v| v["state"].clone()).map_err(|e| e.code)); });
        // The sink wrote nothing, so the request still waits; switching off ends it.
        while !d.before.lock().unwrap().is_none() { std::thread::yield_now(); } d.host.stop(); });
    assert_ne!(rx.recv().unwrap(), Ok(json!("sent"))); assert!(d.written().is_empty());
}
#[test]
fn after_a_restart_nothing_from_before_is_written() {
    let d = Desk::new(); let p = d.project("shop", true); d.publish(&p, 4, "ready", 1); let key = d.pair("laptop", &[(&p, "control")]); let s = d.session(&key); assert_eq!(d.send(&key, &s, "a", "before").unwrap(), "sent");
    let (base, before) = (d.base.clone(), d.id(&key, "a")); d.host.stop(); d.host.release_host();
    let again = Desk::at(base); let p = again.project("shop", true); again.publish(&p, 4, "ready", 1); let now = again.session(&key);
    // The same words, for the old terminal and for the one that is there now.
    for session in [&s, &now] { assert!(again.host.receive(&json!({"action": "prompt", "session_id": session, "request_id": before, "text": "before"}), &key).is_err()); }
    assert!(again.written().is_empty()); assert_eq!(again.send(&key, &now, "a", "after").unwrap(), "sent");
}

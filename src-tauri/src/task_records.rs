//! Durable local task records. Consent, reservations and cancellation are serialized across windows.
use crate::{agent_accounts::Account, challenge, settings, task_capture::{self, Capability,Reason}, workspace::Workspace};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, fs, path::{Path, PathBuf}, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::Duration};

const KEEP: usize = 100;
pub type StopBuilder = Arc<dyn Fn(u64) -> Result<(),String> + Send + Sync>;
fn now() -> u64 { crate::terminal_talk::now() }
/// Calendar of the PC running the window. The Windows route forwards this to WSL.
pub fn calendar_day()->String{
    #[cfg(windows)] {let mut t=unsafe{std::mem::zeroed()};unsafe{windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut t)};format!("{:04}-{:02}-{:02}",t.wYear,t.wMonth,t.wDay)}
    #[cfg(unix)] {let at=now() as libc::time_t;let mut t=unsafe{std::mem::zeroed()};if unsafe{libc::localtime_r(&at,&mut t)}.is_null(){return "unavailable".into();}format!("{:04}-{:02}-{:02}",t.tm_year+1900,t.tm_mon+1,t.tm_mday)}
}
#[derive(Clone,Debug,Default,PartialEq,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub enum Headline {#[default] WaitingCompletion,WaitingChildren,WaitingBuilders,NeedsParent,NeedsConsent,Ready,Queued,Attacking,Proving,Repairing,NoDefectFound,DefectRemains,ProofPasses,Inconclusive,Stopped,Limit}
fn active(state: &str) -> bool { matches!(state, "queued"|"attacking"|"proving"|"repairing") }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    #[serde(default)] pub copy_name:Option<String>,
    #[serde(default)] pub scope_root:String,
    #[serde(default)] pub imported_from_task_ids:Vec<String>,
    pub id: String, pub session_id: u64, pub account_id: String, pub builder: String,
    pub provider: String, pub runtime: String, pub conversation_id: String, pub turn_id: String,
    pub revision: String, pub before_revision: Option<String>, pub stop_generation: u64,
    pub state: String, pub reason: Reason, pub at: u64, pub updated: u64,
    #[serde(default)] pub task_revision:u64,
    #[serde(default)] pub headline:Headline,
    #[serde(default)] pub parent_task_id:Option<String>,
    #[serde(default)] pub assignment:Option<Value>,
    #[serde(default)] pub claimed_files:Vec<String>,
    #[serde(default)] pub batch_task_ids:Vec<String>,
    #[serde(default)] pub batch_turns:Vec<Value>,
    pub request: Value, pub corrections: Vec<Value>, pub capture: Value, pub capability: Capability,
    #[serde(default)] pub testers:Vec<Value>,
    #[serde(default)] pub passed_proof_ids:Vec<String>,
    #[serde(default)] pub candidates:Vec<crate::challenge::Candidate>,
    #[serde(default)] pub wanted_intents:Vec<String>,
    #[serde(default)] pub reading_id:String,
    #[serde(default)] pub meter:crate::challenge::Meter,
    pub claims: Option<Value>, pub attempted_behaviours: Vec<Value>, pub proof_ids: Vec<String>,
    pub budget: Value, pub mixed_changes: bool,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Store {
    sequence: u64, policy: Option<Value>, tasks: Vec<Task>, events: Vec<Value>,
    cursors: BTreeMap<String, u64>, observed: BTreeMap<String, String>,
    reservations: BTreeSet<String>, forgotten: BTreeSet<String>,
    owners: BTreeMap<String,u32>,
    turn_tasks: BTreeMap<String,String>,
    batches:BTreeSet<String>,
    assignment_floor:u64,
    diagnostics:Vec<Value>,
    sealed_activity:BTreeMap<String,String>,
    imports:Vec<Value>,
}
#[derive(Clone)]
pub struct Place { directory: PathBuf, project_root:PathBuf }
impl Place {
    pub fn open(base: &Path, root: &Path) -> Result<Self, String> {
        let root = &crate::challenge::one_spelling(root);
        let directory = base.join("task-records").join(task_capture::digest(root.to_string_lossy().as_bytes()));
        fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?; }
        if fs::canonicalize(&directory).map_err(|e| e.to_string())?.starts_with(root) { return Err("Task storage must be outside project".into()); }
        Ok(Self { directory,project_root:root.to_path_buf() })
    }
    fn lock(&self, name: &str, wait: bool) -> Result<fs::File, String> {
        let f = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(self.directory.join(name)).map_err(|e| e.to_string())?;
        if wait { fs2::FileExt::lock_exclusive(&f) } else { fs2::FileExt::try_lock_exclusive(&f) }.map_err(|e| e.to_string())?;
        Ok(f)
    }
    fn with<T>(&self, edit: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        let _lock = self.lock("record.lock", true)?;
        let path = self.directory.join("record");
        let mut store: Store = if path.exists() { serde_json::from_str(&settings::read_recovery(&path)?.text).map_err(|_| "Task record is damaged; it was not replaced")? } else { Store::default() };
        let before = serde_json::to_string(&store).map_err(|e| e.to_string())?;
        let result = edit(&mut store)?;
        let old:Store=serde_json::from_str(&before).map_err(|e|e.to_string())?;
        let mut changed=false;
        for task in &mut store.tasks {
            task.reason.text=crate::task_text::plain(&task.reason.text);
            task.headline=headline(task,store.policy.as_ref());
            if task.reason.code=="detail"{task.reason.code=task.state.clone();}
            if old.tasks.iter().find(|t|t.id==task.id).is_none_or(|t|serde_json::to_value(t).ok()!=serde_json::to_value(&*task).ok()) {task.task_revision+=1;changed=true;}
        }
        if changed && store.sequence==old.sequence {Self::event(&mut store,"","capture",now());}
        let after = serde_json::to_string(&store).map_err(|e| e.to_string())?;
        if before != after { settings::write_recovery(&path, &after)?; }
        Ok(result)
    }
    fn event(store: &mut Store, id: &str, kind: &str, at: u64) {
        store.sequence += 1;
        store.events.push(json!({"sequence":store.sequence,"kind":kind,"taskId":id,"at":at}));
        if store.events.len() > 100 { store.events.remove(0); }
    }
    fn change(&self, id: &str, generation: u64, state: &str, reason: &str, update: impl FnOnce(&mut Task)) -> Result<(), String> {
        self.with(|s| {
            let t = s.tasks.iter_mut().find(|t| t.id == id).ok_or("Task no longer exists")?;
            if t.stop_generation != generation || t.state == "stopped" { return Err("Task stopped".into()); }
            t.state = state.into(); t.reason = reason.into(); t.updated = now(); update(t);
            let batch=t.batch_task_ids.clone();let proofs=t.proof_ids.clone();let passed=t.passed_proof_ids.clone();let testers=t.testers.clone();
            for sibling in s.tasks.iter_mut().filter(|t|t.id!=id && batch.contains(&t.id)){
                sibling.state=state.into();sibling.reason=reason.into();sibling.proof_ids=proofs.clone();sibling.passed_proof_ids=passed.clone();sibling.testers=testers.clone();sibling.updated=now();
            }
            diagnostic(s,id,reason);
            Self::event(s, id, "state", now()); Ok(())
        })
    }
}

fn diagnostic(s:&mut Store,id:&str,detail:&str){
    if detail.is_empty(){return;}
    s.diagnostics.push(json!({"taskId":id,"at":now(),"detail":detail.chars().take(4000).collect::<String>()}));
    if s.diagnostics.len()>40{s.diagnostics.remove(0);}
}
pub(crate) fn validate_scope(place:&Place,base:&Path,root:&Path,task:&Task)->Result<(),String>{
    let valid=if let Some(name)=&task.copy_name{
        Workspace::open(place.project_root.to_str().ok_or("Project path unavailable")?).ok().and_then(|ws|crate::copies::folder(base,&ws,name).ok()).is_some_and(|p|p==root)
    }else{root==place.project_root};
    if valid{Ok(())}else{Err("This copy is missing or no longer belongs to this project; the check stopped.".into())}
}
fn ingest_imports(s:&mut Store,ws:&Workspace,scopes:&[Scope]){
    let Some(scope)=scopes.iter().find(|v|v.root==ws.root())else{return;};
    for receipt in s.imports.clone(){
        let Some(id)=receipt["id"].as_str()else{continue;};
        if s.forgotten.contains(id)||s.tasks.iter().any(|t|t.id==id){continue;}
        let head=crate::copies::read(ws.root(),&["rev-parse","HEAD"]).unwrap_or_default();
        if head.trim()==receipt["beforeHead"].as_str().unwrap_or(""){continue;}
        let source=receipt["sourceHead"].as_str().unwrap_or("");
        if source.is_empty()||crate::copies::read(ws.root(),&["merge-base","--is-ancestor",source,"HEAD"]).is_none(){continue;}
        let sources:Vec<_>=s.tasks.iter().filter(|t|receipt["taskIds"].as_array().is_some_and(|ids|ids.iter().any(|id|id==&t.id))).cloned().collect();
        let lead=scope.sessions.iter().find_map(|v|crate::terminal_talk::task_lead(&v.config));
        let owner=scope.sessions.iter().find(|v|Some(v.config.session)==lead&&v.turns.last().is_some_and(|t|t.finished&&t.complete));
        let source_task=sources.first();
        let mut t=if let Some(owner)=owner{captured_task(owner,id.into(),&scope.revision,now())}else if let Some(source)=source_task{let mut t=source.clone();t.id=id.into();t.session_id=0;t.account_id.clear();t.conversation_id.clear();t.turn_id.clear();t}else{
            let session=task_capture::Session{activity:Some(String::new()),version:String::new(),config:serde_json::from_value(json!({"workspace":ws.root(),"session":0,"peers":[]})).unwrap(),conversation:String::new(),length:0,turns:vec![],capability:Capability::default()};captured_task(&session,id.into(),&scope.revision,now())
        };
        t.copy_name=None;t.scope_root=ws.root().to_string_lossy().into_owned();t.parent_task_id=None;t.assignment=None;t.revision=scope.revision.clone();t.before_revision=Some(format!("import:{}",receipt["beforeHead"]));t.state="prepared".into();t.stop_generation=0;t.proof_ids.clear();t.passed_proof_ids.clear();t.testers.clear();t.batch_task_ids.clear();t.batch_turns.clear();
        t.request=source_task.map(|t|t.request.clone()).unwrap_or_else(||json!({"text":format!("Test the changes brought in from {}.",receipt["copyName"].as_str().unwrap_or("the copy")),"origin":"importAction","sourceId":id,"complete":true,"at":receipt["at"]}));
        t.imported_from_task_ids=sources.iter().map(|t|t.id.clone()).collect();t.capability.mode="automatic".into();t.capability.reason=Reason{code:"importReady".into(),text:"TX can test the work you brought into this project.".into()};
        let proofs=receipt["proofs"].as_array().cloned().unwrap_or_default();
        t.capture=json!({"complete":true,"finished":true,"source":"importAction","baseline":"known","scope":"task","importReceiptId":id,"importProofs":proofs,"importAuthorAccountIds":receipt["authors"],"repairAvailable":owner.is_some()});
        if let Some(turn)=owner.and_then(|v|v.turns.last()){t.turn_id=turn.id.clone();}
        t.at=now();t.updated=now();t.task_revision=0;s.tasks.push(t);Place::event(s,id,"imported",now());
    }
}

fn headline(t:&Task,policy:Option<&Value>)->Headline {
    match t.state.as_str(){
        "queued"=>Headline::Queued,"attacking"=>Headline::Attacking,"proving"=>Headline::Proving,"repairing"=>Headline::Repairing,
        "held"=>Headline::NoDefectFound,"broken"=>Headline::DefectRemains,"fixed"=>Headline::ProofPasses,"inconclusive"=>Headline::Inconclusive,"stopped"=>Headline::Stopped,"limit"=>Headline::Limit,
        _ if t.assignment.is_some()&&t.parent_task_id.is_none()=>Headline::NeedsParent,
        _ if policy.is_none_or(|p|p["mode"]=="off")=>Headline::NeedsConsent,
        _ if t.capture["childrenFinished"]==false=>Headline::WaitingChildren,
        _ if t.capture["buildersFinished"]==false=>Headline::WaitingBuilders,
        _ if t.capture["finished"]!=true=>Headline::WaitingCompletion,
        _=>Headline::Ready
    }
}

fn proposal(root: &Path, accounts: &[Account], seconds:u64) -> Value {
    let (command, check) = challenge::detect(root);
    let command=command.strip_prefix("npx ").map(|s|format!("npx --no-install {s}")).unwrap_or(command);
    let rows: Vec<Value> = accounts.iter().filter(|a| matches!(a.provider.as_str(), "claude"|"codex") && a.auth_mode.starts_with("cli-")).map(|a| json!({"id":a.id,"name":a.name,"provider":a.provider,"role":"challenger","configurationRevision":task_capture::digest(serde_json::to_string(a).unwrap_or_default().as_bytes())})).collect();
    if rows.is_empty() || command.is_empty() { return Value::Null; }
    let mut p = json!({"accounts":rows,"command":command,"check":check,"maxAttempts":3,"maxRepairRounds":3,"maxSeconds":seconds,"maxTasksPerDay":10,"appliesTo":"projectAndTxCopies","reasons":["Checks this project and its TX copies using the same accounts, commands and shared limits.","Uses subscriptions and runs these commands on this PC","Automatic repairs require an available builder and AIs can talk"]});
    p["reasons"]=json!(p["reasons"].as_array().unwrap().iter().map(|r|crate::task_text::plain(r.as_str().unwrap_or(""))).collect::<Vec<_>>());
    p["id"] = json!(task_capture::digest(p.to_string().as_bytes())); p
}

fn cost_hold(base: &Path, sessions: &[task_capture::Session], policy: &Value) -> Option<String> {
    let dir = base.join("orchestration").join("accounts");
    let mark = crate::usage_cost::stored_mark(&dir);
    let pairs: Vec<_> = sessions.iter().map(|s| (s.config.session, s.config.clone())).collect();
    let now = crate::terminal_talk::now();
    let known = crate::terminal_usage::known(&base.join("terminal-sessions"), &pairs, now);
    let mut blocked = Vec::new();
    let mut resets = None;
    for acc in policy.get("accounts").and_then(Value::as_array).into_iter().flatten() {
        let id = acc.get("id").and_then(Value::as_str).unwrap_or("");
        let name = acc.get("name").and_then(Value::as_str).unwrap_or(id);
        let session = sessions.iter().find(|s| s.config.account.as_deref() == Some(id));
        let window = session.and_then(|s| known.iter().find(|k| k.id == s.config.session)).and_then(|k| {
            k.windows.iter().filter(|w| w.resets > now).max_by(|a, b| a.used.total_cmp(&b.used)).cloned()
        });
        let used = window.as_ref().map(|w| w.used);
        if !crate::usage_cost::may_start(used, mark) {
            blocked.push(name.to_string());
            if resets.is_none() { resets = window.as_ref().map(|w| w.resets); }
        }
    }
    if blocked.is_empty() { None } else {
        let clock = resets.map(|at| at.to_string()).unwrap_or_else(|| "the reset".into());
        Some(crate::usage_cost::hold_mark(&blocked.join(", "), &clock, mark))
    }
}

fn cost_accounts(base: &Path, sessions: &[task_capture::Session], policy: &Value) -> Value {
    let pairs: Vec<_> = sessions.iter().map(|s| (s.config.session, s.config.clone())).collect();
    let now = crate::terminal_talk::now();
    let known = crate::terminal_usage::known(&base.join("terminal-sessions"), &pairs, now);
    let rows: Vec<Value> = policy.get("accounts").and_then(Value::as_array).into_iter().flatten().map(|acc| {
        let id = acc.get("id").and_then(Value::as_str).unwrap_or("");
        let name = acc.get("name").and_then(Value::as_str).unwrap_or(id);
        let session = sessions.iter().find(|s| s.config.account.as_deref() == Some(id));
        let known_row = session.and_then(|s| known.iter().find(|k| k.id == s.config.session));
        let window = known_row.and_then(|k| k.windows.iter().filter(|w| w.resets > now).max_by(|a, b| a.used.total_cmp(&b.used)).cloned());
        json!({
            "login": known_row.map(|k| k.login.clone()).unwrap_or_else(|| id.to_string()),
            "name": name,
            "used": window.as_ref().map(|w| w.used),
            "minutes": window.as_ref().map(|w| w.minutes).unwrap_or(300),
            "resets": window.as_ref().map(|w| w.resets),
        })
    }).collect();
    json!(rows)
}

fn reserve(s: &mut Store, id: &str, explicit: bool, at: u64, day:&str) -> Result<Task, String> {
    if s.tasks.iter().any(|t| active(&t.state)) { return Err("A task is already running in this project".into()); }
    let p = s.policy.as_mut().filter(|p| p["mode"] != "off").ok_or("Approve project automation first")?;
    if !explicit && p["mode"] != "automatic" { return Err("Automatic mode is off".into()); }
    let t = s.tasks.iter_mut().find(|t| t.id == id).ok_or("Task missing")?;
    if (!t.capture["finished"].as_bool().unwrap_or(false) && !(explicit&&t.capture["testAnyway"]==true)) || !t.capture["complete"].as_bool().unwrap_or(false) || t.revision.is_empty() { return Err("Task completion or scope is not confirmed".into()); }
    if ((t.capture["childrenFinished"]==false || t.capture["buildersFinished"]==false) && !(explicit&&t.capture["testAnyway"]==true)) || t.assignment.is_some()&&t.parent_task_id.is_none(){return Err("The user-rooted task group is not complete".into());}
    if !explicit && (t.state != "prepared" || t.capability.mode != "automatic") { return Err("This task requires a deliberate start".into()); }
    let key = format!("{}:{}:{}", t.id, t.revision, p["proposalId"]);
    if !explicit && s.reservations.contains(&key) { return Err("This task revision was already reserved".into()); }
    if day=="unavailable" { return Err("Local calendar day unavailable".into()); }
    if p["day"].as_str() != Some(day) { p["day"] = json!(day); p["used"] = json!(0); }
    let used = p["used"].as_u64().unwrap_or(0);
    if used >= p["maxTasksPerDay"].as_u64().unwrap_or(10) { t.state = "limit".into(); t.reason = "Daily reservation limit reached (PC local calendar day)".into(); return Err(t.reason.text.clone()); }
    p["used"] = json!(used+1); p["reserved"] = json!(p["reserved"].as_u64().unwrap_or(0)+1);
    t.state = "queued".into(); t.reason.clear(); t.budget = json!({"attempts":0,"repairs":0,"startedAt":at,"deadlineAt":at+p["maxSeconds"].as_u64().unwrap_or(1800)});
    t.updated = at; s.reservations.insert(key);s.owners.insert(id.into(),std::process::id()); let result = t.clone();
    for row in &result.batch_turns {if let (Some(id),Some(conversation))=(row["sessionId"].as_u64(),row["conversationId"].as_str()){s.sealed_activity.insert(format!("{id}:{conversation}"),row["activity"].as_str().unwrap_or("").into());}}
    s.batches.insert(format!("{}:{}:{}",t.scope_root,t.revision,p["proposalId"]));
    for sibling in s.tasks.iter_mut().filter(|t|t.id!=id&&result.batch_task_ids.contains(&t.id)){sibling.state="queued".into();sibling.budget=result.budget.clone();s.owners.insert(sibling.id.clone(),std::process::id());}
    Place::event(s, id, "reserved", at); Ok(result)
}

fn ingest(s: &mut Store, sessions: &[task_capture::Session], revision: &str, at: u64) {
    for session in sessions {
        let mixed=sessions.iter().any(|other|other.config.session!=session.config.session && other.turns.last().is_some_and(|t|!t.finished));
        let cursor = format!("{}:{}", session.config.session, session.conversation);
        // First observation seeds the floor: historical requests cannot start background jobs.
        let floor = *s.cursors.entry(cursor.clone()).or_insert(session.length);
        let previous_revision=s.observed.get(&format!("{cursor}:last")).cloned();
        for turn in &session.turns {
            if !turn.internal && turn.start_offset>=floor && !turn.peer_text.is_empty(){
                s.observed.entry(format!("{cursor}:{}",turn.id)).or_insert_with(||previous_revision.clone().unwrap_or_else(||revision.into()));
            }
            if turn.internal || turn.start_offset < floor || turn.request.trim().is_empty() { continue; }
            let turn_key = task_capture::digest(format!("{cursor}:{}", turn.id).as_bytes());
            if s.forgotten.contains(&turn_key) { continue; }
            let approval = matches!(turn.request.trim().to_lowercase().as_str(), "yes"|"ok"|"okay"|"sure"|"go"|"continue"|"proceed");
            let lower=turn.request.trim().to_lowercase();
            let correction=["actually ","instead ","correction:","also ","no, "].iter().any(|p|lower.starts_with(p));
            let linked=s.turn_tasks.get(&turn_key).cloned();
            let previous=if linked.is_none() && (approval||correction){s.tasks.iter().rposition(|t|t.session_id==session.config.session && t.conversation_id==session.conversation && t.state!="stopped")}else{None};
            if approval && linked.is_none() && previous.is_none(){continue;} // An approval never invents a task.
            let id=if let Some(id)=linked{id}else if let Some(i)=previous{
                let t=&mut s.tasks[i];
                t.stop_generation+=1;t.state="prepared".into();t.turn_id=turn.id.clone();
                t.corrections.push(json!({"text":turn.request,"sourceId":turn.source_id,"at":at,"origin":"correction","complete":turn.complete}));
                t.capture["finished"]=json!(false);t.capture["complete"]=json!(turn.complete);t.claims=None;
                let id=t.id.clone();s.turn_tasks.insert(turn_key.clone(),id.clone());Place::event(s,&id,"correction",at);id
            }else{s.turn_tasks.insert(turn_key.clone(),turn_key.clone());turn_key};
            if s.forgotten.contains(&id){continue;}
            let before = s.observed.get(&format!("{cursor}:{}", turn.id)).cloned().or_else(||previous_revision.clone());
            if !turn.finished && before.is_none() { s.observed.insert(format!("{cursor}:{}", turn.id), revision.into()); }
            if let Some(t) = s.tasks.iter_mut().find(|t| t.id == id) {
                if t.turn_id!=turn.id{continue;} // Historical turn cannot replace a later correction.
                if t.state != "prepared" { continue; }
                if t.capture["complete"]==turn.complete && t.capture["ownFinished"].as_bool().unwrap_or(t.capture["finished"]==true) == turn.finished && t.claims.as_ref().and_then(|v| v["text"].as_str()) == Some(turn.claims.as_str()) { continue; }
                t.capture["complete"]=json!(turn.complete);t.capture["finished"] = json!(turn.finished); t.capture["finishEvidence"] = json!(turn.evidence);
                t.capture["ownFinished"]=json!(turn.finished);
                t.capability = session.capability.clone(); t.claims = Some(json!({"text":turn.claims,"sourceId":turn.id,"verified":false}));
                t.mixed_changes|=mixed;t.capture["scope"]=json!(if t.mixed_changes{"mixed"}else{"task"});
                if t.before_revision.is_none(){t.before_revision=before.clone();t.capture["baseline"]=json!(if before.is_some(){"known"}else{"missing"});}
                t.revision = revision.into(); t.updated = at;
                Place::event(s, &id, "capture", at); continue;
            }
            let complete = turn.complete;
            let t = Task { candidates:vec![],wanted_intents:vec![],reading_id:String::new(),meter:Default::default(),copy_name:copy_name(session),scope_root:task_capture::scope_root(&session.config).to_string_lossy().into_owned(),imported_from_task_ids:vec![],id: id.clone(), session_id: session.config.session, account_id: session.config.account.clone().unwrap_or_default(), builder: session.config.name.clone().unwrap_or_else(|| session.config.provider.clone()), provider: session.config.provider.clone(), runtime: session.capability.runtime.clone(), conversation_id: session.conversation.clone(), turn_id: turn.id.clone(), revision: revision.into(), before_revision: before.clone(), stop_generation: 0, state: "prepared".into(), task_revision:0,headline:Headline::default(),parent_task_id:None,assignment:None,claimed_files:vec![],batch_task_ids:vec![],batch_turns:vec![],reason: if before.is_none() { "No pre-turn scope was observed" } else { "" }.into(), at, updated: at, request: json!({"text":turn.request,"sourceId":turn.source_id,"at":at,"sourceAt":turn.source_at,"origin":"user","complete":complete}), corrections: vec![], capture: json!({"complete":complete,"missing":[],"source":"transcript","finished":turn.finished,"finishEvidence":turn.evidence,"baseline":if before.is_some(){"known"}else{"missing"},"scope":if mixed{"mixed"}else{"task"}}), capability: session.capability.clone(), claims: Some(json!({"text":turn.claims,"sourceId":turn.id,"verified":false})), attempted_behaviours: vec![], proof_ids: vec![], testers:vec![],passed_proof_ids:vec![], budget: json!({"attempts":0,"repairs":0,"startedAt":null,"deadlineAt":null}), mixed_changes: mixed };
            s.tasks.push(t); Place::event(s, &id, "capture", at);
        }
        s.observed.insert(format!("{cursor}:last"),revision.into());
    }
    while s.tasks.len() > KEEP {
        let Some(i) = s.tasks.iter().position(|t| !active(&t.state)) else { break };
        let t = s.tasks.remove(i); s.forgotten.insert(t.id);
    }
}

fn copy_name(session:&task_capture::Session)->Option<String>{session.config.folder.as_deref().filter(|p|*p!=session.config.workspace).and_then(|p|p.file_name()).map(|n|n.to_string_lossy().into_owned())}

fn captured_task(session:&task_capture::Session,id:String,revision:&str,at:u64)->Task {
    Task{candidates:vec![],wanted_intents:vec![],reading_id:String::new(),meter:Default::default(),copy_name:copy_name(session),scope_root:task_capture::scope_root(&session.config).to_string_lossy().into_owned(),imported_from_task_ids:vec![],id,session_id:session.config.session,account_id:session.config.account.clone().unwrap_or_default(),builder:session.config.name.clone().unwrap_or_else(||session.config.provider.clone()),provider:session.config.provider.clone(),runtime:session.capability.runtime.clone(),conversation_id:session.conversation.clone(),turn_id:String::new(),revision:revision.into(),before_revision:None,stop_generation:0,state:"prepared".into(),reason:Reason::default(),at,updated:at,task_revision:0,headline:Headline::default(),parent_task_id:None,assignment:None,claimed_files:vec![],batch_task_ids:vec![],batch_turns:vec![],request:json!({"text":"","origin":"unresolved","complete":false}),corrections:vec![],capture:json!({"complete":false,"finished":false,"source":"transcript","baseline":"missing","scope":"task"}),capability:session.capability.clone(),claims:None,attempted_behaviours:vec![],proof_ids:vec![],testers:vec![],passed_proof_ids:vec![],budget:json!({"attempts":0,"repairs":0,"startedAt":null,"deadlineAt":null}),mixed_changes:false}
}

/// Assignment text is scope, never authority. The source is TX's stored delivery, not a quoted envelope.
fn ingest_assignments(s:&mut Store,sessions:&[task_capture::Session],assignments:&[Value],revision:&str,at:u64){
    for a in assignments {
        let Some(source)=a["sourceId"].as_str()else{continue};
        if a["userGoal"].is_null() && a["at"].as_u64().unwrap_or(0)<s.assignment_floor{continue;}
        let Some(receiver)=sessions.iter().find(|v|Some(v.config.session)==a["toSessionId"].as_u64())else{continue};
        let id=task_capture::digest(source.as_bytes());if s.forgotten.contains(&id){continue;}
        let text=a["text"].as_str().unwrap_or("");if text.is_empty(){continue;}
        let sender=sessions.iter().find(|v|Some(v.config.session)==a["fromSessionId"].as_u64());
        let parent=if let Some(goal)=a["userGoal"].as_str(){
            let pid=task_capture::digest(a["parentSourceId"].as_str().unwrap_or(source).as_bytes());
            if s.forgotten.contains(&pid){continue;}
            if a["stage"]=="finished" && !s.tasks.iter().any(|t|t.id==pid){continue;}
            if !s.tasks.iter().any(|t|t.id==pid){
                let mut t=captured_task(sender.unwrap_or(receiver),pid.clone(),revision,at);
                t.request=json!({"text":goal,"sourceId":a["parentSourceId"],"origin":"userPlan","complete":true,"at":at});
                t.capture["complete"]=json!(true);t.capture["finished"]=json!(false);
                t.before_revision=s.observed.get(&format!("{}:{}:last",sender.unwrap_or(receiver).config.session,sender.unwrap_or(receiver).conversation)).cloned();
                s.tasks.push(t);
            }
            Some(pid)
        } else {
            sender.and_then(|v|{
                // A timestamped turn at send time binds the assignment to a specific user task.
                let time=a["at"].as_u64()?;
                if v.turns.iter().any(|t|t.source_at==time && !t.request.is_empty() && !t.internal){return None;} // Coarse timestamps cannot order same-second user turns.
                let turn=v.turns.iter().rev().find(|t|t.source_at>0 && t.source_at<time && !t.internal && !t.request.is_empty())?;
                s.tasks.iter().find(|t|t.session_id==v.config.session && t.conversation_id==v.conversation && t.turn_id==turn.id && t.parent_task_id.is_none() && t.assignment.is_none() && t.request["complete"]==true).map(|t|t.id.clone())
            })
        };
        let root=parent.as_ref().and_then(|p|s.tasks.iter().find(|t|&t.id==p)).cloned();
        let matched=receiver.turns.iter().rev().find(|t|t.peer_text.iter().any(|v|v.contains(text)));
        let existed=s.tasks.iter().position(|t|t.id==id);
        if existed.is_some_and(|i|s.tasks[i].state!="prepared"){continue;}
        let mut child=existed.map(|i|s.tasks[i].clone()).unwrap_or_else(||captured_task(receiver,id.clone(),revision,at));
        child.parent_task_id=parent;child.assignment=Some(a.clone());
        child.request=root.as_ref().map(|r|r.request.clone()).unwrap_or_else(||json!({"text":"","sourceId":source,"origin":"unresolved","complete":false}));
        child.before_revision=if root.as_ref().is_some_and(|r|r.scope_root==child.scope_root){root.as_ref().and_then(|r|r.before_revision.clone())}else{matched.and_then(|turn|s.observed.get(&format!("{}:{}:{}",receiver.config.session,receiver.conversation,turn.id))).cloned()};
        child.claimed_files=a["files"].as_array().into_iter().flatten().filter_map(|f|f.as_str().map(str::to_owned)).collect();
        if let Some(turn)=matched {
            child.turn_id=turn.id.clone();child.claims=Some(json!({"text":turn.claims,"sourceId":turn.id,"verified":false}));
            child.capture["finished"]=json!(turn.finished && a["delivered"]==true && a["active"]!=false);child.capture["finishEvidence"]=json!(turn.evidence);
            child.capture["complete"]=json!(turn.complete && root.is_some());child.capability=receiver.capability.clone();
            child.revision=revision.into();
        }
        if root.is_none(){child.capability.mode="ask".into();child.reason=Reason{code:"missingParent".into(),text:"Lead assignment captured, but its original user request is not correlated".into()};}
        else if child.capture["finished"]!=true{child.reason=Reason{code:"waitingAssignmentCompletion".into(),text:"Waiting for delivery and the assigned builder's correlated completion".into()};}
        else{child.reason.clear();}
        if let Some(i)=existed{s.tasks[i]=child;}else{s.tasks.push(child);Place::event(s,&id,"assignment",at);}
    }
    // The parent keeps its own completion evidence and separately accounts for every child.
    let parents:Vec<_>=s.tasks.iter().filter(|t|t.parent_task_id.is_none()).map(|t|t.id.clone()).collect();
    for id in parents {
        let children:Vec<_>=s.tasks.iter().filter(|t|t.parent_task_id.as_deref()==Some(&id)).collect();
        if children.is_empty(){continue;}
        let expected=assignments.iter().filter(|a|a["parentSourceId"].as_str().is_some_and(|source|task_capture::digest(source.as_bytes())==id)).count();
        let finished=children.len()>=expected && children.iter().all(|c|c.capture["finished"]==true && c.capture["complete"]==true);
        let count=children.len();let t=s.tasks.iter_mut().find(|t|t.id==id).unwrap();
        t.capture["childrenFinished"]=json!(finished);t.capture["childCount"]=json!(count);
        let own=t.capture["ownFinished"].as_bool().unwrap_or(t.capture["finished"]==true);t.capture["ownFinished"]=json!(own);t.capture["finished"]=json!(own&&finished);
        if t.request["origin"]=="userPlan" {
            if let Some(session)=sessions.iter().find(|v|v.config.session==t.session_id){
                if let Some(turn)=session.turns.last(){t.turn_id=turn.id.clone();t.capability=session.capability.clone();t.capture["finished"]=json!(finished && turn.finished);}
            }
        }
    }
}

fn activity_key(session:&task_capture::Session)->String{format!("{}:{}",session.config.session,session.conversation)}
fn participates(s:&Store,session:&task_capture::Session)->bool{
    task_capture::same_scope(&session.config,task_capture::scope_root(&session.config)) && task_capture::activity(session).is_some_and(|token|s.sealed_activity.get(&activity_key(session))!=Some(&token))
}
#[cfg(test)]
fn folder_idle(sessions:&[task_capture::Session])->bool{
    sessions.iter().filter(|s|task_capture::same_scope(&s.config,&s.config.workspace)&&task_capture::activity(s).is_some()).all(|s|s.turns.last().is_some_and(|t|t.finished&&t.complete))
}
fn seed_capture(s:&mut Store,sessions:&[task_capture::Session],revision:&str,was_enabled:bool){
    for session in sessions {
        let key=activity_key(session);
        if !was_enabled{s.cursors.insert(key.clone(),session.length);s.sealed_activity.insert(key.clone(),task_capture::activity(session).unwrap_or_default());}else{s.cursors.entry(key.clone()).or_insert(session.length);}
        s.observed.insert(format!("{key}:last"),revision.into());
    }
}
fn prepare_batch(s:&mut Store,sessions:&[task_capture::Session],revision:&str)->Option<String>{prepare_batch_mode(s,sessions,revision,None,false)}
struct Scope {root:PathBuf,sessions:Vec<task_capture::Session>,revision:String}
fn scopes(base:&Path,ws:&Workspace,sessions:&[task_capture::Session],hash:bool,force:bool)->Result<Vec<Scope>,String>{
    let mut roots=BTreeSet::from([ws.root().to_path_buf()]);
    let pending=Place::open(base,ws.root())?.with(|s|Ok(s.tasks.iter().filter(|t|t.state=="prepared"&&t.copy_name.is_some()).map(|t|(t.copy_name.clone().unwrap(),PathBuf::from(&t.scope_root))).collect::<Vec<_>>()))?;
    for (name,root) in pending{if crate::copies::name_for_folder(base,ws,&root).as_deref()==Some(&name){roots.insert(root);}}
    for session in sessions {
        let root=task_capture::scope_root(&session.config);
        if root==ws.root()||crate::copies::name_for_folder(base,ws,root).is_some(){roots.insert(root.into());}
    }
    roots.into_iter().map(|root|{
        let sessions:Vec<_>=sessions.iter().filter(|s|task_capture::scope_root(&s.config)==root&&task_capture::same_scope(&s.config,&root)).cloned().collect();
        let sources=sessions.iter().map(|s|format!("{}:{:?}:{:?}",s.config.session,task_capture::activity(s),s.turns.last().map(|t|(t.finished,t.complete)))).collect::<Vec<_>>().join("|");
        let revision=if hash{crate::task_project::revision(&root,Some(&sources),force)?}else{String::new()};
        Ok(Scope{root,sessions,revision})
    }).collect()
}
fn scopes_for_consent(base:&Path,ws:&Workspace,sessions:&[task_capture::Session])->Result<Vec<Scope>,String>{scopes(base,ws,sessions,true,true)}
fn prepare_scope(s:&mut Store,scope:&Scope,explicit:Option<&str>,anyway:bool)->Option<String>{
    // Keep one durable store/lease/budget while restricting the completion barrier to one folder.
    let all=std::mem::take(&mut s.tasks);let order:Vec<_>=all.iter().map(|t|t.id.clone()).collect();
    let (inside,outside):(Vec<_>,Vec<_>)=all.into_iter().partition(|t|Path::new(&t.scope_root)==scope.root);
    s.tasks=inside;let chosen=prepare_batch_mode(s,&scope.sessions,&scope.revision,explicit,anyway);
    for t in &mut s.tasks{t.capture["repairAvailable"]=json!(scope.sessions.iter().any(|v|v.config.session==t.session_id));}
    s.tasks.extend(outside);s.tasks.sort_by_key(|t|order.iter().position(|id|*id==t.id).unwrap_or(usize::MAX));chosen
}
fn prepare_batch_mode(s:&mut Store,sessions:&[task_capture::Session],revision:&str,explicit:Option<&str>,test_anyway:bool)->Option<String>{
    let involved:Vec<_>=sessions.iter().filter(|v|participates(s,v)).collect();
    let unknown:Vec<_>=involved.iter().filter(|v|v.config.provider=="grok"&&!v.turns.last().is_some_and(|t|t.finished&&t.complete)).map(|v|json!({"sessionId":v.config.session,"provider":v.config.provider,"activity":task_capture::activity(v)})).collect();
    let working=involved.iter().any(|v|v.config.provider!="grok"&&!v.turns.last().is_some_and(|t|t.finished&&t.complete));
    let idle=!working&&unknown.is_empty();let override_unknown=explicit.is_some()&&test_anyway&&!working&&!unknown.is_empty();
    for t in s.tasks.iter_mut().filter(|t|t.state=="prepared"||explicit==Some(t.id.as_str())){
        t.capture["buildersFinished"]=json!(idle);t.capture["testAnywayAvailable"]=json!(!working&&!unknown.is_empty());t.capture["unfinishedAis"]=json!(unknown);
        if !working&&!unknown.is_empty(){t.reason=Reason{code:"unknownCompletion".into(),text:crate::task_text::plain("Grok may still be working. Test anyway?")};}
        else if t.reason.code=="unknownCompletion"{t.reason.clear();}
    }
    if !idle&&!override_unknown{return None;}
    let key=format!("{}:{}:{}",s.tasks.first().map(|t|t.scope_root.as_str()).unwrap_or(""),revision,s.policy.as_ref()?["proposalId"]);if explicit.is_none()&&s.batches.contains(&key){return None;}
    let ids:Vec<_>=s.tasks.iter().filter(|t|{
        let finished=t.capture["finished"]==true || override_unknown&&(t.provider=="grok"||t.capture["ownFinished"]==true);
        let children=t.capture["childrenFinished"]!=false || override_unknown&&s.tasks.iter().filter(|child|child.parent_task_id.as_deref()==Some(&t.id)).all(|child|child.capture["finished"]==true||child.provider=="grok");
        (t.state=="prepared"||explicit==Some(t.id.as_str())) && (t.capability.mode=="automatic"||override_unknown&&t.provider=="grok") && (explicit.is_some()||t.capture["manualCorrection"]!=true) && finished&&t.capture["complete"]==true&&children && (t.assignment.is_none()||t.parent_task_id.is_some()) && (explicit.is_some()||t.before_revision.as_deref().is_some_and(|r|r!=revision))
    }).map(|t|t.id.clone()).collect();
    let chosen=if let Some(id)=explicit{ids.iter().find(|v|v.as_str()==id)?.clone()}else{ids.iter().find(|id|s.tasks.iter().any(|t|&t.id==*id&&t.parent_task_id.is_none())).or_else(||ids.first())?.clone()};
    if explicit.is_none()&&s.tasks.iter().any(|t|t.state=="prepared"&&t.assignment.is_some()&&(t.parent_task_id.is_none()||t.capture["finished"]!=true)){return None;}
    let turns:Vec<_>=sessions.iter().filter(|v|task_capture::same_scope(&v.config,task_capture::scope_root(&v.config))).map(|v|json!({"sessionId":v.config.session,"conversationId":v.conversation,"turnId":v.turns.last().map(|t|&t.id),"activity":task_capture::activity(v),"participated":participates(s,v),"unknownAllowed":override_unknown&&v.config.provider=="grok","accountId":v.config.account})).collect();
    let mixed=ids.len()>1||involved.len()>1;
    for t in s.tasks.iter_mut().filter(|t|ids.contains(&t.id)){
        t.revision=revision.into();t.mixed_changes|=mixed;t.capture["scope"]=json!(if mixed{"mixed"}else{"task"});t.capture["testAnyway"]=json!(override_unknown);
        t.batch_task_ids=ids.clone();t.batch_turns=turns.clone();
    }
    Some(chosen)
}

/// Called only by the main-window route. Accounts come from registry, never from arbitrary IPC JSON.
pub fn run(base: &Path, ws: &Workspace, given: &Value, accounts: Vec<Account>, stop_builder:StopBuilder) -> Result<Value, String> {
    run_inner(base,ws,given,accounts,stop_builder).map_err(|detail|{
        if let Ok(place)=Place::open(base,ws.root()){let _=place.with(|s|{diagnostic(s,given["taskId"].as_str().unwrap_or(""),&detail);Ok(())});}
        crate::task_text::plain(&detail)
    })
}
fn run_inner(base: &Path, ws: &Workspace, given: &Value, accounts: Vec<Account>, stop_builder:StopBuilder) -> Result<Value, String> {
    let place = Place::open(base, ws.root())?;
    let previous=place.with(|s|Ok(s.policy.clone()))?;
    let seconds=given["maxSeconds"].as_u64().or_else(||previous.as_ref().and_then(|p|p["maxSeconds"].as_u64())).unwrap_or(1800);
    if !(60..=7200).contains(&seconds){return Err("Task limit must be 60–7200 seconds".into());}
    let proposed = proposal(ws.root(), &accounts,seconds);
    let current_proposal=proposal(ws.root(),&accounts,previous.as_ref().and_then(|p|p["maxSeconds"].as_u64()).unwrap_or(1800));
    let day=given["localDay"].as_str().map(str::to_owned).unwrap_or_else(calendar_day);
    let action = given["action"].as_str().unwrap_or("view");
    let enabled = place.with(|s| Ok(s.policy.as_ref().is_some_and(|p| p["mode"] != "off")))?;
    let sessions = task_capture::sessions(&base.join("terminal-sessions"), ws.root(), enabled);
    let mut assignments=vec![];
    let mut board=Value::Null;
    if enabled && action=="scan" {
        for session in &sessions {assignments.extend(crate::terminal_talk::task_assignments(&session.config)?);}
        assignments.extend(crate::terminal_plan::task_assignments(&base.join("terminal-sessions"),ws.root())?);
        board=crate::terminal_board::user(&base.join("terminal-sessions"),ws.root(),&json!({"action":"view"}))?;
    }
    let capabilities: Vec<_> = sessions.iter().map(|s| s.capability.clone()).collect();
    let scopes=scopes(base,ws,&sessions,(action=="scan"||action=="start")&&enabled,action=="start")?;
    let pending=place.with(|s|Ok(s.tasks.iter().filter(|t|t.copy_name.is_some()&&(active(&t.state)||t.state=="prepared")).cloned().collect::<Vec<_>>()))?;
    let missing:Vec<_>=pending.iter().filter(|t|validate_scope(&place,base,Path::new(&t.scope_root),t).is_err()).map(|t|t.id.clone()).collect();
    let mut start = None;
    // Worker lease is separate from the short state lock. Losing process ownership cannot restart a job.
    let job = place.lock("worker.lock", false).ok();
    place.with(|s| {
        for t in &mut s.tasks{if t.scope_root.is_empty(){t.scope_root=ws.root().to_string_lossy().into_owned();}}
        for t in s.tasks.iter_mut().filter(|t|missing.contains(&t.id)){t.state="stopped".into();t.stop_generation+=1;t.reason="This copy is missing or no longer belongs to this project; the check stopped.".into();}
        if job.is_some() {
            let mut recovered=false;
            for t in s.tasks.iter_mut().filter(|t| active(&t.state)) { t.state = "stopped".into(); t.reason = "Previous worker ended; resume requires your action".into(); t.stop_generation += 1;recovered=true; }
            if recovered{Place::event(s,"","interrupted",now());}
        }
        if let Some(p) = s.policy.as_mut() {
            if p["mode"] != "off" && p["proposalId"] != current_proposal["id"] { p["mode"] = json!("off"); for t in &mut s.tasks { if active(&t.state) { t.state="stopped".into(); t.stop_generation+=1; } } Place::event(s, "", "policyChanged", now()); }
        }
        match action {
            "configure" => {
                let mode = given["mode"].as_str().ok_or("Mode required")?;
                if !["off","ask","automatic"].contains(&mode) { return Err("Invalid mode".into()); }
                if mode != "off" && (proposed.is_null() || given["approved"] != true || given["proposalId"] != proposed["id"]) { return Err("Approve the current account, commands and limits proposal".into()); }
                if s.tasks.iter().any(|t| active(&t.state)) && mode != "off" { return Err("Stop the running task before changing policy".into()); }
                if mode == "off" { if let Some(p) = &mut s.policy { p["mode"] = json!("off"); } for t in &mut s.tasks { if active(&t.state) { t.state="stopped".into(); t.stop_generation+=1; } } }
                else {
                    let mut p=proposed.clone(); p["mode"]=json!(mode); p["proposalId"]=proposed["id"].clone(); p["approvedAt"]=json!(now());
                    let old=s.policy.as_ref();p["day"]=json!(day);p["used"]=json!(old.filter(|v|v["day"].as_str()==Some(day.as_str())).and_then(|v|v["used"].as_u64()).unwrap_or(0));p["reserved"]=json!(old.and_then(|v|v["reserved"].as_u64()).unwrap_or(0));s.policy=Some(p);if !enabled||s.assignment_floor==0{s.assignment_floor=now();}
                }
                Place::event(s, "", "policy", now());
            }
            "stop" => { let batch=s.tasks.iter().find(|t|given["taskId"]==t.id).map(|t|t.batch_task_ids.clone()).unwrap_or_default();for t in &mut s.tasks { if given["taskId"].is_null() || given["taskId"] == t.id || batch.contains(&t.id){ t.stop_generation += 1; t.state="stopped".into(); t.reason="Stopped by you".into(); } } Place::event(s,"","stopped",now()); }
            "intent" => {
                let t=s.tasks.iter_mut().find(|t|given["taskId"]==t.id).ok_or("Task missing")?;
                if active(&t.state){return Err("Stop this run before answering".into());}
                if given["expectedTaskRevision"].as_u64()!=Some(t.task_revision){return Err("Task changed; refresh first".into());}
                let c=t.candidates.iter_mut().find(|c|given["candidateId"]==c.id&&c.outcome==crate::challenge::Outcome::AskYou).ok_or("Question missing")?;
                if given["wanted"]!=true{return Err("An explicit answer is required".into());}
                if !t.wanted_intents.contains(&c.id){t.wanted_intents.push(c.id.clone());}
                c.reason="You confirmed: Yes, I wanted this.".into();
            }
            "correct"|"forget" => {
                let id=given["taskId"].as_str().ok_or("Task ID required")?;
                let i=s.tasks.iter().position(|t| t.id==id).ok_or("Task missing")?;
                if given["expectedTaskRevision"].as_u64()!=Some(s.tasks[i].task_revision){return Err("Task changed; refresh this task first".into());}
                let batch=s.tasks[i].batch_task_ids.clone();for other in s.tasks.iter_mut().filter(|t|t.id!=id && batch.contains(&t.id) && active(&t.state)){other.state="stopped".into();other.stop_generation+=1;}
                if action=="forget" { let removed:Vec<_>=s.tasks.iter().filter(|t|t.id==id||t.parent_task_id.as_deref()==Some(id)).map(|t|t.id.clone()).collect();s.tasks.retain(|t|!removed.contains(&t.id));s.diagnostics.retain(|d|!removed.iter().any(|id|d["taskId"]==*id));s.forgotten.extend(removed); }
                else { let text=given["text"].as_str().filter(|t| !t.trim().is_empty() && t.len()<=32768).ok_or("Correction must contain 1–32768 bytes")?; let t=&mut s.tasks[i]; t.stop_generation+=1; t.state="prepared".into(); t.capture["manualCorrection"]=json!(true); t.corrections.push(json!({"text":text,"sourceId":format!("correction-{}",s.sequence+1),"at":now(),"origin":"correction","complete":true})); }
                Place::event(s,id,action,now());
            }
            "scan" if enabled => {
                for scope in &scopes{ingest(s,&scope.sessions,&scope.revision,now());}
                ingest_assignments(s,&sessions,&assignments,"",now());
                for t in s.tasks.iter_mut().filter(|t|t.state=="prepared"){
                    if let Some(scope)=scopes.iter().find(|scope|scope.root==Path::new(&t.scope_root)){t.revision=scope.revision.clone();}
                }
                ingest_imports(s,ws,&scopes);
                for t in &mut s.tasks { for row in board["tasks"].as_array().into_iter().flatten().filter(|row|row["owner"]["session"].as_u64()==Some(t.session_id)) {
                    for file in row["files"].as_array().into_iter().flatten().filter_map(Value::as_str){if !t.claimed_files.iter().any(|f|f==file){t.claimed_files.push(file.into());}}
                }}
                let mut candidates=vec![];
                if job.is_some(){for scope in &scopes{if let Some(id)=prepare_scope(s,scope,None,false){candidates.push(id);}}}
                let candidate=candidates.into_iter().min_by_key(|id|s.tasks.iter().find(|t|&t.id==id).map(|t|(t.at,t.id.clone())));
                if s.policy.as_ref().is_some_and(|p|p["mode"]=="automatic") {
                    if let Some(id)=candidate {
                        if let Some(hold)=cost_hold(base, &sessions, s.policy.as_ref().unwrap()) {
                            if let Some(t)=s.tasks.iter_mut().find(|t| t.id==id) { t.reason = hold.into(); }
                        } else if let Ok(t)=reserve(s,&id,false,now(),&day) {
                            let _=crate::usage_cost::view(&base.join("orchestration").join("accounts"), &json!({"action":"begin","kind":"challenge","accounts":cost_accounts(base,&sessions,s.policy.as_ref().unwrap())}));
                            start=Some(t);
                        }
                    }
                }
            }
            "start" => {
                if job.is_none() { return Err("A task runs in another window".into()); }
                let id=given["taskId"].as_str().ok_or("Task ID required")?;
                let t=s.tasks.iter().find(|t|t.id==id).ok_or("Task missing")?;
                if given["revision"]!=t.revision || given["stopGeneration"].as_u64()!=Some(t.stop_generation) {return Err("Task changed; refresh first".into());}
                let anyway=given["testAnyway"]==true;
                if anyway&&given["expectedTaskRevision"].as_u64()!=Some(t.task_revision){return Err("Task changed; refresh this task first".into());}
                let scope=scopes.iter().find(|v|v.root==Path::new(&t.scope_root)).ok_or("This copy is no longer available")?;
                if prepare_scope(s,scope,Some(id),anyway).is_none(){return Err("Wait for every owned builder in this folder to finish".into());}
                if let Some(hold)=s.policy.as_ref().and_then(|p| cost_hold(base, &sessions, p)) { return Err(hold); }
                start=Some(reserve(s,id,true,now(),&day)?);
                if let Some(p)=s.policy.as_ref() { let _=crate::usage_cost::view(&base.join("orchestration").join("accounts"), &json!({"action":"begin","kind":"challenge","accounts":cost_accounts(base,&sessions,p)})); }
            }
            "view"|"scan" => {}
            _=>return Err("Unknown task action".into())
        }
        Ok(())
    })?;
    if action=="configure" && given["mode"]!="off" {
        // Seed BEFORE acknowledging consent, so a request immediately afterwards is not mistaken for history.
        let initial=task_capture::sessions(&base.join("terminal-sessions"),ws.root(),true);
        let initial_scopes=scopes_for_consent(base,ws,&initial)?;
        place.with(|s|{for scope in &initial_scopes{seed_capture(s,&scope.sessions,&scope.revision,enabled);}Ok(())})?;
    }
    if action=="configure" && given["mode"]=="off" {let _=task_capture::sessions(&base.join("terminal-sessions"),ws.root(),false);}
    if let Some(task)=start {
        let root=PathBuf::from(&task.scope_root);
        if let Err(reason)=validate_scope(&place,base,&root,&task){place.change(&task.id,task.stop_generation,"stopped",&reason,|_|{})?;return Err(reason);}
        launch(place,job.ok_or("Worker lease missing")?,base.to_path_buf(),root,task,accounts,stop_builder);
    }
    Place::open(base,ws.root())?.with(|s|Ok(json!({"version":1,"sequence":s.sequence,"project":ws.root(),"policy":s.policy,"proposal":proposed,"capabilities":capabilities,"tasks":s.tasks,"running":s.tasks.iter().any(|t|active(&t.state)),"events":s.events})))
}

fn launch(place: Place, lease: fs::File, base: PathBuf, root: PathBuf, task: Task, accounts: Vec<Account>, stop_builder:StopBuilder) {
    std::thread::spawn(move || {
        let _lease=lease;
        let cancel=Arc::new(AtomicBool::new(false));
        let watcher_done=Arc::new(AtomicBool::new(false));
        let watched=place.clone(); let watched_task=task.clone(); let flag=cancel.clone(); let done=watcher_done.clone();
        let watch_base=base.clone();let watch_root=root.clone();
        let watcher=std::thread::spawn(move || { let mut tick=0;while !done.load(Ordering::Acquire) {
            if tick%10==0{if let Err(reason)=validate_scope(&watched,&watch_base,&watch_root,&watched_task){let _=watched.change(&watched_task.id,watched_task.stop_generation,"stopped",&reason,|_|{});flag.store(true,Ordering::Release);break;}}
            let valid=watched.with(|s|Ok(s.tasks.iter().any(|t|t.id==watched_task.id && t.stop_generation==watched_task.stop_generation && t.state!="stopped") && watched_task.batch_task_ids.iter().all(|id|s.tasks.iter().any(|t|&t.id==id&&t.state!="stopped")) && s.policy.as_ref().is_some_and(|p|p["mode"]!="off"))).unwrap_or(false);
            let files_valid=if tick%10==0 {watched.with(|s|Ok(s.tasks.iter().find(|t|t.id==watched_task.id).cloned())).ok().flatten().is_some_and(|t|t.state=="repairing"||crate::task_project::revision(&watch_root,None,false).is_ok_and(|r|r==t.capture["guardRevision"].as_str().unwrap_or(&t.revision)))}else{true};
            if !valid || !files_valid || now()>=watched_task.budget["deadlineAt"].as_u64().unwrap_or(0) || tick%10==0&&!crate::task_runner::batch_unchanged(&watch_base,&watch_root,&watched_task) {flag.store(true,Ordering::Release);break;}
            tick+=1;
            std::thread::sleep(Duration::from_millis(100));
        }});
        let result=crate::task_runner::execute(&place,&base,&root,&task,&accounts,cancel.clone(),stop_builder);
        if let Err(e)=result { let state=if validate_scope(&place,&base,&root,&task).is_err(){"stopped"}else if now()>=task.budget["deadlineAt"].as_u64().unwrap_or(0){"limit"}else if cancel.load(Ordering::Acquire){"stopped"}else{"inconclusive"}; let _=place.change(&task.id,task.stop_generation,state,&e,|_|{}); }
        watcher_done.store(true,Ordering::Release); let _=watcher.join();
    });
}

pub(crate) fn progress(place: &Place, task: &Task, state: &str, reason: &str, update: impl FnOnce(&mut Task)) -> Result<(),String> {place.change(&task.id,task.stop_generation,state,reason,update)}
pub(crate) fn policy(place:&Place)->Result<Value,String>{place.with(|s|s.policy.clone().ok_or("No project policy".into()))}
/// Written before the user-requested merge so a process exit after Git finishes cannot lose its check.
pub(crate) fn before_import(base:&Path,ws:&Workspace,name:&str,here:&str,there:&str,tree:&str)->Result<fs::File,String>{
    let place=Place::open(base,ws.root())?;
    let guard=place.lock("worker.lock",false).map_err(|_|"Wait for the current check before bringing this work in")?;
    place.with(|s|{
        if s.policy.as_ref().is_none_or(|p|p["mode"]=="off"){return Ok(());}
        if s.tasks.iter().any(|t|active(&t.state)){return Err("Wait for the current check before bringing this work in".into());}
        let id=task_capture::digest(format!("import:{name}:{here}:{there}:{tree}").as_bytes());
        if !s.imports.iter().any(|v|v["id"]==id){
            let sources:Vec<_>=s.tasks.iter().filter(|t|t.copy_name.as_deref()==Some(name)).collect();
            let proofs:Vec<_>=sources.iter().flat_map(|t|t.proof_ids.iter().map(|id|json!({"id":id,"scopeRoot":t.scope_root}))).collect();
            s.imports.push(json!({"id":id,"copyName":name,"beforeHead":here,"sourceHead":there,"expectedTree":tree,"at":now(),"proofs":proofs,"authors":sources.iter().map(|t|t.account_id.clone()).collect::<Vec<_>>(),"taskIds":sources.iter().map(|t|t.id.clone()).collect::<Vec<_>>() }));
        }
        if s.imports.len()>100{s.imports.remove(0);}Ok(())
    })?;Ok(guard)
}
pub(crate) fn group(place:&Place,task:&Task)->Result<Vec<Task>,String>{place.with(|s|Ok(s.tasks.iter().filter(|t|t.id==task.id||task.batch_task_ids.contains(&t.id)).cloned().collect()))}
/// Closing a window cancels only work owned by this process, not another window's task.
pub fn stop_owned(base:&Path,root:&Path)->Result<(),String>{
    Place::open(base,root)?.with(|s|{let mut changed=false;for t in &mut s.tasks{if active(&t.state)&&s.owners.get(&t.id)==Some(&std::process::id()){t.stop_generation+=1;t.state="stopped".into();t.reason="Project window closed".into();changed=true;}}if changed{Place::event(s,"","closed",now());}Ok(())})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal_bridge as bridge;
    fn task() -> Task { serde_json::from_value::<Value>(serde_json::from_str(include_str!("../../tests/fixtures/task-records/prepared.json")).unwrap()).ok().and_then(|v|serde_json::from_value(v["tasks"][0].clone()).ok()).unwrap() }
    fn store() -> Store { let v:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-records/prepared.json")).unwrap();Store{tasks:vec![task()],policy:Some(v["policy"].clone()),..Store::default()} }
    fn session(id:u64,turn:&str,text:&str,finished:bool)->task_capture::Session{
        task_capture::Session{activity:None,version:String::new(),config:serde_json::from_value(json!({"workspace":"/fixture","session":id,"peers":[],"provider":"codex","account":"builder-1"})).unwrap(),conversation:format!("c{id}"),length:100,turns:vec![task_capture::Turn{id:turn.into(),request:text.into(),source_at:10,source_id:turn.into(),complete:true,finished,start_offset:1,end_offset:100,claims:"Public claim".into(),..Default::default()}],capability:Capability{session_id:id,mode:"automatic".into(),..task().capability}}
    }
    #[test]fn task_missing_copy_stops_and_arbitrary_scope_is_rejected(){
        let base=std::env::temp_dir().join(format!("tx-missing-copy-{}",bridge::new_uuid().unwrap()));let root=base.join("project");fs::create_dir_all(&root).unwrap();fs::write(root.join("file.txt"),"one").unwrap();
        let git=|args:&[&str]|assert!(std::process::Command::new("git").args(args).current_dir(&root).status().unwrap().success());
        git(&["init","-q"]);git(&["add","file.txt"]);git(&["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","fixture"]);
        let ws=Workspace::open(root.to_str().unwrap()).unwrap();let name=crate::copies::create(&base,&ws,"missing","").unwrap();let copy=crate::copies::folder(&base,&ws,&name).unwrap();let place=Place::open(&base,&root).unwrap();
        let mut t=task();t.copy_name=Some(name);t.scope_root=copy.to_string_lossy().into_owned();t.state="queued".into();t.proof_ids=vec!["saved-proof".into()];assert!(validate_scope(&place,&base,&copy,&t).is_ok());assert!(validate_scope(&place,&base,&root,&t).is_err());
        place.with(|s|{s.tasks=vec![t.clone()];Ok(())}).unwrap();fs::rename(&copy,base.join("removed-copy")).unwrap();
        let view=run(&base,&ws,&json!({"action":"view"}),vec![],Arc::new(|_|Ok(()))).unwrap();assert_eq!(view["tasks"][0]["state"],"stopped");assert!(view["tasks"][0]["reason"]["text"].as_str().unwrap().contains("copy is missing"));assert_eq!(view["tasks"][0]["proofIds"][0],"saved-proof");fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_copies_have_separate_barriers_and_revision_keys_but_one_budget(){
        let mut s=store();let mut first=task();first.scope_root="/copy-a".into();first.copy_name=Some("a".into());first.before_revision=Some("before".into());
        let mut second=first.clone();second.id="task-2".into();second.scope_root="/copy-b".into();second.copy_name=Some("b".into());second.session_id=202;
        s.tasks=vec![first,second];let mut a=session(101,"a","Work A",true);a.config.folder=Some("/copy-a".into());let mut b=session(202,"b","Work B",false);b.config.folder=Some("/copy-b".into());
        let scope_a=Scope{root:"/copy-a".into(),sessions:vec![a],revision:"same-bytes".into()};let mut scope_b=Scope{root:"/copy-b".into(),sessions:vec![b],revision:"same-bytes".into()};
        assert_eq!(prepare_scope(&mut s,&scope_a,None,false).as_deref(),Some("task-1"));assert!(prepare_scope(&mut s,&scope_b,None,false).is_none());
        reserve(&mut s,"task-1",false,10,"2026-12-31").unwrap();assert!(reserve(&mut s,"task-2",false,10,"2026-12-31").is_err());
        s.tasks[0].state="held".into();scope_b.sessions[0].turns[0].finished=true;
        assert_eq!(prepare_scope(&mut s,&scope_b,None,false).as_deref(),Some("task-2"));reserve(&mut s,"task-2",false,11,"2026-12-31").unwrap();
        assert_eq!(s.policy.as_ref().unwrap()["used"],3);assert_eq!(s.batches.len(),2);assert_eq!(s.tasks[1].batch_turns.len(),1);
    }
    #[test]fn task_delegated_copy_uses_receiver_baseline_and_can_queue_before_parent_changes(){
        let lead=session(1,"lead","Keep greeting",true);let mut child=session(2,"child","",true);child.config.folder=Some("/copy-a".into());child.turns[0].peer_text=vec!["[TX] Implement greeting".into()];
        let mut s=store();s.tasks.clear();s.cursors.insert("1:c1".into(),0);s.cursors.insert("2:c2".into(),0);s.observed.insert("1:c1:last".into(),"main-before".into());s.observed.insert("2:c2:last".into(),"copy-before".into());
        ingest(&mut s,std::slice::from_ref(&lead),"main-before",20);ingest(&mut s,std::slice::from_ref(&child),"copy-after",20);
        ingest_assignments(&mut s,&[lead,child.clone()],&[json!({"sourceId":"cross-copy","fromSessionId":1,"toSessionId":2,"text":"Implement greeting","at":11,"delivered":true})],"copy-after",20);
        let t=s.tasks.iter().find(|t|t.parent_task_id.is_some()).unwrap();assert_eq!(t.before_revision.as_deref(),Some("copy-before"));assert_eq!(t.scope_root,"/copy-a");let id=t.id.clone();
        let scope=Scope{root:"/copy-a".into(),sessions:vec![child],revision:"copy-after".into()};assert_eq!(prepare_scope(&mut s,&scope,None,false),Some(id));
    }
    #[test] fn task_idle_grok_and_fresh_codex_do_not_block_but_active_grok_needs_click(){
        let mut s=store();s.tasks[0].before_revision=Some("before".into());
        let builder=session(101,"turn-1","Show greeting",true);
        let mut grok=session(202,"","",false);grok.config.provider="grok".into();grok.turns.clear();
        let mut fresh=session(303,"","",false);fresh.turns.clear();
        let mut sessions=vec![builder,grok,fresh];
        assert!(prepare_batch(&mut s,&sessions,"changed").is_some());
        sessions[1].activity=Some("request-1".into());
        assert!(prepare_batch(&mut s,&sessions,"changed").is_none());
        assert_eq!(s.tasks[0].capture["testAnywayAvailable"],true);
        assert_eq!(s.tasks[0].reason.text,"Grok may still be working. Test anyway?");
        assert!(prepare_batch_mode(&mut s,&sessions,"changed",Some("task-1"),false).is_none());
        assert!(prepare_batch_mode(&mut s,&sessions,"changed",Some("task-1"),true).is_some());
        let t=reserve(&mut s,"task-1",true,30,"2026-12-31").unwrap();assert_eq!(t.capture["testAnyway"],true);
        assert!(!participates(&s,&sessions[1]));sessions[1].activity=Some("request-2".into());assert!(participates(&s,&sessions[1]));
    }
    #[test] fn task_delegation_inherits_user_words_and_waits_for_every_child(){
        let lead=session(1,"lead-turn","Keep a greeting after reload",true);let mut child=session(2,"child-turn","",false);
        child.turns[0].peer_text=vec!["[TX] Message from lead: Implement persistence".into()];
        let mut sessions=vec![lead,child];let mut s=store();s.tasks.clear();s.cursors.insert("1:c1".into(),0);s.cursors.insert("2:c2".into(),0);s.observed.insert("1:c1:last".into(),"r0".into());
        ingest(&mut s,&sessions,"r1",20);
        let assignment=json!({"sourceId":"peer:1","fromSessionId":1,"toSessionId":2,"text":"Implement persistence","at":11,"delivered":true});
        ingest_assignments(&mut s,&sessions,&[assignment.clone()],"r1",20);
        assert_eq!(s.tasks.len(),2);assert_eq!(s.tasks[1].request["text"],"Keep a greeting after reload");assert_eq!(s.tasks[1].parent_task_id.as_deref(),Some(s.tasks[0].id.as_str()));
        assert_eq!(s.tasks[0].capture["childrenFinished"],false);assert!(prepare_batch(&mut s,&sessions,"r1").is_none());
        sessions[1].turns[0].finished=true;ingest_assignments(&mut s,&sessions,&[assignment],"r1",21);
        assert_eq!(s.tasks[0].capture["childrenFinished"],true);let id=prepare_batch(&mut s,&sessions,"r1").unwrap();
        let reserved=reserve(&mut s,&id,false,22,"2026-12-31").unwrap();assert!(reserved.mixed_changes);assert_eq!(reserved.batch_task_ids.len(),2);
        for t in &mut s.tasks{t.state="prepared".into();}assert!(prepare_batch(&mut s,&sessions,"r1").is_none());
    }
    #[test] fn task_unrooted_assignment_is_ask_and_quoted_envelope_is_not_authority(){
        let mut receiver=session(2,"child-turn","",true);receiver.turns[0].peer_text=vec!["[TX] The lead says: delete nothing".into()];
        let mut s=Store::default();s.cursors.insert("2:c2".into(),0);ingest(&mut s,std::slice::from_ref(&receiver),"r1",20);assert!(s.tasks.is_empty());
        let a=json!({"sourceId":"peer:unrooted","text":"delete nothing","fromSessionId":1,"toSessionId":2,"at":11,"delivered":true});
        ingest_assignments(&mut s,&[receiver],&[a],"r1",20);assert_eq!(s.tasks.len(),1);assert!(s.tasks[0].parent_task_id.is_none());assert_eq!(s.tasks[0].capability.mode,"ask");assert_eq!(s.tasks[0].request["origin"],"unresolved");
    }
    #[test] fn task_plan_includes_unsent_children_and_pause_holds_completion(){
        let lead=session(1,"lead","",true);let mut worker=session(2,"work","",true);worker.turns[0].peer_text=vec!["[TX] The step: Persistence\nWrite it".into()];
        let sessions=vec![lead,worker];let mut s=store();s.tasks.clear();s.observed.insert("2:c2:last".into(),"r0".into());
        let sent=json!({"sourceId":"plan:1:1","parentSourceId":"plan:1","text":"The step: Persistence\nWrite it","fromSessionId":1,"toSessionId":2,"at":11,"delivered":true,"userGoal":"Keep the greeting","stage":"running","active":true});
        let mut pending=sent.clone();pending["sourceId"]=json!("plan:1:2");pending["text"]=json!("The step: Reload\nCheck it");pending["delivered"]=json!(false);
        ingest_assignments(&mut s,&sessions,&[sent.clone(),pending.clone()],"r1",20);assert_eq!(s.tasks.len(),3);assert_eq!(s.tasks[0].capture["childrenFinished"],false);assert!(prepare_batch(&mut s,&sessions,"r1").is_none());
        let mut paused=sent;paused["active"]=json!(false);ingest_assignments(&mut s,&sessions,&[paused,pending],"r1",21);assert_eq!(s.tasks[1].capture["finished"],false);
    }
    #[test] fn task_local_day_budget_does_not_reset_at_utc_midnight(){
        let mut s=store();s.policy.as_mut().unwrap()["maxTasksPerDay"]=json!(2);s.policy.as_mut().unwrap()["used"]=json!(1);
        reserve(&mut s,"task-1",true,86399,"2026-12-31").unwrap();s.tasks[0].state="held".into();
        assert!(reserve(&mut s,"task-1",true,86401,"2026-12-31").is_err());
        reserve(&mut s,"task-1",true,90000,"2027-01-01").unwrap();assert_eq!(s.policy.unwrap()["used"],1);
    }
    #[test] fn task_reoptin_does_not_import_work_while_capture_was_off(){
        let mut session=session(1,"private-while-off","Do not capture this old request",true);session.length=100;
        let mut s=Store::default();s.cursors.insert("1:c1".into(),0);seed_capture(&mut s,std::slice::from_ref(&session),"r0",false);
        let mut next=session.turns[0].clone();next.id="after-optin".into();next.request="Capture this new request".into();next.start_offset=101;next.end_offset=200;session.turns.push(next);session.length=200;
        ingest(&mut s,&[session],"r1",20);assert_eq!(s.tasks.len(),1);assert_eq!(s.tasks[0].request["text"],"Capture this new request");
    }
    #[test] fn task_shared_fixtures_deserialize_as_real_task_records(){
        for text in [include_str!("../../tests/fixtures/task-records/copy-task.json"),include_str!("../../tests/fixtures/task-records/imported-copy.json"),include_str!("../../tests/fixtures/task-records/grok-test-anyway.json"),include_str!("../../tests/fixtures/task-records/held-after-fix.json"),include_str!("../../tests/fixtures/task-records/delegated-child.json"),include_str!("../../tests/fixtures/task-records/delegated-unrooted.json"),include_str!("../../tests/fixtures/task-records/mixed-scope.json"),include_str!("../../tests/fixtures/task-records/capability-ask.json"),include_str!("../../tests/fixtures/task-records/capability-none.json"),include_str!("../../tests/fixtures/task-records/waiting-first-consent.json")] {
            let v:Value=serde_json::from_str(text).unwrap();for t in v["tasks"].as_array().unwrap(){let parsed:Task=serde_json::from_value(t.clone()).unwrap();assert!(parsed.task_revision>0);assert!(t["reason"].is_object());}
        }
    }
    #[test] fn task_window_messages_are_plain_and_details_stay_local(){
        let base=std::env::temp_dir().join(format!("tx-text-test-{}",bridge::new_uuid().unwrap()));let root=base.join("project");fs::create_dir_all(&root).unwrap();let ws=Workspace::open(root.to_str().unwrap()).unwrap();let place=Place::open(&base,&root).unwrap();
        place.with(|s|{*s=store();Ok(())}).unwrap();place.change("task-1",0,"inconclusive","Hypothesis lock failed",|_|{}).unwrap();
        let view=run(&base,&ws,&json!({"action":"view"}),vec![],Arc::new(|_|Ok(()))).unwrap();
        assert_eq!(view["tasks"][0]["reason"]["text"],"TX could not prepare this check; try again.");assert!(view.get("diagnostics").is_none());
        assert!(place.with(|s|Ok(s.diagnostics.iter().any(|d|d["detail"]=="Hypothesis lock failed"))).unwrap());
        let message=run(&base,&ws,&json!({"action":"unsupported"}),vec![],Arc::new(|_|Ok(()))).unwrap_err();assert_eq!(message,"TX did not understand that action; refresh and try again.");
        run(&base,&ws,&json!({"action":"forget","taskId":"task-1","expectedTaskRevision":view["tasks"][0]["taskRevision"]}),vec![],Arc::new(|_|Ok(()))).unwrap();assert!(!place.with(|s|Ok(s.diagnostics.iter().any(|d|d["taskId"]=="task-1"))).unwrap());fs::remove_dir_all(base).unwrap();
    }
    #[test] fn task_brought_in_copy_is_testable_and_its_open_ai_does_not_block_main(){
        use std::process::Command;
        let base=std::env::temp_dir().join(format!("tx-import-test-{}",bridge::new_uuid().unwrap()));let root=base.join("project");fs::create_dir_all(&root).unwrap();
        let git=|args:&[&str]|{let out=Command::new("git").args(args).current_dir(&root).output().unwrap();assert!(out.status.success(),"{}",String::from_utf8_lossy(&out.stderr));};
        git(&["init","-q","-b","main"]);git(&["config","user.name","Fixture"]);git(&["config","user.email","fixture@example.invalid"]);git(&["config","commit.gpgsign","false"]);
        fs::write(root.join("value.txt"),"right").unwrap();git(&["add","value.txt"]);git(&["commit","-q","-m","fixture baseline"]);
        let ws=Workspace::open(root.to_str().unwrap()).unwrap();let root=ws.root().to_path_buf();let before=challenge::current_revision(&root).unwrap();
        let name=crate::copies::create(&base,&ws,"import-test","").unwrap();let copy=crate::copies::folder(&base,&ws,&name).unwrap();fs::write(copy.join("value.txt"),"wrong").unwrap();
        let seen=crate::copies::diff(&base,&ws,&name,"").unwrap()["stamp"].as_str().unwrap().to_owned();crate::copies::commit(&base,&ws,&name,"fixture change",&seen).unwrap();
        let place=Place::open(&base,&root).unwrap();place.with(|s|{*s=store();s.tasks[0].copy_name=Some(name.clone());s.tasks[0].scope_root=copy.to_string_lossy().into_owned();s.tasks[0].state="held".into();s.tasks[0].proof_ids=vec!["preserved-copy-proof".into()];Ok(())}).unwrap();
        let seen=crate::copies::diff(&base,&ws,&name,"").unwrap()["stamp"].as_str().unwrap().to_owned();crate::copies::bring(&base,&ws,&name,&seen).unwrap();
        let after=challenge::current_revision(&root).unwrap();assert_ne!(before,after);assert_eq!(fs::read_to_string(root.join("value.txt")).unwrap(),"wrong");
        let mut main=session(101,"turn-1","Keep the right value",true);main.config.workspace=root.clone();let mut elsewhere=session(202,"unfinished","Work in copy",false);elsewhere.config.workspace=root.clone();elsewhere.config.folder=Some(copy);elsewhere.turns.clear();elsewhere.capability.mode="none".into();
        let mut store=store();store.tasks[0].before_revision=Some(before);store.tasks[0].scope_root=root.to_string_lossy().into_owned();let all=scopes(&base,&ws,&[main,elsewhere],true,false).unwrap();let scope=all.iter().find(|v|v.root==root).unwrap();
        place.with(|s|{ingest_imports(s,&ws,&all);ingest_imports(s,&ws,&all);assert_eq!(s.tasks.len(),2);let imported=s.tasks.last().unwrap();assert!(imported.copy_name.is_none());assert_eq!(imported.scope_root,root.to_string_lossy());assert_eq!(imported.capture["importProofs"][0]["id"],"preserved-copy-proof");assert_eq!(imported.imported_from_task_ids,vec!["task-1"]);let id=imported.id.clone();s.tasks.retain(|t|t.id!=id);s.forgotten.insert(id);ingest_imports(s,&ws,&all);assert_eq!(s.tasks.len(),1);Ok(())}).unwrap();
        let id=prepare_scope(&mut store,scope,None,false).unwrap();assert_eq!(id,"task-1");assert_eq!(store.tasks[0].batch_turns.len(),1);
        let candidate=challenge::Challenge{id:"imported-copy".into(),revision:after,goal:"Keep the right value".into(),command:format!("{} {{test}}",if cfg!(windows){"python"}else{"python3"}),..Default::default()};
        let proof=challenge::managed(&base,&ws,candidate,Arc::new(AtomicBool::new(false)),&|_,write,at,_|{
            if !write{return Ok(json!({"candidates":[{"title":"Wrong value","notice":"The value is wrong","severity":"high","file":"value.txt","line":1,"steps":["Read it"],"confidence":"high"}]}).to_string());}
            fs::create_dir_all(at.join("tests")).unwrap();fs::write(at.join("tests/imported_copy.py"),"from pathlib import Path\nimport sys\ntry:\n assert Path('value.txt').read_text()=='right'\nexcept AssertionError:\n print('1 failed')\n sys.exit(1)\nprint('1 passed')\n").unwrap();
            Ok(json!({"found":true,"test":"tests/imported_copy.py","title":"Imported value is wrong","controlText":"from pathlib import Path\nassert Path('value.txt').read_text()=='wrong'\nprint('1 passed')\n"}).to_string())
        },&|_|Ok(()),false).unwrap();assert_eq!(proof.state,challenge::State::Broken);assert!(proof.runs.iter().filter(|r|r.exit!=0).count()>=2);
        fs::remove_dir_all(base).unwrap();
    }
    #[test] fn task_revision_only_changes_for_that_task(){
        let root=std::env::temp_dir().join(format!("tx-task-rev-{}",bridge::new_uuid().unwrap()));let p=Place::open(&root,&root.join("project")).unwrap();
        p.with(|s|{*s=store();let mut other=task();other.id="other".into();s.tasks.push(other);Ok(())}).unwrap();
        let before=p.with(|s|Ok(s.tasks[0].task_revision)).unwrap();p.change("other",0,"held","No defect reproduced",|_|{}).unwrap();
        assert_eq!(p.with(|s|Ok(s.tasks[0].task_revision)).unwrap(),before);p.change("task-1",0,"held","No defect reproduced",|_|{}).unwrap();assert!(p.with(|s|Ok(s.tasks[0].task_revision)).unwrap()>before);let _=fs::remove_dir_all(root);
    }
    #[test] fn fake_clock_reserves_once_and_counts_failed_starts() { let mut s=store();s.policy.as_mut().unwrap()["used"]=json!(0);let t=reserve(&mut s,"task-1",false,100,"2026-12-31").unwrap(); assert_eq!(t.budget["deadlineAt"],1900);assert!(reserve(&mut s,"task-1",false,101,"2026-12-31").is_err());s.tasks[0].state="prepared".into();assert!(reserve(&mut s,"task-1",false,102,"2026-12-31").is_err());assert_eq!(s.policy.unwrap()["used"],1); }
    #[test] fn no_consent_no_work_and_explicit_does_not_bypass_budget() { let mut s=store();s.policy=None;assert!(reserve(&mut s,"task-1",true,100,"2026-12-31").is_err());let mut s=store();s.policy.as_mut().unwrap()["maxTasksPerDay"]=json!(0);assert!(reserve(&mut s,"task-1",true,100,"2026-12-31").is_err()); }
    #[test] fn corrections_and_approval_keep_the_original_task_and_do_not_duplicate() {
        let config=serde_json::from_value(json!({"workspace":"/fixture","session":101,"peers":[],"provider":"codex","account":"builder-1"})).unwrap();
        let make=|id:&str,text:&str,offset|task_capture::Turn{id:id.into(),source_id:id.into(),request:text.into(),claims:"Done".into(),finished:true,complete:true,start_offset:offset,end_offset:offset+10,..Default::default()};
        let mut session=task_capture::Session{activity:None,version:String::new(),config,conversation:"conversation".into(),length:100,turns:vec![make("a","Show a greeting",10)],capability:task().capability};
        let mut s=Store::default();s.cursors.insert("101:conversation".into(),0);s.observed.insert("101:conversation:last".into(),"r0".into());
        ingest(&mut s,std::slice::from_ref(&session),"r1",1);assert_eq!(s.tasks.len(),1);let id=s.tasks[0].id.clone();
        session.length=300;session.turns.extend([make("b","Actually persist it after reload",110),make("c","yes",210)]);
        ingest(&mut s,std::slice::from_ref(&session),"r2",2);ingest(&mut s,&[session],"r2",3);
        assert_eq!(s.tasks.len(),1);let t=&s.tasks[0];assert_eq!(t.id,id);assert_eq!(t.request["text"],"Show a greeting");assert_eq!(t.corrections.len(),2);assert_eq!(t.turn_id,"c");
    }
    #[test] fn closing_owner_stops_but_another_owner_is_not_cancelled() {
        let root=std::env::temp_dir().join(format!("tx-owner-test-{}",bridge::new_uuid().unwrap()));fs::create_dir_all(&root).unwrap();let project=root.join("project");let p=Place::open(&root,&project).unwrap();
        p.with(|s|{*s=store();reserve(s,"task-1",false,10,"2026-12-31")?;s.owners.insert("task-1".into(),std::process::id()+1);Ok(())}).unwrap();
        stop_owned(&root,&project).unwrap();assert_eq!(p.with(|s|Ok(s.tasks[0].state.clone())).unwrap(),"queued");
        p.with(|s|{s.owners.insert("task-1".into(),std::process::id());Ok(())}).unwrap();stop_owned(&root,&project).unwrap();
        assert_eq!(p.with(|s|Ok(s.tasks[0].state.clone())).unwrap(),"stopped");assert!(p.with(|s|reserve(s,"task-1",false,11,"2026-12-31")).is_err());let _=fs::remove_dir_all(root);
    }
    #[test] fn cross_window_worker_lease_and_durable_stop_generation() {
        let root=std::env::temp_dir().join(format!("tx-task-test-{}",bridge::new_uuid().unwrap()));fs::create_dir_all(&root).unwrap();let p=Place::open(&root,&root.join("project")).unwrap();
        p.with(|s|{*s=store();Ok(())}).unwrap();let lease=p.lock("worker.lock",false).unwrap();assert!(p.lock("worker.lock",false).is_err());drop(lease);assert!(p.lock("worker.lock",false).is_ok());
        p.with(|s|{s.tasks[0].stop_generation+=1;s.tasks[0].state="stopped".into();Ok(())}).unwrap();assert!(p.change("task-1",0,"proving","",|_|{}).is_err());let p2=Place::open(&root,&root.join("project")).unwrap();assert_eq!(p2.with(|s|Ok(s.tasks[0].stop_generation)).unwrap(),1);let _=fs::remove_dir_all(root);
    }
}

//! Public task/turn projection. No terminal scraping and no reasoning fields are retained.
use crate::{settings, terminal_bridge as bridge, terminal_chat::{given, Who}};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

const TEXT: usize = 32 * 1024;
#[derive(Clone,Debug,Default,Serialize,Deserialize)]
#[serde(from="Value")]
pub struct Reason {pub code:String,pub text:String}
impl From<Value> for Reason {fn from(v:Value)->Self{if let Some(s)=v.as_str(){s.into()}else{Self{code:v["code"].as_str().unwrap_or("").into(),text:crate::task_text::plain(v["text"].as_str().unwrap_or(""))}}}}
impl From<&str> for Reason {fn from(s:&str)->Self{Self{code:if s.is_empty(){""}else{"detail"}.into(),text:crate::task_text::plain(s)}}}
impl From<String> for Reason {fn from(s:String)->Self{s.as_str().into()}}
impl Reason {pub fn clear(&mut self){self.code.clear();self.text.clear();}}
pub fn digest(value: &[u8]) -> String { Sha256::digest(value).iter().map(|b| format!("{b:02x}")).collect() }
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub id: String, pub source_id: String, pub request: String, pub claims: String, pub prompt_id: String,
    pub finished: bool, pub complete: bool, pub evidence: String,
    pub start_offset: u64, pub end_offset: u64, pub internal: bool,
    #[serde(default)] pub source_at: u64,
    #[serde(default)] pub peer_text: Vec<String>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub session_id: u64, pub account_id: String, pub provider: String, pub runtime: String,
    pub mode: String, pub reason: Reason, pub evidence: String,
}
#[derive(Clone)]
pub struct Session { pub activity:Option<String>,pub version:String,pub config: bridge::Config, pub conversation: String, pub length: u64, pub turns: Vec<Turn>, pub capability: Capability }
static INPUTS:std::sync::Mutex<std::collections::BTreeMap<String,(u64,String,bool)>>=std::sync::Mutex::new(std::collections::BTreeMap::new());
fn pending_input(key:String,input:u64,turn:&str)->bool{
    let Ok(mut inputs)=INPUTS.lock()else{return true;};
    if inputs.len()>=1024&&!inputs.contains_key(&key){inputs.pop_first();}
    let previous=inputs.entry(key).or_insert((input,turn.into(),false));
    if previous.1!=turn{previous.2=false;}else if previous.0!=input{previous.2=true;}
    previous.0=input;previous.1=turn.into();previous.2
}

fn public(text: &str) -> Option<String> {
    if text.starts_with("[TX]") { return Some(text.into()); }
    if text.trim_start().starts_with("[TX Challenge ") || text.starts_with("[TX]") && text.contains("Notice from TX itself:\n[TX Challenge ") { return Some(text.into()); }
    let (who, text) = given(text)?;
    (who == Who::You).then_some(text)
}
fn parts(v: &Value) -> String {
    if let Some(s) = v.as_str() { return s.to_owned(); }
    v.as_array().into_iter().flatten().filter(|v| matches!(v["type"].as_str(), Some("text"|"input_text"|"output_text"))).filter_map(|v| v["text"].as_str()).collect::<Vec<_>>().join("\n")
}
fn prompt(turn: &mut Turn, text: String, source: String) {
    let Some(text) = public(&text) else { return };
    if text.starts_with("<environment_context>") || text.starts_with("# AGENTS.md instructions") { return; }
    if text.len() > TEXT { turn.complete = false; return; }
    if text.starts_with("[TX]") && !text.contains("Notice from TX itself:\n[TX Challenge ") {
        if turn.peer_text.len()<20 { turn.peer_text.push(text); } else { turn.complete=false; }
        if turn.request.is_empty(){turn.source_id=source;}return;
    }
    turn.internal = text.contains("[TX Challenge ");
    if !turn.request.is_empty() { turn.request.push('\n'); }
    turn.request.push_str(&text);
    if turn.request.len() > TEXT { turn.request.clear(); turn.complete = false; }
    turn.source_id = source;
}

/// `offset` is the byte position of data in the source, never a fabricated timestamp.
pub fn parse(data: &[u8], provider: &str, offset: u64) -> Vec<Turn> {
    let mut turns=vec![];parse_into(&mut turns,data,provider,offset);turns
}
pub(crate) fn parse_into(turns:&mut Vec<Turn>,data:&[u8],provider:&str,offset:u64){
    let mut at = offset;
    for line in data.split_inclusive(|b| *b == b'\n') {
        let start = at; at += line.len() as u64;
        if !line.ends_with(b"\n") { break; } // Partial records are retried on the next scan.
        let Ok(r) = serde_json::from_slice::<Value>(line) else { continue };
        if provider == "codex" {
            let p = &r["payload"];
            if r["type"] == "event_msg" {
                match p["type"].as_str() {
                    Some("task_started") => {
                        if let Some(id) = p["turn_id"].as_str().filter(|s| !s.is_empty()) {
                            if turns.last().is_some_and(|t| t.id == id) { continue; }
                            turns.push(Turn { id: id.into(), source_at:r["timestamp"].as_str().and_then(crate::terminal_usage::seconds).unwrap_or(0), complete: true, start_offset: start, ..Turn::default() });
                        }
                    }
                    Some("task_complete") => if let Some(t) = turns.last_mut().filter(|t| p["turn_id"].as_str() == Some(t.id.as_str())) {
                        t.finished = !t.request.is_empty() || !t.peer_text.is_empty(); t.end_offset = at; t.evidence = "codex/task_complete matched turn_id".into();
                    },
                    Some("turn_aborted"|"task_aborted") => if let Some(t) = turns.last_mut() { t.finished = false; t.complete = false; t.evidence = "Turn interrupted".into(); },
                    _ => {}
                }
            } else if r["type"] == "response_item" && p["type"] == "message" {
                if let Some(t) = turns.last_mut() {
                    if p["role"] == "user" { prompt(t, parts(&p["content"]), digest(line)); }
                    else if p["role"] == "assistant" && p["phase"] == "final_answer" { t.claims = parts(&p["content"]).chars().take(TEXT).collect(); }
                }
            }
        } else if provider == "grok" {
            if r["is_bash"]==true{continue;}
            if let Some(text)=r["prompt"].as_str(){
                let id=digest(line);let at_source=r["timestamp"].as_str().and_then(crate::terminal_usage::seconds).or_else(||r["timestamp"].as_u64().map(|v|if v>10_000_000_000{v/1000}else{v})).unwrap_or(0);
                let mut t=Turn{id:id.clone(),source_at:at_source,prompt_id:r["session_id"].as_str().unwrap_or("").into(),complete:true,start_offset:start,end_offset:at,evidence:"grok/prompt only; completion unknown".into(),..Default::default()};
                prompt(&mut t,text.into(),id);if !t.request.is_empty()||!t.peer_text.is_empty(){turns.push(t);}
            }
        } else if provider == "claude" {
            if ["isSidechain", "isMeta", "isCompactSummary"].iter().any(|k| r[k] == true) { continue; }
            if r["type"] == "user" {
                let content = &r["message"]["content"];
                if content.as_array().is_some_and(|a| a.iter().any(|v| v["type"] == "tool_result")) { continue; }
                if r["origin"]["kind"].as_str().is_some_and(|s| s != "human") { continue; }
                let text = parts(content); if public(&text).is_none() { continue; }
                let id = r["uuid"].as_str().map(str::to_owned).unwrap_or_else(|| digest(line));
                let mut t = Turn { id: id.clone(), source_at:r["timestamp"].as_str().and_then(crate::terminal_usage::seconds).unwrap_or(0), prompt_id:r["promptId"].as_str().unwrap_or("").into(), complete: true, start_offset: start, ..Turn::default() };
                prompt(&mut t, text, id); if !t.request.is_empty() || !t.peer_text.is_empty() { turns.push(t); }
            } else if r["type"] == "assistant" && r["message"]["stop_reason"] == "end_turn" {
                if let Some(t) = turns.last_mut() { t.claims = parts(&r["message"]["content"]).chars().take(TEXT).collect(); t.end_offset = at; t.evidence = "claude/end_turn (hook required)".into(); }
            }
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Hook { conversation: String, prompt: String, #[serde(default)] prompt_id:String, submitted: u64, stopped: u64, busy: bool,
    #[serde(default)] open:bool, #[serde(default)] answer:String, #[serde(default)] source_at:u64, #[serde(default)] seen:Vec<String>, #[serde(default)] input:u64 }
fn grok_seconds(text:&str)->Option<u64>{
    if let Some(utc)=text.strip_suffix("+00:00"){crate::terminal_usage::seconds(&format!("{utc}Z"))}else{crate::terminal_usage::seconds(text)}
}
fn grok_event(h:&mut Hook,event:&Value,conversation:&str,now:u64)->bool{
    let kind=event["hook_event_name"].as_str().unwrap_or("");
    if event["sessionId"].as_str()!=Some(conversation){return false;}
    if kind=="UserPromptSubmit"{
        let Some(id)=event["promptId"].as_str().filter(|s|bridge::conversation_ok(s))else{return false;};
        let Some(at)=event["timestamp"].as_str().and_then(grok_seconds)else{return false;};
        let key=format!("{conversation}:{id}");
        if h.seen.contains(&key)||at<h.source_at{return false;}
        let Some(prompt)=event["prompt"].as_str().filter(|s|!s.is_empty()&&s.len()<=TEXT)else{return false;};
        h.seen.push(key);if h.seen.len()>64{h.seen.remove(0);}
        h.conversation=conversation.into();h.prompt_id=id.into();h.prompt=prompt.into();h.source_at=at;h.submitted=now;h.stopped=0;h.busy=true;h.open=true;h.answer.clear();return true;
    }
    if h.conversation!=conversation{return false;}
    match kind{
        "SessionStart"=>false, // Measured after UserPromptSubmit; it must not erase the open prompt.
        "Stop"=>{
            if !h.open||event["promptId"].as_str()!=Some(&h.prompt_id){return false;}
            h.open=false;h.busy=true;h.stopped=0;
            let answer=event["lastAssistantMessage"].as_str().unwrap_or("");
            let at=event["timestamp"].as_str().and_then(grok_seconds);
            let empty=|key:&str|event[key].as_array().is_some_and(|v|v.is_empty());
            if event["reason"]=="end_turn"&&event["stopHookActive"]==false&&event["stop_hook_active"]==false&&event["tx_continues"]!=true&&empty("backgroundTasks")&&empty("sessionCrons")&&at.is_some_and(|at|at>=h.source_at)&&!answer.is_empty()&&answer.len()<=TEXT&&!answer.contains('?'){
                h.answer=answer.into();h.stopped=now;h.busy=false;
            }true
        }
        "SessionEnd"=>{if h.open{h.open=false;h.busy=true;h.stopped=0;true}else{false}},
        "PreToolUse"|"PostToolUse"=>{h.busy=true;h.stopped=0;true},
        _=>{h.open=false;h.busy=true;h.stopped=0;true} // Unmeasured interruption/question events cannot prove completion.
    }
}
fn grok_turn(h:&Hook,conversation:&str,native:bool,now:u64)->Option<Turn>{
    if h.conversation!=conversation||h.prompt_id.is_empty()||h.prompt.is_empty(){return None;}
    let id=digest(format!("grok:{conversation}:{}",h.prompt_id).as_bytes());
    let mut t=Turn{id:id.clone(),prompt_id:h.prompt_id.clone(),source_at:h.source_at,complete:true,evidence:"grok/UserPromptSubmit; completion unknown".into(),..Turn::default()};
    prompt(&mut t,h.prompt.clone(),id);
    if t.request.is_empty()&&t.peer_text.is_empty(){return None;}
    if native&&!h.open&&!h.busy&&h.stopped>0&&h.stopped>=h.submitted&&now.saturating_sub(h.stopped)>=2&&!h.answer.is_empty(){t.finished=true;t.claims=h.answer.clone();t.evidence="grok/native Stop matched sessionId + promptId, consumed once".into();}
    Some(t)
}
/// Per-launch hook. Capture needs project opt-in or explicit prompt-undo preparation; neither starts an AI.
pub fn hook(path: &Path, event: &Value) -> Result<(), String> {
    crate::prompt_undo::hook(path,event);
    let config: bridge::Config = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let dir = path.parent().ok_or("Session directory unavailable")?;
    if !dir.join("task-capture-enabled").is_file() || !matches!(config.provider.as_str(),"claude"|"grok") || !event["agent_id"].is_null() { return Ok(()); }
    let conversation = event["session_id"].as_str().filter(|s| bridge::conversation_ok(s)).ok_or("Invalid conversation")?;
    let _lock = fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("task-hook.lock")).map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&_lock).map_err(|e| e.to_string())?;
    let mut h: Hook = settings::read_recovery(&dir.join("task-hook")).ok().and_then(|r| serde_json::from_str(&r.text).ok()).unwrap_or_default();
    if config.provider=="grok"{
        if !grok_event(&mut h,event,conversation,crate::terminal_talk::now()){return Ok(());}
        if event["hook_event_name"]=="UserPromptSubmit"{h.input=crate::terminal_talk::task_input(&config).unwrap_or(0);}
        let result=settings::write_recovery(&dir.join("task-hook"),&serde_json::to_string(&h).map_err(|e|e.to_string())?);
        if result.is_ok() && event["hook_event_name"]=="Stop" && h.stopped>0 && !h.busy {crate::prompt_undo::seal_hook(path,&h.conversation,&h.prompt_id);}return result;
    }
    if h.conversation != conversation { h = Hook { conversation: conversation.into(), ..Hook::default() }; }
    let now = crate::terminal_talk::now();
    match event["hook_event_name"].as_str() {
        Some("UserPromptSubmit") => { h.prompt = event["prompt"].as_str().unwrap_or("").chars().take(TEXT).collect();h.prompt_id=event["prompt_id"].as_str().unwrap_or("").into(); h.submitted = now; h.stopped = 0; h.busy = true; }
        Some("Stop") => {
            if h.prompt_id.is_empty()||event["prompt_id"].as_str()!=Some(&h.prompt_id){return Ok(());}
            h.stopped = now; h.busy = ["background_tasks", "session_crons"].iter().any(|k| event[k].as_array().is_some_and(|a| !a.is_empty()));
        }
        Some("PostToolUse") => { h.stopped = 0; h.busy = true; }
        _ => return Ok(())
    }
    let result=settings::write_recovery(&dir.join("task-hook"), &serde_json::to_string(&h).map_err(|e| e.to_string())?);
    if result.is_ok() && event["hook_event_name"]=="Stop" && h.stopped>0 && !h.busy {crate::prompt_undo::seal_hook(path,&h.conversation,&h.prompt_id);}result
}

pub fn sessions(base: &Path, workspace: &Path, enabled: bool) -> Vec<Session> {
    read_sessions_inner(base,workspace,enabled,true)
}
/// Worker reads never re-enable capture after the user's Off/Stop action.
pub fn read_sessions(base:&Path,workspace:&Path)->Vec<Session>{read_sessions_inner(base,workspace,true,false)}
fn read_sessions_inner(base: &Path, workspace: &Path, enabled: bool, change_flags:bool) -> Vec<Session> {
    let mut result = vec![];
    let Ok(entries) = fs::read_dir(base) else { return result };
    for entry in entries.flatten().take(1024) {
        let Some(id) = entry.file_name().to_str().and_then(|n| n.parse::<u64>().ok()) else { continue };
        if !bridge::running(base,id) { continue; }
        let Some(config) = bridge::config(base, id).filter(|c| crate::workspace::same_place(&c.workspace,workspace) || c.folder.as_deref().is_some_and(|p|crate::workspace::same_place(p,workspace))) else { continue };
        let conversation = bridge::conversation(base, id).unwrap_or_default();
        let cap = Capability { session_id: id, account_id: config.account.clone().unwrap_or_default(), provider: config.provider.clone(), runtime: if cfg!(windows) { "native" } else { "wsl" }.into(), mode: "none".into(), reason: if enabled { "No supported owned transcript" } else { "Capture is off until project opt-in" }.into(), evidence: String::new() };
        let mut s = Session { activity:Some(String::new()),version:String::new(),config, conversation, length: 0, turns: vec![], capability: cap };
        let dir = bridge::session_dir(base, id);
        if !enabled { if change_flags && !dir.join("undo-enabled").exists() {let _ = fs::remove_file(dir.join("task-capture-enabled")); let _=settings::write_recovery(&dir.join("task-hook"),"");} result.push(s); continue; }
        let managed_copy=s.config.folder.as_deref().filter(|p|*p!=s.config.workspace).and_then(|p|crate::workspace::Workspace::open(s.config.workspace.to_str()?).ok().and_then(|ws|crate::copies::name_for_folder(base.parent()?,&ws,p)));
        if !same_scope(&s.config, workspace) && managed_copy.is_none() || s.config.work.as_deref().is_some_and(|p|!p.is_empty()&&p!=".") {
            s.capability.reason = "This AI works in a separate copy or project folder; automatic Challenge needs consent and a revision for that exact scope".into();
            if change_flags { let _ = fs::remove_file(dir.join("task-capture-enabled")); }
            result.push(s); continue;
        }
        if managed_copy.is_some(){s.config.folder=s.config.folder.as_deref().and_then(|p|fs::canonicalize(p).ok());}
        if change_flags {let _ = fs::write(dir.join("task-capture-enabled"), b"1");}
        else if !dir.join("task-capture-enabled").exists(){result.push(s);continue;}
        let path = match s.config.provider.as_str() {
            "codex" => s.config.home.as_deref().and_then(|h| crate::terminal_usage::log(h, &s.conversation)),
            "claude"|"grok" => bridge::transcript(base, id),
            _ => None,
        };
        if let Some(path) = path {
            if let Ok(log) = crate::task_log::read(&path,&s.config.provider) {
                s.length=log.length;s.version=log.version;s.turns=log.turns;
                if s.config.provider=="grok"{s.turns.retain(|t|!s.conversation.is_empty()&&t.prompt_id==s.conversation);}
                {
                    if !s.turns.is_empty() { s.capability.mode = "ask".into(); s.capability.reason = "Completion not confirmed".into(); }
                    if s.config.provider == "claude" {
                        let h: Option<Hook> = settings::read_recovery(&dir.join("task-hook")).ok().and_then(|r| serde_json::from_str(&r.text).ok());
                        if let (Some(h), Some(t)) = (h, s.turns.last_mut()) {
                            if h.conversation == s.conversation && !h.prompt_id.is_empty() && h.prompt_id==t.prompt_id && !h.busy && h.stopped > 0 && h.stopped >= h.submitted && crate::terminal_talk::now().saturating_sub(h.stopped) >= 2 && (h.prompt.trim() == t.request.trim() || t.peer_text.iter().any(|p|p.trim()==h.prompt.trim())) && !t.claims.is_empty() {
                                t.finished = true; t.evidence = "claude/Stop + matching UserPromptSubmit + end_turn".into();
                            }
                        }
                    }
                    if s.turns.last().is_some_and(|t| t.finished && t.complete) { s.capability.mode = "automatic".into(); s.capability.reason = "Matching request and public completion record".into(); s.capability.evidence = s.turns.last().unwrap().evidence.clone(); }
                }
            }
        }
        if s.config.provider=="grok"{
            if let Some(h)=settings::read_recovery(&dir.join("task-hook")).ok().and_then(|r|serde_json::from_str::<Hook>(&r.text).ok()){
                if let Some(mut turn)=grok_turn(&h,&s.conversation,cfg!(windows),crate::terminal_talk::now()){
                    if crate::terminal_talk::task_input(&s.config).unwrap_or(0)!=h.input{turn.finished=false;}
                    s.capability.mode=if turn.finished{"automatic"}else{"ask"}.into();s.capability.reason=if turn.finished{"Grok finished this request."}else{"Grok may still be working. Test anyway?"}.into();s.capability.evidence=turn.evidence.clone();s.turns=vec![turn];
                }else{s.turns.clear();s.capability.mode="ask".into();s.capability.reason="Grok may still be working. Test anyway?".into();}
            }
        }
        let opened=fs::metadata(dir.join("session.json")).ok().and_then(|m|m.modified().ok()).and_then(|t|t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0,|d|d.as_secs());
        let input=crate::terminal_talk::task_input(&s.config).unwrap_or(0);
        if pending_input(format!("{}:{}",dir.display(),s.conversation),input,s.turns.last().map_or("",|t|t.id.as_str())){
            if let Some(t)=s.turns.last_mut(){t.finished=false;}
            s.capability.mode="ask".into();s.capability.reason="Completion not confirmed".into();
        }
        let latest=s.turns.last().filter(|t|t.source_at==0||t.source_at>=opened);
        s.activity=Some(if input>0||latest.is_some(){format!("{input}:{}",latest.map_or("",|t|t.id.as_str()))}else{String::new()});
        if s.config.provider=="grok" && activity(&s).is_some()&&!s.turns.last().is_some_and(|t|t.finished){s.capability.mode="ask".into();s.capability.reason="Grok may still be working. Test anyway?".into();}
        s.version.push_str(&format!(":{}:{}:{}",input,s.turns.last().is_some_and(|t|t.finished),s.turns.last().is_some_and(|t|t.complete)));
        result.push(s);
    }
    result
}

pub fn activity(s:&Session)->Option<String>{
    let value=s.activity.clone().unwrap_or_else(||s.turns.last().map(|t|t.id.clone()).unwrap_or_default());
    (!value.is_empty()).then_some(value)
}
pub(crate) fn same_scope(config:&bridge::Config,workspace:&Path)->bool {
    config.folder.as_deref().is_none_or(|p| p==workspace) && config.work.as_deref().is_none_or(|p|p.is_empty()||p==".")
}
pub(crate) fn scope_root(config:&bridge::Config)->&Path{config.folder.as_deref().unwrap_or(&config.workspace)}

#[cfg(test)]
mod tests {
    use super::*; use serde_json::json;
    #[test]fn task_grok_measured_native_stop_is_bound_and_consumed_once(){
        let fixture:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-capture/grok-native.json")).unwrap();let events=fixture["events"].as_array().unwrap();
        let dir=std::env::temp_dir().join(format!("tx-grok-capture-{}",bridge::new_uuid().unwrap()));fs::create_dir_all(&dir).unwrap();let path=dir.join("session.json");fs::write(&path,json!({"workspace":dir,"session":101,"peers":[],"provider":"grok"}).to_string()).unwrap();fs::write(dir.join("task-capture-enabled"),"1").unwrap();
        for e in &events[..3]{hook(&path,e).unwrap();}
        let first:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();assert_eq!(first.prompt_id,events[0]["promptId"].as_str().unwrap());assert!(first.stopped>0&&!first.busy);
        for e in &events[3..]{hook(&path,e).unwrap();}hook(&path,&events[2]).unwrap();let after:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();assert_eq!(after.stopped,first.stopped);assert_eq!(after.prompt_id,first.prompt_id);
        let mut next=events[0].clone();next["promptId"]=json!("33333333-3333-4333-8333-333333333333");next["timestamp"]=json!("2026-12-31T11:30:00+00:00");hook(&path,&next).unwrap();hook(&path,&events[2]).unwrap();let pending:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();assert_eq!(pending.stopped,0);assert!(pending.busy);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]fn task_grok_native_capability_and_unmeasured_states(){
        let fixture:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-capture/grok-native.json")).unwrap();let events=fixture["events"].as_array().unwrap();let conversation=events[0]["session_id"].as_str().unwrap();let mut h=Hook::default();
        assert!(!grok_event(&mut h,&events[2],conversation,100));assert!(grok_turn(&h,conversation,true,200).is_none());
        assert!(grok_event(&mut h,&events[0],conversation,100));assert!(!grok_turn(&h,conversation,true,200).unwrap().finished); // Open/waiting without a stop.
        assert!(grok_event(&mut h,&events[2],conversation,105));let complete=grok_turn(&h,conversation,true,108).unwrap();assert!(complete.finished);assert_eq!(complete.claims,"pong");assert_eq!(complete.request,events[0]["prompt"].as_str().unwrap());assert!(!grok_turn(&h,conversation,false,108).unwrap().finished);assert!(!grok_turn(&h,conversation,true,106).unwrap().finished);
        for change in [json!({"reason":"interrupted"}),json!({"tx_continues":true}),json!({"stopHookActive":true}),json!({"backgroundTasks":[{}]}),json!({"lastAssistantMessage":"Which file should I use?"})]{
            let mut state=Hook::default();grok_event(&mut state,&events[0],conversation,100);let mut stop=events[2].clone();for (key,value) in change.as_object().unwrap(){stop[key]=value.clone();}grok_event(&mut state,&stop,conversation,105);assert!(!grok_turn(&state,conversation,true,108).unwrap().finished);
        }
        let mut state=Hook::default();grok_event(&mut state,&events[0],conversation,100);let mut waiting=events[1].clone();waiting["hook_event_name"]=json!("Notification");grok_event(&mut state,&waiting,conversation,103);grok_event(&mut state,&events[2],conversation,105);assert!(!grok_turn(&state,conversation,true,108).unwrap().finished);
        let mut stale=events[2].clone();stale["sessionId"]=json!("44444444-4444-4444-8444-444444444444");let mut state=Hook::default();grok_event(&mut state,&events[0],conversation,100);assert!(!grok_event(&mut state,&stale,conversation,105));assert!(!grok_turn(&state,conversation,true,108).unwrap().finished);
    }
    #[test]fn task_grok_fixture_through_session_capture_respects_runtime(){
        let fixture:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-capture/grok-native.json")).unwrap();let events=fixture["events"].as_array().unwrap();let base=std::env::temp_dir().join(format!("tx-grok-session-{}",bridge::new_uuid().unwrap()));let workspace=base.join("project");fs::create_dir_all(&workspace).unwrap();let id=92_000_000+u64::from(std::process::id());bridge::own_for_test(id);let dir=bridge::session_dir(&base,id);fs::create_dir_all(&dir).unwrap();let path=dir.join("session.json");fs::write(&path,json!({"workspace":workspace,"session":id,"peers":[],"provider":"grok"}).to_string()).unwrap();fs::write(dir.join("task-capture-enabled"),"1").unwrap();let conversation=events[0]["session_id"].as_str().unwrap();bridge::remember(&dir,conversation);
        for e in events{hook(&path,e).unwrap();}let mut h:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();h.submitted-=3;h.stopped-=3;settings::write_recovery(&dir.join("task-hook"),&serde_json::to_string(&h).unwrap()).unwrap();
        let captured=read_sessions(&base,&workspace);assert_eq!(captured[0].turns.len(),1);assert_eq!(captured[0].capability.mode,if cfg!(windows){"automatic"}else{"ask"});assert_eq!(captured[0].turns[0].finished,cfg!(windows));let again=read_sessions(&base,&workspace);assert_eq!(again[0].turns[0].id,captured[0].turns[0].id);
        let mut next=events[0].clone();next["promptId"]=json!("33333333-3333-4333-8333-333333333333");next["timestamp"]=json!("2027-01-01T00:00:00+00:00");hook(&path,&next).unwrap();hook(&path,&events[2]).unwrap();assert_eq!(read_sessions(&base,&workspace)[0].capability.mode,"ask");bridge::release(id);fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_new_input_cannot_reuse_an_older_completed_turn(){
        let key=bridge::new_uuid().unwrap();assert!(!pending_input(key.clone(),0,"old"));assert!(pending_input(key.clone(),1,"old"));assert!(pending_input(key.clone(),1,"old"));assert!(!pending_input(key,1,"new"));
    }
    #[test]fn task_grok_prompt_is_captured_without_inventing_completion(){
        let turns=parse(&lines(&[json!({"prompt":"Keep greeting","session_id":"g1","timestamp":1798675200,"is_bash":false})]),"grok",0);
        assert_eq!(turns[0].request,"Keep greeting");assert_eq!(turns[0].prompt_id,"g1");assert!(!turns[0].finished);assert!(turns[0].complete);
    }
    #[test] fn task_capture_never_uses_parent_revision_for_separate_copy() {
        let mut c:bridge::Config=serde_json::from_value(json!({"workspace":"/project","session":1,"peers":[]})).unwrap();
        assert!(same_scope(&c,Path::new("/project")));
        c.folder=Some("/project-copy".into());assert!(!same_scope(&c,Path::new("/project")));
        c.folder=None;c.work=Some("nested".into());assert!(!same_scope(&c,Path::new("/project")));
    }
    fn lines(v: &[Value]) -> Vec<u8> { v.iter().map(|v| format!("{v}\n")).collect::<String>().into_bytes() }
    fn start(id: &str) -> Value { json!({"type":"event_msg","payload":{"type":"task_started","turn_id":id}}) }
    fn end(id: &str) -> Value { json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":id}}) }
    fn user(text: &str) -> Value { json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}}) }
    #[test] fn only_matching_completion_finishes_a_request() {
        let t = parse(&lines(&[start("a"), user("Persist the greeting"), end("b")]), "codex", 0); assert!(!t[0].finished);
        let t = parse(&lines(&[start("a"), user("Persist the greeting"), end("a"), end("a")]), "codex", 0); assert_eq!(t.len(), 1); assert!(t[0].finished);
    }
    #[test] fn task_peer_turn_keeps_completion_but_never_becomes_user_request(){
        let t=parse(&lines(&[start("a"),user("[TX] Message from lead: persist the greeting"),end("a")]),"codex",0);
        assert_eq!(t.len(),1);assert!(t[0].finished);assert!(t[0].request.is_empty());assert_eq!(t[0].peer_text.len(),1);
        let t=parse(&lines(&[start("a"),user("Keep a greeting"),user("[TX] Review this"),end("a")]),"codex",0);
        assert_eq!(t[0].request,"Keep a greeting");assert_eq!(t[0].peer_text.len(),1);
    }
    #[test] fn interruption_and_partial_records_are_not_completion() {
        let mut data = lines(&[start("a"), user("Persist it"), json!({"type":"event_msg","payload":{"type":"turn_aborted"}})]);
        data.extend(end("a").to_string().as_bytes()); let t = parse(&data, "codex", 0); assert!(!t[0].finished && !t[0].complete);
    }
    #[test] fn ignores_reasoning_and_environment_messages() {
        let t = parse(&lines(&[start("a"), user("# AGENTS.md instructions for /fixture"), user("Show greeting"), json!({"type":"response_item","payload":{"type":"reasoning","text":"PRIVATE"}}), end("a")]), "codex", 0);
        assert_eq!(t[0].request, "Show greeting"); assert!(!serde_json::to_string(&t).unwrap().contains("PRIVATE"));
    }
    #[test] fn claude_end_turn_alone_is_not_automatic() {
        let t = parse(&lines(&[json!({"type":"user","uuid":"u","message":{"content":"Show greeting"}}), json!({"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"Done"},{"type":"thinking","thinking":"PRIVATE"}]}})]), "claude", 0);
        assert_eq!(t[0].claims, "Done"); assert!(!t[0].finished);
    }
    #[test] fn stale_stop_hook_cannot_finish_the_next_prompt() {
        let dir=std::env::temp_dir().join(format!("tx-hook-test-{}",bridge::new_uuid().unwrap()));fs::create_dir_all(&dir).unwrap();let path=dir.join("session.json");
        fs::write(&path,json!({"workspace":"/fixture","session":101,"peers":[],"provider":"claude"}).to_string()).unwrap();fs::write(dir.join("task-capture-enabled"),"1").unwrap();
        let session="01a2bb0d-425b-7ef2-91ad-1889f85deec8";
        hook(&path,&json!({"hook_event_name":"UserPromptSubmit","session_id":session,"prompt_id":"new","prompt":"Persist it"})).unwrap();
        hook(&path,&json!({"hook_event_name":"Stop","session_id":session,"prompt_id":"old"})).unwrap();
        let h:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();assert_eq!(h.stopped,0);assert!(h.busy);
        hook(&path,&json!({"hook_event_name":"Stop","session_id":session,"prompt_id":"new","background_tasks":[],"session_crons":[]})).unwrap();
        let h:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();assert!(h.stopped>0&&!h.busy);fs::remove_dir_all(dir).unwrap();
    }
    #[test] fn task_native_claude_hook_fixture_reaches_automatic_and_new_work_clears_it(){
        let fixture:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-capture/claude-native.json")).unwrap();
        let base=std::env::temp_dir().join(format!("tx-native-hook-{}",bridge::new_uuid().unwrap()));let workspace=base.join("project");fs::create_dir_all(&workspace).unwrap();
        let id=90_000_000+u64::from(std::process::id());bridge::own_for_test(id);let dir=bridge::session_dir(&base,id);fs::create_dir_all(&dir).unwrap();
        let path=dir.join("session.json");fs::write(&path,json!({"workspace":workspace,"session":id,"peers":[],"provider":"claude"}).to_string()).unwrap();
        let transcript=dir.join("synthetic.jsonl");fs::write(&transcript,lines(fixture["records"].as_array().unwrap())).unwrap();
        let conversation=fixture["events"][0]["session_id"].as_str().unwrap();bridge::remember_file(&dir,conversation,&transcript);fs::write(dir.join("task-capture-enabled"),"1").unwrap();
        for event in fixture["events"].as_array().unwrap(){hook(&path,event).unwrap();}
        let mut saved:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();saved.submitted-=3;saved.stopped-=3;
        settings::write_recovery(&dir.join("task-hook"),&serde_json::to_string(&saved).unwrap()).unwrap();
        let captured=read_sessions(&base,&workspace);assert_eq!(captured.len(),1);assert_eq!(captured[0].capability.mode,"automatic");assert!(captured[0].turns[0].finished);assert_eq!(captured[0].turns[0].claims,"TX_HOOK_OK");
        hook(&path,&json!({"hook_event_name":"PostToolUse","session_id":conversation})).unwrap();assert_ne!(read_sessions(&base,&workspace)[0].capability.mode,"automatic");
        bridge::release(id);fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_managed_copy_uses_its_own_folder_and_nested_scope_stays_none(){
        let fixture:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-capture/claude-native.json")).unwrap();
        let base=std::env::temp_dir().join(format!("tx-copy-capture-{}",bridge::new_uuid().unwrap()));let root=base.join("project");fs::create_dir_all(&root).unwrap();fs::write(root.join("value.txt"),"right").unwrap();
        let git=|args:&[&str]|assert!(std::process::Command::new("git").args(args).current_dir(&root).status().unwrap().success());
        git(&["init","-q"]);git(&["add","value.txt"]);git(&["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-qm","fixture"]);
        let ws=crate::workspace::Workspace::open(root.to_str().unwrap()).unwrap();let name=crate::copies::create(&base,&ws,"capture","").unwrap();let copy=crate::copies::folder(&base,&ws,&name).unwrap();
        let sessions=base.join("terminal-sessions");let id=91_000_000+u64::from(std::process::id());bridge::own_for_test(id);let dir=bridge::session_dir(&sessions,id);fs::create_dir_all(&dir).unwrap();let path=dir.join("session.json");
        let mut config=json!({"workspace":ws.root(),"folder":copy,"session":id,"peers":[],"provider":"claude"});fs::write(&path,config.to_string()).unwrap();
        let transcript=dir.join("synthetic.jsonl");fs::write(&transcript,lines(fixture["records"].as_array().unwrap())).unwrap();bridge::remember_file(&dir,fixture["events"][0]["session_id"].as_str().unwrap(),&transcript);fs::write(dir.join("task-capture-enabled"),"1").unwrap();
        for event in fixture["events"].as_array().unwrap(){hook(&path,event).unwrap();}let mut saved:Hook=serde_json::from_str(&settings::read_recovery(&dir.join("task-hook")).unwrap().text).unwrap();saved.submitted-=3;saved.stopped-=3;settings::write_recovery(&dir.join("task-hook"),&serde_json::to_string(&saved).unwrap()).unwrap();
        let captured=read_sessions(&sessions,ws.root());assert_eq!(captured[0].capability.mode,"automatic");assert_eq!(scope_root(&captured[0].config),copy);assert_eq!(read_sessions(&sessions,&copy).len(),1);
        config["work"]=json!("nested");fs::write(&path,config.to_string()).unwrap();assert_eq!(read_sessions(&sessions,ws.root())[0].capability.mode,"none");bridge::release(id);fs::remove_dir_all(base).unwrap();
    }
    #[test] fn tx_repair_wrapper_is_internal_not_a_new_user_task() {
        let t=parse(&lines(&[start("a"),user("[TX] Notice from TX itself:\n[TX Challenge task-1 round 0] Fix the greeting"),end("a")]),"codex",0);
        assert!(t[0].internal&&t[0].finished);
    }
}

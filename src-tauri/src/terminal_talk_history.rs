//! Durable display-only history. Never used as a delivery queue.
use super::{error, now, Room};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::{self, OpenOptions}, io::{Read, Write}, path::{Path, PathBuf}};
const AGE: u64 = 30 * 24 * 3600;
const COUNT: usize = 2000;
const BYTES: usize = 8 * 1024 * 1024;

#[derive(Default, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct HistoryRequest {
    pub project: Option<PathBuf>,
    pub after: Option<String>,
    pub delete: Option<String>,
    #[serde(default)] pub delete_all: bool,
    pub summary: Option<Summary>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Summary { pub exchange: String, pub text: String, pub source: String }
#[derive(Default, Serialize, Deserialize)]
struct Archive {
    version: u8,
    messages: Vec<Value>,
    // Last observed ID, last observed time. Missing messages below this ID stay deleted.
    seen: BTreeMap<String, (u64, u64)>,
    summaries: BTreeMap<String, Summary>,
    #[serde(default)] revisions: BTreeMap<String,u64>,
}
fn directory(base: &Path, project: &Path) -> PathBuf {
    let key = format!("{:x}", Sha256::digest(dunce::simplified(project).to_string_lossy().as_bytes()));
    base.join("talk-history").join(key)
}
fn store<T>(base: &Path, project: &Path, action: impl FnOnce(&mut Archive)->Result<T,String>) -> Result<T,String> {
    let dir = directory(base, project);
    store_dir(&dir, action)
}
fn store_dir<T>(dir: &Path, action: impl FnOnce(&mut Archive)->Result<T,String>) -> Result<T,String> {
    store_inner(dir,None,action)
}
fn store_inner<T>(dir: &Path, reset: Option<Archive>, action: impl FnOnce(&mut Archive)->Result<T,String>) -> Result<T,String> {
    fs::create_dir_all(dir).map_err(error)?;
    #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(error)?; }
    let lock = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(dir.join("lock")).map_err(error)?;
    let start=std::time::Instant::now();
    while fs2::FileExt::try_lock_exclusive(&lock).is_err() {
        if start.elapsed()>=std::time::Duration::from_millis(50) {return Err("Conversation history is busy. Try again shortly.".into());}
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    let target = dir.join("history.json");
    let before = match fs::File::open(&target) {
        Ok(f) => { let mut b = vec![]; f.take((BYTES+1) as u64).read_to_end(&mut b).map_err(error)?; if b.len()>BYTES && reset.is_none() { return Err("Conversation history exceeds its size limit.".into()); } b },
        Err(e) if e.kind()==std::io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(error(e)),
    };
    let parsed=if before.is_empty(){Ok(Archive{version:1,..Default::default()})}else{serde_json::from_slice::<Archive>(&before)};
    let mut a=match parsed {Ok(a) if a.version==1=>a,_=>reset.ok_or("Conversation history is unreadable or from a newer TX. Delete all can remove it.")?};
    trim(&mut a);
    let result = action(&mut a)?;
    trim(&mut a);
    let mut after = serde_json::to_vec(&a).map_err(error)?;
    while after.len()>BYTES && !a.messages.is_empty() {
        a.messages.drain(..(a.messages.len()/10).max(1));
        trim(&mut a);
        after = serde_json::to_vec(&a).map_err(error)?;
    }
    if after.len()>BYTES { return Err("Conversation metadata exceeds its size limit.".into()); }
    if after != before { atomic(&dir, &target, &after)?; }
    Ok(result)
}
fn trim(a: &mut Archive) {
    let cutoff = now().saturating_sub(AGE);
    a.messages.retain(|m| m["at"].as_u64().unwrap_or(0)>=cutoff);
    a.messages.sort_by_key(|m| (m["at"].as_u64().unwrap_or(0),m["room"].as_str().unwrap_or("").to_owned(),m["id"].as_u64().unwrap_or(0)));
    if a.messages.len()>COUNT { a.messages.drain(..a.messages.len()-COUNT); }
    a.seen.retain(|_,(_,at)| *at>=cutoff);
    a.revisions.retain(|key,_|a.seen.contains_key(key));
    a.summaries.retain(|key,_| a.messages.iter().any(|m| m["exchangeKey"]==*key));
}
fn atomic(dir: &Path, target: &Path, bytes: &[u8]) -> Result<(),String> {
    // The archive lock makes this single staging filename safe across processes.
    let temp = dir.join("history.tmp");
    let mut opts = OpenOptions::new(); opts.create(true).truncate(true).write(true);
    #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; opts.mode(0o600); }
    let mut file = opts.open(&temp).map_err(error)?;
    file.write_all(bytes).and_then(|_|file.sync_all()).map_err(error)?;
    drop(file);
    #[cfg(not(windows))] fs::rename(&temp,target).map_err(error)?;
    #[cfg(windows)] {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MoveFileExW,MOVEFILE_REPLACE_EXISTING,MOVEFILE_WRITE_THROUGH};
        let from:Vec<u16>=temp.as_os_str().encode_wide().chain(Some(0)).collect();
        let to:Vec<u16>=target.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(from.as_ptr(),to.as_ptr(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH) }==0 {return Err(error(std::io::Error::last_os_error()));}
    }
    #[cfg(unix)] fs::File::open(dir).and_then(|f|f.sync_all()).map_err(error)?;
    Ok(())
}
pub(super) fn capture(path: &Path, room: &Room) -> Result<(),String> {
    if room.workspace.as_os_str().is_empty() || room.messages.is_empty() {return Ok(());}
    let base=path.parent().and_then(Path::parent).ok_or("Invalid room location.")?;
    let room_name=path.file_name().ok_or("Invalid room name.")?.to_string_lossy().to_string();
    let source=if room.history_generation.is_empty(){room_name.clone()}else{format!("{room_name}-{}",room.history_generation)};
    let token=format!("{}:{}",room.history_generation,room.history_rev);
    let marker=path.join("history-captured");
    if room.history_rev>0 && fs::read_to_string(&marker).ok().as_deref()==Some(token.as_str()) {return Ok(());}
    store(base,&room.workspace,|a| {
        if room.history_rev>0 && a.revisions.get(&source).is_some_and(|rev|*rev>=room.history_rev) {return Ok(());}
        let previous=a.seen.get(&source).map_or(0,|x|x.0);
        let view=super::view(room);
        for m in view["messages"].as_array().into_iter().flatten() {
            let id=m["id"].as_u64().unwrap_or(0);
            if m["at"].as_u64().unwrap_or(0)<now().saturating_sub(AGE) {continue;}
            let key=format!("{source}:{id}");
            let at=a.messages.iter().position(|x|x["key"]==key);
            if at.is_none() && id<=previous {continue;}
            let mut entry=m.clone();
            entry["key"]=json!(key); entry["room"]=json!(room_name);entry["source"]=json!(source);
            let exchange_key=a.messages.iter().find(|old|old["source"]==source && old["exchange"]==m["exchange"]).and_then(|old|old["exchangeKey"].as_str()).map(str::to_owned)
                .unwrap_or_else(||format!("{source}:{}:{id}",m["exchange"]));
            entry["exchangeKey"]=json!(exchange_key);
            if let Some(original)=room.messages.iter().find(|row|row.id==id) {
                entry["fromId"]=json!(format!("{source}:{}",original.from));
                entry["toId"]=json!(format!("{source}:{}",original.to));
            }
            if m["note"].as_str().is_some_and(|note|note.contains("may still arrive")) {entry["state"]=json!("unconfirmed");}
            // No terminal action is permitted from an archive row.
            entry.as_object_mut().unwrap().remove("session");
            if let Some(i)=at {a.messages[i]=entry;} else {a.messages.push(entry);}
        }
        // A room's clock advances even if the visible message log has been trimmed.
        let at=room.messages.iter().map(|m|m.at).max().unwrap_or_else(now);
        a.seen.insert(source.clone(),(previous.max(room.next),at));
        a.revisions.insert(source,room.history_rev);
        Ok(())
    })?;
    if room.history_rev>0 {let _=fs::write(marker,token);}
    Ok(())
}
pub fn history(base:&Path,project:&Path,given:HistoryRequest)->Result<Value,String> {
    let project=dunce::canonicalize(project).map_err(error)?;
    if let Some(expected)=&given.project {
        if dunce::canonicalize(expected).map_err(error)? != project {return Err("The project changed. Reopen Conversations.".into());}
    }
    let reset=if given.delete_all {Some(recovery_marks(base,&project)?)}else{None};
    store_inner(&directory(base,&project),reset,|a| {
        if given.delete_all {a.messages.clear();a.summaries.clear();}
        if let Some(key)=given.delete {
            a.messages.retain(|m|m["exchangeKey"]!=key);
            a.summaries.remove(&key);
        }
        if let Some(mut s)=given.summary {
            if !a.messages.iter().any(|m|m["exchangeKey"]==s.exchange) {return Err("That exchange is no longer saved.".into());}
            s.text=s.text.chars().take(2000).collect();s.source=s.source.chars().filter(|c|!c.is_control()).take(80).collect();
            a.summaries.insert(s.exchange.clone(),s);
        }
        let mut messages=a.messages.clone();
        let mut live=BTreeMap::new();
        for m in &mut messages {
            let room=m["room"].as_str().unwrap_or("").to_owned();
            let source=m["source"].as_str().unwrap_or(&room).to_owned();
            let alive=*live.entry(source.clone()).or_insert_with(||{
                let path=base.join("rooms").join(&room);
                let generation=read_room(&path).map(|r|r.history_generation).unwrap_or_default();
                let current=if generation.is_empty(){room.clone()}else{format!("{room}-{generation}")};
                current==source && OpenOptions::new().read(true).write(true).open(path.join("owner"))
                    .is_ok_and(|f|fs2::FileExt::try_lock_exclusive(&f).is_err())
            });
            if !alive && matches!(m["state"].as_str(),Some("waiting"|"sending")) {
                m["state"]=json!("unconfirmed");m["needsUser"]=json!(false);
                m["note"]=json!("Window ended; delivery was not confirmed.");
            }
        }
        let mut result=json!({"messages":messages,"summaries":a.summaries.values().collect::<Vec<_>>(),"retentionDays":30});
        let revision=format!("{:x}",Sha256::digest(serde_json::to_vec(&result).map_err(error)?));
        if given.after.as_deref()==Some(&revision) {return Ok(json!({"unchanged":true,"rev":revision}));}
        result["rev"]=json!(revision);Ok(result)
    })
}

fn read_room(path:&Path)->Option<Room> {
    let file=fs::File::open(path.join("room.json")).ok()?;
    let mut bytes=vec![];file.take((BYTES+1) as u64).read_to_end(&mut bytes).ok()?;
    if bytes.len()>BYTES {return None;}serde_json::from_slice(&bytes).ok()
}
// Explicit Delete all may discard a damaged archive, but first remembers every room's
// high-water mark so its delivery copy cannot resurrect the deleted history.
fn recovery_marks(base:&Path,project:&Path)->Result<Archive,String> {
    let mut a=Archive{version:1,..Default::default()};
    let Ok(entries)=fs::read_dir(base.join("rooms"))else{return Ok(a)};
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind|kind.is_dir()){continue;}
        let path=entry.path();let lock=OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path.join("lock")).map_err(error)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_|"A message is changing. Try Delete all again.")?;
        let Some(room)=read_room(&path)else{continue;};
        if dunce::simplified(&room.workspace)!=dunce::simplified(project){continue;}
        let name=entry.file_name().to_string_lossy().to_string();let source=if room.history_generation.is_empty(){name}else{format!("{name}-{}",room.history_generation)};
        a.seen.insert(source.clone(),(room.next,now()));a.revisions.insert(source,room.history_rev);
    }
    Ok(a)
}
pub(super) fn expired_file(path:&Path)->bool {
    fs::metadata(path).and_then(|m|m.modified()).ok().and_then(|t|t.elapsed().ok()).is_some_and(|age|age.as_secs()>AGE)
}

/// Startup cleanup includes projects that are no longer opened. No delivery lock is held.
pub fn sweep(base:&Path) {
    let Ok(entries)=fs::read_dir(base.join("talk-history")) else {return};
    for entry in entries.flatten() {
        if entry.file_type().is_ok_and(|kind|kind.is_dir()) {
            if store_dir(&entry.path(),|_|Ok(())).is_err() {
                let path=entry.path();let file=path.join("history.json");
                if expired_file(&file) {
                    if let Ok(lock)=OpenOptions::new().read(true).write(true).open(path.join("lock")) {
                        if fs2::FileExt::try_lock_exclusive(&lock).is_ok() && expired_file(&file) {let _=fs::remove_file(file);}
                    }
                }
            }
        }
    }
}

/// Called only after the user inspected the exact Markdown preview and clicked Save.
/// The path is chosen by the native dialog, never supplied by message text or an AI.
#[cfg(feature="desktop")]
pub async fn export_markdown(app: tauri::AppHandle, text: String) -> Result<bool,String> {
    if text.len()>16*1024*1024 {return Err("This export is too large.".into());}
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let Some(chosen)=app.dialog().file().set_title("Save AI conversation")
            .set_file_name("ai-conversation.md").add_filter("Markdown",&["md"]).blocking_save_file() else {return Ok(false)};
        let path=chosen.into_path().map_err(error)?;
        // The save dialog confirms overwriting. Text is data, never an executable export.
        if path.extension().and_then(|e|e.to_str()).is_none_or(|e|!e.eq_ignore_ascii_case("md")) {
            return Err("Choose a Markdown (.md) filename.".into());
        }
        fs::write(path,text.as_bytes()).map_err(error)?;
        Ok(true)
    }).await.map_err(error)?
}

#[cfg(test)]
mod tests {
 use super::*;
 use crate::terminal_talk::{Message,State};
 struct Fixture {root:PathBuf,base:PathBuf,project:PathBuf}
 impl Fixture {
  fn new()->Self {let root=std::env::temp_dir().join(format!("tx-talk-history-{}",crate::terminal_bridge::new_uuid().unwrap()));let base=root.join("data");let project=root.join("project");fs::create_dir_all(&project).unwrap();Self{root,base,project:dunce::canonicalize(project).unwrap()}}
  fn room(&self,name:&str)->(PathBuf,fs::File,Room) {let (path,owner)=crate::terminal_talk::create(&self.base,name).unwrap();(path,owner,Room{workspace:self.project.clone(),..Default::default()})}
  fn read(&self)->Value {history(&self.base,&self.project,HistoryRequest::default()).unwrap()}
 }
 impl Drop for Fixture{fn drop(&mut self){let _=fs::remove_dir_all(&self.root);}}
 fn add(room:&mut Room,text:&str) {room.next+=1;room.messages.push(Message{id:room.next,exchange:1,number:room.next as u32,from:1,from_name:"Claude".into(),to:2,to_name:"Codex".into(),text:text.into(),at:now(),state:State::Waiting,note:String::new(),was_lead:false,input:0,go_on:false,keep:false,taken:0,held:false,delivered_at:0,read_at:0,answered_at:0,ended_at:0,key:String::new(),requeued:false});}
 #[test] fn restart_preserves_text_without_replaying_pending_delivery() {
  let f=Fixture::new();let (path,owner,mut room)=f.room("first");add(&mut room,"private words");capture(&path,&room).unwrap();
  assert_eq!(f.read()["messages"][0]["state"],"waiting");
  drop(owner);let (_new,_owner,_room)=f.room("restart");
  let saved=f.read();assert_eq!(saved["messages"][0]["text"],"private words");assert_eq!(saved["messages"][0]["state"],"unconfirmed");assert!(saved["messages"][0].get("session").is_none());
 }
 fn retry_capture(path:&Path,room:&Room) {
  let start=std::time::Instant::now();loop {match capture(path,room) {Ok(())=>return,Err(e)=>{assert!(start.elapsed()<std::time::Duration::from_secs(30),"{e}");std::thread::sleep(std::time::Duration::from_millis(2));}}}
 }
 #[test] fn concurrent_windows_do_not_lose_or_collide_messages() {
  let f=Fixture::new();let (p1,_o1,mut r1)=f.room("one");let(p2,_o2,mut r2)=f.room("two");
  let a=std::thread::spawn(move||for _ in 0..40 {add(&mut r1,"one");retry_capture(&p1,&r1);});
  let b=std::thread::spawn(move||for _ in 0..40 {add(&mut r2,"two");retry_capture(&p2,&r2);});
  a.join().unwrap();b.join().unwrap();let rows=f.read()["messages"].as_array().unwrap().clone();assert_eq!(rows.len(),80);
  let keys:std::collections::BTreeSet<_>=rows.iter().map(|m|m["key"].as_str().unwrap()).collect();assert_eq!(keys.len(),80);
 }
 #[test] fn delete_and_delete_all_do_not_resurrect_on_room_updates() {
  let f=Fixture::new();let(path,_owner,mut room)=f.room("delete");add(&mut room,"erase me");capture(&path,&room).unwrap();
  history(&f.base,&f.project,HistoryRequest{delete:Some("delete:1:1".into()),..Default::default()}).unwrap();
  room.messages[0].state=State::Delivered;capture(&path,&room).unwrap();assert_eq!(f.read()["messages"],json!([]));
  add(&mut room,"new message");capture(&path,&room).unwrap();assert_eq!(f.read()["messages"].as_array().unwrap().len(),1);
  history(&f.base,&f.project,HistoryRequest{delete_all:true,..Default::default()}).unwrap();
  capture(&path,&room).unwrap();assert_eq!(f.read()["messages"],json!([]));
  assert!(!fs::read_to_string(directory(&f.base,&f.project).join("history.json")).unwrap().contains("erase me"));
 }
 #[test] fn failure_and_markup_are_retained_as_literal_facts() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("literal");add(&mut room,"<script>alert(1)</script>\n[link](https://example.test)");
  room.messages[0].state=State::Failed;room.messages[0].note="That terminal was closed.".into();capture(&path,&room).unwrap();
  let v=f.read();assert_eq!(v["messages"][0]["text"],room.messages[0].text);assert_eq!(v["messages"][0]["state"],"failed");assert_eq!(v["messages"][0]["note"],room.messages[0].note);
 }
 #[test] fn age_count_and_bytes_are_bounded() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("bounds");
  add(&mut room,"expired");room.messages[0].at=now()-AGE-1;
  for _ in 0..2100 {add(&mut room,&"é".repeat(8000));}
  capture(&path,&room).unwrap();let v=f.read();let rows=v["messages"].as_array().unwrap();assert!(rows.len()<=COUNT);assert!(!rows.iter().any(|m|m["text"]=="expired"));
  assert!(fs::metadata(directory(&f.base,&f.project).join("history.json")).unwrap().len()<=BYTES as u64);
  let count=rows.len();capture(&path,&room).unwrap();assert_eq!(f.read()["messages"].as_array().unwrap().len(),count);
 }
 #[test] fn summaries_are_bounded_and_deleted_with_exchange() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("summary");add(&mut room,"hello");capture(&path,&room).unwrap();
  let v=history(&f.base,&f.project,HistoryRequest{summary:Some(Summary{exchange:"summary:1:1".into(),text:"x".repeat(9000),source:"local model".into()}),..Default::default()}).unwrap();
  assert_eq!(v["summaries"][0]["text"].as_str().unwrap().len(),2000);
  let v=history(&f.base,&f.project,HistoryRequest{delete_all:true,..Default::default()}).unwrap();assert_eq!(v["summaries"],json!([]));
 }
 #[test] fn corrupt_history_is_not_overwritten() {
  let f=Fixture::new();f.read();let file=directory(&f.base,&f.project).join("history.json");fs::write(&file,b"broken").unwrap();
  assert!(history(&f.base,&f.project,HistoryRequest::default()).is_err());assert_eq!(fs::read(file).unwrap(),b"broken");
 }
 #[test] fn projects_are_isolated_and_atomic_staging_is_removed() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("isolation");add(&mut room,"only here");capture(&path,&room).unwrap();
  let other=f.root.join("other");fs::create_dir(&other).unwrap();assert_eq!(history(&f.base,&other,HistoryRequest::default()).unwrap()["messages"],json!([]));
  assert!(!directory(&f.base,&f.project).join("history.tmp").exists());
 }
 #[test] fn native_and_dunce_project_paths_share_one_store() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("windows");room.workspace=fs::canonicalize(&f.project).unwrap();
  add(&mut room,"same project");capture(&path,&room).unwrap();assert_eq!(f.read()["messages"].as_array().unwrap().len(),1);
  history(&f.base,&f.project,HistoryRequest{delete_all:true,..Default::default()}).unwrap();assert_eq!(f.read()["messages"],json!([]));
 }
 #[test] fn one_second_messages_keep_numeric_order() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("ordered");for _ in 0..12 {add(&mut room,"message");}let at=now();for m in &mut room.messages {m.at=at;}capture(&path,&room).unwrap();
  let ids:Vec<u64>=f.read()["messages"].as_array().unwrap().iter().map(|m|m["id"].as_u64().unwrap()).collect();assert_eq!(ids,(1..=12).collect::<Vec<_>>());
 }
 #[test] fn older_snapshot_cannot_overwrite_newer_delivery() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("revision");add(&mut room,"message");room.history_rev=1;let older=room.clone();
  room.history_rev=2;room.messages[0].state=State::Delivered;capture(&path,&room).unwrap();capture(&path,&older).unwrap();assert_eq!(f.read()["messages"][0]["state"],"delivered");
 }
 #[test] fn blocked_history_does_not_block_switching_delivery_off() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("busy");add(&mut room,"message");room.history_generation="generation".into();room.on=true;capture(&path,&room).unwrap();fs::write(path.join("room.json"),serde_json::to_vec(&room).unwrap()).unwrap();
  let lock=OpenOptions::new().read(true).write(true).open(directory(&f.base,&f.project).join("lock")).unwrap();fs2::FileExt::lock_exclusive(&lock).unwrap();
  let start=std::time::Instant::now();crate::terminal_talk::with(&path,Room::off).unwrap();assert!(start.elapsed()<std::time::Duration::from_millis(500));
  let saved:Room=serde_json::from_slice(&fs::read(path.join("room.json")).unwrap()).unwrap();assert!(!saved.on);assert_eq!(saved.messages[0].state,State::Cancelled);
  drop(lock);crate::terminal_talk::with(&path,|_|()).unwrap();assert_eq!(f.read()["messages"][0]["state"],"cancelled");
 }
 #[test] fn startup_sweeps_an_unused_projects_expired_text() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("old-project");add(&mut room,"expired secret");capture(&path,&room).unwrap();
  let file=directory(&f.base,&f.project).join("history.json");let mut a:Archive=serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();a.messages[0]["at"]=json!(now()-AGE-1);fs::write(&file,serde_json::to_vec(&a).unwrap()).unwrap();
  sweep(&f.base);assert!(!fs::read_to_string(file).unwrap().contains("expired secret"));
 }
 #[test] fn summary_from_deleted_exchange_cannot_restore_its_words() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("late-summary");add(&mut room,"erase");capture(&path,&room).unwrap();
  let old=f.read()["messages"][0]["exchangeKey"].as_str().unwrap().to_owned();
  history(&f.base,&f.project,HistoryRequest{delete_all:true,..Default::default()}).unwrap();add(&mut room,"new");capture(&path,&room).unwrap();
  assert_ne!(f.read()["messages"][0]["exchangeKey"],old);
  assert!(history(&f.base,&f.project,HistoryRequest{summary:Some(Summary{exchange:old,text:"erased words".into(),source:"local".into()}),..Default::default()}).is_err());
 }
 #[test] fn stale_project_binding_cannot_delete_another_project() {
  let f=Fixture::new();let(path,_o,mut room)=f.room("project");add(&mut room,"keep");capture(&path,&room).unwrap();
  assert!(history(&f.base,&f.project,HistoryRequest{project:Some(f.root.clone()),delete_all:true,..Default::default()}).is_err());assert_eq!(f.read()["messages"].as_array().unwrap().len(),1);
 }

}

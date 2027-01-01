//! Bounded append-only public transcript projection, shared by scan and repair polling.
use crate::task_capture::{self,Turn};
use std::{collections::BTreeMap,fs,io::{Read,Seek,SeekFrom},path::{Path,PathBuf},sync::Mutex,time::SystemTime};
const TAIL:u64=24*1024*1024;
const CHUNK:usize=64*1024;
const LINE:usize=256*1024;
const RETAIN:usize=512*1024;
#[derive(Clone)]
pub struct Projection{pub length:u64,pub version:String,pub turns:Vec<Turn>}
struct Log{provider:String,length:u64,mtime:Option<SystemTime>,identity:u128,offset:u64,carry:Vec<u8>,discard:bool,turns:Vec<Turn>,reads:u64}
impl Log{
    fn new(provider:&str,meta:&fs::Metadata)->Self{
        let offset=meta.len().saturating_sub(TAIL);
        Self{provider:provider.into(),length:0,mtime:None,identity:identity(meta),offset,carry:vec![],discard:offset>0,turns:vec![],reads:0}
    }
    fn refresh(&mut self,path:&Path,meta:&fs::Metadata)->Result<(),String>{
        if self.length==meta.len()&&self.mtime==meta.modified().ok(){return Ok(());}
        let mut file=fs::File::open(path).map_err(|e|e.to_string())?;file.seek(SeekFrom::Start(self.offset)).map_err(|e|e.to_string())?;
        let mut chunk=[0u8;CHUNK];let mut left=meta.len().saturating_sub(self.offset);
        while left>0{
            let count=file.read(&mut chunk[..CHUNK.min(left as usize)]).map_err(|e|e.to_string())?;if count==0{break;}self.reads+=count as u64;left-=count as u64;
            for &byte in &chunk[..count]{
                self.offset+=1;
                if !self.discard{self.carry.push(byte);if self.carry.len()>LINE{self.carry.clear();self.discard=true;if let Some(t)=self.turns.last_mut(){t.complete=false;}}}
                if byte==b'\n'{
                    if !self.discard{let start=self.offset-self.carry.len() as u64;task_capture::parse_into(&mut self.turns,&self.carry,&self.provider,start);}
                    self.carry.clear();self.discard=false;
                }
            }
            self.trim();
        }
        self.length=meta.len();self.mtime=meta.modified().ok();Ok(())
    }
    fn trim(&mut self){
        let size=|t:&Turn|t.request.len()+t.claims.len()+t.peer_text.iter().map(String::len).sum::<usize>();
        while self.turns.len()>2 && (self.turns.len()>64||self.turns.iter().map(size).sum::<usize>()>RETAIN){
            let user=self.turns.iter().rposition(|t|!t.request.is_empty()&&!t.internal);
            let remove=if user==Some(0){1}else{0};self.turns.remove(remove);
        }
    }
}
fn identity(meta:&fs::Metadata)->u128{
    #[cfg(unix)]{use std::os::unix::fs::MetadataExt;((meta.dev() as u128)<<64)|meta.ino() as u128}
    #[cfg(windows)]{use std::os::windows::fs::MetadataExt;meta.creation_time() as u128}
}
static LOGS:Mutex<BTreeMap<PathBuf,Log>>=Mutex::new(BTreeMap::new());
pub fn read(path:&Path,provider:&str)->Result<Projection,String>{
    let meta=fs::metadata(path).map_err(|e|e.to_string())?;let mut logs=LOGS.lock().map_err(|_|"Task capture cache unavailable")?;
    if logs.len()>=32&&!logs.contains_key(path){logs.pop_first();}
    let log=logs.entry(path.into()).or_insert_with(||Log::new(provider,&meta));
    if log.provider!=provider||log.identity!=identity(&meta)||meta.len()<log.offset||(meta.len()==log.length&&log.mtime!=meta.modified().ok()) {*log=Log::new(provider,&meta);}
    log.refresh(path,&meta)?;
    Ok(Projection{length:log.length,version:format!("{}:{:?}:{}",log.length,log.mtime,log.identity),turns:log.turns.clone()})
}

#[cfg(test)] mod tests {
    use super::*;use std::{io::Write,time::Instant};
    fn temp()->PathBuf{std::env::temp_dir().join(format!("tx-task-log-{}",crate::terminal_bridge::new_uuid().unwrap()))}
    const START:&str="{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"t1\"}}\n{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Keep greeting\"}]}}\n";
    const END:&str="{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"turn_id\":\"t1\"}}\n";
    #[test] fn task_log_appends_partial_completion_and_resets_on_truncation(){
        let path=temp();fs::write(&path,START).unwrap();assert!(!read(&path,"codex").unwrap().turns[0].finished);
        let reads=LOGS.lock().unwrap()[&path].reads;read(&path,"codex").unwrap();assert_eq!(reads,LOGS.lock().unwrap()[&path].reads);
        let mut f=fs::OpenOptions::new().append(true).open(&path).unwrap();f.write_all(&END.as_bytes()[..20]).unwrap();assert!(!read(&path,"codex").unwrap().turns[0].finished);
        f.write_all(&END.as_bytes()[20..]).unwrap();assert!(read(&path,"codex").unwrap().turns[0].finished);
        assert_eq!(LOGS.lock().unwrap()[&path].reads,reads+END.len() as u64);drop(f);
        fs::write(&path,b"{}\n").unwrap();assert!(read(&path,"codex").unwrap().turns.is_empty());fs::remove_file(path).unwrap();
    }
    #[test] #[ignore="manual six-session 24 MiB benchmark"] fn task_log_six_session_benchmark(){
        let dir=temp();fs::create_dir(&dir).unwrap();let paths:Vec<_>=(0..6).map(|n|dir.join(n.to_string())).collect();
        let line=format!("{{\"type\":\"ignored\",\"data\":\"{}\"}}\n","x".repeat(4000));
        for path in &paths {let mut f=fs::File::create(path).unwrap();let mut size=0;while size+line.len()+START.len()+END.len()<TAIL as usize{f.write_all(line.as_bytes()).unwrap();size+=line.len();}f.write_all(START.as_bytes()).unwrap();f.write_all(END.as_bytes()).unwrap();}
        let old=Instant::now();let mut old_bytes=0;for path in &paths {let data=fs::read(path).unwrap();old_bytes+=data.len();assert!(task_capture::parse(&data,"codex",0).last().unwrap().finished);}let old=old.elapsed();
        let cold=Instant::now();for path in &paths {read(path,"codex").unwrap();}let cold=cold.elapsed();
        let warm=Instant::now();for _ in 0..10{for path in &paths{read(path,"codex").unwrap();}}let warm=warm.elapsed()/10;
        let prior:u64=paths.iter().map(|p|LOGS.lock().unwrap()[p].reads).sum();let append=Instant::now();for path in &paths{let mut f=fs::OpenOptions::new().append(true).open(path).unwrap();f.write_all(END.as_bytes()).unwrap();read(path,"codex").unwrap();}let append=append.elapsed();let after:u64=paths.iter().map(|p|LOGS.lock().unwrap()[p].reads).sum();
        println!("six sessions ~24 MiB each: old={old:?} bytes={old_bytes}; cold={cold:?}; warm={warm:?} bytes=0; append={append:?} bytes={}",after-prior);
        fs::remove_dir_all(dir).unwrap();
    }
}

//! Cache content hashes between scans; metadata checks do not read project file contents.
use std::{collections::BTreeMap,fs,path::{Path,PathBuf},sync::Mutex,time::{Duration,Instant}};
use crate::{challenge,snapshots,task_capture};
#[derive(Default)] struct Cached {stamp:String,source:String,revision:String}
static CACHE:Mutex<BTreeMap<PathBuf,Cached>>=Mutex::new(BTreeMap::new());
fn stamp(root:&Path)->Result<String,String>{
    let names=snapshots::names(root,Instant::now()+Duration::from_secs(10))?;
    let mut value=String::new();
    for (name,included) in names {if !included{continue;} let meta=fs::symlink_metadata(root.join(&name));
        value.push_str(&format!("{name:?}:{:?}\n",meta.map(|m|(m.len(),m.modified().ok(),m.file_type().is_symlink(),format!("{:?}",m.permissions()))).ok()));
    }
    Ok(task_capture::digest(value.as_bytes()))
}
pub fn revision(root:&Path,source:Option<&str>,force:bool)->Result<String,String>{
    let before=stamp(root)?;
    let mut cache=CACHE.lock().map_err(|_|"Project check unavailable")?;
    if cache.len()>=16&&!cache.contains_key(root){cache.pop_first();}
    let item=cache.entry(root.into()).or_default();
    if !force&&item.stamp==before&&source.is_none_or(|s|s==item.source)&&!item.revision.is_empty(){return Ok(item.revision.clone());}
    let revision=challenge::current_revision(root)?;
    if stamp(root)?!=before{return Err("Project files changed while TX was checking them".into());}
    item.stamp=before;item.revision=revision.clone();if let Some(source)=source{item.source=source.into();}Ok(revision)
}

#[cfg(test)] mod tests{
    use super::*;
    #[test]fn task_project_reuses_hash_until_file_changes(){
        let root=std::env::temp_dir().join(format!("tx-task-project-{}",crate::terminal_bridge::new_uuid().unwrap()));fs::create_dir(&root).unwrap();
        assert!(std::process::Command::new("git").args(["init","-q"]).current_dir(&root).status().unwrap().success());
        fs::write(root.join("value.txt"),"first").unwrap();let first=revision(&root,Some("finished"),false).unwrap();assert_eq!(revision(&root,Some("finished"),false).unwrap(),first);
        fs::write(root.join("value.txt"),"changed content").unwrap();let next=revision(&root,Some("finished"),false).unwrap();assert_ne!(next,first);assert_eq!(revision(&root,None,true).unwrap(),next);fs::remove_dir_all(root).unwrap();
    }
}

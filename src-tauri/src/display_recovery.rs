//! Display failure policy. No WebView or UI-thread work belongs here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind { Browser, Renderer, /** A slow page answers again, and a restart would cut off every AI at work. */ Unresponsive, Other }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action { Ignore, Restart, Explain }
pub fn decide(kind: Kind, now: u64, last: Option<u64>) -> Action {
    if matches!(kind, Kind::Other | Kind::Unresponsive) { return Action::Ignore; }
    if last.is_some_and(|last| now.checked_sub(last).is_none_or(|age| age < 180)) { Action::Explain } else { Action::Restart }
}
/// The shared file is locked across windows. Corrupt state fails closed, never loops.
pub fn reserve(base: &std::path::Path, kind: Kind, now: u64) -> Result<Action, String> {
    use std::fs::OpenOptions;
    if matches!(kind, Kind::Other | Kind::Unresponsive) { return Ok(Action::Ignore); }
    let mut f = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(base.join("display-restart" )).map_err(|e|e.to_string())?;
    fs2::FileExt::try_lock_exclusive(&f).map_err(|e|e.to_string())?;
    let action=locked(&mut f,kind,now);
    // Said aloud: a program started at this moment would keep the lock with its copy of the file.
    let _=fs2::FileExt::unlock(&f);
    action
}
fn locked(f: &mut std::fs::File, kind: Kind, now: u64) -> Result<Action, String> {
    use std::io::{Read, Write, Seek, SeekFrom};
    let mut text=String::new(); (&mut *f).take(64).read_to_string(&mut text).map_err(|e|e.to_string())?;
    let last=if text.is_empty(){None}else{Some(text.parse::<u64>().map_err(|_|"Invalid display restart record")?)};
    let action=decide(kind,now,last);
    if action==Action::Restart { f.seek(SeekFrom::Start(0)).map_err(|e|e.to_string())?; f.set_len(0).map_err(|e|e.to_string())?; write!(f,"{now}").and_then(|_|f.sync_all()).map_err(|e|e.to_string())?; }
    Ok(action)
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn all_failure_kinds(){ for kind in [Kind::Browser,Kind::Renderer]{assert_eq!(decide(kind,1000,None),Action::Restart);assert_eq!(decide(kind,1179,Some(1000)),Action::Explain);assert_eq!(decide(kind,1180,Some(1000)),Action::Restart);} }
 #[test] fn backwards_clock_does_not_loop(){assert_eq!(decide(Kind::Browser,999,Some(1000)),Action::Explain);}
 #[test] fn slow_pages_gpu_and_utility_are_left_alone(){assert_eq!(decide(Kind::Unresponsive,1000,None),Action::Ignore);assert_eq!(decide(Kind::Other,1,None),Action::Ignore);assert_eq!(decide(Kind::Other,1,Some(2)),Action::Ignore);}
 #[test] fn reservation_survives_restart_and_is_shared(){let dir=std::env::temp_dir().join(format!("tx-display-{}",crate::terminal_bridge::new_uuid().unwrap()));std::fs::create_dir_all(&dir).unwrap();assert_eq!(reserve(&dir,Kind::Browser,1000).unwrap(),Action::Restart);assert_eq!(reserve(&dir,Kind::Renderer,1001).unwrap(),Action::Explain);assert_eq!(reserve(&dir,Kind::Browser,1180).unwrap(),Action::Restart);std::fs::write(dir.join("display-restart"),"broken").unwrap();assert!(reserve(&dir,Kind::Browser,2000).is_err());std::fs::remove_dir_all(dir).unwrap();}
 #[test] fn competing_windows_reserve_only_one_restart(){
  let dir=std::env::temp_dir().join(format!("tx-display-race-{}",crate::terminal_bridge::new_uuid().unwrap()));std::fs::create_dir_all(&dir).unwrap();
  let gate=std::sync::Arc::new(std::sync::Barrier::new(2));
  let jobs:Vec<_>=(0..2).map(|_|{let dir=dir.clone();let gate=gate.clone();std::thread::spawn(move||{gate.wait();reserve(&dir,Kind::Browser,1000)})}).collect();
  let restarts=jobs.into_iter().filter_map(|j|j.join().unwrap().ok()).filter(|a|*a==Action::Restart).count();assert_eq!(restarts,1);std::fs::remove_dir_all(dir).unwrap();
 }

}

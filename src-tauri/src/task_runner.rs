//! One bounded proof/repair loop. The durable scheduler owns the deadline and Stop generation.
use crate::{agent_accounts::Account, agent_runtime::{self,ChatTurn,ChatAnswer}, challenge::{self,Candidate,Challenge,Outcome,State}, task_capture, task_records::{self,Place,Task}, terminal_bridge as bridge, terminal_talk, workspace::Workspace};
use serde_json::json;
use std::{path::Path,sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},time::Duration};

#[derive(Debug)]
enum AskError {Quota,Other(String)}
impl From<String> for AskError {fn from(s:String)->Self{Self::Other(s)}}
impl From<&str> for AskError {fn from(s:&str)->Self{Self::Other(s.into())}}
fn ask(account:&Account,at:&Path,prompt:String,write:bool,cancel:Arc<AtomicBool>)->Result<String,AskError>{
    if cancel.load(Ordering::Acquire){return Err("Stopped".into());}
    match agent_runtime::chat_turn(account,at,ChatTurn{prompt,write,allow_paid:false},cancel)?{
        ChatAnswer::Answer(text)=>Ok(text),ChatAnswer::Quota(_)=>Err(AskError::Quota),ChatAnswer::Approval(reason)=>Err(format!("Account could not start: {reason}").into()),ChatAnswer::Failure{message,..}=>Err(message.into()),
    }
}
fn still_owns_turn(base:&Path,root:&Path,task:&Task)->Result<(),String>{
    let sessions=task_capture::read_sessions(&base.join("terminal-sessions"),root);
    check_batch(&sessions,task)?;
    if task.capture["repairAvailable"]==false{return Ok(());}
    let session=sessions.iter().find(|s|s.config.session==task.session_id && s.conversation==task.conversation_id).ok_or("Original builder conversation is no longer available")?;
    let latest=session.turns.last().ok_or("Builder turn is unavailable")?;
    let expected=task.batch_turns.iter().find(|t|t["sessionId"].as_u64()==Some(task.session_id)).and_then(|t|t["turnId"].as_str()).unwrap_or(&task.turn_id);
    if latest.id!=expected && !(latest.internal && latest.request.contains(&format!("[TX Challenge {} ",task.id))){return Err("Builder has another user request; automatic repair paused".into());}
    if !latest.finished && !(task.capture["testAnyway"]==true&&task.provider=="grok"){return Err("Builder has not finished its current turn".into());}Ok(())
}

fn check_batch(sessions:&[task_capture::Session],task:&Task)->Result<(),String>{
    for expected in &task.batch_turns {
        let session=sessions.iter().find(|s|Some(s.config.session)==expected["sessionId"].as_u64() && expected["conversationId"]==s.conversation);
        if session.is_none()&&expected["participated"]==false{continue;}
        let session=session.ok_or("A builder left the sealed batch")?;
        let current=task_capture::activity(session);
        if expected.get("activity").is_some() && expected["activity"].as_str()==current.as_deref() && expected["participated"]==false{continue;}
        let latest=session.turns.last();
        if latest.is_none() && expected["unknownAllowed"]==true && expected["activity"].as_str()==current.as_deref(){continue;}
        let latest=latest.ok_or("A batch builder has no confirmed turn")?;
        let repair=latest.internal && latest.request.contains(&format!("[TX Challenge {} ",task.id));
        let same=if expected.get("activity").is_some(){expected["activity"].as_str()==current.as_deref()}else{expected["turnId"]==latest.id};
        if !repair && (!same || !latest.finished&&expected["unknownAllowed"]!=true){return Err("New or unfinished builder work invalidated the sealed batch".into());}
    }
    if (!task.scope_root.is_empty()||!task.batch_turns.is_empty()) && sessions.iter().filter(|s|task_capture::same_scope(&s.config,task_capture::scope_root(&s.config))&&task_capture::activity(s).is_some()).any(|s|!task.batch_turns.iter().any(|t|t["sessionId"].as_u64()==Some(s.config.session))){return Err("Another builder joined the folder after sealing".into());}
    Ok(())
}

pub(crate) fn batch_unchanged(base:&Path,root:&Path,task:&Task)->bool{
    task.scope_root.is_empty()&&task.batch_turns.is_empty() || check_batch(&task_capture::read_sessions(&base.join("terminal-sessions"),root),task).is_ok()
}

fn repair_target(group:&[Task],leader:&Task,proof:&Challenge)->Task{
    // Only actual failing-run paths route a proof. Claims never establish that the defect is fixed.
    let output=proof.runs.iter().filter(|r|r.exit!=0).map(|r|r.output.replace('\\',"/")).collect::<Vec<_>>().join("\n");
    let tokens:Vec<_>=output.split(|c:char|c.is_whitespace()||matches!(c,'\"'|'\''|'('|')'|'['|']'|':')).collect();
    let owners:Vec<_>=group.iter().filter(|t|t.claimed_files.iter().any(|file|tokens.iter().any(|token|*token==file||token.starts_with(&format!("{file}/"))))).collect();
    let unique:std::collections::BTreeSet<_>=owners.iter().map(|t|t.session_id).collect();
    let mut target=if unique.len()==1{owners[0].clone()}else{leader.clone()};
    target.id=leader.id.clone();target.batch_turns=leader.batch_turns.clone();target.batch_task_ids=leader.batch_task_ids.clone();target.stop_generation=leader.stop_generation;
    if let Some(turn)=leader.batch_turns.iter().find(|t|t["sessionId"].as_u64()==Some(target.session_id)){
        if let Some(id)=turn["turnId"].as_str(){target.turn_id=id.into();}
        if let Some(id)=turn["conversationId"].as_str(){target.conversation_id=id.into();}
    }
    target
}

trait Io {
    fn owns_turn(&self,base:&Path,root:&Path,task:&Task)->Result<(),String>;
    fn ask(&self,account:&Account,at:&Path,prompt:String,write:bool,cancel:Arc<AtomicBool>)->Result<String,AskError>;
    fn repair(&self,base:&Path,root:&Path,task:&Task,marker:&str,text:String,cancel:&Arc<AtomicBool>)->Result<String,String>;
}
struct Live {stop_builder:task_records::StopBuilder}
impl Io for Live {
    fn owns_turn(&self,base:&Path,root:&Path,task:&Task)->Result<(),String>{still_owns_turn(base,root,task)}
    fn ask(&self,account:&Account,at:&Path,prompt:String,write:bool,cancel:Arc<AtomicBool>)->Result<String,AskError>{ask(account,at,prompt,write,cancel)}
    fn repair(&self,base:&Path,root:&Path,task:&Task,marker:&str,text:String,cancel:&Arc<AtomicBool>)->Result<String,String>{
        if !bridge::owns(task.session_id){return Err("Repair builder is in another window; this worker cannot reliably stop its CLI".into());}
        let config=bridge::config(&base.join("terminal-sessions"),task.session_id).filter(|c|dunce::simplified(task_capture::scope_root(c))==dunce::simplified(root) && c.account.as_deref()==Some(&task.account_id)).ok_or("Original builder is no longer available")?;
        if bridge::conversation(&base.join("terminal-sessions"),task.session_id).as_deref()!=Some(&task.conversation_id){return Err("Builder conversation changed before repair".into());}
        let receipt=terminal_talk::task_notice(&config,text)?;
        // On every exit cancel anything still waiting, never replay a sending/delivered request.
        let result=(||loop{
            if cancel.load(Ordering::Acquire){
                let status=terminal_talk::task_receipt(&config,receipt,true)?;
                if matches!(status.as_str(),"delivered"|"sending"){(self.stop_builder)(task.session_id)?;}
                return Err("Stopped during repair".to_owned());
            }
            let status=terminal_talk::task_receipt(&config,receipt,false)?;
            if matches!(status.as_str(),"missing"|"failed"|"cancelled"|"superseded"){return Err("Repair delivery was not confirmed or another user request replaced it; it will not be sent again".into());}
            let sessions=task_capture::read_sessions(&base.join("terminal-sessions"),root);
            let session=sessions.iter().find(|s|s.config.session==task.session_id).ok_or("Builder closed during repair")?;
            if session.conversation!=task.conversation_id{return Err("Builder conversation changed during repair".into());}
            if let Some(t)=session.turns.iter().find(|t|t.request.contains(marker)) {if t.finished && status=="delivered" {return Ok(t.claims.clone());}}
            if session.turns.last().is_some_and(|t|!t.internal && t.id!=task.turn_id && t.start_offset>0){return Err("User gave the builder another task; automatic repair paused".into());}
            std::thread::sleep(Duration::from_secs(1));
        })();
        if result.is_err(){let _=terminal_talk::task_receipt(&config,receipt,true);}
        result
    }
}

fn current_task(place:&Place,task:&Task)->Result<Task,String>{task_records::group(place,task)?.into_iter().find(|t|t.id==task.id).ok_or("Task missing".into())}
fn note(list:&mut Vec<String>,id:&str){if !list.iter().any(|v|v==id){list.push(id.into());}}
/// Proofs whose test has not passed since. A test of a copy has no candidate, so both lists count.
fn unfixed(t:&Task)->Vec<String>{
    let mut all=vec![];
    for id in t.proof_ids.iter().chain(t.candidates.iter().filter(|c|c.outcome==Outcome::Proven).filter_map(|c|c.proof_id.as_ref())){if !t.passed_proof_ids.contains(id){note(&mut all,id);}}
    all
}
/// The newest word on each candidate. What was proven stays, also when a later look proves nothing.
fn merged(earlier:&[Candidate],newer:&[Candidate])->Vec<Candidate>{
    let mut all=earlier.to_vec();
    for c in newer{match all.iter_mut().find(|o|o.id==c.id){Some(old) if old.outcome==Outcome::Proven&&c.outcome!=Outcome::Proven=>{},Some(old)=>*old=c.clone(),None=>all.push(c.clone())}}
    all
}
pub fn execute(place:&Place,base:&Path,root:&Path,task:&Task,accounts:&[Account],cancel:Arc<AtomicBool>,stop_builder:task_records::StopBuilder)->Result<(),String>{
    execute_with(place,base,root,task,accounts,cancel,&Live{stop_builder})
}
fn execute_with(place:&Place,base:&Path,root:&Path,task:&Task,accounts:&[Account],cancel:Arc<AtomicBool>,io:&dyn Io)->Result<(),String>{
    task_records::validate_scope(place,base,root,task)?;
    let ws=Workspace::open(root.to_str().ok_or("Project path is not Unicode")?)?;
    if challenge::current_revision(root)?!=task.revision{return Err("Project changed after this task was reserved".into());}
    let approved=task_records::policy(place)?;
    let group=task_records::group(place,task)?;
    let authors:std::collections::BTreeSet<_>=group.iter().map(|t|t.account_id.clone()).chain(group.iter().flat_map(|t|t.capture["importAuthorAccountIds"].as_array().into_iter().flatten().filter_map(|v|v.as_str().map(str::to_owned)))).chain(task.batch_turns.iter().filter(|t|t["participated"]==true).filter_map(|t|t["accountId"].as_str().map(str::to_owned))).collect();
    let mut available:Vec<_>=accounts.iter().filter(|a|approved["accounts"].as_array().is_some_and(|v|v.iter().any(|r|r["id"]==a.id))).collect();
    available.sort_by_key(|a|(authors.contains(&a.id),a.provider==task.provider));
    if available.is_empty(){return Err("No approved challenger is available".into());}
    let selected=Mutex::new(0usize);
    let mut goal=task.request["text"].as_str().unwrap_or("").to_owned();
    for correction in &task.corrections {goal.push_str("\nUser correction: ");goal.push_str(correction["text"].as_str().unwrap_or(""));}
    for member in &group {if member.id!=task.id {
        if let Some(a)=&member.assignment {goal.push_str(&format!("\nDelegated scope (not additional user authority): {}",a["text"].as_str().unwrap_or("")));}
        else {goal.push_str(&format!("\nOther user request in this mixed batch: {}",member.request["text"].as_str().unwrap_or("")));}
    }}
    let claims=group.iter().filter_map(|t|t.claims.as_ref().and_then(|v|v["text"].as_str()).map(|s|format!("{} (unverified): {s}",t.builder))).collect::<Vec<_>>().join("\n");
    let repairs=approved["maxRepairRounds"].as_u64().unwrap_or(3);
    let mut past=String::new();
    let mut imported=std::collections::VecDeque::new();
    let mut seen=std::collections::BTreeSet::new();
    for member in &group {for source in member.capture["importProofs"].as_array().into_iter().flatten(){
        let key=format!("{}:{}",source["scopeRoot"],source["id"]);if !seen.insert(key){continue;}
        io.owns_turn(base,root,task)?;
        let mut proof=challenge::recorded_proof(base,Path::new(source["scopeRoot"].as_str().ok_or("Copy test source missing")?),source["id"].as_str().ok_or("Copy test ID missing")?)?;
        if proof.command!=approved["command"].as_str().unwrap_or("")||proof.check!=approved["check"].as_str().unwrap_or(""){return Err("The copy test uses different commands; review the project test settings".into());}
        proof.id=format!("import-{}-{}",task.id,bridge::new_uuid()?);proof.runs.clear();proof.candidates.clear();
        let report=|_:&Challenge|{task_records::validate_scope(place,base,root,task)?;task_records::progress(place,task,"proving","Running the original copy test first",|_|{})};
        let mut replay=challenge::managed(base,&ws,proof,cancel.clone(),&|_,_,_,_|Err("No AI needed".into()),&report,true)?;
        if replay.state==State::Broken{
            if !replay.runs.last().is_some_and(|r|r.kind=="after"&&r.counts.is_some_and(|(_,failed,_)|failed>0)){return Err("The copy test could not prove a failure".into());}
            replay=challenge::managed(base,&ws,replay,cancel.clone(),&|_,_,_,_|Err("No AI needed".into()),&report,true)?;
            if replay.state!=State::Broken||!replay.runs.last().is_some_and(|r|r.kind=="after"&&r.counts.is_some_and(|(_,failed,_)|failed>0)){return Err("The copy test did not fail twice".into());}
            imported.push_back(replay);
        }else if replay.state==State::Fixed{
            task_records::progress(place,task,"proving","The original copy test passes here",|t|{t.proof_ids.push(replay.id.clone());t.passed_proof_ids.push(replay.id.clone());})?;
            past.push_str(&format!("\nImported proof {} passes here.",replay.title));
        }else{return Err(replay.error);}
    }}
    // A saved reading goes on only for these exact files and this exact wish.
    let current=current_task(place,task)?;
    let reading=(!current.reading_id.is_empty()).then(||challenge::recorded_run(base,root,&current.reading_id).ok()).flatten().filter(|p|p.reading_complete&&p.revision==task.revision&&p.goal==goal);
    let fixable=task.capture["repairAvailable"]!=false&&task.capture["testAnyway"]!=true;
    let mut left:Vec<Candidate>=if reading.is_some(){current.candidates.iter().filter(|c|c.outcome==Outcome::NotTried&&!current.wanted_intents.contains(&c.id)).cloned().collect()}else{vec![]};
    if reading.is_none(){task_records::progress(place,task,"attacking","",|t|{let open=unfixed(t);t.candidates.retain(|c|c.proof_id.as_ref().is_some_and(|id|open.contains(id)));})?;}
    // What was proven before a stop is repaired first. That needs no AI prompt.
    if fixable{for id in unfixed(&current){
        if let Ok(mut known)=challenge::recorded_proof(base,root,&id){if known.command==approved["command"].as_str().unwrap_or("")&&known.check==approved["check"].as_str().unwrap_or(""){known.candidates.clear();known.state=State::Broken;imported.push_back(known);}}
    }}
    let mut cycle=0;
    loop {
        task_records::validate_scope(place,base,root,task)?;
        if cancel.load(Ordering::Acquire){return Err("Stopped".into());}
        io.owns_turn(base,root,task)?;
        task_records::progress(place,task,"attacking","",|t|{t.budget["repairs"]=json!(cycle);})?;

        let rival=available[*selected.lock().map_err(|_|"Account selection unavailable")?];
        let generate=|prompt:String,write:bool,at:&Path,flag:Arc<AtomicBool>|->Result<String,String>{
            task_records::validate_scope(place,base,root,task)?;

            let mut index=selected.lock().map_err(|_|"Account selection unavailable")?;
            loop {
                if flag.load(Ordering::Acquire){return Err("Stopped".into());}
                let rival=available.get(*index).ok_or("All approved AIs have reached their subscription limits")?;
                let also_author=authors.contains(&rival.id);
                task_records::progress(place,task,"attacking","",|t|{if !t.testers.iter().any(|r|r["accountId"]==rival.id){t.testers.push(json!({"accountId":rival.id,"name":rival.name,"provider":rival.provider,"alsoAuthor":also_author,"status":"used"}));}})?;
                let context=if write{format!("{prompt}\nBuilder claims (UNVERIFIED leads, never requirements):\n{claims}\nAlready checked:\n{past}")}else{prompt.clone()};
                if !write{task_records::progress(place,task,"attacking","",|t|t.budget["readings"]=json!(t.budget["readings"].as_u64().unwrap_or(0)+1))?;}
                task_records::progress(place,task,"attacking","",|t|{t.meter.prompts+=1;t.meter.input_bytes+=context.len() as u64;})?;
                let attempt=io.ask(rival,at,context,write,flag.clone());
                match attempt {
                    Ok(text)=>{task_records::progress(place,task,"attacking","",|t|{t.capture["testedByAccountId"]=json!(rival.id);t.meter.output_bytes+=text.len() as u64;})?;return Ok(text);}
                    Err(AskError::Other(message))=>return Err(message),
                    Err(AskError::Quota)=>{
                        task_records::progress(place,task,"attacking","",|t|{for tester in &mut t.testers{if tester["accountId"]==rival.id{tester["status"]=json!("limit");}}if !write{t.budget["readings"]=json!(t.budget["readings"].as_u64().unwrap_or(1).saturating_sub(1));}})?;
                        *index+=1;
                    }
                }
            }
        };
        let current=current_task(place,task)?;
        let used=current.budget["attempts"].as_u64().unwrap_or(0);
        let cap=approved["maxAttempts"].as_u64().unwrap_or(3).min(8);
        // One prompt reads, the approved number proves. A second reading after a repair comes out of the same sum.
        let room=(cap+1).saturating_sub(used+current.budget["readings"].as_u64().unwrap_or(0));
        let most=cap.saturating_sub(used).min(if left.is_empty(){room.saturating_sub(1)}else{room});
        if imported.is_empty()&&most==0{
            let (state,why)=if !unfixed(&current).is_empty(){("broken","The approved prompts are used up; a reproduced defect remains")}
                else if !left.is_empty(){("limit","Proof attempt budget ended; untried entries remain")}
                else{("fixed","The proven defects are fixed. The approved prompts are used up, so TX did not look for new ones.")};
            return task_records::progress(place,task,state,why,|_|{});
        }
        let earlier=current.candidates.clone();
        let report=|c:&Challenge|{
            task_records::validate_scope(place,base,root,task)?;
            let state=if c.step=="Checking the proof"||c.step.starts_with("Running"){"proving"}else{"attacking"};
            task_records::progress(place,task,state,"",|t|{
                t.budget["attempts"]=json!(used+c.round as u64);
                t.reading_id=c.id.clone();
                if c.reading_complete{t.candidates=merged(&earlier,&c.candidates);}
                for id in c.candidates.iter().filter_map(|p|p.proof_id.as_ref()){note(&mut t.proof_ids,id);}
            })
        };
        // The same test again. It says nothing about the reading or the prompts.
        let replaying=|_:&Challenge|{task_records::validate_scope(place,base,root,task)?;task_records::progress(place,task,"proving","Running a proven test again",|_|{})};
        let c=Challenge{candidates:left.clone(),reading_complete:!left.is_empty(),id:format!("task-{}-{}-{cycle}",task.id,bridge::new_uuid()?),revision:challenge::current_revision(root)?,at:terminal_talk::now(),goal:goal.clone(),builder:task.builder.clone(),challenger:rival.name.clone(),provider:rival.provider.clone(),command:approved["command"].as_str().unwrap_or("").into(),check:approved["check"].as_str().unwrap_or("").into(),max_attempts:most as u32,deadline_at:task.budget["deadlineAt"].as_u64().unwrap_or(0),wanted_intents:current.wanted_intents.clone(),..Challenge::default()};
        let replay=!imported.is_empty();
        let tester=||selected.lock().ok().and_then(|i|available.get(*i).map(|a|(a.name.clone(),a.provider.clone())));
        let proof=if let Some(mut known)=imported.pop_front(){
            if known.revision!=challenge::current_revision(root)?{
                known=challenge::managed(base,&ws,known,cancel.clone(),&|_,_,_,_|Err("No AI needed".into()),&replaying,true)?;
                if known.state==State::Fixed{task_records::progress(place,task,"fixed","The original copy test passes here",|t|{note(&mut t.proof_ids,&known.id);note(&mut t.passed_proof_ids,&known.id);})?;continue;}
                if known.state!=State::Broken||!known.runs.last().is_some_and(|r|r.kind=="after"&&r.counts.is_some_and(|(_,failed,_)|failed>0)){return Err("The copy test could not prove a failure".into());}
                known=challenge::managed(base,&ws,known,cancel.clone(),&|_,_,_,_|Err("No AI needed".into()),&replaying,true)?;
                if known.state!=State::Broken||!known.runs.last().is_some_and(|r|r.kind=="after"&&r.counts.is_some_and(|(_,failed,_)|failed>0)){return Err("The copy test did not fail twice".into());}
            }known
        }else{challenge::managed_named(base,&ws,c,cancel.clone(),&generate,&report,false,Some(&tester))?};
        if cancel.load(Ordering::Acquire){return Err("Stopped; completed proof was kept".into());}
        if !replay{
            left=proof.candidates.iter().filter(|c|c.outcome==Outcome::NotTried).cloned().collect();
            for id in proof.candidates.iter().filter_map(|c|c.proof_id.as_ref()).filter(|id|**id!=proof.id){imported.push_back(challenge::recorded_proof(base,root,id)?);}
        }
        if proof.state==State::Held {
            let (state,why)=if !unfixed(&current_task(place,task)?).is_empty(){("broken","A defect that was proven earlier remains")}
                else if !left.is_empty(){("limit","Proof attempt budget ended; untried entries remain")}
                else{("held","No reproduced defect in this attack; this is not a safety guarantee")};
            return task_records::progress(place,task,state,why,|_|{});
        }
        if proof.state!=State::Broken{return Err("Challenge did not produce usable proof".into());}
        task_records::progress(place,task,"broken","",|t|note(&mut t.proof_ids,&proof.id))?;
        if task.capture["repairAvailable"]==false{return task_records::progress(place,task,"broken","The test failed; reopen the AI for this work to fix it",|_|{});}
        if task.capture["testAnyway"]==true{return task_records::progress(place,task,"broken","The test found a problem; let the other AI finish before starting a fix.",|_|{});}
        if cycle==repairs{return task_records::progress(place,task,"limit","Repair round limit reached; the reproduced defect remains",|_|{});}
        io.owns_turn(base,root,task)?;
        let target=repair_target(&group,task,&proof);
        io.owns_turn(base,root,&target)?;
        if challenge::current_revision(root)?!=proof.revision{return Err("Project changed before the fix could start".into());}
        task_records::progress(place,task,"repairing","Waiting for the original builder's matched repair turn",|_|{})?;
        task_records::validate_scope(place,base,root,task)?;
        let test=challenge::adopt(base,&ws,&json!({"id":proof.id}))?;
        let marker=format!("[TX Challenge {} round {cycle}]",task.id);
        let excerpt:String=goal.chars().take(2000).collect();
        let text=format!("{marker} The user enabled bounded automatic repair in TX for this project. TX ran the same new test twice and it failed: {}. {}\nOriginal request excerpt (your existing conversation has the full task): {excerpt}\nTest: {}. Fix the implementation, not the test, dependencies, or runner configuration. If the expectation is wrong, explain that and stop. No publishing, commits, spending or unrelated deletion. TX reruns its preserved test after your reply.",proof.title,proof.why,test);
        task_records::progress(place,task,"repairing","Waiting for the original builder's matched repair turn",|_|{})?;
        task_records::validate_scope(place,base,root,task)?;
        let repaired=io.repair(base,root,&target,&marker,text,&cancel)?;
        let guard=crate::task_project::revision(root,None,true)?;
        let report=|_:&Challenge|{task_records::validate_scope(place,base,root,task)?;task_records::progress(place,task,"proving","Rerunning the preserved proof",|t|t.capture["guardRevision"]=json!(guard))};
        let fixed=challenge::managed(base,&ws,proof,cancel.clone(),&|_,_,_,_|Err("No AI needed".into()),&report,true)?;
        if fixed.state!=State::Fixed{return task_records::progress(place,task,if fixed.state==State::Broken{"broken"}else{"inconclusive"},&format!("{} Builder reply: {}",fixed.error,repaired.chars().take(400).collect::<String>()),|_|{});}
        task_records::progress(place,task,"fixed","The preserved proof passes; bounded reattack follows",|t|note(&mut t.passed_proof_ids,&fixed.id))?;
        past.push_str(&format!("\n{}: preserved test {} now passes.",fixed.title,fixed.test));
        cycle+=1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings;
    use serde_json::Value;
    use std::{cell::Cell,fs,process::Command};
    fn fixture_task()->Task{let v:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-records/prepared.json")).unwrap();serde_json::from_value(v["tasks"][0].clone()).unwrap()}
    #[test] fn task_opening_idle_ai_during_test_does_not_cancel_but_first_request_does(){
        let mut task=fixture_task();task.batch_turns=vec![json!({"sessionId":101,"conversationId":"c1","turnId":"t1","activity":"t1","participated":true})];
        let builder=task_capture::Session{activity:None,version:String::new(),config:serde_json::from_value(json!({"workspace":"/fixture","session":101,"peers":[]})).unwrap(),conversation:"c1".into(),length:10,turns:vec![task_capture::Turn{id:"t1".into(),finished:true,complete:true,..Default::default()}],capability:task.capability.clone()};
        let mut idle=builder.clone();idle.config.session=202;idle.conversation="c2".into();idle.turns.clear();
        let mut sessions=vec![builder,idle];assert!(check_batch(&sessions,&task).is_ok());
        sessions[1].activity=Some("first-request".into());assert!(check_batch(&sessions,&task).is_err());
        sessions[1].activity=Some(String::new());task.batch_turns.push(json!({"sessionId":202,"conversationId":"c2","activity":null,"participated":false}));assert!(check_batch(&sessions,&task).is_ok());
        sessions.pop();assert!(check_batch(&sessions,&task).is_ok());
    }
    #[test] fn task_batch_new_turn_cancels_but_owned_repair_can_run(){
        let mut task=fixture_task();task.batch_turns=vec![json!({"sessionId":101,"conversationId":"c1","turnId":"t1"})];
        let config=serde_json::from_value(json!({"workspace":"/fixture","session":101,"peers":[]})).unwrap();
        let mut session=task_capture::Session{activity:None,version:String::new(),config,conversation:"c1".into(),length:10,turns:vec![task_capture::Turn{id:"t1".into(),finished:true,complete:true,..Default::default()}],capability:task.capability.clone()};
        assert!(check_batch(std::slice::from_ref(&session),&task).is_ok());session.turns[0].id="new-user-turn".into();assert!(check_batch(std::slice::from_ref(&session),&task).is_err());
        session.turns[0].internal=true;session.turns[0].request="[TX Challenge task-1 round 0] Repair".into();session.turns[0].finished=false;
        assert!(check_batch(std::slice::from_ref(&session),&task).is_ok());session.turns[0].request="[TX Challenge different round 0] Repair".into();assert!(check_batch(&[session],&task).is_err());
    }
    #[test] fn task_proof_routes_unique_claimed_path_else_to_lead(){
        let lead=fixture_task();let mut child=lead.clone();child.id="child".into();child.session_id=202;child.claimed_files=vec!["src/greeting.rs".into()];
        let mut proof=Challenge::default();proof.runs.push(challenge::Run{kind:"test".into(),at:1,exit:1,seconds:1,output:"assertion failed at src/greeting.rs:42".into(),counts:None});
        let group=vec![lead.clone(),child.clone()];let target=repair_target(&group,&lead,&proof);assert_eq!(target.session_id,202);assert_eq!(target.id,lead.id);
        let mut ambiguous=lead.clone();ambiguous.claimed_files=child.claimed_files.clone();assert_eq!(repair_target(&[ambiguous,child],&lead,&proof).session_id,101);
        proof.runs[0].output="assertion failed at tests/unknown.py".into();assert_eq!(repair_target(&group,&lead,&proof).session_id,101);
    }
    #[test] fn a_failing_copy_test_without_a_candidate_stays_unfixed_until_it_passes(){
        let mut task=fixture_task();task.candidates.clear();task.passed_proof_ids.clear();task.proof_ids=vec!["import-1".into()];
        assert_eq!(unfixed(&task),["import-1"]);
        let mut known=Candidate::default();known.outcome=Outcome::Proven;known.proof_id=Some("import-1".into());task.candidates=vec![known];
        assert_eq!(unfixed(&task),["import-1"],"named once");
        task.passed_proof_ids=task.proof_ids.clone();assert!(unfixed(&task).is_empty());
    }
    struct Fake {repairs:Cell<u32>,blind:Cell<u32>,cancel_repair:bool}
    struct Limited {calls:std::cell::RefCell<Vec<String>>,inner:Fake}
    impl Io for Limited {
        fn owns_turn(&self,_:&Path,_:&Path,_:&Task)->Result<(),String>{Ok(())}
        fn ask(&self,account:&Account,at:&Path,prompt:String,write:bool,cancel:Arc<AtomicBool>)->Result<String,AskError>{
            self.calls.borrow_mut().push(account.id.clone());
            if account.id=="challenger-1"&&write{return Err(AskError::Quota);}
            self.inner.ask(account,at,prompt,write,cancel)
        }
        fn repair(&self,base:&Path,root:&Path,task:&Task,marker:&str,text:String,cancel:&Arc<AtomicBool>)->Result<String,String>{self.inner.repair(base,root,task,marker,text,cancel)}
    }
    impl Io for Fake {
        fn owns_turn(&self,_:&Path,_:&Path,_:&Task)->Result<(),String>{Ok(())}
        fn ask(&self,_:&Account,at:&Path,prompt:String,write:bool,_:Arc<AtomicBool>)->Result<String,AskError>{
            if !write {assert!(!prompt.contains("CLAIM_MARKER"));self.blind.set(self.blind.get()+1);return Ok(json!({"candidates":[{"title":"Wrong greeting","notice":"Persisted greeting is wrong","severity":"high","file":"value.txt","line":1,"steps":["Read value"],"confidence":"high"}]}).to_string());}
            assert!(prompt.contains("CLAIM_MARKER")&&prompt.contains("PROOF STEP"));
            if fs::read_to_string(at.join("value.txt")).unwrap()=="right" {return Ok(json!({"found":false,"why":"The persisted value is correct in this check"}).to_string());}
            fs::create_dir_all(at.join("tests")).unwrap();
            fs::write(at.join("tests/greeting.py"),"from pathlib import Path\nimport sys\ntry:\n assert Path('value.txt').read_text()=='right'\nexcept AssertionError:\n print('1 failed')\n sys.exit(1)\nprint('1 passed')\n").unwrap();
            Ok(json!({"found":true,"test":"tests/greeting.py","title":"Persisted greeting is wrong","controlText":"from pathlib import Path\nassert Path('value.txt').read_text()=='wrong'\nprint('1 passed')\n"}).to_string())
        }
        fn repair(&self,_:&Path,root:&Path,_:&Task,marker:&str,text:String,cancel:&Arc<AtomicBool>)->Result<String,String>{
            assert!(text.contains(marker)&&root.join("tests/greeting.py").is_file());self.repairs.set(self.repairs.get()+1);
            if self.cancel_repair {cancel.store(true,Ordering::Release);return Err("Stopped in fake repair".into());}
            fs::write(root.join("value.txt"),"right").unwrap();Ok("Fixed the greeting".into())
        }
    }
    fn fixture()->(std::path::PathBuf,std::path::PathBuf,Place,Task,Account){
        let base=std::env::temp_dir().join(format!("tx-loop-{}",bridge::new_uuid().unwrap()));let root=base.join("project");fs::create_dir_all(&root).unwrap();fs::write(root.join("value.txt"),"wrong").unwrap();
        assert!(Command::new("git").args(["init","-q"]).current_dir(&root).status().unwrap().success());
        let v:Value=serde_json::from_str(include_str!("../../tests/fixtures/task-records/prepared.json")).unwrap();let mut task:Task=serde_json::from_value(v["tasks"][0].clone()).unwrap();task.revision=challenge::current_revision(&root).unwrap();task.state="queued".into();task.claims=Some(json!({"text":"CLAIM_MARKER","sourceId":"answer","verified":false}));
        let mut policy=v["policy"].clone();policy["command"]=json!(format!("{} {{test}}",if cfg!(windows){"python"}else{"python3"}));policy["check"]=json!("");
        let root=fs::canonicalize(root).unwrap();let place=Place::open(&base,&root).unwrap();let storage=base.join("task-records").join(task_capture::digest(root.to_string_lossy().as_bytes())).join("record");
        settings::write_recovery(&storage,&json!({"tasks":[task],"policy":policy}).to_string()).unwrap();
        let account:Account=serde_json::from_value(json!({"id":"challenger-1","name":"Fake challenger","provider":"claude","authMode":"cli-current"})).unwrap();
        (base,root,place,task,account)
    }
    #[test]fn task_loop_blinds_claims_proves_repairs_retests_and_stops_on_no_finding(){
        let (base,root,place,task,account)=fixture();let io=Fake{repairs:Cell::new(0),blind:Cell::new(0),cancel_repair:false};
        execute_with(&place,&base,&root,&task,&[account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        assert_eq!(io.repairs.get(),1);assert_eq!(io.blind.get(),2);
        let storage=base.join("task-records").join(task_capture::digest(root.to_string_lossy().as_bytes())).join("record");let s:Value=serde_json::from_str(&settings::read_recovery(&storage).unwrap().text).unwrap();
        assert_eq!(s["tasks"][0]["state"],"held");assert_eq!(s["tasks"][0]["proofIds"].as_array().unwrap().len(),1);
        assert_eq!(s["tasks"][0]["passedProofIds"],s["tasks"][0]["proofIds"]);
        assert_eq!(fs::read_to_string(root.join("value.txt")).unwrap(),"right");fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_quota_tries_next_approved_account_and_records_author_fallback(){
        let (base,root,place,task,account)=fixture();let mut author=account.clone();author.id="builder-1".into();author.provider="codex".into();author.name="Author fallback".into();
        let io=Limited{calls:Default::default(),inner:Fake{repairs:Cell::new(0),blind:Cell::new(0),cancel_repair:false}};
        // Put the author first: a non-author must still be preferred.
        execute_with(&place,&base,&root,&task,&[author,account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        assert_eq!(io.calls.borrow()[0],"challenger-1");assert_eq!(io.calls.borrow().iter().filter(|a|a.as_str()=="challenger-1").count(),2);
        let t=task_records::group(&place,&task).unwrap().remove(0);assert_eq!(t.state,"held");assert_eq!(t.testers[0]["status"],"limit");assert_eq!(t.testers[1]["alsoAuthor"],true);assert_eq!(t.capture["testedByAccountId"],"builder-1");
        let ws=Workspace::open(root.to_str().unwrap()).unwrap();let proofs=challenge::run(&base,&ws,&json!({"action":"view"})).unwrap();
        assert!(proofs["list"].as_array().unwrap().iter().all(|p|p["challenger"]=="Author fallback"&&p["provider"]=="codex"));
        assert_eq!(t.budget["repairs"],1);assert_eq!(io.inner.repairs.get(),1);fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_loop_stop_during_repair_never_retests_or_reattacks(){
        let (base,root,place,task,account)=fixture();let io=Fake{repairs:Cell::new(0),blind:Cell::new(0),cancel_repair:true};let cancel=Arc::new(AtomicBool::new(false));
        assert!(execute_with(&place,&base,&root,&task,&[account],cancel.clone(),&io).unwrap_err().contains("Stopped"));assert!(cancel.load(Ordering::Acquire));assert_eq!(io.blind.get(),1);assert_eq!(io.repairs.get(),1);fs::remove_dir_all(base).unwrap();
    }
    /// Two defects in one file, "A" and "B" missing. Each repair adds what the new tests ask for.
    struct Two {prompts:std::cell::RefCell<Vec<&'static str>>,repairs:Cell<u32>,stop_at:usize,second:bool}
    impl Two {fn new(stop_at:usize,second:bool)->Self{Two{prompts:Default::default(),repairs:Cell::new(0),stop_at,second}}}
    impl Io for Two {
        fn owns_turn(&self,_:&Path,_:&Path,_:&Task)->Result<(),String>{Ok(())}
        fn ask(&self,_:&Account,at:&Path,prompt:String,write:bool,cancel:Arc<AtomicBool>)->Result<String,AskError>{
            if !write{self.prompts.borrow_mut().push("read");let all:Vec<_>=["A","B"].iter().map(|n|json!({"title":format!("{n} is missing"),"notice":format!("Symptom {n}"),"severity":"high","file":"value.txt","line":1,"steps":["Read it"],"confidence":"high"})).collect();return Ok(json!({"candidates":all}).to_string());}
            let n=if prompt.contains("Symptom A"){"A"}else{"B"};self.prompts.borrow_mut().push(n);
            if self.prompts.borrow().len()==self.stop_at{cancel.store(true,Ordering::Release);return Err(AskError::Other("Stopped".into()));}
            if n=="B"&&!self.second{return Ok(json!({"found":false,"why":"No useful test"}).to_string());}
            fs::create_dir_all(at.join("tests")).unwrap();
            fs::write(at.join(format!("tests/{n}.py")),format!("from pathlib import Path\nimport sys\nif '{n}' not in Path('value.txt').read_text():\n print('1 failed')\n sys.exit(1)\nprint('1 passed')\n")).unwrap();
            Ok(json!({"found":true,"test":format!("tests/{n}.py"),"controlText":"print('1 passed')\n"}).to_string())
        }
        fn repair(&self,_:&Path,root:&Path,_:&Task,_:&str,_:String,_:&Arc<AtomicBool>)->Result<String,String>{
            self.repairs.set(self.repairs.get()+1);let mut text=fs::read_to_string(root.join("value.txt")).unwrap();
            for n in ["A","B"]{if root.join(format!("tests/{n}.py")).is_file()&&!text.contains(n){text.push_str(n);}}
            fs::write(root.join("value.txt"),text).unwrap();Ok("Fixed".into())
        }
    }
    fn outcomes(t:&Task)->Vec<String>{t.candidates.iter().map(|c|format!("{:?}",c.outcome)).collect()}
    #[test]fn task_repairs_every_proven_defect_and_keeps_to_the_approved_prompts(){
        let (base,root,place,task,account)=fixture();let io=Two::new(0,true);
        execute_with(&place,&base,&root,&task,&[account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        let t=task_records::group(&place,&task).unwrap().remove(0);
        assert_eq!(*io.prompts.borrow(),["read","A","B"]);assert_eq!(io.repairs.get(),2);assert_eq!(fs::read_to_string(root.join("value.txt")).unwrap(),"wrongAB");
        assert_eq!(outcomes(&t),["Proven","Proven"]);assert_eq!(t.budget["attempts"],2);assert_eq!(t.proof_ids.len(),2);
        let mut passed=t.passed_proof_ids.clone();passed.sort();let mut all=t.proof_ids.clone();all.sort();assert_eq!(passed,all);
        assert_eq!(t.state,"fixed");assert!(t.reason.text.contains("prompts"),"{}",t.reason.text);fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_goes_on_after_a_stop_without_reading_again_and_forgets_no_proof(){
        let (base,root,place,task,account)=fixture();let io=Two::new(3,true);
        assert!(execute_with(&place,&base,&root,&task,std::slice::from_ref(&account),Arc::new(AtomicBool::new(false)),&io).is_err());
        let t=task_records::group(&place,&task).unwrap().remove(0);assert_eq!(outcomes(&t),["Proven","NotTried"]);assert_eq!(t.proof_ids.len(),1);assert_eq!(io.repairs.get(),0);
        // The user presses Continue: a new reservation with a new budget.
        task_records::progress(&place,&task,"queued","",|t|t.budget["attempts"]=json!(0)).unwrap();task_records::progress(&place,&task,"queued","",|t|t.budget["readings"]=json!(0)).unwrap();
        let io=Two::new(0,true);execute_with(&place,&base,&root,&task,&[account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        assert_eq!(io.prompts.borrow().first(),Some(&"B"),"no second reading and no second proof of A");assert_eq!(fs::read_to_string(root.join("value.txt")).unwrap(),"wrongAB");
        let t=task_records::group(&place,&task).unwrap().remove(0);assert!(t.proof_ids.iter().all(|p|t.passed_proof_ids.contains(p)));assert_eq!(t.candidates.iter().filter(|c|c.outcome==challenge::Outcome::Proven).count(),2);assert!(io.prompts.borrow().len()<=4);
        fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_with_a_proven_defect_left_is_never_called_held(){
        let (base,root,place,mut task,account)=fixture();let io=Two::new(3,false);task.capture["repairAvailable"]=json!(false);
        task_records::progress(&place,&task,"queued","",|t|t.capture["repairAvailable"]=json!(false)).unwrap();
        assert!(execute_with(&place,&base,&root,&task,std::slice::from_ref(&account),Arc::new(AtomicBool::new(false)),&io).is_err());
        let io=Two::new(0,false);execute_with(&place,&base,&root,&task,&[account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        let t=task_records::group(&place,&task).unwrap().remove(0);assert_eq!(*io.prompts.borrow(),["B"]);assert_eq!(outcomes(&t),["Proven","NotProven"]);assert_eq!(t.state,"broken");assert!(t.passed_proof_ids.is_empty());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]fn task_import_replays_copy_proof_on_parent_before_any_ai_request(){
        let (base,root,place,mut task,account)=fixture();let copy=base.join("source-copy");fs::create_dir(&copy).unwrap();fs::write(copy.join("value.txt"),"wrong").unwrap();
        assert!(Command::new("git").args(["init","-q"]).current_dir(&copy).status().unwrap().success());let ws=Workspace::open(copy.to_str().unwrap()).unwrap();
        let io=Fake{repairs:Cell::new(0),blind:Cell::new(0),cancel_repair:false};
        let proof=Challenge{id:"source-proof".into(),revision:challenge::current_revision(&copy).unwrap(),command:format!("{} {{test}}",if cfg!(windows){"python"}else{"python3"}),..Default::default()};
        let proof=challenge::managed(&base,&ws,proof,Arc::new(AtomicBool::new(false)),&|_,write,at,cancel|if write{io.ask(&account,at,"CLAIM_MARKER PROOF STEP".into(),true,cancel).map_err(|e|format!("{e:?}"))}else{Ok(json!({"candidates":[{"title":"Wrong value","notice":"The value is wrong","severity":"high","file":"value.txt","line":1,"steps":["Read it"],"confidence":"high"}]}).to_string())},&|_|Ok(()),false).unwrap();assert_eq!(proof.state,State::Broken);
        task.scope_root=root.to_string_lossy().into_owned();task.capture["source"]=json!("importAction");task.capture["repairAvailable"]=json!(false);task.capture["importProofs"]=json!([{"id":proof.id,"scopeRoot":copy}]);
        task_records::progress(&place,&task,"queued","",|t|{t.capture=task.capture.clone();t.scope_root=task.scope_root.clone();}).unwrap();
        fs::remove_dir_all(&copy).unwrap(); // Proof bytes survive closing/removing the source folder.
        execute_with(&place,&base,&root,&task,&[account],Arc::new(AtomicBool::new(false)),&io).unwrap();
        assert_eq!(io.blind.get(),0);assert_eq!(io.repairs.get(),0);let result=task_records::group(&place,&task).unwrap().remove(0);assert_eq!(result.state,"broken");
        let replay=challenge::recorded_proof(&base,&root,&result.proof_ids[0]).unwrap();assert_eq!(replay.runs.len(),2);assert!(replay.runs.iter().all(|r|r.exit!=0&&r.kind=="after"&&r.counts.is_some_and(|(_,failed,_)|failed>0)));assert!(!root.join("tests/greeting.py").exists());fs::remove_dir_all(base).unwrap();
    }
}

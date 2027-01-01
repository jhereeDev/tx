import {createConversationView, type TalkHistory} from './talk-history';
import {isAiCommand} from './launch';
import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
type Message={id:number;exchange:number;number:number;from:string;to:string;text:string;at:number;state:'waiting'|'sending'|'delivered'|'read'|'answered'|'cancelled'|'failed';note:string;session?:number;/** Only a prompt from the user in that terminal passes it on. */needsUser?:boolean};
type View={on:boolean;limit:number;messages:Message[];take?:{ids:number[];text:string}|null};
/** The "AIs can talk" switch of this project window. Off until the user switches it on; then it stays on for every project. */
export function createTalk(toggle:HTMLButtonElement,log:HTMLButtonElement,hooks:{/** The AI the user lets lead. */lead?:()=>number|undefined;/** The user switched it, which counts for every project until the next time. */chosen?:(on:boolean)=>void;/** What was chosen last, in any window. */wanted?:()=>boolean;project:()=>string;ready:()=>boolean;sessions:()=>Item[];notice:(message:unknown,error?:boolean)=>void;/** Messages wait for a prompt of the user in this terminal. */needsUser?:(text:string,session:number)=>void;/** That AI is idle with an empty message box. */idle?:(session:number)=>boolean;/** Why an idle delivery is blocked. */blockedReason?:(session:number)=>string|undefined;/** Type a message there and send it. */type?:(session:number,text:string,wanted:()=>boolean)=>Promise<boolean>}){
 const typing=new Set<number>(),blocked=new Map<number,number>();
 const told=new Set<number>();
 let on=false,messages:Message[]=[],timer:ReturnType<typeof setTimeout>|undefined,chain:Promise<void>=Promise.resolve(),generation=0,/** Off was asked for, and counts at once: the backend confirms it later. */stopping=false,stops=0,repaint:(()=>void)|undefined;
 function paint(){
  toggle.setAttribute('aria-pressed',String(on));toggle.textContent=on?'AIs can talk: on':'AIs can talk';toggle.disabled=!hooks.project();
  toggle.title=on?'Stop messages between AIs. Waiting messages are cancelled.':'Let the AIs of a project message each other. It stays on, also in other projects, until you switch it off';
  log.hidden=!hooks.project();log.textContent='Messages';repaint?.();
 }
 /** Once per terminal, as long as a message it was told about still waits there. */
 function tellUser(){
  const waiting=messages.filter(m=>m.state==='waiting'&&m.session!==undefined);
  for(const id of told)if(!waiting.some(m=>m.id===id))told.delete(id);
  for(const id of blocked.keys())if(!waiting.some(m=>m.session===id&&m.needsUser))blocked.delete(id);
  for(const m of waiting)if(m.needsUser&&(typing.has(m.session!)||hooks.idle?.(m.session!)))void pass(m.session!);
  else if(m.needsUser&&!told.has(m.id)){
   // Usually it is only a moment, and then nobody has to do anything.
   const since=blocked.get(m.session!)??Date.now();blocked.set(m.session!,since);if(Date.now()-since<4000)continue;
   const known=waiting.some(x=>x.session===m.session&&told.has(x.id));told.add(m.id);if(!known){const reason=hooks.blockedReason?.(m.session!);hooks.needsUser?.(reason?`A message waits for ${m.to}: ${reason}`:`${m.to} has a message from ${m.from}. Send ${m.to} any prompt to pass it on.`,m.session!);}}
 }
 /** An AI that takes messages in no other way gets them typed into its prompt. */
 async function pass(session:number){
  if(typing.has(session)||!hooks.type||stopping)return;typing.add(session);const own=stops,wanted=()=>on&&!stopping&&own===stops;let ids:number[]|undefined,done=false;
  try{
   const take=(await sync(undefined,{take:session}))?.take;if(!take)return;ids=take.ids;
   done=wanted()&&await hooks.type(session,take.text,wanted);
  }catch{/* It keeps waiting, and the next round tries again. */}
  finally{if(ids)await sync(undefined,{typed:{ids,done}}).catch(()=>{});typing.delete(session);}
 }
 function sync(change?:boolean,more:object={}):Promise<View|undefined>{
  const own=generation,run=async()=>{
   if(own!==generation||!hooks.project()||change===undefined&&!on)return;
   const open=hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login&&isAiCommand(t.profile.command));
   let view:View|undefined;
   const entered=open.filter(t=>t.entered);entered.forEach(t=>{t.entered=false;});
   try{
    view=await invoke<View>('terminal_talk',{given:{...more,on:change,lead:open.find(t=>hooks.lead?.()===t.id)?.id,members:open.map(t=>({id:t.id,name:t.profile.label,status:t.status,entered:entered.includes(t)}))}});
    if(own!==generation)return;on=view.on;messages=view.messages;tellUser();
   }catch(e){
    entered.forEach(t=>{t.entered=true;});if(own!==generation)return;
    // Showing "on" without knowing would be worse than stopping: the backend sends only what it was told about.
    if(change===undefined&&on){on=false;void invoke('terminal_talk',{given:{on:false,members:[]}}).catch(()=>{});}
    paint();throw e;
   }
   paint();return view;
  };
  const result=chain.then(run);chain=result.then(()=>{},()=>{});return result;
 }
 function schedule(){clearTimeout(timer);if(on)timer=setTimeout(()=>void (hooks.wanted?.()===false?follow():sync()).catch(e=>hooks.notice(`AIs stopped talking: ${e}`,true)).finally(schedule),1000);}
 /** Applies what was chosen before or in another window. It is not written again, so a failure here never forgets it. */
 async function follow(){const next=hooks.wanted?.();if(next!==undefined&&next!==(on&&!stopping))await set(next,false);}
 async function set(next:boolean,choice=true){
  if(next&&!hooks.ready())return;
  if(choice)hooks.chosen?.(next);
  stopping=!next;if(!next)stops++;
  try{await sync(next);if(on===next)hooks.notice(on?`Your AIs can message each other now. The lead hands out work, and an idle AI starts on it by itself.`:'AIs can no longer message each other.');}catch(e){if(next&&choice)hooks.chosen?.(false);hooks.notice(e,true);}
  schedule();
 }
 toggle.onclick=()=>void set(!on);
 log.onclick=()=>{
  const project=hooks.project();let closed=false,revision=0,mutating=false,historyRev:string|undefined,poll:ReturnType<typeof setTimeout>|undefined;
  const read=async(given:object={})=>{if(closed||project!==hooks.project())throw Error('The project changed. Open Messages again.');return await invoke<TalkHistory>('terminal_talk_history',{given:{...given,project}});};
  const viewer=createConversationView({remove:async(exchange)=>{revision++;mutating=true;try{return await read(exchange?{delete:exchange}:{deleteAll:true});}finally{revision++;mutating=false;}},notice:e=>hooks.notice(e,true)});
  const refresh=async()=>{const own=revision;try{if(mutating)return;const next=await read({after:historyRev});if(!closed&&own===revision&&project===hooks.project()&&next){historyRev=next.rev;if(next.unchanged)viewer.recovered();else viewer.update(next);}}catch(e){if(!closed)viewer.error(e);}finally{if(!closed)poll=setTimeout(()=>void refresh(),1500);}};
  repaint=()=>{if(project!==hooks.project())dialog.close();};
  const dialog=createDialog({id:'talk-dialog',title:'Messages between your AIs',description:'Saved on this device for up to 30 days. Messages can contain private text.',body:viewer.element,actions:[...(on?[{id:'talk-stop',label:'Stop messages',variant:'danger' as const,run:()=>set(false)}]:[]),{id:'talk-close',label:'Close',cancel:true}],onClose:()=>{closed=true;clearTimeout(poll);repaint=undefined;viewer.destroy();dialog.destroy();}});
  dialog.open();void refresh();
 };
 paint();
 return {paint,on:()=>on,set,
  /** Before the project changes. */
  follow,async leave(){const was=on;stopping=true;stops++;if(was)await sync(false).catch(()=>{});generation++;on=false;stopping=false;messages=[];clearTimeout(timer);paint();}};
}

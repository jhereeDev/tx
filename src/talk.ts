import {isAiCommand} from './launch';
import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
type Message={id:number;exchange:number;number:number;from:string;to:string;text:string;at:number;state:'waiting'|'sending'|'delivered'|'cancelled'|'failed';note:string;session?:number;/** Only a prompt from the user in that terminal passes it on. */needsUser?:boolean};
type View={on:boolean;limit:number;messages:Message[];take?:{ids:number[];text:string}|null};
const stateLabel:Record<Message['state'],string>={waiting:'Waiting',sending:'Sending',delivered:'Delivered',cancelled:'Cancelled',failed:'Not delivered'};
/** The "AIs can talk" switch of this project window. Off until the user switches it on; then it stays on for every project. */
export function createTalk(toggle:HTMLButtonElement,log:HTMLButtonElement,hooks:{/** The AI the user lets lead. */lead?:()=>number|undefined;/** The user switched it, which counts for every project until the next time. */chosen?:(on:boolean)=>void;/** What was chosen last, in any window. */wanted?:()=>boolean;project:()=>string;ready:()=>boolean;sessions:()=>Item[];notice:(message:unknown,error?:boolean)=>void;/** Messages wait for a prompt of the user in this terminal. */needsUser?:(text:string,session:number)=>void;/** That AI is idle with an empty message box. */idle?:(session:number)=>boolean;/** Type a message there and send it. */type?:(session:number,text:string,wanted:()=>boolean)=>Promise<boolean>}){
 const typing=new Set<number>(),blocked=new Map<number,number>();
 const told=new Set<number>();
 let on=false,limit=6,messages:Message[]=[],timer:ReturnType<typeof setTimeout>|undefined,chain:Promise<void>=Promise.resolve(),generation=0,/** Off was asked for, and counts at once: the backend confirms it later. */stopping=false,stops=0,repaint:(()=>void)|undefined;
 function paint(){
  toggle.setAttribute('aria-pressed',String(on));toggle.textContent=on?'AIs can talk: on':'AIs can talk';toggle.disabled=!hooks.project();
  toggle.title=on?'Stop messages between AIs. Waiting messages are cancelled.':'Let the AIs of a project message each other. It stays on, also in other projects, until you switch it off';
  log.hidden=!messages.length;log.textContent=`Messages ${messages.length}`;repaint?.();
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
   const known=waiting.some(x=>x.session===m.session&&told.has(x.id));told.add(m.id);if(!known)hooks.needsUser?.(`${m.to} has a message from ${m.from}. Send ${m.to} any prompt to pass it on.`,m.session!);}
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
    if(own!==generation)return;on=view.on;limit=view.limit;messages=view.messages;tellUser();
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
  try{await sync(next);if(on===next)hooks.notice(on?`Your AIs can message each other now, up to ${limit} messages for each thing you ask. An idle AI starts on a message by itself.`:'AIs can no longer message each other.');}catch(e){if(next&&choice)hooks.chosen?.(false);hooks.notice(e,true);}
  schedule();
 }
 toggle.onclick=()=>void set(!on);
 log.onclick=()=>{
  const body=document.createElement('div');body.className='talk-log';
  repaint=()=>{
   const end=body.scrollHeight-body.scrollTop-body.clientHeight<30;body.replaceChildren();
   for(const m of messages){
    const card=document.createElement('article'),head=document.createElement('header'),who=document.createElement('strong'),info=document.createElement('span'),text=document.createElement('p');card.dataset.state=m.state;
    who.textContent=`${m.from} → ${m.to}`;info.textContent=`${new Date(m.at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})} · ${m.number}${m.number>limit?'':` of ${limit}`} · ${stateLabel[m.state]}`;text.textContent=m.text;head.append(who,info);card.append(head,text);
    if(m.note){const note=document.createElement('small');note.textContent=m.note;card.append(note);}
    body.append(card);
   }
   if(end)body.scrollTop=body.scrollHeight;
  };
  const dialog=createDialog({id:'talk-dialog',title:'Messages between your AIs',description:'Kept only while this window is open.',body,actions:[...(on?[{id:'talk-stop',label:'Stop messages',variant:'danger' as const,run:()=>set(false)}]:[]),{id:'talk-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialog.destroy();}});
  repaint();dialog.open();body.scrollTop=body.scrollHeight;
 };
 paint();
 return {paint,on:()=>on,set,
  /** Before the project changes. */
  follow,async leave(){const was=on;stopping=true;stops++;if(was)await sync(false).catch(()=>{});generation++;on=false;stopping=false;messages=[];clearTimeout(timer);paint();}};
}

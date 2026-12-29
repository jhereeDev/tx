import {isAiCommand} from './launch';
import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
type Message={id:number;exchange:number;number:number;from:string;to:string;text:string;at:number;state:'waiting'|'sending'|'delivered'|'cancelled'|'failed';note:string;session?:number;/** Only a prompt from the user in that terminal passes it on. */needsUser?:boolean};
type View={on:boolean;limit:number;messages:Message[]};
const stateLabel:Record<Message['state'],string>={waiting:'Waiting',sending:'Sending',delivered:'Delivered',cancelled:'Cancelled',failed:'Not delivered'};
/** The "AIs can talk" switch of this project window. It starts off, and ends with the project or the window. */
export function createTalk(toggle:HTMLButtonElement,log:HTMLButtonElement,hooks:{project:()=>string;ready:()=>boolean;sessions:()=>Item[];notice:(message:unknown,error?:boolean)=>void;/** Messages wait for a prompt of the user in this terminal. */needsUser?:(text:string,session:number)=>void}){
 const told=new Set<number>();
 let on=false,limit=6,messages:Message[]=[],timer:ReturnType<typeof setTimeout>|undefined,chain:Promise<void>=Promise.resolve(),generation=0,repaint:(()=>void)|undefined;
 function paint(){
  toggle.setAttribute('aria-pressed',String(on));toggle.textContent=on?'AIs can talk: on':'AIs can talk';toggle.disabled=!hooks.project();
  toggle.title=on?'Stop messages between AIs. Waiting messages are cancelled.':'Let the AIs open in this project message each other until you switch it off or close the project';
  log.hidden=!messages.length;log.textContent=`Messages ${messages.length}`;repaint?.();
 }
 /** Once per terminal, as long as a message it was told about still waits there. */
 function tellUser(){
  const waiting=messages.filter(m=>m.state==='waiting'&&m.session!==undefined);
  for(const id of told)if(!waiting.some(m=>m.id===id))told.delete(id);
  for(const m of waiting)if(m.needsUser&&!told.has(m.id)){const known=waiting.some(x=>x.session===m.session&&told.has(x.id));told.add(m.id);if(!known)hooks.needsUser?.(`${m.to} has a message from ${m.from}. Send ${m.to} any prompt to pass it on.`,m.session!);}
 }
 function sync(change?:boolean){
  const own=generation,run=async()=>{
   if(own!==generation||!hooks.project()||change===undefined&&!on)return;
   const open=hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login&&isAiCommand(t.profile.command));
   const entered=open.filter(t=>t.entered);entered.forEach(t=>{t.entered=false;});
   try{
    const view=await invoke<View>('terminal_talk',{given:{on:change,members:open.map(t=>({id:t.id,name:t.profile.label,status:t.status,entered:entered.includes(t)}))}});
    if(own!==generation)return;on=view.on;limit=view.limit;messages=view.messages;tellUser();
   }catch(e){
    entered.forEach(t=>{t.entered=true;});if(own!==generation)return;
    // Showing "on" without knowing would be worse than stopping: the backend sends only what it was told about.
    if(change===undefined&&on){on=false;void invoke('terminal_talk',{given:{on:false,members:[]}}).catch(()=>{});}
    paint();throw e;
   }
   paint();
  };
  const result=chain.then(run);chain=result.catch(()=>{});return result;
 }
 function schedule(){clearTimeout(timer);if(on)timer=setTimeout(()=>void sync().catch(e=>hooks.notice(`AIs stopped talking: ${e}`,true)).finally(schedule),1000);}
 async function set(next:boolean){
  if(next&&!hooks.ready())return;
  try{await sync(next);if(on===next)hooks.notice(on?`Your AIs can message each other now, up to ${limit} messages for each thing you ask.`:'AIs can no longer message each other.');}catch(e){hooks.notice(e,true);}
  schedule();
 }
 toggle.onclick=()=>void set(!on);
 log.onclick=()=>{
  const body=document.createElement('div');body.className='talk-log';
  repaint=()=>{
   const end=body.scrollHeight-body.scrollTop-body.clientHeight<30;body.replaceChildren();
   for(const m of messages){
    const card=document.createElement('article'),head=document.createElement('header'),who=document.createElement('strong'),info=document.createElement('span'),text=document.createElement('p');card.dataset.state=m.state;
    who.textContent=`${m.from} → ${m.to}`;info.textContent=`${new Date(m.at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})} · ${m.number} of ${limit} · ${stateLabel[m.state]}`;text.textContent=m.text;head.append(who,info);card.append(head,text);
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
  async leave(){const was=on;if(was)await sync(false).catch(()=>{});generation++;on=false;messages=[];clearTimeout(timer);paint();}};
}

import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
/** `ask`: the handoff is written, and the user starts the fresh session. `auto`: TX does that too. */
export type FreshMode='off'|'ask'|'auto';
type View={id:number;tokens:number;point:number;busy:boolean;/** When the new handoff was saved. */ready:number|null;missed:boolean;parts:number};
type Part={part:number;at:number;summary:string|null};
const MODE='ax.fresh.v1',NAMES:Record<FreshMode,string>={off:'off',ask:'I start it',auto:'by itself'};
/** How long a new session may take to show its message box, for example behind a question about trust. */
const START=120_000;
const thousands=(n:number)=>`${Math.round(n/1000)}K`;
/**
 * Continues work in a fresh session before a chat is full. The size and the handoff come from Claude's hooks, so this only
 * looks. Nothing is stopped before TX has the text for the next session, and never while the AI works or the user types.
 */
export function createFresh(hooks:{sessions:()=>Item[];can:()=>boolean;idle:(id:number)=>boolean;/** Which project is open. */project:()=>string;/** Types for the user and sends it, as long as `wanted`. */send:(id:number,text:string,wanted:()=>boolean)=>Promise<string>;/** Leaves it in the message box. */insert:(id:number,text:string)=>Promise<void>;/** `prepare` gives the text, or nothing when this may not happen any more. It is asked right before the stop. */replace:(item:Item,prepare:()=>Promise<string|undefined>)=>Promise<{next:Item;text:string}|undefined>;moved:(from:number,to:number)=>void;notice:(message:unknown,error?:boolean)=>void;tell:(text:string,tone:'attention'|'done',id:number,action?:{label:string;run:()=>void})=>void}){
 let views=new Map<number,View>(),busy=false;
 const told=new Map<number,string>(),moving=new Set<number>(),placing=new Set<number>();
 /** The text for a session that did not show its message box yet. */
 const waiting=new Map<number,string>();
 /** The handoff is in the message box: how many prompts the user had sent there. Messages of other AIs wait until it is out. */
 const unsent=new Map<number,number>();
 const free=(id:number)=>{unsent.delete(id);void ask({action:'stay',id}).catch(()=>{});};
 const mode=():FreshMode=>{const m=localStorage.getItem(MODE);return m==='off'||m==='auto'?m:'ask';};
 const name=(t:Item)=>t.displayName??t.profile.label;
 const find=(id:number)=>hooks.sessions().find(t=>t.id===id);
 const ask=<T>(given:object)=>invoke<T>('terminal_fresh',{given});
 const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
 function button(title:HTMLElement,kind:string){let b=title.querySelector<HTMLButtonElement>('.'+kind);if(!b){b=document.createElement('button');b.type='button';b.className=kind;title.insertBefore(b,title.querySelector('.pane-focus'));}return b;}
 function paint(){
  for(const t of hooks.sessions()){
   const title=t.host.querySelector<HTMLElement>('.terminal-pane-title'),v=views.get(t.id);if(!title)continue;
   const parts=v?.parts??1,offered=waiting.has(t.id)?'Insert handoff':v?.ready&&!v.busy&&!moving.has(t.id)?'Continue fresh':'';
   if(parts>1){const b=button(title,'pane-part');b.textContent=`Part ${parts}`;b.title='This work went on in a fresh session. Click for the earlier handoffs.';b.onclick=()=>void show(t.id);}else title.querySelector('.pane-part')?.remove();
   if(offered){const b=button(title,'pane-fresh');b.textContent=offered;b.title=waiting.has(t.id)?'Puts the handoff into the message box. You press Enter.':'Opens a fresh session with the saved handoff. You press Enter.';b.onclick=()=>void(waiting.has(t.id)?place(t.id):go(t.id,false));}else title.querySelector('.pane-fresh')?.remove();
  }
 }
 /** A CLI draws its message box anew when it loses the focus, for example to this button. So look a few times. */
 async function settled(id:number){for(let i=0;i<8;i++){if(hooks.idle(id))return true;await new Promise(r=>setTimeout(r,200));}return false;}
 async function place(id:number){const text=waiting.get(id),t=find(id);if(!text||!t||placing.has(id))return;placing.add(id);if(!await settled(id)){placing.delete(id);hooks.notice(`Empty the message box of ${name(t)} first, or answer its question.`,true);return;}try{const before=t.prompts??0;await hooks.insert(id,text);waiting.delete(id);unsent.set(id,before);paint();hooks.notice(`The handoff is in the message box of ${name(t)}. Press Enter to continue.`);}catch(e){hooks.notice(plain(e),true);}finally{placing.delete(id);}}
 async function go(id:number,auto:boolean){
  const source=find(id);if(!source||moving.has(id))return;
  if(!hooks.can()){if(!auto)hooks.notice('Wait until the project is open.',true);return;}
  const busyNow=()=>{if(!auto)hooks.notice(`${name(source)} is not free. Wait for its answer, and empty its message box.`,true);};
  moving.add(id);if(!await settled(id)){moving.delete(id);busyNow();return;}paint();const project=hooks.project(),here=()=>hooks.project()===project&&hooks.can(),wanted=()=>here()&&(!auto||mode()==='auto');
  let asked=false,replaced=false;
  try{
   const ready=views.get(id)?.ready,done=await hooks.replace(source,async()=>{
    if(!wanted()||!await settled(id))return;asked=true;const text=await ask<string>({action:'text',id,ready}),v=views.get(id);
    // Meanwhile the user or another AI may have begun something, or the user switched this off.
    return text&&wanted()&&ready&&v?.ready===ready&&!v.busy&&hooks.idle(id)?text:undefined;
   });
   if(!done){busyNow();return;}replaced=true;const {next,text}=done;waiting.set(next.id,text);views.delete(id);
   await ask({action:'link',from:id,to:next.id}).catch(e=>hooks.notice(`The earlier handoffs will not be listed: ${plain(e)}`,true));
   hooks.moved(id,next.id);void update();
   const touched=next.touched;for(const until=Date.now()+START;Date.now()<until&&here()&&next.running&&!next.removed&&waiting.has(next.id)&&next.touched===touched&&!hooks.idle(next.id);)await new Promise(r=>setTimeout(r,300));
   if(!here()||!next.running||next.removed||!waiting.has(next.id))return;
   if(next.touched!==touched||!hooks.idle(next.id)){paint();hooks.tell(`A fresh session of ${name(next)} is open. Answer its question first, then click “Insert handoff”.`,'attention',next.id);return;}
   if(!auto){await place(next.id);return;}
   if(placing.has(next.id))return;placing.add(next.id);const before=next.prompts??0,sent=await hooks.send(next.id,text,wanted).finally(()=>placing.delete(next.id));
   if(sent==='refused'){paint();hooks.tell(`A fresh session of ${name(next)} is open. Click “Insert handoff” there to continue.`,'attention',next.id);return;}
   waiting.delete(next.id);if(sent==='sent')free(next.id);else unsent.set(next.id,before);if(sent==='sent')hooks.tell(`${name(next)} went on in a fresh session, because its chat was nearly full.`,'done',next.id,{label:'Handoffs',run:()=>void show(next.id)});
  }catch(e){hooks.notice(`No fresh session was started: ${plain(e)}`,true);}
  finally{if(asked&&!replaced)void ask({action:'stay',id}).catch(()=>{});moving.delete(id);paint();}
 }
 async function update(){
  for(const [id,before] of unsent){const t=find(id);if(!t||(t.prompts??0)>before)free(id);}
  if(busy||!hooks.can())return;const open=hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login&&t.profile.command==='claude');
  if(!open.length){if(views.size){views.clear();paint();}return;}
  busy=true;
  try{
   const list=await ask<View[]>({action:'view',ids:open.map(t=>t.id),mode:mode()});if(!Array.isArray(list))return;views=new Map(list.map(v=>[v.id,v]));
   for(const id of waiting.keys())if(!find(id)){waiting.delete(id);free(id);}
   paint();
   for(const v of list){
    const t=find(v.id);if(!t||moving.has(v.id))continue;
    if(v.ready&&!v.busy&&mode()==='auto')void go(v.id,true);
    const state=v.ready?`ready ${v.ready}`:v.missed?'missed':'';if(told.get(v.id)===state)continue;told.set(v.id,state);
    if(v.ready&&mode()!=='auto')hooks.tell(`The chat of ${name(t)} is nearly full (${thousands(v.tokens)} tokens). Its handoff is saved.`,'attention',v.id,{label:'Continue fresh',run:()=>void go(v.id,false)});
    if(v.missed)hooks.tell(`${name(t)} did not save a handoff, so its chat goes on. TX asks again later.`,'attention',v.id);
   }
  }catch{/* Work goes on without it. */}finally{busy=false;}
 }
 /** The user wants it now, whatever the size. */
 async function now(id:number|undefined){
  const t=id===undefined?undefined:find(id);if(!t||t.profile.command!=='claude'||!t.running){hooks.notice('Choose a running Claude terminal first.',true);return;}
  if(waiting.has(t.id)){await place(t.id);return;}if(views.get(t.id)?.ready){await go(t.id,false);return;}
  if(!await settled(t.id)){hooks.notice(`${name(t)} is not free. Wait for its answer, and empty its message box.`,true);return;}
  try{if(mode()==='off')throw Error('Fresh sessions are off. Switch them on in the command list first.');const text=await ask<string>({action:'ask',id:t.id});if(await hooks.send(t.id,text,()=>true)==='sent')hooks.notice(`${name(t)} writes the handoff. Then you can continue fresh.`);}catch(e){hooks.notice(plain(e),true);}
 }
 async function show(id:number,only?:number){
  const t=find(id);if(!t)return;let parts:Part[];try{parts=await ask<Part[]>({action:'parts',id})??[];}catch(e){hooks.notice(plain(e),true);return;}
  const body=document.createElement('div');body.className='fresh-parts';if(!parts.length)body.textContent='This work is still in its first session.';
  for(const p of [...parts].reverse()){
   const row=document.createElement('details'),head=document.createElement('summary'),text=document.createElement('pre');row.open=only===undefined?p===parts.at(-1):p.part===only;
   head.textContent=`Handoff ${p.part} · ${new Date(p.at*1000).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`;text.textContent=p.summary??'This handoff is no longer saved.';row.append(head,text);body.append(row);
  }
  const dialog=createDialog({id:'fresh-dialog',title:`${name(t)} · part ${parts.length+1}`,description:'Each fresh session began with the handoff of the one before it.',body,actions:[{id:'fresh-close',label:'Close',cancel:true}],onClose:()=>dialog.destroy()});dialog.open();
 }
 setInterval(()=>void update(),3000);
 return {update,now,show,count:(id:number)=>views.get(id)?.parts??1,parts:async(id:number)=>(await ask<Part[]>({action:'parts',id})??[]).map(({part,at})=>({part,at})),mode,label:()=>NAMES[mode()],/** off, I start it, by itself. */next(){const all:FreshMode[]=['ask','auto','off'],m=all[(all.indexOf(mode())+1)%3];localStorage.setItem(MODE,m);void update();return m;}};
}

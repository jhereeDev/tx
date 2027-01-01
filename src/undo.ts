import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {gitBusy} from './git-view';
import type {Item} from './terminals';
import './undo.css';
type Reason={code:string;text:string};
type Chat={mode:string;text:string};
type Point={id:string;sessionId:number;copyName?:string|null;created:number;state:'capturing'|'ready'|'unavailable'|'applied'|'interrupted';reason:Reason;ambiguous:boolean;chat:Chat;/** Not a prompt, but files that the user put back. */undo?:boolean};
type Entry={path:string;change:'modified'|'created'|'deleted';eligible:boolean;selected:boolean;reason:Reason};
type Preview={previewId:string;pointId:string;expiresAt:number;files:Entry[];chat:Chat;reason:Reason};
type Result={state:string;restored:string[];left:{path:string;reason:Reason|string}[];undoPointId?:string|null;chat:Chat;noticePending:boolean};
type Hooks={project:()=>string;sessions:()=>Item[];notice:(message:unknown,error?:boolean)=>void};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const count=(n:number)=>`${n} ${n===1?'file':'files'}`;
/** What happens to the file, not what the AI did to it. */
const BACK={modified:'goes back to how it was',created:'new, will be removed',deleted:'comes back'};
const SHARED='TX cannot tell which AI changed these files. Choose only the ones you want to put back.';
const say=(r:Reason|string)=>typeof r==='string'?r:r.text;

/** Takes back the files that changed during one prompt. The words of a prompt stay in this window only. */
export function createUndo(hooks:Hooks){
 // Once for each AI and reason. An AI that never tells when it is done would say it at every prompt.
 const told=new Map<number,string>(),without=(id:number,why:string)=>{if(told.get(id)===why)return;told.set(id,why);hooks.notice('This prompt cannot be undone: '+why,true);};
 const words=new Map<string,string>(),last=new WeakMap<Item,string>();
 const call=<T>(given:object)=>invoke<T>('prompt_undo',{given});
 /** A separate copy keeps its own points. The project itself has no name. */
 const at=(copy?:string|null)=>copy?{copyName:copy}:{};
 /** Called before every prompt. It never keeps the user from sending one. */
 async function before(item:Item){
  // Typed straight into the terminal, a prompt has no words here, and those of the message before would be wrong.
  const said=item.said!==last.get(item)?item.said:undefined;if(item.said)last.set(item,item.said);
  try{const made=await call<{pointId?:string|null;reason?:Reason}|null>({action:'beforePrompt',sessionId:item.id});if(made?.pointId){if(said){words.set(made.pointId,said);if(words.size>100)words.delete(words.keys().next().value!);}}else without(item.id,made?.reason?.text||'TX could not save the files before this prompt.');}
  catch(e){without(item.id,e instanceof Error?e.message:String(e));}
 }
 /** Closes the point of a prompt that is finished. */
 const scan=(item?:Item)=>call({action:'scan',...at(item?.profile.copy)}).then(()=>{},()=>{/* The next one tries again. */});
 function show(){
  if(document.querySelector('#undo-dialog[open]'))return;
  const own=hooks.project(),body=node('div','','undo');let points:Point[]=[],plan:(Preview&{copy?:string|null})|undefined,done:(Result&{copy?:string|null})|undefined,busy=false,closed=false;
  const dialog=createDialog({id:'undo-dialog',title:'Undo a prompt',description:'Puts back the files that changed during one prompt. Files that changed again since then stay as they are.',body,actions:[{id:'undo-close',label:'Close',cancel:true}],onClose:()=>{closed=true;clearInterval(watch);}});
  const watch=window.setInterval(()=>{if(!closed&&own!==hooks.project())dialog.close();},300);
  const act=async(run:()=>Promise<void>,focus:string)=>{
   if(busy)return;busy=true;dialog.setError('');dialog.setPending(true);let failed:unknown;
   try{await run();if(own!==hooks.project()){dialog.setPending(false);dialog.close();return;}}catch(e){failed=e;}
   finally{busy=false;dialog.setPending(false);}
   if(closed)return;paint();if(failed)dialog.setError(String(failed).replace(/^Error: /,''));
   (body.querySelector<HTMLElement>(focus)??body.querySelector<HTMLElement>('button'))?.focus();
  };
  const button=(label:string,run:()=>Promise<void>,focus:string,primary=false,id='')=>{const b=node('button',label,`ax-button ax-button-${primary?'primary':'secondary'}`);b.type='button';if(id)b.id=id;b.onclick=()=>void act(run,focus);return b;};
  const load=async()=>{const places=[...new Set([undefined,...hooks.sessions().map(t=>t.profile.copy||undefined)])],all:Point[]=[];
   for(const copy of places)try{const got=await call<{points?:Point[]}|null>({action:'scan',...at(copy)});all.push(...(got?.points??[]).map(p=>({...p,copyName:copy??null})));}catch(e){if(!copy)throw e;/* A copy that is gone has nothing to undo. */}
   points=all.sort((a,b)=>b.created-a.created);};
  const look=(id:string,copy?:string|null)=>async()=>{done=undefined;plan=undefined;plan={...await call<Preview>({action:'preview',pointId:id,...at(copy)}),copy};};
  const name=(p:Point)=>hooks.sessions().find(t=>t.id===p.sessionId)?.profile.label??'A closed AI';
  function files(now:Preview&{copy?:string|null}){
   const box=node('div','','undo-plan'),shared=points.find(p=>p.id===now.pointId)?.ambiguous,free=now.files.filter(f=>f.eligible),picked=new Set(free.filter(f=>f.selected).map(f=>f.path));
   if(!now.files.length)box.append(node('p','No file changed during this prompt.'));
   if(shared&&free.length)box.append(node('p',SHARED,'undo-warn'));
   const go=button('',async()=>{if(gitBusy())throw Error('Git is still working. Wait until it finishes, then put the files back.');done={...await call<Result>({action:'apply',previewId:now.previewId,paths:free.map(f=>f.path).filter(p=>picked.has(p)),confirmed:true,...at(now.copy)}),copy:now.copy};plan=undefined;await load().catch(()=>{});},'#undo-result',true,'undo-apply');
   const label=()=>{go.textContent=picked.size?`Put back ${count(picked.size)}`:'Choose a file first';go.disabled=!picked.size;};
   for(const f of now.files){
    const row=node(f.eligible?'label':'div','','undo-file'),text=node('span');
    if(f.eligible){const tick=node('input');tick.type='checkbox';tick.checked=picked.has(f.path);tick.onchange=()=>{if(tick.checked)picked.add(f.path);else picked.delete(f.path);label();};row.append(tick);}
    text.append(node('strong',f.path),node('small',f.eligible?BACK[f.change]:say(f.reason)));row.append(text);box.append(row);
   }
   if(free.length){label();box.append(node('p',now.chat.text,'undo-chat'),go);}
   return box;
  }
  function paint(){
   body.replaceChildren();
   if(done){
    const now=done,box=node('div','','undo-result');box.id='undo-result';box.tabIndex=-1;box.setAttribute('role','status');
    box.append(node('strong',now.restored.length?`${count(now.restored.length)} put back`:'Nothing was put back'));
    if(now.restored.length)box.append(node('p',now.restored.join(', ')));
    for(const l of now.left)box.append(node('p',`${l.path} stays as it is. ${say(l.reason)}`,'undo-warn'));
    if(now.restored.length)box.append(node('p',now.noticePending?'The AI still remembers this prompt. TX tells it with your next prompt which files were put back.':now.chat.text,'undo-chat'));
    if(now.undoPointId&&now.restored.length)box.append(button('Undo this again',look(now.undoPointId,now.copy),'#undo-apply'));
    body.append(box);
   }
   // Putting back what was put back is a plan without a row of its own.
   if(plan&&!points.some(p=>p.id===plan!.pointId))body.append(files(plan));
   if(!points.length){body.append(node('p','No prompt to undo yet. TX remembers your files each time you send a prompt from now on.'));return;}
   for(const p of points){
    const card=node('article','','undo-point'),head=node('div','','undo-head'),text=node('span'),open=plan?.pointId===p.id;card.dataset.point=p.id;
    text.append(node('strong',p.undo?'You put files back':words.get(p.id)??'Typed in the terminal'),node('small',[name(p),p.copyName?`copy ${p.copyName}`:'',new Date(p.created*1000).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})].filter(Boolean).join(' · ')));head.append(text);
    if(p.state==='ready')head.append(open?button('Hide files',async()=>{plan=undefined;},`[data-point="${p.id}"] button`):button('See files',look(p.id,p.copyName),'#undo-apply'));
    card.append(head);if(p.state!=='ready')card.append(node('p',p.reason.text,'undo-chat'));
    if(open)card.append(files(plan!));body.append(card);
   }
  }
  body.append(node('p','Looking…'));dialog.open();void act(load,'button');
 }
 return {show,before,scan};
}

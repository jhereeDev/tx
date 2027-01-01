import {invoke} from '@tauri-apps/api/core';
import type {Command} from './palette';
/** now: at once. confirm: one click of the user. user: TX only opens the place, the user finishes it. */
export type Level='now'|'confirm'|'user';
type Arg={type:'string'|'number'|'boolean'|'choice';choices?:string[];required?:boolean;max?:number};
type Given=Record<string,string|number|boolean>;
/** What an AI can ask for. `run` may answer with a sentence for the AI and the user. */
export type Action={id:string;label:string;detail?:string;level:Level;args?:Record<string,Arg>;value?:string|number|boolean;/** What the card says will change. */effect?:(given:Given)=>string;run:(given:Given)=>unknown;/** Puts back what `run` changed. */undo?:(given:Given)=>unknown};
type Request={request:string;id:string;label:string;args:Given;why:string;from:{id:number;name:string};level:Level;expires:number};
/** Harmless, and easy to put back. Everything that is not named here needs a click. */
const NOW=new Set(['whats-new','launch-choose','team','race-compare','reading','local-ai','usage','shared-setup','terminal-find','next-ai','agents','files-side','view-one','view-all-chat','view-all-terminal','zoom','grid','watch-all','maximize','panel-bottom','panel-left','panel-right','checkpoint','review','git','site','file','search','settings','keys','sidebar','panel']);
/** Passwords, keys and sign-in are typed by the user only. */
const USER=new Set(['easy-setup','add-account','secret','deepgram']);
/** A switch gets its value from the AI instead of being turned over. Which side of it is harmless. */
const SWITCHES:Record<string,'both'|'on'|'none'>={autostart:'none',reopen:'both',talk:'none',recording:'on',builds:'none',awake:'both',notify:'on','checkpoints-auto':'on'};
/** Not offered: they hold names of other projects or depend on what the user is doing this moment. */
const hidden=(id:string)=>/[\\/]/.test(id)||/^(send-\d|open-|window-)/.test(id)&&!['open-folder','open-wsl'].includes(id);
/** The command list of the user as actions for the AIs. One list, two readers. */
export function fromCommands(read:()=>Command[]):Action[]{
 return read().filter(c=>!hidden(c.id)).map(c=>{
  const find=()=>{const now=read().find(n=>n.id===c.id);if(!now)throw Error('TX does not offer this any more.');if(now.disabled)throw Error(now.disabled);return now;};
  const on=/: (on|off)$/.exec(c.label),label=c.label.replace(/: [^:]*$/,m=>on||c.id==='fresh-mode'?'':m).replace(/…$/,'');
  if(on&&c.id in SWITCHES){const state=()=>/: on$/.test(find().label);
   const set=(want:boolean)=>{if(state()!==want)return find().run();return undefined;};
   return{id:c.id,label,detail:c.detail,level:SWITCHES[c.id]==='both'?'now':'confirm',args:{on:{type:'boolean',required:true}},value:on[1]==='on',effect:g=>`Switch ${g.on?'on':'off'}`,run:async g=>{const before=state();await set(g.on===true);return before===g.on?`It was ${g.on?'on':'off'} already.`:`It is ${g.on?'on':'off'} now.`;},undo:g=>set(g.on!==true)} as Action;}
  return{id:c.id,label,detail:c.disabled?undefined:c.detail&&/\d/.test(c.detail)?undefined:c.detail,level:USER.has(c.id)?'user':NOW.has(c.id)?'now':'confirm',run:async()=>{await find().run();}} as Action;
 });
}
type Hooks={project:()=>string;/** Somebody could ask: an AI is open. */open:()=>boolean;actions:()=>Action[];toast:(text:string,undo?:()=>void)=>void;notice:(message:unknown,error?:boolean)=>void;attention:(text:string)=>void};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
/** What is sent to Rust: only what the AIs may see. */
export const shown=(a:Action)=>({id:a.id,label:a.label,detail:a.detail??'',level:a.level,args:a.args??{},...(a.value===undefined?{}:{value:a.value})});
export function createControl(hooks:Hooks){
 const tray=node('section');tray.id='control-cards';tray.setAttribute('aria-label','What your AIs ask to do in TX');document.body.append(tray);
 const cards=new Map<string,HTMLElement>();let published='',project='',busy=false,failures=0,again=0;
 const drop=(id:string)=>{cards.get(id)?.remove();cards.delete(id);};
 const call=<T>(given:object)=>invoke<T>('terminal_control',{given});
 const finish=(r:Request,state:'done'|'refused'|'failed'|'expired',message='')=>call({action:'finish',request:r.request,state,message}).catch(e=>hooks.notice(e,true));
 const words=(a:Action,g:Given)=>a.effect?.(g)??Object.entries(g).map(([k,v])=>`${k}: ${v}`).join(', ');
 async function carry(r:Request,a:Action){
  let said:unknown;
  try{said=await a.run(r.args);}catch(e){await finish(r,'failed',plain(e));hooks.notice(`${r.from.name} asked for “${a.label}”, and it did not work: ${plain(e)}`,true);return;}
  const text=typeof said==='string'?said:'';await finish(r,'done',a.level==='user'?'TX opened the place. The user finishes it.':text);
  const own=hooks.project();if(a.level!=='user')hooks.toast(`${r.from.name}: ${a.label}${text?`. ${text}`:''}`,a.undo&&a.level==='now'?()=>{if(hooks.project()===own)void Promise.resolve().then(()=>a.undo!(r.args)).catch(e=>hooks.notice(e,true));}:undefined);
 }
 function ask(r:Request,a:Action){
  const card=node('article','','control-card'),head=node('strong',a.label),change=words(a,r.args),row=node('div','','control-actions'),yes=node('button','Yes, do it','ax-button ax-button-primary'),no=node('button','No','ax-button ax-button-secondary');
  card.dataset.request=r.request;card.setAttribute('role','group');card.setAttribute('aria-label',`${r.from.name} asks: ${a.label}`);card.append(node('small',`${r.from.name} asks`),head);
  if(change)card.append(node('p',change,'control-change'));if(a.detail)card.append(node('p',a.detail));
  if(r.why){const why=node('p','','control-why');why.append(node('span','Its reason: '),r.why);card.append(why);}
  yes.type=no.type='button';row.append(yes,no);card.append(row);
  // A card that slides under the pointer must not catch a click that was meant for something else.
  yes.disabled=true;setTimeout(()=>{yes.disabled=false;},700);
  yes.onclick=async e=>{if(!e.isTrusted)return;yes.disabled=no.disabled=true;
   try{const go=await call<{go:boolean;message?:string}>({action:'begin',request:r.request});drop(r.request);if(!go.go){hooks.notice(go.message||'This changed meanwhile. Nothing was done.',true);return;}
    const now=hooks.actions().find(x=>x.id===a.id);if(!now){await finish(r,'failed','TX does not offer this any more.');return;}await carry(r,now);}
   catch(x){drop(r.request);hooks.notice(x,true);}};
  no.onclick=()=>{drop(r.request);void finish(r,'refused');};
  cards.set(r.request,card);tray.append(card);hooks.attention(`${r.from.name} asks: ${a.label}`);
  const left=r.expires*1000-Date.now();setTimeout(()=>drop(r.request),Math.max(0,Math.min(left,3_600_000)));
 }
 const dialogOpen=()=>!!document.querySelector('dialog[open]');
 const syncTray=()=>{tray.hidden=dialogOpen();};
 new MutationObserver(syncTray).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
 async function tick(){
  syncTray();
  const own=hooks.project();if(own!==project){project=own;published='';for(const id of [...cards.keys()])drop(id);failures=0;}
  if(!own||busy||!hooks.open()||Date.now()<again)return;
  // A modal dialog covers the card, so the user cannot answer it. Leave the request until the dialog closes.
  if(dialogOpen())return;
  busy=true;
  try{
   const actions=hooks.actions(),text=JSON.stringify(actions.map(shown));
   if(text!==published){const got=await call<{expired?:string[]}|null>({action:'publish',project:own,catalogue:JSON.parse(text)});if(hooks.project()!==own)return;published=text;for(const id of got?.expired??[])drop(id);}
   const list=await call<Request[]>({action:'take',project:own});failures=0;
   for(const r of Array.isArray(list)?list:[]){const a=hooks.actions().find(x=>x.id===r.id);
    if(!a||hooks.project()!==own){await finish(r,'expired','The project or the action changed.');continue;}
    // Rust and this window have to agree. If not, the stricter one counts.
    if(r.level==='confirm'||a.level==='confirm'&&r.level!=='user')ask(r,a);
    else if(document.querySelector('dialog[open]'))await finish(r,'failed','The user has a window open in TX. Try again later.');
    else await carry(r,a);}
  }catch(e){published='';failures++;again=Date.now()+Math.min(60_000,2000*2**failures);if(failures===4)hooks.notice(`Your AIs cannot operate TX at the moment: ${plain(e)}`,true);}finally{busy=false;}
 }
 setInterval(()=>void tick(),1500);
 return {tick,waiting:()=>cards.size};
}

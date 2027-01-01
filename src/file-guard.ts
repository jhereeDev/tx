import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
type Notice={id:string;kind:'blocked'|'changed'|'held';file:string;session:number|null;name:string;owners:{session:number;name:string;task:number;revision:number}[];message:string;at:number};
type Rule={id:string;kind:string;text:string};
type View={enabled:boolean;automatic:boolean;open:number;notices:Notice[];rules?:Rule[];proposed?:Rule[];fault?:string|null;capabilities:{provider:string;mode:'before'|'after';detail:string}[];limitations:string[]};
type Hooks={project:()=>string;/** How many AIs are open. */open:()=>number;tell:(text:string,tone:'attention'|'done',action?:{label:string;run:()=>void},more?:{label:string;run:()=>void})=>void;notice:(message:unknown,error?:boolean)=>void;openBoard:()=>void};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const NAMES:Record<string,string>={claude:'Claude',codex:'Codex',grok:'Grok'},EVERY=4000;
const READY:[string,string][]=[['force-push','No force push'],['delete-folders','No deleting whole folders'],['env','No reading or changing .env']];
const people=(n:Notice)=>[...new Set(n.owners.map(o=>o.name))].join(' and ')||'another AI';
/** What happened, in one sentence. A change without a known writer blames nobody. */
export const told=(n:Notice)=>n.kind==='held'?n.message:n.kind==='blocked'?`${n.name} wanted to change ${n.file}. ${people(n)} ${new Set(n.owners.map(o=>o.name)).size>1?'have':'has'} it, so TX held it back.`:n.owners.length? (n.session===null?`${n.file} changed while ${people(n)} works on it. TX cannot tell who changed it.`:`${n.name} changed ${n.file}, which ${people(n)} works on.`):`${n.file} changed. TX cannot tell who changed it.`;

/** Two AIs never edit the same file: TX holds the second one back, and only the user can let it through. */
export function createFileGuard(hooks:Hooks){
 const seen=new Map<string,Set<string>>();let view:View|undefined,of='',repaint:(()=>void)|undefined,asking=false;
 async function call(given:object){const project=hooks.project(),got=await invoke<View>('file_guard',{project,given});if(project!==hooks.project())return;const first=!seen.has(project),known=seen.get(project)??new Set<string>();seen.set(project,known);
  const fresh=got.notices.filter(n=>!known.has(n.id));for(const n of got.notices)known.add(n.id);view=got;of=project;repaint?.();
  // What stood there before this window looked is in the list, but no news.
  if(!first)for(const n of fresh.slice(-2))hooks.tell(told(n),'attention',n.kind==='blocked'?{label:'Let it edit',run:()=>void allow(n).catch(e=>hooks.notice(e,true))}:{label:'Show',run:show},n.kind==='blocked'?{label:'Show',run:show}:undefined);
 }
 async function allow(n:Notice){await call({action:'allow',id:n.id});hooks.notice(`${n.name} may change ${n.file} now. Tell it to try again.`);}
 async function look(){if(asking||!hooks.project()||(hooks.open()<1&&!repaint))return;asking=true;try{await call({action:'view'});}catch{/* An older helper does not know this yet. */}finally{asking=false;}}
 const timer=window.setInterval(()=>void look(),EVERY);
 function show(){
  if(document.querySelector('#file-guard-dialog[open]'))return;const own=hooks.project(),body=node('div','','file-guard team');
  let closed=false;
  const dialog=createDialog({id:'file-guard-dialog',title:'Never do this',description:'One plain rule for every AI of this project. Codex cannot be held back before it acts; TX shows afterwards when a protected file was changed.',body,actions:[{id:'file-guard-board',label:'Open the team board',run:()=>{hooks.openBoard();}},{id:'file-guard-close',label:'Close',cancel:true}],onClose:()=>{closed=true;clearInterval(watch);repaint=undefined;dialog.destroy();}});
  const watch=window.setInterval(()=>{if(!closed&&own!==hooks.project())dialog.close();},300);
  const act=(run:()=>Promise<unknown>)=>async()=>{dialog.setError('');try{await run();}catch(e){dialog.setError(String(e).replace(/^Error: /,''));}};
  let drawn='';
  repaint=()=>{
   if(own!==hooks.project()){dialog.close();return;}if(!view||of!==own){body.replaceChildren(node('p','Looking…'));return;}
   const now=JSON.stringify(view);if(now===drawn)return;drawn=now;const focus=(document.activeElement as HTMLElement|null)?.dataset.key,v=view;body.replaceChildren();
   body.append(node('p','This catches mistakes. It is not a lock.','ax-hint'));
   if(v.fault)body.append(node('p',v.fault,'ax-hint'));
   const line=node('label','','settings-check'),box=node('input');box.type='checkbox';box.id='file-guard-on';box.dataset.key='on';box.checked=v.enabled;box.onchange=()=>void act(()=>call({action:'enabled',enabled:box.checked}))();line.append(box,node('span','Hold an AI back from files another one has taken'));body.append(line);
   if(v.automatic)body.append(node('p',v.enabled?'On by itself, because two or more AIs are open.':'Turns on by itself when two or more AIs are open.','ax-hint'));
   body.append(node('p','Never do this','ax-hint'));
   const ready=node('div','','team-actions');
   for(const [id,label] of READY){const on=(v.rules??[]).some(r=>r.id===id);const b=node('button',on?`${label} · on`:label,'ax-button ax-button-secondary');b.type='button';b.dataset.key='ready'+id;b.disabled=on;b.onclick=act(()=>call({action:'ready',id}));ready.append(b);}
   body.append(ready);
   const form=node('div','','team-actions'),kind=node('select'),text=node('input'),add=node('button','Add this rule','ax-button ax-button-secondary');
   kind.id='file-guard-kind';kind.dataset.key='kind';kind.setAttribute('aria-label','Kind of rule');for(const [value,label] of [['file','A file or folder no AI may change'],['command','A command no AI may run']] as const){const o=node('option',label);o.value=value;kind.append(o);}
   text.id='file-guard-rule';text.dataset.key='rule';text.placeholder='src/secrets or git push --force';text.setAttribute('aria-label','The rule');add.type='button';add.dataset.key='add';
   add.onclick=act(()=>call({action:'rule',kind:kind.value,text:text.value}));form.append(kind,text,add);body.append(form);
   const rules=v.rules??[];
   if(!rules.length)body.append(node('p','No rule yet.','team-empty'));
   for(const r of rules){const card=node('article'),actions=node('div','','team-actions');card.append(node('p',r.kind==='file'?`No AI may change ${r.text}.`:r.kind==='command'?`No AI may run ${r.text}.`:`No AI may ${r.text}.`));const b=node('button','Remove','ax-button ax-button-secondary');b.type='button';b.dataset.key='drop'+r.id;b.onclick=act(()=>call({action:'drop',id:r.id}));actions.append(b);card.append(actions);body.append(card);}
   for(const r of v.proposed??[]){const card=node('article'),actions=node('div','','team-actions');card.append(node('p',`An AI proposed: ${r.kind==='file'?`no AI may change ${r.text}`:`no AI may run ${r.text}`}.`));const yes=node('button','Use this rule','ax-button ax-button-secondary'),no=node('button','Leave it','ax-button ax-button-secondary');yes.type='button';no.type='button';yes.dataset.key='accept'+r.id;no.dataset.key='reject'+r.id;yes.onclick=act(()=>call({action:'accept'}));no.onclick=act(()=>call({action:'reject'}));actions.append(yes,no);card.append(actions);body.append(card);}
   if(!v.notices.length)body.append(node('p','No AI has wanted a file of another one.','team-empty'));
   for(const n of [...v.notices].reverse()){
    const card=node('article'),actions=node('div','','team-actions');card.dataset.kind=n.kind;card.append(node('p',told(n)),node('small',new Date(n.at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})));
    const addNotice=(label:string,key:string,run:()=>Promise<unknown>)=>{const b=node('button',label,'ax-button ax-button-secondary');b.type='button';b.dataset.key=key+n.id;b.onclick=act(run);actions.append(b);};
    if(n.kind==='blocked')addNotice('Let it edit','allow',()=>allow(n));addNotice('Remove','gone',()=>call({action:'dismiss',id:n.id}));card.append(actions);body.append(card);
   }
   const how=node('details'),list=node('ul');how.append(node('summary','What TX can hold back'));
   for(const c of v.capabilities)list.append(node('li',`${NAMES[c.provider]??c.provider}: ${c.mode==='before'?'held back before it changes the file':'TX cannot hold it back'}. ${c.detail}`));for(const l of v.limitations)list.append(node('li',l));how.append(list);body.append(how);
   if(focus)body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focus)}"]`)?.focus();
  };
  repaint();dialog.open();void act(()=>call({action:'view'}))();
 }
 return{show,look,stop:()=>clearInterval(timer)};
}

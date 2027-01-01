import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
import type {Profile} from './settings';
import type {Copy} from './copies';
import {ask as askCost,blocked as costBlocked,fill,paint as paintCost} from './cost';
type Race={/** When it began. */at:number;/** The commit all of them started from. */from?:string;task:string;copies:{name:string;ai:string}[]};
type Hooks={/** What the user asked an AI for last. */asked?:()=>string;project:()=>string;ready:()=>string|undefined;room:()=>number;sessions:()=>Item[];ais:()=>Promise<Profile[]>;open:(profile:Profile,copy:string)=>Promise<Item|undefined>;idle:(id:number)=>boolean;type:(id:number,text:string,wanted:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;copies:()=>void;notice:(message:unknown,error?:boolean)=>void;tell:(text:string,id:number)=>void};
const KEY='ax.races.v1',MOST=4,WAIT=30*60_000;
/** What each AI is told besides the task. The dialog shows it. */
export const NOTE='This folder is your own copy of the project. Other AIs do the same task in theirs, so work only here. Run the tests before you finish.';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const races=():Record<string,Race[]>=>{try{const v=JSON.parse(localStorage.getItem(KEY)??'{}');return v&&typeof v==='object'?v:{};}catch{return{};}};
/** The first words of the task, short enough that the name of the AI still fits behind them. */
export const shortName=(task:string)=>task.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().split(' ').slice(0,4).reduce((name,word)=>`${name} ${word}`.trim().length<=22?`${name} ${word}`.trim():name||word.slice(0,22),'');
/** One task for several AIs at once, each in its own copy. The user compares, and brings one in by hand. */
export function createRace(hooks:Hooks){
 const waiting=new Map<number,{text:string;since:number;busy?:boolean}>();
 /** A race whose before-reading is kept until every copy has worked and is ready again. */
 let learning:{project:string;at:number;who:{key:string;name:string}[];worked:Set<string>}|undefined;
 /** Bumped when the project closes, so that a start still running stops. */
 let generation=0;
 // Always for the project it began in, which may no longer be the open one when an answer arrives.
 const call=<T>(project:string,request:object)=>invoke<T>('copies',{given:{...request,workspaceRoot:project}});
 const mine=(project:string)=>races()[project]??[];
 const keep=(project:string,list:Race[])=>{const all=races();all[project]=list.slice(-10);localStorage.setItem(KEY,JSON.stringify(all));};
 /** The same task again, or names that are alike once shortened, get a number before the name of the AI. */
 async function fresh(project:string,short:string,ai:string,beside?:string){
  for(let n=1;;n++)try{return await call<string>(project,{action:'create',name:`${short}${n>1?` ${n}`:''} ${ai}`,...(beside?{beside}:{})});}catch(e){if(n>8||hooks.project()!==project||!/already exists/.test(String(e)))throw e;}
 }
 /** A new terminal may first ask whether its folder can be trusted. The task waits until its message box is free. */
 function tick(now=Date.now()){
  const open=learning;if(open&&open.project===hooks.project()){const race=mine(open.project).find(r=>r.at===open.at);if(race){for(const c of race.copies){const t=hooks.sessions().find(s=>s.running&&s.profile.copy===c.name);if(t?.status==='working')open.worked.add(c.name);}if(race.copies.length&&race.copies.every(c=>{const t=hooks.sessions().find(s=>s.running&&s.profile.copy===c.name);return !!t&&open.worked.has(c.name)&&t.status==='ready'&&!waiting.has(t.id);})){const who=open.who;learning=undefined;void fill(who,hooks.sessions()).then(rows=>askCost('race','finish',rows)).catch(()=>undefined);}}}
  for(const [id,job] of waiting){
   if(job.busy)continue;const t=hooks.sessions().find(t=>t.id===id);
   if(!t?.running){waiting.delete(id);continue;}
   if(t.prompts){waiting.delete(id);hooks.tell(`${t.profile.label} did not get the task, because you sent it something else first.`,id);continue;}
   // Starting up can look like work, also after the answer about the folder.
   if(t.status==='working')continue;
   if(now-job.since>WAIT){waiting.delete(id);hooks.tell(`${t.profile.label} did not get its task, because its message box was never free.`,id);continue;}
   if(!hooks.idle(id))continue;
   job.busy=true;void hooks.type(id,job.text,()=>waiting.get(id)===job&&!hooks.sessions().find(t=>t.id===id)?.prompts).then(done=>{if(done!=='refused')waiting.delete(id);}).catch(()=>{}).finally(()=>{job.busy=false;});
  }
 }
 function show(){
  const why=hooks.ready();if(why){hooks.notice(why,true);return;}
  const own=hooks.project(),mark=generation,body=node('div','','race'),task=node('textarea'),list=node('div','','race-who'),room=Math.min(MOST,hooks.room());let ais:Profile[]=[];
  task.id='race-task';task.rows=5;task.placeholder='What should they do?';task.value=hooks.asked?.()??'';task.setAttribute('aria-label','Task');list.setAttribute('role','group');list.setAttribute('aria-label','AIs');
  const chosen=()=>[...list.querySelectorAll<HTMLInputElement>('input:checked')].map(i=>ais.find(p=>p.id===i.value)!);
  const limit=()=>{const full=chosen().length>=room;for(const i of list.querySelectorAll<HTMLInputElement>('input'))i.disabled=full&&!i.checked;};
  const cost=node('div','','cost-card');cost.id='race-cost';
  body.append(task,list,cost,node('p',`TX adds: “${NOTE}”`,'proof-note'));
  const accountsOf=async()=>fill(chosen().map(p=>({key:p.accountId??p.id,name:p.label})),hooks.sessions());
  const refreshCost=()=>{void accountsOf().then(rows=>askCost('race','estimate',rows)).then(view=>paintCost(cost,view,()=>refreshCost())).catch(()=>paintCost(cost,undefined,()=>{}));};
  list.addEventListener('change',refreshCost);refreshCost();
  const dialog=createDialog({id:'race-dialog',title:'One task, several AIs',description:'Each AI starts on the task at once, in its own copy of your last commit. You compare the results and bring in one. Each uses its own plan.',body,actions:[{id:'race-cancel',label:'Cancel',cancel:true},{id:'race-start',label:'Start',variant:'primary',run:async()=>{
   const text=task.value.trim(),who=chosen(),short=shortName(text);
   if(!text)throw Error('Write the task first.');if(who.length<2)throw Error('Choose at least two AIs.');if(!short)throw Error('Begin the task with a few plain words. They become the name of the copies.');
   const rows=await fill(who.map(p=>({key:p.accountId??p.id,name:p.label})),hooks.sessions());
   const costView=await askCost('race','estimate',rows).catch(()=>undefined);
   if(costBlocked(costView))throw Error(costView?.hold||'A chosen AI is already at the stop mark. TX starts no new step. It can go on later, after the reset.');
   await askCost('race','begin',rows).catch(()=>undefined);
   const begun:Race={at:Date.now(),task:text,copies:[]};learning={project:own,at:begun.at,who:who.map(p=>({key:p.accountId??p.id,name:p.label})),worked:new Set()};let failed='';
   for(const profile of who){
    if(hooks.project()!==own||mark!==generation)return;
    try{
     const copy=await fresh(own,short,profile.label,begun.copies[0]?.name);begun.copies.push({name:copy,ai:profile.label});
     // An earlier task whose removed copy had this name must not show the new one.
     keep(own,[...mine(own).filter(r=>r.at!==begun.at).map(r=>({...r,copies:r.copies.map(c=>c.name===copy?{...c,name:''}:c)})),begun]);
     // It stays as a copy of that project, but nothing opens in another one.
     if(hooks.project()!==own||mark!==generation)return;
     if(!begun.from){try{begun.from=(await call<{from:string}>(own,{action:'diff',name:copy})).from;keep(own,mine(own).map(r=>r.at===begun.at?begun:r));}catch{/* Then Compare shows what the project lacks. */}if(hooks.project()!==own||mark!==generation)return;}
     const item=await hooks.open(profile,copy);if(hooks.project()!==own||mark!==generation)return;if(!item?.running)throw Error('its terminal did not open');waiting.set(item.id,{text:`${text}\n\n${NOTE}`,since:Date.now()});
    }catch(e){failed+=`${failed?' ':''}${profile.label}: ${String(e).replace(/^Error: /,'')}`;}
   }
   if(!begun.copies.length)throw Error(failed);
   hooks.notice(failed?`Not all of them started. ${failed}`:'Each AI gets the task as soon as it is ready. If one asks whether it may trust the folder, answer it.',!!failed);
  }}],onClose:()=>dialog.destroy()});
  dialog.open(task);
  void hooks.ais().then(found=>{ais=found;for(const p of ais){const label=node('label'),box=node('input');box.type='checkbox';box.value=p.id;box.onchange=limit;label.append(box,p.label);list.append(label);}
   if(ais.length<2)dialog.setError('This needs two AI accounts for this project. Add another one in Agents.');else if(room<2)dialog.setError('Close some terminals first. This needs room for at least two.');refreshCost();});
 }
 function compare(){
  const own=hooks.project(),all=[...mine(own)].reverse();if(!all.length){hooks.notice('Nothing to compare yet. Start with “One task, several AIs…”.');return;}
  const body=node('div','','race'),pick=node('select'),columns=node('div','','race-columns');pick.id='race-pick';pick.setAttribute('aria-label','Task');pick.append(...all.map((r,i)=>new Option(r.task.split('\n')[0].slice(0,90),String(i))));body.append(pick,columns);let turn=0;
  const dialog=createDialog({id:'race-compare',title:'Compare',description:'What each AI changed in its copy. To commit it or bring it in, open Separate copies.',body,actions:[{id:'race-refresh',label:'Refresh',run:()=>{void paint();return false;}},{id:'race-copies',label:'Separate copies…',variant:'primary',run:()=>{setTimeout(hooks.copies);}},{id:'race-close',label:'Close',cancel:true}],onClose:()=>dialog.destroy()});
  async function paint(){
   const now=++turn,race=all[Number(pick.value)];
   try{
    const found=await call<Copy[]>(own,{action:'list'}),cards=await Promise.all(race.copies.map(async({name,ai})=>{
     const card=node('article','','copy-card'),copy=(Array.isArray(found)?found:[]).find(c=>c.name===name);card.dataset.copy=name;/* An empty name belongs to a copy whose name was used again. */card.append(node('strong',ai));
     if(!copy||copy.missing){card.append(node('p','Its copy was removed.'));return card;}
     const live=hooks.sessions().find(t=>t.running&&t.profile.copy===name),seen=await call<{text:string;cut:boolean}>(own,{action:'diff',name,...(race.from?{since:race.from}:{})}),lines=seen.text.split('\n');
     const added=lines.filter(l=>l[0]==='+'&&!l.startsWith('+++')).length,gone=lines.filter(l=>l[0]==='-'&&!l.startsWith('---')).length,files=lines.filter(l=>l.startsWith('diff --git ')).length;
     card.append(node('p',`${live?live.status==='working'?'Still working':live.status==='waiting'?'Needs you':'Its terminal is open':'No AI open here'} · ${files?`${files} file${files===1?'':'s'}, +${added} −${gone}${seen.cut?' or more':''}`:'no changes yet'}`));
     const text=node('pre','','copy-diff');for(const line of lines.slice(0,1500)){const kind=/^(\+\+\+|---|diff |index )/.test(line)?'head':line[0]==='+'?'add':line[0]==='-'?'del':line.startsWith('@@')?'at':'',row=node('span',line+'\n');if(kind)row.dataset.kind=kind;text.append(row);}
     if(seen.text)card.append(text);if(seen.cut||lines.length>1500)card.append(node('p',`Only the first part is shown. Everything is in ${copy.folder}.`,'proof-note'));return card;
    }));
    if(now===turn)columns.replaceChildren(...cards);
   }catch(e){if(now===turn)dialog.setError(String(e).replace(/^Error: /,''));}
  }
  pick.onchange=()=>void paint();dialog.open(pick);void paint();
 }
 return {show,compare,tick,leave(){generation++;waiting.clear();}};
}

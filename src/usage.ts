import {isAiCommand} from './launch';
import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
/** What each subscription has used, as Claude Code, Codex and Grok last reported it. Reading it costs no tokens. */
type Window={minutes:number;used:number;resets:number;extra?:boolean};
type Reading={id:number;login:string;windows:Window[];at:number;until:number|null;/** This terminal's own last task ended at the limit that resets then. */cut?:number|null;plan?:string|null;pay?:string|null};
type Account=Reading&{names:string[];ids:number[]};
export type Limit={ids:number[];name:string;until:number};
const HIGH=80,NEAR=90;
const span=(m:number)=>m===300?'5 hours':m===10080?'Week':m%1440===0?`${m/1440} days`:`${Math.round(m/60)} hours`;
export function clock(at:number,now=Date.now()){const d=new Date(at*1000),time=d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});return d.toDateString()===new Date(now).toDateString()?time:`${d.toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'})} ${time}`;}
export function createUsage(button:HTMLButtonElement,hooks:{sessions:()=>Item[];tell:(text:string,tone:'attention'|'done',title:string,body:string,limited?:number[])=>void}){
 let accounts:Account[]=[],readings:Reading[]=[],read=0,busy=false,repaint:(()=>void)|undefined;
 const limited=new Map<string,number>(),warned=new Set<string>();
 const live=(a:Account)=>a.windows.filter(w=>w.resets*1000>Date.now());
 const fullest=(a:Account)=>live(a).reduce<Window|undefined>((best,w)=>!best||w.used>best.used?w:best,undefined);
 const level=(used:number,until:number|null)=>until?'full':used>=HIGH?'high':'fine';
 function paint(){
  button.hidden=!accounts.length;button.replaceChildren();
  for(const a of accounts){const w=fullest(a),part=document.createElement('span'),none=!a.windows.length;part.dataset.level=none?'none':level(w?.used??0,a.until);part.textContent=a.until?`${a.names[0]} limit until ${clock(a.until)}`:none?`${a.names[0]} no numbers`:`${a.names[0]} ${w?`${Math.round(w.used)}%`:'reset'}`;button.append(part);}
  button.title='Used of each AI subscription, as last reported by its CLI. Click for details.';repaint?.();
 }
 function changes(){
  for(const a of accounts){
   const name=a.names.join(', '),was=limited.get(a.login);
   if(a.until&&!was)hooks.tell(`${name} reached its usage limit. It resets at ${clock(a.until)}.`,'attention',`${name}: usage limit reached`,`Resets at ${clock(a.until)}.`,a.ids);
   if(!a.until&&was)hooks.tell(`${name} can work again: its usage limit has reset.`,'done',`${name}: usage limit reset`,'It can work again.');
   if(a.until)limited.set(a.login,a.until);else limited.delete(a.login);
   for(const w of live(a)){const key=`${a.login}|${w.minutes}|${w.resets}`;if(w.used>=NEAR&&!a.until&&!warned.has(key)){warned.add(key);hooks.tell(`${name} has used ${Math.round(w.used)}% (${span(w.minutes).toLowerCase()}). It resets at ${clock(w.resets)}.`,'attention','','');}}
  }
 }
 async function update(){
  if(busy)return;const open=hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login&&isAiCommand(t.profile.command));
  if(!open.length){if(accounts.length){accounts=[];paint();}return;}
  busy=true;
  try{
   const list=await invoke<Reading[]>('terminal_usage',{ids:open.map(t=>t.id)});if(!Array.isArray(list))return;readings=list;read=Date.now();
   const all=new Map<string,Account>();
   for(const r of list){const name=open.find(t=>t.id===r.id)?.profile.label;if(!name)continue;const known=all.get(r.login);if(known){known.ids.push(r.id);if(!known.names.includes(name))known.names.push(name);}else all.set(r.login,{...r,names:[name],ids:[r.id]});}
   accounts=[...all.values()];changes();paint();
  }catch{/* Usage is extra information; work goes on without it. */}finally{busy=false;}
 }
 function show(){
  const body=document.createElement('div');body.className='usage';
  repaint=()=>{
   body.replaceChildren();if(!accounts.length)body.textContent='No numbers yet. They appear after the first answer of an open AI terminal. If you made your own Claude status line, TX leaves it alone and shows nothing for Claude.';
   for(const a of accounts){
    const card=document.createElement('section'),head=document.createElement('header'),name=document.createElement('strong'),age=document.createElement('span');name.textContent=a.names.join(', ');
    const minutes=Math.max(0,Math.round((Date.now()/1000-a.at)/60));age.textContent=!a.windows.length?'No numbers':a.until?`Limit reached · resets ${clock(a.until)}`:minutes?`Reported ${minutes<120?`${minutes} min`:`${Math.round(minutes/60)} h`} ago`:'Reported just now';head.append(name,age);card.append(head);
    if(a.plan){const plan=document.createElement('p');plan.textContent=`Plan: ${a.plan}`;card.append(plan);}
    if(a.pay){const pay=document.createElement('p');pay.textContent=a.pay;card.append(pay);}
    if(!a.windows.length){const empty=document.createElement('p');empty.textContent='TX has no numbers for this subscription.';card.append(empty);}
    for(const w of a.windows){
     const row=document.createElement('div'),label=document.createElement('span'),bar=document.createElement('progress'),text=document.createElement('span'),over=w.resets*1000<=Date.now();label.textContent=span(w.minutes);bar.max=100;bar.value=over?0:Math.min(100,w.used);bar.setAttribute('aria-label',`${a.names[0]}, ${label.textContent}`);row.dataset.level=level(over?0:w.used,w.used>=100?a.until:null);
     text.textContent=over?'Has reset':`${Math.round(w.used)}% used · resets ${clock(w.resets)}`;row.append(label,bar,text);card.append(row);
    }
    body.append(card);
   }
  };
  const dialog=createDialog({id:'usage-dialog',title:'AI usage',description:'From your CLIs. Claude and Codex update after each answer. Grok is asked at most every five minutes. If Grok cannot be read, it is named with no numbers.',body,actions:[{id:'usage-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialog.destroy();}});
  repaint();dialog.open();
 }
 button.onclick=show;paint();setInterval(()=>void update(),5000);
 return {show,update,/** Not from before a sleep or a failure. A hidden window asks only once a minute. */reading:(id:number)=>{if(Date.now()-read>150_000)return;const r=readings.find(r=>r.id===id);return r&&{until:r.until,cut:r.cut??null};},limits:():Limit[]=>accounts.flatMap(a=>a.until?[{ids:a.ids,name:a.names.join(', '),until:a.until}]:[]),
  /** What is known about an account, by its name. Empty when its CLI has not reported anything. */
  of(name:string){const a=accounts.find(a=>a.names.includes(name));if(!a)return'';if(a.until)return`limit until ${clock(a.until)}`;if(!a.windows.length)return'no numbers';const w=fullest(a);return w?`${Math.round(w.used)}% used`:'';}};
}

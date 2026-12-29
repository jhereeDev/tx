import {aiIcon} from './ai-icons';
import type {Item} from './terminals';
/** Which AIs there are and what each one does, the one that needs the user first. Tabs and panes stay where they are. */
const WORDS:Record<string,string>={starting:'Starting',working:'Working',waiting:'Needs you',ready:'Ready',unknown:'Open',exited:'Stopped'};
/** The CLI names its task in the title, behind a spinner or a mark. Its own name alone says nothing. */
export function task(title:string,name:string){
 // Codex writes `project | id of its conversation`. Neither says what it does.
 const parts=title.replace(/^[^\p{L}\p{N}]+/u,'').trim().split(' | '),rest=parts.filter(p=>!/^[0-9a-f]{8}-[0-9a-f-]*(\.{3}|…)?$/i.test(p)),text=rest.length<parts.length&&rest.length<2?'':rest.join(' | ');return /^(claude( code)?|codex|grok|.*[\\/].*)$/i.test(text)||text.toLowerCase()===name.toLowerCase()?'':text;}
export function createAiList(host:HTMLElement,hooks:{sessions:()=>Item[];active:()=>number|undefined;show:(id:number)=>void;/** What the button says, and whether it needs the user. */plan?:()=>{text:string;attention:boolean};openPlan?:()=>void}){
 let last='';
 function paint(){
  const list=hooks.sessions(),rows=[...list].sort((a,b)=>Number(b.status==='waiting')-Number(a.status==='waiting')).map(t=>({id:t.id,name:t.displayName??t.profile.label,status:t.status as string,kind:t.profile.command,text:task(t.title,t.profile.label),on:t.id===hooks.active(),done:t.host.dataset.finished!==undefined})),plan=hooks.plan?.(),now=JSON.stringify([rows,plan]);
  if(now===last)return;last=now;host.hidden=!rows.length;const focused=(document.activeElement as HTMLElement|null)?.dataset?.ai;host.replaceChildren();if(!rows.length)return;
  const head=document.createElement('div');head.className='ai-list-head';const count=document.createElement('span');head.append('AIs',count);count.textContent=String(rows.length);if(plan){const b=document.createElement('button');b.type='button';b.id='plan-open';b.textContent=plan.text;b.dataset.attention=String(plan.attention);b.title='One AI proposes steps, you approve them, and TX hands them out';b.onclick=()=>hooks.openPlan?.();head.append(b);}host.append(head);
  for(const r of rows){
   const b=document.createElement('button'),mark=document.createElement('i'),text=document.createElement('span'),name=document.createElement('strong'),small=document.createElement('small'),state=document.createElement('em');b.type='button';b.className='ai-row';b.dataset.ai=String(r.id);b.dataset.status=r.status;if(r.done&&r.status==='ready')b.dataset.done='';if(r.on)b.setAttribute('aria-current','true');
   mark.className='ai-mark';mark.dataset.kind=r.kind;mark.append(aiIcon(r.kind)??r.kind[0]?.toUpperCase()??'');mark.setAttribute('aria-hidden','true');name.className='pane-label';name.textContent=r.name;small.textContent=r.text||WORDS[r.status]||r.status;small.title=small.textContent;state.textContent=r.done&&r.status==='ready'?'Finished':r.text?WORDS[r.status]??'':'';text.append(name,small);b.append(mark,text,state);b.onclick=()=>hooks.show(r.id);host.append(b);if(focused===b.dataset.ai)b.focus();
  }
 }
 return {paint};
}

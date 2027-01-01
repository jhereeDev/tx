import {aiIcon} from './ai-icons';
import type {Item} from './terminals';
import {bindDrag,type Place} from './arrange';
/** Which AIs there are and what each one does, the one that needs the user first. Tabs and panes stay where they are. */
const WORDS:Record<string,string>={starting:'Starting',working:'Working',waiting:'Needs you',ready:'Ready',unknown:'Open',exited:'Stopped'};
/** The CLI names its task in the title, behind a spinner or a mark. Its own name alone says nothing. */
export function task(title:string,name:string){
 // Codex writes `project | id of its conversation`. Neither says what it does.
 const parts=title.replace(/^[^\p{L}\p{N}]+/u,'').trim().split(' | '),rest=parts.filter(p=>!/^[0-9a-f]{8}-[0-9a-f-]*(\.{3}|…)?$/i.test(p)),text=rest.length<parts.length&&rest.length<2?'':rest.join(' | ');return /^(claude( code)?|codex|grok|.*[\\/].*)$/i.test(text)||text.toLowerCase()===name.toLowerCase()?'':text;}
/** The AIs of another machine of the user. They run there and are never mixed with those here. */
export type Other={id:string;name:string;here:boolean;note:string;ais:{id:string;name:string;provider:string;status:string;project:string}[]};
export function createAiList(host:HTMLElement,hooks:{others?:()=>Other[];openOther?:(machine:string,ai:string)=>void;/** The AI that leads the others. */lead?:()=>number|undefined;sessions:()=>Item[];active:()=>number|undefined;show:(id:number)=>void;move?:(id:number,target:number,place:Place)=>void;/** How many sessions this work has had. Above one, the earlier handoffs can be unfolded. */parts?:(id:number)=>number;handoffs?:(id:number)=>Promise<{part:number;at:number}[]>;openHandoff?:(id:number,part:number)=>void;/** What the button says, and whether it needs the user. */plan?:()=>{text:string;attention:boolean};openPlan?:()=>void;/** no activity for 6 min, or empty. */quiet?:(id:number)=>string;/** Pace sentence, or empty. */pace?:(id:number)=>string}){
 let last='',dragging=false;const unfolded=new Map<number,{part:number;at:number}[]>();
 function paint(){
  if(dragging)return;
  const list=hooks.sessions(),rows=[...list].sort((a,b)=>Number(b.status==='waiting')-Number(a.status==='waiting')).map(t=>({id:t.id,name:t.displayName??t.profile.label,status:t.status as string,kind:t.profile.command,text:task(t.title,t.profile.label),on:t.id===hooks.active(),lead:t.id===hooks.lead?.(),done:t.host.dataset.finished!==undefined,parts:hooks.parts?.(t.id)??1,open:unfolded.get(t.id),quiet:hooks.quiet?.(t.id)??'',pace:hooks.pace?.(t.id)??''})),plan=hooks.plan?.(),others=hooks.others?.()??[],now=JSON.stringify([rows,plan,others]);
  if(now===last)return;last=now;host.hidden=!rows.length&&!others.length;const focused=(document.activeElement as HTMLElement|null)?.dataset?.ai,far=(document.activeElement as HTMLElement|null)?.dataset?.far;host.replaceChildren();if(!rows.length){paintOthers(others,far);return;}
  const head=document.createElement('div');head.className='ai-list-head';const count=document.createElement('span');head.append('AIs',count);count.textContent=String(rows.length);if(plan){const b=document.createElement('button');b.type='button';b.id='plan-open';b.textContent=plan.text;b.dataset.attention=String(plan.attention);b.title='One AI proposes steps, you approve them, and TX hands them out';b.onclick=()=>hooks.openPlan?.();head.append(b);}host.append(head);
  for(const r of rows){
   const b=document.createElement('button'),mark=document.createElement('i'),text=document.createElement('span'),name=document.createElement('strong'),small=document.createElement('small'),state=document.createElement('em');b.type='button';b.className='ai-row';b.dataset.ai=String(r.id);b.dataset.status=r.status;if(r.done&&r.status==='ready')b.dataset.done='';if(r.on)b.setAttribute('aria-current','true');
   mark.className='ai-mark';mark.dataset.kind=r.kind;mark.append(aiIcon(r.kind)??r.kind[0]?.toUpperCase()??'');mark.setAttribute('aria-hidden','true');name.className='pane-label';name.textContent=r.name;if(r.lead){const tag=document.createElement('span');tag.className='ai-lead';tag.textContent='Lead';tag.title='You let this AI hand out work to the others';name.append(tag);}small.textContent=r.text||WORDS[r.status]||r.status;small.title=small.textContent;state.textContent=[r.done&&r.status==='ready'?'Finished':r.text?WORDS[r.status]??'':'',r.quiet,r.pace].filter(Boolean).join(' · ');text.append(name,small);b.append(mark,text,state);b.onclick=()=>hooks.show(r.id);host.append(b);
   if(r.parts>1&&hooks.handoffs){
    const fold=document.createElement('button');fold.type='button';fold.className='ai-fold';fold.textContent=`${r.parts-1} ${r.parts===2?'handoff':'handoffs'}`;fold.setAttribute('aria-expanded',String(!!r.open));
    fold.onclick=()=>{if(unfolded.delete(r.id)){paint();return;}void hooks.handoffs!(r.id).then(list=>{unfolded.set(r.id,[...list].reverse().map(({part,at})=>({part,at})));paint();}).catch(()=>{});};host.append(fold);
    for(const h of r.open??[]){const row=document.createElement('button'),day=document.createElement('small');row.type='button';row.className='ai-handoff';day.textContent=new Date(h.at*1000).toLocaleDateString([],{day:'numeric',month:'short'});row.append(`Handoff ${h.part}`,day);row.onclick=()=>hooks.openHandoff?.(r.id,h.part);host.append(row);}
   }
   if(hooks.move&&rows.length>1){
    b.title='Drag to arrange, or press Alt+Up or Alt+Down';b.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown');
    bindDrag(b,b,{id:r.id,mode:'y',targets:()=>[...host.querySelectorAll<HTMLElement>('.ai-row[data-ai]')].map(element=>({id:Number(element.dataset.ai),element})),drop:(target,place)=>hooks.move!(r.id,target,place),busy:on=>{dragging=on;if(!on)paint();}});
    b.onkeydown=e=>{if(!e.altKey||e.ctrlKey||e.shiftKey||e.key!=='ArrowUp'&&e.key!=='ArrowDown')return;e.preventDefault();e.stopPropagation();const up=e.key==='ArrowUp',other=rows[rows.indexOf(r)+(up?-1:1)];if(other){hooks.move!(r.id,other.id,up?'before':'after');paint();}};
   }
if(focused===b.dataset.ai)b.focus();
  }
  paintOthers(others,far);
 }
 function paintOthers(others:Other[],focused?:string){
  for(const m of others){
   const head=document.createElement('div'),title=document.createElement('strong'),count=document.createElement('span');head.className='ai-list-head ai-far-head';title.textContent=m.name;count.textContent=m.here?`other PC · ${m.ais.length}`:'not reachable';head.title=m.note;head.append(title,count);host.append(head);
   for(const a of [...m.ais].sort((a,b)=>Number(b.status==='waiting')-Number(a.status==='waiting'))){
    const b=document.createElement('button'),mark=document.createElement('i'),text=document.createElement('span'),name=document.createElement('strong'),small=document.createElement('small'),state=document.createElement('em');b.type='button';b.className='ai-row ai-far';b.dataset.far=`${m.id} ${a.id}`;b.dataset.status=m.here?a.status:'away';b.title=m.here?`Runs on ${m.name}`:m.note;
    mark.className='ai-mark';mark.dataset.kind=a.provider;mark.append(aiIcon(a.provider)??a.provider[0]?.toUpperCase()??'');mark.setAttribute('aria-hidden','true');name.className='pane-label';name.textContent=a.name;small.textContent=[`on ${m.name}`,a.project].filter(Boolean).join(' · ');state.textContent=m.here?WORDS[a.status]??'Open':'May still work';text.append(name,small);b.append(mark,text,state);b.onclick=()=>hooks.openOther?.(m.id,a.id);host.append(b);if(focused===b.dataset.far)b.focus();
   }
  }
 }
 return {paint};
}

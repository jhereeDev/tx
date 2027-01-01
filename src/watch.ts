import {aiIcon} from './ai-icons';
import {task} from './ai-list';
import {isAiCommand} from './launch';
import type {Item} from './terminals';
/** All AIs of a project on one screen: what each one works on, what it does now, and who needs the user. */
export type WatchHooks={/** The AI that leads the others. */lead?:()=>number|undefined;/** Its limit is reached until then, in words. */limit?:(item:Item)=>string;/** What it has used of its plan, 0 to 100. */used?:(item:Item)=>number|undefined;/** When this pace uses the plan up, or empty. */pace?:(item:Item)=>string;/** no activity for 6 min, or empty. */quiet?:(item:Item)=>string};
const WORDS:Record<string,string>={starting:'Starting',working:'Working',waiting:'Needs you',ready:'Ready',unknown:'Open',exited:'Stopped'};
/** How long, short enough for a card. */
export const span=(ms:number)=>{const m=Math.floor(ms/60000);return m<1?'':m<60?`${m} min`:m<1440?`${Math.floor(m/60)} h ${m%60?`${m%60} min`:''}`.trim():`${Math.floor(m/1440)} d`;};
/** Rows and columns without an empty place: the last row shares the whole width. */
export function spread(count:number,cols:number){
 const c=Math.max(1,Math.min(cols,count)),rows=Math.max(1,Math.ceil(count/c)),last=count-(rows-1)*c||c;let a=c,b=last;while(b)[a,b]=[b,a%b];
 const tracks=c*last/a;return{rows,tracks,span:(i:number)=>i<(rows-1)*c?tracks/c:tracks/last};
}
/** As many columns as give every card a good shape at this size. */
export function columns(count:number,width:number,height:number){
 let best=1,most=-1;for(let c=1;c<=count;c++){const w=width/c,h=height/Math.ceil(count/c),hole=Math.ceil(count/c)*c-count,score=Math.min(w/300,1)*Math.min(h/190,1)-Math.abs(Math.log(w/h/1.45))*.18-hole*.02;if(score>most){most=score;best=c;}}
 return best;
}
/** What the AI wrote last. The frame of its CLI, the message box, hints and spinners say nothing about the work. */
export function latest(screen:string,most=14){
 const rows=screen.split('\n').map(l=>l.replace(/^[\s│┃|]+|[\s│┃]+$/g,'').replace(/^[⏺●•◦∙▸▶⎿└├♦◆✔✓-]+\s+/u,'').trim());
 // Below the message box stand only hints and the model.
 const box=rows.map(l=>/^[❯›>](\s|$)/.test(l)&&!/^[❯›>]\s*\d+[.)]\s/.test(l)).lastIndexOf(true),above=box<0?rows:rows.slice(0,box);
 return above.filter(l=>/[\p{L}\p{N}]{2}/u.test(l)&&!/^[\W_]*$/.test(l)
  &&!/^(\? for shortcuts|tip: |esc to |press |ctrl[+ ]|shift[+ ]tab|\+ show details|← for agents)/i.test(l)
  &&!/(esc to interrupt|for shortcuts|\[stop\]|\[dashboard\]|bypass permissions|ctrl\+[a-z] to )/i.test(l)
  &&!/^[✻✽✶✳✢·*⠁-⣿\\/|-]\s*\p{L}+(…|\.{3})/u.test(l)).slice(-most);
}
type Card={root:HTMLButtonElement;mark:HTMLElement;name:HTMLElement;lead:HTMLElement;state:HTMLElement;task:HTMLElement;now:HTMLElement;text:HTMLElement;bar:HTMLElement;fill:HTMLElement;plan:HTMLElement;last:string};
export function createWatch(host:HTMLElement,hooks:WatchHooks&{name:(item:Item)=>string;screen:(item:Item)=>string;open:(item:Item)=>void;all:()=>void}){
 const board=document.createElement('section'),head=document.createElement('header'),count=document.createElement('strong'),sums=document.createElement('span'),back=document.createElement('button'),cards=document.createElement('div');
 board.className='watch';board.hidden=true;board.setAttribute('aria-label','All AIs');cards.className='watch-cards';back.type='button';back.className='watch-back';back.textContent='Show all';back.title='Back to all AIs on one screen';back.onclick=()=>hooks.all();head.append(count,sums,back);board.append(head,cards);host.prepend(board);
 const known=new Map<number,Card>(),since=new Map<number,{status:string;at:number}>();
 let list:Item[]=[],big:number|undefined,shape='';
 const el=(tag:string,name:string)=>{const e=document.createElement(tag);e.className=name;return e;};
 function make(item:Item):Card{
  const root=document.createElement('button'),top=el('span','watch-top'),mark=el('i','ai-mark'),name=el('strong','pane-label'),lead=el('span','ai-lead'),state=el('em','watch-state'),work=el('b','watch-task'),now=el('span','watch-now'),text=el('span',''),foot=el('span','watch-foot'),bar=el('span','watch-bar'),fill=el('span',''),plan=el('small','');
  root.type='button';root.className='watch-card';root.dataset.watch=String(item.id);mark.setAttribute('aria-hidden','true');mark.append(aiIcon(item.profile.command)??item.profile.command[0]?.toUpperCase()??'');lead.textContent='Lead';bar.append(fill);now.append(text);foot.append(bar,plan);top.append(mark,name,lead,state);root.append(top,work,now,foot);root.onclick=()=>hooks.open(item);
  return{root,mark,name,lead,state,task:work,now,text,bar,fill,plan,last:''};
 }
 function size(){
  if(board.hidden||big!==undefined||!list.length){if(shape){shape='';cards.style.removeProperty('grid-template-columns');cards.style.removeProperty('grid-auto-rows');for(const c of known.values())c.root.style.removeProperty('grid-column');}return;}
  const w=cards.clientWidth,h=cards.clientHeight;if(!w||!h)return;const cols=columns(list.length,w,h),s=spread(list.length,cols),next=`${cols}|${list.map(t=>t.id)}`;if(next===shape)return;shape=next;
  cards.style.gridTemplateColumns=`repeat(${s.tracks},minmax(0,1fr))`;cards.style.gridAutoRows='minmax(112px,1fr)';list.forEach((t,i)=>{known.get(t.id)!.root.style.gridColumn=`span ${s.span(i)}`;});
 }
 function paint(){
  for(const t of list){const s=since.get(t.id);if(!s||s.status!==t.status)since.set(t.id,{status:t.status,at:Date.now()});}
  if(board.hidden)return;
  let waiting=0,working=0,limited=0;
  for(const t of list){
   const c=known.get(t.id)!,limit=hooks.limit?.(t)??'',used=hooks.used?.(t),done=t.host.dataset.finished!==undefined&&t.status==='ready',long=t.status==='working'||t.status==='waiting'?span(Date.now()-since.get(t.id)!.at):'';
   const status=limit&&t.status!=='waiting'?'limit':done?'done':t.status;if(status==='waiting')waiting++;else if(status==='limit')limited++;else if(status==='working')working++;
   const quiet=hooks.quiet?.(t)??'',pace=hooks.pace?.(t)??'';const say=(status==='limit'?`Limit until ${limit}`:done?'Finished':(WORDS[t.status]??t.status)+(long?` · ${long}`:''))+(quiet?` · ${quiet}`:'')+(pace?` · ${pace}`:''),name=hooks.name(t),text=task(t.title,t.profile.label),now=latest(hooks.screen(t)).join('\n'),lead=hooks.lead?.()===t.id;
   const all=JSON.stringify([status,say,name,text,now,lead,used,t.id===big,big===undefined]);if(all===c.last)continue;c.last=all;
   c.root.dataset.status=status;c.root.classList.toggle('chosen',t.id===big);if(t.id===big)c.root.setAttribute('aria-current','true');else c.root.removeAttribute('aria-current');
   c.name.textContent=name;c.lead.hidden=!lead;c.state.textContent=say;c.task.textContent=text;c.task.hidden=!text;c.text.textContent=big===undefined?now||(t.status==='starting'?'Starting…':'Nothing written yet.'):now.split('\n').at(-1)??'';c.now.dataset.empty=String(!now);
   c.bar.hidden=used===undefined;c.fill.style.width=`${Math.max(0,Math.min(100,used??0))}%`;c.bar.dataset.level=(used??0)>=80?'high':'fine';c.plan.textContent=used===undefined?'':`${Math.round(used)}% of the plan used`;
   c.root.setAttribute('aria-label',`${name}, ${say}${text?`, ${text}`:''}. ${t.id===big?'Shown large':'Open'}`);
  }
  // Older lines fade out only when some are really hidden.
  const cut=list.map(t=>{const c=known.get(t.id)!;return c.text.offsetHeight>c.now.clientHeight+1;});list.forEach((t,i)=>known.get(t.id)!.now.classList.toggle('cut',cut[i]));
  // A shell has a card too, but it is not an AI.
  const ais=list.filter(t=>isAiCommand(t.profile.command)).length;count.textContent=ais?`${ais} ${ais===1?'AI':'AIs'}`:'No AI is open';const parts:[string,string][]=[];if(waiting)parts.push(['waiting',`${waiting} ${waiting===1?'needs':'need'} you`]);if(working)parts.push(['working',`${working} working`]);if(limited)parts.push(['limit',`${limited} at the limit`]);
  const words=parts.map(p=>p[1]).join('|');if(sums.dataset.words!==words){sums.dataset.words=words;sums.replaceChildren(...parts.map(([k,v])=>{const s=document.createElement('span');s.dataset.status=k;s.textContent=v;return s;}));}
 }
 new ResizeObserver(size).observe(cards);
 return{/** Shown, with one AI large beside the cards or with none. */show(on:boolean,items:Item[],large:number|undefined){
  board.hidden=!on;big=large;list=items;back.hidden=large===undefined;
  for(const [id,c] of known)if(!items.some(t=>t.id===id)){c.root.remove();known.delete(id);since.delete(id);}
  // Cards exist only while they are shown.
  if(!on){for(const c of known.values())c.root.remove();known.clear();shape='';paint();return;}
  let before:Element|null=null;for(const t of items){let c=known.get(t.id);if(!c)known.set(t.id,c=make(t));if((before?before.nextElementSibling:cards.firstElementChild)!==c.root)before?before.after(c.root):cards.prepend(c.root);before=c.root;}
  size();paint();
 },paint};
}

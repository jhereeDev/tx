import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {statusLabel} from './agent-status';
import {clock,type Limit} from './usage';
import {aiIcon} from './ai-icons';
import {bindDrag} from './arrange';
import type {Item} from './terminals';
import type {Step} from './next';
type Recorded={id:string;title:string;builder:string;provider:string;session:number;at:number;column:State;mark:string;warn:boolean};
type State='todo'|'doing'|'blocked'|'done';
type Task={id:number;title:string;state:State;files:string[];note:string;byUser:boolean;changed:number;rev:number;accepted?:boolean;offer?:{session:number;name:string}|null;history?:{at:number;text:string}[];left?:{kind:string;text:string}|null;owner:null|{session:number;name:string;open:boolean;copy:boolean;limit_until?:number|null};clashes:{file:string;task:number}[]};
type Question={id:number;session:number;name:string;open:boolean;task:number|null;text:string;at:number;answer:string;answered:boolean};
/** A limit of one subscription that is nearly used up, and who surely has room, the freest first. */
type Near={login:string;ids:number[];minutes:number;used:number;resets:number;room:{id:number;used:number}[]};
type View={goal:string;tasks:Task[];questions:Question[];near?:Near[]};
type Hooks={/** What TX recorded by itself. */records?:()=>Recorded[];openRecord?:(id:string)=>void;/** What helps most now. */next?:()=>Step|undefined;take?:(step:Step)=>void;guide?:()=>{text:string;done:boolean}[];project:()=>string;/** Nobody can see this window. */unseen:()=>boolean;sessions:()=>Item[];limits:()=>Limit[];results:()=>{id:number;text:string}[];openResult:(id:number)=>void;ask:()=>void;plans:()=>void;changes:()=>string[];notice:(message:unknown,error?:boolean)=>void;/** Resolves to whether the text is in the prompt. */ send:(id:number,text:string,then:string)=>Promise<boolean>;focus:(id:number)=>void;goOn:(id:number)=>void;/** Go on in the same terminal after the reset. */later:{cut:(ids:number[])=>number[];planned:(id:number)=>number|undefined;/** Also those whose limit has reset meanwhile. */all:()=>{id:number;at:number}[];plan:(id:number)=>void;cancel:(id:number)=>void};tell:(text:string)=>void};
/** Every how many turns of the timer a window without running AIs looks at the board. */
const IDLE=3;
const NAMES:Record<State,string>={todo:'To do',doing:'Doing',blocked:'Stuck',done:'Done'};
const COLUMNS:State[]=['todo','doing','blocked','done'];
/** Finished cards that are shown at once. */
const RECENT=12;
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const push=(text:string,run:()=>void,variant='secondary')=>{const b=node('button',text,`ax-button ax-button-${variant}`);b.type='button';b.onclick=run;return b;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
/** One place for what waits for the user, and for who works on what. What AIs say is kept apart from what TX sees. */
export function createBoard(button:HTMLButtonElement,hooks:Hooks){
 let view:View={goal:'',tasks:[],questions:[]},shown='',busy=false,again=false,repaint:(()=>void)|undefined;
 const drafts=new Map<number,string>(),sent=new Map<number,number>(),told=new Set<string>();
 const waiting=()=>hooks.sessions().filter(t=>t.status==='waiting');
 function paint(){
  const count=view.questions.filter(q=>!q.answered).length+waiting().length+hooks.limits().length+hooks.results().length+(view.near?.length??0);
  button.hidden=!shown;button.textContent=count?`Team · ${count} for you`:'Team';button.dataset.waiting=String(count>0);button.title='Team board, and what waits for you';repaint?.();
 }
 async function ask(given:object){
  const project=hooks.project();if(!project)return;
  const next=await invoke<View|null>('terminal_board',{project,given:{...given,ais:hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login).map(t=>t.id)}});
  if(project!==hooks.project()||!next?.tasks)return;
  for(const q of next.questions){const key=`${project}|${q.id}`;if(told.has(key))continue;
   // The window that has this AI tells the user. If it closed before it could, any other one does.
   if(q.open&&!hooks.sessions().some(t=>t.id===q.session))continue;
   told.add(key);if(shown===project&&!q.answered&&!q.answer)hooks.tell(`${q.name} left you a question.`);}
  view=next;shown=project;paint();
 }
 async function refresh(){
  if(hooks.project()!==shown){view={goal:'',tasks:[],questions:[]};shown='';drafts.clear();sent.clear();paint();}
  if(busy){again=true;return;}busy=true;
  // The board is extra information; work goes on without it. Its window shows what is wrong.
  try{await ask({});failed='';}catch(e){failed=plain(e);paint();}finally{busy=false;if(again){again=false;void refresh();}}
 }
 let failed='';
 function show(){
  const body=node('div','','team'),inbox=node('section','','team-inbox'),top=node('div','','team-goal'),goalText=node('p'),goal=node('input'),change=push('Change',()=>editGoal(true)),board=node('div','','team-board'),side=node('aside','','team-details'),older=node('div','','team-past'),add=node('form','','team-add'),what=node('input'),give=node('button','Add','ax-button ax-button-primary'),more=push('+ Add a task',()=>{add.hidden=false;more.hidden=true;what.focus();});
  goal.id='team-goal';goal.maxLength=1000;goal.value=view.goal;goal.setAttribute('aria-label','Goal of this project');goal.hidden=true;change.id='team-goal-change';top.append(goalText,goal,change);
  what.id='team-task';what.maxLength=200;what.placeholder='In a few words';what.setAttribute('aria-label','New task');give.type='submit';more.id='team-more';more.classList.add('team-more');add.hidden=true;add.append(what,give);
  let opened:number|undefined,all=false;side.hidden=true;side.setAttribute('aria-label','Task');
  // The columns stay, only their cards are replaced. So nothing jumps, and a half-written task is kept.
  const columns=new Map(COLUMNS.map(state=>{const box=node('section'),title=node('h3'),cards=node('div','','team-cards');box.dataset.column=state;box.append(title,cards);if(state==='todo')box.append(add,more);board.append(box);return[state,{box,title,cards}] as const;}));
  const work=node('div','','team-work');work.append(board,side);const first=node('div','','team-first');body.append(first,inbox,top,work,older);
  function editGoal(on:boolean){goal.hidden=!on;goalText.hidden=change.hidden=on;if(on){goal.value=view.goal;goal.focus();}}
  const run=async(given:object)=>{try{dialog.setError('');await ask(given);return true;}catch(e){dialog.setError(plain(e));await refresh();return false;}};
  goal.onchange=()=>void run({action:'goal',text:goal.value});
  goal.onblur=()=>editGoal(false);goal.onkeydown=e=>{if(e.key==='Enter')goal.blur();else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();goal.value=view.goal;editGoal(false);change.focus();}};
  add.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();add.hidden=true;more.hidden=false;more.focus();}};
  add.onsubmit=e=>{e.preventDefault();const text=what.value;if(text.trim())void run({action:'add',text}).then(ok=>{if(ok&&what.value===text)what.value='';});};
  const put=async(id:number,text:string,then:string)=>{dialog.close();return hooks.send(id,text,then);};
  const start=(t:Task)=>`Work on task ${t.id} of the team board: ${t.title}\nRead team_board first and keep the task up to date with update_task.`;
  const called=(id:number)=>{const t=hooks.sessions().find(t=>t.id===id);return t?.displayName??t?.profile.label??'';};
  function question(q:Question){
   const card=node('article'),head=node('header'),who=node('strong',q.name),when=node('span',clock(q.at));card.dataset.kind='question';head.append(who,when);card.append(head,node('p',q.text));
   const actions=node('div','','team-actions'),here=hooks.sessions().some(t=>t.id===q.session&&t.running),dismiss=push(q.answered?'Remove':'Dismiss',()=>void run({action:'dismiss',id:q.id}));
   const answer=node('textarea');answer.rows=2;answer.value=drafts.get(q.id)??q.answer;answer.placeholder='Your answer';answer.setAttribute('aria-label',`Answer to ${q.name}`);answer.oninput=()=>{drafts.set(q.id,answer.value);};card.append(answer);
   if(q.answer&&!q.answered)card.append(node('small','Your answer is in its prompt. Press Enter there to send it.'));
   if(!here)card.append(node('small',q.open?'It is open in another TX window. Answer it there.':'Its terminal is closed. Reopen it to answer.'));
   const go=push(q.answer?'Put in again':'Put answer in terminal',()=>void (async()=>{
    const text=answer.value.trim();if(!text){answer.focus();return;}
    if(await put(q.session,`Answer to your question "${q.text.slice(0,200)}${q.text.length>200?'…':''}":\n${text}`,'Your answer is in the prompt. Press Enter to send it.')){sent.set(q.id,q.session);await ask({action:'inserted',id:q.id,text}).then(()=>drafts.delete(q.id)).catch(e=>hooks.notice(plain(e),true));}
   })(),q.answer?'secondary':'primary');go.disabled=!here;actions.append(go);
   if(q.answer&&!q.answered&&here)actions.prepend(push('Show',()=>{dialog.close();hooks.focus(q.session);},'primary'));
   actions.append(dismiss);card.append(actions);return card;
  }
  function task(t:Task){
   const card=node('article'),head=node('header'),item=hooks.sessions().find(s=>s.id===t.owner?.session&&s.running);card.dataset.state=t.state;card.dataset.task=String(t.id);head.append(node('strong',t.title));
   const to=node('select');to.setAttribute('aria-label',`Who does "${t.title}"`);to.append(new Option('Nobody',''));
   if(t.owner&&!item)to.append(new Option(`${t.owner.name} (${t.owner.open?'other window':'closed'})`,'gone'));
   for(const s of hooks.sessions().filter(s=>s.running))to.append(new Option(`${s.profile.label} · ${statusLabel[s.status]}`,String(s.id)));
   to.value=item?String(item.id):t.owner?'gone':'';to.onchange=()=>{const next=to.value;to.blur();void run({action:'assign',id:t.id,rev:t.rev,...(next?{session:Number(next)}:{})});};if(t.state!=='done')head.append(to);card.append(head);
   if(t.files.length){const files=node('div','','team-files'),changed=t.owner?.copy?[]:hooks.changes();for(const f of t.files){const chip=node('code',f);if(changed.some(c=>c===f||c.startsWith(f+'/'))){chip.dataset.changed='true';chip.title='Has changes that are not committed. TX cannot tell who made them.';}files.append(chip);}card.append(files);}
   if(t.left?.text)card.append(node('p',t.left.text,'team-left'));
   else if(t.state!=='done'&&t.owner?.limit_until&&t.owner.limit_until*1000>Date.now())card.append(node('p',`${t.owner.name} reached its usage limit. It resets at ${clock(t.owner.limit_until)}.`));
   if(t.offer?.name)card.append(node('p',`Offered to ${t.offer.name}. It stays with ${t.owner?.name??'the current AI'} until ${t.offer.name} accepts.`));
   if(t.accepted===false&&t.owner&&!t.left)card.append(node('p',`${t.owner.name} has not taken this task.`));
   if(t.history?.length){const past=node('ol','','team-history');for(const h of t.history)past.append(node('li',h.text));card.append(past);}
   if(t.note)card.append(node('p',`${t.owner?.name??'An AI'} says: ${t.note}`));
   for(const c of t.clashes){const other=view.tasks.find(x=>x.id===c.task);card.append(node('p',`${other?.owner?.name??'Another AI'} is also working on ${c.file}.`,'team-clash'));}
   const actions=node('div','','team-actions');
   if(t.state==='done')actions.append(push('Open again',()=>void run({action:'state',id:t.id,rev:t.rev,state:t.owner?'doing':'todo'})));
   else{
    if(item)actions.append(push('Put in its prompt',()=>void put(item.id,start(t),'The task is in the prompt. Press Enter to start.')));
    if(t.left){const other=hooks.sessions().find(s=>s.running&&s.id!==t.owner?.session);if(other)actions.append(push(`Give to ${other.profile.label}`,()=>void run({action:'assign',id:t.id,rev:t.rev,session:other.id}),'primary'));actions.append(push('Put back to to do',()=>void run({action:'state',id:t.id,rev:t.rev,state:'todo'})));}
    actions.append(push('Mark done',()=>void run({action:'state',id:t.id,rev:t.rev,state:'done'})));
   }
   let sure=false;const remove=push('Remove',()=>{if(!sure){sure=true;remove.textContent='Remove for good?';return;}void run({action:'remove',id:t.id});});actions.append(remove);card.append(actions);return card;
  }
  /** Only what is needed to recognise a task. The rest opens on a click. */
  function small(t:Task){
   const card=node('button','','team-card'),foot=node('span','','team-foot'),who=node('span','','team-who'),item=hooks.sessions().find(s=>s.id===t.owner?.session&&s.running),limit=t.state!=='done'&&!!t.owner?.limit_until&&t.owner.limit_until*1000>Date.now();
   card.type='button';card.dataset.card=String(t.id);card.setAttribute('aria-expanded',String(opened===t.id));card.append(node('strong',t.title));
   if(t.owner){const icon=item&&aiIcon(item.profile.command,13);if(icon)who.append(icon);who.append(node('span',t.owner.name));if(item&&t.state!=='done')who.dataset.status=item.status;}else who.textContent=t.state==='done'?'':'No AI yet';
   foot.append(who);const mark=(text:string,title:string,kind='')=>{const m=node('span',text,'team-mark');m.title=title;if(kind)m.dataset.kind=kind;foot.append(m);};
   if(limit)mark('Limit',`Resets at ${clock(t.owner!.limit_until!)}`,'warn');
   if(t.left)mark('Left behind',t.left.text,'warn');
   if(t.offer?.name)mark(`Offered to ${t.offer.name}`,`Stays with ${t.owner?.name??'the current AI'} until ${t.offer.name} accepts.`);
   if(t.clashes.length)mark('Same file','Another AI works on the same file','warn');
   if(t.files.length)mark(`${t.files.length} ${t.files.length===1?'file':'files'}`,t.files.join('\n'));
   card.append(foot);card.onclick=()=>{opened=opened===t.id?undefined:t.id;last='';repaint?.();if(opened)side.querySelector<HTMLElement>('button')?.focus();};
   bindDrag(card,card,{id:0,mode:'swap',targets:()=>COLUMNS.filter(c=>c!==t.state).map(c=>({id:COLUMNS.indexOf(c)+1,element:columns.get(c)!.box})),drop:to=>void run({action:'state',id:t.id,rev:t.rev,state:COLUMNS[to-1]}),busy:on=>{dragging=on;if(!on)repaint?.();}});
   return card;
  }
  /** A task that TX recorded from the user's words. An AI that keeps its own card for the same work replaces it. */
  const recorded=()=>(hooks.records?.()??[]).filter(r=>!view.tasks.some(t=>t.owner?.session===r.session&&t.changed>=r.at)).sort((a,b)=>b.at-a.at);
  function seen(r:Recorded){
   const card=node('button','','team-card'),foot=node('span','','team-foot'),who=node('span','','team-who'),icon=aiIcon(r.provider,13),mark=node('span',r.mark,'team-mark');card.type='button';card.dataset.recorded=r.id;card.title='Recorded by TX from what you asked';if(icon)who.append(icon);who.append(node('span',r.builder));if(r.warn)mark.dataset.kind='warn';foot.append(who,mark);card.append(node('strong',r.title),foot);card.onclick=()=>{dialog.close();hooks.openRecord?.(r.id);};return card;
  }
  /** One proposal, and for a new project how far the first round is. */
  function ahead(){
   const step=hooks.next?.(),way=hooks.guide?.()??[],box=node('section','','team-next');if(!step&&(!way.length||way.every(w=>w.done)))return[];
   if(step){const row=node('div','','team-next-row');row.append(node('p',step.text),push(step.button,()=>{dialog.close();hooks.take?.(step);},'primary'));box.append(row);}
   if(way.some(w=>!w.done)){const list=node('ol','','team-way');for(const w of way){const li=node('li',w.text);li.dataset.done=String(w.done);if(w.done)li.setAttribute('aria-label',`${w.text}, done`);list.append(li);}box.append(list);}
   return[box];
  }
  let last='',dragging=false;
  repaint=()=>{
   if(!shown){dialog.close();return;}
   const now=JSON.stringify([view,failed,hooks.limits(),hooks.limits().map(l=>hooks.later.cut(l.ids)),hooks.later.all(),hooks.results(),hooks.changes(),hooks.records?.(),hooks.next?.(),hooks.guide?.(),hooks.sessions().map(s=>[s.id,s.running,s.status])]);if(now===last)return;
   if(dragging)return;
   // Never take away a field the user is typing or choosing in.
   const at=document.activeElement;if(at instanceof HTMLElement&&(inbox.contains(at)||side.contains(at)||older.contains(at))&&/^(TEXTAREA|SELECT)$/.test(at.tagName))return;
   last=now;if(failed)dialog.setError(failed);if(at!==goal)goal.value=view.goal;
   goalText.textContent=view.goal||'Tell your lead AI what you want to build. The tasks appear here by themselves.';goalText.dataset.empty=String(!view.goal);change.textContent=view.goal?'Change':'Set a goal';
   const mine:HTMLElement[]=view.questions.filter(q=>!q.answered).map(question);
   for(const s of waiting()){const card=node('article'),actions=node('div','','team-actions');card.dataset.kind='waiting';card.append(node('p',`${s.profile.label} seems to wait for an answer in its terminal.`));actions.append(push('Show',()=>{dialog.close();hooks.focus(s.id);},'primary'));card.append(actions);mine.push(card);}
   for(const r of hooks.results()){const card=node('article'),actions=node('div','','team-actions');card.dataset.kind='result';card.append(node('p',r.text));actions.append(push('Open',()=>{dialog.close();hooks.openResult(r.id);},'primary'));card.append(actions);mine.push(card);}
   for(const p of hooks.later.all()){const card=node('article'),actions=node('div','','team-actions');card.dataset.kind='later';card.append(node('p',`${called(p.id)} goes on by itself a minute after ${clock(p.at)}, unless you type there.`));actions.append(push('Do not continue',()=>hooks.later.cancel(p.id)));card.append(actions);mine.push(card);}
   for(const l of hooks.limits()){const card=node('article'),actions=node('div','','team-actions');card.dataset.kind='limit';card.append(node('p',`${l.name} reached its usage limit. It resets at ${clock(l.until)}.`));actions.append(push('Continue in another AI…',()=>{dialog.close();hooks.goOn(l.ids[0]);},'primary'));
    for(const id of hooks.later.cut(l.ids))if(!hooks.later.planned(id))actions.append(push(`Continue ${called(id)} when it resets`,()=>hooks.later.plan(id)));card.append(actions);mine.push(card);}
   for(const l of view.near??[]){
    const card=node('article'),actions=node('div','','team-actions'),names=[...new Set(l.ids.map(called).filter(Boolean))].join(', ');if(!names)continue;
    const free=l.room.filter(r=>called(r.id)),to=free.find(r=>hooks.sessions().some(s=>s.id===r.id&&s.status==='ready'))??free[0];card.dataset.kind='near';
    card.append(node('p',`${names} has used ${Math.floor(l.used)}% of its limit for ${l.minutes===10080?'the week':l.minutes%1440?`${Math.round(l.minutes/60)} hours`:`${l.minutes/1440} days`}. It resets at ${clock(l.resets)}. ${to?`${called(to.id)} still has room (${Math.round(to.used)}% used).`:'No other open AI is known to have room.'}`));
    // Only this click moves a task, and the user still presses Enter there.
    if(to)for(const t of view.tasks.filter(t=>t.state!=='done'&&t.owner&&l.ids.includes(t.owner.session)))actions.append(push(`Give “${t.title.length>40?`${t.title.slice(0,40)}…`:t.title}” to ${called(to.id)}`,()=>void run({action:'assign',id:t.id,rev:t.rev,session:to.id}).then(ok=>{if(ok)return put(to.id,`${start(t)}\n${t.owner!.name} worked on it before, so it may be half done. Read its note and look at the changes first.${t.owner!.copy?' Those changes are in a separate copy of the project.':''}`,`The task is now with ${called(to.id)}. Press Enter there to start.`);}),'primary'));
    actions.append(push('Dismiss',()=>void run({action:'warned',limit:{login:l.login,minutes:l.minutes,resets:l.resets}})));card.append(actions);mine.push(card);
   }
   {const held=at instanceof HTMLElement&&first.contains(at);first.replaceChildren(...ahead());if(held)first.querySelector('button')?.focus();}
   inbox.replaceChildren(...(mine.length?[node('h3',`For you ${mine.length}`),...mine]:[node('p','Nothing waits for you.','team-empty')]));
   const held=at instanceof HTMLElement&&board.contains(at)?at.dataset.card??at.dataset.recorded:undefined,extra=recorded();
   for(const [state,{title,cards}] of columns){
    const some=view.tasks.filter(t=>t.state===state),own=extra.filter(r=>r.column===state);if(state==='done')some.sort((a,b)=>b.changed-a.changed);
    title.replaceChildren(node('span',NAMES[state]),node('span',String(some.length+own.length),'team-count'));if(state==='done')title.title='As your AIs report it';
    const every=[...own.map(r=>({at:r.at,card:()=>seen(r)})),...some.map(t=>({at:t.changed,card:()=>small(t)}))];if(state==='done')every.sort((a,b)=>b.at-a.at);const list=state==='done'&&!all?every.slice(0,RECENT):every;cards.replaceChildren(...list.map(e=>e.card()));
    if(list.length<every.length)cards.append(push(`Show all ${every.length}`,()=>{all=true;last='';repaint?.();}));
   }
   if(held)board.querySelector<HTMLElement>(`[data-card="${held}"],[data-recorded="${held}"]`)?.focus();
   const open=view.tasks.find(t=>t.id===opened);side.hidden=!open;
   if(open){
    const inside=at instanceof HTMLElement&&side.contains(at)?[...side.querySelectorAll('button')].indexOf(at as HTMLButtonElement):-1;
    const shut=push('Close',()=>{const id=opened;opened=undefined;last='';repaint?.();board.querySelector<HTMLElement>(`[data-card="${id}"]`)?.focus();}),head=node('div','','team-side-head'),state=node('select');
    state.setAttribute('aria-label',`Column of "${open.title}"`);for(const c of COLUMNS)state.append(new Option(NAMES[c],c));state.value=open.state;state.onchange=()=>{const next=state.value;state.blur();void run({action:'state',id:open.id,rev:open.rev,state:next});};
    head.append(state,shut);side.replaceChildren(head,task(open));if(inside>=0)side.querySelectorAll('button')[inside]?.focus();
   }else side.replaceChildren();
   const past=view.questions.filter(q=>q.answered).reverse();
   if(past.length){const more=node('details');more.open=!!older.querySelector<HTMLDetailsElement>('details[data-kind=past]')?.open;more.dataset.kind='past';more.append(node('summary',`Answered questions ${past.length} · you pressed Enter after TX put your answer in`),...past.map(question));older.replaceChildren(more);}else older.replaceChildren();
  };
  const dialog=createDialog({id:'team-dialog',title:'Team',description:'What your AIs are doing. They keep it up to date themselves. Drag a card to move it, click it for more.',body,actions:[{id:'team-ask',label:'Ask several AIs…',run:()=>{setTimeout(hooks.ask);}},{id:'team-plans',label:'Scheduled tasks…',run:()=>{setTimeout(hooks.plans);}},{id:'team-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialog.destroy();}});
  body.addEventListener('focusout',()=>setTimeout(()=>repaint?.()));repaint();dialog.open();void refresh();
 }
 // The AIs may work in another window of this project. Without any here, looking less often is enough.
 let skipped=0;
 const tick=()=>{if(hooks.project()!==shown||repaint||hooks.sessions().some(t=>t.running)||!hooks.unseen()&&++skipped>=IDLE){skipped=0;void refresh();}};
 button.onclick=show;setInterval(tick,3000);window.addEventListener('focus',()=>{if(hooks.project())void refresh();});
 return {show,refresh,paint,
  /** The user pressed Enter there, so an answer that TX inserted is probably sent. It stays under Answered questions. */
  asked(item:Item){for(const [id,session] of sent)if(session===item.id){sent.delete(id);void ask({action:'answered',id}).catch(()=>{});}},
  /** The user moved the work of one terminal to another one. */
  async transfer(from:number,to:number){await ask({action:'hand',from,session:to});},
  moved(from:number,to:number){void ask({action:'hand',from,session:to}).catch(e=>hooks.notice(`The team board still shows the old owner: ${plain(e)}`,true));}};
}

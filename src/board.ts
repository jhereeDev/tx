import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {statusLabel} from './agent-status';
import {clock,type Limit} from './usage';
import type {Item} from './terminals';
type State='todo'|'doing'|'blocked'|'done';
type Task={id:number;title:string;state:State;files:string[];note:string;byUser:boolean;changed:number;rev:number;owner:null|{session:number;name:string;open:boolean;copy:boolean;limit_until?:number|null};clashes:{file:string;task:number}[]};
type Question={id:number;session:number;name:string;open:boolean;task:number|null;text:string;at:number;answer:string;answered:boolean};
/** A limit of one subscription that is nearly used up, and who surely has room, the freest first. */
type Near={login:string;ids:number[];minutes:number;used:number;resets:number;room:{id:number;used:number}[]};
type View={goal:string;tasks:Task[];questions:Question[];near?:Near[]};
type Hooks={project:()=>string;/** Nobody can see this window. */unseen:()=>boolean;sessions:()=>Item[];limits:()=>Limit[];results:()=>{id:number;text:string}[];openResult:(id:number)=>void;ask:()=>void;plans:()=>void;changes:()=>string[];notice:(message:unknown,error?:boolean)=>void;/** Resolves to whether the text is in the prompt. */ send:(id:number,text:string,then:string)=>Promise<boolean>;focus:(id:number)=>void;goOn:(id:number)=>void;/** Go on in the same terminal after the reset. */later:{cut:(ids:number[])=>number[];planned:(id:number)=>number|undefined;/** Also those whose limit has reset meanwhile. */all:()=>{id:number;at:number}[];plan:(id:number)=>void;cancel:(id:number)=>void};tell:(text:string)=>void};
/** Every how many turns of the timer a window without running AIs looks at the board. */
const IDLE=3;
const NAMES:Record<State,string>={doing:'Doing',blocked:'Blocked',todo:'To do',done:'Done'};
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
  const body=node('div','','team'),inbox=node('section'),goal=node('input'),goalField=node('label','','ax-field'),list=node('section'),add=node('form','','team-add'),what=node('input'),give=node('button','Add task','ax-button ax-button-primary');
  goal.id='team-goal';goal.maxLength=1000;goal.placeholder='What should this project reach next? Your AIs read this.';goal.value=view.goal;goalField.append(node('span','Goal'),goal);
  what.id='team-task';what.maxLength=200;what.placeholder='Add a task for your AIs';what.setAttribute('aria-label','New task');give.type='submit';add.append(what,give);body.append(inbox,goalField,add,list);
  const run=async(given:object)=>{try{dialog.setError('');await ask(given);return true;}catch(e){dialog.setError(plain(e));await refresh();return false;}};
  goal.onchange=()=>void run({action:'goal',text:goal.value});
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
   if(t.state!=='done'&&t.owner?.limit_until&&t.owner.limit_until*1000>Date.now())card.append(node('p',`${t.owner.name} reached its usage limit. It resets at ${clock(t.owner.limit_until)}.`));
   if(t.note)card.append(node('p',`${t.owner?.name??'An AI'} says: ${t.note}`));
   for(const c of t.clashes){const other=view.tasks.find(x=>x.id===c.task);card.append(node('p',`${other?.owner?.name??'Another AI'} is also working on ${c.file}.`,'team-clash'));}
   const actions=node('div','','team-actions');
   if(t.state==='done')actions.append(push('Open again',()=>void run({action:'state',id:t.id,rev:t.rev,state:t.owner?'doing':'todo'})));
   else{
    if(item)actions.append(push('Put in its prompt',()=>void put(item.id,start(t),'The task is in the prompt. Press Enter to start.')));
    actions.append(push('Mark done',()=>void run({action:'state',id:t.id,rev:t.rev,state:'done'})));
   }
   let sure=false;const remove=push('Remove',()=>{if(!sure){sure=true;remove.textContent='Remove for good?';return;}void run({action:'remove',id:t.id});});actions.append(remove);card.append(actions);return card;
  }
  let last='';
  repaint=()=>{
   if(!shown){dialog.close();return;}
   const now=JSON.stringify([view,failed,hooks.limits(),hooks.limits().map(l=>hooks.later.cut(l.ids)),hooks.later.all(),hooks.results(),hooks.changes(),hooks.sessions().map(s=>[s.id,s.running,s.status])]);if(now===last)return;
   // Never take away a field the user is typing or choosing in.
   const at=document.activeElement;if(at instanceof HTMLElement&&(inbox.contains(at)||list.contains(at))&&/^(TEXTAREA|SELECT)$/.test(at.tagName))return;
   last=now;if(failed)dialog.setError(failed);if(at!==goal)goal.value=view.goal;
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
   inbox.replaceChildren(node('h3','For you'),...(mine.length?mine:[node('p','Nothing waits for you.','team-empty')]));
   const parts:HTMLElement[]=[];
   for(const state of ['blocked','doing','todo'] as const){const some=view.tasks.filter(t=>t.state===state);if(some.length)parts.push(node('h3',`${NAMES[state]} ${some.length}`),...some.map(task));}
   const done=view.tasks.filter(t=>t.state==='done').sort((a,b)=>b.changed-a.changed);
   if(done.length){const old=list.querySelector<HTMLDetailsElement>('details[data-kind=done]'),more=node('details');more.open=!!old?.open;more.dataset.kind='done';more.append(node('summary',`Done ${done.length} · as your AIs report it`),...done.map(task));parts.push(more);}
   const past=view.questions.filter(q=>q.answered).reverse();
   if(past.length){const more=node('details');more.open=!!list.querySelector<HTMLDetailsElement>('details[data-kind=past]')?.open;more.dataset.kind='past';more.append(node('summary',`Answered questions ${past.length} · you pressed Enter after TX put your answer in`),...past.map(question));parts.push(more);}
   list.replaceChildren(...(parts.length?parts:[node('p','No tasks yet. Your AIs add their own when they start larger work, or add one here.','team-empty')]));
  };
  const dialog=createDialog({id:'team-dialog',title:'Team',description:'Shared by you and every AI of this project. AIs read it when they start larger work.',body,actions:[{id:'team-ask',label:'Ask several AIs…',run:()=>{setTimeout(hooks.ask);}},{id:'team-plans',label:'Scheduled tasks…',run:()=>{setTimeout(hooks.plans);}},{id:'team-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialog.destroy();}});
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
  moved(from:number,to:number){void ask({action:'hand',from,session:to}).catch(e=>hooks.notice(`The team board still shows the old owner: ${plain(e)}`,true));}};
}

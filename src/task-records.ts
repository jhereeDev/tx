import {candidateGroups,type Candidate} from './challenge';
import {ask as askCost,blocked as costBlocked,fill,paint as paintCost} from './cost';
import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {aiIcon} from './ai-icons';
/** What the user asked for, and what became of it. TX records it once; nobody fills in a form. The Rust side decides what runs. */
type State='prepared'|'queued'|'attacking'|'proving'|'repairing'|'held'|'broken'|'fixed'|'inconclusive'|'stopped'|'limit';
type Reason=string|{code:string;text:string}|null;
type Words={text:string;sourceId?:string;at?:number;origin?:string;complete?:boolean};
type Mode='automatic'|'ask'|'off';
type Terms={accounts:{id:string;name:string;provider:string;role:string}[];command:string;check:string;maxAttempts:number;maxRepairRounds:number;maxSeconds:number;maxTasksPerDay:number};
export type Task={candidates?:Candidate[];readingId?:string;id:string;parentTaskId?:string|null;assignment?:{text:string}|null;sessionId:number;builder:string;provider:string;revision:string;taskRevision:number;headline?:string;batchTaskIds?:string[];stopGeneration:number;state:State;reason:Reason;at:number;updated:number;request:Words;corrections:Words[];capture:{complete:boolean;missing:string[];finished:boolean;childrenFinished?:boolean;buildersFinished?:boolean;testAnywayAvailable?:boolean;testedByAccountId?:string};/** The separate copy it was made in, or nothing for the project itself. */copyName?:string|null;importedFromTaskIds?:string[];testers?:{accountId:string;name:string;alsoAuthor:boolean;status:'used'|'limit'}[];capability:{mode:'automatic'|'ask'|'none';reason:Reason};claims:{text:string}|null;attemptedBehaviours:{phase:'blind'|'claims'|'contract';text:string;evidenceRunIds:string[]}[];proofIds:string[];budget:{attempts:number;repairs:number;startedAt:number|null;deadlineAt:number|null};mixedChanges:boolean;claimedFiles?:string[]};
type View={version:number;sequence:number;policy:(Terms&{mode:Mode;used:number})|null;proposal:(Terms&{id:string|null;reasons:string[]})|null;capabilities:{sessionId:number;provider:string;mode:string;reason:Reason}[];tasks:Task[];running:boolean};
type Hooks={project:()=>string;sessions?:()=>{id:number;running:boolean;profile:{id:string;accountId?:string;label:string}}[];notice:(message:unknown,error?:boolean)=>void;/** The old way, with a goal typed by hand. */byHand:()=>void;/** One proof with its test and output. */proof:(id:string)=>void;focus:(session:number)=>void;tell:(text:string,tone:'done'|'attention')=>void;changed:()=>void;/** One page about a finished task. */result?:(id:string)=>void;forgot?:(taskId:string)=>void};
const EVERY=2000,ACTIVE:State[]=['queued','attacking','proving','repairing'],SHOWN=20;
const HEAD:Record<State,string>={prepared:'Not attacked yet',queued:'Next in line',attacking:'Another AI looks for a way to break it',proving:'TX runs the test',repairing:'The builder fixes it',held:'No defect proven',broken:'It breaks',fixed:'Broken, then fixed',inconclusive:'No clear result',stopped:'Stopped',limit:'Limit reached'};
/** Why a finished task has not been tested yet. Rust names it; the words are here. */
const WAIT:Record<string,string>={waitingCompletion:'Being built',waitingChildren:'Waits for its parts',waitingBuilders:'Waits for the other AIs here',needsParent:'Not from your own words',needsConsent:'Waits for your yes',ready:'Ready to test'};
const repaired=(t:Task)=>t.state==='held'&&t.proofIds.length>0;
const headline=(t:Task)=>repaired(t)?'Broken, then fixed':t.state==='prepared'?WAIT[t.headline??'']??(t.capture.finished?HEAD.prepared:WAIT.waitingCompletion):HEAD[t.state]??t.state;
const ready=(t:Task)=>t.capture.finished&&t.capture.childrenFinished!==false&&t.capture.buildersFinished!==false&&t.headline!=='needsParent';
const PHASE={blind:'From your words',claims:'From what the builder claims',contract:'Where two parts meet'};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const push=(text:string,run:()=>void,variant='secondary')=>{const b=node('button',text,`ax-button ax-button-${variant}`);b.type='button';b.onclick=run;return b;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
export const why=(r:Reason)=>typeof r==='string'?r:r?.text??'';
/** Where a task stands on its way. Exactly one step is current while it runs. */
export function line(t:Pick<Task,'state'|'capture'|'budget'>):{name:string;state:'done'|'now'|'todo'|'bad'}[]{
 const end=!ACTIVE.includes(t.state)&&t.state!=='prepared',at=!t.capture.finished?1:t.state==='prepared'||t.state==='queued'||t.state==='attacking'||t.state==='proving'?2:t.state==='repairing'?3:4,fixes=t.budget.repairs>0||t.state==='repairing';
 return ['Asked','Built','Tested','Fixed','Result'].map((name,i)=>({name,state:i===4&&end?(t.state==='held'||t.state==='fixed'?'done':'bad'):i===3&&at>3&&!fixes?'todo':i===2&&end&&!t.budget.attempts?'todo':i<at?'done':i===at?'now':'todo'} as const));
}
const minutes=(s:number)=>`${Math.round(s/60)} minutes`;
export function createRecords(hooks:Hooks){
 let view:View|undefined,project='',busy=false,failures=0,repaint:(()=>void)|undefined,opened:string|undefined;const before=new Map<string,State>(),told=new Set<string>();
 const valid=(v:unknown):v is View=>!!v&&typeof v==='object'&&(v as View).version===1&&Array.isArray((v as View).tasks);
 async function call(given:object){const own=hooks.project(),next=await invoke<unknown>('task_records',{given:{...given,workspaceRoot:own}});if(own!==hooks.project()||!valid(next))return;
  // A slow answer is older than what is shown.
  if(view&&project===own&&next.sequence<view.sequence)return;
  const first=project!==own||!view;project=own;view=next;
  const said=new Set<string>();
  for(const t of next.tasks){
   // While it goes on by itself, a proof or a repair is a step and not yet the result.
   if(next.running&&(t.state==='broken'||t.state==='fixed'))continue;
   const was=before.get(t.id);before.set(t.id,t.state);if(first||!was||was===t.state||!ACTIVE.includes(was)||ACTIVE.includes(t.state)||t.state==='prepared'||t.state==='stopped'||repaint)continue;
   // Several AIs in one folder are tested together: one result, one notice.
   const group=t.batchTaskIds?.length?[...t.batchTaskIds].sort().join(' '):t.id;if(said.has(group))continue;said.add(group);hooks.tell(`${headline(t)} · ${title(t)}`,t.state==='held'||t.state==='fixed'?'done':'attention');}
  const offer=next.proposal?.id;if(offer&&!next.policy&&!told.has(offer)&&next.tasks.length&&!repaint){told.add(offer);hooks.tell('TX can let your AIs test each other’s work by itself.','attention');}
  hooks.changed();repaint?.();}
 const title=(t:Task)=>{const text=(t.assignment?.text??t.request.text).trim().split('\n')[0];return text.length>70?`${text.slice(0,69)}…`:text;};
 async function tick(){const own=hooks.project();if(own!==project){view=undefined;before.clear();failures=0;project=own;repaint?.();}
  if(!own||busy||failures>4)return;busy=true;try{await call({action:view?'scan':'view'});failures=0;}catch(e){failures++;if(failures===5&&view)hooks.notice(`TX stopped following your tasks: ${plain(e)}`,true);}finally{busy=false;}}
 const current=()=>view?.tasks.find(t=>ACTIVE.includes(t.state));
 function show(id?:string){
  if(repaint)return;if(!view){hooks.byHand();return;}opened=id??current()?.id;
  const body=node('div','','records'),dialog=createDialog({id:'records-dialog',title:'Tested by your AIs',description:'When one AI finishes, the others try to break its work. Only a test that TX ran itself counts.',body,actions:[{id:'records-hand',label:'Challenge by hand…',run:()=>{setTimeout(hooks.byHand);}},{id:'records-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialog.destroy();}});
  const run=async(given:object)=>{dialog.setError('');try{await call(given);const asked=given as {action?:string;taskId?:string};if(asked.action==='forget'&&asked.taskId)hooks.forgot?.(asked.taskId);}catch(e){dialog.setError(plain(e));}};
  function terms(p:Terms){const list=node('dl','','records-terms'),row=(name:string,value:string)=>{if(value)list.append(node('dt',name),node('dd',value));};
   row('AIs',p.accounts.map(a=>`${a.name} (${a.role==='builder'?'builds':'tests'})`).join(', '));row('Runs on this PC',[p.command,p.check].filter(Boolean).join('\n'));row('Limits',`${p.maxTasksPerDay} tasks a day, ${minutes(p.maxSeconds)} each, ${p.maxAttempts} tries to break it, ${p.maxRepairRounds} repairs`);return list;}
  function offer(){
   const p=view!.proposal,on=view!.policy,box=node('section','','records-offer');
   if(on&&on.mode!=='off'&&(!p||p.id===(on as {proposalId?:string}).proposalId||!p.id)){const head=node('div','','records-row');head.append(node('span',`${on.mode==='automatic'?'Runs by itself':'Asks you first'} · ${on.used} of ${on.maxTasksPerDay} today`),push('Switch off',()=>void run({action:'configure',mode:'off'})));box.append(head);const cost=node('div','','cost-card');cost.id='challenge-auto-cost';box.append(cost);const rows=()=>fill((on.accounts??[]).map(a=>({key:a.id,name:a.name})),hooks.sessions?.()??[]);void rows().then(list=>askCost('challenge','estimate',list)).then(view=>paintCost(cost,view,()=>void rows().then(list=>askCost('challenge','estimate',list)).then(next=>paintCost(cost,next,()=>{})))).catch(()=>paintCost(cost,undefined,()=>{}));const more=node('details');more.append(node('summary','What it may use'),terms(on));box.append(more);return box;}
   if(!p||!p.id){box.append(node('p',p?.reasons?.length?p.reasons.join(' '):'TX cannot test work here yet: it needs a second AI and a way to run the tests of this project.'));return box;}
   box.dataset.ask='true';box.append(node('h3',on&&on.mode!=='off'?'Something changed. Is this still right?':'Let your AIs test each other’s work?'),node('p','You keep talking to your AIs as before. TX does the rest, uses your own subscriptions and never pushes, publishes or deletes.'),terms(p));
   const choose=(mode:Mode)=>void run({action:'configure',proposalId:p.id,mode,approved:true}),row=node('div','','team-actions');row.append(push('Yes, by itself',()=>choose('automatic'),'primary'),push('Ask me each time',()=>choose('ask')));box.append(row);return box;
  }
  function card(t:Task){
   const box=node('article','','record'),head=node('button','','record-head'),who=node('span','','record-who'),icon=aiIcon(t.provider,13);box.dataset.record=t.id;box.dataset.state=t.state;if(t.parentTaskId)box.dataset.part='true';head.type='button';head.setAttribute('aria-expanded',String(opened===t.id));
   if(icon)who.append(icon);who.append(node('span',t.builder));if(t.copyName)who.append(node('span',`in copy “${t.copyName}”`,'record-copy'));else if(t.importedFromTaskIds?.length)who.append(node('span','brought in from a copy','record-copy'));head.append(node('strong',title(t)),who,node('span',headline(t),'record-state'));head.onclick=()=>{opened=opened===t.id?undefined:t.id;last='';repaint?.();};
   const way=node('ol','','record-line');for(const s of line(t)){const li=node('li',s.name);li.dataset.state=s.state;if(s.state==='now')li.setAttribute('aria-current','step');way.append(li);}box.append(head,way);
   const actions=node('div','','team-actions');
   if(ACTIVE.includes(t.state))actions.append(push('Stop',()=>void run({action:'stop',taskId:t.id})));
   else if(t.state==='prepared'&&ready(t)&&t.capability.mode!=='none'&&view!.policy&&view!.policy.mode!=='off')actions.append(push('Try to break it',()=>void (async()=>{const list=await fill((view!.policy!.accounts??[]).map(a=>({key:a.id,name:a.name})),hooks.sessions?.()??[]);const cost=await askCost('challenge','estimate',list).catch(()=>undefined);if(costBlocked(cost)){dialog.setError(cost?.hold||'A chosen AI is already at the stop mark. TX starts no new step. It can go on later, after the reset.');return;}await run({action:'start',taskId:t.id,revision:t.revision,stopGeneration:t.stopGeneration});})(),'primary'));
   else if(t.state==='prepared'&&t.capture.testAnywayAvailable&&view!.policy&&view!.policy.mode!=='off')actions.append(push('Test anyway',()=>void run({action:'start',taskId:t.id,revision:t.revision,stopGeneration:t.stopGeneration,testAnyway:true,expectedTaskRevision:t.taskRevision})));
   if(['stopped','limit','inconclusive'].includes(t.state)&&t.candidates?.some(c=>c.outcome==='notTried')&&view!.policy?.mode!=='off')actions.append(push('Continue remaining checks',()=>void run({action:'start',taskId:t.id,revision:t.revision,stopGeneration:t.stopGeneration})));
   if(hooks.result&&t.capture.finished&&!ACTIVE.includes(t.state)&&!t.parentTaskId)actions.append(push('See the result',()=>{dialog.close();hooks.result!(t.id);}));
   if(t.proofIds.length)actions.append(push('Show the proof',()=>{dialog.close();hooks.proof(t.proofIds.at(-1)!);},t.state==='broken'?'primary':'secondary'));
   if(why(t.reason))box.append(node('p',why(t.reason),'record-why'));else if(t.state==='prepared'&&t.capability.mode!=='automatic'&&why(t.capability.reason))box.append(node('p',why(t.capability.reason),'record-why'));
   if(t.state==='held')box.append(node('p',repaired(t)?'The defect that was proven is fixed. After that the other AIs could not prove another one, which is not a guarantee.':'This is not a guarantee: the other AIs could not prove a defect this time.','record-why'));
   const by=t.testers?.find(x=>x.status==='used'&&x.accountId===t.capture.testedByAccountId);if(by?.alsoAuthor)box.append(node('p','Tested by an AI that also worked on it. A second AI account makes this check stronger.','record-why'));
   if(opened===t.id){
    if(t.candidates?.length)box.append(candidateGroups(t.candidates,ACTIVE.includes(t.state)?undefined:id=>void run({action:'intent',taskId:t.id,candidateId:id,wanted:true,expectedTaskRevision:t.taskRevision}),id=>{dialog.close();hooks.proof(id);}));

    const words=(name:string,text:string)=>{const s=node('section');s.append(node('h4',name),node('p',text));return s;};box.append(words(t.assignment?'You asked':'Your words',t.request.text));if(t.assignment)box.append(words('This part',t.assignment.text));for(const c of t.corrections)box.append(words('You added',c.text));
    if(t.attemptedBehaviours.length){const s=node('section'),list=node('ul');s.append(node('h4','How they tried to break it'),list);for(const b of t.attemptedBehaviours){const li=node('li',b.text);li.append(node('small',`${PHASE[b.phase]??''}${b.evidenceRunIds.length?' · test ran':' · no test ran'}`));list.append(li);}box.append(s);}
    if(t.claims)box.append(words(`${t.builder} claims, not checked`,t.claims.text));if(t.mixedChanges)box.append(node('p','Several AIs changed files here, so this result is about all of their changes.','record-why'));
    let sure=false;const forget=push('Forget',()=>{if(!sure){sure=true;forget.textContent='Forget these words?';return;}void run({action:'forget',taskId:t.id,expectedTaskRevision:t.taskRevision});});forget.title='Removes the text from TX. The AI’s own history stays.';actions.append(push('Go to the AI',()=>{dialog.close();hooks.focus(t.sessionId);}),forget);
   }
   if(actions.childElementCount)box.append(actions);return box;
  }
  let last='';
  repaint=()=>{if(!view||project!==hooks.project()){dialog.close();return;}
   const now=JSON.stringify([view.policy,view.proposal,view.tasks,opened]);if(now===last)return;last=now;
   const at=document.activeElement as HTMLElement|null,buttons=()=>[...body.querySelectorAll<HTMLElement>('button,summary')],key=at&&body.contains(at)?`${at.closest<HTMLElement>('[data-record]')?.dataset.record??''}|${at.textContent}`:'',open=!!body.querySelector<HTMLDetailsElement>('details')?.open,top=body.scrollTop;
   const roots=view.tasks.filter(t=>!t.parentTaskId||!view!.tasks.some(p=>p.id===t.parentTaskId)).sort((a,b)=>b.at-a.at).slice(0,SHOWN),list=roots.flatMap(t=>[card(t),...view!.tasks.filter(c=>c.parentTaskId===t.id).sort((a,b)=>a.at-b.at).map(card)]);
   body.replaceChildren(offer(),...(list.length?list:[node('p','Nothing recorded yet. Tell an AI what you want; it appears here by itself.','team-empty')]));const more=body.querySelector('details');if(more)more.open=open;body.scrollTop=top;
   if(key)buttons().find(b=>`${b.closest<HTMLElement>('[data-record]')?.dataset.record??''}|${b.textContent}`===key)?.focus();
  };
  repaint();dialog.open();void tick();
 }
 setInterval(()=>void tick(),EVERY);
 return {show,refresh:tick,/** What the user asked for last, in their own words, so that no other place has to ask again. */asked:()=>{if(!view||project!==hooks.project())return'';const t=view.tasks.filter(t=>!t.parentTaskId&&t.request.text.trim()).sort((a,b)=>b.at-a.at)[0];return t?[t.request.text,...t.corrections.map(c=>c.text)].join('\n').trim():'';},/** What the next step depends on. */summary(){
  const list=view&&project===hooks.project()?view.tasks:[],mine=list.filter(t=>!t.parentTaskId).sort((a,b)=>b.at-a.at),on=view?.policy&&view.policy.mode!=='off';
  return{asked:mine.length>0,offer:!!view?.proposal?.id&&!view.policy,busy:!!view?.running||list.some(t=>ACTIVE.includes(t.state)),broken:mine.find(t=>t.state==='broken'||t.state==='limit'&&t.proofIds.length)?.id,untested:on?mine.find(t=>t.state==='prepared'&&ready(t)&&t.capability.mode!=='none'&&(view!.policy!.mode==='ask'||t.capability.mode==='ask'))?.id:undefined,tested:list.some(t=>t.budget.attempts>0)};},
 /** The recorded tasks for the board, without anybody writing them down. */
 cards():{id:string;title:string;builder:string;provider:string;session:number;at:number;column:'doing'|'blocked'|'done';mark:string;warn:boolean}[]{
  if(!view||project!==hooks.project())return[];
  return view.tasks.map(t=>({id:t.id,title:title(t),builder:t.builder,provider:t.provider,session:t.sessionId,at:t.at,mark:headline(t),warn:t.state==='broken'||t.state==='limit',column:ACTIVE.includes(t.state)||t.state==='prepared'&&!ready(t)?'doing':t.state==='broken'||t.state==='limit'||t.state==='inconclusive'?'blocked':'done'}));},/** Whether TX records tasks in this project. */on:()=>!!view&&project===hooks.project(),current:()=>current()&&HEAD[current()!.state],tasks:()=>view&&project===hooks.project()?view.tasks:[]};
}

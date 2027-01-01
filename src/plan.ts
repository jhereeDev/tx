import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {aiIcon} from './ai-icons';
import {clock} from './usage';
import {ask as askCost,blocked as costBlocked,fill,paint as paintCost} from './cost';
import type {Item} from './terminals';
type Sent='no'|'sending'|'yes'|'unsure';
type Mate={key:string;session:number;name:string;provider:string;open:boolean};
type Step={n:number;title:string;detail:string;files:string[];check:string;who:string;reviewer:string|null;state:'todo'|'working'|'review'|'yours'|'done'|'skipped';since:number;sent:Sent;tries:number;back:string;result:null|{summary:string;checks:string;at:number;/** Its files are as they were before. */nothing:boolean};txCheck?:null|{ok:boolean;ran:boolean;running?:boolean;text:string};verdict:null|{ok:boolean;findings:string;name:string;current:boolean}};
type Plan={goal:string;stage:'none'|'asked'|'proposed'|'running'|'paused'|'finished'|'stopped';rev:number;lead:number;asked:Sent;sends:number;most:number;active:number|null;crew:Mate[];steps:Step[];send:null|{token:number;session:number;text:string}};
type Column='todo'|'working'|'you'|'review'|'done';
type Hooks={/** What the user asked an AI for last. */asked?:()=>string;project:()=>string;sessions:()=>Item[];idle:(id:number)=>boolean;limited:(id:number)=>number|undefined;/** Types it and presses Enter, as long as `wanted`. */send:(id:number,text:string,wanted:()=>Promise<boolean>,still:()=>boolean)=>Promise<string>;focus:(id:number)=>void;changed:()=>void;tell:(text:string)=>void;notice:(message:unknown,error?:boolean)=>void};
const NAMES:[Column,string][]=[['todo','To do'],['working','Working'],['you','Needs you'],['review','Review'],['done','Done']];
/** An AI that is ready this long after it got a step has stopped without handing it in. */
const QUIET=45_000;
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const push=(text:string,run:()=>void,variant='secondary')=>{const b=node('button',text,`ax-button ax-button-${variant}`);b.type='button';b.onclick=run;return b;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
/** One AI proposes steps, the user approves them, and TX hands out one at a time. The rules live in terminal_plan.rs. */
/** The commands that TX runs itself. The same rule is in terminal_plan.rs. */
export const runs=(check:string)=>{const c=check.trim();if(/[;|&$`<>"%^\x00-\x1f]/.test(c))return false;if(/^(true|false|pytest|go test)$|^(pytest |go test |python -m pytest|python -m unittest)|^cargo\s+(test|check|clippy|build|nextest|fmt|doc|bench)(\s|$)/.test(c))return true;return /^(npm test|npm run |npx --no-install |cargo\s+run(\s|$)|python |node |pnpm test|pnpm run |yarn test|yarn run )/.test(c)&&!/publish|deploy|upload|push|release|twine|vercel|netlify|wrangler/.test(c.toLowerCase().replaceAll('--release',''));};
export function createPlan(hooks:Hooks){
 const none:Plan={goal:'',stage:'none',rev:0,lead:0,asked:'no',sends:0,most:0,active:null,crew:[],steps:[],send:null};
 let plan=none,shown='',busy=false,sending=false,failed='',stuck:{rev:number;text:string}|undefined,repaint:(()=>void)|undefined,told='';
 /** Counts what the user clicked here: a click calls off what is being typed at that moment, before TX has answered it. */
 let clicks=0;
 /** Since when the AI of the active step sits there without work. */
 let quiet:{rev:number;at:number}|undefined;
 const mate=(k:string|null)=>plan.crew.find(m=>m.key===k),here=(m?:Mate)=>m&&hooks.sessions().find(t=>t.id===m.session&&t.running);
 const active=()=>plan.stage==='running'||plan.stage==='paused'?plan.steps.find(s=>s.n===plan.active):undefined;
 /** Who the active step is with now. */
 const holder=(s:Step)=>mate(s.state==='review'?s.reviewer:s.who);
 /** When the reached limit of this AI ends, or nothing if it has room. */
 const resets=(id:number)=>{const until=hooks.limited(id);return until&&until*1000>Date.now()?until:undefined;};
 /** Why a step cannot go on without the user. A step that waits must never look as if it were on its way. */
 function why(s:Step):string{
  if(s.n!==plan.active||!active())return'';const m=holder(s),t=here(m),name=m?.name??'The AI';
  if(s.state==='yours')return s.verdict?(s.verdict.ok?`${s.verdict.name} found nothing wrong.`:`${s.verdict.name} found problems.`):s.result?.nothing?`${name} changed no files.`:'Nobody reviewed it. Look at the result yourself.';
  if(plan.stage==='paused')return'The plan is paused.';
  if(stuck?.rev===plan.rev)return stuck.text;
  if(!m?.open)return`The terminal of ${name} is closed.`;
  const until=resets(m.session);if(until)return`${name} reached its usage limit. It resets at ${clock(until)}.`;
  if(s.sent==='unsure')return`TX cannot tell whether ${name} got this step. Look at its terminal.`;
  if(t?.status==='waiting')return`${name} needs an answer in its terminal.`;
  if(s.sent==='yes'&&quiet?.rev===plan.rev&&Date.now()-quiet.at>QUIET)return`${name} stopped without handing the step in.`;
  if(s.sent==='no'&&t&&Date.now()/1000-s.since>300)return`${name} has not been free for five minutes.`;
  return'';
 }
 function column(s:Step):Column{if(s.state==='done'||s.state==='skipped')return'done';if(why(s))return'you';if(s.state==='review')return'review';return s.state==='working'?'working':'todo';}
 function label(){const a=active();if(plan.stage==='asked')return{text:'Planning…',attention:plan.asked==='unsure'};if(plan.stage==='proposed')return{text:'Approve plan',attention:true};if(a)return{text:`Plan ${a.n} of ${plan.steps.length}`,attention:!!why(a)};return{text:'Plan',attention:false};}
 async function ask(action:string,given:object={}){
  const project=hooks.project();if(!project)return;const next=await invoke<Plan|null>('terminal_board',{project,given:{...given,action:`plan-${action}`}});
  if(project!==hooks.project()||!next?.steps)return;/* A slow answer is older than what is shown. */if(shown===project&&next.rev<plan.rev)return;plan=next;shown=project;failed='';return next;
 }
 /** Types what TX was given into the terminal, and says whether it went out. */
 async function deliver(send:NonNullable<Plan['send']>){
  const project=hooks.project(),before=clicks;let ok=false;
  try{ok=await hooks.send(send.session,send.text,async()=>hooks.project()===project&&(await invoke<{send:{live?:boolean}|null}|null>('terminal_board',{project,given:{action:'plan-live',token:send.token}}).catch(()=>null))?.send?.live===true,()=>hooks.project()===project&&clicks===before)!=='refused';}
  finally{if(hooks.project()===project)await ask('sent',{token:send.token,ok}).catch(()=>{/* It shows as unsure, and nothing is sent twice. */});}
  return ok;
 }
 async function hand(){
  const s=active();if(!s||plan.stage!=='running'||sending||s.sent!=='no'||s.state!=='todo'&&s.state!=='review'||stuck?.rev===plan.rev)return;
  const t=here(holder(s));/* At its limit it would refuse the step, and TX would take it as sent. It goes out after the reset. */if(!t||resets(t.id)||!hooks.idle(t.id))return;
  const m=holder(s);const list=await fill([{key:m?.key??'',name:m?.name??'The AI',session:m?.session}],hooks.sessions());const view=await askCost('plan','estimate',list).catch(()=>undefined);if(costBlocked(view)){stuck={rev:plan.rev,text:view?.hold||'The stop mark is reached. TX starts no new step. It can go on later, after the reset.'};return;}if(stuck?.rev===plan.rev&&/stop mark/.test(stuck.text))stuck=undefined;
  sending=true;const rev=plan.rev;
  try{const got=await ask('take',{rev});if(got?.send)await deliver(got.send);}
  // Another window was faster, or the plan changed: the next look shows it.
  catch(e){await ask('view').catch(()=>{});if(plan.rev===rev)stuck={rev,text:plain(e)};}finally{sending=false;}
 }
 async function refresh(){
  if(hooks.project()!==shown){plan=none;shown='';stuck=undefined;quiet=undefined;told='';}
  if(busy||sending)return;busy=true;
  try{await ask('view');if(plan.stage==='finished'||plan.stage==='stopped'){const list=await fill(plan.crew.map(m=>({key:m.key,name:m.name,session:m.session})),hooks.sessions());await askCost('plan','finish',list).catch(()=>undefined);}await hand();}catch(e){failed=plain(e);}finally{busy=false;after();}
 }
 function after(){
  const s=active(),t=s&&here(holder(s));
  if(s&&t?.status==='ready'&&s.sent==='yes'){if(quiet?.rev!==plan.rev)quiet={rev:plan.rev,at:Date.now()};}else quiet=undefined;
  const text=s&&plan.stage==='running'?why(s):plan.stage==='proposed'?'Your plan is ready. Look at it and approve it.':plan.stage==='finished'?'The plan is finished.':'',key=`${shown}|${s?.n??''}|${text}`;
  if(text&&told!==key&&(told||plan.stage!=='finished')&&!repaint)hooks.tell(s?`Step ${s.n}, ${s.title}: ${text}`:text);if(text||s)told=text?key:told||'-';
  hooks.changed();repaint?.();
 }
 function show(){
  const body=node('div','','plan');let last='',painted='',fresh=false,edits:{rev:number;steps:Step[]}|undefined,dirty=false;
  const run=async(action:string,given:object={})=>{if(action!=='view')clicks++;try{dialog.setError('');const got=await ask(action,{rev:plan.rev,...given});if(got?.send&&!await deliver(got.send)&&action==='ask')throw Error('That AI was not free, so nothing was sent. Try again.');stuck=undefined;await hand();after();return true;}
   catch(e){const text=plain(e);await ask('view').catch(()=>{});after();dialog.setError(text.replace(/^CHANGED: /,''));return text.startsWith('CHANGED')?'changed':false;}};
  const open=(m?:Mate)=>{if(!m||!here(m))return;dialog.close();hooks.focus(m.session);};
  const who=(k:string|null)=>{const m=mate(k),e=node('span','','plan-who'),mark=m&&aiIcon(m.provider,14);if(mark)e.append(mark);e.append(m?.name??'Nobody');return e;};
  function pick(name:string,value:string|null,empty:string,done:(k:string|null)=>void,not?:string){
   const s=node('select');s.setAttribute('aria-label',name);if(empty)s.append(new Option(empty,''));for(const m of plan.crew)if(m.key!==not)s.append(new Option(m.open?m.name:`${m.name} (closed)`,m.key));s.value=value??'';s.onchange=()=>done(s.value||null);return s;
  }
  function start(){
   const ais=hooks.sessions().filter(t=>t.running&&t.launched&&!t.profile.login),goal=node('textarea'),goalField=node('label','','ax-field'),lead=node('select'),leadField=node('label','','ax-field');
   goal.id='plan-goal';goal.rows=4;goal.maxLength=4000;goal.placeholder='For example: customers can pay with a coupon, with tests.';goal.value=(hooks.asked?.()??'').slice(0,4000);goalField.append(node('span',goal.value?'What should be reached? This is what you asked for last.':'What should be reached?'),goal);
   lead.id='plan-lead';for(const t of ais)lead.append(new Option(t.displayName??t.profile.label,String(t.id)));leadField.append(node('span','Which AI makes the plan?'),lead);
   const go=push('Ask for a plan',()=>void(async()=>{go.disabled=true;if(!goal.value.trim()){goal.focus();go.disabled=false;return;}const until=resets(Number(lead.value));if(until){dialog.setError(`That AI reached its usage limit. It resets at ${clock(until)}. Choose another one.`);go.disabled=false;return;}if(!hooks.idle(Number(lead.value))){dialog.setError('That AI is not free. Wait for its answer, and empty its message box.');go.disabled=false;return;}const list=await rows();const costView=await askCost('plan','estimate',list).catch(()=>undefined);if(costBlocked(costView)){dialog.setError(costView?.hold||'A chosen AI is already at the stop mark. TX starts no new step. It can go on later, after the reset.');go.disabled=false;return;}await askCost('plan','begin',list).catch(()=>undefined);fresh=false;if(!await run('ask',{goal:goal.value,lead:Number(lead.value),ais:ais.map(t=>t.id)}))fresh=true;go.disabled=false;})(),'primary');go.id='plan-ask';
   if(!ais.length){body.replaceChildren(node('p','Open at least one AI first. It makes the plan, and with a second one the work can be reviewed.','team-empty'));return;}
   const cost=node('div','','cost-card');cost.id='plan-cost';
   body.replaceChildren(node('p',ais.length>1?'One AI splits the goal into steps. You change and approve them. Then TX hands out one step at a time, another AI reviews it, and you accept it.':'One AI splits the goal into steps. You change and approve them. Then TX hands out one step at a time, TX runs the check, and you accept it.'),goalField,leadField,cost,go);setTimeout(()=>goal.focus());
   const rows=()=>fill(ais.map(t=>({key:t.profile.accountId??t.profile.id,name:t.displayName??t.profile.label,session:t.id})),hooks.sessions());
   void rows().then(list=>askCost('plan','estimate',list)).then(view=>paintCost(cost,view,()=>void rows().then(list=>askCost('plan','mark',list,{mark:Number((cost.querySelector('input') as HTMLInputElement)?.value||75)}).then(next=>paintCost(cost,next,()=>{}))))).catch(()=>paintCost(cost,undefined,()=>{}));
  }
  function proposal(){
   if(edits?.rev!==plan.rev){edits={rev:plan.rev,steps:structuredClone(plan.steps)};dirty=false;}const steps=edits.steps,touch=()=>{dirty=true;};
   const list=node('ol','','plan-edit'),names=node('div','','plan-edit-head plan-edit-names');names.append(node('b'),node('span','Step'),node('span','Does it'),node('span','Reviews it'));
   const again=()=>{touch();proposal();};
   steps.forEach((s,i)=>{
    const row=node('li'),title=node('input'),detail=node('textarea'),check=node('input'),head=node('div','','plan-edit-head'),tools=node('div','','team-actions'),more=node('details'),checkField=node('label','','ax-field');
    title.value=s.title;title.maxLength=200;title.setAttribute('aria-label',`Title of step ${i+1}`);title.oninput=()=>{s.title=title.value;touch();};
    const up=push('Up',()=>{steps.splice(i-1,0,...steps.splice(i,1));again();}),down=push('Down',()=>{steps.splice(i+1,0,...steps.splice(i,1));again();}),off=push('Remove',()=>{steps.splice(i,1);again();});up.disabled=!i;down.disabled=i===steps.length-1;for(const [b,t] of [[up,'Move up'],[down,'Move down'],[off,'Remove']] as const)b.setAttribute('aria-label',`${t}: step ${i+1}`);
    head.append(node('b',String(i+1)),title,pick(`Who does step ${i+1}`,s.who,'',k=>{s.who=k!;if(s.reviewer===k)s.reviewer=null;again();}),pick(`Who reviews step ${i+1}`,s.reviewer,'Only you',k=>{s.reviewer=k;touch();},s.who));tools.append(up,down,off);more.open=unfolded.has(s);more.ontoggle=()=>{if(more.open)unfolded.add(s);else unfolded.delete(s);};detail.value=s.detail;detail.rows=3;detail.maxLength=3000;detail.setAttribute('aria-label',`What to do in step ${i+1}`);detail.oninput=()=>{s.detail=detail.value;touch();};
    check.value=s.check;check.maxLength=600;const says=node('small','','plan-runs'),tell=()=>{says.textContent=runs(check.value)?'TX runs this command on your PC when the step is handed in, for at most 5 minutes.':'';};check.oninput=()=>{s.check=check.value;touch();tell();};tell();checkField.append(node('span','How to check it'),check,says);more.append(node('summary',s.detail||'Details'),detail,checkField);if(s.files.length)more.append(node('small',`Files: ${s.files.join(', ')}`));more.append(tools);row.append(head,more);list.append(row);
   });
   const cost=node('div','','cost-card');cost.id='plan-cost';
   const rows=()=>fill(plan.crew.map(m=>({key:m.key,name:m.name,session:m.session})),hooks.sessions());
   void rows().then(list=>askCost('plan','estimate',list)).then(view=>paintCost(cost,view,()=>void rows().then(list=>askCost('plan','estimate',list)).then(next=>paintCost(cost,next,()=>{})))).catch(()=>paintCost(cost,undefined,()=>{}));
   const go=push(`Approve and start`,()=>void(async()=>{go.disabled=true;const list=await rows();const view=await askCost('plan','estimate',list).catch(()=>undefined);if(costBlocked(view)){dialog.setError(view?.hold||'A chosen AI is already at the stop mark. TX starts no new step. It can go on later, after the reset.');go.disabled=false;return;}const clean=steps.map(({title,detail,files,check,who,reviewer})=>({title,detail,files,check,who,reviewer}));if(dirty&&!await run('edit',{rev:edits!.rev,steps:clean})){go.disabled=false;return;}dirty=false;await askCost('plan','begin',list).catch(()=>undefined);await run('approve');go.disabled=false;})(),'primary');go.id='plan-approve';go.disabled=!steps.length;
   const lead=plan.crew[plan.lead],actions=node('div','','team-actions');actions.append(go,push(`Discuss with ${lead?.name??'the lead'}`,()=>open(lead)),push('Discard',()=>void run('stop')));
   const bar=node('div','','plan-bar');bar.append(actions,node('small','Approving lets TX send up to '+(6*steps.length+4)+' prompts to these AIs, which use your plans. It covers work on files in this project, not publishing or paying.'));body.replaceChildren(goalLine(),cost,names,list,bar);
  }
  const goalLine=()=>{const p=node('p','','plan-goal');p.append(node('span','Goal'),plan.goal);return p;};
  function card(s:Step){
   const at=column(s),e=node('article'),reason=why(s),people=node('div','','plan-people');e.dataset.step=String(s.n);e.append(node('strong',`${s.n}. ${s.title}`));people.append(who(s.who));if(s.reviewer&&at!=='done'){people.append('review:',who(s.reviewer));}e.append(people);
   if(reason)e.append(node('p',reason,'plan-why'));else if(s.n===plan.active&&at!=='done')e.append(node('small',s.sent==='sending'?'Being sent…':s.sent==='no'?`Waits until ${holder(s)?.name??'the AI'} is free, since ${clock(s.since)}`:`Since ${clock(s.since)}`));
   if(s.state==='skipped')e.append(node('small','Skipped'));
   const more=node('details'),fold=node('summary','Details');more.append(fold);const said=(name:string,text:string)=>{const p=node('p');p.append(node('b',name),` ${text}`);more.append(p);};if(s.verdict)said(`${s.verdict.name}, review:`,s.verdict.findings);if(s.result){said(`${mate(s.who)?.name??'The AI'}:`,s.result.summary);said('Checked:',s.result.checks);}if(s.txCheck?.text)said('TX checked:',s.txCheck.text);said('Task:',s.detail);if(s.check)said('How to check it:',s.check);more.dataset.n=String(s.n);more.open=opened.has(s.n)||s.state==='yours';more.ontoggle=()=>{if(more.open)opened.add(s.n);else opened.delete(s.n);};e.append(more);
   if(s.n!==plan.active||!active()||at==='done')return e;
   const actions=node('div','','team-actions'),m=holder(s),give=()=>{const g=node('select');g.setAttribute('aria-label',`Give step ${s.n} to another AI`);g.append(new Option('Give to…',''));for(const x of plan.crew)if(x.key!==s.who&&x.open)g.append(new Option(x.name,x.key));g.onchange=()=>{if(g.value)void run('give',{step:s.n,who:g.value});};if(g.options.length>1)actions.append(g);};
   if(s.state==='yours'){
    const text=node('textarea');text.rows=2;text.placeholder=s.verdict&&!s.verdict.ok?'Anything to add? The review goes along.':'What should change?';text.setAttribute('aria-label',`What should change in step ${s.n}`);text.value=words.get(s.n)??'';text.oninput=()=>{words.set(s.n,text.value);};e.append(text);
    const accept=push(sure===s.n?'Accept anyway':'Accept',()=>void run('accept',{step:s.n,anyway:sure===s.n}).then(r=>{sure=r==='changed'?s.n:undefined;last='';repaint?.();}),s.verdict&&!s.verdict.ok?'secondary':'primary'),back=push('Send back',()=>{if(!text.value.trim()&&(!s.verdict||s.verdict.ok)){text.focus();return;}void run('back',{step:s.n,text:text.value}).then(r=>{if(r===true)words.delete(s.n);});},s.verdict&&!s.verdict.ok?'primary':'secondary');
    actions.append(accept,back,push('See changes',()=>void changes(s)));give();
   }else{
    if(here(m))actions.append(push('Show',()=>open(m),reason?'primary':'secondary'));
    if(reason&&plan.stage==='running'){if(stuck?.rev===plan.rev)actions.append(push('Try again',()=>void run('view')));else if(s.sent!=='no')actions.append(push('Send again',()=>void run('again',{step:s.n})));if(s.state==='review')actions.append(push('Go on without review',()=>void run('unreviewed',{step:s.n})));else{give();actions.append(push('Skip',()=>void run('skip',{step:s.n})));}}
   }
   if(actions.childElementCount)e.append(actions);return e;
  }
  /** Exactly what was handed in, also if the files changed since. */
  async function changes(s:Step){
   try{
    const project=hooks.project(),got=await invoke<{text:string}|null>('terminal_board',{project,given:{action:'plan-diff',step:s.n}}),pre=node('pre','','plan-diff');
    for(const line of (got?.text||'No file was changed.').split('\n')){const row=node('span',line+'\n');if(/^\+(?!\+\+ )/.test(line))row.className='added';else if(/^-(?!-- )/.test(line))row.className='removed';else if(/^(diff |@@)/.test(line))row.className='place';pre.append(row);}
    const view=createDialog({id:'plan-diff-dialog',title:`Step ${s.n}: what was handed in`,body:pre,actions:[{id:'plan-diff-close',label:'Close',cancel:true}],onClose:()=>{clearInterval(diffWatch);view.destroy();}});
    const diffWatch=window.setInterval(()=>{if(project!==hooks.project()||!dialog.element.open)view.close();},300);
    view.open();
   }catch(e){dialog.setError(plain(e));}
  }
  const unfolded=new WeakSet<Step>(),opened=new Set<number>(),words=new Map<number,string>();let sure:number|undefined;
  function board(){
   const over=plan.stage==='finished'||plan.stage==='stopped',top=node('div','','plan-top'),columns=node('div','','plan-columns');top.append(goalLine());
   if(over)top.append(push('New plan',()=>{fresh=true;last='';repaint?.();},'primary'));
   else{top.append(plan.stage==='paused'?push('Continue',()=>void run('resume'),'primary'):push('Pause',()=>void run('pause')));let certain=false;const stop=push('Stop plan',()=>{if(!certain){certain=true;stop.textContent='Stop for good?';return;}void run('stop');});top.append(stop);}
   for(const [id,name] of NAMES){const list=plan.steps.filter(s=>over?(s.state==='done'||s.state==='skipped'?id==='done':id==='todo'):column(s)===id),c=node('section');c.dataset.column=id;c.append(node('h3',list.length?`${name} ${list.length}`:name),...list.map(card));columns.append(c);}
   const done=plan.steps.filter(s=>s.state==='done').length;
   body.replaceChildren(top,columns,node('small',over?(plan.stage==='finished'?`Finished: ${done} of ${plan.steps.length} steps accepted. Nothing was committed or published by TX.`:'Stopped. What the AIs changed is still in your files.'):`${plan.sends} of ${plan.most} prompts used. Pausing stops the next step, not the one an AI is working on.`));
  }
  repaint=()=>{
   if(!shown&&failed)dialog.setError(failed);
   const now=JSON.stringify([plan.rev,plan.stage,fresh,plan.asked,plan.steps.map(s=>[s.sent,why(s)]),plan.crew.map(m=>m.open),stuck,sure,plan.stage==='none'||fresh?hooks.sessions().map(t=>[t.id,t.running,t.launched]):0]);if(now===last)return;
   // Never take away what the user is writing or choosing. A proposal that changed meanwhile is shown at once.
   const at=document.activeElement,stage=fresh?'fresh':plan.stage;if(last&&stage===painted&&at instanceof HTMLElement&&body.contains(at)&&/^(TEXTAREA|SELECT|INPUT)$/.test(at.tagName)&&(plan.stage!=='proposed'||edits?.rev===plan.rev))return;last=now;painted=stage;
   if(plan.stage==='none'||fresh)start();else if(plan.stage==='proposed')proposal();
   else if(plan.stage==='asked'){const lead=plan.crew[plan.lead],actions=node('div','','team-actions');actions.append(push(`Show ${lead?.name??'it'}`,()=>open(lead),'primary'),push('Cancel',()=>void run('stop')));body.replaceChildren(goalLine(),node('p',plan.asked==='unsure'?`TX cannot tell whether ${lead?.name} got the goal. Look at its terminal.`:`${lead?.name} looks at the project and works out the steps. You can close this window; TX tells you when the plan is ready.`),actions);}
   else board();
  };
  const dialog=createDialog({id:'plan-dialog',title:'Plan',description:'',body,actions:[{id:'plan-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;clearInterval(watch);dialog.destroy();}});
  const own=hooks.project(),watch=window.setInterval(()=>{if(hooks.project()!==own)dialog.close();},300);
  body.addEventListener('focusout',()=>setTimeout(()=>repaint?.()));repaint();dialog.open();void refresh();
 }
 setInterval(()=>{if(hooks.project()!==shown||repaint||hooks.sessions().some(t=>t.running))void refresh();},3000);
 return {show,refresh,label};
}

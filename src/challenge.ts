import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {uiIcon} from './ui-icons';
import type {Item} from './terminals';
import type {Profile} from './settings';
export type Run={kind:'before'|'broken'|'after'|'all';at:number;exit:number;seconds:number;output:string;counts?:[number,number,number]|null};
export type Finding={file:string;line:number;severity:string;text:string;stale:boolean};
export type Challenge={id:string;at:number;ended:number;review:boolean;state:'running'|'held'|'broken'|'fixed'|'unconfirmed'|'reviewed'|'failed'|'stopped';step:string;goal:string;builder:string;challenger:string;provider:string;command:string;check:string;title:string;why:string;expected:string;actual:string;test:string;testText:string;runs:Run[];findings:Finding[];changed:number;round:number;error:string;revision:string;omitted:string[]};
type Saved={command:string;check:string};
type Hooks={project:()=>string;ready:()=>string|undefined;/** AIs that work in the project itself. */sessions:()=>Item[];inCopies:()=>boolean;accounts:()=>Promise<Profile[]>;send:(id:number,text:string)=>Promise<unknown>;open:(file:string,line:number)=>void;refresh:()=>void;notice:(message:unknown,error?:boolean)=>void;tell:(text:string,tone:'done'|'attention',run:()=>void)=>void};
const KEY='ax.tests.v1',node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const saved=():Record<string,Saved>=>{try{const v=JSON.parse(localStorage.getItem(KEY)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}};
const ai=(provider:string)=>provider==='claude'?'Claude':provider==='codex'?'Codex':'An AI';
const headline=(c:Challenge)=>c.review
 ?{reviewed:c.findings.length?`${c.findings.length} ${c.findings.length===1?'finding':'findings'}`:'No findings',running:'Reviewing',failed:'The review did not finish',stopped:'Review stopped',held:'',broken:'',fixed:'',unconfirmed:''}[c.state]
 :{running:'Challenge running',held:'No reproduced failure',broken:'Proven: it breaks',fixed:'Fixed: the same test passes now',unconfirmed:'Passes, but not confirmed',failed:'The challenge did not finish',stopped:'Challenge stopped',reviewed:''}[c.state];
/** One AI says it is done; another must break it with a test that TX itself runs. */
export function createChallenge(button:HTMLButtonElement,hooks:Hooks){
 let list:Challenge[]=[],running=false,project='',timer:ReturnType<typeof setTimeout>|undefined,repaint:((fresh?:boolean)=>void)|undefined;
 /** Terminals that were given a proof, so the same test runs again when they finish. */
 const given=new Map<number,string>();
 const call=<T>(request:object)=>invoke<T>('challenge',{given:{...request,workspaceRoot:hooks.project()}});
 /** The project's files now, to tell whether a result is still about them. */
 let revision='';
 const latest=()=>list.at(-1);
 function paint(){
  const c=latest(),busy=running&&c;button.disabled=!hooks.project();button.dataset.state=busy?'running':c&&!c.review&&(c.state==='broken'||c.state==='fixed')?c.state:'';
  const label=document.createElement('span');label.textContent=busy?`${c.step||'Starting'}…`:'Challenge';button.setAttribute('aria-label',label.textContent);button.replaceChildren(uiIcon('challenge'),label);button.title='Let another AI try to break the current change, with a test as proof';
 }
 async function load(){
  const own=hooks.project();if(!own)return;const was=running?latest()?.id:'';
  const view=await call<{list:Challenge[];running:boolean}>({action:'view'});if(own!==hooks.project()||!Array.isArray(view?.list))return;
  list=view.list;running=view.running;paint();repaint?.();
  if(was&&!running)ended(list.find(c=>c.id===was));
 }
 function watch(){clearTimeout(timer);timer=setTimeout(()=>void load().catch(()=>{}).finally(()=>{if(running)watch();}),1000);}
 function ended(c?:Challenge){
  if(!c||c.state==='stopped'||repaint)return;
  hooks.tell(c.review?`${c.challenger}: ${headline(c)}.`:`${headline(c)}${c.title?` · ${c.title}`:''}.`,c.state==='fixed'||c.state==='held'||c.state==='reviewed'&&!c.findings.length?'done':'attention',()=>show(c.id));
 }
 async function begin(request:object){
  const own=hooks.project(),c=await call<Challenge>(request);if(own!==hooks.project())return;
  list=[...list.filter(x=>x.id!==c.id),c];running=true;paint();repaint?.(true);watch();
 }
 async function again(id:string){const stop=hooks.ready();if(stop)throw Error(stop);await begin({action:'again',id});}

 function facts(c:Challenge){
  const steps=node('ol','','proof-steps');
  const row=(state:'red'|'green'|'wait',text:string,run?:Run)=>{
   const li=node('li');li.dataset.state=state;li.append(node('strong',text));
   if(run){li.append(node('small',`exit ${run.exit}${run.counts?` · ${run.counts[0]} passed, ${run.counts[1]} failed${run.counts[2]?`, ${run.counts[2]} skipped`:''}`:''} · ${run.seconds} s · run by TX`));const more=node('details'),output=node('pre',run.output||'(no output)');more.append(node('summary','Output'),output);li.append(more);}
   steps.append(li);
  };
  for(const [i,r] of c.runs.entries()){
   if(r.kind==='before')row(r.exit?'red':'green',r.exit?'Your own tests fail before the challenge':'Your own tests pass',r);
   else if(r.kind==='broken')row('red',c.runs[i-1]?.kind==='broken'?'It fails again in another clean copy':'The new test fails on this change',r);
   else if(r.kind==='after')row(r.exit?'red':'green',r.exit?'The same test still fails':'The same test passes',r);
   else row(r.exit?'red':'green',r.exit?'Other tests fail now':r.counts?'All your tests pass':'The command for all tests succeeded',r);
  }
  if(c.state==='running')row('wait',`${c.step||'Starting'}…`);
  return steps;
 }
 function card(c:Challenge){
  const box=node('article','','proof-card');box.dataset.state=c.state;
  const head=node('header');head.append(node('strong',headline(c)),node('span',`${c.challenger}${c.builder?` against ${c.builder}`:''} · ${new Date(c.at*1000).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`));box.append(head);
  if(c.title)box.append(node('h3',c.title));if(c.why)box.append(node('p',c.why));
  if(c.expected||c.actual){const dl=node('dl');if(c.expected)dl.append(node('dt','Expected'),node('dd',c.expected));if(c.actual)dl.append(node('dt','Actual'),node('dd',c.actual));box.append(dl);}
  if(c.error)box.append(node('p',c.error,'proof-error'));
  box.append(facts(c));
  if(c.testText){const more=node('details');more.append(node('summary',`The test · ${c.test}`),node('pre',c.testText));box.append(more);}
  for(const f of c.findings){
   const row=node('button','','finding'),place=node('code',`${f.file}${f.line?`:${f.line}`:''}`);row.dataset.severity=f.severity.toLowerCase();row.append(place,node('span',f.text));
   if(f.stale){row.dataset.stale='true';row.append(node('small','Outdated: this file changed after the review'));}
   row.onclick=()=>{dialogClose?.();hooks.open(f.file,f.line);};box.append(row);
  }
  if(c.state==='fixed'&&!c.runs.some(r=>r.kind==='all'))box.append(node('p','There is no command for all tests, so only this one was run.','proof-note'));
  if(c.testText&&c.state!=='running'&&revision&&c.revision&&revision!==c.revision)box.append(node('p','The project has changed since this result.','proof-error'));
  if(c.omitted?.length){const more=node('details');more.append(node('summary',`Not in the copy: ${c.omitted.length} ${c.omitted.length===1?'file':'files'}`),node('pre',c.omitted.join('\n')));box.append(more);}
  if(c.state==='held')box.append(node('p','This is not a guarantee: it means this AI could not prove a defect this time.','proof-note'));
  if(c.state==='reviewed')box.append(node('p','Findings are the reviewer’s opinion. A challenge gives proof.','proof-note'));
  return box;
 }
 /** The terminal that made the change, or the only other open AI. */
 const maker=(c:Challenge)=>hooks.sessions().find(t=>t.running&&t.profile.label===c.builder);
 async function handOver(c:Challenge){
  const target=maker(c);if(!target)throw Error(`${c.builder||'The AI that made the change'} is not open.`);
  let text:string;
  if(c.review)text=`Another AI (${c.challenger}) reviewed the current change. Check each finding yourself; fix the real ones and say which ones are wrong:\n${c.findings.filter(f=>!f.stale).map(f=>`- ${f.file}${f.line?`:${f.line}`:''} (${f.severity}): ${f.text}`).join('\n')}\n`;
  else{
   const own=hooks.project(),path=await invoke<string>('challenge',{given:{action:'adopt',id:c.id,workspaceRoot:own}});if(own!==hooks.project())return;hooks.refresh();
   if(maker(c)?.id!==target.id)throw Error(`${target.profile.label} was closed. The test is in your project: ${path}.`);
   text=`Another AI (${c.challenger}) proved a defect in the current change: ${c.title}. ${c.why}\nThe failing test is ${path}. Fix the code, not the test. If the test asks for something wrong, say so instead of changing it. TX runs the original test again when you finish.\n`;
   given.set(target.id,c.id);
  }
  dialogClose?.();await hooks.send(target.id,text);
 }

 let dialogClose:(()=>void)|undefined;
 function show(id?:string){
  if(repaint)return;let picked=id??latest()?.id,compose=!list.length&&!running;
  const body=node('div','','challenge'),actions=node('div','','challenge-actions');
  const dialog=createDialog({id:'challenge-dialog',title:'Challenge',description:'Another AI tries to break the current change. Only a failing test counts, and TX runs it.',body,actions:[{id:'challenge-close',label:'Close',cancel:true}],onClose:()=>{repaint=undefined;dialogClose=undefined;dialog.destroy();}});
  dialogClose=()=>dialog.close();
  const attempt=(run:()=>Promise<void>)=>async()=>{dialog.setError('');for(const b of actions.querySelectorAll('button'))b.disabled=true;try{await run();}catch(e){dialog.setError(String(e).replace(/^Error: /,''));for(const b of actions.querySelectorAll('button'))b.disabled=false;}};
  const add=(id:string,label:string,run:()=>Promise<void>,primary=false)=>{const b=node('button',label,`ax-button ax-button-${primary?'primary':'secondary'}`);b.id=id;b.onclick=attempt(run);actions.append(b);};
  let drawn='';
  repaint=fresh=>{
   if(running)revision='';
   if(fresh){compose=false;picked=latest()?.id;}
   if(compose)return;
   const c=list.find(x=>x.id===picked)??latest();if(!c){compose=true;void form();return;}
   const now=JSON.stringify([c,running,list.length,revision]);if(now===drawn)return;drawn=now;
   // Keep what the user opened and where they are.
   const open=[...body.querySelectorAll('details')].map(d=>d.open),top=body.scrollTop;body.replaceChildren();actions.replaceChildren();
   if(list.length>1){const pick=node('select');pick.id='challenge-pick';pick.setAttribute('aria-label','Earlier challenges');for(const x of [...list].reverse())pick.append(new Option(`${new Date(x.at*1000).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})} · ${headline(x)}${x.title?` · ${x.title}`:''}`,x.id));pick.value=c.id;pick.onchange=()=>{picked=pick.value;repaint?.();};body.append(pick);}
   body.append(card(c),actions);[...body.querySelectorAll('details')].forEach((d,i)=>{if(open[i])d.open=true;});body.scrollTop=top;
   if(c.state==='running'&&running)add('challenge-stop','Stop',async()=>{await call({action:'stop'});});
   else if(!running){
    const target=maker(c);
    if(c.state==='broken'&&target)add('challenge-fix',`Add the test and hand it to ${target.profile.label}`,()=>handOver(c),true);
    if(c.state==='reviewed'&&c.findings.some(f=>!f.stale)&&target)add('challenge-fix',`Send to ${target.profile.label}`,()=>handOver(c),true);
    if(c.testText&&['broken','fixed','unconfirmed'].includes(c.state))add('challenge-again','Run the same test again',()=>again(c.id),c.state==='broken'&&!target);
    if(c.state==='broken'||c.state==='fixed')add('challenge-share','Copy proof as image',async()=>{await share(c);hooks.notice('The proof card is on your clipboard.');for(const b of actions.querySelectorAll('button'))b.disabled=false;});
    add('challenge-new','New challenge',async()=>{compose=true;await form();},c.state!=='broken'&&!(c.state==='reviewed'&&target));
   }
  };
  async function form(){
   drawn='';body.replaceChildren(node('p','Looking at the project…'));actions.replaceChildren();
   const own=hooks.project(),[accounts,suggest]=await Promise.all([hooks.accounts(),call<Saved&{changed:number}>({action:'suggest'})]);if(own!==hooks.project()||!compose||!repaint)return;
   if(!accounts.length){body.replaceChildren(node('p','Add a Claude or Codex account first. It can be the same one, but another AI finds more.'));return;}
   const builders=hooks.sessions().filter(t=>t.running),keep=saved()[own]??suggest;
   const field=(label:string,input:HTMLElement,note='')=>{const l=node('label','','ax-field');l.append(node('span',label),input);if(note)l.append(node('small',note));return l;};
   const goal=node('textarea');goal.id='challenge-goal';goal.rows=3;goal.placeholder='Example: a coupon can be used only once per customer';
   const builder=node('select');builder.id='challenge-builder';builder.append(...builders.map(t=>new Option(t.profile.label,String(t.id))),new Option('Me, or somebody else',''));
   const rival=node('select');rival.id='challenge-rival';
   const rivals=()=>{const made=builders.find(t=>String(t.id)===builder.value),old=rival.value;rival.replaceChildren(...[...accounts].sort((a,b)=>Number(a.command===made?.profile.command)-Number(b.command===made?.profile.command)||Number(a.accountId===made?.profile.accountId)-Number(b.accountId===made?.profile.accountId)).map(p=>new Option(`${p.label}${p.accountId===made?.profile.accountId?' (the same account)':''}`,p.accountId!)));if(old&&rival.dataset.chosen)rival.value=old;};
   builder.onchange=rivals;rival.onchange=()=>{rival.dataset.chosen='1';};rivals();
   const command=node('input'),check=node('input');command.id='challenge-command';check.id='challenge-check';command.value=keep.command??'';check.value=keep.check??'';command.spellcheck=check.spellcheck=false;command.placeholder='npx vitest run {test}';check.placeholder='npm test';
   const commands=node('details');commands.open=!keep.command;commands.append(node('summary','How this project runs tests'),field('One test file',command,'{test} is the path of the file; {name} its name; {folder} its folder.'),field('All tests (optional)',check,'Run before, so a broken setup is not blamed on the change, and after the fix.'),node('p','TX runs these commands on your computer, in a copy of the project.','proof-note'));
   const start=async(review:boolean)=>{
    const stop=hooks.ready();if(stop)throw Error(stop);
    const made=builders.find(t=>String(t.id)===builder.value);
    if(!review){if(!command.value.trim()){commands.open=true;command.focus();throw Error('Say how this project runs one test file.');}localStorage.setItem(KEY,JSON.stringify({...saved(),[own]:{command:command.value.trim(),check:check.value.trim()}}));}
    await begin({action:'start',review,accountId:rival.value,builder:made?.profile.label??'',goal:goal.value.trim(),command:command.value.trim(),check:check.value.trim()});
   };
   body.replaceChildren(node('p',suggest.changed?`${suggest.changed} changed ${suggest.changed===1?'file':'files'} in this change.`:'There is no change yet.'),field('What should this change do?',goal,'The more exact this is, the better the challenge. It never sees what the builder says about itself.'));
   const pair=node('div','','challenge-pair');pair.append(field('Made by',builder),field('Challenged by',rival));body.append(pair);if(hooks.inCopies())body.append(node('p','Challenge works on the project itself. To challenge work in a separate copy, bring it in first.','proof-note'));body.append(commands,actions);
   actions.replaceChildren();add('challenge-start','Try to break it',()=>start(false),true);add('challenge-review','Only review it',()=>start(true));
   if(list.length)add('challenge-back','Back',async()=>{compose=false;repaint?.();});goal.focus();
  }
  dialog.open();revision='';if(list.some(c=>c.testText))void call<string>({action:'revision'}).then(r=>{if(typeof r==='string'){revision=r;repaint?.();}}).catch(()=>{});void load().catch(()=>{});if(compose)void form().catch(e=>dialog.setError(e));else repaint();
 }
 button.onclick=()=>show();
 return {show,paint,
  /** Another project is open, or none. */
  changed(){const own=hooks.project();if(own===project)return;project=own;list=[];running=false;given.clear();clearTimeout(timer);dialogClose?.();paint();if(own)void load().then(()=>{if(running)watch();}).catch(()=>{});},
  leave:()=>running?call({action:'stop'}).then(()=>{},()=>{}):Promise.resolve(),
  /** Its work went on in another terminal. */
  moved(from:number,to:number){const id=given.get(from);if(id){given.delete(from);given.set(to,id);}},
  /** An AI finished what it was asked. */
  finished(item:Item){const id=given.get(item.id);if(!id)return;if(running||hooks.ready())return;given.delete(item.id);void again(id).catch(e=>hooks.notice(e,true));}};
}
/** A picture of the proof, without the names of accounts, the project or its files. */
async function share(c:Challenge){
 const canvas=document.createElement('canvas'),w=canvas.width=1200,h=canvas.height=675,g=canvas.getContext('2d')!,fixed=c.state==='fixed',mono="'MesloLGL Nerd Font Mono','Cascadia Mono',Consolas,monospace";
 const text=(value:string,x:number,y:number,size:number,color:string,weight=400,most=w-x-80,lines=1)=>{
  g.font=`${weight} ${size}px ${mono}`;g.fillStyle=color;let line='',row=0;const words=value.split(/\s+/);
  for(let i=0;i<words.length;i++){const next=line?`${line} ${words[i]}`:words[i];if(g.measureText(next).width<=most){line=next;continue;}if(row===lines-1){while(line&&g.measureText(line+'…').width>most)line=line.slice(0,-1);line+='…';break;}g.fillText(line,x,y+row*size*1.4);row++;line=words[i];}
  while(line&&g.measureText(line).width>most)line=line.slice(0,-2)+'…';g.fillText(line,x,y+row*size*1.4);return y+(row+1)*size*1.4;
 };
 g.fillStyle='#0c0c0e';g.fillRect(0,0,w,h);g.fillStyle=fixed?'#a6e3a1':'#f38ba8';g.fillRect(0,0,10,h);
 text('TX CHALLENGE',80,90,24,'#cba6f7',700);text(fixed?'Broken, then fixed':'Proven: it breaks',80,150,40,fixed?'#a6e3a1':'#f38ba8',700);
 let y=text(c.title,80,225,34,'#cdd6f4',700,w-160,2);y=text(c.why,80,y+6,22,'#9399b2',400,w-160,3);
 y=Math.max(y+24,430);
 text(`✕  new test by ${ai(c.provider)} failed`,80,y,24,'#f38ba8');
 if(fixed){text('✓  the same test passes',80,y+44,24,'#a6e3a1');if(c.runs.some(r=>r.kind==='all'&&!r.exit&&r.counts))text('✓  all other tests pass',80,y+88,24,'#a6e3a1');}
 text('Tests run by TX, not by an AI · github.com/jhereeDev/tx',80,630,18,'#9399b2');
 const blob=await new Promise<Blob>((done,fail)=>canvas.toBlob(b=>b?done(b):fail(Error('The image could not be made.')),'image/png'));
 await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
}

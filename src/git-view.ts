import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
type File={path:string;index:string;worktree:string;conflict:boolean};
type Status={head:string|null;branch:string|null;unborn:boolean;detached:boolean;upstream:string|null;ahead:number|null;behind:number|null;files:File[];operation:null|'merge'|'rebase'|'cherryPick'|'revert'};
type Plan={planId:string;operation:string;level:'now'|'confirm';summary:string;details:any;activeAis:{name:string}[];checkpointRequired:boolean};
type Job={jobId:string;state:'running'|'done'|'failed'|'stopped'|'interrupted';message:string;checkpointId?:string|null};
type Commit={oid:string;parents:string[];subject:string;author:string;at:number;refs:string[]};
type Branch={name:string;oid:string;current:boolean;remote:boolean;upstream:string|null};
type Tab='changes'|'history'|'branches'|'more';
export type GitHooks={project:()=>string;/** Why files cannot be changed now, for example unsaved edits. */blocked:()=>string|undefined;/** Files, history or branch may be different now. */changed:()=>void;open:(path:string)=>void;notice:(message:unknown,error?:boolean)=>void};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
const count=(n:number,one:string)=>`${n} ${n===1?one:one+'s'}`;
export const staged=(f:File)=>!f.conflict&&![' ','?','!'].includes(f.index);
/** Where the user stands, in one sentence. */
export function standing(s:Status):string{
 if(s.detached)return'You are looking at an old state, not at a branch. Make a branch before you commit here.';
 if(s.unborn)return'Nothing is committed yet. The first commit starts the history.';
 if(!s.upstream)return'This branch is only on this PC.';
 const out=s.ahead??0,back=s.behind??0;
 if(!out&&!back)return`Same as online, at the last check.`;
 return`${[out?`${count(out,'commit')} not online yet`:'',back?`${count(back,'new commit')} from others`:''].filter(Boolean).join(', ')}, at the last check.`;
}
/** The card says what happens in plain words. The operation comes from TX, the names inside only as text. */
export const ASK:Record<string,{title:string;go:string;text:string;danger?:boolean}>={
 commit:{title:'Commit these changes?',go:'Commit',text:'Saves the chosen changes as one step in the history of this PC. Nothing goes online.'},
 amend:{title:'Add to the last commit?',go:'Replace last commit',text:'The chosen changes and this message replace your last commit, which is not online yet.'},
 pull:{title:'Get the new commits?',go:'Pull',text:'Brings the newest online state into your files.'},
 push:{title:'Send your commits online?',go:'Push',text:'Everybody who can see that place can then see these commits.'},
 branchSwitch:{title:'Switch branch?',go:'Switch',text:'Your files change to the state of that branch.'},
 branchRename:{title:'Rename this branch?',go:'Rename',text:'Only the name on this PC changes.'},
 branchDelete:{title:'Delete this branch?',go:'Delete branch',text:'Commits that are on no other branch disappear from the list.',danger:true},
 merge:{title:'Merge this branch in?',go:'Merge',text:'Its work comes into the branch you are on.'},
 rebase:{title:'Rebase onto this branch?',go:'Rebase',text:'Your own commits are written again on top of that branch. Do not do this with commits that others already use.'},
 conflictTake:{title:'Take this version?',go:'Take it',text:'The other version of this file is not used.'},
 continue:{title:'Finish it now?',go:'Continue',text:'Goes on with the files as you decided.'},
 abort:{title:'Cancel it?',go:'Cancel and go back',text:'Puts the files back as they were before it began.'},
 stashSave:{title:'Put your changes aside?',go:'Put aside',text:'Your files go back to the last commit. The changes wait in a stash until you bring them back.'},
 stashApply:{title:'Bring these changes back?',go:'Bring back',text:'They come into your files again. The stash stays until you delete it.'},
 stashDrop:{title:'Delete this stash?',go:'Delete stash',text:'The changes that wait in it go away.',danger:true},
 tagDelete:{title:'Delete this tag?',go:'Delete tag',text:'Only the name on this PC goes; the commit stays.',danger:true},
 undoCommit:{title:'Undo the last commit?',go:'Undo commit',text:'The commit goes from the history. All files stay exactly as they are.'},
 discard:{title:'Throw these changes away?',go:'Throw away',text:'The file goes back to its last saved state in Git. A new file is deleted.',danger:true},
 cherryPick:{title:'Copy this commit here?',go:'Copy here',text:'Makes the same change as a new commit on your branch.'},
 revert:{title:'Take this commit back?',go:'Revert',text:'Makes a new commit that does the opposite. The history stays.'},
 recover:{title:'Go back to this state?',go:'Go back',text:'Puts files, chosen changes and branches back as TX saved them.'},
};
const CHANGES_FILES=new Set(['pull','branchSwitch','merge','rebase','conflictTake','continue','abort','stashSave','stashApply','discard','cherryPick','revert','recover']);
let busyJobs=0;
export const gitBusy=()=>busyJobs>0;
export function createGit(hooks:GitHooks){
 let dialog:ReturnType<typeof createDialog>|undefined,leaveNow=()=>{};
 function show(first:Tab='changes',words=''){
  if(dialog?.element.open)return;const own=hooks.project();if(!own)return;
  const call=<T>(given:object)=>invoke<T>('git_control',{given:{...given,workspaceRoot:own}});
  let live=true,tab:Tab=first,status:Status|undefined,busy=false,job:Job|undefined,stopping=false,keepNames=true,message=words,last='',lastBad=false;
  let commits:Commit[]=[],cursor:string|null=null,limited=false,/** The place Git could not sign in to. */locked='',looking:{oid:string;patch:string;subject:string;truncated:boolean;parents:string[]}|undefined,branches:Branch[]=[],stashes:{id:string;subject:string}[]=[],tags:{name:string}[]=[],remotes:{name:string;host:string;pushAddress:string}[]=[],recoveries:{id:string;at:number;label:string;files:number}[]=[],conflict:{files:{path:string}[];oursMeaning:string;theirsMeaning:string}|undefined;
  const body=node('div','','git');dialog=createDialog({id:'git-dialog',title:'Git',description:'The history of this project: save steps, send them online, get the work of others.',body,actions:[{id:'git-close',label:'Close',cancel:true}],onClose:()=>{live=false;if(dialog===mine)dialog=undefined;card?.destroy();queueMicrotask(()=>mine.destroy());}});const mine=dialog;
  let card:ReturnType<typeof createDialog>|undefined;leaveNow=()=>{live=false;card?.close();mine.close();};
  const here=()=>live&&own===hooks.project();
  const button=(label:string,run:()=>void|Promise<unknown>,kind='secondary',title='')=>{const b=node('button',label,`ax-button ax-button-${kind}`);b.type='button';b.title=title;b.disabled=busy;b.onclick=()=>void run();return b;};
  /** What has been answered at least once. Until then a list is not empty but unknown. */
  const got=new Set<string>(),failed=new Set<string>();let turn=0;
  /** All questions at once, each shown as soon as its answer is there. Only the newest round counts: an answer for a tab the user has left changes nothing. */
  async function load(){
   const mine=++turn,now=()=>mine===turn&&here();failed.clear();
   const want=async<T>(name:string,ask:()=>Promise<T>,take:(answer:T)=>void)=>{
    try{const answer=await ask();if(!now())return;take(answer);got.add(name);}catch(e){if(!now())return;failed.add(name);last=plain(e);lastBad=true;}
    paint();
   };
   const jobs=[want('status',async()=>{const s=await call<Status>({action:'status'});return{s,c:s.operation||s.files.some(f=>f.conflict)?await call<NonNullable<typeof conflict>>({action:'conflicts'}):undefined};},({s,c})=>{status=s;conflict=c;})];
   if(!remotes.length)jobs.push(want('remotes',()=>call<any>({action:'remotes'}),r=>{remotes=r.remotes;}));
   if(tab==='history')jobs.push(want('history',()=>call<any>({action:'log'}),p=>{commits=p.commits;cursor=p.cursor;limited=p.limited===true;}));
   if(tab==='branches')jobs.push(want('branches',()=>call<any>({action:'branches'}),r=>{branches=r.branches;}));
   if(tab==='more')jobs.push(want('stashes',()=>call<any>({action:'stashes'}),r=>{stashes=r.stashes;}),want('tags',()=>call<any>({action:'tags'}),r=>{tags=r.tags;}),want('recoveries',()=>call<any>({action:'recoveries'}),r=>{recoveries=r.checkpoints;}));
   await Promise.all(jobs);
  }
  /** In the place of a list that TX does not know yet. */
  function pending(name:string){
   if(got.has(name))return undefined;if(!failed.has(name))return node('p','Loading…','git-note');
   const row=node('div','','git-actions');row.append(node('span','TX could not read this.','git-note'),button('Try again',()=>{last='';failed.clear();paint();return load();}));return row;
  }
  const guard=async(run:()=>Promise<void>)=>{if(busy)return;busy=true;last='';turn++;keepNames=false;paint();keepNames=true;try{await run();}catch(e){last=plain(e);lastBad=true;}finally{busy=false;job=undefined;stopping=false;if(here())await load();}};
  async function wait(started:Job){
   busyJobs++;
   try{
    job=started;paint();
    while(job.state==='running'){await new Promise(r=>setTimeout(r,350));job=await call<Job>({action:'result',jobId:job.jobId});if(live)paint();}
    return job;
   }finally{busyJobs--;}
  }
  /** Git's own sign-in window asks for the password. TX never sees it. */
  const signIn=(remote:string)=>guard(async()=>{const end=await wait(await call<Job>({action:'signIn',remote}));if(end.state!=='done')throw Error(end.message);locked='';last='Git reached it. Try again now.';lastBad=false;});
  async function follow(plan:Plan){
   const end=await wait(await call<Job>({action:'execute',planId:plan.planId,...(plan.level==='confirm'?{confirmed:true}:{})}));
   if(own===hooks.project())hooks.changed();
   if(end.state!=='done'){if(/could not sign in/i.test(end.message))locked=String(plan.details?.remote??target()?.remote??'');throw Error(end.message);}
   locked='';
   last=DONE[plan.operation]??'Done.';lastBad=false;
  }
  /** Prepares, asks once when it matters, and runs exactly what was shown. */
  function act(operation:string,args:object={},note=''){
   return guard(async()=>{
    const why=CHANGES_FILES.has(operation)?hooks.blocked():undefined;if(why)throw Error(why);
    const plan=await call<Plan>({action:'prepare',operation,args});if(!here())return;
    if(plan.level==='confirm'&&!await confirm(plan,note))return;
    if(!here())return;await follow(plan);
    if(operation==='commit'||operation==='amend')message='';
   });
  }
  function confirm(plan:Plan,note:string){
   const says=ASK[plan.operation]??{title:'Do this?',go:'Do it',text:plan.summary},d=plan.details??{},content=node('div','','git-card');
   content.append(node('p',says.text));if(note&&d.shared!==true)content.append(node('p',note,'git-note'));
   if(typeof d.message==='string')content.append(node('blockquote',d.message));
   if(plan.operation==='push'||plan.operation==='pull'){const facts=node('dl');facts.append(node('dt','Place'),node('dd',String(d.address??'')),node('dt','Branch'),node('dd',String(d.destination??'').replace(/^refs\/heads\//,'')));content.append(facts);}
   if(Array.isArray(d.commits)){const list=node('ul');for(const c of d.commits.slice(-20).reverse())list.append(node('li',String(c.subject)));if(d.commits.length>20)list.append(node('li',`and ${d.commits.length-20} more`));content.append(node('strong',count(d.commits.length,'commit')),list);}
   if(d.shared===true)content.append(node('p','This commit is already online. Undoing it here does not take it back there, and sending your branch again will then be refused.','git-warn'));
   if(plan.activeAis.length&&CHANGES_FILES.has(plan.operation))content.append(node('p',`${plan.activeAis.map(a=>a.name).join(', ')} ${plan.activeAis.length===1?'is':'are'} open in this folder. The files change under ${plan.activeAis.length===1?'it':'them'}.`,'git-warn'));
   if(plan.checkpointRequired)content.append(node('p','TX saves the present state first. You find it under More, Way back.','git-note'));
   return new Promise<boolean>(resolve=>{card=createDialog({id:'git-card',title:says.title,body:content,actions:[{id:'git-card-no',label:'Not now',cancel:true},{id:'git-card-yes',label:says.go,variant:says.danger?'danger':'primary'}],onClose:value=>{const c=card;card=undefined;resolve(value==='git-card-yes');queueMicrotask(()=>c?.destroy());}});card.open(card.element.querySelector<HTMLElement>('#git-card-no')!);});
  }
  const target=()=>{const s=status!,remote=remotes.find(r=>s.upstream?.startsWith(r.name+'/'))??(s.upstream?undefined:remotes.find(r=>r.name==='origin')??remotes[0]);return remote&&s.branch?{remote:remote.name,branch:s.upstream?s.upstream.slice(remote.name.length+1):s.branch}:undefined;};
  function head(){
   const s=status!,top=node('header','','git-top'),words=node('div'),to=target();words.append(node('strong',s.branch??'No branch'),node('p',standing(s)));top.append(words);
   const row=node('div','','git-actions');
   if(to){
    row.append(button('Check online',()=>act('fetch',{remote:to.remote}),'secondary','Git: fetch'));
    if(s.behind)row.append(button(`Get ${s.behind} new`,()=>act('pull',to),s.ahead?'secondary':'primary','Git: pull'));
    const out=button(s.upstream?s.ahead?`Send ${s.ahead} online`:'Send online':'Send branch online',()=>act('push',to),s.ahead&&!s.behind?'primary':'secondary','Git: push');out.disabled||=!!s.upstream&&!s.ahead||s.unborn;row.append(out);
   }else if(!got.has('remotes'))words.append(node('p',failed.has('remotes')?'TX could not read where this project is online.':'Looking for its online place…','git-note'));
   else if(!remotes.length)words.append(node('p','This project has no online place yet, so there is nothing to send.','git-note'));
   top.append(row);return top;
  }
  function waiting(){
   const s=status!,box=node('section','','git-waiting'),name={merge:'A merge',rebase:'A rebase',cherryPick:'Copying a commit',revert:'Taking a commit back'}[s.operation??'merge'],open=conflict?.files??[];
   box.append(node('strong',open.length?`${name} needs you: ${count(open.length,'file')} changed on both sides.`:`${name} is not finished.`));
   for(const f of open){const row=node('div','','git-row');row.append(node('span',f.path,'git-name'),button('Open',()=>{hooks.open(f.path);mine.close();}),button('Keep this side',()=>act('conflictTake',{path:f.path,side:'ours'},`Keeps: ${conflict!.oursMeaning}.`),'secondary',conflict!.oursMeaning),button('Take other side',()=>act('conflictTake',{path:f.path,side:'theirs'},`Takes: ${conflict!.theirsMeaning}.`),'secondary',conflict!.theirsMeaning));box.append(row);}
   if(open.length)box.append(node('p',`“This side” is: ${conflict!.oursMeaning}. “Other side” is: ${conflict!.theirsMeaning}. You can also ask an AI to solve it in the file.`,'git-note'));
   const row=node('div','','git-actions'),go=button('Continue',()=>act('continue'),'primary');go.disabled||=!!open.length;if(s.operation)row.append(go,button('Cancel it',()=>act('abort')));box.append(row);return box;
  }
  function changes(){
   const s=status!,part=node('section'),chosen=s.files.filter(staged),list=node('div','','git-list');
   if(!s.files.length)part.append(node('p','No changes since the last commit.','git-note'));
   for(const f of s.files.filter(f=>!f.conflict).slice(0,300)){
    const row=node('div','','git-row'),label=node('label','','git-name'),box=node('input');box.type='checkbox';box.checked=staged(f);box.indeterminate=staged(f)&&f.worktree!==' ';box.disabled=busy;box.onchange=()=>void act(staged(f)&&f.worktree===' '?'unstage':'add',{paths:[f.path]});
    const kind=f.index==='?'||f.index==='A'?'new':f.index==='D'||f.worktree==='D'?'deleted':'changed';label.append(box,node('span',f.path),node('small',box.indeterminate?`${kind}, changed again since you chose it`:kind));row.append(label);
    if(f.worktree!==' ')row.append(button('Throw away…',()=>act('discard',{paths:[f.path]},f.path)));list.append(row);
   }
   if(s.files.length>300)list.append(node('p',`and ${s.files.length-300} more files`,'git-note'));part.append(list);
   if(s.files.length&&!s.operation){
    const words=node('textarea');words.id='git-message';words.rows=2;words.maxLength=4000;words.value=message;words.placeholder='What did you change? For example: the cart keeps its items';words.setAttribute('aria-label','Commit message');words.disabled=busy;
    const all=!chosen.length,go=button(all?`Commit all ${count(s.files.length,'change')}`:`Commit ${count(chosen.length,'chosen change')}`,()=>commit(all),'primary','Git: commit');go.id='git-commit';const dim=()=>{go.disabled=busy||!message.trim();};words.oninput=()=>{message=words.value;dim();};dim();
    const row=node('div','','git-actions');row.append(go);if(!all&&!s.unborn)row.append(button('Add to last commit',()=>message.trim()?act('amend',{message:message.trim()}):needWords(),'secondary','Git: commit --amend'));
    row.append(button('Put aside',()=>act('stashSave',message.trim()?{message:message.trim()}:{}),'secondary','Git: stash'));part.append(words,row);
   }
   if(!s.unborn&&!s.operation){const row=node('div','','git-actions');row.append(button('Undo last commit…',()=>act('undoCommit',{},s.upstream&&s.ahead===0?'Careful: your last commit is already online.':''),'secondary','Git: reset --soft'));part.append(row);}
   return part;
  }
  const needWords=()=>{last='Write what you changed first.';lastBad=true;paint();};
  /** Nothing chosen means everything, so a user who never ticks a box can commit too. */
  const commit=(all:boolean)=>guard(async()=>{
   const words=message.trim();if(!words)throw Error('Write what you changed first.');
   if(all){const add=await call<Plan>({action:'prepare',operation:'add',args:{all:true}});await follow(add);}
   const plan=await call<Plan>({action:'prepare',operation:'commit',args:{message:words}});if(!here())return;
   if(!await confirm(plan,all?`All ${count(status!.files.length,'change')} in this project.`:'')){if(all&&here()){const back=await call<Plan>({action:'prepare',operation:'unstage',args:{all:true}});await follow(back);last='';}return;}
   if(!here())return;await follow(plan);message='';
  });
  function history(){
   const part=node('section'),not=pending('history');if(not){part.append(not);return part;}if(!commits.length)part.append(node('p','No commits yet.','git-note'));
   for(const c of commits){
    const row=node('article','','git-commit'),open=looking?.oid===c.oid,line=node('button','','git-line');line.type='button';line.disabled=busy;line.setAttribute('aria-expanded',String(open));line.append(node('span',c.subject||'(no message)'),node('small',`${c.author} · ${new Date(c.at*1000).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})}`));for(const r of c.refs.slice(0,4))line.append(node('code',r.replace(/^HEAD -> /,'')));
    line.onclick=async()=>{if(open){looking=undefined;paint();return;}try{const v=await call<any>({action:'show',commit:c.oid});if(!here())return;looking={...v,oid:c.oid};}catch(e){last=plain(e);lastBad=true;}paint();};row.append(line);
    if(open){
     const pre=node('pre');for(const l of looking!.patch.split('\n').slice(0,2000)){const s=node('span',l+'\n');s.dataset.kind=/^(diff|index|---|\+\+\+)/.test(l)?'head':l.startsWith('@@')?'at':l.startsWith('+')?'add':l.startsWith('-')?'del':'';pre.append(s);}
     const more=node('div','','git-actions'),main=c.parents.length>1?{mainline:1}:{};more.append(button('Take back…',()=>act('revert',{commit:c.oid,...main},c.subject),'secondary','Git: revert'),button('Copy here…',()=>act('cherryPick',{commit:c.oid,...main},c.subject),'secondary','Git: cherry-pick'));
     more.append(named('Branch from here','New branch name',name=>act('branchCreate',{name,start:c.oid})),named('Tag','Tag name, for example v1.0',name=>act('tagCreate',{name,target:c.oid})));row.append(pre,more);if(looking!.truncated||looking!.patch.split('\n').length>2000)row.append(node('p','Only the first part is shown.','git-note'));
    }
    part.append(row);
   }
   if(limited)part.append(node('p','This project has very many branches. Only the newest are in this list.','git-note'));
   if(cursor)part.append(button('Older commits',async()=>{try{const p=await call<any>({action:'log',cursor});if(!here())return;commits.push(...p.commits);cursor=p.cursor;}catch(e){last=plain(e);lastBad=true;}paint();}));
   return part;
  }
  /** A small field with one button. */
  function named(label:string,hint:string,run:(name:string)=>unknown){const form=node('form','','git-named'),input=node('input'),go=node('button',label,'ax-button ax-button-secondary');input.placeholder=hint;input.setAttribute('aria-label',hint);input.disabled=go.disabled=busy;go.type='submit';form.onsubmit=e=>{e.preventDefault();if(input.value.trim())void run(input.value.trim());};form.append(input,go);return form;}
  let renaming='';
  function branchList(){
   const part=node('section');part.append(named('New branch','New branch name',name=>act('branchCreate',{name})));const not=pending('branches');if(not){part.append(not);return part;}
   for(const remote of [false,true]){
    const list=branches.filter(b=>b.remote===remote&&!/\/HEAD$/.test(b.name));if(!list.length)continue;part.append(node('h3',remote?'Online, at the last check':'On this PC'));
    for(const b of list.slice(0,200)){const row=node('div','','git-row');row.append(node('span',b.name,'git-name'));
     if(b.current)row.append(node('small','You are here'));else{if(!remote)row.append(button('Switch',()=>act('branchSwitch',{name:b.name},b.name)));row.append(button('Merge in',()=>act('merge',{target:b.name},b.name)),button('Rebase onto',()=>act('rebase',{target:b.name},b.name)));}
     if(!remote){if(renaming===b.name)row.append(named('Rename','New name',newName=>{renaming='';return act('branchRename',{name:b.name,newName});}));else row.append(button('Rename',()=>{renaming=b.name;paint();}));if(!b.current)row.append(button('Delete…',()=>act('branchDelete',{name:b.name},b.name)));}
     part.append(row);}
   }
   return part;
  }
  function rest(){
   const part=node('section'),block=(name:string,title:string,empty:string,rows:HTMLElement[])=>{part.append(node('h3',title));const not=pending(name);if(not)part.append(not);else if(rows.length)part.append(...rows);else part.append(node('p',empty,'git-note'));},row=(text:string,...more:HTMLElement[])=>{const r=node('div','','git-row');r.append(node('span',text,'git-name'),...more);return r;};
   block('stashes','Put aside','Nothing is put aside.',stashes.map(x=>row(x.subject,button('Bring back',()=>act('stashApply',{stash:x.id},x.subject)),button('Delete…',()=>act('stashDrop',{stash:x.id},x.subject)))));
   block('recoveries','Way back','TX saves the state before each action that changes something.',recoveries.slice(0,30).map(x=>row(`Before: ${x.label}`,node('small',new Date(x.at*1000).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})),button('Go back…',()=>act('recover',{checkpointId:x.id})))));
   block('tags','Tags','No tags.',tags.slice(0,200).map(x=>row(x.name,button('Delete…',()=>act('tagDelete',{name:x.name},x.name)))));
   block('remotes','Online places','None.',remotes.map(x=>row(x.name,node('small',x.pushAddress))));
   return part;
  }
  function paint(){
   if(!here())return;const at=document.activeElement,id=at?.id,where=at instanceof HTMLTextAreaElement?[at.selectionStart,at.selectionEnd]:undefined,y=body.querySelector('.git-page')?.scrollTop??0;
   // An answer may come while the user types a name.
   const typed=[...body.querySelectorAll<HTMLInputElement>('.git-named input')].filter(i=>i.value||i===at).map(i=>({name:i.getAttribute('aria-label')!,value:i.value,at:i===at?[i.selectionStart,i.selectionEnd]:undefined}));
   if(!status){body.replaceChildren(node('p',last||'Looking at the project…',last?'git-error':'git-note'));return;}
   const tabs=node('div','','git-tabs');tabs.setAttribute('role','tablist');for(const [key,label] of [['changes',`Changes${status.files.length?` ${status.files.length}`:''}`],['history','History'],['branches','Branches'],['more','More']] as [Tab,string][]){const b=node('button',label);b.type='button';b.id=`git-tab-${key}`;b.setAttribute('role','tab');b.setAttribute('aria-selected',String(tab===key));b.disabled=busy;b.onclick=()=>{if(tab===key)return;tab=key;looking=undefined;last='';paint();void load();};tabs.append(b);}
   tabs.onkeydown=event=>{if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft')return;const order:Tab[]=['changes','history','branches','more'],at=order.indexOf(tab),next=order[(at+(event.key==='ArrowRight'?1:order.length-1))%order.length];event.preventDefault();if(next===tab)return;tab=next;looking=undefined;last='';paint();void load();body.querySelector<HTMLElement>('#git-tab-'+next)?.focus();};
   const line=node('p',busy?job?.message??'Git is working…':last,busy?'git-note':lastBad?'git-error':'git-ok');line.id='git-line';line.setAttribute('role','status');const state=node('div','','git-state');state.append(line);if(!busy&&locked){const go=button('Sign in',()=>signIn(locked),'primary',`Opens the sign-in window of Git for ${remotes.find(r=>r.name===locked)?.host||locked}`);go.id='git-sign-in';state.append(go);}if(busy&&job?.state==='running'){const stop=node('button',stopping?'Stopping…':'Stop','ax-button ax-button-secondary');stop.type='button';stop.disabled=stopping;stop.onclick=()=>{stopping=true;paint();void call({action:'stop',jobId:job!.jobId}).catch(()=>{});};state.append(stop);}
   const page=node('div','','git-page');page.append(tab==='changes'?changes():tab==='history'?history():tab==='branches'?branchList():rest());
   body.replaceChildren(head(),...(status.operation||conflict?.files.length?[waiting()]:[]),tabs,state,page);page.scrollTop=y;
   for(const t of keepNames?typed:[]){const again=[...body.querySelectorAll<HTMLInputElement>('.git-named input')].find(i=>i.getAttribute('aria-label')===t.name);if(!again)continue;again.value=t.value;if(t.at&&!again.disabled){again.focus();again.setSelectionRange(t.at[0],t.at[1]);}}
   if(id&&!body.contains(document.activeElement)){const again=body.querySelector<HTMLElement>('#'+CSS.escape(id));again?.focus();if(where&&again instanceof HTMLTextAreaElement)again.setSelectionRange(where[0],where[1]);}
  }
  paint();mine.open();void load();
 }
 return {show,leave(){leaveNow();leaveNow=()=>{};}};
}
const DONE:Record<string,string>={add:'',unstage:'',commit:'Committed. It is saved in the history of this PC.',amend:'Your last commit now has these changes too.',fetch:'Checked. The numbers above are fresh.',pull:'You have the newest state now.',push:'Your commits are online.',branchCreate:'The branch is there. Choose Switch to work on it.',branchSwitch:'You are on that branch now.',undoCommit:'The commit is undone. Your files are as before.',stashSave:'Put aside. You find it under More.',stashApply:'Your changes are back.',recover:'You are back at that state.',abort:'Cancelled. Your files are as before.'};

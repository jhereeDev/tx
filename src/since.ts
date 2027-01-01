import {invoke} from '@tauri-apps/api/core';
import {fillLong,resetLong} from './long-list';
/** Changes since a checkpoint: a list beside the normal Git changes, with one file at a time put back. */
type Checkpoint={id:string;tree:string;at:number;label:string};
type Sides={original:string;current:string;existed:boolean;exists:boolean;review:string};
const AUTO='ax.checkpoints.v1',GAP=60_000,resume='Press Checkpoint under Changes to save one yourself; automatic ones then continue.';
export function createSince(bar:HTMLElement,hooks:{project:()=>string;visible:()=>boolean;refresh:()=>void;open:(tree:string,path:string)=>void;row:(path:string,status:string,run:()=>void)=>HTMLElement;notice:(message:unknown,error?:boolean)=>void;git:()=>void}){
 let project='',tree='',all:Checkpoint[]=[],loaded=false,taking=false,last=0,blocked=false,pending:Promise<unknown>=Promise.resolve();
 const shown=new Map<string,Sides>(),id=(key:string,original:string,text:string)=>`${key}\0${original}\0${text}`;
 const call=<T>(given:object)=>invoke<T>('checkpoints',{given});
 /** Forget everything when another project is open. */
 function current(){const now=hooks.project();if(now!==project){project=now;tree='';all=[];loaded=false;last=0;blocked=false;shown.clear();}return now;}
 const auto=()=>{try{return localStorage.getItem(AUTO)!=='off';}catch{return false;}};
 const when=(at:number)=>{const d=new Date(at*1000),time=d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});return d.toDateString()===new Date().toDateString()?time:`${d.toLocaleDateString([],{day:'numeric',month:'short'})} ${time}`;};
 function paint(){
  const own=current();bar.hidden=!own||!hooks.visible();if(bar.hidden)return;
  const pick=document.createElement('select');pick.id='since-pick';pick.setAttribute('aria-label','Show changes since');
  pick.append(new Option('Since the last commit',''),...all.map(c=>new Option(`Since ${when(c.at)} · ${c.label}`,c.tree)));pick.value=tree;pick.onchange=()=>{tree=pick.value;hooks.refresh();};
  const save=document.createElement('button');save.id='since-save';save.textContent='Checkpoint';save.title='Remember the files as they are now, to see later what changed';save.disabled=taking;save.onclick=()=>void take();
  // Repainting under an open list would close it.
  if(document.activeElement?.id==='since-pick'&&bar.contains(document.activeElement)&&(document.activeElement as HTMLSelectElement).options.length===pick.options.length)return;
  const git=document.createElement('button');git.id='git-open';git.textContent='Commit and send…';git.title='Everything Git: commit, pull, push, branches and history';git.onclick=()=>hooks.git();
  bar.replaceChildren(pick,git,save);
  if(!loaded){loaded=true;void call<Checkpoint[]>({action:'list'}).then(list=>{if(current()===own&&Array.isArray(list)){all=list;paint();}}).catch(()=>{});}
 }
 /** The id of a new checkpoint, or empty when nothing changed. */
 async function store(label:string,within?:number){
  const own=current();if(!own||taking)return;taking=true;
  try{const {list,added}=await call<{list:Checkpoint[];added:string|null}>({action:'take',label,within});if(current()!==own)return;all=list;loaded=true;blocked=false;if(tree&&!all.some(c=>c.tree===tree)){tree='';hooks.refresh();}return added??'';}
  finally{taking=false;paint();}
 }
 async function take(){try{const own=store('Saved by you');pending=own.catch(()=>{});const added=await own;if(added!==undefined)hooks.notice(!added?'Nothing changed since the last checkpoint.':'Checkpoint saved. Choose it under Changes to see what is different later.');}catch(e){hooks.notice(e,true);}}
 return {paint,take,auto,tree:()=>{current();return tree;},
  toggleAuto(){localStorage.setItem(AUTO,auto()?'off':'on');hooks.notice(auto()?'TX saves a checkpoint before each thing you ask an AI.':'TX saves checkpoints only when you ask.');},
  /** Runs before the user's request reaches an AI, which waits for it at most four seconds. The backend gives up after three, so a checkpoint never claims to be from before the request when it is not. */
  automatic(name:string):Promise<void>|undefined{
   const own=current();if(!own||!auto()||blocked||!taking&&Date.now()-last<GAP)return;
   let late=false;
   if(!taking){
    last=Date.now();
    pending=store(`Before you asked ${name}`,3000).then(async added=>{
     if(!late||!added||current()!==own)return;
     // It finished after the request had gone out, so its name would be untrue.
     all=await call<Checkpoint[]>({action:'drop',id:added});paint();
    }).catch(e=>{
     if(late||current()!==own)return;blocked=true;
     // A project without Git has no checkpoints, and that must not interrupt anybody.
     if(!/Git repository/.test(String(e)))hooks.notice(`No checkpoint before this request: ${String(e).replace(/^Error: /,'')} ${resume}`,true);
    });
   }
   return new Promise(go=>{
    const timer=setTimeout(()=>{late=true;if(current()===own){blocked=true;hooks.notice(`No checkpoint before this request: saving one took too long. ${resume}`,true);}go();},4000);
    void pending.finally(()=>{clearTimeout(timer);go();});
   });
  },
  async fill(list:HTMLElement,wanted:()=>boolean){
   const own=tree;let changes:{path:string;status:string}[];
   try{changes=await call({action:'changes',tree:own});}catch(e){if(wanted()&&tree===own){resetLong(list);list.textContent=String(e).replace(/^Error: /,'');}return;}
   if(!wanted()||tree!==own)return;
   if(!changes.length){resetLong(list);list.textContent='Nothing changed since this checkpoint.';return;}
   fillLong(list,changes,c=>{const row=document.createElement('div');row.className='change-row';row.dataset.change=c.status==='D'?'deleted':c.status==='A'?'added':'modified';row.append(hooks.row(c.path,c.status,()=>hooks.open(own,c.path)));return row;});
  },
  async read(key:string,from:string,path:string){
   const data=await call<Sides>({action:'compare',tree:from,path});const at=id(key,data.original,data.current);shown.delete(at);shown.set(at,data);while(shown.size>24)shown.delete(shown.keys().next().value!);
   return {text:data.current,original:data.original};
  },
  /** What changed since this moment, from the last checkpoint before it. Nothing when TX saved none. */
  async from(at:number):Promise<{tree:string;files:{path:string;status:string}[]}|undefined>{
   const own=current();if(!own)return;await pending;const list=await call<Checkpoint[]>({action:'list'});if(current()!==own||!Array.isArray(list))return;all=list;loaded=true;
   const before=list.filter(c=>c.at<=at+5).sort((a,b)=>b.at-a.at)[0];if(!before)return;const files=await call<{path:string;status:string}[]>({action:'changes',tree:before.tree});return current()===own?{tree:before.tree,files}:undefined;
  },
  /** What was read for exactly this text, so a restore acts on what the user saw. */
  shown:(key:string,original:string,text:string)=>shown.get(id(key,original,text))};
}

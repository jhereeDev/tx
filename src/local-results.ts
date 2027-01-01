import type {LocalJob, LocalSnapshot} from './local';
import {createDialog} from './ui';
/** All model text is rendered with textContent. Source is always available beside it. */
const KIND:Record<string,string>={summary:'Summary',document:'Notes on a file',tidy:'Cleaned text',task:'Task note'};
const STATE:Record<string,string>={queued:'Waiting',running:'Writing',draft:'Ready to read',failed:'Could not write this',cancelled:'Stopped',outdated:'Older note'};
const plain=(line:string)=>line==='Local AI: Ollama is not running.'?'The local helper is not running. Open Set up local AI.':line==='Local AI: local qwen3.5:4b is missing.'?'The local writing model is missing. Open Set up local AI.':line;
export function results(load:()=>Promise<LocalSnapshot>,cancel:(id:number)=>Promise<void>,manual:()=>void,remove:(id:number)=>Promise<void>,removeAll:()=>Promise<void>,setup:()=>void){
 const body=document.createElement('div'),state=document.createElement('p'),list=document.createElement('div');body.append(state,list);state.setAttribute('role','status');
 let closed=false,busy=false,last='';
 const row=(job:LocalJob)=>{
  const card=document.createElement('section'),title=document.createElement('h3'),text=document.createElement('pre'),source=document.createElement('details'),heading=document.createElement('summary'),original=document.createElement('pre'),note=document.createElement('p');
  const file=typeof job.source.path==='string'&&job.source.path?` · ${job.source.path}`:'';
  title.textContent=`${KIND[job.kind]??'Note'}${file} · ${STATE[job.status]??job.status}`;
  text.textContent=job.draft??job.error??'Waiting for the local helper';text.style.whiteSpace='pre-wrap';
  note.textContent='This is a draft. Check it against what it came from.';note.className='local-state';
  source.dataset.job=String(job.id);heading.textContent='What this came from';original.textContent=job.text;original.style.whiteSpace='pre-wrap';
  const ids=document.createElement('p');ids.className='local-state';ids.textContent=[job.source.taskId&&`Task ${job.source.taskId}`,job.source.revision&&`Version ${job.source.revision}`,job.source.id&&`Saved as ${job.source.id}`].filter(Boolean).join(' · ');
  source.append(heading,original,ids);card.append(title,text);if(job.status==='draft'||job.status==='outdated')card.append(note);card.append(source);
  if(job.notCovered?.length){const coverage=document.createElement('p');coverage.textContent='Not included: '+job.notCovered.map(f=>f.path+' ('+f.reason+')').join(', ');card.append(coverage);}
  if(['draft','outdated'].includes(job.status)){const del=document.createElement('button');del.type='button';del.textContent='Delete';del.onclick=()=>void remove(job.id).then(refresh).catch(e=>dialog.setError(String(e)));card.append(del);}
  if(['queued','running'].includes(job.status)){const stop=document.createElement('button');stop.type='button';stop.textContent='Cancel';stop.onclick=()=>void cancel(job.id).then(refresh).catch(e=>dialog.setError(String(e)));card.append(stop);}
  return card;
 };
 const refresh=async()=>{if(busy||closed)return;busy=true;try{const snapshot=await load();if(closed)return;const skips=(snapshot.skipped??[]).map(s=>s.reason).filter(Boolean);state.textContent=[plain(snapshot.availability)||(!snapshot.jobs.length?'No notes yet. When an AI finishes a task, a short note appears here.':'Drafts only. Check each note against what it came from.'),...skips].filter(Boolean).join(' ');const next=JSON.stringify(snapshot.jobs);if(next!==last){const expanded=new Set([...list.querySelectorAll<HTMLDetailsElement>('details[open]')].map(d=>d.dataset.job));list.replaceChildren(...[...snapshot.jobs].reverse().map(row));for(const detail of list.querySelectorAll<HTMLDetailsElement>('details'))detail.open=expanded.has(detail.dataset.job);last=next;}}catch(e){if(!closed)state.textContent=String(e);}finally{busy=false;}};
 const dialog=createDialog({id:'local-results',title:'Local AI',description:'Short notes written on this PC. Nothing here is sent to another AI or saved into your files. Read a note before you use it.',body,actions:[{id:'local-results-close',label:'Close',cancel:true},{id:'local-setup',label:'Set up local AI',run:()=>{dialog.close();setup();}},{id:'local-delete-all',label:'Delete all',run:async()=>{await removeAll();await refresh();return false;}},{id:'local-manual',label:'More options',run:()=>{dialog.close();manual();}}],onClose:()=>{closed=true;clearInterval(timer);dialog.destroy();}});
 const timer=setInterval(()=>void refresh(),1000);dialog.open();void refresh();
}

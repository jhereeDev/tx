import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import './search-all.css';

export type Hit={id:string;conversation:string;who:string;ai:string;provider:string;kind:string;when:string;before:string;line:string;after:string;marked:string;canContinue?:boolean;session?:string;project?:string;text?:string};
type Page={searchId?:string;ready:boolean;stopped?:boolean;hits:Hit[];more:boolean};

export function createSearchAll(hooks:{project:()=>string;continueConversation:(hit:Hit)=>void}){
 let dialog:ReturnType<typeof createDialog>|undefined, ticket=0, searchId='', hits:Hit[]=[], at=0, timer=0;
 let of='';
 const state={query:'',all:false,provider:'',kind:''};
 const stopSearch=()=>{ticket++;if(timer){clearTimeout(timer);timer=0;}if(searchId){const id=searchId;searchId='';void invoke('search_all',{project:of,given:{action:'stop',searchId:id}}).catch(()=>{});}};
 window.setInterval(()=>{if(dialog?.element.open&&hooks.project()!==of)dialog.close();},300);
 function show(){
  of=hooks.project();
  if(dialog){dialog.open();return;}
  const body=document.createElement('div');body.className='search-all';body.id='search-all';
  dialog=createDialog({id:'search-all-dialog',title:'Search everything',description:'Finds words in conversations, tasks, messages between AIs, and saved Reading. Nothing is sent to an AI.',body,actions:[{id:'search-all-close',label:'Close',cancel:true}],onClose:()=>{stopSearch();}});
  paintShell(body);
  dialog.open();
  body.querySelector<HTMLInputElement>('#search-all-input')?.focus();
 }
 function paintShell(body:HTMLElement){
  const form=document.createElement('form');form.className='search-all-form';
  const input=document.createElement('input');input.id='search-all-input';input.type='search';input.placeholder='What do you remember?';input.setAttribute('aria-label','Search everything');
  const go=document.createElement('button');go.type='submit';go.id='search-all-go';go.textContent='Search';
  form.append(input,go);
  form.onsubmit=event=>{event.preventDefault();state.query=input.value;void run();};
  const filters=document.createElement('div');filters.className='search-all-filters';
  filters.append(choice('Where',[['here','This project'],['all','All projects']],state.all?'all':'here',value=>{state.all=value==='all';if(state.query)void run();}));
  filters.append(choice('AI',[['','Claude, Codex and Grok'],['claude','Claude'],['codex','Codex'],['grok','Grok']],state.provider,value=>{state.provider=value;if(state.query)void run();}));
  filters.append(choice('Kind',[['','Every kind'],['Conversation','Conversation'],['Task','Task'],['Message','Message'],['Reading','Reading']],state.kind,value=>{state.kind=value;if(state.query)void run();}));
  const status=document.createElement('p');status.id='search-all-status';status.className='search-all-status';
  const list=document.createElement('div');list.id='search-all-results';list.className='search-all-results';list.tabIndex=0;list.setAttribute('role','listbox');
  const open=document.createElement('pre');open.id='search-all-open';open.className='search-all-open';open.hidden=true;
  const cont=document.createElement('button');cont.type='button';cont.id='search-all-continue';cont.hidden=true;cont.textContent='Continue this conversation';
  body.append(form,filters,status,list,open,cont);
  list.onkeydown=event=>keys(event,body);
  body.onkeydown=event=>{if(event.key==='ArrowDown'||event.key==='ArrowUp'||event.key==='Enter')keys(event,body);};
 }
 function choice(label:string,options:[string,string][],value:string,change:(value:string)=>void){
  const wrap=document.createElement('label');wrap.textContent=label;
  const box=document.createElement('select');box.setAttribute('aria-label',label);
  for(const [id,name] of options){const option=document.createElement('option');option.value=id;option.textContent=name;box.append(option);}
  box.value=options.some(([id])=>id===value)?value:options[0][0];
  box.onchange=()=>change(box.value);wrap.append(box);return wrap;
 }
 async function run(){
  const mine=++ticket;hits=[];at=0;
  const body=dialog!.body.querySelector('.search-all') as HTMLElement;
  const status=body.querySelector('#search-all-status')!;
  status.textContent='Searching…';
  (body.querySelector('#search-all-open') as HTMLElement).hidden=true;
  (body.querySelector('#search-all-continue') as HTMLButtonElement).hidden=true;
  try{
   const started=await invoke<Page>('search_all',{project:of,given:{action:'start',query:state.query,allProjects:state.all,provider:state.provider||null,kind:state.kind||null}});
   if(mine!==ticket||hooks.project()!==of){if(started.searchId)void invoke('search_all',{project:of,given:{action:'stop',searchId:started.searchId}}).catch(()=>{});return;}
   searchId=started.searchId??'';
   await poll(mine,body,true);
  }catch(error){if(mine!==ticket)return;status.textContent=String(error||'Search could not run.');}
 }
 async function poll(mine:number,body:HTMLElement,first:boolean){
  if(mine!==ticket)return;
  const page=await invoke<Page>('search_all',{project:of,given:{action:'more',searchId,first}});
  if(mine!==ticket||hooks.project()!==of)return;
  if(!page.ready){
   if((page.hits??[]).length){hits=page.hits??[];paintHits(body,false);body.querySelector('#search-all-status')!.textContent=`Searching… ${hits.length} found`;}
   timer=window.setTimeout(()=>{void poll(mine,body,true);},120);return;
  }
  if(first)hits=page.hits??[];else hits=hits.concat(page.hits??[]);
  paintHits(body,page.more);
 }
 function paintHits(body:HTMLElement,more:boolean){
  const list=body.querySelector('#search-all-results')!;
  const status=body.querySelector('#search-all-status')!;
  list.replaceChildren();
  const groups=new Map<string,Hit[]>();
  for(const hit of hits){const key=hit.conversation;groups.set(key,[...(groups.get(key)??[]),hit]);}
  let index=0;
  for(const [,rows] of groups){
   const group=document.createElement('section');group.className='search-all-group';
   const title=document.createElement('h3');title.textContent=`${rows[0].ai||rows[0].who} · ${rows[0].kind}`;group.append(title);
   for(const hit of rows){
    const row=document.createElement('button');row.type='button';row.className='search-all-hit';row.dataset.index=String(index);row.setAttribute('role','option');
    const meta=document.createElement('span');meta.className='search-all-meta';meta.textContent=`${hit.who} · ${hit.when||'time not recorded'}`;
    const before=document.createElement('span');before.className='search-all-around';before.textContent=hit.before;
    const line=document.createElement('span');line.className='search-all-line';mark(line,hit.line,hit.marked);
    const after=document.createElement('span');after.className='search-all-around';after.textContent=hit.after;
    row.append(meta,before,line,after);
    const current=index;
    row.onclick=()=>{at=current;void openHit(body,hit);};
    group.append(row);index++;
   }
   list.append(group);
  }
  status.textContent=hits.length?`${hits.length} found${more?' · more':''}`:'Nothing found.';
  if(more){const next=document.createElement('button');next.type='button';next.id='search-all-more';next.textContent='More';next.onclick=()=>void poll(ticket,body,false);list.append(next);}
  select(body);
 }
 function mark(host:HTMLElement,line:string,marked:string){
  const at=marked?line.toLocaleLowerCase().indexOf(marked.toLocaleLowerCase()):-1;
  if(at<0){host.textContent=line;return;}
  host.append(document.createTextNode(line.slice(0,at)));
  const mark=document.createElement('mark');mark.textContent=line.slice(at,at+marked.length);host.append(mark);
  host.append(document.createTextNode(line.slice(at+marked.length)));
 }
 async function openHit(body:HTMLElement,hit:Hit){
  const view=await invoke<{text:string;canContinue?:boolean}>('search_all',{project:hooks.project(),given:{action:'open',id:hit.id}});
  const open=body.querySelector('#search-all-open') as HTMLElement;open.hidden=false;open.textContent=view.text;
  const place=view.text.toLocaleLowerCase().indexOf(hit.line.toLocaleLowerCase());
  if(place>=0){open.scrollTop=Math.max(0,place/Math.max(1,view.text.length)*open.scrollHeight);}
  const cont=body.querySelector('#search-all-continue') as HTMLButtonElement;
  cont.hidden=!view.canContinue;cont.onclick=()=>hooks.continueConversation({...hit,text:view.text});
  select(body);
 }
 function keys(event:KeyboardEvent,body:HTMLElement){
  if(!hits.length)return;
  if(event.key==='ArrowDown'){event.preventDefault();at=Math.min(hits.length-1,at+1);select(body);}
  if(event.key==='ArrowUp'){event.preventDefault();at=Math.max(0,at-1);select(body);}
  if(event.key==='Enter'){event.preventDefault();void openHit(body,hits[at]);}
 }
 function select(body:HTMLElement){
  for(const row of body.querySelectorAll<HTMLElement>('.search-all-hit'))row.setAttribute('aria-selected',String(row.dataset.index===String(at)));
  body.querySelector<HTMLElement>(`.search-all-hit[data-index="${at}"]`)?.focus();
 }
 return {show};
}

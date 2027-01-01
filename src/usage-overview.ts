import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import './usage-overview.css';

type Tokens={input:number|null;output:number|null;cacheRead:number|null;cacheWrite:number|null;total:number|null};
type Day={date:string;tokens:Tokens;claude:number|null;codex:number|null;grok:number|null};
type Slice={id:string;name:string;provider:string;found:boolean;tokens:Tokens;sessions:number};
type Overview={ready:boolean;/** Newer files are still being read. */counting?:boolean;note:string;days:Day[];tokens:Tokens;sessions:number;activeDays:number;mostActiveDay:string|null;longestSessionSeconds:number|null;mostUsedModel:string|null;accounts:Slice[];projects:Slice[];providers:Slice[];choices:{accounts:Slice[];projects:Slice[];providers:Slice[]};bytesRead:number;elapsedMs:number;percent?:number;daysCounted?:number};

const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const WEEK=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const recorded=(n:number|null|undefined)=>n==null?'not recorded':n.toLocaleString();
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const shift=(day:string,delta:number)=>{const d=new Date(day+'T00:00:00');d.setDate(d.getDate()+delta);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const weekday=(day:string)=>(new Date(day+'T00:00:00').getDay()+6)%7;
/** One AI's use in words that are true for every mix of known and unknown numbers. */
export const used=(slice?:{found:boolean;tokens:{total:number|null};sessions:number})=>{
 if(!slice?.found)return'not recorded';const {sessions}=slice,total=slice.tokens.total,many=`${sessions.toLocaleString()} ${sessions===1?'session':'sessions'}`;
 return total==null?sessions?`${many}, tokens not recorded`:'no use recorded':`${total.toLocaleString()} tokens · ${many}`;
};
const span=(seconds:number|null)=>seconds==null?'not recorded':seconds<60?`${seconds}s`:seconds<3600?`${Math.round(seconds/60)} min`:`${(seconds/3600).toFixed(1)} h`;

export function createUsageOverview(hooks:{working:()=>number;limits:()=>void}){
 let dialog:ReturnType<typeof createDialog>|undefined, busy=false, closed=true, timer=0, ticket=0;
 const state={days:0,account:'',project:'',provider:''};
 const body=document.createElement('div');body.className='usage-overview';body.id='usage-overview';
 function show(){
  closed=false;
  dialog??=createDialog({id:'usage-overview-dialog',title:'AI usage and limits',description:'A year of use saved by Claude, Codex and Grok. Only this computer is counted.',body,actions:[{id:'usage-overview-close',label:'Close',cancel:true}],onClose:()=>{closed=true;ticket++;if(timer){clearTimeout(timer);timer=0;}}});
  dialog.open();void load();
 }
 async function load(again=false){
  if(closed)return;clearTimeout(timer);
  if(busy){timer=window.setTimeout(()=>{void load(again);},200);return;}
  busy=true;body.setAttribute('aria-busy','true');
  const mine=ticket;
  if(!body.childElementCount)body.textContent='Reading what the CLIs already saved…';
  try{
   const view=await invoke<Overview>('usage_history',{days:state.days||null,today:today(),account:state.account||null,project:state.project||null,provider:state.provider||null});
   if(closed||mine!==ticket)return;
   // The numbers of last time stay while TX reads on, so nothing moves under the pointer.
   if(!again||!view.ready||!view.counting)paint(body,view);
   if(view.ready&&view.counting)timer=window.setTimeout(()=>{void load(true);},400);
   if(!view.ready)timer=window.setTimeout(()=>{void load();},300);
  }catch(error){if(closed||mine!==ticket)return;body.replaceChildren();const p=document.createElement('p');p.textContent=String(error||'Usage history could not be read.');body.append(p);}
  finally{busy=false;body.removeAttribute('aria-busy');}
 }
 function paint(root:HTMLElement,view:Overview){
  root.replaceChildren();
  const note=document.createElement('p');note.className='usage-note';
  // The line under the title says already that only this computer counts.
  if(view.ready)note.textContent=view.note==='Only this computer is counted.'?'':view.note;
  else{
   note.id='usage-overview-count';
   note.textContent=`Counting your earlier work, ${view.percent??0}%`;
   const days=document.createElement('p');days.className='usage-note';days.id='usage-overview-days';days.textContent=`${view.daysCounted??0} days counted`;
   root.append(note,days);
  }
  if(view.ready&&note.textContent)root.append(note);
  const filters=document.createElement('div');filters.className='usage-filters';
  filters.append(select('Time',[['0','All'],['7','7 days'],['30','30 days']],String(state.days),value=>{state.days=Number(value);void load();}));
  filters.append(select('Account',[['','All accounts'],...(view.choices?.accounts??[]).map(a=>[a.id,a.name] as [string,string])],state.account,value=>{state.account=value;void load();}));
  filters.append(select('Project',[['','All projects'],...(view.choices?.projects??[]).map(a=>[a.id,a.name] as [string,string])],state.project,value=>{state.project=value;void load();}));
  filters.append(select('AI',[['','Claude, Codex and Grok'],['claude','Claude'],['codex','Codex'],['grok','Grok']],state.provider,value=>{state.provider=value;void load();}));
  const stats=document.createElement('dl');stats.className='usage-stats';
  const rows:[string,string][]=[
   ['Input',recorded(view.tokens?.input)],['Output',recorded(view.tokens?.output)],['Cache read',recorded(view.tokens?.cacheRead)],['Cache write',recorded(view.tokens?.cacheWrite)],['Total',recorded(view.tokens?.total)],
   ['Sessions',String(view.sessions??0)],['Active days',String(view.activeDays??0)],['Most active day',view.mostActiveDay??'not recorded'],['Longest session',span(view.longestSessionSeconds??null)],['Most used model',view.mostUsedModel??'not recorded'],
   ['AIs open now',String(hooks.working())],
  ];
  for(const [name,value] of rows){const row=document.createElement('div');row.className='usage-stat';const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=value;dd.dataset.stat=name;row.append(dt,dd);stats.append(row);}
  const providers=document.createElement('ul');providers.className='usage-providers';
  for(const id of ['claude','codex','grok']){
   const slice=(view.providers??[]).find(p=>p.id===id);const item=document.createElement('li');
   item.textContent=`${{claude:'Claude',codex:'Codex',grok:'Grok'}[id]}: ${used(slice)}`;
   providers.append(item);
  }
  const limits=document.createElement('button');limits.type='button';limits.id='usage-overview-limits';limits.className='ax-button ax-button-secondary';limits.textContent='Subscription limits';limits.onclick=()=>hooks.limits();
  const last=document.createElement('div');last.className='usage-more';last.append(limits);
  const year=heat(view.days??[]);root.append(filters,year,stats,providers,last);
  // Where the year is wider than the window, today matters more than last January.
  year.scrollLeft=year.scrollWidth;
 }
 return {show};
}

function select(label:string,options:[string,string][],value:string,change:(value:string)=>void){
 const wrap=document.createElement('label');wrap.textContent=label;
 const box=document.createElement('select');box.setAttribute('aria-label',label);
 for(const [id,name] of options){const option=document.createElement('option');option.value=id;option.textContent=name;box.append(option);}
 box.value=options.some(([id])=>id===value)?value:options[0][0];
 box.onchange=()=>change(box.value);wrap.append(box);return wrap;
}

function heat(days:Day[]){
 const by=new Map(days.map(d=>[d.date,d]));
 const end=today(),start=shift(end,-364);
 const lead=weekday(start);
 const grid=document.createElement('div');grid.className='usage-heat';grid.setAttribute('role','grid');grid.setAttribute('aria-label','Tokens by day');
 const months=document.createElement('div');months.className='usage-months';
 const names=document.createElement('div');names.className='usage-weekdays';
 for(const name of WEEK){const span=document.createElement('span');span.textContent=name;names.append(span);}
 const cells=document.createElement('div');cells.className='usage-cells';
 const totals=days.map(d=>d.tokens.total).filter((n):n is number=>n!=null);
 const peak=Math.max(1,...totals);
 let cursor=shift(start,-lead),shown='';
 for(let i=0;i<lead+365;i++){
  const date=cursor;cursor=shift(cursor,1);
  const month=date.slice(0,7);
  if(i%7===0){const label=document.createElement('span');label.textContent=month!==shown&&date>=start?MONTHS[Number(date.slice(5,7))-1]:'';if(label.textContent)shown=month;months.append(label);}
  const cell=document.createElement('button');cell.type='button';cell.className='usage-day';cell.dataset.date=date;
  if(date<start||date>end){cell.disabled=true;cell.tabIndex=-1;cell.setAttribute('aria-hidden','true');cells.append(cell);continue;}
  const day=by.get(date);const total=day?.tokens.total;
  const said=`${date}: ${!day?'no recorded use':total==null?'tokens not recorded':`${total.toLocaleString()} ${total===1?'token':'tokens'}`}`;
  cell.title=said;cell.setAttribute('aria-label',said);
  if(total!=null&&total>0)cell.dataset.level=String(Math.min(4,Math.ceil(total/peak*4)));
  cell.onclick=()=>cell.focus();
  cells.append(cell);
 }
 cells.addEventListener('keydown',event=>{
  const keys:Record<string,number>={ArrowRight:7,ArrowLeft:-7,ArrowDown:1,ArrowUp:-1};
  const step=keys[event.key];if(step==null)return;
  const buttons=[...cells.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const at=buttons.indexOf(document.activeElement as HTMLButtonElement);if(at<0)return;
  const next=buttons[at+step];if(!next)return;event.preventDefault();next.focus();
 });
 grid.append(months,names,cells);return grid;
}

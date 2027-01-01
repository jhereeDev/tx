import {invoke} from '@tauri-apps/api/core';
import {clock} from './usage';

export const UNKNOWN='Not known yet. TX learns this from your first runs.';
const KEY='ax.cost-mark.v1';
type Line={login:string;name:string;used:number|null;known:boolean;text:string;mayStart:boolean};
export type View={mark:number;lines:Line[];blocked:string[];hold:string|null};
export type Account={login:string;name:string;used:number|null;minutes:number;resets:number|null};
type Session={id:number;running:boolean;profile:{id:string;accountId?:string;label:string}};
type Reading={id:number;login:string;windows:{minutes:number;used:number;resets:number}[]};

const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};

export function savedMark(){const n=Number(localStorage.getItem(KEY));return Number.isFinite(n)&&n>=1&&n<=100?n:75;}
export function keepMark(mark:number){localStorage.setItem(KEY,String(mark));}

export async function fill(rows:{key:string;name:string;session?:number}[],sessions:Session[]):Promise<Account[]>{
 const ids=sessions.filter(s=>s.running).map(s=>s.id);
 let list:Reading[]=[];
 try{const got=await invoke<Reading[]>('terminal_usage',{ids});if(Array.isArray(got))list=got;}catch{/* Missing numbers stay unknown. */}
 return rows.map(row=>{
  const session=row.session??sessions.find(s=>s.running&&(s.profile.accountId===row.key||s.profile.id===row.key))?.id;
  const reading=list.find(r=>r.id===session);
  const live=(reading?.windows??[]).filter(w=>w.resets*1000>Date.now());
  const fullest=live.reduce<(typeof live)[0]|undefined>((best,w)=>!best||w.used>best.used?w:best,undefined);
  const used=fullest&&Number.isFinite(fullest.used)?fullest.used:null;
  return {login:reading?.login??row.key,name:row.name,used,minutes:fullest?.minutes??300,resets:fullest?.resets??null};
 });
}

export async function ask(kind:string,action:string,accounts:Account[],extra:object={}){
 const resets=accounts.find(a=>a.resets)?.resets;
 return invoke<View>('usage_cost',{given:{action,kind,mark:savedMark(),accounts,resets:resets?clock(resets):'the reset',...extra}});
}

export function paint(box:HTMLElement,view:View|undefined,onMark:(mark:number)=>void){
 box.replaceChildren();
 box.dataset.cost='1';
 const mark=view?.mark??savedMark();
 if(!view||!view.lines.length){box.append(node('p',UNKNOWN,'cost-line'));}
 else for(const line of view.lines){
  const used=line.used==null?'usage not known':`${Math.round(line.used)}% used`;
  box.append(node('p',`${line.name}: ${line.known?line.text:UNKNOWN} · ${used}`,'cost-line'));
 }
 const row=node('label','','cost-mark');
 const slider=node('input');slider.type='range';slider.min='1';slider.max='100';slider.value=String(mark);slider.id=box.id?`${box.id}-mark`:'cost-mark';
 slider.setAttribute('aria-label','Stop mark');
 const said=node('span',`Stop mark ${mark}%`);
 slider.oninput=()=>{const next=Number(slider.value);said.textContent=`Stop mark ${next}%`;keepMark(next);onMark(next);};
 row.append(slider,said);box.append(row);
 if(view?.hold)box.append(node('p',view.hold,'cost-hold'));
 else box.append(node('p','TX starts no new step past the stop mark. Work already going is not stopped.','cost-note'));
}

export function blocked(view:View|undefined){return !!view?.blocked.length;}

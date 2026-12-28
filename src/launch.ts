import {createDialog} from './ui';
import type {Profile} from './settings';
const KEY='ax.launch.v1';
/** Ids chosen for one-click launch, or undefined while the user has not chosen. */
export function launchChoice():string[]|undefined{try{const v:unknown=JSON.parse(localStorage.getItem(KEY)??'null');return Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'):undefined;}catch{return undefined;}}
/** True when this terminal starts an AI that acts without asking. */
export const bypasses=(p:Profile)=>!p.login&&(p.permissions==='bypass'||p.args.some(a=>['--dangerously-skip-permissions','--yolo','--dangerously-bypass-approvals-and-sandbox','--always-approve'].includes(a)));
export function includeInLaunch(id:string){const choice=launchChoice();if(choice&&!choice.includes(id))localStorage.setItem(KEY,JSON.stringify([...choice,id]));}
/** The CLIs that TX opens as an AI terminal. Chats, workflows, reviews and challenges take only Claude and Codex. */
const NAMES:Record<string,string>={claude:'Claude',codex:'Codex',grok:'Grok'};
export const AIS=Object.keys(NAMES);
export const isAiCommand=(command:string)=>AIS.includes(command);
export const aiName=(command:string)=>NAMES[command]??'An AI';
export const isAi=(p:Profile)=>isAiCommand(p.command)&&!p.login;
/** Chosen AIs; otherwise every account; otherwise one plain terminal for each CLI. */
export function launchSet(profiles:Profile[]):Profile[]{
 const ai=profiles.filter(isAi),choice=launchChoice();
 if(choice){const picked=ai.filter(p=>choice.includes(p.id));if(picked.length)return picked;}
 const accounts=ai.filter(p=>p.accountId);if(accounts.length)return accounts;
 return AIS.flatMap(c=>ai.filter(p=>p.command===c&&!p.args.length).slice(0,1));
}
export function chooseLaunch(profiles:Profile[],start:()=>void,add:()=>void){
 const ai=profiles.filter(isAi),selected=new Set(launchSet(profiles).map(p=>p.id)),body=document.createElement('div');body.className='launch-choices';
 for(const p of ai){
  const label=document.createElement('label'),check=document.createElement('input'),name=document.createElement('span'),kind=document.createElement('small');
  check.type='checkbox';check.checked=selected.has(p.id);check.onchange=()=>{check.checked?selected.add(p.id):selected.delete(p.id);};
  name.textContent=p.label;kind.textContent=aiName(p.command)+(p.accountId?' account':p.args.length?' · '+p.args.join(' '):' default login')+(bypasses(p)?' · bypass permissions':'');
  label.append(check,name,kind);body.append(label);
 }
 if(!ai.length)body.textContent='No AI is available for this project yet. Add an account in Agents.';
 const save=()=>{if(!selected.size)throw Error('Choose at least one AI.');localStorage.setItem(KEY,JSON.stringify([...selected]));};
 const dialog=createDialog({title:'Launch AIs',description:'Choose what one click (F10) opens. Each AI gets its own terminal in this project.',body,actions:[
  {id:'launch-cancel',label:'Cancel',cancel:true},{id:'launch-add',label:'Add account…',run:()=>{setTimeout(add);}},{id:'launch-save',label:'Save',run:save},{id:'launch-start',label:'Save and launch',variant:'primary',run:()=>{save();setTimeout(start);}}],onClose:()=>dialog.destroy()});
 dialog.open();
}

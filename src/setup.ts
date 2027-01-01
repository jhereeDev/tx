import {invoke} from '@tauri-apps/api/core';
import {createDialog,labelledInput} from './ui';
import {uiIcon} from './ui-icons';
export type Look={git:boolean;commits:boolean;brief:boolean;command:string;check:string};
const TALK='ax.talk-projects.v1',list=(key:string):string[]=>{try{const v:unknown=JSON.parse(localStorage.getItem(key)??'[]');return Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'):[];}catch{return [];}};
/** Projects in which the user wants the AIs to talk from the start. */
/** Switched on once, it is on in every project. Before 1.7.1 it was kept for each project, and that still counts. */
const ALWAYS='ax.talk.always';
export const talksHere=(project:string)=>localStorage.getItem(ALWAYS)==='on'||list(TALK).includes(project);
export function setTalksHere(_project:string,on:boolean){if(on)localStorage.setItem(ALWAYS,'on');else{localStorage.removeItem(ALWAYS);/* Off means off, also where it was kept for one project. */localStorage.removeItem(TALK);}}
/** What TX does in this project, shown on the start page. TX only adds files after a click. */
export function createSetup(host:HTMLElement,hooks:{project:()=>string;ais:()=>number;checkpoints:()=>boolean;talk:(on:boolean)=>Promise<void>;addAccount:()=>void;challenge:()=>void;refresh:()=>void;notice:(message:unknown,error?:boolean)=>void}){
 let project='',look:Look|undefined,busy=false;
 function paint(){
  const own=hooks.project();host.hidden=!own||!look||project!==own;if(host.hidden||!look)return;
  const row=(ok:boolean,name:string,text:string,action?:{label:string;run:()=>void})=>{
   const line=document.createElement('div'),mark=document.createElement('span'),title=document.createElement('strong'),detail=document.createElement('span');line.className='setup-row';line.dataset.ok=String(ok);mark.className='setup-mark';mark.textContent=ok?'✓':'○';title.textContent=name;detail.textContent=text;line.append(mark,title,detail);
   if(action){const b=document.createElement('button');b.textContent=action.label;b.disabled=busy;b.onclick=action.run;line.append(b);}return line;
  };
  const heading=document.createElement('h2');const ais=hooks.ais(),talks=talksHere(own);
  if(!ais){
   heading.textContent='Start here';
   host.replaceChildren(heading,row(false,'AIs','Set up Claude or Codex to ask your first question.',{label:'Set up Claude or Codex',run:hooks.addAccount}));
   return;
  }
  heading.textContent='This project in TX';
  host.replaceChildren(heading,
   row(true,'AIs',`${ais} ready for F10`),
   row(look.git&&look.commits,'Git',look.git&&!look.commits?'Make a first commit, so separate copies and Challenge can work':look.git?`Changes${hooks.checkpoints()?', automatic checkpoints':''} and Challenge work`:'Changes, checkpoints and Challenge need it',look.git?undefined:{label:'Set up Git',run:()=>void apply({git:true})}),
   row(look.brief,'Shared brief',look.brief?'Claude and Codex read the same instructions':'One file that tells every AI how to work here',look.brief?undefined:{label:'Add AGENTS.md',run:()=>void apply({brief:true})}),
   row(!!look.command,'Tests',look.command?(look.check||look.command):'Not found. You can enter the command in Challenge',look.git?{label:'Challenge',run:hooks.challenge}:undefined),
   row(talks,'AIs can talk',talks?'Always on, until you turn it off':'They can message each other while you watch',{label:talks?'Turn off':'Turn on',run:()=>void hooks.talk(!talks).then(paint)}));
 }
 async function apply(what:{git?:boolean;brief?:boolean}){
  const own=hooks.project();if(busy)return;busy=true;paint();
  try{const added=await invoke<string[]>('project_apply',{workspaceRoot:own,git:!!what.git,brief:!!what.brief});if(own!==hooks.project())return;hooks.notice(added.length?`Added ${added.join(' and ')}.`:'Nothing was missing.');hooks.refresh();await load();}
  catch(e){hooks.notice(e,true);}finally{busy=false;paint();}
 }
 async function load(){const own=hooks.project();if(!own){project='';look=undefined;paint();return;}try{const found=await invoke<Look|null>('project_look');if(own!==hooks.project())return;project=own;look=found??undefined;}catch{look=undefined;}paint();}
 return {paint,load};
}
/** Asks for a name and a place, then makes the folder with Git and the shared brief. */
export function newProject(hooks:{pick:()=>Promise<string|undefined>;distros:()=>Promise<string[]>;near:{distro?:string;parent:string};open:(path:string,note:string)=>void}){
 const body=document.createElement('div');body.className='new-project';
 const name=labelledInput('Name',{id:'project-name',placeholder:'my-shop'}),parent=labelledInput('Create it in',{id:'project-parent',value:hooks.near.parent});
 const goal=document.createElement('label'),words=document.createElement('textarea'),caption=document.createElement('span');goal.className='ax-field';caption.textContent='What are you building? (optional)';words.id='project-goal';words.rows=3;words.placeholder='Every AI reads this first.';goal.append(caption,words);
 const where=document.createElement('label'),side=document.createElement('select'),label=document.createElement('span');where.className='ax-field';label.textContent='On';side.id='project-side';side.append(new Option('Windows',''));if(hooks.near.distro)side.append(new Option(`WSL · ${hooks.near.distro}`,hooks.near.distro));side.value=hooks.near.distro??'';where.append(label,side);
 const browse=document.createElement('button');browse.type='button';browse.id='project-browse';browse.append(uiIcon('folder'),'Browse…');browse.onclick=()=>void hooks.pick().then(p=>{if(p)parent.input.value=p;});
 let typed=!!hooks.near.parent;parent.input.oninput=()=>{typed=true;};
 const sides=()=>{browse.hidden=!!side.value;parent.input.placeholder=side.value?'/home/you/dev':'C:\\Users\\you\\dev';};side.onchange=()=>{if(typed&&(side.value!=='')!==parent.input.value.startsWith('/'))parent.input.value='';sides();};sides();
 void hooks.distros().then(all=>{for(const d of all)if(d!==hooks.near.distro)side.append(new Option(`WSL · ${d}`,d));}).catch(()=>{});
 body.append(name.field,where,parent.field,browse,goal);
 const dialog=createDialog({id:'project-dialog',title:'New project',description:'TX makes the folder with Git, a shared brief for Claude and Codex, and a first commit.',body,onClose:()=>dialog.destroy(),actions:[{id:'project-cancel',label:'Cancel',cancel:true},{id:'project-create',label:'Create and open',variant:'primary',run:async()=>{
  if(!name.input.value.trim())throw Error('Give the project a name.');if(!parent.input.value.trim())throw Error('Choose the folder to create it in.');
  const made=await invoke<{path:string;note:string}>('project_create',{distro:side.value||null,parent:parent.input.value.trim(),name:name.input.value.trim(),goal:words.value.trim()});setTimeout(()=>hooks.open(made.path,made.note));
 }}]});
 dialog.open(name.input);
}

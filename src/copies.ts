import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import type {Item} from './terminals';
import type {Profile} from './settings';
export type Copy={name:string;branch:string;folder:string;open:string[];commits:number;files:string[];missing:boolean};
/** What the user looks at. The stamp names exactly these contents, and only they are committed or brought in. */
type Seen={text:string;open:string[];cut:boolean;stamp:string};
/** A short name from what the user asked for. */
export const nameFrom=(text:string)=>{const words=text.split('\n')[0].replace(/[^\p{L}\p{N} -]+/gu,' ').trim().split(/\s+/);let name='';for(const w of words){if((name+' '+w).trim().length>40)break;name=(name+' '+w).trim();}return name;};
type Hooks={/** What the user asked an AI for last. */asked?:()=>string;project:()=>string;ready:()=>boolean;sessions:()=>Item[];ais:()=>Promise<Profile[]>;open:(profile:Profile,copy:string)=>Promise<void>;refresh:()=>void;notice:(message:unknown,error?:boolean)=>void};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const count=(n:number,one:string)=>`${n} ${one}${n===1?'':'s'}`;
/** Each copy is a branch and a folder for one task. Its work reaches the project only through "Bring in". */
export function createCopies(hooks:Hooks){
 const call=<T>(request:object)=>invoke<T>('copies',{given:{...request,workspaceRoot:hooks.project()}});
 function show(){
  const own=hooks.project(),body=node('div','','copies');let ais:Profile[]=[],list:Copy[]=[],asking='',shown:(Seen&{name:string})|undefined,losing:{name:string;lost:string[];stamp:string}|undefined;
  const dialog=createDialog({id:'copies-dialog',title:'Separate copies',description:'An AI in its own copy cannot overwrite what another one is editing. A copy starts from your last commit.',body,actions:[{id:'copies-close',label:'Close',cancel:true}],onClose:()=>dialog.destroy()});
  const attempt=async(run:()=>Promise<void>)=>{dialog.setError('');dialog.setPending(true);try{await run();}catch(e){dialog.setError(String(e).replace(/^Error: /,''));}finally{dialog.setPending(false);}};
  const button=(id:string,label:string,run:()=>Promise<void>,primary=false)=>{const b=node('button',label,`ax-button ax-button-${primary?'primary':'secondary'}`);b.type='button';b.id=id;b.onclick=()=>void attempt(run);return b;};
  const load=async()=>{const found=await call<Copy[]>({action:'list'});if(own!==hooks.project()){dialog.close();return;}list=Array.isArray(found)?found:[];paint();};
  const look=async(name:string)=>{shown={name,...await call<Seen>({action:'diff',name})};};
  /** Shows the work first; the button below it then approves what is shown. */
  const ask=(what:string,name:string)=>async()=>{losing=undefined;await look(name);asking=`${what}:${name}`;paint();body.querySelector<HTMLElement>('.copy-confirm input,.copy-confirm button')?.focus();};
  const picker=(id:string)=>{const pick=node('select');pick.id=id;pick.setAttribute('aria-label','AI for this copy');pick.append(...ais.map(p=>new Option(p.label,p.id)));return pick;};
  const start=async(id:string,copy:string)=>{const profile=ais.find(p=>p.id===id);if(!profile)throw Error('Add an AI account first.');dialog.setPending(false);dialog.close();await hooks.open(profile,copy);};
  let typed:string|undefined;const free=(name:string)=>{if(!name)return'';let next=name;for(let i=2;list.some(c=>c.name.toLowerCase()===next.toLowerCase().replace(/ /g,'-')||c.name.toLowerCase()===next.toLowerCase());i++)next=`${name} ${i}`;return next;};
  function paint(){
   const form=node('div','','copy-new'),name=node('input'),pick=picker('copy-ai');name.id='copy-name';name.placeholder='Task, for example: fix checkout';name.value=typed??free(nameFrom(hooks.asked?.()??''));name.oninput=()=>{typed=name.value;};name.setAttribute('aria-label','Task name');
   form.append(name,pick,button('copy-create','Create and open',async()=>{const copy=await call<string>({action:'create',name:name.value});await start(pick.value,copy);},true));body.replaceChildren(form);
   if(!list.length)body.append(node('p','No copies yet.','proof-note'));
   for(const c of list){
    const card=node('article','','copy-card'),head=node('header'),live=hooks.sessions().filter(t=>t.running&&t.profile.copy===c.name),actions=node('div','','challenge-actions');card.dataset.copy=c.name;
    head.append(node('strong',c.name),node('code',c.branch));card.append(head);
    if(c.missing)card.append(node('p','Its folder is gone, or Git no longer knows it.'));
    else{
     const facts=[c.files.length||c.open.length?`${count(new Set([...c.files,...c.open.map(l=>l.slice(3))]).size,'changed file')}`:'No changes yet'];if(c.commits)facts.push(`${count(c.commits,'commit')} to bring in`);if(c.open.length)facts.push(`${c.open.length} not committed`);facts.push(live.length?live.map(t=>t.profile.label.replace(` · ${c.name}`,'')).join(', ')+' working here':'No AI open here');card.append(node('p',facts.join(' · ')));
     if(!live.length){const who=picker(`copy-ai-${c.name}`);actions.append(who,button(`copy-open-${c.name}`,'Open AI here',()=>start(who.value,c.name)));}
     if(c.files.length||c.open.length)actions.append(button(`copy-diff-${c.name}`,shown?.name===c.name?'Hide changes':'See changes',async()=>{if(shown?.name===c.name){shown=undefined;asking='';}else{asking='';await look(c.name);}paint();}));
     if(c.open.length)actions.append(button(`copy-commit-${c.name}`,'Commit…',ask('commit',c.name)));
     if(c.commits&&!c.open.length)actions.append(button(`copy-bring-${c.name}`,'Bring in…',ask('bring',c.name),asking!==`bring:${c.name}`));
    }
    const gone=losing?.name===c.name?losing:undefined;
    actions.append(button(`copy-remove-${c.name}`,gone?'Remove and lose these files':'Remove',async()=>{
     if(live.length)throw Error('Close the AI in this copy first.');
     const done=await call<{kept?:string;lost?:string[];stamp?:string}>({action:'remove',name:c.name,seen:gone?.stamp??''});
     if(done.lost){losing={name:c.name,lost:done.lost,stamp:done.stamp??''};asking='';paint();throw Error(gone?'The files changed. Look at the list again.':`These files are in no commit and would be lost: ${count(done.lost.length,'entry').replace('entrys','entries')}.`);}
     losing=undefined;asking='';if(shown?.name===c.name)shown=undefined;hooks.notice(done.kept?`Removed the copy. Its commits are still on the branch ${done.kept}.`:'Removed the copy.');await load();}));
    card.append(actions);
    if(gone)card.append(node('pre',gone.lost.map(l=>l.startsWith('!! ')?`${l.slice(3)} (ignored by Git)`:l).join('\n'),'copy-lost'));
    if(shown?.name===c.name){
     const now=shown,text=node('pre','','copy-diff');
     for(const line of now.text.split('\n').slice(0,3000)){const kind=/^(\+\+\+|---|diff |index )/.test(line)?'head':line[0]==='+'?'add':line[0]==='-'?'del':line.startsWith('@@')?'at':'';const row=node('span',line+'\n');if(kind)row.dataset.kind=kind;text.append(row);}
     card.append(text);if(now.cut||now.text.split('\n').length>3000)card.append(node('p',`Only the first part is shown. Everything is in ${c.folder}.`,'proof-note'));
     const box=node('div','','copy-commit copy-confirm');
     if(asking===`commit:${c.name}`){
      const message=node('input');message.id='copy-message';message.placeholder='What was done';message.value=`${c.name.charAt(0).toUpperCase()}${c.name.slice(1).replaceAll('-',' ')}`;message.setAttribute('aria-label','Commit message');
      box.append(node('pre',now.open.join('\n')),message,button('copy-commit-now',`Commit ${count(now.open.length,'file')}`,async()=>{await call({action:'commit',name:c.name,message:message.value,seen:now.stamp});asking='';shown=undefined;await load();},true));card.append(box);
     }
     if(asking===`bring:${c.name}`){
      box.append(button('copy-bring-now',`Bring in ${count(c.commits,'commit')}`,async()=>{if(!hooks.ready())throw Error('Save your files first.');const n=await call<number>({action:'bring',name:c.name,seen:now.stamp});asking='';shown=undefined;hooks.notice(`${count(n,'commit')} from ${c.name} ${n===1?'is':'are'} in your project now.`);hooks.refresh();await load();},true));card.append(box);
     }
    }
    body.append(card);
   }
  }
  dialog.open();void attempt(async()=>{ais=await hooks.ais();await load();document.getElementById('copy-name')?.focus();});
 }
 return {show};
}

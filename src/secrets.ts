import {invoke} from '@tauri-apps/api/core';
import {createDialog,labelledInput} from './ui';
import type {Item} from './terminals';
type Hooks={project:()=>string;sessions:()=>Item[];active:()=>number|undefined;send:(id:number,text:string,then:string)=>Promise<boolean>;notice:(message:unknown,error?:boolean)=>void};
/** Quoted for the AI to read, not for a shell. */
export const words=(name:string,path:string)=>`The secret ${name} is in the file "${path}". Let commands read it from that file when they need it. Do not print it, and do not write it into code, commits or messages. `;
/** Hands an AI a key by the path of a private file, so that the value does not stand in the prompt. */
export function createSecrets(hooks:Hooks){
 const call=<T>(given:object)=>invoke<T>('secret',{project:hooks.project(),given});
 function show(){
  const open=hooks.sessions().filter(t=>t.running);if(!open.length){hooks.notice('Open an AI first, then give it the secret.',true);return;}
  const body=document.createElement('div'),name=labelledInput('Name',{id:'secret-name',placeholder:'STRIPE_KEY'}),value=document.createElement('label'),secret=document.createElement('textarea'),who=document.createElement('label'),pick=document.createElement('select'),caption=document.createElement('span');
  /* A password field would drop the line breaks of a private key. The style shows dots instead of the text. */value.className='ax-field';value.append(Object.assign(document.createElement('span'),{textContent:'Value'}),secret);secret.id='secret-value';secret.rows=3;secret.autocomplete='off';secret.spellcheck=false;secret.setAttribute('autocorrect','off');secret.setAttribute('autocapitalize','off');who.className='ax-field';caption.textContent='For';pick.id='secret-to';pick.append(...open.map(t=>new Option(t.displayName??t.profile.label,String(t.id),false,t.id===hooks.active())));who.append(caption,pick);body.append(name.field,value,who);
  const dialog=createDialog({id:'secret-dialog',title:'Give an AI a secret',description:'TX puts the value into a file in its own data folder and only its path into the prompt. The AI can read that file, so what it reads goes to its provider like anything else. TX deletes the file when you close the project, with the button below, or after a day, as soon as TX has this project open.',body,actions:[
   {id:'secret-forget',label:'Delete all secret files',run:async()=>{await call({forget:true});hooks.notice('All secret files of this project are deleted.');}},{id:'secret-cancel',label:'Cancel',cancel:true},
   {id:'secret-give',label:'Put it in the prompt',variant:'primary',run:async()=>{
    const id=Number(pick.value),called=name.input.value.trim();if(!called)throw Error('Give the secret a name.');if(!secret.value)throw Error('Enter the value.');
    const {path}=await call<{path:string}>({name:called,value:secret.value});secret.value='';
    // The dialog has to be gone before the terminal can take the text.
    setTimeout(()=>void hooks.send(id,words(called,path),'The path of the secret is in the prompt. Say what it is for, then press Enter.'));
   }}],onClose:()=>{secret.value='';dialog.destroy();}});
  dialog.open(name.input);
 }
 return {show,/** Deletes what is older than a day: whenever a project opens, and every hour. */sweep:()=>{if(hooks.project())void call({sweep:true}).catch(()=>{});},/** Before the project or TX closes. Says why something may be left, or nothing. */forget:():Promise<string|undefined>=>hooks.project()?Promise.race([call({forget:true}).then(()=>undefined,e=>String(e).replace(/^Error: /,'')),new Promise<string>(done=>setTimeout(()=>done('Deleting the secret files takes too long.'),3000))]):Promise.resolve(undefined)};
}

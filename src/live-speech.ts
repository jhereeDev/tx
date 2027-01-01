import {invoke} from '@tauri-apps/api/core';
import {createDialog,labelledInput} from './ui';

const call=<T>(given:object)=>invoke<T>('live_speech',{given});
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');

export type SpeechState={hasKey:boolean;warned:boolean};

export async function speechState():Promise<SpeechState>{
 try{const s=await call<SpeechState|{hasKey?:boolean;warned?:boolean}|null>({action:'state'});return{hasKey:!!s?.hasKey,warned:!!s?.warned};}
 catch{return{hasKey:false,warned:false};}
}

export function warnDeepgram():Promise<boolean>{
 return new Promise(resolve=>{
  const body=document.createElement('p');
  body.textContent='TX sends your voice to Deepgram while you hold the talk key. That uses your own Deepgram account and costs money.';
  const dialog=createDialog({id:'live-speech-warn',title:'Deepgram dictation',description:'Sound leaves this PC only after you enter a key. English only.',body,dismissible:false,actions:[
   {id:'live-speech-warn-cancel',label:'Not now',cancel:true},
   {id:'live-speech-warn-ok',label:'I understand',variant:'primary',run:async()=>{await call({action:'warn'});resolve(true);}}
  ],onClose:value=>{if(value!=='live-speech-warn-ok')resolve(false);dialog.destroy();}});
  dialog.open();
 });
}

export function openDeepgram(notice:(message:unknown,error?:boolean)=>void){
 const field=labelledInput('Deepgram key',{id:'live-speech-key',type:'password'});
 const note=document.createElement('p');note.className='local-state';note.textContent='The key stays in Windows secret storage. TX never shows it again.';
 const body=document.createElement('div');body.append(field.field,note);
 const dialog=createDialog({id:'live-speech-dialog',title:'Deepgram dictation',description:'Codex and Grok can write live while you hold the talk key. Without a key they keep the speech program on this PC.',body,actions:[
  {id:'live-speech-forget',label:'Remove key',run:async()=>{await call({action:'forget'});notice('Deepgram key removed.');}},
  {id:'live-speech-close',label:'Close',cancel:true},
  {id:'live-speech-save',label:'Save',variant:'primary',run:async()=>{const key=field.input.value;field.input.value='';if(!key)throw Error('Enter a Deepgram key.');await call({action:'put',key});notice('Deepgram key saved.');}}
 ],onClose:()=>{field.input.value='';field.destroy();dialog.destroy();}});
 dialog.open(field.input);
}

export async function liveStart(){return call<{id:string}>({action:'start'});}
export async function liveAudio(id:string,sound:string){return call({action:'audio',id,sound});}
export async function livePoll(id:string){return call<{interim:string;text:string}>({action:'poll',id});}
export async function liveStop(id:string){return call<{text:string}>({action:'stop',id});}
export async function liveCancel(id:string){return call({action:'cancel',id});}
export {plain as livePlain};

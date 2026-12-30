import {createDialog} from './ui';
export const release={version:'1.10.0',title:"What's new in TX",points:[
 'Reading: news as cards you can filter, open and save. Documents and summaries of Local AI open as articles and are kept.',
 'One AI leads. With “AIs can talk” on, the first AI of a project hands out work to the others, and they start on it at once. Right-click a terminal to choose another lead, or none.',
 'Every AI that is asked can answer, however many were asked.',
 'A prompt from your phone counts like one typed on the PC.',
 'Links in news and answers open in your browser.'
],command:'press Ctrl+Shift+P and type “Reading” or “lead”.'};
export const VERSION_KEY='tx.whats-new.version';
export function createWhatsNew(ready:()=>boolean){
 // Capture prior use before this launch opens a workspace or records recent projects.
 const usedBefore=(()=>{try{
  if(localStorage.getItem('ax.projects.v1')!==null)return true;
  for(let i=0;i<localStorage.length;i++)if(localStorage.key(i)?.startsWith('ax.session.v1:'))return true;
 }catch{/* Unavailable storage must not turn a first launch into an update. */}return false;})();
 let pending=false,started=false;
 const read=()=>{try{return localStorage.getItem(VERSION_KEY);}catch{return null;}};
 const remember=()=>{try{localStorage.setItem(VERSION_KEY,release.version);}catch{/* Optional UI preference. */}};
 function show(){
  if(!ready()||document.querySelector('dialog[open]'))return false;
  const body=document.createElement('div'),list=document.createElement('ul');
  for(const point of release.points){const li=document.createElement('li');li.textContent=point;list.append(li);}body.append(list);
  if(release.command){const tryIt=document.createElement('p');tryIt.textContent='Try it: '+release.command;body.append(tryIt);}
  const dialog=createDialog({id:'whats-new-dialog',title:release.title,description:'Version '+release.version,body,actions:[{id:'whats-new-close',label:'Got it',cancel:true}],onClose:()=>dialog.destroy()});
  dialog.open();remember();pending=false;return true;
 }
 const check=()=>{if(pending){if(read()===release.version){pending=false;return;}show();}};
 // A close event does not bubble; capture it so deferred notes follow any dialog.
 document.addEventListener('close',()=>setTimeout(check,0),true);
 return {show,check,start(){if(started)return;started=true;const before=read();if(before===null&&!usedBefore){remember();return;}pending=before!==release.version;check();}};
}

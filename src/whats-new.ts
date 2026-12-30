import {createDialog} from './ui';
export const release={version:'1.9.0',title:"What's new in TX",points:[
 'Projects side by side: open a folder that has a projects folder in it, and each project gets an icon at the left edge with its own AIs. Click to swap; the others go on working.',
 'Talk to your AIs: hold F11 and speak. The text is written on this PC and waits for your Enter. Set it up once under Local AI.',
 'Small AIs on your own PC tidy dictation, draft documentation and summarize output.',
 'Your AIs on your phone or laptop, through your own Tailscale network. Off until you switch it on, and every device needs your yes.',
 'Drag AIs, tabs and terminals to arrange them.',
 'Add AIs by API key: OpenRouter, OpenAI, Anthropic, Google and more, under Add an AI account.',
 'TX can start with Windows, and scheduled tasks can run when it does: open pull requests, or news about people you follow.'
],command:'press Ctrl+Shift+P and type “Local AI” or “phone”.'};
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

import {createDialog} from './ui';
export const release={version:'1.11.0',title:"What's new in TX",points:[
 'Chat: read and answer Claude and Codex as messages, with pictures, links and file cards. “Chat” at the top of an AI switches, and “Terminal” brings the terminal back. Settings has the choice for all.',
 'Questions of an AI, and lists such as /model, are buttons in the chat.',
 'Set up Claude or Codex without typing in a terminal.',
 'An AI set to “Asks first” now really asks before it changes something. It counts from its next start. AIs that work without asking stay as they are.',
 'Notifications say what an AI works on. Click one to go there.',
 'At a usage limit the message box closes until the reset, or you go on in another AI.',
 'See the AIs of your other PC over your own Tailscale network. Off until you switch it on. New, and not tried much yet.',
 'TX tells you when a new version is out, from the next release on. It never installs by itself, and Settings can switch it off.',
 'TX fits small windows.'
],command:'click “Chat” at the top of a Claude or Codex.'};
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

import {createDialog} from './ui';
export const release={version:'2.0.0',title:"What's new in TX 2",points:[
 'A new look. Chat, files and AIs share one calm window, and it fits small screens.',
 'Give your AIs a plan. One AI splits the goal into steps, you approve them, and TX hands them out one at a time.',
 'Challenge: one AI builds, another tries to break it with a test. Only a test that failed twice counts.',
 'Git in one window: changes, branches, history, and proposing a change on GitHub.',
 'Undo what a prompt changed, where TX could save the files before it. See for each task what you asked, what changed and what was checked.',
 'Rules for your AIs: protected files, and things they must never do. TX checks what it can read. It is a safety net, not a lock, and Codex changes are shown afterwards.',
 'Speak instead of typing: with Claude\'s own dictation, with a free speech program on this PC, or with your own Deepgram key.',
 'Reach the AIs of your other PC with a code, without a network program.',
 'At a usage limit, hand the work to another AI. See what your open AIs reported about their plans in one place.',
 'Search your saved conversations, and go on with an old one.',
 'Set up a free local AI for small jobs with one click, if your PC is strong enough.',
 'Your AIs can change settings, views and tasks of TX for you. Risky changes ask you first.'
],command:'open Commands with Ctrl+Shift+P and type what you want to do.'};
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

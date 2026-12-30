import {invoke} from '@tauri-apps/api/core';
type Offer={version:string;notes:string};
type Hooks={notice:(text:unknown,error?:boolean)=>void;close:()=>Promise<boolean>;finished:()=>void};
/** No prompt text, project, account or machine identity is sent by the update checker. */
export function createUpdates(hooks:Hooks){
 let enabled=true,configured=false,busy=false,offer:Offer|null=null,last=Date.now(),started=false;
 const line=document.createElement('aside');line.id='update-line';line.hidden=true;line.setAttribute('aria-live','polite');
 const title=document.createElement('span'),notes=document.createElement('button'),install=document.createElement('button');
 notes.id='update-notes';notes.textContent="What's new";install.id='update-install';install.textContent='Update and restart';line.append(title,notes,install);document.querySelector('.topbar')?.after(line);
 const dialog=document.createElement('dialog');dialog.id='update-notes-dialog';const heading=document.createElement('h2'),body=document.createElement('pre'),close=document.createElement('button');close.textContent='Close';close.onclick=()=>dialog.close();dialog.append(heading,body,close);document.body.append(dialog);
 notes.onclick=()=>{if(!offer)return;heading.textContent=`TX ${offer.version}`;body.textContent=offer.notes||'No release notes were supplied.';dialog.showModal();};
 const call=<T=unknown>(action:string)=>invoke<T>('updates',{action});
 let checking:Promise<void>|undefined,requested=false;
 function check(manual=false):Promise<void>{
  // A manual click joins the in-flight check and makes its eventual result visible.
  if(checking){if(manual)requested=true;return checking;}
  if(busy){if(manual)hooks.notice('An update operation is already running.');return Promise.resolve();}
  if(!manual&&!enabled)return Promise.resolve();busy=true;requested=manual;last=Date.now();
  checking=(async()=>{
   try{
    const status=await call<{enabled:boolean}>('status');configured=status?.enabled===true;
    if(!configured){if(requested)hooks.notice('Updating is not configured for this build. Install a signed TX release manually.');return;}
    offer=await call<Offer|null>('check');line.hidden=!offer;
    if(offer)title.textContent=`TX ${offer.version} is ready`;
    if(requested)hooks.notice(offer?`TX ${offer.version} is ready`:'TX is up to date.');
   }catch(e){if(requested)hooks.notice(e,true);}finally{busy=false;checking=undefined;}
  })();
  return checking;
 }
 install.onclick=async()=>{
  if(busy||!configured||!offer)return;busy=true;install.disabled=true;notes.disabled=true;
  try{
   title.textContent='Downloading and checking the update…';await call('download');await call('prepare');
   // The close hook saves drafts/handoffs and closes sharing only after the user agrees.
   if(await hooks.close())await call('install');
  }catch(e){hooks.notice(e,true);}
  finally{await call('discard').catch(()=>{});hooks.finished();busy=false;install.disabled=false;notes.disabled=false;title.textContent=offer?`TX ${offer.version} is ready`:'';}
 };
 const timer=window.setInterval(()=>{if(started&&Date.now()-last>=6*3600_000)void check();},60_000);
 // The deadline, rather than six hours of timer ticks, handles sleep and hidden windows.
 const wake=()=>{if(started&&Date.now()-last>=6*3600_000)void check();};window.addEventListener('focus',wake);
 let startup=0;
 return {check,configure:(on:boolean)=>{enabled=on;},start:()=>{if(started)return;started=true;startup=window.setTimeout(()=>void check(),12_000);},destroy:()=>{clearInterval(timer);clearTimeout(startup);window.removeEventListener('focus',wake);line.remove();dialog.remove();}};
}

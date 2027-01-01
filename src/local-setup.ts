import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
type PlanItem={step:string;name:string;source:string;bytes:number;where:string;install?:string;verification:string};
type Snapshot={machine:{memory:number;free:number;gpu:number;nvidia:boolean;recommended:boolean;reasons:string[];warnings?:string[]};modelBytes:number;modelLocation:string;installLocation:string;downloadLocation:string;speech:boolean};
type View={id:string;busy:boolean;step:string;activeStep:string;error:string;snapshot:Snapshot;progress:{bytes:number;total:number;message:string};download?:{name:string;source:string;bytes:number;sizeNote:string;where:string;verification:string}|null;plan?:PlanItem[];canRemove:boolean;skipSpeech?:boolean};
const size=(bytes:number)=>bytes?`${(bytes/1e9).toFixed(1)} GB`:'not detected';
const exact=(bytes:number)=>`${bytes.toLocaleString('en-US')} bytes (${size(bytes)})`;
export function openLocalSetup(){
 const session=crypto.randomUUID(),body=document.createElement('div'),stage=document.createElement('section'),status=document.createElement('p'),progress=document.createElement('progress'),controls=document.createElement('div'),close=document.createElement('button'),foot=document.createElement('div');
 body.className='easy-setup';body.id='local-setup-body';stage.id='local-setup-stage';status.id='local-setup-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');controls.className='easy-setup-controls';close.id='local-setup-close';close.textContent='Close';close.type='button';progress.max=1;progress.hidden=true;progress.id='local-setup-progress';foot.id='local-setup-foot';
 foot.append(status,progress,controls,close);body.append(stage,foot);
 let closed=false,stopping=false,working=false,started=false,current:View|undefined,signature='',removing=0,token='';
 const call=<T>(action:string,extra:object={})=>invoke<T>('local_ai',{given:{action,session,...extra}});
 const dialog=createDialog({id:'local-setup-dialog',title:'Set up local AI',description:'TX can download and set up the local helpers on this Windows PC. Nothing starts until you say yes. No cloud models, and TX does not ask for administrator rights.',body,actions:[],dismissible:false,onClose:()=>{if(!closed)void stop();}});
 const line=(text:string)=>{const p=document.createElement('p');p.textContent=text;stage.append(p);};
 const button=(label:string,id:string,run:()=>Promise<void>|void)=>{const b=document.createElement('button');b.type='button';b.id=id;b.textContent=label;b.disabled=working||!!current?.busy;b.onclick=()=>void task(run);controls.append(b);};
 async function task(run:()=>Promise<void>|void){if(working||closed||stopping)return;working=true;controls.inert=true;try{await run();}catch(e){status.textContent=String(e).replace(/^Error: /,'');}finally{working=false;controls.inert=false;signature='';if(current&&!closed)paint(current);}}
 function item(entry:PlanItem){
  const box=document.createElement('section');box.className='setup-item';
  const name=document.createElement('strong');name.textContent=entry.name;box.append(name);
  for(const text of [`From: ${entry.source}`,`Size: ${exact(entry.bytes)}`,`Saved in: ${entry.where}`,entry.install?`Installed in: ${entry.install}. This is for your Windows user. If a company PC blocks it, ask IT. TX does not bypass that.`:'',entry.verification].filter(Boolean)){
   const p=document.createElement('p');p.textContent=text;box.append(p);
  }
  stage.append(box);
 }
 function paint(v:View){if(closed)return;current=v;close.textContent=v.busy?'Stop':'Close';progress.hidden=!v.busy||v.progress.total<=0;progress.value=v.progress.total?v.progress.bytes/v.progress.total:0;status.textContent=v.error||v.progress.message||(v.busy?'Working…':'');if(v.busy&&v.progress.total)status.textContent+=` · ${size(v.progress.bytes)} of ${size(v.progress.total)} for this file`;
  const sig=JSON.stringify([v.step,v.busy,v.error,v.plan,v.download,v.snapshot,removing,started,v.skipSpeech]);if(sig===signature)return;signature=sig;stage.replaceChildren();controls.replaceChildren();
  const h=document.createElement('h3');h.tabIndex=-1;stage.append(h);
  if(removing){h.textContent=removing===1?'Remove qwen3.5:4b?':'Confirm removal again';line(`This can free up to ${size(v.snapshot.modelBytes)}. Shared layers may stay. Other programs using this model will need to download it again.`);if(removing===1)button('Yes, continue','local-remove-first',async()=>{const r=await call<{token:string;bytes:number}>('wizard_remove_prepare',{confirmed:true});token=r.token;removing=2;signature='';});else button('Yes, remove the model','local-remove-second',async()=>{current=await call<View>('wizard_remove',{confirmed:true,token});removing=0;token='';});button('Keep the model','local-remove-back',()=>{removing=0;});return;}
  const m=v.snapshot.machine;
  line(`Memory: ${size(m.memory)} · free disk: ${size(m.free)} · detected graphics memory: ${size(m.gpu)}`);
  for(const warning of m.warnings??[])line(warning);
  if(v.step==='not_recommended'){h.textContent='Local AI cannot be set up on this PC yet';for(const reason of m.reasons)line(reason);line('Nothing was downloaded or installed.');if(v.canRemove)button('Remove the writing model…','local-setup-remove',()=>{removing=1;});return;}
  if(v.step==='done'){h.textContent='Local AI is ready';line('When an AI finishes a task, a short note appears in Local AI. Read the note before you use it.');if(v.snapshot.speech)line('Talking is ready. Close this window, hold your talk key, and speak.');if(v.canRemove)button('Remove the writing model…','local-setup-remove',()=>{removing=1;});return;}
  h.textContent=started||v.busy?'Setting up local AI':'What TX will download';
  const plan=v.plan??[];
  if(!started&&!v.busy){
   if(!plan.length)line('The needed programs are already on this PC. TX will start them and run a short check.');
   for(const entry of plan)item(entry);
   line('These helpers write short notes and turn speech into text, on this PC. Say yes once. TX then downloads, checks each file, installs, and starts them. You can stop at any time.');
   button('Yes, set up local AI','local-setup-yes',async()=>{started=true;current=await call<View>('wizard_start',{step:'all',confirmed:true});});if(!v.skipSpeech&&!v.snapshot.speech)button('Set up without speech','local-setup-skip-speech',async()=>{current=await call<View>('wizard_skip_speech');});
  }else{
   if(v.download){line(`Now: ${v.download.name}`);line(`From: ${v.download.source}`);line(`Size: ${exact(v.download.bytes)}`);line(`Saved in: ${v.download.where}`);}
   else line(v.step==='start'?'Starting the local helper already on this PC.':v.step==='test'?'Trying a short local check.':'Working…');
  }
  if(v.error)button('Try again','local-setup-retry',async()=>{started=true;current=await call<View>('wizard_start',{step:'all',confirmed:true});});
  if(v.error&&v.download&&v.step!=='model')button('Restart this download','local-setup-restart',async()=>{current=await call<View>('wizard_reset_download',{confirmed:true});});
  button('Check again','local-setup-refresh',async()=>{current=await call<View>('wizard_refresh');});
  if(v.canRemove)button('Remove model…','local-setup-remove',()=>{removing=1;});
 }
 async function stop(){if(closed||stopping)return;stopping=true;close.disabled=true;controls.inert=true;status.textContent='Stopping…';try{await ready;let v=await call<View>('wizard_cancel');while(v.busy){await new Promise(resolve=>setTimeout(resolve,150));v=await call<View>('wizard_view');}closed=true;clearInterval(timer);dialog.destroy();}catch(e){status.textContent=String(e);stopping=false;close.disabled=false;controls.inert=false;}}
 close.onclick=()=>void stop();dialog.element.addEventListener('cancel',e=>{e.preventDefault();void stop();});dialog.open();status.textContent='Checking this PC and installed files…';
 const ready=call<View>('wizard_begin').then(v=>paint(v)).catch(e=>{status.textContent=String(e);});
 let polling=false;const timer=setInterval(()=>{if(closed||stopping||polling||working||!current?.busy)return;polling=true;void call<View>('wizard_view').then(paint).catch(e=>{status.textContent=String(e);}).finally(()=>{polling=false;});},500);
}

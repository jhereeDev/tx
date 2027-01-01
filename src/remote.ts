import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {createDialog} from './ui';
import type {Item} from './terminals';
/** This window's AIs on the user's own phone or laptop, over Tailscale. All checks are in remote_access.rs; here is what the
 *  user sees and switches, and what is typed. Off whenever TX starts. */
type Device={id:string;name:string;may:'look'|'type';last:number;here:boolean};
type View={on:boolean;address?:string;network?:string;asking?:{id:string;name:string}|null;code?:string|null;devices?:Device[];log?:{at:number;what:string;device:string}[]};
type Wish={kind:'send'|'key'|'stop';id:string;text?:string;key?:string;screen?:number;session?:string;device:string};
type TaskRow={title:string;state:'Waiting'|'Doing'|'Needs you'|'Done'};
type UsageRow={name:string;used:number|null;reset:number|null};
type Hooks={project:()=>string;ais:()=>Item[];screen:(id:number)=>string;deliver:(id:number,text:string,wanted:()=>Promise<boolean>,/** The same, known here and now. */still:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;/** What TX does before a prompt of the user goes out, such as a checkpoint. */before:(item:Item)=>Promise<void>|undefined;/** The user's prompt arrived. */submitted:(id:number)=>void;press:(id:number,key:string,same:()=>boolean,wanted:()=>Promise<boolean>,still:()=>boolean)=>Promise<string|undefined>;interrupt:(id:number,still:()=>boolean)=>Promise<'typed'|'idle'|'gone'>;notice:(message:unknown,error?:boolean)=>void;attention:(text:string,run:()=>void)=>void};
const LINES=200,call=<T>(given:object)=>invoke<T>('remote_access',{given}),plain=(e:unknown)=>String(e).replace(/^Error: /,'');
const sessionOf=(t:Item)=>`${t.id}:${t.conversation??''}`;
const phoneTitle=(text:string)=>{
 const line=text.trim().split('\n')[0].replace(/`[^`]*`/g,' ');
 const kept=line.split(/\s+/).filter(word=>word&&!/[\\/]/.test(word)&&!/^[A-Za-z]:/.test(word));
 const title=kept.join(' ').slice(0,70).trim();
 return title;
};
const phoneState=(task:{state?:string;headline?:string;capture?:{finished?:boolean}}):TaskRow['state']=>{
 const head=task.headline??'';
 if(head==='needsConsent'||head==='needsParent'||task.state==='broken'||task.state==='limit')return 'Needs you';
 if(task.state==='queued')return 'Waiting';
 if(task.state==='prepared')return task.capture?.finished?'Waiting':'Doing';
 if(task.state==='attacking'||task.state==='proving'||task.state==='repairing')return 'Doing';
 return 'Done';
};
async function phoneTasks(project:string):Promise<TaskRow[]>{
 try{
  const view=await invoke<{tasks?:{assignment?:{text?:string}|null;request?:{text?:string};state?:string;headline?:string;capture?:{finished?:boolean}}[]}>('task_records',{given:{action:'view',workspaceRoot:project}});
  return (view.tasks??[]).slice(0,40).flatMap(task=>{
   const title=phoneTitle(task.assignment?.text||task.request?.text||'');
   return title?[{title,state:phoneState(task)}]:[];
  });
 }catch{return [];}
}
async function phoneUsage(ais:Item[]):Promise<UsageRow[]>{
 try{
  const ids=ais.map(t=>t.id);
  if(!ids.length)return [];
  const list=await invoke<{id:number;login:string;windows:{used:number;resets:number}[]}[]>('terminal_usage',{ids});
  if(!Array.isArray(list))return [];
  const now=Date.now()/1000,rows=new Map<string,UsageRow>();
  for(const reading of list){
   const name=ais.find(t=>t.id===reading.id)?.displayName??ais.find(t=>t.id===reading.id)?.profile.label;
   if(!name||rows.has(reading.login))continue;
   const live=(reading.windows??[]).filter(w=>w.resets>now);
   const fullest=live.reduce<(typeof live)[0]|undefined>((best,w)=>!best||w.used>best.used?w:best,undefined);
   rows.set(reading.login,{name,used:fullest?Math.round(fullest.used):null,reset:fullest?Math.ceil((fullest.resets-now)/60):null});
  }
  return [...rows.values()];
 }catch{return [];}
}
export function createRemote(badge:HTMLButtonElement,hooks:Hooks){
 let on=false,opening=false,busy=false,/** Grows whenever everything on its way has to stop. */turn=0;const gone=new Set<string>();let view:View={on:false},asked='',dialog:ReturnType<typeof createDialog>|undefined,redraw=()=>{};
 const seen=new Map<number,{n:number;text:string}>();
 const screenOf=(t:Item)=>{const text=hooks.screen(t.id).split('\n').slice(-LINES).join('\n'),old=seen.get(t.id);if(old?.text===text)return old;const now={n:(old?.n??0)+1,text};seen.set(t.id,now);return now;};
 function paint(){badge.hidden=!on;const here=view.devices?.filter(d=>d.here).length??0;badge.textContent=here?`Open to ${here} ${here===1?'device':'devices'}`:'Open to your devices';badge.title='Your phone or laptop can reach the AIs of this window. Click to see or stop it.';}
 function closed(why?:string){turn++;on=false;view={on:false};asked='';seen.clear();paint();redraw();if(why)hooks.notice(why,true);}
 async function tick(){
  if(!on||busy)return;busy=true;
  try{
   const ais=hooks.ais(),screens:Record<string,object>={};for(const t of ais){const s=screenOf(t);screens[t.id]={screen:s.n,text:s.text};}
   const project=hooks.project();
   const [tasks,usage]=await Promise.all([phoneTasks(project),phoneUsage(ais)]);
   if(!on)return;
   const next=await call<View>({action:'publish',workspace:project,ais:ais.map(t=>({id:String(t.id),name:t.displayName??t.profile.label,provider:t.profile.command,project:t.profile.work??'',status:t.status,title:t.title.slice(0,120),session:sessionOf(t)})),screens,tasks,usage});
   if(!on)return;if(!next?.on){closed();return;}const before=JSON.stringify([view.asking,view.code,view.devices]);view=next;paint();
   if(view.asking&&view.asking.id!==asked){asked=view.asking.id;if(!dialog)hooks.attention(`${view.asking.name} wants to reach your AIs.`,()=>void show());}
   if(JSON.stringify([view.asking,view.code,view.devices])!==before)redraw();
  }catch(e){hooks.notice(plain(e),true);}finally{busy=false;}
 }
 /** Asked of the backend, which knows what other windows removed, and then of this window at the very moment of typing. */
 const allowed=(device:string)=>{const mine=turn,until=Date.now()+40_000,still=()=>on&&turn===mine&&!gone.has(device)&&Date.now()<until;return{still,wanted:async()=>still()&&(await call<{may?:boolean}>({action:'still',device})).may===true&&still()};};
 async function wish(w:Wish){
  const item=hooks.ais().find(t=>String(t.id)===w.id);if(!on||!item)return{state:'refused',why:'This AI is not open any more.'};
  const {still,wanted}=allowed(w.device);
  if(w.kind==='stop'){
   if(w.session!==sessionOf(item))return{state:'refused',why:'The session changed. Look again.'};
   if(!still()||!(await wanted()))return{state:'refused',why:'This device may only look.'};
   const typed=await hooks.interrupt(item.id,still);
   if(typed!=='typed')return{state:'refused',why:typed==='gone'?'This AI is not open any more.':'This AI is not working now.'};
   const until=Date.now()+4000;
   while(Date.now()<until){
    const now=hooks.ais().find(t=>t.id===item.id);
    if(!now||now.status!=='working')return{state:'stopped'};
    await new Promise(done=>setTimeout(done,200));
   }
   return{state:'asked',why:'Asked to stop. Look at the screen.'};
  }
  if(w.kind==='key'){const why=await hooks.press(item.id,w.key!,()=>screenOf(item).n===w.screen,wanted,still);return why?{state:'refused',why}:{state:'sent'};}
  if(item.status==='ready'&&still())await hooks.before(item);
  const state=await hooks.deliver(item.id,w.text!,wanted,still);
  // The user's own prompt, as if typed here: the AIs may start a new exchange.
  if(state==='sent')hooks.submitted(item.id);return state==='refused'?{state,why:item.status==='waiting'?'This AI asks something. Answer that first.':'This AI is busy, or there is text in its prompt on the PC.'}:{state};
 }
 void listen<{token:number;wish:Wish}>('remote-ask',async e=>{let result:object;try{result=await wish(e.payload.wish);}catch(x){result={state:'refused',why:plain(x)};}void call({action:'answer',token:e.payload.token,result}).catch(()=>{});}).catch(()=>{});
 void listen<string>('remote-closed',e=>closed(e.payload)).catch(()=>{});
 async function stop(){turn++;on=false;paint();try{await call({action:'off'});closed();}catch(e){closed();hooks.notice(plain(e),true);}}
 const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);e.textContent=text;if(name)e.className=name;return e;};
 const push=(text:string,run:()=>unknown,id='',primary=false)=>{const b=node('button',text,`ax-button ax-button-${primary?'primary':'secondary'}`);b.type='button';b.id=id;b.onclick=async()=>{b.disabled=true;try{await run();}catch(e){dialog?.setError(plain(e));}finally{b.disabled=false;}};return b;};
 async function show(){
  if(dialog)return;const body=node('div','','remote');let net:{network:{id:string;name:string;owner:string;host:string};confirmed:boolean}|undefined,trouble='';
  dialog=createDialog({id:'remote-dialog',title:'Your AIs on your phone or laptop',description:'Open this window’s AIs in the browser of your own devices, through your own Tailscale network. Nothing goes over the public internet.',body,actions:[{id:'remote-close',label:'Close',cancel:true}],onClose:()=>{const d=dialog;dialog=undefined;redraw=()=>{};d?.destroy();}});
  redraw=()=>{
   if(!dialog)return;body.replaceChildren();dialog.setError('');
   if(!on){
    if(trouble){body.append(node('p',trouble,'remote-stop'),push('Look again',look,'remote-again'));return;}
    if(!net){body.append(node('p','Looking at Tailscale…'));return;}
    const warn=node('p','Whoever can type to your AIs can run commands on this PC. Only go on if this is your personal network and nobody else has devices in it.','remote-warn'),box=node('dl');
    for(const [k,v] of [['Network',net.network.name],['Signed in as',net.network.owner],['This PC',net.network.host]])box.append(node('dt',k),node('dd',v));
    body.append(box,warn,push(net.confirmed?'Open to my devices':'This is my own network, open it',async()=>{
     const mine=++turn,project=hooks.project();opening=true;
     try{await call({action:'on',network:net!.network.id,workspace:project});}finally{opening=false;}
     // Tailscale took its time. If the user left meanwhile, it closes again before anything is shown.
     if(turn!==mine||hooks.project()!==project){await call({action:'off'});throw Error('The project changed meanwhile, so TX closed it again.');}
     on=true;paint();redraw();await tick();},'remote-start',true));return;
   }
   const where=node('p','On your phone or laptop, with Tailscale on, open:'),link=node('code',view.address??'','remote-address');body.append(where,link);
   if(view.asking){const id=view.asking.id,box=node('div','','remote-ask'),row=node('div','','remote-row');const say=(m:string)=>async()=>{await call({action:'allow',id,may:m});await tick();};row.append(push('May type',say('type'),'remote-type'),push('Look only',say('look'),'remote-look',true),push('No',say('no'),'remote-no'));box.append(node('strong',`${view.asking.name} wants in. Is that you, right now?`),row);body.append(box);}
   else if(view.code)body.append(node('p','Enter this code there within two minutes. It works once.'),node('output',view.code.replace(/(.{4})/,'$1 '),'remote-code'));
   else body.append(push('Add a device',async()=>{await call({action:'code'});await tick();},'remote-add',!view.devices?.length));
   if(view.devices?.length){const list=node('ul','','remote-devices');for(const d of view.devices){const li=node('li'),words=node('span');words.append(node('strong',d.name),node('small',`${d.may==='type'?'May type':'Looks only'} · ${d.here?'here now':'last '+new Date(d.last*1000).toLocaleDateString([],{day:'numeric',month:'short'})}`));li.append(words,push('Remove',async()=>{gone.add(d.id);await call({action:'remove',id:d.id});await tick();}));list.append(li);}body.append(node('h3','Devices'),list);}
   if(view.log?.length){const more=node('details'),log=node('ul','','remote-log');more.append(node('summary','What happened'));for(const l of view.log.slice(0,50))log.append(node('li',`${new Date(l.at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})} ${l.what}${l.device?' · '+l.device:''}`));more.append(log);body.append(more);}
   body.append(push('Stop it now',stop,'remote-stop'));
  };
  const look=async()=>{trouble='';net=undefined;redraw();try{net=await call({action:'network'});}catch(e){trouble=plain(e);}redraw();};
  redraw();dialog.open();if(!on)await look();
 }
 badge.onclick=()=>void show();paint();setInterval(()=>void tick(),1000);
 return {show,on:()=>on,/** Before the project or TX closes. */leave:async()=>{dialog?.close();turn++;if(on||opening)await stop();}};
}

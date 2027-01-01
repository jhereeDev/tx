import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {aiIcon} from './ai-icons';
import {task} from './ai-list';
import {article} from './reader';
import {qrPicture} from './qr';
import type {Item} from './terminals';
import {createDialog} from './ui';
/** The user's other PCs: the AIs that run there, and who may use the ones here. Each PC decides for itself what is allowed
 *  and checks it in Rust, again right before anything is typed. What comes from the other PC is only ever shown. */
type Machine={id:string;name:string};
type Project={id:string;name:string;shared:boolean;/** Shared again after TX starts. */remember:boolean;/** What this PC may do there. */permission?:Grant['permission']};
type Peer=Machine&{address:string;state:'paired'|'unreachable'|'revoked';/** False: TX forgets the connection when it closes. */persistent:boolean;/** How it is reached: the user's own network, or the link of TX over the internet. */road?:'link'|'ownNetwork';connection?:'direct'|'relay'|'unknown'};
type Link={enabled:boolean;state:string;disclosure:string;relays:string[]};
type Grant={project_id:string;permission:'view'|'control';start:boolean};
type Request={ticket:string;machine:Machine;expires_in:number;/** Six, the same on both screens. */digits?:string};
type Overview={machine:Machine;on:boolean;/** Only in a TX that can link PCs over the internet. */link?:Link;address:string|null;network_id:string|null;projects:Project[];/** Which of them this window has open. */current_project_id?:string|null;peers:Peer[];requests:Request[];grants:{peer_id:string;name:string;grants:Grant[]}[]};
type Ai={title?:string;id:string;project_id:string;name:string;provider:string;status:string;screen:number;/** Begins the number of everything that is sent there now, so that the other PC knows how old it is. */request_epoch?:string|number};
type Snapshot=Ai&{text:string;/** The question is longer than what is here. */incomplete?:boolean};
type Said={who:string;text:string;count?:number};
type Chat={rev:string;messages:Said[]};
type Delivery={state:'refused'|'pasted'|'sent'|'uncertain';why?:string};
type Far={projects:Project[];ais:Ai[]};
type Input={token:string;kind:'prompt'|'answer'|'stop';project_id:string;terminal_id:number;text?:string;key?:string;screen?:number;expires_in:number};
/** What this window can do with its own AIs, the same as for the phone. */
export type Bridge={project:()=>string;ais:()=>Item[];screen:(id:number)=>string;deliver:(id:number,text:string,wanted:()=>Promise<boolean>,still:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;before:(item:Item)=>Promise<void>|undefined;submitted:(id:number)=>void;press:(id:number,key:string,same:()=>boolean,wanted:()=>Promise<boolean>,still:()=>boolean)=>Promise<string|undefined>;interrupt:(id:number,still:()=>boolean)=>Promise<'typed'|'idle'|'gone'>;notice:(message:unknown,error?:boolean)=>void;attention:(text:string,run:()=>void)=>void};
type Hooks=Bridge&{name:(path:string)=>string;/** The list of AIs has to be drawn again. */changed:()=>void};
type Page={at:'list'}|{at:'open'}|{at:'join'}|{at:'session';peer:string;ai:string};
class Refused extends Error{constructor(readonly code:string,message:string){super(message);}}
/** Everything that crosses into Rust. */
async function call<T>(action:string,more:object={}):Promise<T>{
 const got=await invoke<{ok:true;value:T}|{ok:false;error:{code:string;message:string}}|null>('machines',{given:{action,...more}});
 if(!got)throw new Refused('unsupported','This version of TX cannot connect machines.');if(!got.ok)throw new Refused(got.error.code,got.error.message);return got.value;
}
const WORDS:Record<string,string>={starting:'Starting',working:'Working',waiting:'Needs you',ready:'Ready',unknown:'Open',exited:'Stopped'};
/** With these the other PC surely typed nothing. With every other error nobody knows. */
const NOT_TYPED=new Set(['invalid_request','unsupported','not_shared','not_paired','denied','expired','restarted','stale_screen','busy','host_busy','network_changed']);
const KEYS:[string,string,string?][]=[['1','1'],['2','2'],['3','3'],['4','4'],['5','5'],['6','6'],['7','7'],['8','8'],['9','9'],['y','y'],['n','n'],['↑','up','Up arrow'],['↓','down','Down arrow'],['Enter','enter'],['Esc','esc']];
const LINES=200,LONGEST=32*1024,/** Longer text was cut already by the terminal's own snapshot. */SNAPSHOT=23_000;
const short=(text:string,most:number)=>{let s=text.replace(/\p{Cc}/gu,' ').trim();while(bytes(s)>most)s=[...s].slice(0,-1).join('');return s;};
/** 123 456, or nothing when that is not what came. */
const digits=(d:unknown)=>typeof d==='string'&&/^\d{6}$/.test(d)?`${d.slice(0,3)} ${d.slice(3)}`:'';
const bytes=(text:string)=>new TextEncoder().encode(text).length;
const plain=(e:unknown)=>String(e instanceof Error?e.message:e).replace(/^Error: /,'');
const unique=()=>{const h=[...crypto.getRandomValues(new Uint8Array(16))].map((b,i)=>(i===6?b&15|64:i===8?b&63|128:b).toString(16).padStart(2,'0')).join('');return`${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
function clock(at:number){const d=new Date(at),time=d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});return d.toDateString()===new Date().toDateString()?time:`${d.toLocaleDateString([],{day:'numeric',month:'short'})}, ${time}`;}
function bubble(m:Said,failed:(e:unknown)=>void){
 const who=['you','ai','other','steps'].includes(m.who)?m.who:'ai',box=node('div','',`far-said by-${who}`),many=Number.isSafeInteger(m.count)?m.count!:0;
 if(who==='steps'){box.append(node('span',many===1?'1 step':`${many} steps`),node('small',m.text));return box;}
 if(who==='other'){const more=node('details');more.append(node('summary','Message from another AI'),node('p',m.text.replace(/^\[TX\]\s*/,'')));box.append(more);return box;}
 if(many)box.append(node('small',many===1?'1 picture':`${many} pictures`));
 if(who==='you'){if(m.text)box.append(node('p',m.text));}else box.append(article(m.text,failed,true));
 return box;
}

/** In which project folders the AIs of another PC are shown. Nowhere until the user chose it, so work and personal stay apart. */
const SHOWN='ax.machines.shown.v1';
function choices():Record<string,string[]>{try{const v=JSON.parse(localStorage.getItem(SHOWN)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).filter((x):x is [string,string[]]=>Array.isArray(x[1])&&x[1].every(i=>typeof i==='string'))):{};}catch{return{};}}
function choose(folder:string,peer:string,on:boolean){if(!folder)return;const all=choices(),rest=(all[folder]??[]).filter(p=>p!==peer);all[folder]=on?[...rest,peer]:rest;if(!all[folder].length)delete all[folder];localStorage.setItem(SHOWN,JSON.stringify(all));}
function unchoose(peer:string){for(const folder of Object.keys(choices()))choose(folder,peer,false);}

/** Kept while the list is drawn again, so that the picture does not close under the camera. */
let phoneOpen=false;
export function createMachines(badge:HTMLButtonElement,hooks:Hooks){
 let view:Overview|undefined,page:Page={at:'list'},dialog:ReturnType<typeof createDialog>|undefined,body=node('div','','machines'),live:{paint:()=>void;tick:()=>void}|undefined;
 let trouble='',drawn='',/** What the user is asked to confirm. */sure='',/** Chosen by the user instead of the link. */tailscale=false,/** The new name of this PC while it is typed. */naming:string|undefined,code:{code:string;address:string;until:number;/** One long text to copy, with everything in it. */whole:boolean}|undefined,joining:{ticket:string;host:string;digits:string;/** Where the user asked. Its AIs are shown there at once. */folder:string}|undefined,joined='',/** Grows with every page, so that a late answer never lands on another one. */turn=0;
 const far=new Map<string,Far>(),/** When a machine last answered. */seen=new Map<string,number>(),lost=new Map<string,string>(),asking=new Set<string>(),told=new Set<string>(),choice=new Map<string,string>(),drafts=new Map<string,string>(),notes=new Map<string,string>();
 /** Sent, and nobody knows yet whether it arrived. Asking again uses the same number, so nothing is typed twice. */
 const open=new Map<string,{run:()=>Promise<Delivery>;prompt?:string;why:string;/** Asked before. An error now says nothing about that time. */tried?:boolean;/** The other PC does not remember it any more, so asking again is over. */old?:boolean}>(),busy=new Set<string>();

 // --- What this PC lets others do ---
 let epoch=0,publishing=false;const gone=new Set<string>(),screens=new Map<number,{n:number;text:string;cut:boolean}>();
 /** The end of a terminal. Older lines may be missing; `cut` says that something of what is on its screen now is. */
 const screenOf=(t:Item)=>{
  const whole=hooks.screen(t.id),lines=whole.split('\n').slice(-LINES);while(lines.length>1&&bytes(lines.join('\n'))>LONGEST)lines.shift();
  let text=lines.join('\n');while(bytes(text)>LONGEST)text=text.slice(Math.ceil(text.length/8));
  const cut=(text.length<whole.length||whole.length>=SNAPSHOT)&&lines.length<=(t.term?.rows??LINES),old=screens.get(t.id);if(old?.text===text&&old.cut===cut)return old;const now={n:(old?.n??0)+1,text,cut};screens.set(t.id,now);return now;
 };
 const own=()=>{const p=hooks.project();if(!view||!p)return;if(view.current_project_id!==undefined)return view.projects.find(x=>x.id===view!.current_project_id);const same=view.projects.filter(x=>x.name===hooks.name(p));return same.length===1?same[0]:undefined;};
 async function publish(){
  const project=own();if(!view?.on||!project?.shared||publishing)return;publishing=true;const mine=epoch;
  try{
   const got=await call<{on:boolean}>('publish',{project_id:project.id,ais:hooks.ais().map(t=>{const s=screenOf(t);return{terminal_id:t.id,name:short(t.displayName??t.profile.label,120)||'AI',title:[...task(t.title,t.profile.label).replace(/\p{Cc}/gu,' ').trim()].slice(0,80).join(''),provider:t.profile.command,status:t.status,screen:s.n,text:s.text,incomplete:s.cut};})});
   if(mine===epoch&&!got.on)void read();
  }catch(e){if(mine===epoch){trouble=plain(e);void read();}}finally{publishing=false;}
 }
 async function typed(w:Input):Promise<Delivery>{
  const mine=epoch,until=Date.now()+Math.min(w.expires_in,40)*1000,item=hooks.ais().find(t=>t.id===w.terminal_id);
  if(!item||own()?.id!==w.project_id)return{state:'refused',why:'This AI is not open any more.'};
  const still=()=>mine===epoch&&!!view?.on&&!gone.has(w.token)&&Date.now()<until,wanted=async()=>still()&&(await call<{may:boolean}>('still',{token:w.token})).may===true&&still();
  if(w.kind==='stop'){
   if(item.status!=='working')return{state:'refused',why:'This AI is not working now.'};
   if(!await wanted())return{state:'refused',why:'This Stop request is no longer allowed.'};
   const result=await hooks.interrupt(item.id,still);
   return result==='typed'?{state:'sent'}:{state:'refused',why:result==='gone'?'This AI is not open any more.':'This AI is no longer working, or this Stop request expired.'};
  }
  if(w.kind==='answer'){const why=await hooks.press(item.id,w.key??'',()=>{const s=screenOf(item);return s.n===w.screen&&!s.cut;},wanted,still);return why?{state:'refused',why}:{state:'sent'};}
  if(item.status==='ready'&&still())await hooks.before(item);
  const state=await hooks.deliver(item.id,w.text??'',wanted,still);if(state==='sent')hooks.submitted(item.id);
  return state==='refused'?{state,why:item.status==='waiting'?'This AI asks something. Answer that first.':'This AI is busy, or there is text in its prompt on that PC.'}:{state};
 }
 void listen<Input>('machines-input',async e=>{
  const w=e.payload,unclear:Delivery={state:'uncertain',why:'The other PC took too long. Look at the AI first.'};let got:Delivery,timer=0;
  try{got=await Promise.race([typed(w),new Promise<Delivery>(done=>{timer=window.setTimeout(()=>{gone.add(w.token);done(unclear);},Math.min(w.expires_in,40)*1000);})]);}catch(x){got={state:'uncertain',why:plain(x)};}
  clearTimeout(timer);gone.delete(w.token);void call('complete',{token:w.token,...got}).catch(()=>{});
 }).catch(()=>{});
 void listen<{tokens:string[]}>('machines-cancel',e=>{for(const t of e.payload.tokens)gone.add(t);}).catch(()=>{});
 let again=false;void listen('machines-changed',()=>{again=true;}).catch(()=>{});

 // --- Reading ---
 let reading=false;
 function take(next:Overview){
  view=next;for(const id of [...far.keys()])if(!next.peers.some(p=>p.id===id)){far.delete(id);seen.delete(id);lost.delete(id);}
  if(!next.on||code&&(Date.now()>code.until||next.requests.length))code=undefined;
  const n=next.grants.length;badge.hidden=!next.on;badge.textContent=n?`Open to ${n} ${n===1?'machine':'machines'}`:'Open to your machines';badge.title='Your other PCs can reach what you share on this PC. Click to see or stop it.';
  for(const r of next.requests)if(!told.has(r.ticket)){told.add(r.ticket);if(!dialog)hooks.attention(`${r.machine.name} wants to use the AIs on this PC.`,()=>show());}
  hooks.changed();draw();
 }
 async function read(){
  if(reading)return;reading=true;const mine=epoch;again=false;
  try{const next=await call<Overview>('view');if(mine===epoch){trouble='';take(next);}}catch(e){if(mine===epoch){if(e instanceof Refused&&e.code==='unsupported'&&!dialog)return;trouble=plain(e);draw();}}finally{reading=false;}
 }
 const act=async(action:string,more:object={})=>{const mine=++epoch;reading=false;const next=await call<Overview>(action,more);if(mine===epoch){trouble='';take(next);}};
 async function look(peer:Peer){
  if(asking.has(peer.id)||peer.state==='revoked'||!shown(peer.id))return;asking.add(peer.id);
  try{const got=await call<Far>('list',{peer_id:peer.id});if(!view?.peers.some(p=>p.id===peer.id)||!shown(peer.id))return;far.set(peer.id,{projects:got.projects,ais:got.ais});seen.set(peer.id,Date.now());lost.delete(peer.id);}
  catch(e){lost.set(peer.id,e instanceof Refused&&e.code!=='unreachable'&&e.code!=='timeout'?plain(e):'');}finally{asking.delete(peer.id);}
  hooks.changed();draw();
 }
 const shown=(id:string)=>{const p=hooks.project();return!!p&&!!choices()[p]?.includes(id);};
 const here=(p:Peer)=>p.state!=='revoked'&&far.has(p.id)&&!lost.has(p.id);
 function reach(p:Peer){
  if(p.state==='revoked')return`${p.name} removed this PC. Connect again to use it.`;
  if(!shown(p.id))return'Its AIs are not shown in this window.';if(here(p))return'Connected';const why=lost.get(p.id);if(why)return why;if(!lost.has(p.id))return'Connecting…';
  return seen.has(p.id)?`Not reachable since ${clock(seen.get(p.id)!)}. Its AIs may still be working.`:'Not reachable. Its AIs may still be working.';
 }

 // --- Pages ---
 const button=(text:string,run:()=>unknown,id='',kind:'primary'|'secondary'|'danger'='secondary')=>{
  const b=node('button',text,`ax-button ax-button-${kind}`);b.type='button';if(id)b.id=id;
  b.onclick=async()=>{if(b.disabled)return;b.disabled=true;dialog?.setError('');try{await run();}catch(e){dialog?.setError(plain(e));}finally{b.disabled=false;}};return b;
 };
 const row=(...parts:Node[])=>{const r=node('div','','machines-row');r.append(...parts);return r;};
 const go=(next:Page)=>{turn++;page=next;if(next.at!=='open')tailscale=false;drawn='';sure='';naming=undefined;dialog?.setError('');draw();};
 const back=()=>{const b=button('‹ All machines',()=>go({at:'list'}));b.classList.add('machines-back');return b;};
 const ask=(id:string,text:string,yes:string,run:()=>Promise<void>)=>{const box=node('div','','machines-sure');box.append(node('p',text),row(button(yes,async()=>{await run();sure='';drawn='';draw();},`${id}-yes`,'danger'),button('Keep it',()=>{sure='';draw();},`${id}-no`)));return box;};

 function list(){
  const v=view!;
  for(const r of v.requests)body.append(wants(r));
  for(const p of v.peers){
   const box=node('section','','machine'),head=node('div','','machine-head'),text=node('div','','machine-words'),on=shown(p.id),got=on?far.get(p.id):undefined,id=`forget-${p.id}`;box.dataset.state=p.state==='revoked'?'away':!on?'':here(p)?'here':lost.has(p.id)?'away':'';
   text.append(node('strong',p.name),node('small',reach(p)));head.append(text,button('Remove…',()=>{sure=id;draw();document.getElementById(`${id}-no`)?.focus();},id));box.append(head);
   if(sure===id)box.append(ask(id,`This PC forgets ${p.name}. Its AIs go on. To take away the access as well, remove this PC in TX on ${p.name}.`,'Remove',async()=>{await act('forget',{peer_id:p.id});unchoose(p.id);}));
   if(hooks.project()&&p.state!=='revoked')box.append(check('Show this PC’s AIs in this window',on,`machines-show-${p.id}`,async on=>{choose(hooks.project(),p.id,on);if(on)void look(p);else{far.delete(p.id);lost.delete(p.id);}hooks.changed();drawn='';draw();}));
   for(const project of got?.projects??[]){const ais=got!.ais.filter(a=>a.project_id===project.id);box.append(node('h4',project.name));if(!ais.length)box.append(node('p','No AI is open there.','machines-note'));for(const a of ais)box.append(farRow(p,a));}
   if(got&&!got.projects.length)box.append(node('p',`Nothing is shared with this PC now. Share a project in TX on ${p.name}.`,'machines-note'));
   if(p.road==='link'&&p.state!=='revoked'&&v.link&&!v.link.enabled)box.append(node('p',v.link.disclosure,'machines-note'),row(button('Connect again',async()=>{await act('link_on');if(shown(p.id))void look(p);},`link-again-${p.id}`,'primary')));
   if(!p.persistent)box.append(node('p','TX forgets this connection when it closes.','machines-note'));body.append(box);
  }
  if(!v.peers.length)body.append(node('p',v.link?'You can use the AIs of another PC from here. TX has to run on both, and both need internet.':'You can use the AIs of another PC from here. TX has to run on both, in your own Tailscale network.','machines-note'));
  body.append(row(button('Use the AIs of another PC…',()=>go({at:'join'}),'machines-join',v.peers.length||v.requests.length?'secondary':'primary')),ownBox(v));
 }
 function farRow(p:Peer,a:Ai){
  const b=node('button','','ai-row machines-ai'),mark=node('i','','ai-mark'),text=node('span'),on=here(p);b.type='button';b.id=`far-${p.id}-${a.id}`;b.dataset.status=on?a.status:'away';
  mark.dataset.kind=a.provider;mark.append(aiIcon(a.provider)??a.provider[0]?.toUpperCase()??'');mark.setAttribute('aria-hidden','true');text.append(node('strong',a.name,'pane-label'));b.append(mark,text,node('em',on?WORDS[a.status]??'Open':'May still work'));b.onclick=()=>go({at:'session',peer:p.id,ai:a.id});return b;
 }
 /** This PC: closed, or what is shared and with whom. */
 function ownBox(v:Overview){
  const box=node('section','','machine'),head=node('div','','machine-head'),text=node('div','','machine-words'),path=hooks.project(),mine=own();box.id='machines-own';
  text.append(node('strong',`This PC${v.machine.name?` · ${v.machine.name}`:''}`),node('small',v.on?v.projects.some(p=>p.shared)?'Your other machines can use what you share below.':'Connected. Nothing of this PC is shared.':'No other machine can use its AIs.'));
  head.append(text,v.on?button('Stop sharing',()=>act('host_off'),'machines-off'):button('Let another PC use its AIs…',()=>go({at:'open'}),'machines-on'));box.append(head);
  if(naming!==undefined){
   const form=node('form','','machines-form'),l=node('label','Name of this PC, as your other machines see it'),i=node('input');i.id='machines-name';i.maxLength=60;i.autocomplete='off';i.spellcheck=false;i.value=naming;i.oninput=()=>{naming=i.value;};l.append(i);
   const save=button('Save',async()=>{const name=short(naming??'',120);if(!name)throw Error('Enter a name.');await act('rename',{name});naming=undefined;draw();},'machines-name-save','primary');
   form.onsubmit=e=>{e.preventDefault();save.click();};form.append(l,row(save,button('Cancel',()=>{naming=undefined;draw();},'machines-name-no')));box.append(form);
  }else{const change=button('Change name…',()=>{naming=v.machine.name;draw();document.querySelector<HTMLInputElement>('#machines-name')?.select();},'machines-rename');change.classList.add('machines-back');text.append(change);}
  if(!v.on)return box;
  const others=v.projects.filter(p=>p.shared&&p.id!==mine?.id);
  if(path){
   const name=hooks.name(path),share=(shared:boolean,remember:boolean)=>act('project',{project:path,name,shared,remember});box.append(check(`Share the AIs of ${name}`,!!mine?.shared,'machines-share',on=>share(on,on&&!!mine?.remember)));
   if(mine?.shared)box.append(check('Share it again after TX restarts',mine.remember,'machines-remember',on=>share(true,on)));
  }else box.append(node('p','Open a project to share its AIs.','machines-note'));
  if(others.length)box.append(node('p',`Also shared: ${others.map(p=>p.name).join(', ')}.`,'machines-note'));
  for(const g of v.grants){
   const line=node('div','','machine-head'),words=node('div','','machine-words'),id=`revoke-${g.peer_id}`;words.append(node('strong',g.name));
   for(const x of g.grants)words.append(node('small',`${v.projects.find(p=>p.id===x.project_id)?.name??'A project'}: ${x.permission==='control'?'may type':'looks only'}`));
   line.append(words,button('Remove…',()=>{sure=id;draw();document.getElementById(`${id}-no`)?.focus();},id));box.append(line);
   if(sure===id)box.append(ask(id,`${g.name} can no longer see or use anything on this PC. AIs that are working here go on.`,'Remove',async()=>act('revoke',{peer_id:g.peer_id})));
  }
  if(code?.whole){const text=code.code;const picture=node('div','','machines-qr');picture.append(qrPicture(text,'Code to scan with TX on your phone'));const phone=document.createElement('details');phone.className='machines-phone';phone.open=phoneOpen;phone.ontoggle=()=>{phoneOpen=phone.open;};phone.append(node('summary','TX on a phone (test version)'),node('p','Only for people who already have the TX phone app. It is not in the app stores yet. Open it and scan this picture. It works once, for two minutes.'),picture);box.append(node('p','On another PC: copy the code and send it to yourself, for example in a chat or an email. There, open Your machines, choose “Use the AIs of another PC” and paste it.'),node('output',text,'machines-address'),row(button('Copy the code',async()=>{await navigator.clipboard.writeText(text);hooks.notice('Copied. Paste it in TX on the other PC within two minutes.');},'machines-copy','primary')),phone);}
  else if(code)box.append(node('p','On the other PC, open Your machines, choose “Use the AIs of another PC” and enter both. The code works once, for two minutes.'),node('code',code.address,'machines-address'),node('output',code.code.replace(/(.{4})(?=.)/g,'$1 '),'machines-code'));
  else{const add=button('Connect a device…',async()=>{const mine=epoch,whole=!!v.link?.enabled,got=await call<{code:string;expires_in:number;address:string}>(whole?'link_code':'pair_code');if(mine!==epoch)return;code={code:got.code,address:got.address,until:Date.now()+got.expires_in*1000,whole};draw();},'machines-code-new');box.append(row(add));}
  return box;
 }
 function check(text:string,on:boolean,id:string,run:(on:boolean)=>Promise<void>){
  const label=node('label','','machines-check'),box=node('input');box.type='checkbox';box.checked=on;box.id=id;label.append(box,text);
  box.onchange=async()=>{box.disabled=true;dialog?.setError('');try{await run(box.checked);}catch(e){box.checked=on;dialog?.setError(plain(e));}finally{box.disabled=false;}};return label;
 }
 /** Another machine asks to come in. The user says for each project what it may do. */
 function wants(r:Request){
  const box=node('section','','machines-sure machines-wants'),shared=view!.projects.filter(p=>p.shared),picks:[Project,HTMLSelectElement][]=[],warn=node('p','An AI that works without asking can change and delete files here. Whoever may type to it can make it do that.','machines-warn');
  box.append(node('h3',`${r.machine.name} wants to use the AIs on this PC`));
  const same=digits(r.digits);if(same)box.append(node('p',`Look at ${r.machine.name}. Does it show the same six digits? If not, choose No.`),node('output',same,'machines-code'));
  // Without them nobody can tell whose request this is.
  else box.append(node('p','The six digits to compare are missing. Choose No and connect again with a new code.','machines-warn'));
  const yes=button('Let it in',()=>act('pair_decide',{ticket:r.ticket,allow:true,grants:picks.filter(([,s])=>s.value).map(([p,s])=>({project_id:p.id,permission:s.value,start:false}))}),'machines-allow','primary');
  const sum=()=>{yes.disabled=!same||!picks.some(([,s])=>s.value);warn.hidden=!picks.some(([,s])=>s.value==='control');};
  for(const p of shared){const key=`${r.ticket} ${p.id}`,label=node('label','','machines-pick'),pick=node('select');pick.id=`pick-${p.id}`;for(const [text,value] of [['Not this project',''],['Look only','view'],['May type','control']])pick.add(new Option(text,value));pick.value=choice.get(key)??(shared.length===1?'view':'');pick.onchange=()=>{choice.set(key,pick.value);sum();};label.append(node('strong',p.name),pick);box.append(label);picks.push([p,pick]);}
  if(!shared.length)box.append(node('p','Share a project below first.','machines-warn'));
  box.append(warn,row(yes,button('No',()=>act('pair_decide',{ticket:r.ticket,allow:false,grants:[]}),'machines-deny')));sum();return box;
 }
 function openPage(){
  const link=view?.link;if(link&&!tailscale){const mine=turn;body.append(back(),node('p','Your PCs find each other over the internet. You need no other program and no account.'),node('p',link.disclosure,'machines-note'),node('p','Nothing is shared yet. You choose that next.','machines-note'),row(button('Turn on and go on',async()=>{await act('link_on');if(mine===turn)go({at:'list'});},'machines-link-yes','primary'),button('Use my own Tailscale network instead',()=>{tailscale=true;go({at:'open'});},'machines-own-network')));return;}
  const mine=turn;body.append(back(),node('p','Looking at Tailscale…','machines-note'));
  call<{id:string;name:string;owner:string;host:string}>('network').then(net=>{
   if(mine!==turn)return;const facts=node('dl');for(const [k,v] of [['Network',net.name],['Signed in as',net.owner],['This PC',net.host]])facts.append(node('dt',k),node('dd',v));
   body.replaceChildren(back(),facts,node('p','Only go on if this is your personal network and nobody else has devices in it. Nothing is shared yet. You choose that next.','machines-warn'),row(button('This is my own network, go on',async()=>{await act('host_on',{network_id:net.id});if(mine===turn)go({at:'list'});},'machines-on-yes','primary')));
  },e=>{if(mine===turn)body.replaceChildren(back(),node('p',plain(e),'machines-warn'),row(button('Look again',()=>go({at:'open'}),'machines-again')));});
 }
 type Asked={ticket:string;host:Machine;digits?:string};
 // Its own words are about requests and permissions. Here only the code can be meant.
 const wrong=(e:unknown):never=>{throw e instanceof Refused&&['denied','expired'].includes(e.code)?Error('This code is wrong, used or too old. Get a new one on the other PC.'):e;};
 function started(got:Asked,mine:number,folder:string){
  if(mine!==turn)return;
  // Without them nobody can tell whether this is really the other PC.
  if(!digits(got.digits))throw Error('The other PC did not send the six digits to compare, so TX stopped here. Update TX on both PCs, then use a new code.');
  drafts.delete('machines-code-in');drafts.delete('machines-address-in');joined='';joining={ticket:got.ticket,host:got.host.name,digits:digits(got.digits),folder};draw();
 }
 function joinPage(){
  body.append(back());
  if(joining){body.append(node('p',`Now go to ${joining.host} and choose there what this PC may do.`));if(joining.digits)body.append(node('p','Both PCs have to show the same six digits:'),node('output',joining.digits,'machines-code'));body.append(node('p','Waiting…','machines-note'),row(button('Stop waiting',()=>{joining=undefined;draw();},'machines-stop')));return;}
  if(joined)body.append(node('p',joined,'machines-warn'));
  body.append(node('p','On the other PC, open Your machines in TX. Choose “Let another PC use its AIs”, share a project, then “Connect a device”. '+(view?.link?'It shows a code to copy.':'It shows an address and a code.')));
  const form=node('form','','machines-form'),field=(name:string,id:string,value='')=>{const l=node('label',name),i=node('input');i.id=id;i.autocomplete='off';i.spellcheck=false;i.value=drafts.get(id)??value;i.oninput=()=>drafts.set(id,i.value);l.append(i);form.append(l);return i;};
  const link=view?.link,first=link?field('Code','machines-code-in'):undefined,address=field(link?'Address, only in your own Tailscale network':'Address','machines-address-in'),key=first??field('Code','machines-code-in'),connect=button('Connect',async()=>{
   if(link&&key.value.trim().startsWith('txlink1:')){
    const mine=turn,folder=hooks.project(),whole=key.value.replace(/\s/g,'');if(!view?.link?.enabled){await act('link_on');if(mine!==turn)return;}
    return started(await call<Asked>('link_pair',{code:whole,name:view?.machine.name||'TX'}).catch(wrong),mine,folder);
   }
   const mine=turn,folder=hooks.project(),secret=key.value.replace(/[\s-]/g,'').toUpperCase();if(!address.value.trim()||!/^[A-Z0-9]{8,32}$/.test(secret))throw Error(link?'Paste the whole code from the other PC.':'Enter the address and the whole code.');
   started(await call<Asked>('pair_request',{address:address.value.trim(),code:secret,name:view?.machine.name||'TX'}).catch(wrong),mine,folder);},'machines-connect','primary');
  form.onsubmit=e=>{e.preventDefault();connect.click();};if(link&&!link.enabled)form.append(node('p',link.disclosure,'machines-note'));if(view?.machine.name)form.append(node('p',`The other PC sees this one as ${view.machine.name}.`,'machines-note'));form.append(row(connect));body.append(form);
 }
 let polling=false;
 async function poll(){
  if(!joining||polling)return;polling=true;const mine=joining;
  try{
   const got=await call<{state:'pending'|'paired'|'denied';peer?:Peer}>('pair_poll',{ticket:mine.ticket});if(joining!==mine||got.state==='pending')return;joining=undefined;
   if(got.state==='denied'){joined=`${mine.host} said no. Get a new code to try again.`;draw();return;}if(got.peer)choose(mine.folder,got.peer.id,true);await read();if(got.peer)void look(got.peer);if(dialog&&page.at==='join')go({at:'list'});
  }catch(e){if(joining!==mine||e instanceof Refused&&['unreachable','timeout','busy'].includes(e.code))return;joining=undefined;joined=plain(e);draw();}finally{polling=false;}
 }

 function sessionPage(peer:Peer,first:Ai){
  const mine=turn,key=`${peer.id} ${first.id}`,ids={peer_id:peer.id,session_id:first.id};let snap:Snapshot|undefined,chat:Chat|null|undefined,raw=false,follow=true,stopped='',said:string[]=[],asks=false,nextChat=0,readingChat=false,readingSnap=false,round=0;
  const head=node('div','','far-head'),title=node('div','','machine-words'),place=node('small'),state=node('span','','far-state'),away=node('p','','machines-warn'),talk=node('div','','far-chat'),screen=node('pre','Loading…','far-screen'),question=node('pre','','far-question'),keys=node('div','','far-keys'),form=node('form','','far-form'),text=node('textarea'),send=node('button','Send','ax-button ax-button-primary'),look=node('p','You may only look here.','machines-note'),doubt=node('div','','machines-sure'),why=node('p'),note=node('p','','far-note');
  const swap=button('Screen',()=>{raw=!raw;follow=true;paint();},'far-swap'),repeat=button('Ask again',()=>write(),'far-again','primary'),looked=button('I looked, go on',()=>{open.delete(key);paint();text.focus();},'far-looked');
  const stop=button('Stop',()=>{const request_id=number();begin(()=>call('stop',{...ids,request_id}));},'far-stop');
  title.append(node('strong',first.name,'pane-label'),place);head.append(back(),title,state,swap,stop);talk.tabIndex=screen.tabIndex=question.tabIndex=0;question.setAttribute('aria-label','What the AI asks');for(const e of [note,away])e.setAttribute('role','status');
  text.id='far-prompt';text.rows=2;text.setAttribute('aria-label',`Prompt for ${first.name} on ${peer.name}`);text.placeholder=`Ask ${first.name} on ${peer.name}…`;text.value=drafts.get(key)??'';send.type='submit';send.id='far-send';form.append(text,send);doubt.append(why,row(repeat,looked));
  /** One action of the user has one number, also when it is asked again. */
  async function write(){
   const w=open.get(key);if(!w||busy.has(key))return;busy.add(key);notes.delete(key);round++;paint();let got:Delivery;
   try{got=await w.run();}catch(e){if(w.tried&&e instanceof Refused&&['expired','restarted'].includes(e.code))w.old=true;got=e instanceof Refused&&!w.tried&&NOT_TYPED.has(e.code)?{state:'refused',why:plain(e)}:{state:'uncertain',why:e instanceof Refused&&e.code==='unreachable'?`${peer.name} did not answer.`:plain(e)};}
   busy.delete(key);
   w.tried=true;if(got.state==='uncertain')w.why=got.why??'';
   else{open.delete(key);if(w.prompt!==undefined&&got.state!=='refused'&&drafts.get(key)===w.prompt)drafts.delete(key);notes.set(key,got.state==='sent'?`Sent to ${peer.name}.`:got.state==='pasted'?`It is in the prompt on ${peer.name}, but not sent. Press Enter there.`:got.why||`${peer.name} refused it.`);}
   if(mine!==turn){if(live)live.paint();return;}if(w.prompt!==undefined)text.value=drafts.get(key)??'';snap=undefined;nextChat=0;paint();tick();
  }
  const number=()=>`${snap?.request_epoch??''}:${unique()}`;
  const begin=(run:()=>Promise<Delivery>,prompt?:string)=>{if(open.has(key)||busy.has(key)||!snap)return;if(snap.request_epoch===undefined){notes.set(key,`TX on ${peer.name} is another version. Update both.`);paint();return;}open.set(key,{run,prompt,why:''});void write();};
  for(const [name,value,spoken] of KEYS){const b=node('button',name,'ax-button ax-button-secondary');b.type='button';b.dataset.key=value;if(spoken)b.setAttribute('aria-label',spoken);b.onclick=()=>{const at=snap?.screen,request_id=number();begin(()=>call('answer',{...ids,request_id,screen:at,key:value}));};keys.append(b);}
  text.oninput=()=>{drafts.set(key,text.value);paint();};text.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit();}};
  form.onsubmit=e=>{e.preventDefault();const words=text.value,request_id=number();if(send.disabled||!words.trim())return;if(bytes(words)>LONGEST){notes.set(key,'This prompt is too long. Shorten it first.');paint();return;}begin(()=>call('prompt',{...ids,request_id,text:words}),words);};
  const pane=()=>talk.hidden?screen:talk;for(const p of [talk,screen])p.onscroll=()=>{if(!p.hidden)follow=p.scrollHeight-p.clientHeight-p.scrollTop<24;};
  function paint(){
   const p=view?.peers.find(p=>p.id===peer.id),got=far.get(peer.id),ai=got?.ais.find(a=>a.id===first.id),on=!!p&&here(p)&&!!ai&&!stopped,status=snap?.status??ai?.status??'unknown',chatting=!!chat&&!raw,doubtful=open.has(key)&&!busy.has(key),looks=got?.projects.find(x=>x.id===first.project_id)?.permission==='view',locked=busy.has(key)||open.has(key)||!snap||!on;if(snap)asks=status==='waiting';
   place.textContent=[`on ${peer.name}`,got?.projects.find(x=>x.id===first.project_id)?.name].filter(Boolean).join(' · ');state.textContent=on?WORDS[status]??'Open':here(p??peer)?'Closed':'Not reachable';state.dataset.status=on?status:'away';
   away.textContent=!p?`${peer.name} is not connected any more.`:!here(p)?reach(p):!ai?'This AI is not open any more.':stopped;away.hidden=!away.textContent;
   stop.hidden=status!=='working'||looks;stop.disabled=locked;
   swap.hidden=!chat;swap.textContent=raw?'Chat':'Screen';talk.hidden=!chatting;screen.hidden=chatting||chat===undefined&&!snap;
   if(snap){if(screen.textContent!==snap.text)screen.textContent=snap.text;const q=asks?snap.text.trim():'';if(question.textContent!==q){question.textContent=q;question.scrollTop=question.scrollHeight;}}
   question.hidden=!asks||!chatting||!question.textContent;keys.hidden=!asks||looks;for(const b of keys.querySelectorAll('button'))b.disabled=locked||!!snap?.incomplete;
   form.hidden=asks||looks;look.hidden=!looks;send.disabled=locked||status==='exited'||!text.value.trim();text.readOnly=busy.has(key);doubt.hidden=!doubtful;const w=open.get(key);why.textContent=doubtful?w!.old||!ai&&w!.tried?`${peer.name} cannot say any more whether this arrived. Look at what ${first.name} did. If it is not there, send it again.`:`Nobody knows whether this arrived. ${w!.why} Look at what ${first.name} is doing. “Ask again” never types it twice.`.replace(/\s+/g,' '):'';repeat.disabled=!on;repeat.hidden=!!w?.old||!ai;
   note.textContent=busy.has(key)?'Sending…':asks&&snap?.incomplete?`This question is too long to show here. Answer it on ${peer.name}.`:notes.get(key)??'';
   if(follow)pane().scrollTop=pane().scrollHeight;
  }
  function drawChat(messages:Said[]){const next=messages.map(m=>JSON.stringify(m));let same=0;while(same<said.length&&said[same]===next[same])same++;while(talk.children.length>same)talk.lastElementChild!.remove();for(const m of messages.slice(same))talk.append(bubble(m,e=>hooks.notice(e,true)));said=next;if(!next.length)talk.append(node('p','Nothing said yet.','machines-note'));}
  async function readChat(){
   if(readingChat||chat===null||Date.now()<nextChat)return;readingChat=true;nextChat=Date.now()+2000;
   try{const got=await call<Chat|null>('chat',{...ids,seen:chat?.rev??''});if(mine!==turn)return;if(!got)chat=null;else if(!chat||got.rev!==chat.rev){if(!Array.isArray(got.messages)||got.messages.some(m=>typeof m?.text!=='string'))throw Error('Unknown chat');chat=got;drawChat(got.messages);}}
   // Never in the way: without the conversation there is still its screen.
   catch(e){if(mine===turn&&chat===undefined&&!(e instanceof Refused&&['unreachable','timeout','busy'].includes(e.code)))chat=null;}finally{readingChat=false;}
   if(mine===turn)paint();
  }
  async function readSnap(){
   if(readingSnap||busy.has(key))return;readingSnap=true;const at=round;
   try{const got=await call<Snapshot>('session',ids);if(mine!==turn||at!==round)return;if(got.id!==first.id||!Number.isSafeInteger(got.screen)||typeof got.text!=='string')throw Error(`${peer.name} gave an answer TX does not understand.`);snap=got;stopped='';seen.set(peer.id,Date.now());}
   catch(e){if(mine!==turn)return;snap=undefined;if(e instanceof Refused&&['unreachable','timeout'].includes(e.code))lost.set(peer.id,'');else stopped=plain(e);}finally{readingSnap=false;}
   if(mine===turn)paint();
  }
  function tick(){const p=view?.peers.find(p=>p.id===peer.id);if(mine!==turn||document.hidden||!p||!here(p))return;void readSnap();void readChat();}
  body.append(head,away,talk,screen,question,keys,form,look,doubt,note);live={paint,tick};paint();tick();
 }

 function draw(){
  if(!dialog)return;const p=page;
  if(p.at==='session'&&live){live.paint();return;}
  if(p.at==='open'&&drawn)return;
  const now=JSON.stringify([p,trouble,sure,naming!==undefined,p.at==='join'?[joining,joined]:[{...view,requests:view?.requests.map(({expires_in,...r})=>r)},code,own()?.id,view?.peers.map(p=>[shown(p.id),reach(p),far.get(p.id)])]]);if(now===drawn)return;
  const active=document.activeElement instanceof HTMLElement&&body.contains(document.activeElement)?document.activeElement.id:'';drawn=now;live=undefined;body.replaceChildren();body.dataset.page=p.at;
  if(trouble)body.append(node('p',trouble,'machines-warn'));
  if(!view){if(!trouble)body.append(node('p','Looking…','machines-note'));return;}
  if(p.at==='session'){const peer=view.peers.find(x=>x.id===p.peer&&shown(x.id)),ai=far.get(p.peer)?.ais.find(a=>a.id===p.ai);if(peer&&ai){sessionPage(peer,ai);body.querySelector<HTMLElement>('#far-prompt')?.focus();return;}page={at:'list'};body.dataset.page='list';list();return;}
  if(p.at==='list')list();else if(p.at==='open')openPage();else joinPage();
  if(active)document.getElementById(active)?.focus();
 }
 function show(to:Page={at:'list'}){
  if(dialog){go(to);return;}body=node('div','','machines');
  dialog=createDialog({id:'machines-dialog',title:'Your machines',description:view?.link?'The AIs of your other PC.':'The AIs of your other PC, through your own Tailscale network.',body,actions:[{id:'machines-done',label:'Close',cancel:true}],onClose:()=>{const d=dialog;dialog=undefined;live=undefined;turn++;d?.destroy();}});
  dialog.open();go(to);void read();for(const p of view?.peers??[])void look(p);
 }
 badge.hidden=true;badge.onclick=()=>show();void read();
 let beat=0;setInterval(()=>{
  beat++;if(again||dialog&&beat%2===0||beat%30===0&&view)void read();void publish();if(document.hidden)return;live?.tick();
  if(beat%2===0)void poll();if(beat%(dialog?2:5)===0)for(const p of view?.peers??[])void look(p);
 },1000);
 /** Once after a project was opened. It is shared again only if the user chose that, and only in the same network. */
 async function restore(){
  const path=hooks.project();if(!path)return;
  try{await act('restore',{project:path});if(view?.on&&path===hooks.project())hooks.notice(`${hooks.name(path)} is shared with your other machines again. Click “${badge.textContent}” at the bottom to see or stop it.`);}
  // Another window may share, or this TX cannot. Neither is news when a project opens.
  catch(e){if(path===hooks.project()&&!(e instanceof Refused&&['host_busy','unsupported','expired'].includes(e.code)))hooks.notice(`${hooks.name(path)} is not shared again. ${plain(e)}`,true);}
 }
 return {show,restore,on:()=>!!view?.on,open:(peer:string,ai:string)=>show({at:'session',peer,ai}),
  /** For the list of AIs. */others:()=>(view?.peers??[]).filter(p=>shown(p.id)&&far.get(p.id)?.ais.length).map(p=>({id:p.id,name:p.name,here:here(p),note:reach(p),ais:far.get(p.id)!.ais.map(a=>({...a,project:far.get(p.id)!.projects.find(x=>x.id===a.project_id)?.name??''}))})),
  /** Before the project or TX closes: nothing more is typed for another machine. */leave:async()=>{dialog?.close();epoch++;screens.clear();code=undefined;if(!view?.on)return;try{await act('host_off');}catch(e){view={...view!,on:false};badge.hidden=true;hooks.notice(plain(e),true);}}};
}

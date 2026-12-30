import {invoke} from '@tauri-apps/api/core';
import {open as choose} from '@tauri-apps/plugin-dialog';
import {article} from './reader';
import {createDialog,labelledInput} from './ui';
import type {Item} from './terminals';
import {isKey,keyName,readKey,refuseKey,setTalkKey,talkKey,unfinished} from './talk-key';
/** An experiment: small AIs on this PC. They get text and give text. The user reads it and decides what happens with it. */
type Setup={model:string;whisper:string;speech:string};
type View={running:boolean;models:string[];skills:{id:string;name:string;input:string;most:number}[];folder:string;hears:boolean;setup:Setup};
type Hooks={active:()=>Item|undefined;send:(id:number,text:string,then:string)=>Promise<boolean>;notice:(message:unknown,error?:boolean)=>void;/** Text of the project that suits a skill, and where it is from. */given:(skill:string)=>Promise<{text:string;from:string}|undefined>;/** Keeps a document for reading later. */keep:(text:string,from:string)=>Promise<unknown>;read:()=>void;/** Names from the project, so that speech writes them right. */names:()=>string[]};
const RATE=16000,LONGEST=120;
const call=<T>(given:object)=>invoke<T>('local_ai',{given});
/** Ollama also lists models that run on its own servers. Text for those would leave this PC. */
const here=(models:string[])=>models.filter(m=>!/[:-]cloud$/.test(m));
/** What is still missing, in the order to do it. Empty when all is ready. */
export function steps(v:Pick<View,'running'|'models'|'hears'|'setup'>):{done:boolean;text:string}[]{
 const {model,whisper,speech}=v.setup,models=here(v.models),gone=!v.hears&&!!whisper&&!!speech,again='TX does not find one of the two speech files any more. Choose this one again under “Set up speech”.';
 const list=[
  {done:v.running,text:v.running?'Ollama is running':'Start Ollama from the Start menu. Not installed yet? Get it at ollama.com/download'},
  {done:v.running&&models.includes(model),text:!v.running?'Then choose a model here':models.includes(model)?`Model: ${model}`:models.length?'Choose a model below':'Get a model: open PowerShell and run “ollama pull qwen3.5:4b” (3.3 GB)'},
  {done:v.hears||!!whisper&&!gone,text:gone?again:whisper?'Speech program is chosen':'For talking: choose whisper-cli.exe under “Set up speech”'},
  {done:v.hears||!!speech&&!gone,text:gone?again:speech?'Speech model is chosen':'For talking: choose the speech model, a .bin file, under “Set up speech”'}];
 return list.every(s=>s.done)?[]:list;
}
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
/** 16-bit mono WAV. */
export function wav(samples:Float32Array,rate=RATE){
 const bytes=new Uint8Array(44+samples.length*2),v=new DataView(bytes.buffer),word=(at:number,s:string)=>[...s].forEach((c,i)=>v.setUint8(at+i,c.charCodeAt(0)));
 word(0,'RIFF');v.setUint32(4,36+samples.length*2,true);word(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);word(36,'data');v.setUint32(40,samples.length*2,true);
 samples.forEach((s,i)=>v.setInt16(44+i*2,Math.max(-1,Math.min(1,s))*32767,true));return bytes;
}
const base64=(bytes:Uint8Array)=>{let out='';for(let i=0;i<bytes.length;i+=0x8000)out+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(out);};
async function samples(blob:Blob){
 const context=new AudioContext();
 try{const sound=await context.decodeAudioData(await blob.arrayBuffer()),flat=new OfflineAudioContext(1,Math.max(1,Math.ceil(sound.duration*RATE)),RATE),source=flat.createBufferSource();source.buffer=sound;source.connect(flat.destination);source.start();return(await flat.startRendering()).getChannelData(0);}
 finally{void context.close();}
}
export function createLocal(hooks:Hooks){
 // --- Hold a key and talk ---
 const badge=document.createElement('div');badge.id='local-voice';badge.setAttribute('role','status');badge.hidden=true;document.body.append(badge);
 const show=(state:''|'listening'|'writing',text='')=>{badge.hidden=!state;badge.dataset.state=state;badge.textContent=text;};
 let take:{id:number;stop:(use:boolean)=>void}|undefined,writing=false;
 function talk(clicked=false){
  if(take||writing)return;const to=hooks.active();if(!to?.running||!to.term){hooks.notice('Click the terminal you want to talk to first.',true);return;}
  let over=false,use=false,recorder:MediaRecorder|undefined,stream:MediaStream|undefined,timer=0;const parts:Blob[]=[];
  const mine={id:to.id,stop:(keep:boolean)=>{if(over)return;over=true;use=keep;clearTimeout(timer);if(take===mine)take=undefined;if(recorder?.state==='recording')recorder.stop();else{stream?.getTracks().forEach(t=>t.stop());show('');}}};take=mine;
  void (async()=>{const from=performance.now();
   try{stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});}
   catch(e){mine.stop(false);hooks.notice((e as Error)?.name==='NotAllowedError'?'Windows or TX does not allow the microphone. Allow it in Windows Settings, Privacy, Microphone.':'No microphone was found.',true);return;}
   // The first time Windows asks for the microphone, and the key is up again by then.
   if(over){stream.getTracks().forEach(t=>t.stop());if(performance.now()-from>700)hooks.notice(`The microphone is ready. Hold ${keyName(talkKey())} and talk.`);return;}
   recorder=new MediaRecorder(stream);recorder.ondataavailable=e=>{if(e.data.size)parts.push(e.data);};
   recorder.onstop=()=>{stream?.getTracks().forEach(t=>t.stop());if(!use){show('');return;}void write(to,new Blob(parts,{type:recorder!.mimeType}));};
   recorder.start();show('listening',`Listening for ${to.displayName??to.profile.label}. ${clicked?'Click the microphone again':`Let go of ${keyName(talkKey())}`} to write it, Esc to cancel`);timer=window.setTimeout(()=>mine.stop(true),LONGEST*1000);
  })();
 }
 async function write(to:Item,blob:Blob){
  writing=true;show('writing','Writing…');
  try{const {text}=await call<{text:string}>({action:'hear',sound:base64(wav(await samples(blob))),hints:hooks.names().join(', ')});show('');await hooks.send(to.id,text+' ','Check the text, then press Enter.');}
  catch(e){hooks.notice(plain(e),true);}finally{writing=false;show('');}
 }
 addEventListener('keydown',e=>{
  const key=talkKey();
  if(isKey(key,e)&&!document.querySelector('dialog[open]')){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)talk();}
  // Escape ends the recording only. In the terminal it would stop the AI.
  else if(e.key==='Escape'&&take){e.preventDefault();e.stopImmediatePropagation();take.stop(false);}
  // Right Ctrl with another key is a shortcut, not talking.
  else if(take&&key.code==='ControlRight'&&e.code!==key.code)take.stop(false);
 },true);
 addEventListener('keyup',e=>{if(e.code===talkKey().code&&take){e.preventDefault();e.stopImmediatePropagation();take.stop(true);}},true);
 // Without the window TX does not see the key come up, and must not go on listening.
 addEventListener('blur',()=>take?.stop(false));
 // --- The skills ---
 async function open(first='tidy'){
  let view:View;try{view=await call<View>({action:'view'});}catch(e){hooks.notice(plain(e),true);return;}
  const body=document.createElement('div'),top=document.createElement('div'),box=(label:string,id:string,rows:number)=>{const f=document.createElement('label'),s=document.createElement('span'),t=document.createElement('textarea');f.className='ax-field';s.textContent=label;t.id=id;t.rows=rows;t.spellcheck=false;f.append(s,t);return{f,s,t};},pick=(label:string,id:string,options:[string,string][],value:string)=>{const f=document.createElement('label'),s=document.createElement('span'),p=document.createElement('select');f.className='ax-field';s.textContent=label;p.id=id;p.append(...options.map(([v,t])=>new Option(t,v,false,v===value)));f.append(s,p);return{f,p};};
  body.className='local-ai';top.className='local-top';
  const job=pick('Skill','local-skill',view.skills.map(s=>[s.id,s.name]),first),which=pick('Model','local-model',[],'');
  // The chosen model stays chosen while Ollama is off, or closing this window would forget it.
  const offer=()=>{const at=view.setup.model,models=here(view.models),away=!at||models.includes(at)||/[:-]cloud$/.test(at)?[]:[[at,view.running?`${at} (not in Ollama)`:at]];which.p.replaceChildren(...[['',view.running?'Choose a model':'Ollama is not running'],...away,...models.map(m=>[m,m])].map(([v,t])=>new Option(t,v,false,v===at)));};offer();
  const input=box('Text','local-input',7),output=box('Result','local-output',7),state=document.createElement('p');state.className='local-state';state.setAttribute('role','status');
  // Documents are read as articles. The text below is what is copied, and can still be changed.
  const paper=document.createElement('section'),shown=document.createElement('div'),swap=document.createElement('button'),library=document.createElement('button'),tools=document.createElement('div');let reading=true;
  paper.id='local-article';paper.setAttribute('aria-label','Result');tools.className='team-actions';for(const [b,text] of [[swap,''],[library,'All documents']] as const){b.type='button';b.className='ax-button ax-button-secondary';b.textContent=text;}tools.append(swap,library);swap.id='local-edit';
  const long=()=>['document','summary'].includes(job.p.value),paper_=()=>{const on=long()&&!!output.t.value.trim();tools.hidden=!on;paper.hidden=!on||!reading;output.f.hidden=on&&reading;swap.textContent=reading?'Edit text':'Read';shown.replaceChildren(...(paper.hidden?[]:[article(output.t.value,e=>dialog.setError(plain(e)))]));};
  paper.append(shown);swap.onclick=()=>{reading=!reading;paper_();};library.onclick=()=>{dialog.close();hooks.read();};
  const more=document.createElement('details'),summary=document.createElement('summary'),program=labelledInput('Speech program (whisper-cli.exe)',{id:'local-whisper',value:view.setup.whisper}),speech=labelledInput('Speech model (.bin)',{id:'local-speech',value:view.setup.speech}),own=document.createElement('p'),talk=document.createElement('div'),change=document.createElement('button'),why=document.createElement('p');
  const title=()=>{summary.textContent=view.hears?`Speech is ready: hold ${keyName(talkKey())} in a terminal and talk`:'Set up speech';change.textContent=keyName(talkKey());change.setAttribute('aria-label',`Talk key: ${keyName(talkKey())}. Change it`);};title();
  // Choosing the key: the next key pressed is it, Escape keeps the old one.
  talk.className='local-key';change.type='button';change.id='local-key';change.className='ax-button ax-button-secondary';why.className='local-state';why.id='local-key-note';why.setAttribute('role','status');talk.append(Object.assign(document.createElement('span'),{textContent:'Talk key'}),change);
  let asking=false;const done=()=>{asking=false;title();};change.onclick=()=>{asking=true;why.textContent='';change.textContent='Press a key…';};change.onblur=()=>{if(asking)done();};
  change.onkeydown=e=>{if(!asking)return;e.preventDefault();e.stopPropagation();if(e.code==='Escape'){done();return;}if(unfinished(e))return;const key=readKey(e),no=refuseKey(key);if(no){why.textContent=no;return;}setTalkKey(key);why.textContent='Saved.';done();};
  change.onkeyup=e=>{if(e.code==='Space')e.preventDefault();};own.textContent=`To change a skill, put your own version of it in ${view.folder}`;own.className='local-state';
  const row=(field:HTMLElement,input:HTMLInputElement,what:string,ends:string)=>{const line=document.createElement('div'),b=document.createElement('button');line.className='local-key';field.style.flex='1';field.style.margin='0';b.type='button';b.id=`${input.id}-choose`;b.className='ax-button ax-button-secondary';b.style.alignSelf='flex-end';b.textContent='Choose…';b.setAttribute('aria-label',`Choose the ${what}`);
   b.onclick=()=>void (async()=>{const path=await choose({multiple:false,directory:false,title:`Choose the ${what}`,filters:[{name:what,extensions:[ends]}]});if(typeof path!=='string')return;input.value=path;await keep();})().catch(e=>dialog.setError(plain(e)));
   input.onchange=()=>void keep();line.append(field,b);return line;};
  more.append(summary,talk,why,row(program.field,program.input,'speech program','exe'),row(speech.field,speech.input,'speech model','bin'),own);
  // What is missing, until nothing is.
  const todo=document.createElement('section'),items=document.createElement('ul'),look=document.createElement('button');todo.id='local-steps';todo.setAttribute('aria-label','Still to do');Object.assign(items.style,{listStyle:'none',margin:'8px 0',padding:'0',display:'grid',gap:'5px'});look.type='button';look.id='local-check';look.className='ax-button ax-button-secondary';look.textContent='Check again';
  todo.append(Object.assign(document.createElement('strong'),{textContent:'Still to do'}),items,look,Object.assign(document.createElement('p'),{className:'local-state',textContent:'TX downloads nothing itself. Step by step: docs/LOCAL-AI.md in the TX repository on GitHub.'}));
  const paint=()=>{const list=steps(view);todo.hidden=!list.length;items.replaceChildren(...list.map(s=>{const li=document.createElement('li');li.dataset.done=String(s.done);li.textContent=`${s.done?'✓':'○'} ${s.text}`;if(s.done)li.className='local-state';return li;}));title();};
  more.open=!view.hears;
  top.append(job.f,which.f);body.append(todo,top,input.f,paper,output.f,tools,state,more);
  let turn=0;const skill=()=>view.skills.find(s=>s.id===job.p.value)!;
  const fill=async()=>{const now=++turn,s=skill();input.s.textContent=`Text: ${s.input}`;output.t.value='';state.textContent='';paper_();const g=await hooks.given(s.id).catch(()=>undefined);if(now!==turn)return;input.t.value=g?.text??'';if(g)state.textContent=`Filled in from ${g.from}. Change it as you like.`;};
  // One at a time: a field saves when it is left, and Run and Close save too.
  let saving:Promise<unknown>=Promise.resolve();const save=()=>{const now=saving.then(store);saving=now.catch(()=>{});return now;};
  const store=async()=>{const next={model:which.p.value,whisper:program.input.value.trim(),speech:speech.input.value.trim()};if(JSON.stringify(next)===JSON.stringify(view.setup))return;await call({action:'setup',setup:next});view.setup=next;};
  /** Looks again, without touching what the user has typed or chosen meanwhile. */
  let closed=false;const again=async()=>{const next=await call<View>({action:'view'});if(closed)return;const at=which.p.value,setup=view.setup;view={...next,setup};offer();if([...which.p.options].some(o=>o.value===at))which.p.value=at;paint();};
  const keep=async()=>{try{await save();await again();if(!closed)dialog.setError('');}catch(e){if(!closed)dialog.setError(plain(e));}};
  which.p.onchange=()=>void keep();look.onclick=()=>void keep();
  // The user comes back from the browser or the Start menu.
  const back=()=>{if(!todo.hidden)void again().catch(()=>{});};addEventListener('focus',back);paint();
  const result=()=>{const text=output.t.value.trim();if(!text)throw Error('Run the skill first.');return text;},to=hooks.active();
  const dialog=createDialog({id:'local-dialog',title:'Local AI',description:'Runs on this PC, so the text does not go to another company. It is small and makes mistakes: read the result before you use it.',body,actions:[
   {id:'local-close',label:'Close',cancel:true},
   {id:'local-copy',label:'Copy',run:async():Promise<void|false>=>{await navigator.clipboard.writeText(result());hooks.notice('Copied.');return false;}},
   ...(to?.running?[{id:'local-send',label:`Put in ${to.displayName??to.profile.label}`,run:async():Promise<void|false>=>{const text=result();setTimeout(()=>void hooks.send(to.id,text,'Check the text, then press Enter.'));}}]:[]),
   {id:'local-run',label:'Run',variant:'primary' as const,run:async():Promise<void|false>=>{
    await save();if(!input.t.value.trim()&&!which.p.value){hooks.notice('Saved.');return false;}
    state.textContent='Working…';const from=performance.now();
    try{const {text}=await call<{text:string}>({action:'run',skill:job.p.value,input:input.t.value});output.t.value=text;reading=true;paper_();state.textContent=`${which.p.value}, ${((performance.now()-from)/1000).toFixed(1)} seconds`;if(long()&&text.trim())await hooks.keep(text,skill().name).then(()=>{state.textContent+=' · kept under Reading, Documents';},e=>{state.textContent+=` · not kept: ${plain(e)}`;});}catch(e){state.textContent='';throw Error(plain(e));}
    return false;}}],onClose:()=>{turn++;closed=true;removeEventListener('focus',back);void save().catch(e=>hooks.notice(plain(e),true)).finally(()=>{program.destroy();speech.destroy();dialog.destroy();});}});
  job.p.onchange=()=>void fill();dialog.open(input.t);await fill();
 }
 return {open,talking:()=>!!take||writing,/** With a click instead of the key: once to begin, once more to write it. */click:()=>{if(take)take.stop(true);else talk(true);},listening:()=>take?.id};
}

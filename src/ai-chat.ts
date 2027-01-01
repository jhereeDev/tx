import {chatPictures} from './chat-pictures';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {createDialog} from './ui';
import {uiIcon} from './ui-icons';
import {openContextMenu} from './context-menu';
import {clock} from './usage';
import {article} from './reader';
import {statusLabel,type AgentStatus} from './agent-status';
/**
 * The conversation of an AI as messages, over its terminal. The real CLI goes on in the terminal below; this only reads
 * what it keeps in its own file, and types into it like the user. Everything shown here was written by others, so none of
 * it can act by itself.
 */
export type Step={kind:string;label:string;detail?:string;state:'running'|'done'|'failed'|'recorded';file?:string;added?:number;removed?:number};
export type Picture={key:string;name?:string;mime:string};
export type Message={key:string;who:'you'|'ai'|'other'|'steps';text:string;at?:string;steps?:Step[];pictures?:Picture[]};
/** As the CLI wrote it into its own file last. */
export type About={model?:string;effort?:string;mode?:string};
type Conversation={rev:string;more:boolean;messages:Message[];about?:About};
type Live={id:number;message:string;index:number;delta:string;final:boolean};
export type View='chat'|'terminal';
/** What the chat may do with its terminal. */
export type Terminal={id:number;command:string;/** Opened to work without asking. */bypass:boolean;host:HTMLElement;body:HTMLElement;name:()=>string;choice:string;wsl:()=>boolean;status:()=>AgentStatus;visible:()=>boolean;
 screen:()=>string;idle:()=>boolean;send:(text:string,/** False once the user pressed Stop. */wanted:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;press:(key:string,seen:string)=>Promise<string|undefined>;stop:()=>void;focus:()=>void;/** The terminal below has another size now. */fit:()=>void;alive:()=>boolean};
export type Hooks={notice:(message:unknown,error?:boolean)=>void;/** A file of the project: a page or picture in the viewer, code as its changes. */openFile:(path:string,change:boolean)=>void;openSite?:(url:string)=>void;/** The chat has little height. */room?:()=>void;/** Talk to this AI. A click begins, another one writes it. */mic?:(id:number)=>void;/** The AI it listens for now. */listening?:()=>number|undefined;/** This window on the user's phone. */phone?:()=>void;reachable?:()=>boolean;/** Where the user chooses whether an AI asks. */accounts?:()=>void;/** When its usage limit resets, in seconds, while it is reached. */limited?:(id:number)=>number|undefined;/** Go on with this work in another AI. */elsewhere?:(id:number)=>void;/** Keeps a picture of the user and tells its path. */keep?:(file:File)=>Promise<string>};

const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const push=(text:string,run:()=>void,cls:string)=>{const b=node('button',text,cls);b.type='button';b.onclick=run;return b;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
const same=(a:string,b:string)=>a.replace(/\s+/g,' ').trim()===b.replace(/\s+/g,' ').trim();
const last=(path:string)=>path.split(/[\\/]/).at(-1)??path;

const VIEWS='tx.view.v1';
function views():Record<string,View>{try{const v=JSON.parse(localStorage.getItem(VIEWS)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return{};}}
/** The view this AI had last, or the one chosen for all. */
export const viewOf=(choice:string):View=>{const all=views(),v=all[choice]??all['*'];return v==='chat'?'chat':'terminal';};
export function setView(choice:string,view:View){localStorage.setItem(VIEWS,JSON.stringify({...views(),[choice]:view}));}
/** Whether the user, or TX for a new user, chose a view before. */
export const hasView=()=>localStorage.getItem(VIEWS)!==null;
/** What an AI opens as when it has no choice of its own. */
export const defaultView=():View=>views()['*']==='chat'?'chat':'terminal';
/** For all AIs, also those that had their own. */
export function setAllViews(view:View){localStorage.setItem(VIEWS,JSON.stringify({'*':view}));}

const count=(n:number,one:string,many:string)=>n===1?one:many.replace('#',String(n));
/** "Ran 2 commands, edited 3 files", as a person would say it. */
export function summary(steps:Step[]){
 if(steps.length&&steps.every(s=>s.state==='recorded'))return `Recorded ${steps.length} ${steps.length===1?'step':'steps'}`;
 const of=(...kinds:string[])=>steps.filter(s=>kinds.includes(s.kind)),files=(all:Step[])=>new Set(all.map((s,i)=>s.file??`${i}`)).size,parts:string[]=[];
 const add=(n:number,one:string,many:string)=>{if(n)parts.push(count(n,one,many));};
 add(of('command').length,'ran a command','ran # commands');add(files(of('edit')),'edited a file','edited # files');add(files(of('read')),'read a file','read # files');
 add(of('search').length,'searched once','searched # times');add(of('web').length,'looked at the web','looked at the web # times');add(of('agent').length,'asked a helper','asked # helpers');
 const known=['command','edit','read','search','web','agent'];add(steps.filter(s=>!known.includes(s.kind)).length,'used a tool','used # tools');
 const text=parts.join(', ')||'worked';return text[0].toUpperCase()+text.slice(1);
}
/** The files changed in these steps, each once. */
export function changed(steps:Step[]){
 const all=new Map<string,{path:string;added?:number;removed?:number}>();
 for(const s of steps){if(s.kind!=='edit'||!s.file||(s.state==='failed'||s.state==='recorded'))continue;const f=all.get(s.file)??{path:s.file};
  if(s.added!==undefined)f.added=(f.added??0)+s.added;if(s.removed!==undefined)f.removed=(f.removed??0)+s.removed;all.set(s.file,f);}
 return[...all.values()];
}
export type Choice={key:string;label:string;/** The mark of the CLI stands here. */on?:boolean};
/** So many lines of the screen TX reads for a question. */
export const ROWS=40;
const MARK=/^\s*[│┃]?\s*[❯›]\s+\S/,RULE=/^[\s─━╌╭╮╰╯═▔▁-]{8,}$/;
/**
 * The choices of the question on the screen. Only a list in which the mark of the CLI stands is one: a list the AI wrote
 * before is not an answer to anything.
 */
export function choices(screen:string){
 const lines=screen.split('\n'),mark=lines.reduce((n,l,i)=>MARK.test(l)?i:n,-1);let list:Choice[]=[],from=lines.length;
 let run:Choice[]=[],start=-1,marked=false;const keep=()=>{if(marked&&run.length>1){list=run;from=start;}};
 lines.forEach((line,i)=>{const m=/^\s*[│┃]?\s*(?:[❯›>]\s*)?(\d)[.)]\s+(.*?)\s*[│┃]?\s*$/.exec(line);if(!m||!m[2])return;
  if(m[1]==='1'){keep();run=[];start=i;marked=false;}if(Number(m[1])===run.length+1){run.push({key:m[1],label:m[2],...(i===mark?{on:true}:{})});marked||=i===mark;}});keep();
 if(!list.length&&mark>=0){
  const at=(l:string)=>/^(\s*[│┃]?\s*(?:[❯›]\s+)?)\S/.exec(l)?.[1].length??-1,col=at(lines[mark]),label=(l:string)=>l.replace(/^\s*[│┃]?\s*(?:[❯›]\s+)?|\s*[│┃]?\s*$/g,'');let first=mark,end=mark;
  // Lines further in belong to the choice above them. A blank line or one further out ends the list.
  while(first>0&&at(lines[first-1])>=col)first--;while(end+1<lines.length&&at(lines[end+1])>=col)end++;
  for(let i=first;i<=end;i++)if(at(lines[i])===col)list.push({key:'',label:label(lines[i]),...(i===mark?{on:true}:{})});
  if(list.length>1)from=first;else list=[];
 }
 if(!list.length&&/\[y\/n\]|\(y\/n\)/i.test(lines.slice(-4).join('\n')))list=[{key:'y',label:'Yes'},{key:'n',label:'No'}];
 // What stands above the last line drawn across the screen is older work.
 const above=lines.slice(0,from),bare=(l:string)=>l.replace(/^\s*[│┃]\s?|\s*[│┃]\s*$/g,'').trimEnd(),rule=above.reduce((n,l,i)=>RULE.test(l)&&above.slice(i+1).some(x=>x.trim()&&!RULE.test(x))?i:n,-1);
 return{list,question:above.slice(rule+1).map(bare).filter(l=>l.trim()&&!RULE.test(l)).join('\n').replace(/^\s*>_ OpenAI Codex \(v[^\n]*(\n\s*(~|\/|[A-Za-z]:\\)[^\n]*)?/,'').trim(),/** Its beginning may be above what TX looks at. */cut:rule<0&&lines.length>=ROWS};
}

/** Commands both people new to this and TX can handle. The CLI has more; they can be typed too. */
const COMMANDS:Record<string,[string,string][]>={
 claude:[['/model','Choose the model'],['/effort','How long it thinks'],['/compact','Shorten the conversation and go on'],['/clear','Start a new conversation'],['/context','How full the conversation is'],['/review','Review the changes'],['/init','Write a CLAUDE.md for this project'],['/permissions','What it may do']],
 codex:[['/model','Choose the model and how long it thinks'],['/compact','Shorten the conversation and go on'],['/new','Start a new conversation'],['/status','Model, permissions and usage'],['/review','Review the changes'],['/diff','Show the changes'],['/init','Write an AGENTS.md for this project'],['/permissions','What it may do']]};
/** claude-opus-5-6 is Opus 5.6. What TX does not know stays as it is. */
export function modelName(id:string){const m=/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id);return m?`${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3]?`.${m[3]}`:''}${m[4]?' 1M':''}`:id;}
/** What the AI may do without asking, in words. */
export function modeName(mode:string|undefined,bypass:boolean):{text:string;free:boolean}|undefined{
 if(!mode)return bypass?{text:'Bypass permissions',free:true}:undefined;
 const claude:Record<string,string>={bypassPermissions:'Bypass permissions',acceptEdits:'Accepts edits',plan:'Plan mode',auto:'Auto mode',default:'Asks first',manual:'Asks first',dontAsk:'Refuses what needs asking'};
 if(claude[mode])return{text:claude[mode],free:mode==='bypassPermissions'};
 // Only what is certain gets words of its own. Everything else stands as the CLI recorded it, so nothing sounds safer than it is.
 if(mode==='on-request/read-only')return{text:'Asks first',free:false};
 return mode==='never/danger-full-access'?{text:'Bypass permissions',free:true}:{text:mode.replace('/',' · '),free:mode.endsWith('/danger-full-access')};
}

const drafts=new Map<number,string>();
export function createAiChat(t:Terminal,hooks:Hooks){
 const readOnly=t.command==='grok';
 const box=node('div','','ai-chat'),talk=node('div','','ai-talk'),older=node('p','Older messages are in the terminal.','ai-chat-note'),ask=node('section','','ai-ask'),foot=node('div','','ai-foot'),line=node('p','','ai-chat-note'),form=node('form','','ai-box'),text=node('textarea'),send=node('button','','ai-send'),stop=push('',()=>halt(),'ai-stop');
 const icon=(b:HTMLButtonElement,name:string,label:string)=>{b.append(uiIcon(name));b.setAttribute('aria-label',label);b.title=label;return b;};
 const add=icon(push('',()=>file.click(),'ai-round'),'plus','Add a picture'),mic=icon(push('',()=>hooks.mic?.(t.id),'ai-round ai-mic'),'mic','Talk'),file=node('input'),list=node('div','','ai-commands'),below=node('div','','ai-below');
 const phone=push('',()=>hooks.phone?.(),'ai-info'),model=push('',()=>command('/model'),'ai-info ai-model'),effort=push('',()=>t.command==='claude'?levels():command('/model'),'ai-info ai-effort'),may=push('',()=>hooks.accounts?.(),'ai-info ai-may');
 icon(stop,'stop','Stop');send.append(uiIcon('arrowUp'));phone.append(uiIcon('monitor'),node('span','Phone access'));phone.title='Use the AIs of this window from your phone or laptop';may.title='Choose under Agents, Accounts whether this AI asks. It counts when the AI is opened again.';
 file.type='file';file.accept='image/png,image/jpeg,image/gif,image/webp';file.hidden=true;file.onchange=()=>{const f=file.files?.[0];file.value='';if(f)picked(f);};list.hidden=true;list.setAttribute('role','listbox');list.setAttribute('aria-label','Commands');add.hidden=!hooks.keep;mic.hidden=!hooks.mic;phone.hidden=!hooks.phone;let about:About={},at=0;
 const swap=push('',()=>show(view==='chat'?'terminal':'chat',true),'pane-view');
 const failed=(e:unknown)=>hooks.notice(plain(e),true);
 let view:View='terminal',shown:Conversation|undefined,unknown=false,reading=false,next=0,gone=false,follow=true,sending=false,held='',note='',asked='',strange=0,picking=false,since=0,had=false,flight='',turn=0;
 /** When each message was first seen here. What stood there already has no time. */
 const seen=new Map<string,number>(),drawn=new Map<string,{json:string;element:HTMLElement}>();
 let live:{message:string;text:string;next:number;at:number;final:boolean;element:HTMLElement}[]=[];const over=new Set<string>();
 let mine:{text:string;at:number;element:HTMLElement}|undefined;
 text.rows=1;text.setAttribute('aria-label',`Message to ${t.name()}`);text.value=drafts.get(t.id)??'';send.type='submit';line.setAttribute('role','status');ask.setAttribute('aria-label','What the AI asks');ask.tabIndex=-1;talk.tabIndex=0;talk.setAttribute('role','log');talk.setAttribute('aria-label',`Conversation with ${t.name()}`);
 const buttons=node('div','','ai-box-row');buttons.append(mic,stop,send);form.append(add,text,buttons,file);below.append(phone,node('span','','ai-gap'),model,effort,may);foot.append(line,list,form,below);box.append(talk,ask,foot);box.hidden=true;t.host.append(box);

 function picture(p:Picture,all:Picture[]){
  const b=push('',()=>large(all,all.indexOf(p)),'ai-picture'),img=node('img');img.alt=p.name||'Picture';b.title=p.name||'Show larger';b.setAttribute('aria-label',`Show ${p.name||'the picture'} larger`);b.append(img);
  void load(p).then(url=>{img.src=url;},()=>{b.replaceChildren(node('span','This picture is not available any more.'));b.disabled=true;});return b;
 }
 function load(p:Picture){return chatPictures.get(t.id,p.key,p.mime,()=>invoke<ArrayBuffer|number[]>('terminal_picture',{id:t.id,key:p.key}));}
 let picturesVisible=false;
 function syncPictures(){const visible=view==='chat'&&t.visible()&&!document.hidden&&!gone;
  if(visible===picturesVisible)return;picturesVisible=visible;chatPictures.visibility(t.id,visible);
  if(!visible){for(const img of talk.querySelectorAll<HTMLImageElement>('.ai-picture img'))img.removeAttribute('src');}
  else{for(const m of shown?.messages??[])if(m.pictures?.length){const d=drawn.get(m.key);if(d)d.json='';}drawAll();}
 }
 function large(all:Picture[],at:number){
  const body=node('div','','ai-large'),img=node('img'),name=node('p','','ai-chat-note');let unpin=()=>{},closed=false;
  const go=(by:number)=>{at=(at+by+all.length)%all.length;const p=all[at];const prior=unpin;unpin=chatPictures.pin(t.id,p.key);prior();img.alt=p.name||'Picture';name.textContent=[p.name,all.length>1?`${at+1} of ${all.length}`:''].filter(Boolean).join(' · ');void load(p).then(url=>{if(!closed&&all[at]===p)img.src=url;},failed);};
  body.append(img,name);const steps=node('div','','machines-row');if(all.length>1){steps.append(push('Previous',()=>go(-1),'ax-button ax-button-secondary'),push('Next',()=>go(1),'ax-button ax-button-secondary'));body.append(steps);}
  body.onkeydown=e=>{if(all.length>1&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){e.preventDefault();go(e.key==='ArrowLeft'?-1:1);}};
  const dialog=createDialog({id:'ai-picture-dialog',title:'Picture',body,actions:[{id:'ai-picture-close',label:'Close',cancel:true}],onClose:()=>{closed=true;unpin();dialog.destroy();}});go(0);dialog.open();
 }
 /** An answer. Pages of a server on this PC open beside the terminals, and files that were worked on open in TX. */
 function words(markdown:string){
  const e=article(markdown,failed,true),files=new Map<string,string>();for(const m of shown?.messages??[])for(const s of m.steps??[])if(s.file){files.set(s.file.replaceAll('\\','/'),s.file);files.set(last(s.file),s.file);}
  e.addEventListener('click',x=>{const a=(x.target as Element).closest('a');if(a&&hooks.openSite&&/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(a.href)){x.preventDefault();x.stopImmediatePropagation();hooks.openSite(a.href);}},true);
  for(const c of e.querySelectorAll('code')){if(c.closest('pre,a'))continue;const path=files.get((c.textContent??'').replaceAll('\\','/').replace(/^\.\//,'').replace(/:\d+(:\d+)?$/,''));if(!path)continue;const b=push(c.textContent??'',()=>hooks.openFile(path,false),'ai-file-word');b.title=`Open ${path}`;c.replaceWith(b);}
  for(const pre of e.querySelectorAll('pre')){const hold=node('div','','ai-code'),copy=push('Copy',()=>void navigator.clipboard.writeText(pre.textContent??'').then(()=>{copy.textContent='Copied';setTimeout(()=>{copy.textContent='Copy';},1500);},failed),'ai-copy');pre.replaceWith(hold);hold.append(pre,copy);}
  return e;
 }
 /** A step without a result still runs only while the AI works. After an interruption none comes. */
 const runs=(m:Message)=>t.status()==='working'&&shown?.messages.filter(x=>x.who==='steps').at(-1)===m;
 function step(s:Step,going:boolean){
  const row=node(s.detail?'details':'div','','ai-step'),head=node(s.detail?'summary':'div');row.dataset.state=s.state;head.append(node('span',s.label||s.kind,'ai-step-name'));
  if(s.state==='recorded')head.append(node('small','Recorded'));
  if(s.state==='failed'||s.state==='running'&&going)head.append(node('small',s.state==='failed'?'Failed':'Running…'));row.append(head);if(s.detail)row.append(node('pre',s.detail));return row;
 }
 function draw(m:Message){
  const e=node('article','',`ai-said by-${m.who}`);if(m.at){const d=new Date(m.at);if(!isNaN(+d))e.title=d.toLocaleString();}
  if(m.who==='steps'){
   const steps=m.steps??[],going=runs(m),all=node('details','','ai-steps'),head=node('summary',summary(steps)),bad=steps.filter(s=>s.state==='failed').length;if(going&&steps.some(s=>s.state==='running'))all.dataset.running='';if(bad)head.append(node('small',`${bad} failed`));
   all.append(head,...steps.map(s=>step(s,going)));if(steps.length)e.append(all);
   const files=changed(steps);if(files.length){const cards=node('div','','ai-files');for(const f of files){const page=/\.(html?|svg|md|markdown|csv|pdf|png|jpe?g|gif|webp)$/i.test(f.path),b=push('',()=>hooks.openFile(f.path,!page),'ai-file'),name=node('span',last(f.path),'ai-file-name'),n=node('small');b.title=f.path;
     if(f.added||f.added===0&&!f.removed)n.append(node('ins',`+${f.added}`));if(f.removed)n.append(node('del',`−${f.removed}`));b.append(name,n,node('small',page?'Open':'Changes','ai-file-do'));cards.append(b);}e.append(cards);}
  }else if(m.who==='other'){const d=node('details');d.append(node('summary','Message from another AI'),node('p',m.text.replace(/^\[TX\]\s*/,'')));e.append(d);}
  else if(m.who==='you'){if(m.text)e.append(node('p',m.text));}
  else e.append(words(m.text));
  if(m.pictures?.length){const row=node('div','','ai-pictures');row.append(...m.pictures.map(p=>picture(p,m.pictures!)));e.append(row);}
  return e;
 }
 const opened=(e:HTMLElement)=>[...e.querySelectorAll('details')].map(d=>d.open);
 function drawAll(){
  const list=shown?.messages??[],keep=new Set(list.map(m=>m.key)),order:HTMLElement[]=[];
  chatPictures.keep(t.id,new Set(list.flatMap(m=>(m.pictures??[]).map(p=>p.key))),view==='chat'&&t.visible()&&!document.hidden&&!gone);
  for(const [key,d] of drawn)if(!keep.has(key)){d.element.remove();drawn.delete(key);}
  for(const m of list){const json=JSON.stringify(m)+(m.steps?.some(s=>s.state==='running')&&runs(m));let d=drawn.get(m.key);
   if(d?.json!==json){const element=draw(m),was=d?opened(d.element):[];element.querySelectorAll('details').forEach((x,i)=>{if(was[i])x.open=true;});d?.element.replaceWith(element);d={json,element};drawn.set(m.key,d);}order.push(d.element);}
  older.hidden=!shown?.more;order.unshift(older);if(mine)order.push(mine.element);order.push(...live.map(l=>l.element));
  let at:ChildNode|null=talk.firstChild;for(const e of order){if(e===at){at=at.nextSibling;continue;}talk.insertBefore(e,at);}
  while(at){const n:ChildNode|null=at.nextSibling;at.remove();at=n;}
  if(!list.length&&!live.length&&!mine)talk.append(node('p',empty(),'ai-empty'));
  if(follow)talk.scrollTop=talk.scrollHeight;
 }
 const empty=()=>t.status()==='waiting'?'':unknown&&t.status()==='working'?'Working… This can take several minutes.':t.status()==='starting'?'Starting… TX is opening this AI. This usually takes less than a minute.':`Ask ${t.name()} anything about this project.`;
 /** The file has it now, so what was shown ahead of it goes. Only a message that came after it began can be the same one. */
 function settle(now:number){
  const news=(shown?.messages??[]).filter(m=>(seen.get(m.key)??0)>0),after=(m:Message,at:number)=>seen.get(m.key)!>=at-3000;
  // Its end can get lost on the way. Then it goes as soon as the AI is done, for the file has it.
  live=live.filter(l=>{const there=l.final&&news.some(m=>m.who==='ai'&&after(m,l.at)&&same(m.text,l.text))||now-l.at>(t.status()==='ready'?4000:20000);if(there){over.add(l.message);l.element.remove();}return!there;});
  if(mine&&(news.some(m=>m.who==='you'&&after(m,mine!.at)&&same(m.text,mine!.text))||now-mine.at>20000)){if(unknown)note='TX cannot read this conversation, so it is not shown here. The terminal has it.';mine.element.remove();mine=undefined;}
 }
 async function read(){
  if(reading||gone||t.wsl())return;reading=true;
  try{const got=await invoke<Conversation|null>('terminal_conversation',{id:t.id,seen:shown?.rev??''});if(gone)return;const now=Date.now();unknown=!got;
   if(got&&got.rev!==shown?.rev){if(!Array.isArray(got.messages))throw Error('Unknown conversation');const first=!shown;for(const m of got.messages)if(!seen.has(m.key))seen.set(m.key,first&&!mine&&!live.length?0:now);shown=got;about=got.about??{};}
   settle(now);drawAll();
  }catch{unknown=true;}finally{reading=false;}
  if(!gone)paint();
 }
 function onLive(e:Live){
  if(gone||over.has(e.message)||typeof e.delta!=='string')return;let l=live.find(l=>l.message===e.message);
  if(!l){if(e.index!==0){over.add(e.message);return;}l={message:e.message,text:'',next:0,at:Date.now(),final:false,element:node('article','','ai-said by-ai ai-live')};live.push(l);}
  if(e.index<l.next)return;
  // A part is missing. The file will have all of it, so nothing half is shown.
  if(e.index>l.next){over.add(l.message);l.element.remove();live=live.filter(x=>x!==l);next=0;return;}
  l.next++;l.text+=e.delta;l.final=e.final;l.at=Date.now();if(view!=='chat')return;l.element.replaceChildren(words(l.text));settle(Date.now());drawAll();if(e.final)next=0;
 }
 /** The limit the user wants to write past. TX can be behind what the service knows. */
 let past=0;
 const limit=()=>{const until=hooks.limited?.(t.id);return until&&until!==past&&until*1000>Date.now()?until:0;};
 async function deliver(words:string,queued=false){
  if(readOnly)return;
  sending=true;held='';flight=words;note='';paint();const own=turn;let got:'refused'|'pasted'|'sent'='refused';
  try{got=await t.send(words,()=>own===turn);}catch(e){note=plain(e);}finally{sending=false;}
  // Without this pane the words stay with left(), for the pane that takes its place.
  if(gone)return;flight='';
  if(got==='sent'){const element=node('article','','ai-said by-you ai-ahead');element.append(node('p',words));if(!words.startsWith('/'))mine={text:words,at:Date.now(),element};follow=true;next=0;drawAll();}
  else if(got==='pasted'){note='It is in the prompt of the terminal, but not sent. Look there and press Enter.';}
  // It waited already, so it goes on waiting. Nothing was typed.
  else if(own!==turn){put(words);note='Stopped. Your message was not sent.';}
  else if(queued&&!held&&!note){held=words;since=Date.now();}
  else{put(words);note||='It was not sent. There may be other text in the prompt of the terminal.';}
  paint();
 }
 const grow=()=>{drafts.set(t.id,text.value);text.style.height='auto';/* Hidden, it has no height yet. */if(text.scrollHeight)text.style.height=`${Math.min(text.scrollHeight+2,180)}px`;};
 form.onsubmit=e=>{e.preventDefault();const words=text.value.trim();if(!words||send.disabled||t.status()!=='working'&&limit())return;text.value='';grow();if(t.idle())void deliver(words);else{held=words;since=Date.now();note='';paint();}};
 /** Before what stands in the box, so nothing the user wrote is lost. */
 function put(words:string){text.value=[words,text.value].filter(w=>w.trim()).join('\n\n');grow();}
 /** Stop means everything: what still waits does not start the AI again. */
 function halt(){turn++;if(held){put(held);held='';}t.stop();paint();}
 /** A command of the CLI. Its answer, for example a list of models, comes as a question. */
 function command(words:string,typed=false){if(t.idle()&&!sending&&!held){if(typed){text.value='';grow();}void deliver(words);}else{note=t.status()==='ready'?'There is other text in the prompt of the terminal. Send or clear it there first.':`Wait until ${t.name()} is free.`;paint();}}
 function picked(f:File){if(!hooks.keep)return;void hooks.keep(f).then(path=>{text.setRangeText(`${path} `,text.selectionStart,text.selectionEnd,'end');grow();paint();text.focus();},failed);}
 const fitting=()=>/^\/[a-z-]*$/i.test(text.value)?(COMMANDS[t.command]??[]).filter(c=>c[0].startsWith(text.value.toLowerCase())):[];
 function commands(){
  const all=fitting();at=Math.max(0,Math.min(at,all.length-1));list.hidden=!all.length;text.setAttribute('aria-expanded',String(!!all.length));
  list.replaceChildren(...all.map(([name,what],i)=>{const b=push('',()=>take(name),'');b.append(node('strong',name),node('span',what));b.setAttribute('role','option');b.setAttribute('aria-selected',String(i===at));b.onpointerdown=e=>e.preventDefault();return b;}));list.children[at]?.scrollIntoView({block:'nearest'});
 }
 /** Claude has a slider for this, which only the terminal can show. So the levels are a menu here. */
 function levels(){openContextMenu({target:effort.hidden?text:effort,label:'How long it thinks',notice:e=>hooks.notice(e,true),restoreFocus:()=>text.focus(),items:['low','medium','high','xhigh','max'].map(l=>({id:`effort-${l}`,label:l==='xhigh'?'Extra high':l[0].toUpperCase()+l.slice(1),checked:about.effort===l,run:()=>command(`/effort ${l}`)}))});}
 function take(name:string){list.hidden=true;if(name==='/effort'){text.value='';grow();paint();levels();return;}command(name,true);paint();}
 text.oninput=()=>{grow();note='';at=0;commands();paint();};text.onblur=()=>{list.hidden=true;};text.onfocus=()=>commands();
 text.onkeydown=e=>{const all=list.hidden?[]:fitting();
  if(all.length&&!e.isComposing){if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();at=(at+(e.key==='ArrowDown'?1:-1)+all.length)%all.length;commands();return;}if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();take(all[at][0]);return;}if(e.key==='Tab'){e.preventDefault();text.value=all[at][0];grow();commands();return;}if(e.key==='Escape'){e.preventDefault();list.hidden=true;return;}}
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit();}else if(e.key==='Escape'&&t.status()==='working'){e.preventDefault();halt();}};
 text.onpaste=e=>{const file=[...e.clipboardData?.files??[]].find(f=>f.type.startsWith('image/'));if(!file||!hooks.keep)return;e.preventDefault();picked(file);};
 // Only the user moving up ends the following. A conversation or pane that changes its size moves it too.
 // What the user does counts at once: new text can arrive before the scroll event does.
 let was={top:0,all:0,own:0},up=-1e9,drag=false;const leave=()=>{if(talk.scrollTop>0){up=performance.now();follow=false;}};
 talk.addEventListener('wheel',e=>{if(e.deltaY<0&&!e.ctrlKey)leave();},{passive:true});talk.addEventListener('keydown',e=>{if(['PageUp','Home','ArrowUp'].includes(e.key)||e.key===' '&&e.shiftKey)leave();});
 // On the scroll bar or with a finger.
 talk.addEventListener('pointerdown',e=>{drag=e.pointerType==='touch'||e.offsetX>=talk.clientWidth&&e.target===talk;});for(const end of ['pointerup','pointercancel'])talk.addEventListener(end,()=>{drag=false;});talk.addEventListener('touchmove',()=>{drag=true;},{passive:true});talk.addEventListener('touchend',()=>{drag=false;});
 talk.onscroll=()=>{const now={top:talk.scrollTop,all:talk.scrollHeight,own:talk.clientHeight};if(now.all-now.own-now.top<32){if(performance.now()-up>150)follow=true;}else if(now.top<was.top&&(drag||now.all===was.all&&now.own===was.own))follow=false;was=now;};
 // A picture gets its height only when it is there.
 talk.addEventListener('load',()=>{if(follow)talk.scrollTop=talk.scrollHeight;},true);
 /** A list without numbers: the mark goes there step by step, and Enter only when it stands on that choice of the same list. */
 async function pick(label:string,all:string[],screen:string):Promise<string|undefined>{
  // Nothing but the mark may change on the way. The next question can have the same choices.
  const frame=(s:string)=>s.replace(/[❯›]/g,' ').replace(/[^\S\n]+$/gm,''),whole=frame(screen);
  for(let i=0;i<=all.length;i++){
   const now=choices(screen).list,on=now.findIndex(c=>c.on),to=now.findIndex(c=>c.label===label);if(on<0||to<0||now.length!==all.length||now.some((c,n)=>c.label!==all[n]))return'The question changed. Look again.';
   const why=await t.press(on===to?'enter':to>on?'down':'up',screen);if(why||on===to||gone)return why;
   const before=screen;for(let n=0;n<30&&(screen===before||frame(screen)!==whole);n++){await new Promise(r=>setTimeout(r,50));screen=t.screen();}if(frame(screen)!==whole)return'The question changed. Look again.';if(screen===before)return'The mark did not move. Click the arrows, then Enter.';
  }
  return'The mark did not get there. Click the arrows, then Enter.';
 }
 function question(){
  if(picking&&t.status()==='waiting')return;const waiting=t.status()==='waiting',screen=waiting?t.screen():'';if(screen===asked&&ask.hidden===!waiting)return;const inside=ask.contains(document.activeElement),typing=document.activeElement===text;asked=screen;ask.hidden=!waiting;ask.replaceChildren();
  // The keys stay in this chat, but never on a button: an Enter meant for the message must not answer.
  if(!waiting){form.hidden=false;if(had&&(inside||document.activeElement===document.body))text.focus();had=false;return;}had||=inside||typing;
  const {list,question:q,cut}=choices(screen),busy=()=>{for(const b of ask.querySelectorAll('button'))b.disabled=true;},done=(why?:string)=>{if(gone)return;note=why??'';asked='\0';paint();},row=node('div','','ai-choices'),answer=(key:string)=>{busy();void t.press(key,screen).then(async why=>{if(!why&&/^\d$/.test(key)){for(let n=0;n<20&&!gone&&t.screen()===screen;n++)await new Promise(r=>setTimeout(r,100));if(t.screen()===screen)why='That did not answer it yet. Choose with the arrows and press Enter.';}done(why);});};
  if(cut){const more=node('p','The question may begin further up. ','ai-chat-note');more.append(push('Show the terminal',()=>show('terminal',true),'ai-inline'));ask.append(more);}
  if(q)ask.append(node('pre',q));for(const c of list)row.append(push(c.label,()=>{/* A number alone does not answer every list of Codex. */if(c.key&&!(t.command==='codex'&&list.some(x=>x.on)))answer(c.key);else{busy();picking=true;void pick(c.label,list.map(x=>x.label),screen).then(why=>{picking=false;done(why);});}},'ai-choice'));ask.append(row);
  const keys=node('div','','ai-keys');for(const [name,key,spoken] of [['↑','up','Up'],['↓','down','Down'],['Enter','enter',''],['Esc','esc','']] as const){const b=push(name,()=>answer(key),'ax-button ax-button-secondary');if(spoken)b.setAttribute('aria-label',spoken);keys.append(b);}ask.append(keys);ask.scrollTop=ask.scrollHeight;if(inside||typing)ask.focus();
 }
 function paint(){
  swap.textContent=view==='chat'?'Terminal':'Chat';swap.title=view==='chat'?'Show the terminal of this AI':'Show this AI as a chat';if(view!=='chat')return;
  if(readOnly){form.hidden=true;below.hidden=true;ask.hidden=true;stop.hidden=true;model.hidden=true;effort.hidden=true;may.hidden=true;mic.hidden=true;add.hidden=true;list.hidden=true;
   if(line.dataset.say!=='grok-read-only'){line.dataset.say='grok-read-only';line.replaceChildren('Read-only Grok chat. Write and answer in the terminal. ',push('Show the terminal',()=>show('terminal',true),'ai-inline'));}return;}
  const status=t.status(),now=Date.now();question();strange=status==='unknown'?strange||now:0;const lost=!!strange&&now-strange>4000;
  stop.hidden=status!=='working';const full=status==='working'?0:limit();text.disabled=add.disabled=!!full;const stuck=!full&&!!held&&status==='ready'&&now-since>6000;send.disabled=!!full||sending||!!held||!t.alive()||t.wsl()||!text.value.trim();const goes=status==='working'?'Send next, when it is free':'Send';if(send.title!==goes){send.title=goes;send.setAttribute('aria-label',goes);}text.placeholder=full?'Usage limit reached':'Type / for commands';if(full)list.hidden=true;form.hidden=status==='waiting';below.hidden=form.hidden;if(form.hidden)list.hidden=true;
  const target=hooks.listening?.(),hears=target===t.id;mic.disabled=!!full&&!hears||target!==undefined&&!hears;mic.setAttribute('aria-pressed',String(hears));mic.title=hears?'Click to write what you said':'Talk';phone.dataset.on=String(!!hooks.reachable?.());
  const tell=(b:HTMLElement,words:string)=>{b.hidden=!words;if(b.textContent!==words)b.textContent=words;};tell(model,about.model?modelName(about.model):'');model.title='Choose the model';tell(effort,about.effort?about.effort==='xhigh'?'Extra high':about.effort[0].toUpperCase()+about.effort.slice(1):'');effort.title='Choose how long it thinks';const m=modeName(about.mode,t.bypass);tell(may,m?.text??'');may.dataset.free=String(!!m?.free);
  const say=full?`Usage limit reached. It can work again at ${clock(full)}.${held?' Your message goes out then.':''}`:stuck?'There is other text in the prompt of the terminal. Send or clear it there, then your message goes out.':held?'Your message goes out when the AI is free.':note||(sending?'Sending… This usually takes a few seconds.':status==='working'?'Working… This can take several minutes.':status==='exited'?'This AI has stopped. Open it again to go on.':lost?'The terminal shows something TX does not know.':'');
  if(status!=='ready'&&held)since=now;if(line.dataset.say!==say+!!held+lost){line.dataset.say=say+!!held+lost;line.replaceChildren(say);if(full){if(hooks.elsewhere)line.append(push('Continue in another AI',()=>hooks.elsewhere!(t.id),'ai-inline'));line.append(push('Write anyway',()=>{past=full;paint();text.focus();},'ai-inline'));}if(held)line.append(push('Take it back',()=>{put(held);held='';paint();text.focus();},'ai-inline'));else if(lost||stuck||/terminal/i.test(note))line.append(push('Show the terminal',()=>show('terminal',true),'ai-inline'));}
  line.dataset.status=status;const none=talk.querySelector('.ai-empty');if(none&&none.textContent!==empty())none.textContent=empty();
 }
 function tick(){
  if(gone)return;syncPictures();
  // Also while the user looks elsewhere: it was promised to go out when the AI is free.
  if(held&&!sending&&t.idle()&&!limit())void deliver(held,true);
  if(view!=='chat'||!t.visible()||document.hidden)return;
  paint();const now=Date.now();if(now>=next){next=now+(t.status()==='working'||live.length||mine?600:2500);void read();}
 }
 // A question or a smaller pane takes room from below: the newest words stay in view.
 const room=new ResizeObserver(()=>{if(follow&&!gone)talk.scrollTop=talk.scrollHeight;});room.observe(talk);
 const timer=setInterval(tick,200);
 document.addEventListener('visibilitychange',syncPictures);
 function show(to:View,chosen=false){
  // There is no chat for WSL yet. What the user chose for other projects stays as it is.
  swap.hidden=t.wsl();if(t.wsl()){to='terminal';chosen=false;}
  // Nobody can write in this chat, so it opens only when the user asks for it, and not again by itself.
  if(readOnly&&!chosen)to='terminal';
  view=to;syncPictures();if(chosen&&!readOnly)setView(t.choice,to);const chat=to==='chat';box.hidden=!chat;t.body.toggleAttribute('inert',chat);t.host.dataset.view=to;t.fit();
  if(chat){grow();follow=true;next=0;live.forEach(l=>l.element.replaceChildren(words(l.text)));drawAll();tick();setTimeout(()=>{if(!gone&&view==='chat'&&t.visible()&&t.host.clientHeight<380)hooks.room?.();},300);}paint();if(chosen)t.focus();
 }
 show(viewOf(t.choice));grow();
 return{swap,show,live:onLive,view:()=>view,/** Where text for this AI goes. A chat that is only for reading makes way for the terminal. */takes:()=>{if(readOnly&&view==='chat')show('terminal');return view==='chat';},/** Text TX brings for this AI. It goes into the box the user sees. */insert:(words:string)=>{put(words);paint();if(!form.hidden)text.focus();},
  /** What was not sent yet, for the pane that takes the place of this one. */left:()=>[flight,held,text.value].filter(w=>w.trim()).join('\n\n'),/** True when the chat took the focus. */focus:()=>{if(view!=='chat')return false;if(!form.hidden)text.focus();else(ask.querySelector<HTMLElement>('button:not(:disabled)')??talk).focus();return true;},
  dispose:()=>{gone=true;clearInterval(timer);document.removeEventListener('visibilitychange',syncPictures);room.disconnect();drafts.delete(t.id);chatPictures.release(t.id);box.remove();}};
}
export type AiChat=ReturnType<typeof createAiChat>;
/** Text while an AI writes it. It reaches only the main window. */
export function followLive(chat:(id:number)=>AiChat|undefined){void listen<Live>('conversation-live',e=>chat(e.payload.id)?.live(e.payload)).catch(()=>{});}

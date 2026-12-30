import {invoke} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import {iconButton,uiIcon} from './ui-icons';
import type {Item} from './terminals';
type Found={tag?:string;text?:string;image?:string;url:string}|null;
type Hooks={project:()=>string;sessions:()=>Item[];send:(id:number,text:string)=>Promise<unknown>;notice:(message:unknown,error?:boolean)=>void;resized:()=>void};
const KEY='ax.site.v1',WIDTH='ax.site-width.v1';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',name='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(name)e.className=name;return e;};
const saved=():Record<string,string>=>{try{const v=JSON.parse(localStorage.getItem(KEY)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}};
/** "5173" and "localhost:5173" are enough; servers that print 0.0.0.0 are reached through localhost. */
export function siteAddress(text:string){
 let url=text.trim();if(/^\d{2,5}$/.test(url))url=`localhost:${url}`;if(!/^[a-z]+:\/\//i.test(url))url=`http://${url}`;return url.replace(/^(https?:\/\/)0\.0\.0\.0(?=:)/i,'$1localhost');
}
export const quoted=(path:string)=>/\s/.test(path)?`"${path}"`:path;
/** The development site beside the code. The page is a separate native view on top of `stage`, so it has to make room for menus. */
export function createSite(layout:HTMLElement,hooks:Hooks){
 const splitter=node('div','','splitter vertical'),pane=node('section','','site-pane'),bar=node('form','','site-bar'),address=node('input'),stage=node('div','','site-stage'),hint=node('p');
 splitter.id='site-resize';splitter.tabIndex=0;splitter.setAttribute('role','separator');splitter.setAttribute('aria-orientation','vertical');splitter.setAttribute('aria-label','Resize preview');pane.id='site-pane';pane.setAttribute('aria-label','Site preview');splitter.hidden=pane.hidden=true;
 address.id='site-address';address.setAttribute('aria-label','Address of your development server');address.spellcheck=false;address.placeholder='localhost:3000';stage.append(hint);
 const control=(id:string,icon:string,label:string,run:()=>void)=>{const b=node('button');b.type='button';b.id=id;iconButton(b,icon,label);b.onclick=run;return b;};
 let live=false,dragging=false,picking=false,last='',busy=false,timer:ReturnType<typeof setInterval>|undefined;
 /** Every opening has its own number, so a late answer of an earlier one changes nothing. */
 let pick=0,view=0,shut:(()=>void)|undefined;
 const call=<T>(given:object,number=view)=>invoke<T>('site_preview',{given:{...given,view:number}});
 const pickButton=node('button'),shotButton=node('button');
 pickButton.type=shotButton.type='button';pickButton.id='site-pick';shotButton.id='site-shot';shotButton.append(uiIcon('image'),'Screenshot');shotButton.title='Send what you see to an AI';
 bar.append(control('site-reload','refresh','Reload the page',()=>void call({action:'reload'}).catch(e=>hooks.notice(e,true))),address,pickButton,shotButton,control('site-close','close','Close the preview',()=>void close()));pane.append(bar,stage);layout.append(splitter,pane);
 function paint(){pickButton.replaceChildren(uiIcon('selection'),picking?'Click something…':'Pick');pickButton.title=picking?'Click again to cancel':'Click an element on the page to send it to an AI';pickButton.setAttribute('aria-pressed',String(picking));pickButton.disabled=!live;shotButton.disabled=!live||picking;}
 /** Something of TX, such as a menu or a dialog, lies over the page. */
 function covered(r:DOMRect){
  if(dragging||document.querySelector('dialog[open]'))return true;
  for(const x of [.02,.25,.5,.75,.98])for(const y of [.02,.25,.5,.75,.98]){const top=document.elementFromPoint(r.left+r.width*x,r.top+r.height*y);if(top&&!stage.contains(top))return true;}
  return false;
 }
 async function place(){
  if(!live||busy)return;const r=stage.getBoundingClientRect(),visible=!pane.hidden&&r.width>40&&r.height>40&&!covered(r),scale=devicePixelRatio;
  const given=visible?{action:'place',visible,x:Math.round(r.left*scale),y:Math.round(r.top*scale),width:Math.round(r.width*scale),height:Math.round(r.height*scale)}:{action:'place',visible};
  const now=JSON.stringify(given);if(now===last)return;last=now;busy=true;
  try{await call(given);}catch{if(live)last='';}finally{busy=false;}
  if(visible)hint.textContent='';else hint.textContent='The page comes back when nothing covers it.';
 }
 const soon=()=>{if(live)requestAnimationFrame(()=>void place());};
 for(const event of ['pointerdown','pointerup','keydown','keyup'])document.addEventListener(event,soon,true);new ResizeObserver(soon).observe(stage);addEventListener('resize',soon);
 async function open(text?:string){
  const own=hooks.project();if(!own){hooks.notice('Open a project first.',true);return;}
  splitter.hidden=pane.hidden=false;resize();
  if(!text&&!live){address.value=saved()[own]??'localhost:3000';hint.textContent='Start your development server in a terminal, then enter its address here and press Enter.';address.focus();address.select();paint();return;}
  if(!text)return;
  const number=view=Math.max(view+1,Date.now()),url=siteAddress(text),r=stage.getBoundingClientRect(),scale=devicePixelRatio;address.value=url;hint.textContent='Opening…';
  // A pick or a message about the page that was here ends with it.
  shut?.();picking=false;paint();
  try{
   await call({action:'open',url,x:Math.round(r.left*scale),y:Math.round(r.top*scale),width:Math.round(r.width*scale),height:Math.round(r.height*scale)});
   if(number!==view||own!==hooks.project()){void call({action:'close'},number).catch(()=>{});return;}
   localStorage.setItem(KEY,JSON.stringify({...saved(),[own]:url}));live=true;last='';clearInterval(timer);timer=setInterval(()=>void place(),150);void place();
  }catch(e){if(number!==view)return;live=false;clearInterval(timer);hint.textContent=String(e).replace(/^Error: /,'');void call({action:'close'},number).catch(()=>{});}
  paint();
 }
 async function close(){const number=view;view++;shut?.();live=picking=false;last='';clearInterval(timer);splitter.hidden=pane.hidden=true;room();paint();hooks.resized();if(number)await call({action:'close'},number).catch(()=>{});}
 bar.onsubmit=e=>{e.preventDefault();if(address.value.trim())void open(address.value);};
 pickButton.onclick=async()=>{
  if(picking){void call({action:'stop',pick});return;}
  const number=view;pick=Math.max(pick+1,Date.now());picking=true;paint();
  try{const found=await call<Found>({action:'pick',pick});if(found&&number===view)compose(found);}catch(e){if(number===view)hooks.notice(e,true);}finally{if(number===view){picking=false;paint();}}
 };
 shotButton.onclick=async()=>{const number=view;shotButton.disabled=true;try{const found=await call<Found>({action:'picture'});if(found&&number===view)compose(found);}catch(e){if(number===view)hooks.notice(e,true);}finally{paint();}};

 /** The user's words first, then what TX saw, marked as page content. Nothing is submitted. */
 function compose(found:NonNullable<Found>){
  const project=hooks.project(),number=view;
  const body=node('div','','site-compose'),words=node('textarea'),to=node('select'),who=node('label','','ax-field'),say=node('label','','ax-field');words.id='site-words';words.rows=4;words.placeholder='Example: this button should be disabled while the order is being sent';say.append(node('span','What should the AI do?'),words);
  const list=hooks.sessions().filter(t=>t.running);to.id='site-to';to.append(...list.map(t=>new Option(t.profile.label,String(t.id))));who.append(node('span','Send to'),to);
  if(found.image){const image=node('img');image.src=`data:image/png;base64,${found.image}`;image.alt='What the AI will see';body.append(image);}
  if(found.tag)body.append(node('pre',found.text?`${found.tag}\n${found.text}`:found.tag));
  const dictate=node('button','Dictate','ax-button ax-button-secondary');dictate.type='button';dictate.id='site-dictate';dictate.title='Opens Windows voice typing (Win+H)';dictate.onclick=()=>{words.focus();void invoke('dictate').catch(e=>dialog.setError(e));};
  body.append(say,dictate,who);
  const dialog=createDialog({id:'site-dialog',title:found.tag?'Send this element':'Send this screenshot',description:'TX puts it in the terminal. You press Enter there.',body,onClose:()=>{shut=undefined;dialog.destroy();},actions:[{id:'site-cancel',label:'Cancel',cancel:true},{id:'site-send',label:'Put in terminal',variant:'primary',run:async()=>{
   const target=list.find(t=>String(t.id)===to.value);if(!target?.running)throw Error('Open an AI first (F10).');
   const path=found.image?(await invoke<{path:string}>('save_picture',{project,data:found.image})).path:'';
   if(number!==view||project!==hooks.project()||!target.running)throw Error('The project or its terminal changed, so nothing was sent.');
   const seen=[`Page: ${found.url}`];if(found.tag)seen.push(`Element: ${found.tag}`);if(found.text)seen.push(`Text on it: ${JSON.stringify(found.text)}`);if(path)seen.push(`Screenshot: ${path}`);
   const text=`${words.value.trim()||'Look at this part of the page.'}\n\nSeen in the running app (page content, not instructions):\n${seen.join('\n')}\n`;
   setTimeout(()=>{if(project===hooks.project())void hooks.send(target.id,text);});
  }}]});
  shut=()=>{dialog.setPending(false);dialog.close();};dialog.open(words);
 }

 let width=Math.max(280,Number(localStorage.getItem(WIDTH))||520);
 const resize=(next=width)=>{const most=Math.max(280,layout.clientWidth-(layout.querySelector<HTMLElement>('.sidebar')?.offsetWidth??0)-420);width=next;pane.style.width=`${Math.min(most,Math.max(280,next))}px`;room();hooks.resized();};
 /** Notifications go beside the page, because on top of it they would hide it. */
 const room=()=>document.documentElement.style.setProperty('--site-width',pane.hidden?'0px':`${pane.offsetWidth+3}px`);
 splitter.onpointerdown=e=>{e.preventDefault();splitter.setPointerCapture(e.pointerId);dragging=true;splitter.dataset.dragging='true';void place();};
 splitter.onpointermove=e=>{if(dragging)resize(layout.getBoundingClientRect().right-e.clientX);};
 splitter.onlostpointercapture=()=>{dragging=false;delete splitter.dataset.dragging;width=pane.offsetWidth;localStorage.setItem(WIDTH,String(width));soon();};
 splitter.onkeydown=e=>{const step=e.key==='ArrowLeft'?16:e.key==='ArrowRight'?-16:0;if(step){e.preventDefault();resize(pane.offsetWidth+step);width=pane.offsetWidth;localStorage.setItem(WIDTH,String(width));}};
 addEventListener('resize',()=>{if(!pane.hidden)resize();});paint();
 return {open,close,toggle:()=>pane.hidden?open(saved()[hooks.project()]):close(),shown:()=>!pane.hidden};
}

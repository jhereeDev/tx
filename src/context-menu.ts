import './context-menu.css';

export type ContextAction = {
 id:string; label:string; shortcut?:string; enabled?:()=>boolean;
 run?:()=>unknown|Promise<unknown>; children?:()=>ContextEntry[];
 /** Given for a choice: whether it is the one in use now. */ checked?:boolean;
};
export type ContextEntry = ContextAction|{separator:true};
export type ContextMenuOptions = {
 target:HTMLElement; items:ContextEntry[]; point?:{x:number;y:number};
 label?:string; restoreFocus?:()=>void; notice?:(error:unknown)=>void;
};
let activeClose:((restore?:boolean)=>void)|undefined;
export const contextMenuOpen=()=>!!activeClose;
export const contextMenuKey=(event:KeyboardEvent)=>!event.isComposing&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&
 (event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey);

/** A menu captures a target; each action rechecks that target immediately before acting. */
export function openContextMenu(options:ContextMenuOptions){
 activeClose?.(false);
 const events=new AbortController(),levels:{menu:HTMLDivElement;trigger?:HTMLButtonElement}[]=[];
 let closed=false;
 const restore=()=>{
  if(options.restoreFocus)options.restoreFocus();
  else if(options.target.isConnected&&!options.target.closest('[inert]'))options.target.focus({preventScroll:true});
 };
 const close=(returnFocus=false)=>{
  if(closed)return;closed=true;events.abort();for(const level of levels)level.menu.remove();levels.length=0;
  if(activeClose===close)activeClose=undefined;if(returnFocus)restore();
 };
 activeClose=close;
 const trim=(depth:number)=>{while(levels.length>depth){const level=levels.pop()!;level.trigger?.setAttribute('aria-expanded','false');level.menu.remove();}};
 const buttons=(menu:HTMLElement)=>[...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
 function show(entries:ContextEntry[],depth:number,point:{x:number;y:number},trigger?:HTMLButtonElement){
  trim(depth);
  const menu=document.createElement('div');menu.className='tx-context-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label',options.label??'Actions');menu.tabIndex=-1;
  levels.push({menu,trigger});
  let lastSeparator=true;
  for(const entry of entries){
   if('separator' in entry){if(!lastSeparator){const divider=document.createElement('div');divider.setAttribute('role','separator');menu.append(divider);lastSeparator=true;}continue;}
   lastSeparator=false;
   const button=document.createElement('button');button.type='button';button.tabIndex=-1;button.dataset.command=entry.id;button.setAttribute('role',entry.checked===undefined?'menuitem':'menuitemradio');if(entry.checked!==undefined)button.setAttribute('aria-checked',String(entry.checked));button.setAttribute('aria-label',entry.label);
   button.disabled=entry.enabled?.()===false;button.setAttribute('aria-disabled',String(button.disabled));
   const text=document.createElement('span');text.textContent=entry.label;button.append(text);
   if(entry.shortcut){const key=document.createElement('kbd');key.textContent=entry.shortcut;button.append(key);}
   if(entry.children){button.setAttribute('aria-haspopup','menu');button.setAttribute('aria-expanded','false');const arrow=document.createElement('span');arrow.textContent='›';arrow.setAttribute('aria-hidden','true');button.append(arrow);}
   const expand=()=>{if(!entry.children||button.disabled||entry.enabled?.()===false)return;const box=button.getBoundingClientRect();show(entry.children(),depth+1,{x:box.right,y:box.top},button);button.setAttribute('aria-expanded','true');};
   button.addEventListener('click',()=>{
    if(closed||entry.enabled?.()===false)return;
    if(entry.children){expand();return;}
    close(true);
    try{if(entry.enabled?.()===false)return;Promise.resolve(entry.run?.()).catch(error=>options.notice?.(error));}catch(error){options.notice?.(error);}
   });
   button.addEventListener('keydown',event=>{if(event.key==='ArrowRight'&&entry.children){event.preventDefault();event.stopPropagation();expand();}});
   button.addEventListener('pointermove',()=>{if(!button.disabled){if(levels[depth+1]?.trigger!==button)trim(depth+1);button.focus({preventScroll:true});}});
   menu.append(button);
  }
  if(menu.lastElementChild?.getAttribute('role')==='separator')menu.lastElementChild.remove();
  document.body.append(menu);
  const box=menu.getBoundingClientRect(),anchor=trigger?.getBoundingClientRect();
  const x=anchor&&point.x+box.width>innerWidth-4?anchor.left-box.width:point.x;
  menu.style.left=Math.max(4,Math.min(x,innerWidth-box.width-4))+'px';menu.style.top=Math.max(4,Math.min(point.y,innerHeight-box.height-4))+'px';
  (buttons(menu)[0]??menu).focus({preventScroll:true});
  menu.addEventListener('contextmenu',event=>event.preventDefault());
  menu.addEventListener('keydown',event=>{
   event.stopPropagation();const choices=buttons(menu),index=choices.indexOf(document.activeElement as HTMLButtonElement);
   if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();if(choices.length){const next=event.key==='Home'?0:event.key==='End'?choices.length-1:(index+(event.key==='ArrowDown'?1:choices.length-1))%choices.length;choices[next]?.focus();}}
   else if(event.key==='Escape'||event.key==='ArrowLeft'&&depth>0){event.preventDefault();if(depth>0){trim(depth);trigger?.focus();}else close(true);}
   else if(event.key==='Tab'){close(true);}
  });
 }
 const anchor=options.target.getBoundingClientRect();show(options.items,0,options.point??{x:anchor.left,y:anchor.bottom});
 document.addEventListener('pointerdown',event=>{if(!levels.some(level=>level.menu.contains(event.target as Node)))close(false);},{capture:true,signal:events.signal});
 window.addEventListener('blur',()=>close(false),{signal:events.signal});
 window.addEventListener('resize',()=>close(true),{signal:events.signal});
 return {close};
}

/** Capture the keyboard event before xterm or the browser can consume it. */
export function bindContextMenu(target:HTMLElement,build:(event:MouseEvent|KeyboardEvent)=>Omit<ContextMenuOptions,'target'|'point'>|undefined){
 const open=(event:MouseEvent|KeyboardEvent)=>{
  if(event instanceof KeyboardEvent&&!contextMenuKey(event))return;
  const options=build(event);if(!options)return;
  event.preventDefault();event.stopImmediatePropagation();
  openContextMenu({...options,target,point:event instanceof MouseEvent?{x:event.clientX,y:event.clientY}:undefined});
 };
 target.addEventListener('contextmenu',open);target.addEventListener('keydown',open,true);
 return ()=>{target.removeEventListener('contextmenu',open);target.removeEventListener('keydown',open,true);};
}

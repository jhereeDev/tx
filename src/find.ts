import type {SearchAddon} from '@xterm/addon-search';
import type {Terminal} from '@xterm/xterm';
import {uiIcon} from './ui-icons';
/** The find bar of one terminal. It searches what the terminal still holds, from the newest line upwards. */
export function createFind(host:HTMLElement,terminal:Terminal,search:SearchAddon){
 let bar:HTMLElement|undefined,field:HTMLInputElement,state:HTMLElement;
 function go(newer:boolean,typing=false){
  const text=field.value;if(!text){terminal.clearSelection();state.textContent='';return;}
  const found=newer?search.findNext(text):search.findPrevious(text,{incremental:typing});state.textContent=found?'':'Not found';
 }
 function close(){if(!bar)return;bar.remove();bar=undefined;terminal.focus();}
 function open(){
  if(bar){field.focus();field.select();return;}
  bar=document.createElement('div');bar.className='terminal-find';bar.setAttribute('role','search');
  field=document.createElement('input');field.type='text';field.spellcheck=false;field.placeholder='Find in terminal';field.setAttribute('aria-label','Find in terminal');
  state=document.createElement('span');state.setAttribute('role','status');
  const button=(icon:Parameters<typeof uiIcon>[0],label:string,run:()=>void)=>{const b=document.createElement('button');b.type='button';b.className='icon-button';b.title=label;b.setAttribute('aria-label',label);b.append(uiIcon(icon));b.onclick=run;return b;};
  const older=button('down','Older match (Enter)',()=>go(false));older.classList.add('up');
  bar.append(field,state,older,button('down','Newer match (Shift+Enter)',()=>go(true)),button('close','Close (Escape)',close));
  field.oninput=()=>go(false,true);
  // Nothing typed here may reach the terminal or the shortcuts of TX.
  bar.onkeydown=e=>{e.stopPropagation();if(e.isComposing)return;if(e.key==='Escape'){e.preventDefault();close();}else if(e.key==='Enter'&&e.target===field){e.preventDefault();go(e.shiftKey);}else if(e.ctrlKey&&e.key.toLowerCase()==='f'){e.preventDefault();field.select();}};
  host.append(bar);const chosen=terminal.getSelection();if(chosen&&!/[\r\n]/.test(chosen)&&chosen.length<200)field.value=chosen;
  field.focus();field.select();
 }
 return {open,close};
}

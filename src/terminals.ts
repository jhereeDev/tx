import {bindContextMenu,type ContextEntry} from './context-menu';
import {fileLinks} from './links';
import {createDialog,labelledInput} from './ui';
import {uiIcon} from './ui-icons';
import {bypasses,isAiCommand} from './launch';
import {plainText} from './paste';
import {acceptsMessage,classify,saveGrokUnknownShape,statusLabel,type AgentStatus} from './agent-status';
import {invoke,Channel} from '@tauri-apps/api/core';
import type {Terminal} from '@xterm/xterm';import type {FitAddon} from '@xterm/addon-fit';import type {Profile,Settings} from './settings';
import {aiIcon} from './ai-icons';
import {ROWS,createAiChat,followLive,type AiChat,type Hooks as ChatHooks} from './ai-chat';
import {arranged,bindDrag,type Place} from './arrange';
import {createWatch,latest,spread,type WatchHooks} from './watch';
import {quietText} from './quiet';
/** watch: a card for every AI, and one of them large when the user opens it. */
export type Split='none'|'columns'|'rows'|'grid'|'watch';
/**
 * launching: start_terminal was called and has not answered, so the backend may or may not know this id.
 * launched: it answered with success. closing: remove the tab once nothing is left running.
 */
export type Item={/** The user's last message from the chat. Its own lines on the screen are not a question of the AI. */said?:string;/** Its conversation as messages, over the terminal. */chat?:AiChat;/** The last character they typed. */typed?:string;/** The user typed something here that was not sent yet, as far as TX can tell. */draft?:boolean;/** Any letter since the last Enter or Ctrl+C, also at a question. */wrote?:boolean;/** When they last did anything here. */touched?:number;/** TX itself is typing. */own?:boolean;/** What is typed now may be written only as long as this holds, also when it had to wait in the queue. */guard?:()=>boolean;/** Something of it was not written any more. */dropped?:boolean;/** How many prompts the user sent here. Answers to questions do not count. */prompts?:number;/** One message at a time. */delivering?:boolean;displayName?:string;/** Open the find bar. */find?:()=>void;pasteText?:(text:string)=>Promise<boolean>;id:number;profile:Profile;host:HTMLElement;term?:Terminal;fit?:FitAddon;starting:boolean;running:boolean;cancelled:boolean;launching?:boolean;launched?:boolean;closing?:boolean;removed?:boolean;workspace:string;stopWarning?:string;cleanupConfirmed?:boolean;cleanupIncomplete?:boolean;stopping?:Promise<boolean>;pending:number;input:Promise<void>;resize:Promise<void>;closed?:string;error?:boolean;status:AgentStatus;title:string;progress?:boolean;used?:boolean;entered?:boolean;resumed?:number;exitCode?:number;conversation?:string;/** When the words of the work last changed. */activeAt?:number;/** When this terminal last wrote anything. *//** Why its last prompt has no undo. */noUndo?:string;wroteAt?:number;/** The last words that counted as activity. */seen?:string};
type Hooks={/** For the cards of all AIs. */watch?:WatchHooks;/** For the chat of an AI. */chat?:ChatHooks;/** The project whose terminals are on the screen. */work?:()=>string;/** Show another project, because a terminal of it is wanted. */reveal?:(work:string)=>void;/** The order changed. */moved?:()=>void;onNewTerminal?:()=>void|Promise<void>;canStart?:()=>boolean;onSplitAccount?:(item:Item)=>Promise<void>;/** One AI may hand out work without the limit of messages. */canLead?:(item:Item)=>boolean;leads?:(item:Item)=>boolean;onLead?:(item:Item)=>void;canSplitAccount?:(item:Item)=>boolean;onToggleMaximized?:()=>void;isMaximized?:()=>boolean;panel?:()=>{position:'left'|'right'|'bottom';alignment:'center'|'justify'};onMovePanel?:(position:'left'|'right'|'bottom')=>void;onAlignPanel?:(alignment:'center'|'justify')=>void;onHidePanel?:()=>void;workspace?:()=>string;checkpoint?:(item:Item,text:string)=>void;gridOpened?:()=>void;notice:(message:unknown,error?:boolean)=>void;changed:()=>void;activity:()=>void;confirm:(message:string,yes?:string,title?:string)=>Promise<boolean>;openFile:(path:string,line?:number,column?:number)=>void;status?:(item:Item,previous:AgentStatus)=>void;exited?:(item:Item)=>void;reopen?:(item:Item)=>void;conversation?:(item:Item)=>void;offerCopy?:(who:string,text:string)=>void;picture?:(item:Item,file:File)=>void;openSite?:(url:string)=>void;/** The user pressed Enter in this terminal, outside a question. */asked?:(item:Item)=>Promise<void>|undefined};
const MAX_INPUT=256*1024;
/** Drop everything a terminal could act on; an embedded ESC [ 201 ~ would end the paste early. Tabs and line breaks stay. */
/** Why context cannot be inserted now, or undefined. Without bracketed paste a shell would run each line. */
/** Keeps `draft` right. Reports the terminal sends by itself, such as focus or colors, are not typing. */
function noteTyping(item:Item,data:string){
 const own=data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[M[\s\S]{3}|\x1b\[(?:[<?>=][\d;]*[ -/]*[@-~]|[\d;]+[ -/]*[Rcnty]|[IO])/g,'');
 if(!own)return;
 item.touched=Date.now();
 if(/[\r\x03]$/.test(own))item.wrote=false;else if(/[^\x00-\x1f\x7f]/.test(own))item.wrote=true;
 // An answer to a question on the screen is not the beginning of a prompt.
 if(item.status==='waiting'){item.draft=false;return;}
 // Enter sends it, Ctrl+C clears it. With Shift or Alt, or after a backslash, Enter is only a new line. Up and
 // down can bring back an earlier prompt.
 const after=item.typed??'';item.typed=own.at(-1);
 if(own.endsWith('\x03')||own.endsWith('\r')&&!/[\x1b\\]$/.test(own.length>1?own.slice(0,-1):after))item.draft=false;
 else if(/\x1b(?:\[|O)[AB]|\x1b\[200~|[\r\n]/.test(own)||/[^\x00-\x1f\x7f]/.test(own.replace(/\x1b(?:\[[\d;]*[ -/]*[@-~]|O.|.)/g,'')))item.draft=true;
}
function refusal(item?:Item){
 if(!item||item.removed||item.closing||item.cancelled||!item.running)return'Select a running terminal first.';
 if(item.starting||!item.term)return'Wait until the terminal has started.';
 if(!item.term.modes.bracketedPasteMode)return`${item.profile.label} does not accept safe multi-line paste. Start an agent in it first, or copy the text yourself.`;
}
export function createTerminals(host:HTMLElement,tabs:HTMLElement,hooks:Hooks,settings:()=>Settings){
 const items:Item[]=[];let active:number|undefined;let split:Split='none';/** The AI that is large beside the cards. */let big:number|undefined;let zoom=false;let build:Promise<number|null>|undefined;let serial=Date.now()*1000+Math.floor(Math.random()*1000);
 /** The terminals of the project on the screen. The others go on running. */
 const workOf=(item:Item)=>item.profile.work??'',seen=()=>items.filter(t=>workOf(t)===(hooks.work?.()??''));
 const name=(item:Item)=>item.displayName??item.profile.label;
 /** The chat lies over its terminal, so it takes the keys while it is shown. */
 const focusOn=(item?:Item)=>{if(item&&!item.chat?.focus())item.term?.focus();};
 followLive(id=>items.find(t=>t.id===id)?.chat);
 function restore(item:Item,tab=false){
  if(!item.removed&&items.includes(item)){if(tab){const button=tabs.querySelector<HTMLButtonElement>(`[data-terminal="${item.id}"]`);if(button){button.focus();return;}}focusOn(item);}
  else{const next=current();if(next)focusOn(next);else{tabs.tabIndex=0;tabs.focus();}}
 }
 function rename(item:Item){
  const field=labelledInput('Terminal name',{value:name(item)});field.input.maxLength=100;
  const dialog=createDialog({title:'Rename Terminal',body:field.field,actions:[{id:'terminal-rename-cancel',label:'Cancel',cancel:true},{id:'terminal-rename-save',label:'Rename',run:()=>{
   if(item.removed||!items.includes(item))throw Error('This terminal has closed.');
   const value=field.input.value.trim();if(!value||/[\x00-\x1f\x7f]/.test(value))throw Error('Enter a terminal name without control characters.');
   item.displayName=value;render();
  }}],onClose:()=>{field.destroy();dialog.destroy();restore(item,true);}});dialog.open(field.input);
 }
 function menuItems(item?:Item,tab=false):ContextEntry[]{
  const exists=()=>!!item&&!item.removed&&items.includes(item);
  const ready=()=>exists()&&!!item!.term;
  const live=()=>ready()&&!!item!.running&&!item!.starting&&!item!.closing&&!item!.cancelled;
  const canStart=()=>hooks.canStart?.()!==false&&seen().length<settings().terminal.maxSessions;
  const entries:ContextEntry[]=[];
  if(item)entries.push({id:'terminal-split',label:'Split',enabled:()=>exists()&&canStart()&&(isAgent(item)||item.profile.accountId?hooks.canSplitAccount?.(item)===true:!item.profile.login),run:async()=>{
   if(isAgent(item)||item.profile.accountId){await hooks.onSplitAccount?.(item);return;}
   const fresh=await spawn(structuredClone(item.profile));if(fresh?.running&&!fresh.removed)arrange('columns');
  }});
  if(hooks.onNewTerminal)entries.push({id:'terminal-new',label:'New Terminal',enabled:canStart,run:()=>hooks.onNewTerminal?.()});
  if(item){
   entries.push({separator:true});
   const selected=item.term?.getSelection()??'';
   entries.push({id:'terminal-copy',label:'Copy',shortcut:'Ctrl+C',enabled:()=>ready()&&!!selected,run:()=>navigator.clipboard.writeText(selected)},
    {id:'terminal-paste',label:'Paste',shortcut:'Ctrl+V',enabled:live,run:async()=>{const text=await navigator.clipboard.readText();if(live())await item.pasteText?.(text);}},
    {id:'terminal-find',label:'Find…',shortcut:'Ctrl+F',enabled:ready,run:()=>item.find?.()},
    {id:'terminal-select-all',label:'Select All',enabled:ready,run:()=>item.term?.selectAll()});
   if(tab)entries.push({id:'terminal-rename',label:'Rename...',enabled:exists,run:()=>rename(item)});
   if(hooks.canLead?.(item))entries.push({id:'terminal-lead',label:'Let this AI lead the others',checked:hooks.leads?.(item)===true,enabled:exists,run:()=>hooks.onLead?.(item)});
   entries.push({separator:true},{id:'terminal-clear',label:'Clear',enabled:ready,run:()=>item.term?.clear()},
    {separator:true},{id:'terminal-kill',label:'Kill Terminal',enabled:()=>exists()&&!item.closing,run:()=>remove(item)});
  }
  if(hooks.onToggleMaximized)entries.push({separator:true},{id:'terminal-maximize',label:hooks.isMaximized?.()?'Restore Panel Size':'Maximize Panel Size',run:()=>hooks.onToggleMaximized?.()});
  if(hooks.onMovePanel)entries.push({id:'terminal-position',label:'Panel Position',children:()=>(['left','right','bottom'] as const).map(position=>({id:'panel-'+position,label:position[0].toUpperCase()+position.slice(1),checked:hooks.panel?.().position===position,run:()=>hooks.onMovePanel?.(position)}))});
  if(hooks.onAlignPanel)entries.push({id:'terminal-align',label:'Align Panel',children:()=>([['center','Center (under the editor)'],['justify','Justify (full width)']] as const).map(([alignment,label])=>({id:'align-'+alignment,label,checked:hooks.panel?.().position==='bottom'&&hooks.panel().alignment===alignment,run:()=>hooks.onAlignPanel?.(alignment)}))});
  if(hooks.onHidePanel)entries.push({id:'terminal-hide',label:'Hide Panel',shortcut:'Ctrl+J',run:()=>hooks.onHidePanel?.()});
  return entries;
 }
 bindContextMenu(tabs,event=>{if((event.target as HTMLElement).closest('[data-terminal]'))return;return{items:menuItems(),label:'Terminal actions',notice:error=>hooks.notice(error,true),restoreFocus:()=>{tabs.tabIndex=0;tabs.focus();}};});
 // The bar above the tabs belongs to the panel too. Its own buttons keep their keyboard behavior.
 const bar=tabs.parentElement?.querySelector<HTMLElement>(':scope>.terminal-toolbar');
 if(bar)bindContextMenu(bar,event=>event instanceof KeyboardEvent?undefined:{items:menuItems(),label:'Terminal actions',notice:error=>hooks.notice(error,true),restoreFocus:()=>{const item=current();if(item)restore(item);}});
 const current=()=>items.find(t=>t.id===active);const alive=()=>items.filter(t=>t.running||t.starting);
 const fitOne=(item:Item)=>{if(!item.term||!item.host.clientWidth||!item.host.clientHeight)return;item.fit?.fit();if(item.running&&!item.starting){const rows=item.term.rows,cols=item.term.cols;item.resize=item.resize.then(()=>item.running?invoke<void>('terminal_resize',{id:item.id,rows,cols}):undefined).catch(e=>hooks.notice(e,true));}};
 const watch=createWatch(host,{lead:()=>hooks.watch?.lead?.(),limit:t=>hooks.watch?.limit?.(t)??'',used:t=>hooks.watch?.used?.(t),pace:t=>hooks.watch?.pace?.(t)??'',quiet:t=>quietOf(t),name:t=>name(t),screen:t=>bottomRows(t,48),open:t=>{big=t.id;active=t.id;render();focusOn(t);},all:()=>{big=undefined;render();}});
 setInterval(()=>watch.paint(),1000);
 let frame=0;const fit=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>items.forEach(fitOne));};
 new ResizeObserver(fit).observe(host);
 const isAgent=(item:Item)=>isAiCommand(item.profile.command);
 function paintStatus(item:Item){
  item.host.dataset.status=item.status;
  const chip=item.host.querySelector<HTMLElement>('.pane-status');
  if(chip&&chip.dataset.status!==item.status){chip.dataset.status=item.status;chip.textContent=statusLabel[item.status];}
  const tab=tabs.querySelector<HTMLElement>(`[data-terminal="${item.id}"]`);if(tab)tab.dataset.status=item.status;
 }
 /** The last lines with text on the live screen; scrolled-back history may show old questions. */
 function bottomRows(item:Item,most=16){const lines:string[]=[],term=item.term;if(!term)return'';const buffer=term.buffer.active;
  for(let i=buffer.baseY+term.rows-1;i>=buffer.baseY&&lines.length<most;i--){const line=buffer.getLine(i)?.translateToString(true)??'';if(line.trim())lines.unshift(line);}
  return lines.join('\n');
 }
 /** A message such as "1. Add a button" looks like a choice while it stands in the box or above the answer. */
 function withoutSaid(item:Item,screen:string,most=16){
  // Only the whole message behind its mark, or, while TX pastes a long one, its end from the first of all rows on. The same words elsewhere can be a real question.
  const said=item.said?.replace(/\s+/g,'');if(!said)return screen;const lines=screen.split('\n'),parts=lines.map(l=>/^(\s*[│┃║]?\s*)([❯›>](?=\s|$))?(.*?)[\s│┃║]*$/.exec(l)!),words=parts.map(p=>p[3].replace(/\s+/g,''));
  for(let i=0;i<lines.length;i++){
   if(i&&!parts[i][2])continue;let all='',end=i;
   while(end<lines.length&&(end===i||!parts[end][2])&&said.includes(all+words[end]))all+=words[end++];
   if(!all||!(parts[i][2]&&all===said||!i&&!!item.delivering&&lines.length>=most&&said.endsWith(all)))continue;
   for(let n=i;n<end;n++)lines[n]=parts[n][1]+(parts[n][2]??'');i=end-1;
  }
  return lines.join('\n');
 }
 /** What stands in the message box, as one line. Empty for an empty box. */
 const boxText=(item:Item)=>(/^\s*[│┃║]?\s*[❯›>](?=\s|$)(.*?)[\s│┃║]*$/.exec(bottomRows(item).split('\n').filter(l=>/^\s*[│┃║]?\s*[❯›>](?:\s|$)/.test(l)).at(-1)??'')?.[1]??'').trim();
 /** The message box with every row below its mark: a long text is folded into several parts over more than one row. */
 const boxRows=(item:Item)=>{const rows=bottomRows(item).split('\n'),at=rows.map(l=>/^\s*[│┃║]?\s*[❯›>](?:\s|$)/.test(l)).lastIndexOf(true);if(at<0)return'';const end=rows.findIndex((l,i)=>i>at&&/^\s*[└╰╚─═]/.test(l));return rows.slice(at,end<0?undefined:end).join('\n');};
 /** Nothing but a faint suggestion stands in the message box. Keys alone do not tell: Enter can also pick a file name. */
 function emptyBox(item:Item){
  const term=item.term;if(!term)return false;const buffer=term.buffer.active;
  for(let y=buffer.baseY+term.rows-1;y>=buffer.baseY;y--){
   const line=buffer.getLine(y),box=/^\s*[│┃║]?\s*[❯›>](?=\s|$)/.exec(line?.translateToString(true)??'');if(!line||!box)continue;
   // Beyond the last column a line keeps what was there before the pane became narrower.
   const from=box[0].length,shown=(x:number)=>line.getCell(x)?.getChars().trim();
   let first=from;while(first<term.cols&&!shown(first))first++;
   // Without the focus Claude draws the first letter of its faint suggestion like normal text.
   if(item.profile.command!=='grok'&&!item.draft&&!item.wrote&&shown(first+1)&&line.getCell(first+1)?.isDim())first++;else first=from;
   for(let x=first;x<Math.min(line.length,term.cols);x++){const cell=line.getCell(x),text=cell?.getChars().trim();if(cell&&text&&!/^[│┃║]$/.test(text)&&!cell.isDim()&&!(item.profile.command!=='grok'&&cell.isInverse()))return false;}
   // A boxed prompt can wrap onto more lines. Ignore only its enclosing border, never words
   // on a continuation row. An incomplete or unfamiliar box is not proof that it is empty.
   if(/^\s*[│┃║]/.test(box[0])){
    let closed=false;
    for(let row=y+1;row<buffer.baseY+term.rows;row++){
     const next=buffer.getLine(row),text=next?.translateToString(true)??'';
     if(/^\s*[╰└╚][─━═][^\n]*[╯┘╝]\s*$/.test(text)){closed=true;break;}
     if(!text.trim())continue;
     if(!/^\s*[│┃║]/.test(text))break;
     for(let x=0;x<Math.min(next!.length,term.cols);x++){
      const cell=next!.getCell(x),chars=cell?.getChars().trim();
      if(chars&&!/^[│┃║]$/.test(chars)&&!cell?.isDim())return false;
     }
    }
    // Older single-line screens have only the prompt row; keep that known shape.
    if(!closed&&bottomRows(item).split('\n').at(-1)!==line.translateToString(true))return false;
   }
   return true;
  }
  return false;
 }

 function quietOf(item:Item){return quietText({status:item.status,limited:!!hooks.watch?.limit?.(item),progress:item.progress,wroteAt:item.wroteAt,activeAt:item.activeAt});}
 function noteActivity(item:Item){
  if(!isAgent(item)||!item.term)return;
  const title=item.title.replace(/^[^\p{L}\p{N}]+/u,'');
  const mark=latest(bottomRows(item,48)).join('\n')+'\n'+title+'\n'+item.status;
  if(item.seen!==mark){item.seen=mark;item.activeAt=Date.now();}
  else if(!item.activeAt)item.activeAt=Date.now();
 }
 function updateStatus(item:Item){
  if(item.removed)return;
  let next:AgentStatus=item.starting?'starting':!item.running?'exited':'ready';
  if(next==='ready'&&isAgent(item)&&item.term){
   const lines=withoutSaid(item,bottomRows(item));
   next=classify({title:item.title,screen:lines,progress:item.progress});
   if(next==='unknown'&&item.profile.command==='grok'){try{saveGrokUnknownShape(bottomRows(item,12),localStorage);}catch{/* Local storage may be unavailable. */}}
  }
  noteActivity(item);
  if(next===item.status){paintStatus(item);return;}
  const previous=item.status;item.status=next;paintStatus(item);hooks.status?.(item,previous);
 }
 setInterval(()=>{for(const item of items)if(item.running||item.starting)updateStatus(item);},500);
 /** Tabs, panes and the AI list all follow the order of `items`. */
 function move(id:number,target:number,place:Place){const at=(n:number)=>items.findIndex(t=>t.id===n),next=arranged(items,at(id),at(target),place);if(next.every((t,i)=>t===items[i]))return;items.splice(0,items.length,...next);render();hooks.moved?.();}
 /** moveBefore keeps focus and scroll position. Without it, focus is given back. */
 function placePanes(){
  let after:HTMLElement|null=null;
  for(const {host:pane} of [...items].reverse()){
   if(pane.nextElementSibling!==after){const focused=pane.contains(document.activeElement)?document.activeElement as HTMLElement:undefined,parent=host as HTMLElement&{moveBefore?:(node:Node,child:Node|null)=>void};
    if(parent.moveBefore&&pane.isConnected)parent.moveBefore(pane,after);else host.insertBefore(pane,after);
    if(focused&&document.activeElement!==focused)focused.focus();}
   after=pane;
  }
 }
 function render(){tabs.replaceChildren();host.querySelectorAll('.terminal-divider').forEach(e=>e.remove());placePanes();const list=seen();if(!list.some(t=>t.id===active))active=list.at(-1)?.id;const visible=zoom?'none':split;
 if(!list.some(t=>t.id===big))big=undefined;const watching=visible==='watch',places=spread(list.length,list.length<=1?1:list.length<=4?2:3);
 host.dataset.split=visible;host.toggleAttribute('data-big',watching&&big!==undefined);watch.show(watching,list,big);
 host.style.setProperty('--grid-cols',String(places.tracks));
 host.style.setProperty('--grid-rows',String(places.rows));
 for(const item of items){if(!list.includes(item))item.host.hidden=true;}
 for(const [index,item] of list.entries()){item.host.style.setProperty('--span',String(places.span(index)));item.host.hidden=watching?item.id!==big:visible==='none'&&item.id!==active;item.host.classList.toggle('active',item.id===active);
 const focus=item.host.querySelector<HTMLButtonElement>('.pane-focus')!;
 focus.hidden=split==='none'||list.length<2;
 item.host.querySelector<HTMLElement>('.pane-reopen')!.hidden=!isAgent(item)||!!item.profile.login||item.running||item.starting||item.cleanupConfirmed===false;
 focus.textContent=watching?'Show all':zoom?'Restore':'Expand';
 focus.title=watching?'Back to all AIs on one screen':(zoom?'Restore layout':'Expand '+name(item));item.host.querySelector<HTMLElement>('.pane-label')!.textContent=name(item);
 const tab=document.createElement('button');tab.className='terminal-tab'+(item.id===active?' selected':'');tab.textContent=`${name(item)} ${item.starting?'◌':item.running?'●':'○'}`;{const mark=aiIcon(item.profile.command,13);if(mark)tab.prepend(mark);}tab.title=item.profile.command+' '+item.profile.args.join(' ');tab.dataset.terminal=String(item.id);bindContextMenu(tab,()=>({items:menuItems(item,true),label:'Terminal actions',notice:error=>hooks.notice(error,true),restoreFocus:()=>restore(item,true)}));tab.onclick=()=>{active=item.id;render();focusOn(item);};const close=document.createElement('button');close.append(uiIcon('close'));close.setAttribute('aria-label',`Close terminal ${name(item)}`);close.onclick=()=>void remove(item);const wrapper=document.createElement('span');wrapper.append(tab,close);tabs.append(wrapper);bindDrag(tab,wrapper,{id:item.id,mode:'x',targets:()=>[...tabs.querySelectorAll<HTMLElement>('[data-terminal]')].map(t=>({id:Number(t.dataset.terminal),element:t.parentElement!})),drop:(target,place)=>move(item.id,target,place)});}if(visible==='columns'||visible==='rows')for(let i=0;i<list.length-1;i++){
 const left=list[i].host,right=list[i+1].host,divider=document.createElement('div');divider.className='terminal-divider';divider.tabIndex=0;divider.setAttribute('role','separator');divider.setAttribute('aria-label','Resize terminal split');divider.setAttribute('aria-orientation',split==='columns'?'vertical':'horizontal');left.after(divider);
 const resize=(delta:number)=>{const horizontal=split==='columns',a=horizontal?left.clientWidth:left.clientHeight,b=horizontal?right.clientWidth:right.clientHeight,total=a+b,min=horizontal?140:80,next=Math.max(min,Math.min(total-min,a+delta));left.style.flex=`${next} 1 0px`;right.style.flex=`${total-next} 1 0px`;fit();};
 divider.onkeydown=e=>{if(['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(e.key)){e.preventDefault();resize(['ArrowLeft','ArrowUp'].includes(e.key)?-16:16);}};
 divider.onpointerdown=e=>{e.preventDefault();divider.setPointerCapture(e.pointerId);let last=split==='columns'?e.clientX:e.clientY;divider.onpointermove=m=>{const next=split==='columns'?m.clientX:m.clientY;resize(next-last);last=next;};divider.onpointerup=()=>{divider.onpointermove=null;divider.releasePointerCapture(e.pointerId);};divider.onpointercancel=()=>{divider.onpointermove=null;};};
 }items.forEach(updateStatus);hooks.changed();fit();}
 /** Stop a session. While its start is unanswered the backend may not know it yet, so spawn stops it again afterwards. */
 function stopItem(item:Item,drain=false):Promise<boolean>{
  if(item.stopping)return item.stopping;
  const work=async()=>{
   if(!item.running&&!item.starting)return item.cleanupConfirmed!==false;
   item.cancelled=true;
   if(!item.launching&&!item.launched){item.running=false;item.starting=false;item.cleanupConfirmed=true;hooks.notice('Session stopped.');hooks.activity();render();return true;}
   try{
    const out=await invoke<{state:string;warning:string|null;cleanupConfirmed:boolean}>('stop_terminal',{id:item.id,drain});
    if(item.launching||out.state==='cancelling'){hooks.notice('Cancelling terminal startup…');return false;}
    item.running=false;item.starting=false;
    // A later empty stop reply must never erase an earlier cleanup failure.
    item.cleanupIncomplete ||= out.cleanupConfirmed!==true;
    item.cleanupConfirmed=!item.cleanupIncomplete;
    if(!item.cleanupConfirmed)item.stopWarning??=out.warning??'Process cleanup could not be confirmed.';
    if(out.warning)hooks.notice(out.warning,true);else hooks.notice(item.closed??'Session stopped.',item.error);
    hooks.checkpoint?.(item,snapshot(item));hooks.activity();return item.cleanupConfirmed;
   }catch(e){item.cleanupConfirmed=false;item.stopWarning??=String(e);hooks.checkpoint?.(item,snapshot(item));hooks.notice(e,true);return false;}finally{render();}
  };
  item.stopping=work().finally(()=>{item.stopping=undefined;});return item.stopping;
 }
 function discard(item:Item){
  if(item.removed)return;
  item.removed=true;item.chat?.dispose();item.term?.dispose();item.host.remove();
  const index=items.indexOf(item);if(index>=0)items.splice(index,1);
  if(active===item.id){active=seen().at(-1)?.id;zoom=false;}
  if(seen().length<2)zoom=false;
  if(!items.length)split='none';
  render();
 }
 async function remove(item:Item){
  // Already stopped, but not confirmed clean. Asking the backend again changes nothing, so the user decides.
  if(!item.running&&!item.starting&&item.cleanupConfirmed===false){
   if(await hooks.confirm(`${item.stopWarning??'Process cleanup could not be confirmed.'}\n\nProcesses of ${name(item)} may still be running. Close this terminal anyway?`,'Close anyway','Close this terminal?')&&!item.running&&!item.starting)discard(item);
   return;
  }
  if((item.running||item.starting)&&!(await hooks.confirm(`Stop ${name(item)} and close this terminal?`,'Stop and close','Stop this AI?')))return;
  if(item.removed||!items.includes(item))return;item.closing=true;const stopped=await stopItem(item);
  if(stopped&&!item.running&&!item.starting)discard(item);
  else if(!item.launching)item.closing=false; // Stopping failed: keep the tab so it can be retried.
 }
 /** The user gave this AI something to do, here or from their phone. */
 function submitted(item:Item){item.entered=true;item.prompts=(item.prompts??0)+1;}
 /** Interrupt only the present work. The AI stays open. A late Escape is dropped if it is no longer working. */
 async function interrupt(id:number, still:()=>boolean){
  const item=items.find(t=>t.id===id);
  if(!item||item.removed||(!item.running&&!item.starting))return 'gone';
  updateStatus(item);
  if(!still()||item.status!=='working')return 'idle';
  item.own=true;item.dropped=false;
  item.guard=()=>{updateStatus(item);return still()&&!item.removed&&!!item.running&&item.status==='working';};
  try{input(item,'\x1b');}finally{item.own=false;}
  await item.input;
  item.guard=undefined;
  return item.dropped?'idle':'typed';
 }
 /** Claude's own dictation listens while Space repeats in its box. TX repeats it for as long as the talk key is down.
  * `listening` tells once whether Claude really records. If it does not, the spaces are taken back. */
 function dictate(id:number,listening:(yes:boolean)=>void,silent:()=>void=()=>{}):{stop:(use:boolean)=>void}|undefined{
  const item=items.find(t=>t.id===id);if(!item?.running||!item.term||item.profile.command!=='claude'||item.workspace.startsWith('wsl://'))return;
  updateStatus(item);if(item.status==='waiting')return;
  const drafted=!!item.draft,hears=()=>/listening(…|\.\.\.)/i.test(bottomRows(item)),deaf=()=>/No audio detected from microphone/i.test(bottomRows(item)),from=performance.now();let sent=0,seen=false,over=false;
  // Space would choose an answer if a question comes up meanwhile.
  const safe=()=>{updateStatus(item);return!item.removed&&!!item.running&&item.status!=='waiting';};
  const type=(data:string)=>{item.own=true;item.guard=safe;try{input(item,data);}finally{item.own=false;item.guard=undefined;}};
  const end=()=>{over=true;clearInterval(timer);};
  const back=()=>{if(sent&&safe())type('\x7f'.repeat(sent));item.draft=drafted;};
  const tick=()=>{
   if(over)return;if(!safe()){end();if(!seen)listening(false);return;}
   if(!seen&&hears()){seen=true;listening(true);}
   if(!seen&&performance.now()-from>2500){end();back();listening(false);return;}
   // One at a time, or a slow terminal would still get spaces after the key is up.
   if(!item.pending){type(' ');sent++;}
  };
  const timer=window.setInterval(tick,33);tick();
  return{stop:use=>{if(over)return;end();if(!seen&&hears())seen=true;
   if(!seen){back();return;}
   // Escape drops the recording. Only while Claude shows that it records, or it would stop the AI.
   if(!use){if(hears()&&safe())type('\x1b');item.draft=drafted;return;}
   item.draft=true;
   // Claude says so only after the key is up. An older line of the same words does not count.
   if(!deaf())void(async()=>{for(let i=0;i<40;i++){await new Promise(done=>setTimeout(done,150));if(item.removed||!item.running)return;if(deaf()){item.draft=drafted;silent();return;}}})();}};
 }
 function input(item:Item,data:string){if(!item.running&&!item.starting)return;let before:Promise<void>|undefined;
  if(!item.own)noteTyping(item,data);/* The user's own Enter, not an answer to a question: it starts a new exchange between AIs. */if(data==='\r'&&!item.own&&item.status!=='waiting'){submitted(item);before=hooks.asked?.(item);}if(!item.used&&data.includes('\r')){item.used=true;hooks.changed();}if(item.pending+data.length>MAX_INPUT){hooks.notice('Input queue full; paste a smaller block.',true);return;}item.pending+=data.length;const guard=item.guard,ends=()=>{if(item.cancelled)return true;if(!guard||guard())return false;item.dropped=true;return true;};item.input=item.input.then(async()=>{await before;if(ends())return;for(const chunk of data.match(/.{1,4096}/gsu)??[]){if(ends())return;const warning=await invoke<string|null>('terminal_write',{id:item.id,data:chunk});/* Once for each reason. An AI that never tells when it is done would say it at every prompt. */if(typeof warning==='string'&&warning&&item.noUndo!==warning){item.noUndo=warning;hooks.notice('This prompt cannot be undone: '+warning,true);}}}).catch(e=>{/* Whether it arrived is not known, so nobody may say it did. */item.dropped=true;hooks.notice(e,true);}).finally(()=>{item.pending-=data.length;});}
 async function spawn(given:Profile,resume?:number,strictResume=false){const profile:Profile={...given,work:given.work??hooks.work?.()??''};if(items.filter(t=>workOf(t)===profile.work).length>=settings().terminal.maxSessions){hooks.notice('Close a terminal tab before adding another.',true);return;}
  const panel=document.createElement('section');panel.className='terminal-pane';const label=document.createElement('div');label.className='terminal-pane-title';const labelText=document.createElement('span');labelText.className='pane-label';labelText.textContent=profile.label;const chip=document.createElement('span');chip.className='pane-status';const mark=aiIcon(profile.command);if(mark)label.append(mark);label.append(labelText,chip);if(bypasses(profile)){const mode=document.createElement('span');mode.className='pane-bypass';mode.textContent='Bypass';mode.title='This AI edits files and runs commands without asking.';label.append(mode);}const body=document.createElement('div');body.className='terminal-instance';panel.append(label,body);host.append(panel);
  const item:Item={status:'starting',title:'',id:++serial,profile:structuredClone(profile),host:panel,starting:true,running:true,cancelled:false,workspace:hooks.workspace?.()??'',used:resume!==undefined,resumed:resume,pending:0,input:Promise.resolve(),resize:Promise.resolve()};const focus=document.createElement('button');focus.className='pane-focus';focus.type='button';
  const expand=()=>{if(seen().length<2||split==='none')return;active=item.id;if(split==='watch'){big=undefined;render();return;}zoom=!zoom;render();focusOn(item);};
  bindDrag(label,panel,{id:item.id,mode:'swap',targets:()=>zoom||split==='none'||split==='watch'?[]:seen().map(t=>({id:t.id,element:t.host})),drop:(target,place)=>move(item.id,target,place)});
  focus.onclick=expand;label.ondblclick=e=>{if(e.target!==focus)expand();};const shut=document.createElement('button');shut.type='button';shut.className='pane-close';shut.append(uiIcon('close'));shut.setAttribute('aria-label',`Close ${profile.label}`);shut.title='Close this terminal';shut.onclick=()=>void remove(item);label.append(focus,shut);
  const reopen=document.createElement('button');reopen.className='pane-reopen';reopen.type='button';reopen.hidden=true;reopen.textContent='Reopen';reopen.title='Start this AI again in the same conversation';reopen.onclick=()=>hooks.reopen?.(item);focus.before(reopen);
  if(hooks.chat&&['claude','codex','grok'].includes(profile.command)&&!profile.login){
   item.chat=createAiChat({command:profile.command,bypass:bypasses(profile),id:item.id,host:panel,body,name:()=>name(item),choice:profile.accountId??profile.command,wsl:()=>item.workspace.startsWith('wsl://'),status:()=>item.status,visible:()=>!item.host.hidden&&host.clientHeight>0,
    screen:()=>bottomRows(item,ROWS),idle:()=>idle(item.id),alive:()=>!item.removed&&!item.closing&&item.running&&!item.starting,focus:()=>{active=item.id;render();focusOn(item);},fit:()=>fit(),
    // The same way as a prompt from the user's phone: a checkpoint first, and it goes out only into an empty message box.
    send:async(text,wanted)=>{const own=()=>wanted()&&!item.removed&&!item.closing&&!item.cancelled;if(!idle(item.id))return'refused';item.said=text;await hooks.asked?.(item);const got=await deliver(item.id,text,'Your message',own,own);if(got==='sent'){submitted(item);if(!item.used){item.used=true;hooks.changed();}}return got;},
    press:(key,seen)=>{const own=()=>!item.removed&&!item.closing;return press(item.id,key,()=>bottomRows(item,ROWS)===seen,async()=>own(),own);},
    stop:()=>{updateStatus(item);if(item.status!=='working')return;item.own=true;try{input(item,'\x1b');}finally{item.own=false;}}},hooks.chat);
   reopen.before(item.chat.swap);
  }
  bindContextMenu(body,()=>({items:menuItems(item),label:'Terminal actions',notice:error=>hooks.notice(error,true),restoreFocus:()=>restore(item)}));
  bindContextMenu(label,()=>({items:menuItems(item,true),label:'Terminal actions',notice:error=>hooks.notice(error,true),restoreFocus:()=>restore(item,true)}));
  items.push(item);if(workOf(item)===(hooks.work?.()??''))active=item.id;zoom=false;
  if(items.filter(t=>workOf(t)===profile.work).length===4&&profile.command!=='lazygit'&&split!=='watch'){split='grid';hooks.gridOpened?.();}
  // More than four terminals are too small to read. The user can go back to the grid.
  else if(split==='grid'&&!resume&&items.filter(t=>workOf(t)===profile.work&&isAgent(t)).length===5){split='watch';big=undefined;hooks.gridOpened?.();}
  panel.addEventListener('focusin',()=>{if(active!==item.id){active=item.id;render();}});render();
  let timeout:ReturnType<typeof setTimeout>|undefined;let toolsWarning:string|null=null,exitedEarly=false;
  try{const {createTerminal}=await import('./terminal-view');build??=invoke<number|null>('windows_build_number').catch(e=>{build=undefined;throw e;});const number=await build;if(item.removed)return;const made=createTerminal(body,m=>hooks.notice(m,true),number,hooks.confirm,settings().terminal.scrollback,isAgent(item)?file=>hooks.picture?.(item,file):undefined,()=>!item.removed&&item.running&&!item.starting&&!item.closing&&!item.cancelled,text=>hooks.offerCopy?.(name(item),text));item.term=made.terminal;item.fit=made.fit;item.pasteText=made.pasteText;item.find=made.find;item.term.onData(data=>input(item,data));
   item.term.onTitleChange(title=>{item.title=title.slice(0,200);
    // TX asks Codex to show its conversation id, so the same conversation can be reopened. Claude reports it through its own hook.
    const id=item.profile.command==='codex'&&!item.profile.login?/\b[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{1,12}/.exec(title)?.[0]:undefined;
    if(id&&id!==item.conversation){item.conversation=id;hooks.conversation?.(item);}});
   item.term.parser.registerOscHandler(9,data=>{const m=/^4;(\d)/.exec(data);if(m)item.progress=m[1]!=='0';return true;});
   let captureTimer:ReturnType<typeof setTimeout>|undefined;
   item.term.onWriteParsed(()=>{if(!hooks.checkpoint||captureTimer||!isAiCommand(item.profile.command)||item.profile.login)return;
     captureTimer=setTimeout(()=>{captureTimer=undefined;if(!item.removed)hooks.checkpoint?.(item,snapshot(item));},10000);
   });
   item.term.registerLinkProvider({provideLinks:(line,callback)=>{const text=item.term!.buffer.active.getLine(line-1)?.translateToString(true)??'';const links=[];for(const f of fileLinks(text))links.push({range:{start:{x:f.start+1,y:line},end:{x:f.start+f.length,y:line}},text:text.slice(f.start,f.start+f.length),activate:()=>hooks.openFile(f.path,f.line,f.column)});
    for(const site of text.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{1,5}(?:\/[^\s"'<>)\]]*)?/g))links.push({range:{start:{x:site.index+1,y:line},end:{x:site.index+site[0].length,y:line}},text:site[0],activate:()=>hooks.openSite?.(site[0])});
    callback(links);}});
   if(item.cancelled){item.running=false;item.starting=false;render();return;}item.fit.fit();
   // The backend pauses at 64 KiB unacknowledged. Report in groups so small redraws do not cost one call each.
   let parsed=0,ackTimer:ReturnType<typeof setTimeout>|undefined;
   const acknowledge=(length:number)=>{parsed+=length;const report=()=>{clearTimeout(ackTimer);ackTimer=undefined;const bytes=parsed;parsed=0;if(bytes&&item.running)void invoke('terminal_ack',{id:item.id,bytes}).catch(e=>hooks.notice(e,true));};if(parsed>=16384)report();else ackTimer??=setTimeout(report,12);};
   const output=new Channel<ArrayBuffer|number[]>();output.onmessage=bytes=>{
    if(item.removed||item.cancelled&&!item.running)return;
    // WebView IPC can deliver a byte array or an ArrayBuffer. Capture the count before xterm consumes it.
    const chunk=new Uint8Array(bytes),length=chunk.byteLength;
    if(!length)return;
    item.wroteAt=Date.now();hooks.activity();item.term!.write(chunk,()=>acknowledge(length));};
   const lifecycle=new Channel<{kind:string;exit_code?:number;message?:string}>();lifecycle.onmessage=e=>{if(profile.mcpLogin&&e.kind==='closed'){hooks.notice(e.exit_code===0?'Codex sign-in finished; use Check sign-in to confirm this connection.':'Codex sign-in did not finish; check this terminal and try again.',e.exit_code!==0);}item.closed=e.kind==='closed'?`Session exited with code ${e.exit_code}.`:`Terminal error: ${e.message}`;item.error=e.kind!=='closed';item.exitCode=e.exit_code;if(!item.starting)void stopItem(item,e.kind==='closed').then(clean=>{if(clean&&!item.removed&&!item.closing)hooks.exited?.(item);});};
  timeout=setTimeout(()=>void stopItem(item),15000);
   item.launching=true;
   try{toolsWarning=await invoke<string|null>('start_terminal',{id:item.id,profile:profile.command,args:profile.args,accountId:profile.accountId,login:profile.login,mcpLogin:profile.mcpLogin,resume:resume??null,strictResume,copy:profile.copy??null,at:profile.at??(profile.work&&!profile.copy&&!profile.accountId&&!isAiCommand(profile.command)&&profile.command!=='lazygit'?profile.work:null),work:profile.work&&isAiCommand(profile.command)&&!profile.login?profile.work:null,rows:item.term.rows,cols:item.term.cols,output,lifecycle});item.launched=true;}finally{item.launching=false;}
   item.starting=false;item.running=true;
   if(item.cancelled){if(!(await stopItem(item))&&item.running&&!item.stopWarning)await stopItem(item);}else if(item.closed){if(await stopItem(item,!item.error)&&!item.removed&&!item.closing)exitedEarly=true;}else{fitOne(item);focusOn(item);hooks.notice(toolsWarning??`Started ${profile.label}`,!!toolsWarning);}
  }catch(e){item.running=false;item.starting=false;if(item.cancelled){item.cleanupConfirmed=false;item.stopWarning=String(e);hooks.checkpoint?.(item,snapshot(item));}hooks.notice(e,true);}finally{clearTimeout(timeout);if(item.closing){if(item.running||item.cleanupIncomplete)item.closing=false;else discard(item);}render();}
  // It ended before its start was confirmed, such as a sign-in that was already complete.
  if(exitedEarly&&!item.removed)hooks.exited?.(item);
  return item;
 }
 function snapshot(item:Item):string{
  const buffer=item.term?.buffer.active;if(!buffer)return '';
  const lines:string[]=[];let size=0;
  for(let i=buffer.length-1;i>=0&&size<24000;i--){const line=buffer.getLine(i)?.translateToString(true)??'';lines.unshift(line);size+=line.length+1;}
  return plainText(lines.join('\n')).slice(-24000).trim();
 }
 /** Insert text without submitting it. Callers show the user what is inserted. */
 async function insert(id:number,text:string){
  const item=items.find(t=>t.id===id);if(!item)throw Error('That terminal is closed.');
  const clean=plainText(text);if(!clean.trim())throw Error('There is no text to insert.');
  if(clean.length>MAX_INPUT-16)throw Error('The selection exceeds the 256 KiB input limit.');
  if(item.term)await new Promise<void>(done=>item.term!.write('',done));
  updateStatus(item);const reason=refusal(item);if(reason)throw Error(reason);
  if(item.status==='waiting')throw Error(`${item.profile.label} is asking you a question. Answer it first, then send again.`);
  if(!acceptsMessage(bottomRows(item)))throw Error(`TX cannot see the message box of ${item.profile.label}.`);
  if(workOf(item)!==(hooks.work?.()??''))hooks.reveal?.(workOf(item));active=item.id;render();if(item.chat?.takes()){item.chat.insert(clean);return;}item.term!.paste(clean);item.term!.focus();
 }
 /** Whether an AI is idle with an empty message box, and the user is not busy there. */
 function idle(id:number){
  const item=items.find(t=>t.id===id);if(!item||refusal(item)||item.draft||item.pending||Date.now()-(item.touched??0)<2000)return false;
  updateStatus(item);return item.status==='ready'&&acceptsMessage(bottomRows(item))&&emptyBox(item);
 }
 /** A visible explanation uses the very same gates as idle(), without weakening them. */
 function deliveryReason(id:number){
  const item=items.find(t=>t.id===id);if(!item)return'that terminal is closed';
  const refused=refusal(item);if(refused)return refused;
  updateStatus(item);
  if(item.draft||!emptyBox(item))return'its box is not empty';
  if(item.pending)return'previous typing has not reached it yet';
  if(Date.now()-(item.touched??0)<2000)return'you are using its terminal';
  if(item.status!=='ready')return'TX cannot tell that it is ready';
  if(!acceptsMessage(bottomRows(item)))return'TX cannot safely recognize its input box';
  return undefined;
 }
 /**
  * Type a message and send it for the user, who allowed that with "AIs can talk" or asked TX to go on after a limit.
  * `refused`: nothing was typed. `pasted`: it stands in the prompt, and the Enter is left to the user.
  */
 async function deliver(id:number,text:string,what='A message from another AI',wanted:()=>boolean|Promise<boolean>=()=>true,/** The same at this very moment, as far as this window knows. */still?:()=>boolean):Promise<'refused'|'pasted'|'sent'>{
  const item=items.find(t=>t.id===id),clean=plainText(text);if(!item||item.delivering||!clean.trim()||clean.length>MAX_INPUT-16)return'refused';
  // A promise is no answer yet, so a caller whose question takes time says it apart.
  const now=still??(()=>wanted()===true);
  item.delivering=true;item.dropped=false;
  try{
   if(item.term)await new Promise<void>(done=>item.term!.write('',done));
   if(!await wanted()||!idle(id))return'refused';
   const own=(run:()=>void)=>{item.own=true;item.guard=still;try{run();}finally{item.own=false;item.guard=undefined;}},touched=item.touched;
   own(()=>item.term!.paste(clean));
   // A CLI may take an Enter that comes too soon for a part of the pasted text. Then TX waits until it sees the message
   // box: a screen it does not know can be a question. Meanwhile the user may have typed, sent it or called it off, and
   // this Enter must never answer or repeat anything.
   const lost=()=>/* A part of the text may be missing. */!!item.dropped||!!refusal(item)||!!item.draft||item.touched!==touched||item.status==='waiting'||item.status==='working';let stop=false;
   for(let i=0;i<25;i++){await new Promise(done=>setTimeout(done,i?100:400));updateStatus(item);if(!await wanted()){stop=true;break;}if(lost()||item.status==='ready')break;}
   // Grok 2.0.31 takes a long text in over more than a second, piece by piece, and swallows an Enter that comes in between.
   // So the box has to stand still for a while first.
   if(clean.length>1000&&!stop&&!lost()){let last='',since=Date.now();const until=Date.now()+10000;
    while(Date.now()<until&&Date.now()-since<1200){await new Promise(done=>setTimeout(done,100));if(item.term)await new Promise<void>(done=>item.term!.write('',done));updateStatus(item);if(!await wanted()){stop=true;break;}if(lost())break;const box=boxRows(item);if(box!==last){last=box;since=Date.now();}}}
   if(!stop&&!await wanted())stop=true;
   // The screen may have changed during that question, or the user called it off. Nothing is waited for between this look
   // and the Enter.
   if(item.term)await new Promise<void>(done=>item.term!.write('',done));updateStatus(item);
   if(stop||!now()||lost()||item.status!=='ready'){
    if(!item.removed&&item.status!=='working')hooks.notice(`${what} is in the prompt of ${name(item)}. Press Enter there to send it.`);return'pasted';}
   // The Enter may wait behind other input. When its turn comes, all of this has to hold once more.
   const enter=async()=>{if(!still){own(()=>input(item,'\r'));return true;}
    item.own=true;item.guard=()=>{updateStatus(item);return still()&&!lost()&&item.status==='ready';};try{input(item,'\r');}finally{item.own=false;item.guard=undefined;}await item.input;return!item.dropped;};
   // Then TX looks whether the text left the box. Only the same text, or the same with more of its pieces, in the box of an
   // idle AI gets another Enter, and only while nobody else typed there.
   const held=boxText(item),stands=()=>!!held&&!emptyBox(item)&&boxText(item).startsWith(held),mine=()=>!item.removed&&!lost()&&item.status==='ready'&&now();
   for(let press=0;press<3;press++){
    if(!await enter())return'pasted';if(!held)return'sent';
    let left=false;for(let i=0;i<12&&!left;i++){await new Promise(done=>setTimeout(done,100));if(item.term)await new Promise<void>(done=>item.term!.write('',done));if(item.removed)return'sent';updateStatus(item);left=!stands()||item.status!=='ready';}
    if(left||!mine()||!await wanted())return'sent';
    // The answer to that question may have taken time.
    if(item.term)await new Promise<void>(done=>item.term!.write('',done));updateStatus(item);if(!stands()||!mine())return'sent';
   }
   hooks.notice(`${what} is in the prompt of ${name(item)}. Press Enter there to send it.`,true);return'pasted';
  }finally{item.delivering=false;}
 }
 const PRESS:Record<string,string>={enter:'\r',esc:'\x1b',up:'\x1b[A',down:'\x1b[B'};
 /** One key as the answer to a question, from another device of the user. `same` says whether the question is still the
  *  one that device saw, `wanted` whether it may still answer. Between the last look and the key nothing is waited for. */
 async function press(id:number,key:string,same:()=>boolean,wanted:()=>Promise<boolean>,still:()=>boolean):Promise<string|undefined>{
  const item=items.find(t=>t.id===id),data=PRESS[key]??(/^[1-9yn]$/.test(key)?key:undefined);if(!item||data===undefined||item.delivering)return'This AI is busy.';
  item.delivering=true;
  try{
   if(item.term)await new Promise<void>(done=>item.term!.write('',done));
   if(!await wanted())return'This device may not type any more.';
   // From here to the key nothing is waited for.
   updateStatus(item);if(!still())return'This device may not type any more.';
   if(item.removed||item.closing||!item.running||item.starting)return'This AI is not open any more.';
   if(item.status!=='waiting')return'This AI does not ask anything now.';
   if(!same())return'The screen changed. Look again.';
   if(Date.now()-(item.touched??0)<1500)return'Somebody types on the PC right now.';
   const touched=item.touched;
   // The key may wait behind other input. It goes only to the question that the other device saw.
   item.own=true;item.guard=()=>{updateStatus(item);return still()&&item.status==='waiting'&&item.touched===touched&&same();};item.dropped=false;try{input(item,data);}finally{item.own=false;item.guard=undefined;}
   await item.input;return item.dropped?'It was not typed, or TX cannot tell. Look at the screen.':undefined;
  }finally{item.delivering=false;}
 }
 function arrange(mode:Split){zoom=false;split=mode;if(mode==='watch')big=undefined;if(mode==='grid'||mode==='watch')hooks.gridOpened?.();items.forEach(t=>t.host.style.flex='1 1 0px');render();}
 return {/** A prompt of the user that another device sent and that arrived. */submitted:(id:number)=>{const item=items.find(t=>t.id===id);if(item)submitted(item);},spawn,move,insert,idle,deliveryReason,deliver,press,arrange,split:()=>split,discard:(id:number)=>{const item=items.find(t=>t.id===id);if(item&&!item.running&&!item.starting&&item.cleanupConfirmed!==false)discard(item);},
 focus:(id:number)=>{const item=items.find(t=>t.id===id);if(!item)return;if(workOf(item)!==(hooks.work?.()??''))hooks.reveal?.(workOf(item));active=id;if(split==='watch')big=id;render();focusOn(item);},
 zoom:()=>{if(seen().length<2)return false;if(split==='none'){arrange(seen().length>2?'grid':'columns');focusOn(current());return false;}if(split==='watch'){big=big===undefined?active:undefined;render();if(big!==undefined)focusOn(current());return big!==undefined;}zoom=!zoom;render();focusOn(current());return zoom;},
 snapshot:(id:number)=>{const item=items.find(t=>t.id===id);return item?snapshot(item):'';},sessions:()=>[...items],
 stopForSwitch:async(id:number)=>{const item=items.find(t=>t.id===id);if(!item)throw Error('Source terminal is no longer available.');if(!(await stopItem(item)))throw Error('Source cleanup is not confirmed. No successor was started. '+(item.stopWarning??'Wait for startup cancellation.'));},
 replaceStopped:async(id:number,profile:Profile,resume?:number)=>{
  const item=items.find(t=>t.id===id);if(!item||item.running||item.starting||item.cleanupConfirmed===false)throw Error('Source must be confirmed stopped before switching.');
  const at=items.indexOf(item);items.splice(at,1);item.host.hidden=true;
  const next=await spawn({...profile,work:workOf(item)},resume);
  if(!next||!next.running||next.cancelled){if(next&&!next.running&&!next.starting&&next.cleanupConfirmed!==false)discard(next);items.splice(at,0,item);active=next&&(next.running||next.starting||next.cleanupConfirmed===false)?next.id:item.id;render();throw Error('The next CLI did not start. The previous pane and its saved context were kept.');}
  const left=item.chat?.left();if(left)next.chat?.insert(left);
  item.removed=true;item.chat?.dispose();item.term?.dispose();item.host.remove();
  // It goes on at the place of the one before it.
  {const from=items.indexOf(next);if(from>at){items.splice(from,1);items.splice(at,0,next);render();}}
  return next;
 },
 insertPrepared:async(id:number,text:string)=>{
  const item=items.find(t=>t.id===id);if(!item)throw Error('Target terminal closed.');
  const reason=refusal(item);if(reason)throw Error(reason);
  const before=snapshot(item);
  if(!(await hooks.confirm(`Is ${item.profile.label} at its normal message prompt, with no login, trust or permission question? Insert the reviewed handoff without submitting it?`)))return false;
  await new Promise<void>(done=>item.term!.write('',done));
  const problem=refusal(item);if(problem||snapshot(item)!==before)throw Error(problem??'The terminal changed while confirming. Check its prompt and try again.');
  const clean=new TextDecoder().decode(new TextEncoder().encode(plainText(text)));if(clean.length>64000)throw Error('Handoff exceeds 64,000 characters.');
  if(workOf(item)!==(hooks.work?.()??''))hooks.reveal?.(workOf(item));active=item.id;render();if(item.chat?.takes())item.chat.insert(clean);else{item.term!.paste(clean);item.term!.focus();}return true;
 },interrupt,dictate,stop:()=>current()?stopItem(current()!):Promise.resolve(),remove:()=>current()?remove(current()!):Promise.resolve(),fit,anyRunning:()=>alive().length>0,count:()=>seen().length,total:()=>items.length,room:(work:string)=>settings().terminal.maxSessions-items.filter(t=>workOf(t)===work).length,/** Another project is on the screen now. */regroup:()=>{zoom=false;render();},active:()=>current(),toggleSplit:(axis:Exclude<Split,'none'>)=>{zoom=false;split=split===axis?'none':axis;big=undefined;if(split==='grid'||split==='watch')hooks.gridOpened?.();items.forEach(t=>t.host.style.flex='1 1 0px');render();},send:async(text:string)=>{
  const item=current(),clean=plainText(text);let reason=refusal(item);
  if(!reason&&!clean.trim())reason='There is no text to insert.';
  if(!reason&&clean.length>MAX_INPUT-16)reason='Context exceeds the 256 KiB input limit. Select a smaller part.';
  if(reason||!item){hooks.notice(reason,true);return;}
  const removed=clean.length<text.length?' Control characters were removed.':'';
  if(!(await hooks.confirm(`Insert context into ${item.profile.label}? It will not be submitted.${removed}`)))return;
  // Let output that already arrived take effect, then look again: the program may have changed or ended meanwhile.
  if(item.term&&!item.removed)await new Promise<void>(done=>item.term!.write('',done));
  reason=current()===item?refusal(item):'Another terminal was selected.';
  if(reason){hooks.notice(`Nothing was inserted. ${reason}`,true);return;}
  if(item.chat?.takes())item.chat.insert(clean);else{item.term!.paste(clean);item.term!.focus();}
 },dispose:async()=>{const all=[...items];await Promise.all(all.map(item=>stopItem(item)));/* Keep whatever did not stop visible. One that is still launching closes itself when it answers. */all.forEach(item=>{if(item.launching)item.closing=true;});all.filter(item=>!item.running&&!item.starting&&item.cleanupConfirmed!==false).forEach(discard);}};
}

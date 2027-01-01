import {invoke,isTauri} from '@tauri-apps/api/core';
import {createDialog} from './ui';
import './talk-history.css';
export type TalkMessage={id:number;exchange:number;key?:string;exchangeKey?:string;number:number;from:string;to:string;fromId?:string;toId?:string;text:string;at:number;state:'waiting'|'sending'|'delivered'|'read'|'answered'|'cancelled'|'failed'|'unconfirmed';note:string;needsUser?:boolean};
export type TalkSummary={exchange:string;text:string;source:string};
export type TalkHistory={rev?:string;unchanged?:boolean;messages:TalkMessage[];summaries?:TalkSummary[]};
export const exchangeKey=(m:TalkMessage)=>m.exchangeKey??String(m.exchange);
const label:Record<TalkMessage['state'],string>={waiting:'Waiting',sending:'Waiting',delivered:'Delivered',read:'Read',answered:'Answered',cancelled:'Not delivered',failed:'Not delivered',unconfirmed:'Not delivered'};
const date=(at:number)=>new Date(at*1000).toLocaleString();
function el<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
function button(text:string,run:()=>void){const b=el('button',text);b.type='button';b.onclick=run;return b;}
export function outcome(messages:TalkMessage[]){
 const failed=messages.filter(m=>m.state==='failed'||m.state==='cancelled'||m.state==='unconfirmed').length;
 const waiting=messages.filter(m=>m.state==='waiting'||m.state==='sending');
 const delivered=messages.filter(m=>m.state==='delivered'||m.state==='read'||m.state==='answered').length;
 const read=messages.filter(m=>m.state==='read'||m.state==='answered').length,answered=messages.filter(m=>m.state==='answered').length;
 return [`${messages.length} messages`,`${delivered} delivered`,...(read?[`${read} read`]:[]),...(answered?[`${answered} answered`]:[]),...(failed?[`${failed} not delivered`]:[]),...(waiting.length?[`${waiting.length} waiting since ${date(Math.min(...waiting.map(m=>m.at)))}`]:[]),...(messages.some(m=>m.needsUser)?['Needs you']:[])].join(' · ');
}
const literal=(text:string)=>text.replace(/\r\n?/g,'\n').split('\n').map(line=>'    '+line).join('\n');
export function markdown(messages:TalkMessage[],summary?:TalkSummary){
 return '# Messages between AIs\n\n'+literal(outcome(messages))+'\n\n'+(summary?'## Small AI summary (may be out of date)\n\n'+literal(summary.source+'\n'+summary.text)+'\n\n':'')+messages.map(m=>'## Message '+m.number+'\n\n'+literal(m.from+' → '+m.to+'\n'+date(m.at)+' · '+label[m.state]+(m.needsUser?' · Needs you':''))+'\n\n'+literal(m.text)+(m.note?'\n\n'+literal(m.note):'')).join('\n\n')+'\n';
}
function preview(messages:TalkMessage[],summary?:TalkSummary){
 const text=markdown(messages,summary),pre=el('pre',text);pre.className='talk-export-preview';pre.tabIndex=0;
 const dialog=createDialog({id:'talk-export',title:'Preview the saved file',description:'Messages may contain private text. Review this file before saving or sharing it.',body:pre,actions:[{id:'talk-export-save',label:'Save Markdown',run:async()=>{
  if(isTauri()){const saved=await invoke<boolean>('terminal_talk_export',{text});return saved?undefined:false;}
  const url=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'})),a=el('a');a.href=url;a.download='ai-conversation.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }},{id:'talk-export-close',label:'Cancel',cancel:true}],onClose:()=>dialog.destroy()});dialog.open();return dialog;
}
export function createConversationView(hooks:{remove:(exchange?:string)=>Promise<TalkHistory>;notice:(error:unknown)=>void}){
 const root=el('div');root.className='talk-history';
 const controls=el('div');controls.className='talk-controls';
 const search=el('input');search.type='search';search.placeholder='Search messages';search.setAttribute('aria-label','Search messages');
 const filter=el('select');filter.setAttribute('aria-label','Filter by AI');
 const updates=button('Show new messages',()=>{current=latest;updates.disabled=true;render();});updates.disabled=true;updates.className='talk-updates';
 const clear=button('Delete all',()=>confirmDelete());
 const status=el('p');status.className='talk-history-status';status.setAttribute('role','status');
 const list=el('div');list.className='talk-exchanges';list.tabIndex=0;list.setAttribute('aria-label','Messages');
 controls.append(search,filter,clear);root.append(controls,updates,status,list);
 let current:TalkHistory={messages:[]},latest=current,initial=true,signature='',readError=false,previousStatus='';
 const children=new Set<ReturnType<typeof createDialog>>();
 const expanded=new Set<string>();
 function confirmDelete(key?:string){
  const dialog=createDialog({id:'talk-delete',title:key?'Delete these messages?':'Delete all saved messages?',description:'This deletes the saved messages, including new ones not yet shown. Copies used to deliver messages are separate and may remain until TX restarts. Messages already waiting can still arrive.',body:el('p','This cannot be undone.'),actions:[{id:'talk-delete-confirm',label:key?'Delete':'Delete all',variant:'danger',run:async()=>{
   try{const next=await hooks.remove(key);initial=true;update(next);}catch(e){hooks.notice(e);throw e;}
  }},{id:'talk-delete-cancel',label:'Cancel',cancel:true}],onClose:()=>{children.delete(dialog);dialog.destroy();}});children.add(dialog);dialog.open();
 }
 function render(){
  const scroll=list.scrollTop,active=document.activeElement as HTMLElement|null;
  const anchor=[...list.querySelectorAll<HTMLElement>('[data-message-key]')].find(n=>n.getBoundingClientRect().bottom>list.getBoundingClientRect().top);
  const anchorKey=anchor?.dataset.messageKey,offset=anchor?anchor.getBoundingClientRect().top-list.getBoundingClientRect().top:0;
  const focused=active?.closest('[data-message-key]')?.getAttribute('data-message-key');
  const chosen=filter.value,names=new Map<string,string>();for(const m of current.messages){names.set(m.fromId??m.from,m.from);names.set(m.toId??m.to,m.to);}
  filter.replaceChildren(new Option('All AIs',''),...[...names].sort((a,b)=>a[1].localeCompare(b[1])).map(([id,name])=>new Option(name,id)));filter.value=names.has(chosen)?chosen:'';
  const groups=new Map<string,TalkMessage[]>();for(const m of current.messages){const k=exchangeKey(m);if(!groups.has(k))groups.set(k,[]);groups.get(k)!.push(m);}
  const query=search.value.toLocaleLowerCase(),nodes:HTMLElement[]=[];
  for(const [key,messages] of groups){
   const summary=current.summaries?.find(s=>s.exchange===key);
   if(filter.value&&!messages.some(m=>(m.fromId??m.from)===filter.value||(m.toId??m.to)===filter.value))continue;
   if(query&&!messages.some(m=>(m.text+' '+m.from+' '+m.to+' '+m.note).toLocaleLowerCase().includes(query))&&!summary?.text.toLocaleLowerCase().includes(query))continue;
   const group=el('section');group.className='talk-exchange';
   group.append(el('h3','Started '+date(messages[0].at)),el('p',outcome(messages)));
   if(summary){const small=el('aside');small.className='talk-summary';small.append(el('strong','Summary from a small AI · '+summary.source+' · May be out of date'),el('p',summary.text));group.append(small);}
   for(const m of messages){
    const card=el('article');card.dataset.state=m.state;const head=el('header');
    const when=(m as TalkMessage & {deliveredAt?:number;readAt?:number;answeredAt?:number;endedAt?:number}); const stamp=m.state==='read'?when.readAt:m.state==='answered'?when.answeredAt:m.state==='delivered'?when.deliveredAt:(m.state==='failed'||m.state==='cancelled'||m.state==='unconfirmed')?when.endedAt:m.at; head.append(el('strong',m.from+' → '+m.to),el('span',date(stamp||m.at)+' · '+m.number+' · '+label[m.state]+(m.needsUser?' · Needs you':'')+(m.note&&(m.state==='failed'||m.state==='cancelled'||m.state==='unconfirmed')?' · '+m.note:'')));
    const text=el('p',m.text);text.className='talk-message-text';
    const id=m.key??key+':'+m.id;card.dataset.messageKey=id;const open=expanded.has(id);text.classList.toggle('collapsed',!open);card.append(head,text);
    const more=button(open?'Show less':'Show all',()=>{const full=!expanded.has(id);if(full)expanded.add(id);else expanded.delete(id);text.classList.toggle('collapsed',!full);more.textContent=full?'Show less':'Show all';more.setAttribute('aria-expanded',String(full));});
    more.setAttribute('aria-expanded',String(open));card.append(more);
    if(m.note)card.append(el('small',m.note));group.append(card);
   }
   const actions=el('div');actions.className='talk-exchange-actions';actions.append(button('Export…',()=>{const child=preview(messages,summary);children.add(child);child.element.addEventListener('close',()=>children.delete(child),{once:true});}),button('Delete',()=>confirmDelete(key)));group.append(actions);nodes.push(group);
  }
  list.replaceChildren(...nodes);status.textContent=nodes.length?`${nodes.length} saved · Kept for up to 30 days`:'No saved messages match.';clear.disabled=!latest.messages.length;
  const hide:HTMLElement[]=[];
  for(const card of list.querySelectorAll('article')){const text=card.querySelector('.talk-message-text'),more=card.querySelector('button');if(text&&more&&more.getAttribute('aria-expanded')!=='true'&&text.scrollHeight<=text.clientHeight+1)hide.push(more);}
  for(const more of hide)more.hidden=true;
  const anchored=[...list.querySelectorAll<HTMLElement>('[data-message-key]')].find(n=>n.dataset.messageKey===anchorKey);
  list.scrollTop=anchored?list.scrollTop+anchored.getBoundingClientRect().top-list.getBoundingClientRect().top-offset:scroll;
  if(focused){const target=[...list.querySelectorAll<HTMLElement>('[data-message-key]')].find(n=>n.dataset.messageKey===focused)?.querySelector('button');(target??list).focus({preventScroll:true});}
 }
 function update(next:TalkHistory){
  const sig=JSON.stringify(next);if(sig===signature&&!initial){if(readError){readError=false;status.textContent=previousStatus;}return;}signature=sig;latest=next;readError=false;
  // Deletions in another window remove text promptly; new arrivals remain buffered.
  const keys=new Set(next.messages.map(m=>m.key??exchangeKey(m)+':'+m.id));
  if(current.messages.some(m=>!keys.has(m.key??exchangeKey(m)+':'+m.id))){current={...current,messages:current.messages.filter(m=>keys.has(m.key??exchangeKey(m)+':'+m.id)),summaries:current.summaries?.filter(s=>next.summaries?.some(n=>n.exchange===s.exchange))};render();}
  clear.disabled=!next.messages.length;
  if(initial){initial=false;updates.disabled=true;current=next;render();}else{updates.disabled=false;}
 }
 let searching:ReturnType<typeof setTimeout>|undefined;search.oninput=()=>{clearTimeout(searching);searching=setTimeout(render,120);};filter.onchange=render;
 return {element:root,update,recovered(){if(readError){readError=false;status.textContent=previousStatus;}},destroy(){clearTimeout(searching);for(const child of children)child.destroy();children.clear();},error(message:unknown){if(!readError)previousStatus=status.textContent??'';readError=true;clear.disabled=false;status.textContent='Could not read saved messages: '+String(message);},reset(next:TalkHistory){initial=true;update(next);}};
}

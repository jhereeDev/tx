/** The terminals a project had, so opening it again brings them back. Conversations stay with the CLIs; TX keeps only which terminal held them. */
const PREFIX='ax.session.v1:',REOPEN='ax.reopen.v1',LIMIT=40;
export type SavedTerminal={source:number;profile:string;used:boolean;unclean?:boolean;copy?:string;at?:string;work?:string};
export const sameTerminal=(a:SavedTerminal,b:SavedTerminal)=>a.source===b.source&&a.profile===b.profile;
export type SavedSession={saved:number;split:'none'|'columns'|'rows'|'grid'|'watch';maximized?:boolean;terminals:SavedTerminal[]};
export const reopens=()=>{try{return localStorage.getItem(REOPEN)!=='off';}catch{return false;}};
export const setReopens=(on:boolean)=>localStorage.setItem(REOPEN,on?'on':'off');
export function loadSession(root:string):SavedSession|undefined{
 try{
  const v=JSON.parse(localStorage.getItem(PREFIX+root)??'null');
  if(!v||!Array.isArray(v.terminals)||!['none','columns','rows','grid','watch'].includes(v.split))return;
  const terminals=v.terminals.filter((t:SavedTerminal)=>t&&Number.isSafeInteger(t.source)&&typeof t.profile==='string'&&typeof t.used==='boolean'&&(t.copy===undefined||typeof t.copy==='string')&&(t.at===undefined||typeof t.at==='string')&&(t.work===undefined||typeof t.work==='string')).slice(0,40);
  return terminals.length?{saved:Number(v.saved)||0,split:v.split,maximized:v.maximized===true,terminals}:undefined;
 }catch{return;}
}
export function saveSession(root:string,split:SavedSession['split'],terminals:SavedTerminal[],maximized=false){
 try{
  if(!terminals.length){localStorage.removeItem(PREFIX+root);return;}
  localStorage.setItem(PREFIX+root,JSON.stringify({saved:Date.now(),split,maximized,terminals}));
  const keys=Object.keys(localStorage).filter(k=>k.startsWith(PREFIX));
  if(keys.length>LIMIT)keys.map(k=>({k,at:loadSession(k.slice(PREFIX.length))?.saved??0})).sort((a,b)=>a.at-b.at).slice(0,keys.length-LIMIT).forEach(({k})=>localStorage.removeItem(k));
 }catch{/* Reopening is a convenience; private or full storage must not interrupt work. */}
}

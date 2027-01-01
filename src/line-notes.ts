/** What the user says about single lines of a change. TX keeps the notes until they are sent to an AI. */
export type Note={id:string;path:string;/** 1-based, moved along when the file changes. */line:number;/** The line as it was when the note was written. */code:string;words:string;/** The AI that got it. */sent?:string;/** The line is not there any more. */gone?:boolean;open?:boolean};
const KEY='ax.line-notes.v1',MOST=50,LONG=2000,CODE=200;
const cut=(text:string)=>text.slice(0,CODE);
/** Puts each note at its line again: the same words nearest to where they stood. */
export function place(notes:Note[],path:string,lines:readonly string[]){
 for(const note of notes)if(note.path===path){
  let best=-1;lines.forEach((line,i)=>{if(cut(line)===note.code&&(best<0||Math.abs(i+1-note.line)<Math.abs(best-note.line)))best=i+1;});
  note.gone=best<0;note.line=best<0?Math.max(1,Math.min(note.line,lines.length)):best;
 }
}
const ready=(n:Note)=>!n.sent&&!!n.words.trim();
/** The prompt. The code stands in it, so that the AI finds the place also after it moved. */
export function prompt(notes:Note[]){
 const list=notes.filter(ready);if(!list.length)return'';
 return `I looked at your changes. Please work on ${list.length===1?'this note':`these ${list.length} notes`}:\n\n${list.map((n,i)=>`${i+1}. ${n.path}, line ${n.line}${n.gone?' (this line has changed since)':''}\n${n.code.trim()?`   Code: ${n.code.trim()}\n`:''}   Note: ${n.words.trim().replace(/\r?\n/g,'\n   ')}`).join('\n\n')}\n\nChange only what the notes ask for, then say for each number what you did.`;
}
export function createLineNotes(changed:()=>void){
 let root='',notes:Note[]=[];
 const all=()=>{try{const v=JSON.parse(localStorage.getItem(KEY)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};}catch{return{};}};
 const valid=(v:any):v is Note=>!!v&&typeof v.id==='string'&&typeof v.path==='string'&&Number.isInteger(v.line)&&v.line>0&&typeof v.code==='string'&&typeof v.words==='string'&&(v.sent===undefined||typeof v.sent==='string');
 function save(){if(!root)return;try{const kept=all(),mine=notes.filter(n=>n.words.trim()).map(({id,path,line,code,words,sent})=>({id,path,line,code,words,sent}));delete kept[root];const rest=Object.entries(kept).slice(-9);localStorage.setItem(KEY,JSON.stringify(Object.fromEntries(mine.length?[...rest,[root,mine]]:rest)));}catch{/* The notes still stand in this window. */}}
 return {
  project(next:string){if(next===root)return;root=next;const kept=next?all()[next]:undefined;notes=Array.isArray(kept)?kept.filter(valid).slice(0,MOST):[];changed();},
  of:(path:string)=>notes.filter(n=>n.path===path),
  waiting:()=>notes.filter(ready),
  text:()=>prompt(notes),
  place:(path:string,lines:readonly string[])=>place(notes,path,lines),
  /** Opens the note of this line, or a new one. False when there are too many. */
  add(path:string,line:number,code:string){
   const here=notes.find(n=>n.path===path&&n.line===line&&!n.sent);
   if(here)here.open=true;else{if(notes.length>=MOST)notes=notes.filter(n=>!n.sent);if(notes.length>=MOST)return false;notes.push({id:crypto.randomUUID(),path,line,code:cut(code),words:'',open:true});}
   changed();return true;
  },
  write(id:string,words:string){const n=notes.find(x=>x.id===id);if(n&&!n.sent){n.words=words.slice(0,LONG);save();}},
  /** Done writing. An empty note goes. */
  close(id:string){const n=notes.find(x=>x.id===id);if(!n)return;n.open=false;if(!n.words.trim())notes=notes.filter(x=>x!==n);save();changed();},
  edit(id:string){const n=notes.find(x=>x.id===id);if(n&&!n.sent){n.open=true;changed();}},
  remove(id:string){notes=notes.filter(n=>n.id!==id);save();changed();},
  sent(ids:string[],to:string){for(const n of notes)if(ids.includes(n.id)){n.sent=to;n.open=false;}save();changed();},
 };
}
export type LineNotes=ReturnType<typeof createLineNotes>;

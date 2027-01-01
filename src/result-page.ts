import {createDialog} from './ui';
import {why,type Task} from './task-records';
export type Changed={path:string;status:string};
/** `since`: everything after the user asked. Otherwise all that is not committed yet, whoever made it. */
export type Found={since:boolean;files:Changed[];open:(path:string)=>void};
const KEY='ax.results.v1';
type Kind='named'|'code'|'text'|'test'|'settings'|'made';
const SAY:Record<Kind,string>={named:'The AI explains this one',code:'',text:'Text',test:'Test',settings:'Settings',made:'Made by a tool'};
const base=(path:string)=>path.split('/').pop()!.toLowerCase();
export function kind(path:string):Exclude<Kind,'named'>{
 const p=path.toLowerCase(),name=base(p);
 if(/(^|\/)(dist|build|out|target|node_modules|coverage|__snapshots__|generated)\//.test(p)||/(^|[.-])lock(\.|$)|lock\.(json|yaml)$|\.(map|snap|min\.js|min\.css)$/.test(name))return'made';
 if(/(^|\/)(tests?|__tests__|specs?|e2e|fixtures)\//.test(p)||/([._-](test|spec)\.[^.]+|_test\.[^.]+)$|^test_/.test(name))return'test';
 if(/\.(md|mdx|txt|rst)$/.test(name))return'text';
 if(name.startsWith('.')||/\.(json|toml|ya?ml|ini|cfg|conf|properties)$|^(dockerfile|makefile)$|\.config\.[^.]+$/.test(name))return'settings';
 return'code';
}
const RANK:Record<Kind,number>={named:0,code:1,text:2,test:3,settings:4,made:5};
/** The file that explains the change comes first: what the AI speaks about, in its order, then code, and what a tool made last. */
export function explained(files:readonly Changed[],said:string):(Changed&{kind:Kind})[]{
 const words=said.toLowerCase().replace(/\\/g,'/');
 /** A name counts only as a whole word, so that a.ts is not found inside data.ts. */
 const at=(needle:string)=>{for(let i=words.indexOf(needle);i>=0;i=words.indexOf(needle,i+1))if(!/[\p{L}\p{N}_/-]/u.test(words[i-1]??' ')&&!/[\p{L}\p{N}_/-]/u.test(words[i+needle.length]??' '))return i;return-1;};
 const same=new Map<string,number>();for(const f of files)same.set(base(f.path),(same.get(base(f.path))??0)+1);
 return files.map((f,i)=>{const full=at(f.path.toLowerCase()),short=full<0&&same.get(base(f.path))===1?at(base(f.path)):full,k=kind(f.path),named=short>=0&&k!=='made';return{file:{...f,kind:(named?'named':k) as Kind},said:named?short:0,i};})
  .sort((a,b)=>RANK[a.file.kind]-RANK[b.file.kind]||a.said-b.said||a.i-b.i).map(x=>x.file);
}
/** Four plain lists. "Nobody checked" is never empty: tests cannot see whether the user likes it. */
export function report(t:Task){
 const ran=t.attemptedBehaviours.filter(b=>b.evidenceRunIds.length),open=t.attemptedBehaviours.filter(b=>!b.evidenceRunIds.length),failed:string[]=[],unchecked:string[]=[];
 if(t.state==='broken'||t.state==='limit'&&t.proofIds.length)failed.push(why(t.reason)||'Another AI proved a defect. It is not fixed.');
 if(t.state==='fixed'||t.state==='held'&&t.proofIds.length)failed.push('One defect was proven and then fixed.');
 if(!t.budget.attempts)unchecked.push('No other AI has tested this.');
 else if(['inconclusive','stopped','limit'].includes(t.state))unchecked.push(why(t.reason)||'The testing ended without a clear result.');
 for(const b of open)unchecked.push(`${b.text} (no test ran)`);
 unchecked.push('How it looks and feels. Only you can judge that.');
 return{tested:ran.map(b=>b.text),failed,unchecked};
}
type Hooks={project:()=>string;task:(id:string)=>Task|undefined;changes:(t:Task)=>Promise<Found>;proof:(id:string)=>void;test:()=>void;/** Sends the words to the AI that built it, with Enter. */say:(t:Task,text:string)=>Promise<'refused'|'pasted'|'sent'>;commit:(message:string)=>void;notice:(message:unknown,error?:boolean)=>void};
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const answers=():Record<string,string>=>{try{const v=JSON.parse(localStorage.getItem(KEY)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return{};}};
export const wanted=(t:Task)=>answers()[t.id]===t.revision;
export function createResult(hooks:Hooks){
 function show(id:string){
  const own=hooks.project(),t=hooks.task(id);if(!t)return;const body=node('div','','result'),first=t.request.text.trim().split('\n')[0];
  const dialog=createDialog({id:'result-dialog',title:first.length>90?first.slice(0,89)+'…':first||'Result',description:`Built by ${t.builder}`,body,actions:[{id:'result-close',label:'Close',cancel:true}],onClose:()=>{live=false;queueMicrotask(()=>dialog.destroy());}});let live=true;
  const button=(label:string,run:()=>void,variant='secondary')=>{const b=node('button',label,`ax-button ax-button-${variant}`);b.type='button';b.onclick=run;return b;};
  const block=(title:string,name:string,...inside:Node[])=>{const s=node('section');s.dataset.part=name;s.append(node('h3',title),...inside);return s;},list=(rows:string[])=>{const l=node('ul');l.append(...rows.map(r=>node('li',r)));return l;};
  const r=report(t),files=node('div','Looking at the files…','result-files'),changed=block('What changed','changed',files);if(t.claims?.text.trim()){const said=node('details'),text=t.claims.text.trim();said.append(node('summary',`What ${t.builder} says about it, not checked`),node('p',text));changed.append(said);}
  const tested=block('What was tested','tested',r.tested.length?list(r.tested):node('p','Nothing yet.','result-note'));if(!t.budget.attempts&&t.state==='prepared')tested.append(button('Let another AI test it',()=>{dialog.close();hooks.test();}));
  const failed=block('What failed','failed',r.failed.length?list(r.failed):node('p',t.budget.attempts?'No defect was proven. That is not a guarantee.':'Nothing, because nothing was tested.','result-note'));if(t.proofIds.length)failed.append(button('Show the proof',()=>{dialog.close();hooks.proof(t.proofIds.at(-1)!);}));
  const ask=node('section','','result-ask');ask.dataset.part='ask';
  function question(no=false){
   ask.replaceChildren(node('h3','Did you want this?'));const row=node('div','','result-actions');
   if(wanted(t!)){ask.append(node('p','You said yes.','result-note'));row.append(button('Commit it…',()=>{dialog.close();hooks.commit(first.slice(0,200));},'primary'),button('Change something',()=>question(true)));if(!no){ask.append(row);return;}}
   if(!no){row.append(button('Yes, I wanted this',()=>{const all=answers();delete all[t!.id];localStorage.setItem(KEY,JSON.stringify(Object.fromEntries([...Object.entries(all).slice(-199),[t!.id,t!.revision]])));question();},t!.state==='broken'?'secondary':'primary'),button('No, change it',()=>question(true)));ask.append(row);return;}
   const words=node('textarea');words.id='result-words';words.rows=2;words.maxLength=4000;words.placeholder='What should be different?';words.setAttribute('aria-label','What should be different?');const send=button(`Send to ${t!.builder}`,()=>void go(),'primary');send.disabled=true;words.oninput=()=>{send.disabled=!words.value.trim();};
   const go=async()=>{send.disabled=true;dialog.setError('');let got:'refused'|'pasted'|'sent'='refused';try{got=await hooks.say(t!,words.value.trim());}catch{/* Told below. */}if(!live)return;if(got==='refused'){send.disabled=false;dialog.setError(`${t!.builder} cannot take this right now. Your words stay here; send them when it is ready.`);return;}
    const all=answers();delete all[t!.id];localStorage.setItem(KEY,JSON.stringify(all));dialog.close();hooks.notice(got==='sent'?`Sent to ${t!.builder}.`:`Your words are in the prompt of ${t!.builder}. Press Enter there to send them.`);};
   row.append(send,button('Back',()=>question()));ask.append(words,row);words.focus();
  }
  question();body.append(changed,tested,failed,block('What nobody checked','unchecked',list(r.unchecked)),ask);dialog.open(dialog.element.querySelector<HTMLElement>('#result-close')!);
  void hooks.changes(t).then(found=>{
   if(!live||own!==hooks.project())return;if(!found.files.length){files.replaceChildren(node('p','No changed files found.','result-note'));return;}
   const rows=explained(found.files,t.claims?.text??''),line=(f:typeof rows[number])=>{const b=node('button','','result-file');b.type='button';b.append(node('span',f.path));const note=[f.status.includes('D')?'deleted':f.status.includes('A')||f.status.includes('?')?'new':'',SAY[f.kind]].filter(Boolean).join(' · ');if(note)b.append(node('small',note));b.onclick=()=>{dialog.close();found.open(f.path);};return b;};
   files.replaceChildren(node('p',found.since?'Since you asked. Start with the first one.':'All changes that are not committed yet, also from others. Start with the first one.','result-note'),...rows.slice(0,8).map(line));
   if(rows.length>8){const more=button(`Show ${rows.length-8} more`,()=>more.replaceWith(...rows.slice(8,300).map(line)));files.append(more);}
  }).catch(e=>{if(live)files.replaceChildren(node('p',String(e).replace(/^Error: /,''),'result-note'));});
 }
 return{show};
}

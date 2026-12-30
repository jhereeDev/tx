import {invoke} from '@tauri-apps/api/core';
import DOMPurify from 'dompurify';
import {marked} from 'marked';
import {createDialog} from './ui';
import {uiIcon} from './ui-icons';
/** News as cards, and long texts as articles. All of it is written by AIs, so nothing in it can act by itself. */
export type Link={label:string;url:string;kind:'original'|'report'|''};
export type Story={from:string;title:string;text:string;day:string;links:Link[]};
export type News={stories:Story[];/** Who had nothing new. */quiet:string[]};
type Entry={id:number;kind:'link'|'document';title:string;text:string;url:string;from:string;at:number};
export type Issue={id:number;title:string;name:string;at:number;text:string;seen:boolean};
type Hooks={project:()=>string;issues:()=>Issue[];seen:(id:number)=>void;notice:(message:unknown,error?:boolean)=>void;plans:()=>void;local:()=>void};
type Tab='news'|'documents'|'saved';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
const push=(text:string,run:()=>void,cls='ax-button ax-button-secondary')=>{const b=node('button',text,cls);b.type='button';b.onclick=run;return b;};
const plain=(e:unknown)=>String(e).replace(/^Error: /,'');
const site=(url:string)=>{try{return new URL(url).hostname.replace(/^www\./,'');}catch{return '';}};
const when=(at:number)=>new Date(at*1000).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const bare=(text:string)=>text.replace(/\*\*|__|`/g,'').replace(/\s+/g,' ').trim();

const MARK=/\*\*([^*\n]{2,60}?):?\*\*:?|\b(Coverage|Follow-ups?|Recap|Original(?: posts?)?|Reports?(?: only)?|Only a report):|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
const LABEL=/^(original|only a report|reports?( only)?|coverage|follow-ups?|recap|source|link)/i;
/** One point of a list: its headline, its words without the links, and the links with what they are. */
function story(raw:string,from:string):Story|undefined{
 let head='',kind:Link['kind']='';const links:Link[]=[];let text=raw.replace(/\s*\n\s*(?:[-*]\s+)?/g,' ').trim();
 const bold=/^\*\*([^*]{3,140}?)[:.]?\*\*[:.]?\s*/.exec(text);if(bold&&!LABEL.test(bold[1])){head=bold[1];text=text.slice(bold[0].length);}
 text=text.replace(MARK,(all,strong,word,label,url)=>{
  if(url){if(!links.some(l=>l.url===url))links.push({label:bare(label),url,kind});return '\u0001';}
  const said=strong??word;if(!LABEL.test(said))return strong??all;kind=/^original/i.test(said)?'original':/^(only|report|coverage|recap)/i.test(said)?'report':'';return '\u0001';
 });
 if(!links.length)return;
 // Where links stood, loose signs and short lead-ins such as "Matching post:" stay behind.
 text=bare(text.replace(/\([^()]*\u0001[^()]*\)/g,'\u0001').replace(/(?:(?<=[.!?]\s)|^)[\w’' -]{1,40}:\s*\u0001/g,'\u0001').replace(/[(,;:\s]*\u0001[\s\u0001.,;:)]*/g,' ').replace(/\s+([.,;:!?])/g,'$1'));
 let day='';const date=/^((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2})(?: \d\d:\d\d UTC)?:\s*/.exec(text);if(date){day=date[1];text=text.slice(date[0].length);}
 if(!head){const lead=/^([^:.!?]{3,90}):\s+/.exec(text);if(lead){head=lead[1];text=text.slice(lead[0].length);}}
 if(!head){const first=/^.{20,}?(?<!\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Mr|Mrs|Ms|Dr|vs|No|St|Inc|Co|U\.S|e\.g|i\.e)\.)(?<=[.!?][”"]?)(?=\s|$)/.exec(text)?.[0]??text;head=first.length>140?first.slice(0,137).replace(/\s\S*$/,'')+'…':first;if(head===first)text=text.slice(first.length).trim();}
 const upper=(s:string)=>s.charAt(0).toUpperCase()+s.slice(1);
 return{from,title:upper(bare(head).replace(/[.]$/,''))||links[0].label,text:upper(text),day,links};
}
/** Reads what an AI wrote as news. Undefined when it is something else; then it is shown as an article. */
export function readNews(text:string):News|undefined{
 const stories:Story[]=[],quiet:string[]=[];let from='',had=0;const end=()=>{if(from&&stories.length===had)quiet.push(from);had=stories.length;};
 for(const t of marked.lexer(text)){
  if(t.type==='heading'){end();from=bare(t.text);}
  else if(t.type==='list')for(const item of (t as any).items){const s=story(item.text,from);if(!s)continue;
   // A point with nothing but links belongs to the story before it.
   const last=stories.at(-1);if(!s.text&&s.links.some(l=>l.label===s.title)&&stories.length>had&&last)last.links.push(...s.links.filter(l=>!last.links.some(x=>x.url===l.url)));else stories.push(s);}
  else if(t.type==='paragraph'){const name=/^\*\*([^*\n]{2,80})\*\*:?$/.exec(t.text.trim());if(name){end();from=bare(name[1]);}}
 }
 end();return stories.length>1?{stories,quiet}:undefined;
}
export const openLink=(url:string,failed:(e:unknown)=>void)=>void invoke('open_link',{url}).catch(failed);
/** Markdown as an article. Links open in the user's browser, and only when clicked. In a conversation each line stays its own line, as in the terminal. */
export function article(text:string,failed:(e:unknown)=>void,breaks=false){
 const box=node('div','','reader-article');
 const clean=DOMPurify.sanitize(marked.parse(text,{async:false,breaks}),{RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:['p','br','hr','pre','code','em','strong','del','ul','ol','li','blockquote','h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','th','td','a'],ALLOWED_ATTR:['href','start'],ALLOWED_URI_REGEXP:/^https?:\/\//i,ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false}) as DocumentFragment|null;if(clean)box.append(clean);
 for(const a of box.querySelectorAll('a'))if(a.getAttribute('href'))a.title=a.href;
 const go=(e:MouseEvent)=>{const a=(e.target as Element).closest('a');if(!a)return;e.preventDefault();if(a.getAttribute('href')&&e.button<2)openLink(a.href,failed);};box.onclick=go;box.onauxclick=go;return box;
}
export const titleOf=(text:string)=>bare((/^#{1,3}\s+(.+)$/m.exec(text)?.[1]??text.trim().split('\n')[0]).slice(0,200))||'Document';

export function createReader(button:HTMLButtonElement,hooks:Hooks){
 const call=async(given:object)=>{const project=hooks.project();const list=await invoke<Entry[]|null>('library',{project,given});if(project===hooks.project())entries=list??[];return entries;};
 let entries:Entry[]=[];
 const news=()=>hooks.issues().map(i=>({...i,news:readNews(i.text)})).filter(i=>i.news);
 function paint(){const all=hooks.project()?news():[],fresh=all.filter(i=>!i.seen).length;button.hidden=!all.length;button.textContent=fresh?'New stories':'News';button.toggleAttribute('data-new',fresh>0);button.title='News, documents and what you saved';}
 async function show(tab:Tab='news',open?:number){
  if(!hooks.project()){hooks.notice('Open a project first.',true);return;}
  try{await call({action:'view'});}catch(e){hooks.notice(plain(e),true);}
  const body=node('div','','reader'),bar=node('div','','reader-tabs'),page=node('div','','reader-page');bar.setAttribute('role','tablist');body.append(bar,page);
  const dialog=createDialog({id:'reader-dialog',title:'Reading',body,actions:[{id:'reader-close',label:'Close',cancel:true}],onClose:()=>{paint();dialog.destroy();}});
  const failed=(e:unknown)=>dialog.setError(plain(e));let at=open,only='',full=false,doc:number|undefined=tab==='documents'?open:undefined;
  const act=(given:object)=>void call(given).then(()=>{dialog.setError('');draw(true);},failed);
  const kept=(s:Story)=>entries.find(e=>e.kind==='link'&&e.title===s.title&&s.links.some(l=>l.url===e.url||new URL(l.url).href===e.url));
  function card(s:Story,saved?:Entry){
   const c=node('article','','story'),top=node('header'),foot=node('footer'),best=s.links.find(l=>l.kind==='original')??s.links[0],mine=saved??kept(s);
   const face=node('span',(s.from||site(best.url)).replace(/^[@\W]+/,'').charAt(0).toUpperCase(),'story-face');face.setAttribute('aria-hidden','true');face.style.setProperty('--hue',String([...s.from].reduce((n,x)=>(n*31+x.charCodeAt(0))%360,7)));
   top.append(face,node('span',s.from||site(best.url),'story-from'));if(s.day)top.append(node('span',s.day,'story-day'));
   const title=push(s.title,()=>openLink(best.url,failed),'story-title');title.title=best.url;
   c.append(top,title);if(s.text)c.append(node('p',s.text));
   if(s.links.length>1){const more=node('details'),list=node('ul');more.append(node('summary',`${s.links.length} sources`));for(const l of s.links){const li=node('li');li.append(push(l.label,()=>openLink(l.url,failed),'story-link'),node('small',l.kind==='original'?'original':l.kind==='report'?'report':site(l.url)));li.firstElementChild!.setAttribute('title',l.url);list.append(li);}more.append(list);c.append(more);}
   const where=push(site(best.url),()=>openLink(best.url,failed),'story-site');where.append(uiIcon('external'));where.title=best.url;where.setAttribute('aria-label',`Open ${site(best.url)} in your browser`);
   const mark=push('',()=>act(mine?{action:'remove',id:mine.id}:{action:'add',kind:'link',title:s.title,text:s.text,url:best.url,from:s.from}),'story-save');mark.append(uiIcon('bookmark'));mark.setAttribute('aria-pressed',String(!!mine));mark.setAttribute('aria-label',mine?`Remove “${s.title}” from saved`:`Save “${s.title}”`);mark.title=mine?'Remove from saved':'Save';
   foot.append(where);if(best.kind)foot.append(node('span',best.kind==='original'?'Original post':'Report','story-kind'));foot.append(mark);c.append(foot);return c;
  }
  const empty=(title:string,text:string,label:string,run:()=>void)=>{const e=node('div','','reader-empty');e.append(node('strong',title),node('p',text),push(label,()=>{dialog.close();run();}));return e;};
  function drawNews(){
   const all=news().sort((a,b)=>b.at-a.at);if(!all.length)return[empty('No news yet','Ask Grok for news about people and companies you choose. It comes here as cards.','Set up a news task…',hooks.plans)];
   const issue=all.find(i=>i.id===at)??all[0];at=issue.id;if(!issue.seen)hooks.seen(issue.id);
   const top=node('div','','reader-top'),pick=node('select');pick.setAttribute('aria-label','Edition');pick.append(...all.map(i=>new Option(`${i.title}, ${when(i.at)}`,String(i.id),false,i.id===issue.id)));pick.onchange=()=>{at=Number(pick.value);only='';draw();};
   top.append(pick,push(full?'Show cards':'Show full text',()=>{full=!full;draw();}));
   const note=node('p',`Found by ${issue.name}. AIs make mistakes, so open the source before you rely on it.`,'reader-note');
   if(full)return[top,article(issue.text,failed),note];
   const {stories,quiet}=issue.news!,names=[...new Set(stories.map(s=>s.from))].filter(Boolean),chips=node('div','','reader-chips');
   if(names.length>1)for(const n of ['',...names]){const b=push(n||'All',()=>{only=n;draw();},'reader-chip');b.append(node('small',String(n?stories.filter(s=>s.from===n).length:stories.length)));b.setAttribute('aria-pressed',String(only===n));chips.append(b);}
   const grid=node('div','','stories');grid.append(...stories.filter(s=>!only||s.from===only).map(s=>card(s)));
   return[top,chips,grid,...(quiet.length&&!only?[node('p',`Nothing with a link for: ${quiet.join(', ')}.`,'reader-note')]:[]),note];
  }
  function drawDocuments(){
   const all=entries.filter(e=>e.kind==='document').reverse();if(!all.length)return[empty('No documents yet','Draft documentation or summarize something with Local AI. The result is kept here.','Open Local AI…',hooks.local)];
   const now=all.find(e=>e.id===doc)??all[0],split=node('div','','reader-split'),list=node('nav'),paper=node('div','','reader-paper'),tools=node('div','','reader-top');doc=now.id;list.setAttribute('aria-label','Documents');
   for(const e of all){const b=push('',()=>{doc=e.id;draw();},'reader-item');b.append(node('strong',e.title),node('small',`${e.from} · ${when(e.at)}`));if(e===now)b.setAttribute('aria-current','true');list.append(b);}
   let sure=false;const gone=push('Remove',()=>{if(!sure){sure=true;gone.textContent='Remove for good?';return;}doc=undefined;act({action:'remove',id:now.id});});
   tools.append(node('small',`${now.from} · ${when(now.at)}`),push('Copy',()=>void navigator.clipboard.writeText(now.text).then(()=>hooks.notice('Document copied.'),failed)),gone);
   paper.append(tools,article(now.text,failed));split.append(list,paper);return[split];
  }
  function drawSaved(){
   const all=entries.filter(e=>e.kind==='link').reverse();if(!all.length)return[empty('Nothing saved yet','Click the bookmark on a story to keep it here.','Show news',()=>void show('news'))];
   const grid=node('div','','stories');grid.append(...all.map(e=>card({from:e.from,title:e.title,text:e.text,day:'',links:[{label:site(e.url),url:e.url,kind:''}]},e)));return[grid];
  }
  function draw(stay=false){
   const top=page.scrollTop,focus=document.activeElement?.getAttribute('aria-label')?.replace(/^(Save|Remove) |( from saved)$/g,'');
   bar.replaceChildren(...([['news','News'],['documents','Documents'],['saved','Saved']] as [Tab,string][]).map(([id,name])=>{const n=id==='saved'?entries.filter(e=>e.kind==='link').length:id==='documents'?entries.filter(e=>e.kind==='document').length:0,b=push(name,()=>{tab=id;draw();bar.querySelector<HTMLElement>('[aria-selected=true]')?.focus();},'reader-tab');b.setAttribute('role','tab');b.setAttribute('aria-selected',String(tab===id));if(n)b.append(node('small',String(n)));return b;}));
   page.replaceChildren(...(tab==='news'?drawNews():tab==='documents'?drawDocuments():drawSaved()));page.scrollTop=stay?top:0;
   if(stay&&focus)[...page.querySelectorAll<HTMLElement>('.story-save')].find(b=>b.getAttribute('aria-label')!.includes(focus))?.focus();
  }
  draw();dialog.open(bar.querySelector<HTMLElement>('[aria-selected=true]')!);
 }
 button.onclick=()=>void show('news',news().filter(i=>!i.seen).at(-1)?.id);
 return{show,paint,/** Keeps what a small AI wrote. */keep:async(text:string,from:string)=>{const all=await call({action:'add',kind:'document',title:titleOf(text),text,from});return all.at(-1)?.id;}};
}

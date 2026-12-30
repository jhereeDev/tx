import {bindContextMenu} from './context-menu';
import {bindDrag} from './arrange';
import {createDialog,labelledInput} from './ui';
import {uiIcon} from './ui-icons';
/** The projects inside one workspace, as signs at the edge of the window. Choosing one swaps the terminals on the screen;
 *  those of the others go on. The folders in `projects/` are found by themselves. */
type Look={mark?:string;hue?:number};
type Saved={shown:string;order:string[];extra:string[];hidden:string[];looks:Record<string,Look>};
const STORE='ax.groups.v1:',WORDS:Record<string,string>={working:'Working',waiting:'Needs you',finished:'Finished',open:'Open'};
const strings=(v:unknown)=>Array.isArray(v)?v.filter((x):x is string=>typeof x==='string'&&!!x&&x.length<=300).slice(0,200):[];
export function readGroups(root:string):Saved{
 let v:any;try{v=JSON.parse(localStorage.getItem(STORE+root)??'null');}catch{/* Then as if new. */}
 const looks:Record<string,Look>={};for(const [k,l] of Object.entries<any>(v?.looks&&typeof v.looks==='object'?v.looks:{}))if(l)looks[k]={...(typeof l.mark==='string'?{mark:l.mark.slice(0,16)}:{}),...(Number.isFinite(l.hue)?{hue:l.hue}:{})};
 return{shown:typeof v?.shown==='string'?v.shown:'',order:strings(v?.order),extra:strings(v?.extra),hidden:strings(v?.hidden),looks};
}
const letters=(text:string)=>[...new Intl.Segmenter().segment(text.trim())].map(s=>s.segment);
/** `cart-mobile` is CM, `shop` SH. */
export function markOf(name:string){const parts=name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);return(parts.length>1?letters(parts[0])[0]+letters(parts[1])[0]:letters(parts[0]??name).slice(0,2).join('')).toUpperCase();}
const hueOf=(path:string)=>[...path].reduce((n,c)=>(n*31+c.codePointAt(0)!)%360,7);
export const groupName=(path:string)=>path.split('/').pop()||path;
type Hooks={root:()=>string;/** The folders directly inside one. Throws when it is not there. */folders:(path:string)=>Promise<string[]>;/** '' without terminals, else open, working, waiting or finished. */state:(work:string)=>string;changed:()=>void;start:()=>void;notice:(message:unknown,error?:boolean)=>void};
export function createGroups(rail:HTMLElement,head:HTMLElement,hooks:Hooks){
 let saved=readGroups(''),found:string[]=[],of='',last='',looked=0,dragging=false;
 const store=()=>{if(of)try{localStorage.setItem(STORE+of,JSON.stringify(saved));}catch{/* A convenience. */}};
 const all=()=>[...new Set([...saved.order,...found,...saved.extra])].filter(p=>(found.includes(p)||saved.extra.includes(p))&&(!saved.hidden.includes(p)||hooks.state(p)!==''));
 async function look(){
  const root=of;looked=Date.now();const list=await hooks.folders('projects').catch(()=>[]);if(root!==of)return;
  found=list.filter(p=>!/^[._]/.test(groupName(p))).sort((a,b)=>a.localeCompare(b));paint();
 }
 /** A workspace was opened, or none is. */
 function open(){of=hooks.root();saved=readGroups(of);found=saved.shown?[saved.shown]:[];if(of)void look();else paint();}
 function show(work:string){if(work===saved.shown)return;saved.shown=work;saved.hidden=saved.hidden.filter(p=>p!==work);if(work&&!found.includes(work)&&!saved.extra.includes(work))saved.extra.push(work);store();paint();hooks.changed();}
 function dress(path:string){
  const mark=labelledInput('Two letters or an emoji',{id:'group-mark',value:saved.looks[path]?.mark??markOf(groupName(path))}),colours=document.createElement('div');colours.className='rail-colours';colours.setAttribute('role','group');colours.setAttribute('aria-label','Colour');let hue=saved.looks[path]?.hue??hueOf(path);
  for(const h of [0,28,48,95,150,190,215,255,285,325]){const b=document.createElement('button');b.type='button';b.style.setProperty('--hue',String(h));b.setAttribute('aria-label',`Colour ${h}`);b.setAttribute('aria-pressed',String(h===hue));b.onclick=()=>{hue=h;for(const c of colours.children)c.setAttribute('aria-pressed',String(c===b));};colours.append(b);}
  const body=document.createElement('div');body.append(mark.field,colours);
  const dialog=createDialog({id:'group-dialog',title:`Icon of ${groupName(path)}`,body,actions:[{id:'group-cancel',label:'Cancel',cancel:true},{id:'group-save',label:'Save',variant:'primary',run:()=>{const text=letters(mark.input.value).slice(0,/\p{Extended_Pictographic}/u.test(mark.input.value)?1:2).join('');saved.looks[path]={...(text?{mark:text}:{}),hue};store();paint();}}],onClose:()=>{mark.destroy();dialog.destroy();}});dialog.open(mark.input);
 }
 function add(){
  const field=labelledInput('Folder in this workspace',{id:'group-folder',placeholder:'projects/shop'}),again=document.createElement('p');again.className='rail-note';again.textContent=saved.hidden.length?`Hidden: ${saved.hidden.map(groupName).join(', ')}. Enter its folder to bring one back.`:'Folders in projects/ show up by themselves.';const body=document.createElement('div');body.append(field.field,again);
  const dialog=createDialog({id:'group-add',title:'Add a project',body,actions:[{id:'group-add-cancel',label:'Cancel',cancel:true},{id:'group-add-save',label:'Add',variant:'primary',run:async()=>{
   const path=field.input.value.trim().replaceAll('\\','/').replace(/^\.?\/+|\/+$/g,'');if(!path||path.split('/').some(p=>!p||p==='.'||p==='..')||/^[a-z]:/i.test(path))throw Error('Enter a folder inside this workspace, such as projects/shop.');
   await hooks.folders(path).catch(()=>{throw Error(`There is no folder ${path} here.`);});if(!found.includes(path)&&!saved.extra.includes(path))saved.extra.push(path);saved.hidden=saved.hidden.filter(p=>p!==path);store();show(path);paint();
  }}],onClose:()=>{field.destroy();dialog.destroy();}});dialog.open(field.input);
 }
 function item(path:string){
  const b=document.createElement('button'),name=path?groupName(path):'Whole workspace',state=hooks.state(path),l=saved.looks[path],on=path===saved.shown;b.type='button';b.className='rail-item';b.dataset.group=path;if(state)b.dataset.state=state;if(on)b.setAttribute('aria-current','true');
  if(path){b.textContent=l?.mark||markOf(name);b.style.setProperty('--hue',String(l?.hue??hueOf(path)));}else{b.classList.add('rail-home');b.append(uiIcon('home'));}
  b.setAttribute('aria-label',[name,WORDS[state]].filter(Boolean).join(', '));b.title=`${name}${state?` · ${WORDS[state]}`:''}${path?`\n${path}`:''}`;b.onclick=()=>show(path);return b;
 }
 function paint(){
  if(dragging)return;const list=of?all():[];
  const now=JSON.stringify([of,saved,list,['',...list].map(hooks.state)]);if(now===last)return;last=now;
  const used=!!of&&(list.length>0||!!saved.shown);rail.hidden=head.hidden=!used;const focused=(document.activeElement as HTMLElement|null)?.closest<HTMLElement>('.rail-item')?.dataset.group;rail.replaceChildren();head.replaceChildren();if(!used)return;
  const line=document.createElement('i');line.className='rail-line';rail.append(item(''),line);
  for(const path of list){
   const b=item(path);rail.append(b);
   bindDrag(b,b,{id:list.indexOf(path),mode:'y',targets:()=>[...rail.querySelectorAll<HTMLElement>('.rail-item:not(.rail-home)')].map(element=>({id:list.indexOf(element.dataset.group!),element})),busy:on=>{dragging=on;if(!on)paint();},drop:(target,place)=>{const rest=list.filter(p=>p!==path);rest.splice(rest.indexOf(list[target])+(place==='after'?1:0),0,path);saved.order=rest;store();}});
   bindContextMenu(b,()=>({label:'Project actions',notice:e=>hooks.notice(e,true),restoreFocus:()=>rail.querySelector<HTMLElement>(`[data-group="${CSS.escape(path)}"]`)?.focus(),items:[{id:'group-icon',label:'Change icon…',run:()=>dress(path)},{id:'group-hide',label:'Hide from the bar',enabled:()=>hooks.state(path)==='',run:()=>{saved.hidden=[...new Set([...saved.hidden,path])];saved.extra=saved.extra.filter(p=>p!==path);store();if(saved.shown===path)show('');paint();}}]}));
  }
  const plus=document.createElement('button');plus.type='button';plus.id='group-new';plus.className='rail-add';plus.append(uiIcon('plus'));plus.title='Add a project';plus.setAttribute('aria-label','Add a project');plus.onclick=add;rail.append(plus);
  const words=document.createElement('div'),name=document.createElement('strong'),where=document.createElement('small'),start=document.createElement('button');name.textContent=saved.shown?groupName(saved.shown):'Whole workspace';where.textContent=saved.shown||'Sessions that belong to no project';words.append(name,where);start.type='button';start.id='group-start';start.append(uiIcon('plus'));start.title='New session here';start.setAttribute('aria-label',`New session in ${name.textContent}`);start.onclick=hooks.start;head.append(words,start);
  if(focused!==undefined)[...rail.querySelectorAll<HTMLElement>('.rail-item')].find(e=>e.dataset.group===focused)?.focus();
 }
 return{open,show,shown:()=>saved.shown,/** Every second or so: states change, and a new folder may be there. */tick:()=>{if(of&&!document.hidden&&Date.now()-looked>20_000)void look();paint();},list:()=>of?all():[]};
}

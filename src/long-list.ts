/** Rows of a long list, added as the user scrolls. A project can have many thousands of changes, and drawing all of
 * them on every refresh costs hundreds of megabytes. A refresh keeps how far the list was filled, and its place. */
const STEP=300;
/** What a list shows now. Older ones may still get a late event and must not add their rows to it. */
const current=new WeakMap<HTMLElement,{rows:number;watch?:IntersectionObserver}>();
/** Call before showing something else in the list. */
export function resetLong(list:HTMLElement){current.get(list)?.watch?.disconnect();current.delete(list);}
export function fillLong<T>(list:HTMLElement,items:T[],row:(item:T)=>HTMLElement){
 const top=list.scrollTop,wanted=Math.max(STEP,current.get(list)?.rows??0);resetLong(list);
 const own:{rows:number;watch?:IntersectionObserver}={rows:0};current.set(list,own);
 const more=document.createElement('button');more.className='file-row more-rows';
 const add=(count:number)=>{
  if(current.get(list)!==own)return;
  const part=document.createDocumentFragment();for(const end=Math.min(items.length,own.rows+count);own.rows<end;own.rows++)part.append(row(items[own.rows]));
  more.remove();list.append(part);
  if(own.rows<items.length){more.textContent=`${(items.length-own.rows).toLocaleString()} more…`;list.append(more);}else own.watch?.disconnect();
 };
 more.onclick=()=>add(STEP);list.replaceChildren();add(wanted);list.scrollTop=top;
 if(own.rows>=items.length)return;
 own.watch=new IntersectionObserver(e=>{if(!e.some(x=>x.isIntersecting))return;add(STEP);own.watch!.unobserve(more);if(more.isConnected)own.watch!.observe(more);},{root:list,rootMargin:'400px'});own.watch.observe(more);
}

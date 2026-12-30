/** Arrange things by dragging. Pointer events, because Windows' own drag and drop belongs to files here. */
export type Place='before'|'after'|'swap';
export type Drag={/** What is dragged. */id:number;/** Everything it can be dropped on, with its id. */targets:()=>{id:number;element:HTMLElement}[];/** `swap` trades places, the others put it before or after along that axis. */mode:'swap'|'x'|'y';drop:(target:number,place:Place)=>void;/** True from the first real movement until it is over. */busy?:(on:boolean)=>void};
const FAR=6;
export function bindDrag(handle:HTMLElement,source:HTMLElement,drag:Drag){
 handle.addEventListener('pointerdown',down=>{
  const button=(down.target as HTMLElement).closest('button');
  if(down.button!==0||!down.isPrimary||button&&button!==handle)return;
  // Pressing the mouse takes the focus away from the terminal the user types in. A drag gives it back.
  const focused=document.activeElement as HTMLElement|null;let moving=false,over:{id:number;element:HTMLElement;place:Place}|undefined;
  const clear=()=>{if(over){delete over.element.dataset.drop;over=undefined;}};
  const move=(e:PointerEvent)=>{
   if(e.pointerId!==down.pointerId)return;
   if(!moving){
    if(Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY)<FAR)return;
    moving=true;drag.busy?.(true);handle.setPointerCapture(down.pointerId);source.dataset.dragging='';document.body.dataset.arranging='';
   }
   clear();
   for(const {id,element} of drag.targets()){
    const r=element.getBoundingClientRect();if(id===drag.id||!r.width||e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)continue;
    const place:Place=drag.mode==='swap'?'swap':(drag.mode==='x'?e.clientX>r.left+r.width/2:e.clientY>r.top+r.height/2)?'after':'before';
    over={id,element,place};element.dataset.drop=place;break;
   }
  };
  const end=(drop:boolean)=>{
   const to=over;clear();
   removeEventListener('pointermove',move,true);removeEventListener('pointerup',up,true);removeEventListener('pointercancel',cancel,true);removeEventListener('blur',cancel);removeEventListener('keydown',key,true);handle.removeEventListener('lostpointercapture',cancel);
   if(!moving)return;
   delete source.dataset.dragging;delete document.body.dataset.arranging;
   // The click that ends a drag must not also open what was dragged.
   const quiet=(e:Event)=>{e.stopPropagation();e.preventDefault();};addEventListener('click',quiet,{capture:true,once:true});setTimeout(()=>removeEventListener('click',quiet,true));
   if(handle.hasPointerCapture(down.pointerId))handle.releasePointerCapture(down.pointerId);
   if(drop&&to)drag.drop(to.id,to.place);
   drag.busy?.(false);if(focused?.isConnected&&focused!==document.body)focused.focus();
  };
  const up=(e:PointerEvent)=>{if(e.pointerId===down.pointerId)end(true);},cancel=()=>end(false);
  // Escape ends the drag only. It must not reach the AI, where it would stop its work.
  const key=(e:KeyboardEvent)=>{if(moving&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();end(false);}};
  addEventListener('pointermove',move,true);addEventListener('pointerup',up,true);addEventListener('pointercancel',cancel,true);addEventListener('blur',cancel);addEventListener('keydown',key,true);handle.addEventListener('lostpointercapture',cancel);
 });
}
/** The same list with one entry at its new place. */
export function arranged<T>(list:T[],from:number,to:number,place:Place){
 const next=[...list];if(from<0||to<0||from===to)return next;
 if(place==='swap'){[next[from],next[to]]=[next[to],next[from]];return next;}
 const [one]=next.splice(from,1);next.splice(next.indexOf(list[to])+(place==='after'?1:0),0,one);return next;
}

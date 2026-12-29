import type {Item} from './terminals';
/**
 * Which AIs finished while the user was looking elsewhere. A message on the screen goes away; this stays until the user
 * has seen the terminal, or the AI works again.
 */
export function createFinished(button:HTMLButtonElement,hooks:{sessions:()=>Item[];/** The user has this terminal in front of them. */seen:(item:Item)=>boolean;show:(id:number)=>void}){
 const ids=new Set<number>();button.hidden=true;button.title='AIs that finished while you looked elsewhere. Click to see the first one.';
 function paint(){
  const list=hooks.sessions();
  for(const id of ids){const t=list.find(t=>t.id===id);if(!t||t.status!=='ready'||hooks.seen(t))ids.delete(id);}
  button.hidden=!ids.size;const text=`${ids.size} finished`;if(button.textContent!==text)button.textContent=text;
  for(const t of list){if(ids.has(t.id))t.host.dataset.finished='';else delete t.host.dataset.finished;const tab=document.querySelector<HTMLElement>(`#terminal-tabs [data-terminal="${t.id}"]`);if(tab){if(ids.has(t.id))tab.dataset.finished='';else delete tab.dataset.finished;}}
 }
 button.onclick=()=>{const id=[...ids][0];if(id!==undefined)hooks.show(id);paint();};
 setInterval(paint,500);
 return {add(item:Item){ids.add(item.id);paint();}};
}

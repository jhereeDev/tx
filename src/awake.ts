/** Asks Windows to stay awake while `wanted`. Says so only once Windows agreed, and tries again after a failure. */
export function createAwake(hooks:{wanted:()=>boolean;set:(on:boolean)=>Promise<unknown>;failed:(e:unknown)=>void;/** Windows agreed or gave it back. */changed?:()=>void}){
 let held=false,busy=false,again=0,told=false;
 async function check(){
  const next=hooks.wanted();if(busy||next===held||next&&Date.now()<again)return;busy=true;
  try{await hooks.set(next);held=next;told=false;hooks.changed?.();}
  catch(e){again=Date.now()+60_000;if(!told){told=true;hooks.failed(e);}}
  finally{busy=false;}
  // It may have changed meanwhile.
  if(hooks.wanted()!==held&&Date.now()>=again)void check();
 }
 return {check,held:()=>held};
}

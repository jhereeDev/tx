import {clock} from './usage';
import type {Item} from './terminals';
/** What TX types after the reset. The AI still has its whole conversation. */
export const GO_ON='The usage limit has reset. Continue where you stopped.';
/** A request right at the reset can still be refused. */
const WAIT=60;
/** How long TX looks for a free message box, and how late a plan may still start, for example after sleep. */
const TRY=10*60,LATE=6*3600;
type Plan={/** The reset the user agreed to. */at:number;conversation?:string;tried?:number;busy?:boolean};
/**
 * Goes on with Codex work that a usage limit cut off, once that limit has reset. Claude Code does that by itself, and so
 * does TX for Codex while "AIs can talk" is on. The user asks for it each time, for one
 * terminal, one conversation and one limit. TX cannot know that the AI may work again before it answers, so this is one
 * try at the time its CLI named. It types only into an empty message box, and work started there meanwhile ends the plan.
 */
export function createResume(hooks:{sessions:()=>Item[];/** "AIs can talk" is on, which continues it already. */talks:()=>boolean;/** What the CLI of this terminal last reported. */reading:(id:number)=>{until:number|null;cut:number|null}|undefined;idle:(id:number)=>boolean;type:(id:number,text:string,wanted:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;tell:(text:string,tone:'attention'|'done',id:number)=>void;changed:()=>void}){
 const plans=new Map<number,Plan>();
 const label=(t:Item)=>t.displayName??t.profile.label;
 const drop=(id:number)=>{if(plans.delete(id))hooks.changed();};
 async function attempt(id:number,plan:Plan,session:Item){
  plan.busy=true;
  try{
   const done=await hooks.type(id,GO_ON,()=>plans.get(id)===plan);if(done==='refused')return;
   // Never a second time, also when only the Enter is missing.
   if(plans.get(id)===plan)drop(id);if(done==='sent')hooks.tell(`${label(session)} goes on, because its usage limit has reset.`,'done',id);
  }
  catch{/* The next round tries again. */}finally{plan.busy=false;}
 }
 return {
  /** The terminals of a limit whose own last task it cut off, and that did nothing since. */
  cut:(ids:number[])=>ids.filter(id=>{const t=hooks.sessions().find(t=>t.id===id);return!hooks.talks()&&!!t?.running&&t.profile.command==='codex'&&t.status!=='working'&&(hooks.reading(id)?.cut??0)*1000>Date.now();}),
  planned:(id:number)=>plans.get(id)?.at,any:()=>plans.size>0,cancel:drop,leave(){plans.clear();hooks.changed();},
  plan(id:number){const r=hooks.reading(id),t=hooks.sessions().find(t=>t.id===id);if(!r?.cut||!t?.running)return false;plans.set(id,{at:Math.max(r.cut,r.until??0),conversation:t.conversation});hooks.changed();return true;},
  /** Work began there. The CLI's own note of the limit can outlive that, so it cannot tell. */
  started(id:number){const plan=plans.get(id);if(plan&&!plan.busy)drop(id);},
  /** After each fresh reading. */
  tick(now=Date.now()/1000){
   for(const [id,plan] of plans){
    if(plan.busy)continue;
    const session=hooks.sessions().find(t=>t.id===id);if(!session?.running){drop(id);continue;}
    const r=hooks.reading(id);if(!r)continue;
    // Somebody went on there already.
    if(!r.cut||session.conversation!==plan.conversation){drop(id);continue;}
    // Another limit, such as the weekly one, still holds. The user agreed to this reset, not to that one.
    if(r.until&&r.until>plan.at+60){drop(id);hooks.tell(`${label(session)} has to wait longer: its limit now resets at ${clock(r.until)}. You can ask again to continue then.`,'attention',id);continue;}
    if(now<plan.at+WAIT||r.until)continue;
    if(now>plan.at+LATE){drop(id);hooks.tell(`${label(session)} did not go on: its limit reset long ago, at ${clock(plan.at)}.`,'attention',id);continue;}
    plan.tried??=now;
    if(hooks.idle(id))void attempt(id,plan,session);
    else if(now>plan.tried+TRY){drop(id);hooks.tell(`${label(session)} can work again, but TX found no empty message box there. Close its limit screen or finish what is in the prompt, then go on by hand.`,'attention',id);}
   }
  },
 };
}

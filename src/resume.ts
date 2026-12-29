import {clock} from './usage';
import type {Item} from './terminals';
/** What TX types after the reset. The AI still has its whole conversation. */
export const GO_ON='The usage limit has reset. Continue where you stopped.';
/** A request right at the reset can still be refused. */
const WAIT=60;
/** How long TX looks for a free message box, and how late a plan may still start, for example after sleep. */
const TRY=10*60,LATE=6*3600;
/** What the user agreed to: this conversation, the limit that cut it off (`cut`), and the time to go on (`at`). */
type Plan={at:number;cut:number;conversation?:string;touched?:number;tried?:number;busy?:boolean};
/**
 * Goes on with Codex work that a usage limit cut off, once that limit has reset. Claude Code does that by itself, and so
 * does TX for Codex while "AIs can talk" is on. The user asks for it each time, for one terminal, one conversation and one
 * limit. TX cannot know that the AI may work again before it answers, so this is one try at the time its CLI named. It
 * types only into an empty message box. Whatever the user does there meanwhile, or any work that starts, ends the plan.
 */
export function createResume(hooks:{sessions:()=>Item[];/** "AIs can talk" is on, which continues it already. */talks:()=>boolean;/** What the CLI of this terminal reported in the last minutes. */reading:(id:number)=>{until:number|null;cut:number|null}|undefined;idle:(id:number)=>boolean;type:(id:number,text:string,wanted:()=>boolean)=>Promise<'refused'|'pasted'|'sent'>;tell:(text:string,tone:'attention'|'done',id:number)=>void;changed:()=>void}){
 const plans=new Map<number,Plan>();
 const find=(id:number)=>hooks.sessions().find(t=>t.id===id);
 const label=(t:Item)=>t.displayName??t.profile.label;
 const drop=(id:number)=>{if(plans.delete(id))hooks.changed();};
 /** Why the plan no longer holds, or undefined. An empty text needs no message. */
 function over(plan:Plan,t:Item|undefined,now:number):string|undefined{
  if(!t?.running||t.conversation!==plan.conversation||t.status==='working')return'';
  if(t.touched!==plan.touched)return`${label(t)} will not go on by itself, because you typed there.`;
  if(hooks.talks())return`${label(t)} will not go on by itself: AIs can talk is on now.`;
  if(now>plan.at+LATE)return`${label(t)} did not go on: its limit reset long ago, at ${clock(plan.at)}.`;
  const r=hooks.reading(t.id);if(!r)return;
  if(r.cut!==plan.cut)return'';
  // Another limit, such as the weekly one, still holds. The user agreed to this reset, not to that one.
  if(r.until&&r.until>plan.at+60)return`${label(t)} has to wait longer: its limit now resets at ${clock(r.until)}. You can ask again to continue then.`;
 }
 async function attempt(id:number,plan:Plan,t:Item){
  plan.busy=true;
  try{
   const done=await hooks.type(id,GO_ON,()=>plans.get(id)===plan&&over(plan,find(id),Date.now()/1000)===undefined&&!!hooks.reading(id));if(done==='refused')return;
   // Never a second time, also when only the Enter is missing.
   if(plans.get(id)===plan)drop(id);if(done==='sent')hooks.tell(`${label(t)} goes on, because its usage limit has reset.`,'done',id);
  }catch{/* The next round tries again. */}finally{plan.busy=false;}
 }
 const offered=(id:number)=>{const t=find(id);return!hooks.talks()&&!!t?.running&&t.profile.command==='codex'&&t.status!=='working'&&(hooks.reading(id)?.cut??0)*1000>Date.now();};
 return {
  /** The terminals of a limit whose own last task it cut off, and that did nothing since. */
  cut:(ids:number[])=>ids.filter(offered),
  planned:(id:number)=>plans.get(id)?.at,all:()=>[...plans].map(([id,p])=>({id,at:p.at})),any:()=>plans.size>0,cancel:drop,leave(){if(!plans.size)return;plans.clear();hooks.changed();},
  /** Returns why not, or undefined when it is planned. */
  plan(id:number):string|undefined{
   const t=find(id),r=hooks.reading(id);if(!t||!r?.cut||!offered(id))return'It has nothing to go on with any more.';
   if(!hooks.idle(id))return`Close the limit screen of ${label(t)} first, or finish what is in its message box. Then ask again.`;
   plans.set(id,{at:Math.max(r.cut,r.until??0),cut:r.cut,conversation:t.conversation,touched:t.touched});hooks.changed();
  },
  /** Work began there, also in the moment before TX sends. The CLI's own note of the limit can outlive that. */
  started:drop,
  /** Every second, also when no numbers arrive. */
  tick(now=Date.now()/1000){
   for(const [id,plan] of plans){
    const t=find(id),why=over(plan,t,now);if(why!==undefined){drop(id);if(why)hooks.tell(why,'attention',id);continue;}
    const r=hooks.reading(id);if(plan.busy||!r||now<plan.at+WAIT||r.until)continue;
    plan.tried??=now;
    if(hooks.idle(id))void attempt(id,plan,t!);
    else if(now>plan.tried+TRY){drop(id);hooks.tell(`${label(t!)} can work again, but TX found no empty message box there. Close its limit screen, then go on by hand.`,'attention',id);}
   }
  },
 };
}

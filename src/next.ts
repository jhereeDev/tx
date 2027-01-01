/** The one thing that helps most now. TX proposes it from the state of the project; a click does it. */
export type Now={/** AI accounts that can start here. */ready:number;/** AIs that are open. */open:number;/** Something was asked in this project. */asked:boolean;/** TX could let the AIs test each other, and waits for the first yes. */offer:boolean;/** A task whose defect is proven and still there. */broken?:string;/** Finished work that waits for a click to be tested. */untested?:string;/** An AI works or a test runs. */busy:boolean;/** Changed files that are not committed. */changes:number};
export type Step={id:'connect'|'open'|'ask'|'allow'|'broken'|'test'|'look';text:string;button:string;task?:string};
export function nextStep(n:Now):Step|undefined{
 if(!n.ready&&!n.open)return{id:'connect',text:'Connect your first AI. Claude, Codex or Grok, with the plan you already have.',button:'Connect an AI'};
 if(!n.open)return{id:'open',text:'Your AIs are ready. Open them to begin.',button:'Open my AIs'};
 if(n.broken)return{id:'broken',text:'A test shows that something breaks.',button:'Show me',task:n.broken};
 if(n.offer&&n.asked)return{id:'allow',text:'Your AIs can test each other’s work by themselves.',button:'Show me how'};
 if(n.busy)return;
 if(!n.asked)return{id:'ask',text:'Say what you want to build, in your own words.',button:'Tell the AI'};
 if(n.untested)return{id:'test',text:'New work is finished and not tested yet.',button:'Look at it',task:n.untested};
 if(n.changes)return{id:'look',text:`${n.changes} ${n.changes===1?'file has':'files have'} changed. Look at what your AIs did.`,button:'Show the changes'};
}
/** The first round through TX, done by doing it. It goes away when all of it has happened once in this project. */
export const guide=(n:Now&{tested:boolean})=>[{text:'Connect an AI',done:n.ready>0||n.open>0},{text:'Open it',done:n.open>0||n.asked},{text:'Tell it what you want',done:n.asked},{text:'Let another AI test it',done:n.tested}];

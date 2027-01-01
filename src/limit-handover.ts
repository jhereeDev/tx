export type Writer={id:number;account?:string;folder:string;ready:boolean;room:number|null};
export function successor(source:Writer,others:Writer[]):Writer|undefined{return others.filter(t=>t.id!==source.id&&!!t.account&&t.account!==source.account&&t.folder===source.folder&&t.ready&&t.room!==null&&t.room<95).sort((a,b)=>a.room!-b.room!||a.id-b.id)[0];}
export async function transfer(source:Writer,others:Writer[],hooks:{stop:()=>Promise<void>;retire:()=>void;move:(id:number)=>Promise<void>;send:(id:number)=>Promise<void>}):Promise<number|undefined>{
 const next=successor(source,others);if(!next)return;
 await hooks.stop();hooks.retire();await hooks.move(next.id);await hooks.send(next.id);return next.id;
}

/** Original encoded bytes, shared across every chat pane in this window. */
type Entry={owner:number;key:string;url:string;size:number;used:number};
export class PictureCache {
 private entries=new Map<string,Entry>();private owners=new Map<number,{keys:Set<string>;visible:boolean}>();private pins=new Map<string,number>();private pending=new Map<string,Promise<string>>();private queue:Promise<unknown>=Promise.resolve();private clock=0;
 constructor(readonly limit=48*1024*1024,private create=(b:Blob)=>URL.createObjectURL(b),private revoke=(u:string)=>URL.revokeObjectURL(u)){}
 get bytes(){return [...this.entries.values()].reduce((n,e)=>n+e.size,0);}
 private id(owner:number,key:string){return `${owner}:${key}`;}
 private wanted(owner:number,key:string){return !!this.pins.get(this.id(owner,key))||!!(this.owners.get(owner)?.visible&&this.owners.get(owner)?.keys.has(key));}
 private drop(id:string){const e=this.entries.get(id);if(e){this.entries.delete(id);this.revoke(e.url);}}
 private sweep(){for(const [id,e] of this.entries)if(!this.wanted(e.owner,e.key))this.drop(id);}
 keep(owner:number,keys:Set<string>,visible:boolean){this.owners.set(owner,{keys:new Set(keys),visible});this.sweep();}
 visibility(owner:number,visible:boolean){const state=this.owners.get(owner);if(state)state.visible=visible;this.sweep();}
 pin(owner:number,key:string){const id=this.id(owner,key);this.pins.set(id,(this.pins.get(id)??0)+1);let closed=false;return()=>{if(closed)return;closed=true;const n=(this.pins.get(id)??1)-1;if(n)this.pins.set(id,n);else this.pins.delete(id);this.sweep();};}
 release(owner:number){this.owners.delete(owner);this.sweep();}
 get(owner:number,key:string,mime:string,fetch:()=>Promise<ArrayBuffer|number[]>):Promise<string>{
  const id=this.id(owner,key),old=this.entries.get(id);if(old&&this.wanted(owner,key)){old.used=++this.clock;return Promise.resolve(old.url);}const pending=this.pending.get(id);if(pending)return pending;
  const work=this.queue.catch(()=>{}).then(async()=>{
   if(!this.wanted(owner,key))throw Error('This picture is no longer shown.');
   const bytes=await fetch();if(!this.wanted(owner,key))throw Error('This picture is no longer shown.');
   if(!/^image\/(png|jpeg|gif|webp)$/.test(mime)||!bytes)throw Error('Not a picture');
   const blob=new Blob([new Uint8Array(bytes)],{type:mime});if(blob.size>10*1024*1024||blob.size>this.limit)throw Error('This picture is too large.');
   this.sweep();
   while(this.bytes+blob.size>this.limit){const victim=[...this.entries].filter(([id])=>!this.pins.has(id)).sort((a,b)=>Number(!!this.owners.get(a[1].owner)?.visible)-Number(!!this.owners.get(b[1].owner)?.visible)||a[1].used-b[1].used)[0];if(!victim)throw Error('Close an open picture before opening another.');this.drop(victim[0]);}
   const url=this.create(blob);this.entries.set(id,{owner,key,url,size:blob.size,used:++this.clock});return url;
  });
  this.pending.set(id,work);this.queue=work.catch(()=>{});void work.finally(()=>{if(this.pending.get(id)===work)this.pending.delete(id);}).catch(()=>{});return work;
 }
}
export const chatPictures=new PictureCache();

import {test,expect} from '@playwright/test';
import {PictureCache} from '../src/chat-pictures';
function fixture(limit=48){let next=0;const live=new Map<string,number>(),revoked:string[]=[];const c=new PictureCache(limit,b=>{const u=`blob:${++next}`;live.set(u,b.size);return u;},u=>{live.delete(u);revoked.push(u);});return{c,live,revoked};}
const data=(size=8)=>async()=>new Uint8Array(size).fill(7).buffer;
test('removed message releases its image except while the large picture is open',async()=>{
 const {c,live}=fixture();c.keep(1,new Set(['a','b']),true);const a=await c.get(1,'a','image/png',data()),b=await c.get(1,'b','image/png',data());const close=c.pin(1,'a');c.keep(1,new Set(),true);expect([...live.keys()]).toEqual([a]);expect(live.has(b)).toBe(false);close();expect(live.size).toBe(0);
});
test('all panes share one budget and an open picture survives eviction',async()=>{
 const {c,live}=fixture(16);c.keep(1,new Set(['a','b']),true);c.keep(2,new Set(['c']),true);const a=await c.get(1,'a','image/png',data());const close=c.pin(1,'a');await c.get(1,'b','image/png',data());await c.get(2,'c','image/png',data());expect(c.bytes).toBe(16);expect(live.has(a)).toBe(true);close();c.release(1);c.release(2);expect(live.size).toBe(0);
});
test('hidden panes release first and reload original bytes on reveal',async()=>{
 const {c,live}=fixture();let calls=0;c.keep(1,new Set(['a']),true);const fetch=async()=>{calls++;return data(12)();};const a=await c.get(1,'a','image/png',fetch);c.visibility(1,false);expect(live.size).toBe(0);c.visibility(1,true);const b=await c.get(1,'a','image/png',fetch);expect(b).not.toBe(a);expect(calls).toBe(2);expect(live.get(b)).toBe(12);
});
test('late image is not retained after the message or pane disappeared',async()=>{
 const {c,live}=fixture();c.keep(1,new Set(['a']),true);let done!:(b:ArrayBuffer)=>void,started!:(v:void)=>void;const begun=new Promise<void>(r=>started=r);const fetch=()=>{started();return new Promise<ArrayBuffer>(r=>done=r);};const p=c.get(1,'a','image/png',fetch);await begun;c.release(1);done(new ArrayBuffer(8));await expect(p).rejects.toThrow();expect(live.size).toBe(0);
});

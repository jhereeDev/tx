import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
/** The backend of remote_access.rs, whose rules are tested there. Here: what the user sees, and what is typed. */
async function ready(page:Page,o:object={}){
 await page.addInitScript(o=>{const w=window as any;w.r={net:{network:{id:'T1',name:'me@example.com',owner:'me@example.com',host:'pc.tail1.ts.net'},confirmed:false},on:false,may:true,devices:[],asking:null,code:null,answers:[],...o};let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);w.listeners={};v.invoke=async(c:string,a:any)=>{
  if(c==='plugin:event|listen'){w.listeners[a.event]=v.callbacks.get(a.handler);return old(c,a);}
  if(c!=='remote_access')return old(c,a);w.calls.push({c,a});const g=a.given,r=w.r;switch(g.action){case'network':if(r.fail)throw Error(r.fail);return r.net;case'on':r.on=true;return{on:true};case'off':r.on=false;return null;case'code':r.code='ABCD2345';return{};case'allow':r.asking=null;if(g.may!=='no')r.devices.push({id:'d1',name:'Phone',may:g.may,last:1798434000,here:true});return{};case'remove':r.devices=[];return{};case'still':return{may:r.may};case'answer':r.answers.push(g.result);return null;}
  return r.on?{on:true,address:'http://pc.tail1.ts.net:47800',asking:r.asking,code:r.code,devices:structuredClone(r.devices),log:[]}:{on:false};};real=v;}});},o);
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');}
const show=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('phone or laptop');await page.keyboard.press('Enter');await expect(page.locator('#remote-dialog')).toBeVisible();};
const did=async(page:Page,action:string)=>(await calls(page,'remote_access')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
const ask=(page:Page,wish:object)=>page.evaluate(wish=>{const w=window as any,n=w.r.answers.length;w.listeners['remote-ask']({event:'remote-ask',id:1,payload:{token:n+1,wish}});return new Promise(r=>{const t=setInterval(()=>{if(w.r.answers.length>n){clearInterval(t);r(w.r.answers.at(-1));}},30);});},wish);
const typed=async(page:Page,id:number)=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id).map((a:any)=>a.data).join('');
test('it is off, says which network it is, and opens only after the user confirmed that one',async({page})=>{
 await ready(page);await page.waitForTimeout(1300);expect(await calls(page,'remote_access')).toEqual([]);await expect(page.locator('#remote-badge')).toBeHidden();
 await show(page);const dialog=page.locator('#remote-dialog');await expect(dialog).toContainText('me@example.com');await expect(dialog).toContainText('can run commands on this PC');expect(await did(page,'on')).toEqual([]);
 await dialog.locator('#remote-start').click();await expect.poll(()=>did(page,'on')).toEqual([{action:'on',network:'T1',workspace:expect.stringContaining('fixture')}]);await expect(dialog).toContainText('http://pc.tail1.ts.net:47800');await expect(page.locator('#remote-badge')).toBeVisible();
 await dialog.locator('#remote-stop').click();await expect(page.locator('#remote-badge')).toBeHidden();expect(await did(page,'off')).toHaveLength(1);
});
test('a network with devices of others stays closed and says why',async({page})=>{
 await ready(page,{fail:'This PC is in a Tailscale network with 36 devices that are not yours.'});await show(page);await expect(page.locator('#remote-dialog')).toContainText('36 devices that are not yours');await expect(page.locator('#remote-start')).toHaveCount(0);
});
test('a device comes in by a code and a yes on the PC, and can be removed',async({page})=>{
 await ready(page);await show(page);const dialog=page.locator('#remote-dialog');await dialog.locator('#remote-start').click();await dialog.locator('#remote-add').click();await expect(dialog.locator('.remote-code')).toHaveText('ABCD 2345');
 await page.evaluate(()=>{const r=(window as any).r;r.code=null;r.asking={id:'a1',name:'<b>Phone</b>'};});await expect(dialog.locator('.remote-ask')).toContainText('<b>Phone</b> wants in');await dialog.locator('#remote-look').click();expect(await did(page,'allow')).toEqual([{action:'allow',id:'a1',may:'look'}]);
 await expect(dialog.locator('.remote-devices')).toContainText('Looks only');await expect(page.locator('#remote-badge')).toHaveText('Open to 1 device');await dialog.getByRole('button',{name:'Remove'}).click();await expect(dialog.locator('.remote-devices')).toHaveCount(0);
});
test('a prompt goes to the AI it is for, and not once the device was removed or the AI is busy',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await expect(page.locator('#remote-badge')).toBeVisible();await page.locator('#remote-close').click();const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 expect(await ask(page,{kind:'send',id:String(ids[1]),text:'run the tests',device:'d1'})).toEqual({state:'sent'});expect(await typed(page,ids[1])).toMatch(/run the tests[^]*\r/);expect(await typed(page,ids[0])).not.toContain('run the tests');
 await page.evaluate(()=>{(window as any).r.may=false;});expect(await ask(page,{kind:'send',id:String(ids[0]),text:'too late',device:'d1'})).toMatchObject({state:'refused'});expect(await typed(page,ids[0])).not.toContain('too late');expect(await ask(page,{kind:'send',id:'99',text:'x',device:'d1'})).toMatchObject({state:'refused'});
});
test('a key answers only the question the device saw',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 expect(await ask(page,{kind:'key',id:String(id),key:'1',screen:1,device:'d1'})).toMatchObject({state:'refused'});
 await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(page.locator('.pane-status').first()).toHaveText('Needs you',{timeout:6000});await page.waitForTimeout(1300);
 const screen=(await did(page,'publish')).at(-1).screens[id].screen;expect(await ask(page,{kind:'key',id:String(id),key:'2',screen:screen-1,device:'d1'})).toMatchObject({state:'refused',why:expect.stringContaining('changed')});
 await say(page,0,'\x1b[2J\x1b[HDelete everything?\r\n❯ 1. Yes\r\n  2. No\r\n');expect(await ask(page,{kind:'key',id:String(id),key:'1',screen,device:'d1'})).toMatchObject({state:'refused'});expect(await typed(page,id)).not.toMatch(/1$/);
 await page.waitForTimeout(1300);const now=(await did(page,'publish')).at(-1).screens[id].screen;expect(await ask(page,{kind:'key',id:String(id),key:'2',screen:now,device:'d1'})).toEqual({state:'sent'});expect(await typed(page,id)).toMatch(/2$/);
});
test('a prompt on its way stops when the user removes the device or closes access',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.evaluate(()=>{const r=(window as any).r;r.devices=[{id:'d1',name:'Phone',may:'type',last:1798434000,here:true}];});await expect(page.locator('.remote-devices')).toContainText('Phone');
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 // The backend still says yes here, as in the moment before it hears of it.
 let answer=ask(page,{kind:'send',id:String(ids[0]),text:'first one',device:'d1'});await expect.poll(()=>typed(page,ids[0])).toContain('first one');await page.locator('.remote-devices').getByRole('button',{name:'Remove'}).click();expect(await answer).toMatchObject({state:'pasted'});expect(await typed(page,ids[0])).not.toMatch(/\r/);
 answer=ask(page,{kind:'send',id:String(ids[1]),text:'second one',device:'d2'});await expect.poll(()=>typed(page,ids[1])).toContain('second one');await page.locator('#remote-stop').click();expect(await answer).toMatchObject({state:'pasted'});expect(await typed(page,ids[1])).not.toMatch(/\r/);
});
test('what waits behind a slow write is not written after access ended',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await expect(page.locator('#remote-badge')).toBeVisible();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke;w.hold=new Promise<void>(r=>w.letGo=r);t.invoke=async(c:string,a:any)=>{if(c==='terminal_write'&&!w.held){w.held=true;await old(c,a);await w.hold;return;}return old(c,a);};});
 const long='x'.repeat(9000),answer=ask(page,{kind:'send',id:String(id),text:long,device:'d1'});await expect.poll(()=>page.evaluate(()=>(window as any).held)).toBe(true);const before=(await typed(page,id)).length;await page.locator('#remote-stop').click();await page.evaluate(()=>(window as any).letGo());
 expect(await answer).toMatchObject({state:'pasted'});expect((await typed(page,id)).length).toBe(before);expect(await typed(page,id)).not.toMatch(/\r/);
});
test('leaving the project while Tailscale still opens closes it again',async({page})=>{
 await ready(page);await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke;w.go=new Promise<void>(r=>w.opened=r);t.invoke=async(c:string,a:any)=>{if(c==='remote_access'&&a.given.action==='on')await w.go;return old(c,a);};});
 await show(page);await page.locator('#remote-start').click();await page.evaluate(()=>{(document.querySelector('#remote-dialog') as HTMLDialogElement).close();});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Close project');await page.keyboard.press('Enter');await page.locator('#leave-here').click();
 await expect.poll(async()=>(await did(page,'off')).length).toBeGreaterThan(0);await page.evaluate(()=>(window as any).opened());await expect.poll(()=>page.evaluate(()=>(window as any).r.on)).toBe(false);await page.waitForTimeout(1300);expect(await did(page,'publish')).toEqual([]);await expect(page.locator('#remote-badge')).toBeHidden();
});
test('a key that had to wait does not answer another question',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(page.locator('.pane-status').first()).toHaveText('Needs you',{timeout:6000});
 await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke;w.hold=new Promise<void>(r=>w.letGo=r);t.invoke=async(c:string,a:any)=>{if(c==='terminal_write'&&!w.held){w.held=true;await old(c,a);await w.hold;return;}return old(c,a);};});
 await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.press('ArrowDown');await page.waitForTimeout(2600);const screen=(await did(page,'publish')).at(-1).screens[id].screen,answer=ask(page,{kind:'key',id:String(id),key:'1',screen,device:'d1'});await page.waitForTimeout(400);
 await say(page,0,'\x1b[2J\x1b[HDelete everything?\r\n❯ 1. Yes\r\n  2. No\r\n');await page.waitForTimeout(300);await page.evaluate(()=>(window as any).letGo());expect(await answer).toMatchObject({state:'refused'});expect(await typed(page,id)).not.toMatch(/1$/);
});
test('a prompt from the phone starts a new exchange between the AIs, like one typed on the PC',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('AIs can talk');await page.keyboard.press('Enter');
 const entered=async()=>(await calls(page,'terminal_talk')).flatMap((a:any)=>a.given.members??[]).filter((m:any)=>m.id===id&&m.entered).length;await page.waitForTimeout(1200);const before=await entered();
 expect(await ask(page,{kind:'send',id:String(id),text:'hello',device:'d1'})).toMatchObject({state:'sent'});await expect.poll(entered).toBe(before+1);
});
test('a prompt from the phone counts like one typed here, once, and an answer key does not',async({page})=>{
 const points=async(page:Page)=>(await calls(page,'checkpoints')).map((a:any)=>a.given).filter((g:any)=>g.action==='take').map((g:any)=>g.label);
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 // The checkpoint comes first, then the text.
 expect(await points(page)).toEqual([]);expect(await ask(page,{kind:'send',id:String(id),text:'hello',device:'d1'})).toMatchObject({state:'sent'});expect(await points(page)).toEqual(['Before you asked Claude One']);
 const order=await page.evaluate(()=>(window as any).calls.map((c:any)=>c.c==='terminal_write'&&c.a.data.includes('hello')?'text':c.c==='checkpoints'&&JSON.stringify(c.a).includes('Before you asked')?'checkpoint':'').filter(Boolean));expect(order).toEqual(['checkpoint','text']);
 await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await page.waitForTimeout(1500);const screen=(await did(page,'publish')).at(-1).screens[id].screen;expect(await ask(page,{kind:'key',id:String(id),key:'1',screen,device:'d1'})).toMatchObject({state:'sent'});await page.waitForTimeout(500);expect(await points(page)).toHaveLength(1);
});
test('a prompt from the phone cancels a task that still waits for that AI',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();
 await page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004hLoading';});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('One task, several AIs');await page.keyboard.press('Enter');
 const d=page.locator('#race-dialog');await d.getByRole('textbox',{name:'Task'}).fill('Fix the coupon rounding');for(const n of ['Claude One','Claude Two'])await d.getByRole('checkbox',{name:n}).check();await d.locator('#race-start').click();
 await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(4);const id=(await calls(page,'start_terminal'))[2].id;await page.waitForTimeout(1500);
 // Its message box is free for the first time, and the phone is there first.
 await say(page,2,'\x1b[?2004h\x1b[2J\x1b[H❯ ');expect(await ask(page,{kind:'send',id:String(id),text:'hello from the phone',device:'d1'})).toMatchObject({state:'sent'});
 await say(page,2,'\x1b[2J\x1b[H✻ Thinking…\r\n');await page.waitForTimeout(1500);await say(page,2,'\x1b[2J\x1b[H❯ ');await page.waitForTimeout(3500);
 const text=await typed(page,id);expect(text).toContain('hello from the phone');expect(text).not.toContain('coupon');
});
test('no Enter follows a text that did not arrive whole',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke;w.tried=[];t.invoke=async(c:string,a:any)=>{if(c==='terminal_write'){w.tried.push(a.data);if(a.data.includes('hello'))throw Error('gone');}return old(c,a);};});
 expect(await ask(page,{kind:'send',id:String(id),text:'hello',device:'d1'})).toMatchObject({state:'pasted'});expect((await page.evaluate(()=>(window as any).tried)).filter((d:string)=>d==='\r')).toEqual([]);
});
test('a write that fails is never reported as sent',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,old=t.invoke;t.invoke=async(c:string,a:any)=>{if(c==='terminal_write'&&a.data==='\r')throw Error('gone');return old(c,a);};});expect(await ask(page,{kind:'send',id:String(id),text:'hello',device:'d1'})).toMatchObject({state:'pasted'});
});

test('Stop on the phone only interrupts the present work',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 const session=async(id:number)=>(await did(page,'publish')).at(-1).ais.find((a:any)=>a.id===String(id)).session;
 expect(await ask(page,{kind:'stop',id:String(ids[0]),session:await session(ids[0]),device:'d1'})).toMatchObject({state:'refused',why:'This AI is not working now.'});
 expect(await typed(page,ids[0])).not.toContain('\x1b');
 await say(page,0,'esc to interrupt');await expect(page.locator('.pane-status').first()).toHaveText('Working',{timeout:6000});
 const before=(await typed(page,ids[0])).length;
 expect(await ask(page,{kind:'stop',id:String(ids[0]),session:await session(ids[0]),device:'d1'})).toMatchObject({state:'asked',why:'Asked to stop. Look at the screen.'});
 expect((await typed(page,ids[0])).slice(before)).toContain('\x1b');
 await expect(page.locator('.pane-status').first()).toHaveText('Working');
 expect(await calls(page,'stop_terminal')).toEqual([]);
 await say(page,0,'\x1b[2J\x1b[H❯ ');await expect(page.locator('.pane-status').first()).toHaveText('Ready',{timeout:6000});
 expect(await ask(page,{kind:'stop',id:String(ids[0]),session:await session(ids[0]),device:'d1'})).toMatchObject({state:'refused',why:'This AI is not working now.'});
});
test('a late Escape is not typed once the AI is asking a question',async({page})=>{
 await ready(page);await show(page);await page.locator('#remote-start').click();await page.locator('#remote-close').click();
 const [id]=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.waitForTimeout(2200);
 await say(page,0,'esc to interrupt');await expect(page.locator('.pane-status').first()).toHaveText('Working',{timeout:6000});
 await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke;w.hold=new Promise<void>(r=>w.letGo=r);t.invoke=async(c:string,a:any)=>{if(c==='terminal_write'&&!w.held){w.held=true;await w.hold;return old(c,a);}return old(c,a);};});
 await page.locator('.xterm-helper-textarea').first().focus();
 await page.keyboard.type('x');
 await expect.poll(()=>page.evaluate(()=>(window as any).held)).toBe(true);
 await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');
 await expect(page.locator('.pane-status').first()).toHaveText('Needs you',{timeout:6000});
 const session=(await did(page,'publish')).at(-1).ais.find((a:any)=>a.id===String(id)).session;
 const before=(await typed(page,id)).length;
 const answer=ask(page,{kind:'stop',id:String(id),session,device:'d1'});
 await page.evaluate(()=>(window as any).letGo());
 expect(await answer).toMatchObject({state:'refused',why:'This AI is not working now.'});
 expect((await typed(page,id)).slice(before)).not.toContain('\x1b');
});

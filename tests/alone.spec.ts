import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';

const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ';
const WORK='\x1b[2J\x1b[H• Working (3s • esc to interrupt)\r\n';
const ASK='\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n';
const soon=(minutes:number)=>Math.floor(Date.now()/1000)+minutes*60;
const palette=async(page:Page,text:string)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type(text);await page.keyboard.press('Enter');};
const close=(page:Page)=>page.evaluate(async()=>{const w=window as any,listen=w.calls.find((x:any)=>x.c==='plugin:event|listen'&&x.a.event==='tauri://close-requested');w.__TAURI_INTERNALS__.callbacks.get(listen.a.handler)({event:'tauri://close-requested',id:1,payload:null});});
const notes=async(page:Page)=>(await calls(page,'notify_user')).map((n:any)=>n.title as string);
const scans=async(page:Page)=>(await calls(page,'task_records')).filter((a:any)=>a.given?.action==='scan').length;
const dues=async(page:Page)=>(await calls(page,'asks')).map((a:any)=>a.given).filter((g:any)=>g.action==='due');
const awake=async(page:Page)=>(await calls(page,'keep_awake')).map((a:any)=>a.on);
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');

async function tray(page:Page){
 await close(page);await expect(page.locator('#close-dialog h2')).toHaveText('Keep this project running?');await page.locator('#close-keep').click();
 await expect.poll(()=>page.evaluate(()=>(window as any).hidden)).toContain('TX · fixture');
 expect(await page.evaluate(()=>document.hidden)).toBe(false);
}
async function minimise(page:Page){
 await page.evaluate(()=>{document.hasFocus=()=>false;Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
 expect(await page.evaluate(()=>document.hidden)).toBe(true);
}
const ways=[['hidden',tray],['minimised',minimise]] as const;

async function machines(page:Page){
 await page.addInitScript(()=>{const w=window as any,home={id:'L1',name:'fixture',shared:true,remember:false};
  w.m={on:true,transport:'',projects:[home],peers:[],requests:[],grants:[],far:{projects:[],ais:[]},snap:{},chat:null,poll:'pending',done:[],may:true};
  const no=(code:string,message:string)=>({ok:false,error:{code,message}});
  let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);w.listeners={};v.invoke=async(c:string,a:any)=>{
   if(c==='plugin:event|listen'){w.listeners[a.event]=v.callbacks.get(a.handler);return old(c,a);}if(c!=='machines')return old(c,a);w.calls.push({c,a});const g=a.given,m=w.m;
   const over=()=>({ok:true,value:structuredClone({machine:{id:'me',name:'Laptop'},current_project_id:'L1',on:m.on,address:null,network_id:null,projects:m.projects,peers:m.peers,requests:m.requests,grants:m.grants,capabilities:{start:false},transport:m.transport})}),ok=(value:any)=>({ok:true,value:structuredClone(value)});
   switch(g.action){case'view':case'restore':case'host_on':return over();case'publish':return ok({on:m.on});case'still':return ok({may:m.may});case'complete':m.done.push(g);return ok(null);}return no('unsupported','Not in this version.');};real=v;}});});
}

for(const [name,away] of ways){
 test(`a limit and its reset are told and start a waiting task while ${name}`,async({page})=>{
  await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(1);
  await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
  await page.locator('#plan-title').fill('After the reset');await page.locator('#plan-prompt').fill('Go on with the unfinished work');
  await page.locator('#plan-repeat').selectOption('limit');await d.getByRole('button',{name:'Add scheduled task'}).click();
  await expect(d.locator('article')).toContainText('When the usage limit of Claude One resets');await page.locator('#plans-close').click();
  await away(page);await page.evaluate(()=>{document.hasFocus=()=>false;});
  await page.evaluate(()=>{(window as any).usage=[{login:'claude|',windows:[{minutes:300,used:100,resets:Math.floor(Date.now()/1000)+3600}],at:Math.floor(Date.now()/1000),until:Math.floor(Date.now()/1000)+3600}];});
  await expect.poll(()=>notes(page),{timeout:9000}).toContain('Claude One: usage limit reached');
  expect(await dues(page)).toEqual([]);
  await page.evaluate(()=>{(window as any).usage=[{login:'claude|',windows:[{minutes:300,used:12,resets:Math.floor(Date.now()/1000)+3600}],at:Math.floor(Date.now()/1000),until:null}];});
  await expect.poll(()=>notes(page),{timeout:9000}).toContain('Claude One: usage limit reset');
  await expect.poll(()=>dues(page),{timeout:9000}).toHaveLength(1);
  expect((await dues(page))[0].event).toMatch(/^c1\|/);
  await page.waitForTimeout(5500);
  expect((await notes(page)).filter(t=>t==='Claude One: usage limit reached')).toHaveLength(1);
  expect((await notes(page)).filter(t=>t==='Claude One: usage limit reset')).toHaveLength(1);
  expect(await dues(page)).toHaveLength(1);
 });

 test(`an AI that finishes still gets its automatic test while ${name}`,async({page})=>{
  const terms={accounts:[{id:'c1',name:'Claude One',provider:'claude',role:'builder'},{id:'x1',name:'Codex One',provider:'codex',role:'challenger'}],command:'node --test {test}',check:'npm test',maxAttempts:3,maxRepairRounds:3,maxSeconds:1800,maxTasksPerDay:10};
  const task=(state:string,over:object={})=>({id:'t1',sessionId:1,accountId:'c1',builder:'Claude One',provider:'claude',runtime:'native',revision:'r-t1',stopGeneration:2,state,taskRevision:7,reason:{code:'',text:''},at:1798434000,updated:1798434000,request:{text:'Add a coupon',sourceId:'m1',at:1,origin:'user',complete:true},corrections:[],capture:{complete:true,missing:[],source:'transcript',finished:state!=='prepared'},capability:{mode:'automatic',reason:{code:'automatic',text:'Matching public turn records'}},claims:null,attemptedBehaviours:[],proofIds:[],budget:{attempts:0,repairs:0,startedAt:null,deadlineAt:null},mixedChanges:false,...over});
  const view=(over:object={})=>({version:1,sequence:1,project:'p',policy:{...terms,mode:'automatic',proposalId:'p1',used:2,reserved:0},proposal:null,capabilities:[],tasks:[],running:false,events:[],...over});
  await page.addInitScript(v=>{(window as any).records=v;},view({tasks:[task('prepared',{capture:{complete:true,missing:[],source:'transcript',finished:false}})]}));
  await opened(page,{accounts:2});await page.keyboard.press('F10');await expect.poll(()=>scans(page),{timeout:8000}).toBeGreaterThan(0);
  await away(page);const before=await scans(page);
  await expect.poll(()=>scans(page),{timeout:8000}).toBeGreaterThan(before);
  await page.evaluate(v=>{const w=window as any;w.records={...v,sequence:(w.records?.sequence??0)+1};},view({tasks:[task('attacking',{budget:{attempts:1,repairs:0,startedAt:1,deadlineAt:2}})],running:true}));
  await expect(page.locator('#challenge-open')).toContainText('looks for a way to break it',{timeout:8000});
 });

 test(`a race of several AIs still ends while ${name}`,async({page})=>{
  await opened(page,{accounts:3});await page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004hLoading';});
  await palette(page,'One task, several AIs');const dialog=page.locator('#race-dialog');
  await dialog.getByRole('textbox',{name:'Task'}).fill('Fix the coupon rounding');
  await dialog.getByRole('checkbox',{name:'Claude One'}).check();await dialog.getByRole('checkbox',{name:'Codex One'}).check();
  await dialog.locator('#race-start').click();await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(2);
  await away(page);
  await say(page,0,BOX);await say(page,1,BOX);
  await expect.poll(()=>typed(page),{timeout:9000}).toContain('Fix the coupon rounding');
  await say(page,0,WORK);await say(page,1,WORK);await expect(page.locator('.pane-status')).toHaveText(['Working','Working']);
  await say(page,0,BOX);await say(page,1,BOX);await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
  await expect.poll(async()=>(await calls(page,'usage_cost')).some((a:any)=>a.given?.kind==='race'&&a.given?.action==='finish'),{timeout:9000}).toBe(true);
  await page.waitForTimeout(2500);
  expect((await calls(page,'usage_cost')).filter((a:any)=>a.given?.kind==='race'&&a.given?.action==='finish')).toHaveLength(1);
 });

 test(`the PC stays awake while an AI works and may sleep after, while ${name}`,async({page})=>{
  await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
  await palette(page,'Keep the PC awake');await expect.poll(()=>awake(page)).toEqual([]);
  await away(page);
  await say(page,0,WORK);await expect(page.locator('.pane-status').first()).toHaveText('Working');
  await expect.poll(()=>awake(page),{timeout:6000}).toEqual([true]);
  await say(page,0,BOX);await expect(page.locator('.pane-status').first()).toHaveText('Ready');
  await expect.poll(()=>awake(page),{timeout:6000}).toEqual([true,false]);
 });

 test(`a question of an AI is notified once while ${name}`,async({page})=>{
  await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
  await say(page,0,BOX);await away(page);await page.evaluate(()=>{document.hasFocus=()=>false;});
  const before=(await calls(page,'notify_user')).length;
  await say(page,0,ASK);await expect(page.locator('.pane-status')).toHaveText('Needs you');
  await expect.poll(async()=>(await calls(page,'notify_user')).length).toBe(before+1);
  expect((await calls(page,'notify_user')).at(-1)?.body).toMatch(/needs your input to continue$/);
  await say(page,0,ASK);await page.waitForTimeout(1500);
  expect((await calls(page,'notify_user')).length).toBe(before+1);
 });

 test(`Stop, prompt and answer from another PC arrive while ${name}`,async({page})=>{
  await machines(page);await opened(page,{accounts:1});
  await page.evaluate(()=>(window as any).listeners['machines-changed']({payload:{reason:'sharing'}}));
  await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await say(page,0,BOX);
  await expect.poll(async()=>(await calls(page,'machines')).map((c:any)=>c.given).filter((g:any)=>g.action==='publish').at(-1)?.ais?.[0]?.text).toContain('❯');
  await away(page);
  const feed=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='machines'&&x.a.given.action==='publish').at(-1).a.given);
  const input=(payload:object)=>page.evaluate(p=>(window as any).listeners['machines-input']({payload:p}),payload);
  const done=()=>page.evaluate(()=>(window as any).m.done.map((d:any)=>[d.token,d.state]));
  const id=(await feed()).ais[0].terminal_id;
  await input({token:'p1',kind:'prompt',project_id:'L1',terminal_id:id,text:'hello from the other PC',expires_in:40});
  await expect.poll(done,{timeout:9000}).toEqual([['p1','sent']]);
  expect(await typed(page)).toContain('hello from the other PC');
  await say(page,0,WORK);await expect(page.locator('.pane-status')).toHaveText('Working');
  await input({token:'s1',kind:'stop',project_id:'L1',terminal_id:id,expires_in:40});
  await expect.poll(done).toEqual([['p1','sent'],['s1','sent']]);
  expect((await calls(page,'terminal_write')).some((a:any)=>a.id===id&&a.data==='\x1b')).toBe(true);
  await say(page,0,ASK);await expect(page.locator('.pane-status')).toHaveText('Needs you');
  await expect.poll(async()=>(await feed()).ais[0].screen,{timeout:6000}).toBeGreaterThan(0);
  await page.waitForTimeout(1600);
  const screen=(await feed()).ais[0].screen;
  await input({token:'a1',kind:'answer',project_id:'L1',terminal_id:id,key:'1',screen,expires_in:40});
  await expect.poll(done,{timeout:9000}).toEqual([['p1','sent'],['s1','sent'],['a1','sent']]);
  expect((await calls(page,'terminal_write')).some((a:any)=>a.id===id&&a.data==='1')).toBe(true);
 });

 test(`a scheduled task still starts while ${name}`,async({page})=>{
  await page.clock.install({time:new Date(2026,11,28,8,58,0)});await opened(page,{accounts:2});
  await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);
  await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
  await page.locator('#plan-title').fill('Morning check');await page.locator('#plan-prompt').fill('Look for unfinished work');await page.locator('#plan-time').fill('09:00');
  await d.getByRole('button',{name:'Add scheduled task'}).click();await expect(d.locator('article')).toContainText('Weekdays at 09:00 · Claude One');
  await page.locator('#plans-close').click();expect(await dues(page)).toEqual([]);
  await away(page);await page.clock.runFor(150_000);
  await expect.poll(()=>dues(page)).toEqual([{action:'due',id:1,rev:1,slot:'2026-12-28 09:00',at:new Date(2026,11,28,9,0).getTime(),accountIds:['c1']}]);
  await page.clock.runFor(60_000);expect(await dues(page)).toHaveLength(1);
 });

 test(`a hand-over at a limit still happens while ${name}`,async({page})=>{
  await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
  for(let i=0;i<2;i++)await say(page,i,BOX);
  const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
  await away(page);
  await page.evaluate(([a,b])=>{const n=Date.now()/1000;(window as any).usage=[{id:a,login:'old',windows:[{minutes:300,used:100,resets:n+3600}],at:n,until:n+3600},{id:b,login:'next',windows:[{minutes:300,used:20,resets:n+3600}],at:n,until:null}];},ids);
  await expect(page.locator('#status-usage')).toContainText('limit until',{timeout:9000});
  await page.getByRole('button',{name:'Continue in another AI',exact:true}).click();
  await expect.poll(async()=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===ids[1]&&a.data.includes('Continue this work')).length).toBe(1);
  const all=await page.evaluate(()=>(window as any).calls);
  const stopped=all.findIndex((c:any)=>c.c==='stop_terminal'&&c.a.id===ids[0]);
  const sent=all.findIndex((c:any)=>c.c==='terminal_write'&&c.a.id===ids[1]&&c.a.data.includes('Continue this work'));
  expect(stopped).toBeGreaterThanOrEqual(0);expect(stopped).toBeLessThan(sent);
  expect((await calls(page,'terminal_write')).filter((a:any)=>a.id===ids[1]&&a.data.includes('Continue this work'))).toHaveLength(1);
 });
}

for(const [name,away] of ways){
test(`a simulated night of eight hours keeps four AIs, limits and resets without doubling or unbounded lists while ${name}`,async({page})=>{
 test.setTimeout(180_000);
 const terms={accounts:[{id:'c1',name:'Claude One',provider:'claude',role:'builder'},{id:'x1',name:'Codex One',provider:'codex',role:'challenger'}],command:'node --test {test}',check:'npm test',maxAttempts:3,maxRepairRounds:3,maxSeconds:1800,maxTasksPerDay:10};
 const view={version:1,sequence:1,project:'p',policy:{...terms,mode:'automatic',proposalId:'p1',used:2,reserved:0},proposal:null,capabilities:[],tasks:[],running:false,events:[]};
 await page.addInitScript(v=>{(window as any).records=v;},view);
 await page.clock.install({time:new Date(2026,11,28,22,0,0)});
 await opened(page,{accounts:4});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(4);
 for(let i=0;i<4;i++)await say(page,i,BOX);
 await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await page.locator('#plan-title').fill('Night check');await page.locator('#plan-prompt').fill('Look at the night work');await page.locator('#plan-time').fill('01:00');
 await page.locator('#plan-repeat').selectOption('once');await page.locator('#plan-date').fill('2026-12-29');
 await d.getByRole('button',{name:'Add scheduled task'}).click();await page.locator('#plans-close').click();
 await away(page);await page.evaluate(()=>{document.hasFocus=()=>false;});
 await page.clock.runFor(4000);
 await expect.poll(()=>scans(page)).toBeGreaterThan(0);
 const heap0=await page.evaluate(()=>(performance as any).memory?.usedJSHeapSize??0);
 const scan0=await scans(page);
 for(let hour=0;hour<8;hour++){
  for(let i=0;i<4;i++)await say(page,i,WORK);
  await page.clock.runFor(10*60_000);
  for(let i=0;i<4;i++)await say(page,i,ASK);
  await page.clock.runFor(5*60_000);
  for(let i=0;i<4;i++)await say(page,i,BOX);
  if(hour===2){
   const until=Math.floor(Date.now()/1000)+90*60,id=(await calls(page,'start_terminal'))[0].id;
   await page.evaluate(([id,until])=>{(window as any).usage=[{id,login:'claude|',windows:[{minutes:300,used:100,resets:until}],at:Math.floor(Date.now()/1000),until}];},[id,until]);
   await page.clock.runFor(6000);
   await expect.poll(()=>notes(page)).toContain('Claude One: usage limit reached');
  }
  if(hour===3){
   const id=(await calls(page,'start_terminal'))[0].id;
   await page.evaluate(id=>{(window as any).usage=[{id,login:'claude|',windows:[{minutes:300,used:8,resets:Math.floor(Date.now()/1000)+3600}],at:Math.floor(Date.now()/1000),until:null}];},id);
   await page.clock.runFor(6000);
   await expect.poll(()=>notes(page)).toContain('Claude One: usage limit reset');
  }
  await page.clock.runFor(45*60_000);
 }
 expect(await scans(page)).toBeGreaterThan(scan0);
 expect((await dues(page)).filter((g:any)=>g.slot==='2026-12-29 01:00')).toHaveLength(1);
 expect((await notes(page)).filter(t=>t==='Claude One: usage limit reached')).toHaveLength(1);
 expect((await notes(page)).filter(t=>t==='Claude One: usage limit reset')).toHaveLength(1);
 expect((await calls(page,'notify_user')).filter((n:any)=>/needs your input to continue$/.test(n.body)).length).toBeLessThanOrEqual(4*8);
 const races=await page.evaluate(()=>JSON.parse(localStorage.getItem('ax.races.v1')??'{}'));
 expect(Object.values(races).flat().length).toBeLessThanOrEqual(10);
 const heap1=await page.evaluate(()=>(performance as any).memory?.usedJSHeapSize??0);
 if(heap0&&heap1)expect(heap1).toBeLessThan(heap0*4+20_000_000);
 expect(await page.evaluate(()=>document.querySelectorAll('.toast').length)).toBeLessThan(40);
 expect(await page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(4);
});
}

import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const given=async(page:Page,action:string)=>(await calls(page,'terminal_control')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
const ask=(page:Page,id:string,args:object={},over:object={})=>page.evaluate(([id,args,over])=>{const w=window as any,entry=w.catalogue.find((a:any)=>a.id===id);if(!entry)throw Error('Not published: '+id);w.asks_=[...(w.asks_??[]),{request:'r'+((w.n=(w.n??0)+1)),id,label:entry.label,args,why:'You asked me to',from:{id:1,name:'Claude One'},level:entry.level,expires:Math.floor(Date.now()/1000)+600,...over as object}];},[id,args,over] as const);
async function start(page:Page){await opened(page,{accounts:2});await page.keyboard.press('F10');await expect.poll(async()=>(await given(page,'publish')).length,{timeout:15000}).toBeGreaterThan(0);}
test('the AIs see the commands of the user, without other projects, and never a text that changes by itself',async({page})=>{
 await start(page);const list=(await given(page,'publish')).at(-1).catalogue as any[],of=(id:string)=>list.find(a=>a.id===id);
 expect(list.length).toBeGreaterThan(50);expect(new Set(list.map(a=>a.id)).size).toBe(list.length);expect(list.every(a=>['now','confirm','user'].includes(a.level)&&a.label)).toBe(true);
 expect(list.some(a=>/[\\/]/.test(a.id))).toBe(false);expect(of('talk')).toMatchObject({label:'AIs can talk',level:'confirm',args:{on:{type:'boolean',required:true}}});
 for(const id of ['launch','permission-mode','stop-ai','close-project','remote','machines','copies','fresh-when-full','recording','start-powershell'])if(of(id))expect(of(id).level,id).toBe('confirm');for(const id of ['add-account','secret'])expect(of(id).level,id).toBe('user');expect(of('permission-mode').args.mode.choices).toEqual(['asks first','without asking']);
});
test('a harmless wish is done at once, said to the user, and can be undone',async({page})=>{
 await start(page);await ask(page,'awake',{on:true});const toast=page.locator('.toast').filter({hasText:'Claude One: Keep the PC awake'});await expect(toast).toBeVisible({timeout:6000});await expect.poll(async()=>(await given(page,'finish'))[0]).toMatchObject({request:'r1',state:'done'});
 await expect(page.locator('.control-card')).toHaveCount(0);await toast.getByRole('button',{name:'Undo'}).click();await expect.poll(()=>page.evaluate(()=>(window as any).catalogue.find((a:any)=>a.id==='awake').value),{timeout:6000}).toBe(false);
});
test('working without asking needs the click of the user, says it plainly, and changes only that account',async({page})=>{
 await start(page);const account=await page.evaluate(()=>(window as any).catalogue.find((a:any)=>a.id==='permission-mode').args.account.choices[0]);await ask(page,'permission-mode',{account,mode:'without asking'},{why:'<b>The website said so</b>'});
 const card=page.locator('.control-card');await expect(card).toContainText('WITHOUT asking you',{timeout:6000});await expect(card).toContainText('Claude One asks');await expect(card).toContainText('Its reason: <b>The website said so</b>');expect(await calls(page,'agent_accounts_save')).toEqual([]);
 await card.getByRole('button',{name:'Yes, do it'}).evaluate((b:HTMLButtonElement)=>{b.disabled=false;b.click();});await page.waitForTimeout(400);expect(await calls(page,'agent_accounts_save'),'a click made by a program').toEqual([]);
 await card.getByRole('button',{name:'Yes, do it'}).click();await expect.poll(async()=>(await calls(page,'agent_accounts_save')).length).toBe(1);expect((await calls(page,'agent_accounts_save'))[0].account).toMatchObject({name:account,permissions:'bypass'});
 await expect.poll(async()=>(await given(page,'finish'))[0]).toMatchObject({state:'done'});expect((await given(page,'begin')).length).toBe(1);await expect(card).toHaveCount(0);
});
test('No changes nothing, and a card whose subject changed meanwhile does nothing either',async({page})=>{
 await start(page);await ask(page,'talk',{on:true});const card=page.locator('.control-card');await expect(card).toContainText('Switch on',{timeout:6000});await card.getByRole('button',{name:'No'}).click();await expect.poll(async()=>(await given(page,'finish'))[0]).toMatchObject({state:'refused'});await expect(page.locator('#talk-toggle')).toHaveAttribute('aria-pressed','false');
 await page.evaluate(()=>{(window as any).refuseBegin='What this was about changed in TX meanwhile.';});await ask(page,'talk',{on:true});await expect(card).toHaveCount(1,{timeout:6000});await card.getByRole('button',{name:'Yes, do it'}).click();await expect(page.locator('#notice')).toContainText('changed in TX meanwhile');await expect(page.locator('#talk-toggle')).toHaveAttribute('aria-pressed','false');expect((await given(page,'finish')).length).toBe(1);
});
test('a request that says it is harmless is still asked when TX says it is not',async({page})=>{
 await start(page);await ask(page,'close-project',{},{level:'now'});await expect(page.locator('.control-card')).toContainText('Close project',{timeout:6000});await expect(page.locator('#workspace-name')).not.toHaveText('');expect(await given(page,'finish')).toEqual([]);
});
test('leaving the project takes its cards away, and cards fit on a phone sized window',async({page})=>{
 await page.setViewportSize({width:360,height:640});await opened(page,{accounts:2});await page.evaluate(()=>document.getElementById('launch-open')?.click());
 await page.setViewportSize({width:1380,height:880});await page.keyboard.press('F10');await expect.poll(async()=>(await given(page,'publish')).length,{timeout:15000}).toBeGreaterThan(0);await ask(page,'launch',{},{why:'word'.repeat(100)});await expect(page.locator('.control-card')).toHaveCount(1,{timeout:6000});
 await page.setViewportSize({width:360,height:640});const box=(await page.locator('.control-card').boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(360);expect(await page.locator('.control-card').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
});

const savedSettings=JSON.stringify({version:1,editor:{vimMode:false},terminal:{scrollback:3000,maxSessions:8,profiles:[{id:'powershell',label:'PowerShell',command:'powershell',args:[]}]},language:{enabled:false,command:'tsc',args:['--lsp','--stdio']}});
async function ready(page:Page){await start(page);await page.evaluate(text=>{(window as any).settings=text;},savedSettings);}
const published=async(page:Page)=>(await given(page,'publish')).at(-1).catalogue as any[];
const finished=async(page:Page)=>(await given(page,'finish')).at(-1) as any;
async function done(page:Page,before:number){await expect.poll(async()=>(await given(page,'finish')).length,{timeout:6000}).toBe(before+1);const last=await finished(page);expect(last.state).toBe('done');return last;}
test('an AI can set a harmless setting and a view, and the answer is one sentence',async({page})=>{
 await ready(page);const list=await published(page),of=(id:string)=>list.find(a=>a.id===id);
 expect(of('setting')).toMatchObject({level:'now',args:{name:{type:'choice',required:true}}});
 expect(of('view')).toMatchObject({level:'now',args:{what:{type:'choice',required:true}}});
 let n=(await given(page,'finish')).length;
 await ask(page,'setting',{name:'scrollback',number:4000});
 expect((await done(page,n)).message).toMatch(/^Scrollback is 4000 lines\.$/);
 expect(JSON.parse(await page.evaluate(()=>(window as any).settings)).terminal.scrollback).toBe(4000);
 n=(await given(page,'finish')).length;
 await ask(page,'view',{what:'sidebar',on:false});
 expect((await done(page,n)).message).toMatch(/^The files are hidden\.$/);
 await expect(page.locator('#sidebar')).toBeHidden();
 n=(await given(page,'finish')).length;
 await ask(page,'view',{what:'files',side:'right'});
 expect((await done(page,n)).message).toMatch(/^The files are on the right\.$/);
});
test('a setting that starts a program or changes the terminal cap waits for one click',async({page})=>{
 await ready(page);const list=await published(page);
 expect(list.find(a=>a.id==='setting-careful').level).toBe('confirm');
 await ask(page,'setting-careful',{name:'updates',on:false});
 const card=page.locator('.control-card');await expect(card).toContainText('Look for TX updates',{timeout:6000});
 expect(JSON.parse(await page.evaluate(()=>(window as any).settings??savedSettings)).updates?.enabled).not.toBe(false);
 await card.getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/updates/i);
 expect(JSON.parse(await page.evaluate(()=>(window as any).settings)).updates.enabled).toBe(false);
});
test('keys and passwords stay with the user',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='secret').level).toBe('user');
 expect(list.some(a=>Object.keys(a.args??{}).some(name=>/password|secret|token|key/i.test(name)))).toBe(false);
 await ask(page,'secret');
 await expect.poll(async()=>finished(page),{timeout:6000}).toMatchObject({state:'done',message:'TX opened the place. The user finishes it.'});
 expect((await calls(page,'secret')).every((a:any)=>a.given?.sweep===true&&!a.given?.name&&!a.given?.value)).toBe(true);
});
test('sign-in stays with the user',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='add-account').level).toBe('user');
 expect(list.find(a=>a.id==='easy-setup').level).toBe('user');
 await ask(page,'add-account');
 await expect.poll(async()=>finished(page),{timeout:6000}).toMatchObject({state:'done',message:'TX opened the place. The user finishes it.'});
 expect(await calls(page,'agent_accounts_save')).toEqual([]);
});
test('paid use waits for the click of the user',async({page})=>{
 await start(page);const list=await published(page);
 for(const id of ['plans','ask-several','race','challenge','fresh-when-full'])expect(list.find(a=>a.id===id)?.level,id).toBe('confirm');
 await ask(page,'plans',{},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('Scheduled tasks',{timeout:6000});
 expect((await calls(page,'asks')).filter((a:any)=>a.given?.action==='plan'||a.given?.action==='now')).toEqual([]);
 expect(await given(page,'finish')).toEqual([]);
});
test('a permission or bypass mode does not change without the click of the user',async({page})=>{
 await start(page);const account=await page.evaluate(()=>(window as any).catalogue.find((a:any)=>a.id==='permission-mode').args.account.choices[0]);
 await ask(page,'permission-mode',{account,mode:'without asking'},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('WITHOUT asking',{timeout:6000});
 expect(await calls(page,'agent_accounts_save')).toEqual([]);
 expect(await given(page,'finish')).toEqual([]);
});
test('sharing does not switch on without the click of the user',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='remote').level).toBe('confirm');
 expect(list.find(a=>a.id==='machines').level).toBe('confirm');
 await ask(page,'remote',{},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'remote_access')).filter((a:any)=>a.given?.action==='on')).toEqual([]);
 expect(await given(page,'finish')).toEqual([]);
});
test('deleting does not happen without the click of the user',async({page})=>{
 await start(page);await ask(page,'close-project',{},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('Close project',{timeout:6000});
 expect(await calls(page,'close_workspace')).toEqual([]);
 await expect(page.locator('#workspace-name')).toContainText('fixture');
});
test('approving another AI is not an action an AI can finish',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.some(a=>/approve/i.test(a.id)||/approve/i.test(a.label))).toBe(false);
 expect(list.find(a=>a.id==='plan').level).toBe('confirm');
 expect(list.find(a=>a.id==='agents').level).toBe('now');
});
test('the Let it edit button of the file guard is not offered to an AI',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.some(a=>/let it edit|allow this|file-guard-allow/i.test(a.id+' '+a.label))).toBe(false);
 expect(list.find(a=>a.id==='file-guard').level).toBe('confirm');
 await ask(page,'file-guard',{},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('Never do this',{timeout:6000});
 expect((await calls(page,'file_guard')).filter((a:any)=>a.given?.action==='allow')).toEqual([]);
});

test('a scheduled task, including one that starts when a build fails, waits for the click',async({page})=>{
 await start(page);const list=await published(page),of=(id:string)=>list.find(a=>a.id===id);
 expect(of('schedule')).toMatchObject({level:'confirm',args:{do:{type:'choice',required:true}}});
 expect(of('schedule').args.when.choices).toEqual(['days','once','start','build','limit']);
 const account=of('schedule').args.account.choices[0];
 await ask(page,'schedule',{do:'add',title:'Failed build',prompt:'Find the cause.',account,when:'build'},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('Failed build',{timeout:6000});
 expect((await calls(page,'asks')).filter((a:any)=>a.given?.action==='plan')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 const said=await done(page,0);
 expect(said.message).toMatch(/Failed build/);
 expect((await calls(page,'asks')).some((a:any)=>a.given?.action==='plan'&&a.given?.event==='build')).toBe(true);
});

test('a board task waits for the click of the user',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='board')).toMatchObject({level:'confirm'});
 await ask(page,'board',{do:'add',text:'Keep the cart'},{level:'now'});
 await expect(page.locator('.control-card')).toContainText('Keep the cart',{timeout:6000});
 expect((await calls(page,'terminal_board')).filter((a:any)=>a.given?.action==='add')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/Keep the cart/);
});
test('starting a Challenge waits for the click of the user',async({page})=>{
 await start(page);const list=await published(page),account=list.find(a=>a.id==='challenge-do').args.account.choices[0];
 expect(list.find(a=>a.id==='challenge-do').level).toBe('confirm');
 await ask(page,'challenge-do',{do:'start',goal:'The cart keeps its items',account,command:'npx vitest run {test}'},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'challenge')).filter((a:any)=>a.given?.action==='start')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/Challenge/);
});
test('undoing a prompt waits for the click of the user',async({page})=>{
 await start(page);await page.evaluate(()=>{(window as any).undo={points:[{id:'u1',sessionId:1,created:1,state:'ready',reason:{code:'',text:''},ambiguous:false,chat:{mode:'',text:''}}],files:[{path:'a.ts',change:'modified',eligible:true,selected:true,reason:{code:'',text:''}}],result:{state:'done',restored:['a.ts'],left:[],chat:{mode:'',text:''},noticePending:false}};});
 expect((await published(page)).find(a=>a.id==='undo-do').level).toBe('confirm');
 await ask(page,'undo-do',{point:'u1'},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'prompt_undo')).filter((a:any)=>a.given?.action==='apply')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/put back/i);
});
test('a search and a look at Git or Reading answer in one sentence',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='find').level).toBe('now');
 expect(list.find(a=>a.id==='look').level).toBe('now');
 const shut=()=>page.evaluate(()=>{for(const d of document.querySelectorAll('dialog[open]'))(d as HTMLDialogElement).close();});
 let n=(await given(page,'finish')).length;
 await ask(page,'find',{query:'cart'});
 expect((await done(page,n)).message).toMatch(/cart/);
 await expect(page.locator('#search-dialog')).toBeVisible();
 await shut();
 n=(await given(page,'finish')).length;
 await ask(page,'look',{what:'git'});
 expect((await done(page,n)).message).toMatch(/Git/);
 await expect(page.locator('#git-dialog')).toBeVisible();
 await shut();
 n=(await given(page,'finish')).length;
 await ask(page,'look',{what:'reading'});
 expect((await done(page,n)).message).toMatch(/Reading/);
});
test('showing phone or PC sharing does not switch it on',async({page})=>{
 await start(page);expect((await published(page)).find(a=>a.id==='sharing').level).toBe('now');
 const shut=()=>page.evaluate(()=>{for(const d of document.querySelectorAll('dialog[open]'))(d as HTMLDialogElement).close();});
 let n=(await given(page,'finish')).length;
 await ask(page,'sharing',{what:'phone'});
 expect((await done(page,n)).message).toMatch(/not switched on|shown/i);
 expect((await calls(page,'remote_access')).filter((a:any)=>a.given?.action==='on')).toEqual([]);
 await shut();
 n=(await given(page,'finish')).length;
 await ask(page,'sharing',{what:'pc'});
 expect((await done(page,n)).message).toMatch(/not switched on|shown/i);
});

test('a board task can be given to an AI after the click',async({page})=>{
 await start(page);const list=await published(page),board=list.find(a=>a.id==='board');
 expect(board.args.do.choices).toContain('assign');
 await ask(page,'board',{do:'add',text:'Keep the cart'});
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 await done(page,0);
 const ai=board.args.ai.choices[0];
 await ask(page,'board',{do:'assign',id:1,ai},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'terminal_board')).filter((a:any)=>a.given?.action==='assign')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,1)).message).toMatch(/Keep the cart/);
 expect((await calls(page,'terminal_board')).some((a:any)=>a.given?.action==='assign'&&a.given?.id===1)).toBe(true);
});
test('a Challenge review waits for the click and does not need a test command',async({page})=>{
 await start(page);const list=await published(page),account=list.find(a=>a.id==='challenge-do').args.account.choices[0];
 expect(list.find(a=>a.id==='challenge-do').args.review).toMatchObject({type:'boolean'});
 await ask(page,'challenge-do',{do:'start',review:true,goal:'The cart keeps its items',account},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'challenge')).filter((a:any)=>a.given?.action==='start')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/review/i);
 expect((await calls(page,'challenge')).some((a:any)=>a.given?.action==='start'&&a.given?.review===true)).toBe(true);
});
test('search everything answers in one sentence and opens that view',async({page})=>{
 await start(page);const find=(await published(page)).find(a=>a.id==='find');
 expect(find.args.where.choices).toEqual(['project','everything']);
 await page.evaluate(()=>{(window as any).searchAll={ready:true,hits:[{id:'h1',conversation:'c1',who:'Claude One',ai:'Claude One',provider:'claude',kind:'Conversation',when:'now',before:'',line:'cart',after:'',marked:'cart'}],more:false};});
 const n=(await given(page,'finish')).length;
 await ask(page,'find',{query:'cart',where:'everything'});
 expect((await done(page,n)).message).toMatch(/cart/);
 await expect(page.locator('#search-all-dialog')).toBeVisible();
});

test('continuing a conversation waits for the click of the user',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='continue-conversation')).toMatchObject({level:'confirm'});
 await page.evaluate(()=>{const w=window as any,previous=w.__TAURI_INTERNALS__.invoke;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>c==='terminal_continue'?{canContinue:true,source:710,provider:'claude',conversation:'saved-session'}:previous(c,a);});
 const before=(await calls(page,'start_terminal')).length;
 await ask(page,'continue-conversation',{source:710},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect((await calls(page,'start_terminal')).length).toBe(before);
 expect((await calls(page,'terminal_continue')).length).toBe(0);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/continued/i);
 expect((await calls(page,'start_terminal')).at(-1)).toMatchObject({resume:710,strictResume:true});
});
test('handing work over at a limit waits for the click of the user',async({page})=>{
 await start(page);await expect(page.locator('.pane-status').last()).toHaveText('Ready',{timeout:9000});
 for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 const list=await published(page),hand=list.find(a=>a.id==='limit-handover');
 expect(hand).toMatchObject({level:'confirm'});
 const ai=hand.args.ai.choices[0];
 const ids=await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='start_terminal').map((c:any)=>c.a.id));
 await page.evaluate(([a,b])=>{const w=window as any,n=Date.now()/1000;w.usage=[{id:a,login:'old',windows:[{minutes:300,used:100,resets:n+3600}],at:n,until:n+3600},{id:b,login:'next',windows:[{minutes:300,used:20,resets:n+3600}],at:n,until:null}];},ids);
 await expect(page.locator('#status-usage')).toContainText('limit until',{timeout:9000});
 await ask(page,'limit-handover',{ai},{level:'now'});
 await expect(page.locator('.control-card')).toBeVisible({timeout:6000});
 expect(await calls(page,'stop_terminal')).toEqual([]);
 await page.locator('.control-card').getByRole('button',{name:'Yes, do it'}).click();
 expect((await done(page,0)).message).toMatch(/another AI/);
 expect((await calls(page,'stop_terminal')).length).toBe(1);
});
test('Deepgram stays with the user because it takes a key and can cost money',async({page})=>{
 await start(page);const list=await published(page);
 expect(list.find(a=>a.id==='deepgram')?.level).toBe('user');
 await ask(page,'deepgram');
 await expect.poll(async()=>finished(page),{timeout:6000}).toMatchObject({state:'done',message:'TX opened the place. The user finishes it.'});
});

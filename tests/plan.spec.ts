import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
// The rules are tested in terminal_plan.rs. Here: what the user sees and presses, and what TX types.
const given=async(page:Page,action:string)=>(await calls(page,'terminal_board')).map((a:any)=>a.given).filter((g:any)=>g.action==='plan-'+action);
async function ready(page:Page,accounts=2){await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(Array(accounts).fill('Ready'));}
/** A plan as the backend gives it, for the terminals that are open. */
const set=async(page:Page,stage:string,steps:object[]=[],over={})=>{const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);await page.evaluate(([ids,stage,steps,over]:any)=>{const w=window as any,blank={detail:'Do it well',files:['a.ts'],check:'npm test',who:'A',reviewer:'B',state:'todo',since:Math.floor(Date.now()/1000),sent:'no',tries:0,back:'',result:null,verdict:null};w.plan={goal:'Faster cart',stage,rev:(w.plan?.rev??0)+1,lead:0,asked:'yes',sends:1,most:16,active:steps.length?1:null,crew:ids.map((id:number,n:number)=>({key:'AB'[n],session:id,name:['Claude One','Codex One'][n],provider:['claude','codex'][n],open:true})),steps:steps.map((s:any,n:number)=>({n:n+1,title:'Step '+(n+1),...blank,...s})),...over};},[ids,stage,steps,over]);return ids;};
const typed=async(page:Page,id:number)=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id).map((a:any)=>a.data).join('');
test('an AI is asked for a plan, and nothing starts before the user approves it',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await page.locator('#plan-open').click();const dialog=page.locator('#plan-dialog');await dialog.locator('#plan-goal').fill('Faster cart');
 await page.evaluate(id=>{const w=window as any;w.planSend={token:1,session:id,text:'MAKE A PLAN'};w.onPlan={'plan-ask':(p:any)=>{p.stage='asked';p.rev++;p.crew=[{key:'A',session:id,name:'Claude One',provider:'claude',open:true}];}};},ids[0]);
 await dialog.locator('#plan-ask').click();await expect(dialog).toContainText('Claude One looks at the project');expect((await given(page,'ask'))[0]).toMatchObject({goal:'Faster cart',lead:ids[0],ais:ids});
 await expect.poll(()=>typed(page,ids[0])).toContain('MAKE A PLAN');await expect.poll(async()=>(await given(page,'sent')).at(-1)).toMatchObject({token:1,ok:true});
 await set(page,'proposed',[{},{who:'B',reviewer:null}]);await expect(dialog.locator('.plan-edit li')).toHaveCount(2,{timeout:8000});await expect(page.locator('#plan-open')).toHaveText('Approve plan');expect(await given(page,'take')).toEqual([]);
 await dialog.getByLabel('Title of step 1').fill('Fix the total');await dialog.locator('.plan-edit li').nth(1).locator('summary').click();await dialog.getByRole('button',{name:'Remove: step 2'}).click();await expect(dialog.locator('#plan-approve')).toBeInViewport();await expect(dialog.locator('.plan-edit li')).toHaveCount(1);
 await dialog.locator('#plan-approve').click();await expect.poll(async()=>(await given(page,'approve')).length).toBe(1);expect((await given(page,'edit'))[0].steps).toEqual([expect.objectContaining({title:'Fix the total',who:'A',reviewer:'B'})]);
});
test('TX hands a step to a free AI once, and only while the plan runs',async({page})=>{
 await ready(page);for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 const ids=await set(page,'paused',[{},{}]);await page.evaluate(id=>{const w=window as any;w.planSend={token:7,session:id,text:'DO STEP ONE'};w.onPlan={'plan-take':(p:any)=>{p.rev++;p.steps[0].state='working';p.steps[0].sent='sending';},'plan-sent':(p:any)=>{p.rev++;p.steps[0].sent='yes';}};},ids[0]);
 await page.waitForTimeout(3600);expect(await given(page,'take')).toEqual([]);
 await page.evaluate(()=>{const w=window as any;w.plan.stage='running';w.plan.rev++;});await expect.poll(()=>typed(page,ids[0]),{timeout:9000}).toContain('DO STEP ONE');
 await page.waitForTimeout(3500);expect(await given(page,'take')).toHaveLength(1);expect(await typed(page,ids[1])).not.toContain('DO STEP');await expect(page.locator('#plan-open')).toHaveText('Plan 1 of 2');
});
test('every step that cannot go on says why, and stands under Needs you',async({page})=>{
 await ready(page);const now=Math.floor(Date.now()/1000);await page.locator('#plan-open').click();const you=page.locator('#plan-dialog [data-column=you]'),expects=async(steps:object[],text:string,over={})=>{await set(page,'running',steps,over);await expect(you).toContainText(text,{timeout:8000});await expect(page.locator('#plan-open')).toHaveAttribute('data-attention','true');};
 await expects([{state:'working',sent:'unsure'}],'cannot tell whether Claude One got this step');await you.getByRole('button',{name:'Send again'}).click();await expect.poll(async()=>(await given(page,'again')).length).toBe(1);
 await say(page,0,'\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expects([{state:'working',sent:'yes'}],'Claude One needs an answer');await say(page,0,'\x1b[2J\x1b[H❯ ');
 await page.evaluate(()=>{(window as any).failPlan={'plan-take':'A plan needs a Git project'};});await say(page,0,'\x1b[?2004h');await expects([{}],'needs a Git project');
});
test('the user accepts a result, or sends it back with the findings',async({page})=>{
 await ready(page);const result={summary:'Fixed the total',checks:'npm test: 12 pass',at:1,nothing:false};await set(page,'running',[{state:'yours',result,verdict:{ok:false,findings:'a.ts:3 is wrong',name:'Codex One',current:true}},{}]);
 await page.locator('#plan-open').click();const card=page.locator('#plan-dialog [data-step="1"]');await expect(card).toContainText('Codex One found problems.',{timeout:8000});await expect(card).toContainText('a.ts:3 is wrong');await expect(card).toContainText('12 pass');
 await card.getByRole('button',{name:'Send back'}).click();await expect.poll(async()=>(await given(page,'back')).length).toBe(1);
 await page.evaluate(()=>{(window as any).failPlan={'plan-accept':'CHANGED: Files changed after this result was handed in, so nobody has reviewed what is there now.'};});await card.getByRole('button',{name:'Accept',exact:true}).click();await expect(page.locator('#plan-dialog')).toContainText('Files changed after this result');
 await page.evaluate(()=>{(window as any).failPlan={};});await card.getByRole('button',{name:'Accept anyway'}).click();await expect.poll(async()=>(await given(page,'accept')).at(-1)).toMatchObject({step:1,anyway:true});
 await page.setViewportSize({width:900,height:640});expect(await page.locator('#plan-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
});
test('a plan that was stopped in another window meanwhile types nothing, and See changes shows what was handed in',async({page})=>{
 await ready(page);for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');const ids=await set(page,'paused',[{}]);
 await page.evaluate(id=>{const w=window as any;w.planStopped=true;w.planSend={token:7,session:id,text:'TOO LATE'};w.onPlan={'plan-take':(p:any)=>{p.rev++;p.steps[0].state='working';p.steps[0].sent='sending';}};w.plan.stage='running';w.plan.rev++;},ids[0]);
 await expect.poll(async()=>(await given(page,'sent')).at(-1),{timeout:9000}).toMatchObject({token:7,ok:false});expect(await typed(page,ids[0])).not.toContain('TOO LATE');
 await page.evaluate(()=>{(window as any).planDiff='diff --git a/a.ts b/a.ts\n-one\n+two';});await set(page,'running',[{state:'yours',result:{summary:'s',checks:'c',at:1,nothing:false}}]);
 await page.locator('#plan-open').click();await page.locator('#plan-dialog').getByRole('button',{name:'See changes'}).click({timeout:9000});await expect(page.locator('#plan-diff-dialog .added')).toHaveText('+two\n');
});
test('a question that appears while TX asks whether the plan still runs is never answered by its Enter',async({page})=>{
 await ready(page);for(let i=0;i<2;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');const ids=await set(page,'paused',[{}]);
 // The second question, after the paste and before the Enter, is answered only after the screen changed.
 await page.evaluate(id=>{const w=window as any;let asked=0;w.planSend={token:7,session:id,text:'DO IT'};w.onPlan={'plan-take':(p:any)=>{p.rev++;p.steps[0].state='working';p.steps[0].sent='sending';},'plan-live':()=>{if(++asked>1)(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode('\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n').buffer);}};w.plan.stage='running';w.plan.rev++;},ids[0]);
 await expect.poll(()=>typed(page,ids[0]),{timeout:9000}).toContain('DO IT');await page.waitForTimeout(3500);expect((await calls(page,'terminal_write')).filter((a:any)=>a.id===ids[0]).map((a:any)=>a.data)).not.toContain('\r');
});
test('a click on Pause right before the Enter leaves the Enter to the user',async({page})=>{
 await ready(page);const ids=await set(page,'running',[{}]);
 await page.locator('#plan-open').click();await expect(page.locator('#plan-dialog').getByRole('button',{name:'Pause'})).toBeVisible({timeout:9000});
 // The third question is the last one before the Enter. The click comes after its answer, while TX reads the screen once more.
 await page.evaluate(id=>{const w=window as any;let asked=0;w.planSend={token:7,session:id,text:'DO IT'};w.onPlan={'plan-take':(p:any)=>{p.rev++;p.steps[0].state='working';p.steps[0].sent='sending';},'plan-live':()=>{if(++asked!==3)return;(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode('\x1b[m'.repeat(1_000_000)).buffer);setTimeout(()=>{w.early=!w.calls.some((c:any)=>c.c==='terminal_write'&&c.a?.data==='\r');const b=[...document.querySelectorAll<HTMLButtonElement>('#plan-dialog button')].find(b=>b.textContent==='Pause');w.clicked=!!b;b?.click();});}};},ids[0]);
 await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await expect.poll(()=>page.evaluate(()=>(window as any).clicked),{timeout:9000}).toBe(true);await page.waitForTimeout(1500);expect(await page.evaluate(()=>(window as any).early)).toBe(true);
 const sent=(await calls(page,'terminal_write')).filter((a:any)=>a.id===ids[0]).map((a:any)=>a.data);expect(sent.join('')).toContain('DO IT');expect(sent).not.toContain('\r');
});
test('an AI at its usage limit gets no step and makes no plan, and the step goes out after the reset',async({page})=>{
 await page.addInitScript(()=>{const w=window as any,at=Math.floor(Date.now()/1000);w.reset=at+3600;w.usage=[{login:'claude|one',plan:'Max',windows:[{minutes:300,used:100,resets:w.reset}],at,until:w.reset}];});
 await ready(page,1);await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');await expect(page.locator('#status-usage')).toBeVisible({timeout:9000});const dialog=page.locator('#plan-dialog');
 await page.locator('#plan-open').click();await dialog.locator('#plan-goal').fill('Faster cart');await dialog.locator('#plan-ask').click();await expect(dialog).toContainText('reached its usage limit');expect(await given(page,'ask')).toEqual([]);
 const ids=await set(page,'running',[{reviewer:null}]);await expect(dialog.locator('[data-column=you]')).toContainText('reached its usage limit',{timeout:8000});
 await page.waitForTimeout(3500);expect(await given(page,'take')).toEqual([]);expect(await typed(page,ids[0])).not.toContain('DO IT');
 await page.evaluate(id=>{const w=window as any;w.planSend={token:7,session:id,text:'DO IT'};w.onPlan={'plan-take':(p:any)=>{p.rev++;p.steps[0].state='working';p.steps[0].sent='sending';}};const now=Date.now;Date.now=()=>now()+3601_000;},ids[0]);
 await expect.poll(()=>typed(page,ids[0]),{timeout:12000}).toContain('DO IT');expect(await given(page,'take')).toHaveLength(1);
});

test('one AI alone can ask for a plan, and TX shows its own check',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await page.locator('#plan-open').click();const dialog=page.locator('#plan-dialog');
 await expect(dialog.getByRole('button',{name:'Ask for a plan'})).toBeVisible();
 await expect(dialog).not.toContainText('Open at least one AI first');
 await dialog.locator('#plan-goal').fill('Faster cart');
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await page.evaluate(id=>{const w=window as any;w.planSend={token:1,session:id,text:'MAKE A PLAN'};w.onPlan={'plan-ask':(p:any)=>{p.stage='asked';p.rev++;p.crew=[{key:'A',session:id,name:'Claude One',provider:'claude',open:true}];}};},ids[0]);
 await dialog.locator('#plan-ask').click();await expect(dialog).toContainText('Claude One looks at the project');
 expect((await given(page,'ask'))[0]).toMatchObject({goal:'Faster cart',lead:ids[0],ais:ids});
 await set(page,'running',[{state:'yours',reviewer:null,result:{summary:'Changed a.ts',checks:'I looked',at:1,nothing:false},txCheck:{ok:true,ran:true,text:'TX ran: true'}}]);
 await expect(dialog.locator('[data-step="1"]')).toContainText('TX ran: true',{timeout:8000});
 await expect(dialog.getByRole('button',{name:'Accept',exact:true})).toBeVisible();
});
test('before the user approves, the plan says which commands TX runs itself',async({page})=>{
 await ready(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Plan: one AI');await page.keyboard.press('Enter');
 await set(page,'proposed',[{check:'npm test'},{check:'Look at the page'},{check:'npx some-tool'}]);const rows=page.locator('.plan-edit li');await expect(rows).toHaveCount(3,{timeout:8000});
 for(const n of [0,1,2])await rows.nth(n).locator('details').evaluate((d:HTMLDetailsElement)=>{d.open=true;});
 await expect(rows.nth(0).locator('.plan-runs')).toHaveText('TX runs this command on your PC when the step is handed in, for at most 5 minutes.');await expect(rows.nth(1).locator('.plan-runs')).toHaveText('');await expect(rows.nth(2).locator('.plan-runs')).toHaveText('');
 const field=rows.nth(1).getByLabel('How to check it');await field.fill('cargo test');await expect(rows.nth(1).locator('.plan-runs')).toContainText('TX runs this command');await field.fill('cargo publish');await expect(rows.nth(1).locator('.plan-runs')).toHaveText('');await field.fill('cargo build --release');await expect(rows.nth(1).locator('.plan-runs')).toContainText('TX runs this command');await field.fill('cargo test && del x');await expect(rows.nth(1).locator('.plan-runs')).toHaveText('');
});

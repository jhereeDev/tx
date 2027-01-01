import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
import {latest} from '../src/asks';
const asked=async(page:Page,action:string)=>(await calls(page,'asks')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
const palette=async(page:Page,text:string)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type(text);await page.keyboard.press('Enter');};
test('one question goes to the chosen accounts and the answers stand side by side',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(3);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(3);await expect(page.locator('.pane-status').last()).toHaveText('Ready');await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await palette(page,'Ask several');const d=page.locator('#asks-dialog');await d.locator('#asks-go').click();await expect(d.locator('.ax-dialog-error')).toContainText('Fill in the question');
 await d.getByLabel('Claude Two').uncheck();await page.locator('#ask-question').fill('Why <i>so</i> slow?');await d.locator('#asks-go').click();await expect(page.locator('#ask-question')).toHaveValue('');expect((await asked(page,'ask')).at(-1).accountIds).toEqual(['c1','x1']);
 const part=d.locator('.ask-answers section');await expect(part).toHaveCount(2);await part.nth(1).getByRole('button',{name:'Stop'}).click();await expect(part.nth(1)).toContainText('Stopped');expect((await asked(page,'stop'))[0]).toMatchObject({account:'x1'});
 await page.evaluate(()=>{const a=(window as any).asks.runs[0].answers[0];a.state='done';a.text='Because of <b>N+1</b> queries.';a.ended=1798434042;});await expect(part.nth(0).locator('.ask-text')).toContainText('queries.');await expect(part.nth(0)).toContainText('42 s');
 const id=(await calls(page,'start_terminal'))[0].id;await part.nth(0).locator('select').selectOption(String(id));await expect(d).toHaveCount(0);
 const put=(await calls(page,'terminal_write')).filter((a:any)=>a.data.includes('N+1'));expect(put).toHaveLength(1);expect(put[0].id).toBe(id);expect(put[0].data).toContain('Answer from Claude One (another AI, not checked)');expect(put[0].data).toMatch(/\x1b\[201~$/);
});
test('a scheduled task runs at its time, once, and reports to Team',async({page})=>{
 await page.clock.install({time:new Date(2026,11,28,8,58,0)});await opened(page,{accounts:2});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await page.locator('#plan-title').fill('Morning check');await page.locator('#plan-prompt').fill('Look for unfinished work');await page.locator('#plan-time').fill('09:00');await d.getByRole('button',{name:'Add scheduled task'}).click();
 await expect(d.locator('article')).toContainText('Weekdays at 09:00 · Claude One');expect((await asked(page,'plan'))[0]).toMatchObject({days:[1,2,3,4,5],date:'',now:'2026-12-28 08:58'});await page.locator('#plans-close').click();expect(await asked(page,'due')).toEqual([]);
 await page.clock.runFor(150_000);await expect.poll(()=>asked(page,'due')).toEqual([{action:'due',id:1,rev:1,slot:'2026-12-28 09:00',at:new Date(2026,11,28,9,0).getTime(),accountIds:['c1']}]);await page.clock.runFor(60_000);expect(await asked(page,'due')).toHaveLength(1);
 await expect(page.locator('#status-team')).toHaveText('Team · 1 for you');await page.locator('#status-team').click();await expect(page.locator('#team-dialog')).toContainText('Morning check · Claude One: Two files look unfinished.');await page.locator('#team-dialog').getByRole('button',{name:'Open',exact:true}).click();
 await expect(d.locator('.ask-run')).toContainText('Two files look unfinished.');await expect.poll(()=>asked(page,'seen')).toHaveLength(1);await page.clock.runFor(3000);await expect(page.locator('#status-team')).toHaveText('Team');
 await d.getByRole('button',{name:'Turn off'}).click();await expect(d.locator('article').first()).toContainText('off');
 await page.setViewportSize({width:900,height:640});expect(await page.evaluate(()=>{const e=document.getElementById('plans-dialog')!;return e.scrollWidth<=e.clientWidth&&e.getBoundingClientRect().bottom<=innerHeight;})).toBe(true);
});
test('planned times follow the clock of the PC',()=>{
 const at=(p:object,...d:[number,number,number,number,number])=>latest({time:'09:00',days:[],date:'',...p},new Date(...d));
 const is=(slot:string,...d:[number,number,number,number,number])=>({slot,at:new Date(...d).getTime(),skipped:false});
 // 28 December 2026 is a Monday.
 expect(at({days:[1]},2026,11,29,8,0)).toEqual(is('2026-12-28 09:00',2026,11,28,9,0));expect(at({days:[1]},2026,11,28,8,59)).toEqual(is('2026-12-21 09:00',2026,11,21,9,0));expect(at({days:[2]},2027,0,5,9,3)).toEqual(is('2027-01-05 09:00',2027,0,5,9,0));
 expect(at({date:'2026-12-28'},2026,11,28,8,59)).toBeUndefined();expect(at({date:'2026-12-01'},2026,11,28,9,0)).toEqual(is('2026-12-01 09:00',2026,11,1,9,0));expect(at({days:[]},2026,11,28,9,0)).toBeUndefined();
});
test('an answer that is just starting is stopped when the project closes',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke.bind(i);i.invoke=async(c:string,a:any)=>{if(c==='asks'&&a.given.action==='ask')await new Promise(r=>setTimeout(r,700));return old(c,a);};});
 await palette(page,'Ask several');await page.locator('#ask-question').fill('Slow');await page.locator('#asks-go').click();await page.waitForTimeout(100);await page.evaluate(()=>document.getElementById('close-project')!.click());
 await expect.poll(async()=>(await calls(page,'asks')).map((a:any)=>a.given.action).filter(Boolean)).toEqual(['ask','stop']);
});

// Only the new result fields are supplied here; no provider or real scheduler runs in the browser.
async function taskFixture(page:Page){
 await page.evaluate(async()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke.bind(i);
  await old('agent_accounts_save',{account:{id:'g1',name:'Grok One',provider:'grok',runtime:'native',model:'',authMode:'cli-isolated',permissions:'bypass'}});
  w.started=Math.floor(Date.now()/60000)*60;
  i.invoke=async(c:string,a:any)=>{
   if(c!=='asks')return old(c,a);const g=a.given,p=w.asks?.plans.find((p:any)=>p.id===g.id);
   if(g.action==='due'&&p?.at_start){w.calls.push({c,a});p.start_slot=w.started;
    if(!p.last_start||w.started-p.last_start>=14400){p.last_start=w.started;w.asks.runs.push({id:90+w.asks.runs.length,plan:p.id,title:p.title,prompt:p.prompt,at:w.started,slot:g.slot,seen:false,answers:[{account:p.account,name:p.name,provider:'claude',state:'done',text:'Startup result',note:'',ended:w.started}]});}
    return structuredClone({...w.asks,started:w.started});
   }
   const v=await old(c,a);if(g.action==='plan'){const p=w.asks.plans.find((p:any)=>p.id===(g.id||w.askId));Object.assign(p,{at_start:g.at_start,kind:g.kind,people:g.people,start_slot:w.started,last_start:0});}
   return v?.runs?structuredClone({...w.asks,started:w.started}):v;
  };
 });
}
test('both presets fill the form without running, and News exposes Grok',async({page})=>{
 await opened(page,{accounts:1});await taskFixture(page);await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await d.getByRole('button',{name:'News (Grok)',exact:true}).click();await expect(d.locator('#plan-account')).toHaveValue('g1');
 await expect(d.locator('#plan-people')).toHaveValue('');
 await expect.poll(async()=>d.locator('#plan-prompt').inputValue()).toContain('typescript');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('"lesson"');
 await page.evaluate(()=>{(window as any).disk['package.json']=JSON.stringify({dependencies:{react:'1','@company/tool':'1','secret-lib':'1'}});});
 await d.getByRole('button',{name:'News (Grok)',exact:true}).click();
 await expect.poll(async()=>d.locator('#plan-prompt').inputValue()).toContain('react');
 expect(await d.locator('#plan-prompt').inputValue()).not.toMatch(/company|secret-lib|@company/);
 await d.locator('#plan-people').fill('OpenAI, xAI');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('about OpenAI, xAI');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('shared on X');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('At most 10 items');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('Date only when the page states it');
 expect(await d.locator('#plan-prompt').inputValue()).toContain('Theme at most 60 characters');
 await expect(d).toContainText("Grok's own connected servers may start with it, but this run cannot use them.");
 expect(await asked(page,'plan')).toHaveLength(0);expect(await asked(page,'now')).toHaveLength(0);
 await d.getByRole('button',{name:'Pull requests and updates',exact:true}).click();await expect(d.locator('#plan-title')).toHaveValue('Pull requests and updates');await expect(d.locator('#plan-people')).toBeHidden();
 expect(await d.locator('#plan-prompt').inputValue()).toContain('repository facts supplied by TX');expect(await asked(page,'plan')).toHaveLength(0);
 await d.getByRole('button',{name:'Add scheduled task'}).click();expect((await asked(page,'plan')).at(-1).kind).toBe('pull_requests');
});
test('startup slot runs once, skips a restart within four hours, and permits a later start',async({page})=>{
 await page.clock.install({time:new Date(2026,11,28,8,0)});await opened(page,{accounts:1});await taskFixture(page);await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await d.locator('#plan-title').fill('Startup');await d.locator('#plan-prompt').fill('Look');await d.locator('#plan-repeat').selectOption('start');await expect(d.locator('#plan-time')).toBeHidden();
 await d.getByRole('button',{name:'Add scheduled task'}).click();expect((await asked(page,'plan')).at(-1).at_start).toBe(true);await expect(d).toContainText('When TX starts');await page.locator('#plans-close').click();
 await page.clock.runFor(3000);expect(await asked(page,'due')).toHaveLength(0);
 await page.evaluate(()=>{(window as any).started+=60;});await page.clock.runFor(21000);expect(await asked(page,'due')).toHaveLength(1);expect((await asked(page,'due'))[0].slot).toBe('2026-12-28 08:01');
 await page.clock.runFor(60000);expect(await asked(page,'due')).toHaveLength(1);
 await page.evaluate(()=>{(window as any).started+=3600;});await page.clock.runFor(21000);expect(await page.evaluate(()=>(window as any).asks.runs.length)).toBe(1);
 await page.clock.runFor(4*3600*1000);expect(await page.evaluate(()=>(window as any).asks.runs.length)).toBe(1);
 await page.evaluate(()=>{(window as any).started+=14400;});await page.clock.runFor(21000);expect(await page.evaluate(()=>(window as any).asks.runs.length)).toBe(2);
});
test('one click plans daily news, then offers the first run and Change',async({page})=>{
 await opened(page,{accounts:1});await palette(page,'Scheduled tasks');const bare=page.locator('#plans-dialog');
 await expect(bare).toContainText('News needs a Grok account.');await expect(bare.getByRole('button',{name:'Add a Grok account'})).toBeVisible();
 await expect(bare.getByRole('button',{name:'Get news every day'})).toHaveCount(0);await page.locator('#plans-close').click();
 await taskFixture(page);await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await expect(d).toContainText('Uses the Grok plan, held back from 75%.');
 await d.getByRole('button',{name:'Get news every day'}).click();
 await expect(d.locator('article').first()).toContainText('Every day at 09:00 · Grok One');
 expect((await asked(page,'plan')).at(-1)).toMatchObject({kind:'news',people:'',title:'News',accountIds:['g1'],time:'09:00',days:[0,1,2,3,4,5,6],date:''});
 expect((await asked(page,'plan')).at(-1).prompt).toContain('typescript');
 expect((await asked(page,'plan')).at(-1).prompt).toContain('shared on X');
 await expect(d.getByRole('button',{name:'Get the first news now'})).toBeVisible();
 await d.getByRole('button',{name:'Change'}).click();await expect(d.locator('#plan-title')).toHaveValue('News');await expect(d.locator('#plan-time')).toHaveValue('09:00');
 await d.getByRole('button',{name:'Get the first news now'}).click();
 await expect.poll(()=>asked(page,'now')).toHaveLength(1);expect((await asked(page,'now'))[0].accountIds).toEqual(['g1']);
 await expect(d.getByRole('button',{name:'Get the first news now'})).toHaveCount(0);
});
test('a failed Grok run is shown as failed and never sent to a terminal',async({page})=>{
 await opened(page,{accounts:1});await taskFixture(page);await palette(page,'Ask several');const d=page.locator('#asks-dialog');await d.getByLabel('Claude One').uncheck();await d.getByLabel('Grok One').check();await d.locator('#ask-question').fill('News?');await d.locator('#asks-go').click();
 await page.evaluate(()=>{const a=(window as any).asks.runs[0].answers[0];Object.assign(a,{state:'failed',text:'',note:'Grok could not finish this web task.'});});
 await expect(d.locator('[data-state="failed"]')).toContainText('Grok could not finish this web task.');expect(await calls(page,'terminal_write')).toHaveLength(0);
});
test('a result that arrives just as its window closes still waits for the user',async({page})=>{
 await opened(page,{accounts:2});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');await expect(d).toBeVisible();
 // The close event comes after the answer, as on a busy computer.
 await page.evaluate(()=>{const w=window as any,e=document.getElementById('plans-dialog') as HTMLDialogElement;const late=(x:Event)=>{x.stopImmediatePropagation();e.removeEventListener('close',late,true);setTimeout(()=>e.dispatchEvent(new Event('close')),4000);};e.addEventListener('close',late,true);
  w.asks={runs:[{id:5,plan:1,title:'Morning check',prompt:'p',at:1798434000,slot:'2026-12-28 09:00',seen:false,answers:[{account:'c1',name:'Claude One',provider:'claude',state:'done',text:'Two files.',note:'',ended:1}]}],plans:[]};e.close();});
 await expect(page.locator('#status-team')).toHaveText('Team · 1 for you',{timeout:4000});await page.waitForTimeout(2500);expect(await asked(page,'seen')).toEqual([]);
});
test('a failed build starts its task once, with the end of the log',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.runs=[];let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c!=='builds')return old(c,a);w.calls.push({c,a});return a.given.log?{text:'x'.repeat(9000)+'cart.test.ts failed'}:{branch:'main',runs:structuredClone(w.runs)};};real=v;}});});
 await opened(page,{accounts:3});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');await d.getByRole('button',{name:'Look into a failed build'}).click();await expect(page.locator('#plan-time')).toBeHidden();await d.getByRole('button',{name:'Add scheduled task'}).click();
 await expect.poll(async()=>(await asked(page,'plan')).at(-1)).toMatchObject({event:'build',at_start:false,days:[],date:''});await expect(d.locator('[data-plan]')).toContainText('When a GitHub build fails');expect(await asked(page,'due')).toEqual([]);
 await page.evaluate(()=>{(window as any).runs=[{id:7,attempt:1,name:'Tests',url:'https://github.com/a/b/actions/runs/7',done:true,failed:true}];});await page.clock.install().catch(()=>{});await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await asked(page,'due')).length,{timeout:9000}).toBeGreaterThan(0);const due=(await asked(page,'due'))[0];expect(due.event).toBe('7|1');expect(due.facts).toContain('cart.test.ts failed');expect(due.facts.length).toBeLessThan(7400);await page.clock.fastForward(125_000);await page.waitForTimeout(400);expect(await asked(page,'due')).toHaveLength(1);await expect(d.locator('.ask-run')).toHaveCount(1);
});

test('an opened pull request starts its task once, and a draft does not unless chosen',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.openedPrs=[{number:3,title:'Open since last week',url:'https://github.com/a/b/pull/3',draft:false},{number:2,title:'Old draft',url:'https://github.com/a/b/pull/2',draft:true}];let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c!=='pull_requests')return old(c,a);w.calls.push({c,a});if(a.given?.action==='opened')return{pulls:structuredClone(w.openedPrs)};return old(c,a);};real=v;}});});
 await opened(page,{accounts:3});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await d.locator('#plan-repeat').selectOption('pull');
 await page.locator('#plan-title').fill('Opened pull request');await page.locator('#plan-prompt').fill('Look at the new pull request');
 await d.getByRole('button',{name:'Add scheduled task'}).click();
 await expect.poll(async()=>(await asked(page,'plan')).at(-1)).toMatchObject({event:'pull',at_start:false,days:[],date:''});
 await expect(d.locator('[data-plan]')).toContainText('When a pull request opens');
 await expect.poll(async()=>(await calls(page,'pull_requests')).filter((x:any)=>x.given.action==='opened').length,{timeout:9000}).toBeGreaterThan(0);await page.waitForTimeout(100);
 expect(await asked(page,'due')).toEqual([]);
 await page.evaluate(()=>{(window as any).openedPrs=[{number:2,title:'Old draft',url:'https://github.com/a/b/pull/2',draft:false},{number:3,title:'Open since last week',url:'https://github.com/a/b/pull/3',draft:false},{number:4,title:'Keep the cart',url:'https://github.com/a/b/pull/4',draft:true}];});
 const observed=(await calls(page,'pull_requests')).filter((x:any)=>x.given.action==='opened').length;
 await page.clock.install().catch(()=>{});await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await calls(page,'pull_requests')).filter((x:any)=>x.given.action==='opened').length,{timeout:9000}).toBeGreaterThan(observed);
 await page.waitForTimeout(400);expect(await asked(page,'due')).toEqual([]);
 await page.evaluate(()=>{(window as any).openedPrs=[{number:3,title:'Open since last week',url:'https://github.com/a/b/pull/3',draft:false},{number:5,title:'Keep the cart',url:'https://github.com/a/b/pull/5',draft:false}];});
 await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await asked(page,'due')).length,{timeout:9000}).toBeGreaterThan(0);
 const due=(await asked(page,'due'))[0];expect(due.event).toBe('5');expect(due.facts).toContain('Keep the cart');
 await page.clock.fastForward(125_000);await page.waitForTimeout(400);expect(await asked(page,'due')).toHaveLength(1);
});
test('a chosen draft pull request can start the task',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.openedPrs=[];let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c!=='pull_requests')return old(c,a);w.calls.push({c,a});if(a.given?.action==='opened')return{pulls:structuredClone(w.openedPrs)};return old(c,a);};real=v;}});});
 await opened(page,{accounts:3});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await d.locator('#plan-repeat').selectOption('pull');
 await page.locator('#plan-title').fill('Opened pull request');await page.locator('#plan-prompt').fill('Look at the new pull request');
 await d.locator('#plan-drafts').check();
 await d.getByRole('button',{name:'Add scheduled task'}).click();
 await expect.poll(async()=>(await asked(page,'plan')).at(-1)).toMatchObject({event:'pull',drafts:true});
 await expect.poll(async()=>(await calls(page,'pull_requests')).filter((x:any)=>x.given.action==='opened').length,{timeout:9000}).toBeGreaterThan(0);await page.waitForTimeout(100);
 await page.evaluate(()=>{(window as any).openedPrs=[{number:8,title:'Draft cart',url:'https://github.com/a/b/pull/8',draft:true}];});
 await page.clock.install().catch(()=>{});await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await asked(page,'due')).length,{timeout:9000}).toBeGreaterThan(0);
 expect((await asked(page,'due'))[0].event).toBe('8');
});

test('each scheduled task decides for itself about drafts, and starts once when the draft is ready',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.openedPrs=[];let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c!=='pull_requests')return old(c,a);w.calls.push({c,a});if(a.given?.action==='opened')return{pulls:structuredClone(w.openedPrs)};return old(c,a);};real=v;}});});
 await opened(page,{accounts:3});await palette(page,'Scheduled tasks');const d=page.locator('#plans-dialog');
 await d.locator('#plan-repeat').selectOption('pull');
 await page.locator('#plan-title').fill('Opened pull request');await page.locator('#plan-prompt').fill('Look at the new pull request');
 await d.getByRole('button',{name:'Add scheduled task'}).click();
 await d.locator('#plan-repeat').selectOption('pull');
 await page.locator('#plan-title').fill('Drafts allowed here only');await page.locator('#plan-prompt').fill('Look at drafts too');
 await d.locator('#plan-drafts').check();
 await d.getByRole('button',{name:'Add scheduled task'}).click();
 await expect.poll(async()=>(await asked(page,'plan')).at(-1)).toMatchObject({event:'pull',drafts:true});
 await expect.poll(async()=>(await calls(page,'pull_requests')).filter((x:any)=>x.given.action==='opened').length,{timeout:9000}).toBeGreaterThan(0);await page.waitForTimeout(100);
 await page.evaluate(()=>{(window as any).openedPrs=[{number:8,title:'Draft cart',url:'https://github.com/a/b/pull/8',draft:true}];});
 await page.clock.install().catch(()=>{});await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await asked(page,'due')).length,{timeout:9000}).toBeGreaterThan(0);
 const due=await asked(page,'due');expect(due[0].event).toBe('8');
 expect(due.some((g:any)=>g.id===1),'The task with drafts disabled must not be scheduled for a draft').toBe(false);
 await page.evaluate(()=>{(window as any).openedPrs=[{number:8,title:'Draft cart',url:'https://github.com/a/b/pull/8',draft:false}];});
 await page.clock.fastForward(61_000);
 await expect.poll(async()=>(await asked(page,'due')).filter((g:any)=>g.id===1).map((g:any)=>g.event),{timeout:9000}).toEqual(['8']);
 await page.clock.fastForward(61_000);await page.waitForTimeout(500);
 const all=await asked(page,'due');expect(all.filter((g:any)=>g.id===1)).toHaveLength(1);expect(all.filter((g:any)=>g.id===2)).toHaveLength(1);
});

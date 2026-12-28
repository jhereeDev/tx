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
 await page.evaluate(()=>{const a=(window as any).asks.runs[0].answers[0];a.state='done';a.text='Because of <b>N+1</b> queries.';a.ended=1798434042;});await expect(part.nth(0).locator('pre')).toHaveText('Because of <b>N+1</b> queries.');await expect(part.nth(0)).toContainText('42 s');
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

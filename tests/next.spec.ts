import {readFileSync} from 'node:fs';
import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
import {guide,nextStep,type Now} from '../src/next';
const base:Now={ready:2,open:2,asked:true,offer:false,busy:false,changes:0};
test('one proposal at a time, the most useful first',()=>{
 const id=(over:Partial<Now>)=>nextStep({...base,...over})?.id;
 expect(id({ready:0,open:0})).toBe('connect');expect(id({open:0,broken:'x'})).toBe('open');expect(id({asked:false})).toBe('ask');expect(id({asked:false,offer:true})).toBe('ask');expect(id({offer:true})).toBe('allow');
 expect(id({broken:'t',busy:true})).toBe('broken');expect(id({busy:true,changes:3})).toBeUndefined();expect(id({untested:'t',changes:3})).toBe('test');expect(id({changes:3})).toBe('look');expect(id({})).toBeUndefined();
 expect(guide({...base,tested:false}).map(g=>g.done)).toEqual([true,true,true,false]);
});
const view=JSON.parse(readFileSync('tests/fixtures/task-records/delegated-child.json','utf8'));
async function records(page:Page,change:(v:any)=>void=()=>{}){const v=structuredClone(view);change(v);await page.addInitScript(v=>{(window as any).records=v;},v);await opened(page,{accounts:2});await expect.poll(async()=>(await calls(page,'task_records')).length,{timeout:8000}).toBeGreaterThan(1);}
test('the board fills from what TX recorded, and an AI with its own card is not doubled',async({page})=>{
 await records(page);await page.locator('#status-team').click();const board=page.locator('.team-board');await expect(board.locator('[data-recorded]')).toHaveCount(2);await expect(board.locator('[data-recorded=parent-1] strong')).toHaveText('Show the greeting after reload.');
 expect((await calls(page,'terminal_board')).some((a:any)=>a.given.action==='add')).toBe(false);await board.locator('[data-recorded=parent-1]').click();await expect(page.locator('#records-dialog [data-record=parent-1]')).toBeVisible();await expect(page.locator('#team-dialog')).toHaveCount(0);
});
test('a proven defect stands under Stuck and is the next step',async({page})=>{
 await records(page,v=>{v.tasks=[{...v.tasks[0],state:'broken',proofIds:['c1'],budget:{attempts:1,repairs:3,startedAt:1,deadlineAt:2}}];});await page.keyboard.press('F10');await expect(page.locator('.pane-status').first()).toBeVisible();
 const next=page.locator('#status-next');await expect(next).toHaveText('Next: Show me',{timeout:8000});await page.locator('#status-team').click();await expect(page.locator('[data-column=blocked] [data-recorded]')).toHaveCount(1);await expect(page.locator('.team-next')).toContainText('something breaks');await page.locator('.team-next button').click();await expect(page.locator('#records-dialog')).toBeVisible();
});
test('a new project is guided by doing: open, then ask',async({page})=>{
 await opened(page,{accounts:2});const next=page.locator('#status-next');await expect(next).toHaveText('Next: Open my AIs',{timeout:8000});await next.click();await expect(page.locator('.pane-status').first()).toHaveText('Ready');await expect(next).toHaveText('Next: Tell the AI',{timeout:8000});
 await page.locator('#status-team').click();await expect(page.locator('.team-way li')).toHaveText(['Connect an AI','Open it','Tell it what you want','Let another AI test it']);await expect(page.locator('.team-way li[data-done=true]')).toHaveCount(2);await page.screenshot({path:'test-results/next-1380.png'});
 await page.setViewportSize({width:360,height:640});await page.waitForTimeout(300);expect(await page.evaluate(()=>{const d=document.getElementById('team-dialog')!;return[d.scrollWidth<=d.clientWidth,document.documentElement.scrollWidth<=innerWidth];})).toEqual([true,true]);await page.screenshot({path:'test-results/next-360.png'});
});
test('several AIs get the recorded words, editable',async({page})=>{
 await records(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Ask several');await page.keyboard.press('Enter');await expect(page.locator('#ask-question')).toHaveValue('Show the greeting after reload.');await page.keyboard.press('Escape');
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('One task, several');await page.keyboard.press('Enter');await expect(page.locator('#race-task')).toHaveValue('Show the greeting after reload.');
});

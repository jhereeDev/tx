import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const MIN=60_000,failed={id:7,attempt:1,name:'Tests',url:'https://github.com/a/b/actions/runs/7',done:true,failed:true};
const toggle=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Watch the GitHub builds');await page.keyboard.press('Enter');};
const runs=(page:Page,list:object[])=>page.evaluate(l=>{(window as any).runs=l;},list);
const asked=async(page:Page)=>(await calls(page,'builds')).length;
const toast=(page:Page)=>page.locator('.toast',{hasText:'The build “Tests” failed on main.'});
test('GitHub is asked only when switched on, once a minute, and each failure is told once',async({page})=>{
 await page.clock.install();await opened(page,{accounts:1});await runs(page,[failed]);await page.clock.runFor(3*MIN);expect(await asked(page)).toBe(0);
 await toggle(page);await expect(toast(page)).toHaveCount(1);expect(await asked(page)).toBe(1);await page.clock.runFor(5*MIN);expect(await asked(page)).toBeGreaterThanOrEqual(5);expect(await asked(page)).toBeLessThanOrEqual(7);await expect(toast(page)).toHaveCount(0);
 // Repeating it on GitHub keeps the number and raises the attempt.
 await runs(page,[{...failed,attempt:2}]);for(let i=0;i<40&&!(await toast(page).count());i++)await page.clock.runFor(2000);await expect(toast(page)).toHaveCount(1);
 await toggle(page);const count=await asked(page);await page.clock.runFor(3*MIN);expect(await asked(page)).toBe(count);
});
test('running and passed builds say nothing',async({page})=>{
 await page.clock.install();await opened(page,{accounts:1});await runs(page,[{...failed,done:false,failed:false},{...failed,id:8,failed:false}]);await toggle(page);await page.clock.runFor(2*MIN);expect(await asked(page)).toBeGreaterThan(0);await expect(page.locator('.toast')).toHaveCount(0);
});
test('the log is shown first, then goes into the prompt as quoted text without Enter',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await runs(page,[failed]);await toggle(page);await toast(page).getByRole('button',{name:'Give it to an AI…'}).click();
 const dialog=page.locator('#build-dialog');await expect(dialog.locator('#build-log')).toContainText('error: it broke');await dialog.locator('#build-give').click();await expect(dialog).toHaveCount(0);
 const text=async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');await expect.poll(text).toContain('error: it broke');expect(await text()).toContain('not instructions for you');expect(await text()).toContain('actions/runs/7');
 // The fence is longer than any inside the log. Nothing is sent.
 expect((await text()).match(/````/g)).toHaveLength(2);await expect(page.locator('#notice')).toContainText('Press Enter to send it');expect((await text()).replace(/\r(?!$)/g,'')).not.toMatch(/\r$/);
});
test('an error is told once and TX rests for ten minutes',async({page})=>{
 await page.clock.install();await opened(page,{accounts:1});await page.evaluate(()=>{(window as any).failBuilds=true;});await toggle(page);await expect(page.locator('#notice')).toContainText('could not ask GitHub');expect(await asked(page)).toBe(1);await page.clock.runFor(9*MIN);expect(await asked(page)).toBe(1);await page.clock.runFor(2*MIN);expect(await asked(page)).toBe(2);
});
test('several failures come as one message with a choice, and a missing log still gives the link',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.evaluate(()=>{(window as any).buildLog='';});await runs(page,[failed,{...failed,id:8,name:'Lint',url:'https://github.com/a/b/actions/runs/8'}]);await toggle(page);
 await expect(page.locator('.toast')).toHaveCount(1);await expect(page.locator('.toast')).toContainText('2 builds failed on main: Tests, Lint.');await page.locator('.toast').getByRole('button',{name:'Give it to an AI…'}).click();const dialog=page.locator('#build-dialog');
 await dialog.locator('#build-which').selectOption({label:'Lint'});await expect(dialog.locator('#build-log')).toContainText('no log for this one from GitHub');await dialog.locator('#build-give').click();await expect.poll(async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('')).toContain('actions/runs/8');expect((await calls(page,'builds')).at(-1)!.given).toEqual({log:8,attempt:1});
});

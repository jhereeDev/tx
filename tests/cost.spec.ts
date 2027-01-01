import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const soon=(minutes:number)=>Math.floor(Date.now()/1000)+minutes*60;
const report=(page:Page,list:unknown[])=>page.evaluate(l=>{(window as any).usage=l;},list);
const reading=(used:number,over={})=>({login:'claude|',windows:[{minutes:300,used,resets:soon(90)}],at:soon(-1),until:null,...over});
async function raceOpen(page:Page){
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('One task, several AIs');await page.keyboard.press('Enter');
 return page.locator('#race-dialog');
}

test('the race card says the cost is not known yet, and never invents a number',async({page})=>{
 await opened(page,{accounts:2});const dialog=await raceOpen(page);
 await expect(dialog.locator('#race-cost')).toContainText('Not known yet. TX learns this from your first runs.');
 await expect(dialog.locator('#race-cost')).not.toContainText('$');
 await expect(dialog.locator('#race-cost input[type=range]')).toHaveValue('75');
 await expect(dialog.locator('#race-cost')).toContainText('Stop mark 75%');
});

test('a missing usage reading is not shown as 0 percent',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status').first()).toHaveText('Ready');
 await report(page,[{login:'claude|',windows:[],at:soon(0),until:null}]);
 const dialog=await raceOpen(page);await dialog.getByRole('checkbox',{name:'Claude One'}).check();
 await expect(dialog.locator('#race-cost')).toContainText('usage not known',{timeout:8000});
 await expect(dialog.locator('#race-cost')).not.toContainText('0%');
});

test('the stop mark slider changes the mark, and a passed mark starts nothing',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 await report(page,[reading(72)]);
 const dialog=await raceOpen(page);
 await dialog.locator('#race-cost input[type=range]').fill('70');
 await expect(dialog.locator('#race-cost')).toContainText('Stop mark 70%');
 await dialog.getByRole('textbox',{name:'Task'}).fill('Fix the coupon rounding');
 await dialog.getByRole('checkbox',{name:'Claude One'}).check();await dialog.getByRole('checkbox',{name:'Claude Two'}).check();
 await expect(dialog.locator('#race-cost')).toContainText('stop mark of 70');
 await dialog.locator('#race-start').click();
 await expect(dialog.locator('.ax-dialog-error')).toContainText('stop mark');
 await expect(dialog.locator('.ax-dialog-error')).toContainText('70');
 await expect(dialog.locator('.ax-dialog-error')).toContainText('after the reset');
 expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='create')).toEqual([]);
});

test('the plan and challenge cards show the cost before a long run',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status').first()).toHaveText('Ready');
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-cost')).toContainText('Not known yet. TX learns this from your first runs.');
 await expect(page.locator('#plan-cost input[type=range]')).toHaveValue('75');
 await page.keyboard.press('Escape');
 await page.locator('#challenge-open').click();
 await expect(page.locator('#challenge-cost')).toContainText('Not known yet. TX learns this from your first runs.');
 await expect(page.locator('#challenge-cost input[type=range]')).toBeVisible();
});

test('pictures of the cost card at 1380 and 360',async({page})=>{
 await opened(page,{accounts:2});const dialog=await raceOpen(page);
 await expect(dialog.locator('#race-cost')).toBeVisible();
 await page.setViewportSize({width:1380,height:880});await page.waitForTimeout(200);
 await page.screenshot({path:'test-results/cost-1380.png'});
 await page.setViewportSize({width:360,height:640});await page.waitForTimeout(200);
 await page.screenshot({path:'test-results/cost-360.png'});
 expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
});

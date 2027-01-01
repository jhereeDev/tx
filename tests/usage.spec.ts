import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const soon=(minutes:number)=>Math.floor(Date.now()/1000)+minutes*60;
const report=(page:Page,list:unknown[])=>page.evaluate(l=>{(window as any).usage=l;},list);
const reading=(over={})=>({login:'claude|',windows:[{minutes:300,used:36.4,resets:soon(90)},{minutes:10080,used:32,resets:soon(5000)}],at:soon(-3),until:null,...over});
test('usage is shown for each subscription and explained on click',async({page})=>{
 await opened(page,{accounts:2});await expect(page.locator('#status-usage')).toBeHidden();expect(await calls(page,'terminal_usage')).toEqual([]);
 await report(page,[reading()]);await page.keyboard.press('F10');await expect(page.locator('#status-usage')).toHaveText('Claude One 36%',{timeout:8000});
 await page.locator('#status-usage').click();const card=page.locator('#usage-dialog section');await expect(card).toHaveCount(1);
 // Two accounts with one login are one subscription.
 await expect(card.locator('strong')).toHaveText('Claude One, Claude Two');await expect(card).toContainText('36% used');await expect(card).toContainText('Week');await expect(card).toContainText('3 min ago');
 await report(page,[reading({windows:[{minutes:300,used:99,resets:soon(-1)}]})]);await expect(card).toContainText('Has reset',{timeout:8000});await expect(page.locator('#status-usage')).toHaveText('Claude One reset');
});
test('a limit and its reset are announced once',async({page})=>{
 await opened(page,{accounts:1});await report(page,[reading({windows:[{minutes:300,used:93,resets:soon(60)}]})]);await page.keyboard.press('F10');
 await expect(page.locator('body')).toContainText('has used 93% (5 hours)',{timeout:8000});await expect(page.locator('#status-usage span')).toHaveAttribute('data-level','high');expect(await calls(page,'notify_user')).toEqual([]);
 await page.evaluate(()=>{document.hasFocus=()=>false;});await report(page,[reading({until:soon(60)})]);
 await expect(page.locator('#status-usage')).toContainText('limit until',{timeout:8000});await expect(page.locator('#status-usage span')).toHaveAttribute('data-level','full');await page.waitForTimeout(5500);
 await report(page,[reading()]);await expect(page.locator('#status-usage')).toHaveText('Claude One 36%',{timeout:8000});await page.waitForTimeout(5500);
 expect((await calls(page,'notify_user')).map((n:any)=>n.title)).toEqual(['Claude One: usage limit reached','Claude One: usage limit reset']);
});
test('Grok with no answer is named, and never shown as 0%',async({page})=>{
 await opened(page,{accounts:1});await report(page,[{login:'grok|',windows:[],at:soon(0),until:null}]);await page.keyboard.press('F10');
 await expect(page.locator('#status-usage')).toHaveText('Claude One no numbers',{timeout:8000});await expect(page.locator('#status-usage')).not.toContainText('0%');
 await page.locator('#status-usage').click();const card=page.locator('#usage-dialog section');
 await expect(card).toContainText('No numbers');await expect(card).toContainText('TX has no numbers for this subscription.');await expect(card).not.toContainText('0%');
});
test('Grok shows the plan percent and pay-as-you-go',async({page})=>{
 await opened(page,{accounts:1});
 await report(page,[{login:'grok|',plan:'Premium',pay:'Pay-as-you-go is on (unlimited). Work can go on past the plan at a price.',windows:[{minutes:10080,used:12.5,resets:soon(5000),extra:true}],at:soon(-1),until:null}]);
 await page.keyboard.press('F10');await expect(page.locator('#status-usage')).toHaveText('Claude One 13%',{timeout:8000});
 await page.locator('#status-usage').click();const card=page.locator('#usage-dialog section');
 await expect(card).toContainText('Plan: Premium');await expect(card).toContainText('13% used');await expect(card).toContainText('Pay-as-you-go is on');await expect(card).toContainText('at a price');
});

test('pace is shown only after enough readings, and only before the reset',async({page})=>{
 await opened(page,{accounts:1});
 const at=(minutes:number)=>Math.floor(Date.now()/1000)+minutes*60;
 const resets=at(600);
 const reading=(ago:number,used:number)=>({login:'claude|',windows:[{minutes:300,used,resets}],at:at(-ago),until:null});
 await report(page,[reading(20,10)]);await page.keyboard.press('F10');
 await expect(page.locator('#status-usage')).toContainText('Claude One',{timeout:8000});
 await page.locator('#status-usage').click();
 await expect(page.locator('#usage-dialog')).not.toContainText('at this pace');
 await report(page,[reading(10,12)]);await page.waitForTimeout(5500);
 await expect(page.locator('#usage-dialog')).not.toContainText('at this pace');
 await report(page,[reading(0,14)]);
 await expect(page.locator('#usage-dialog')).toContainText('at this pace it is used up in about 7 hours',{timeout:8000});
 await expect(page.locator('#usage-dialog')).toContainText('3 readings over 20 min');
 await expect(page.locator('#ai-list')).toContainText('at this pace it is used up in about 7 hours',{timeout:8000});
});

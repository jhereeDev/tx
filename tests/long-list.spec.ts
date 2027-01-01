import {expect,test} from '@playwright/test';
import {opened} from './shell-fixture';
test('thousands of changes are listed as you scroll and keep their place',async({page})=>{
 await opened(page);await page.evaluate(()=>{const w=window as any;for(let i=0;i<14569;i++)w.disk[`many/${String(i).padStart(5,'0')}.txt`]='x';});
 await page.locator('#changes-tab').click();const rows=page.locator('#file-list .change-row'),more=page.locator('#file-list .more-rows');
 await expect(more).toContainText('more');const first=await rows.count();expect(first).toBeGreaterThanOrEqual(300);expect(first).toBeLessThan(1500);
 await more.scrollIntoViewIfNeeded();await expect.poll(()=>rows.count()).toBeGreaterThan(first);const then=await rows.count();expect(then).toBeLessThan(3000);
 // A refresh keeps the place. The marker shows that the rows were really drawn again.
 const list=page.locator('#file-list'),place=()=>list.evaluate(e=>e.scrollTop);await list.evaluate(e=>{e.scrollTop=5000;e.querySelector('.change-row')!.id='old-row';});
 await page.locator('#explorer-options-toggle').click();await page.locator('#refresh').click();await expect(page.locator('#old-row')).toHaveCount(0);expect(await rows.count()).toBeGreaterThanOrEqual(then);expect(Math.abs(await place()-5000)).toBeLessThan(5);
 await expect(page.locator('#change-count')).toHaveText(/145\d\d/);
 // An event that comes late, after another view took the list, adds nothing.
 await page.evaluate(()=>{const e=document.querySelector('#file-list')!;e.scrollTop=e.scrollHeight;document.getElementById('files-tab')!.click();});
 await expect(rows).toHaveCount(0);await page.waitForTimeout(400);await expect(rows).toHaveCount(0);await expect(more).toHaveCount(0);
});
test('closing a project ends its long list',async({page})=>{
 await opened(page);await page.evaluate(()=>{const w=window as any;for(let i=0;i<2000;i++)w.disk[`many/${i}.txt`]='x';});
 await page.locator('#changes-tab').click();await expect(page.locator('#file-list .more-rows')).toBeVisible();
 await page.evaluate(()=>{(window as any).late=document.querySelector('#file-list .more-rows');});
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Close project');await page.keyboard.press('Enter');
 await expect(page.locator('#file-list')).toHaveText('No project open.');
 await page.evaluate(()=>(window as any).late.click());await expect(page.locator('#file-list .change-row')).toHaveCount(0);
});

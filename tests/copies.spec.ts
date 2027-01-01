import {expect,test} from '@playwright/test';
import {calls,opened} from './shell-fixture';
test('an AI works in its own copy, and the work comes in only on a click',async({page})=>{
 await opened(page,{accounts:3});await page.evaluate(()=>document.getElementById('copies-open')!.click());const dialog=page.locator('#copies-dialog');await expect(dialog).toContainText('No copies yet.');
 await page.locator('#copy-create').click();await expect(dialog.getByRole('alert')).toContainText('short name');
 await page.locator('#copy-name').fill('coupon');await page.locator('#copy-ai').selectOption({label:'Codex One'});await page.locator('#copy-create').click();await expect(dialog).toHaveCount(0);
 await expect(page.locator('#terminal .pane-label')).toHaveText('Codex One · coupon');await expect.poll(async()=>(await calls(page,'start_terminal'))[0]).toMatchObject({accountId:'x1',copy:'coupon'});
 // One click still opens every AI in the project itself.
 await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(4);await expect.poll(async()=>(await calls(page,'start_terminal')).map((a:any)=>a.copy)).toEqual(['coupon',null,null,null]);
 await page.evaluate(()=>{Object.assign((window as any).copies[0],{open:[' M a.ts','?? n.ts'],files:['a.ts']});document.getElementById('copies-open')!.click();});
 const card=page.locator('[data-copy=coupon]');await expect(card).toContainText('2 changed files · 2 not committed · Codex One working here');await expect(page.locator('#copy-bring-coupon')).toHaveCount(0);
 await page.locator('#copy-remove-coupon').click();await expect(dialog.getByRole('alert')).toContainText('Close the AI');
 await page.locator('#copy-diff-coupon').click();await expect(card.locator('.copy-diff')).toContainText('+<b>new</b>');
 await page.locator('#copy-commit-coupon').click();await page.locator('#copy-message').fill('Fix coupon');await page.locator('#copy-commit-now').click();await page.locator('#copy-bring-coupon').click();await expect(card.locator('.copy-diff')).toBeVisible();expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='bring')).toEqual([]);await page.locator('#copy-bring-now').click();await expect(page.locator('#notice')).toContainText('1 commit from coupon is in your project now.');
 const asked=(await calls(page,'copies')).map((a:any)=>a.given);expect(asked.find((g:any)=>g.action==='commit')).toMatchObject({name:'coupon',message:'Fix coupon',seen:'s20',workspaceRoot:'C:\\fixture'});expect(asked.find((g:any)=>g.action==='bring').seen).toBe('s01');
});
test('uncommitted work is lost only after a second, plain click',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{(window as any).copies=[{name:'x',branch:'tx/x',folder:'/x',open:['?? n.ts'],commits:0,files:[],missing:false},{name:'gone',branch:'tx/gone',folder:'',open:[],commits:0,files:[],missing:true}];document.getElementById('copies-open')!.click();});
 await expect(page.locator('[data-copy=gone]')).toContainText('folder is gone');await page.locator('#copy-remove-x').click();await expect(page.locator('#copies-dialog [role=alert]')).toContainText('would be lost');await expect(page.locator('.copy-lost')).toHaveText('?? n.ts');
 // Another file since the first click: the second click only shows the new list.
 await page.evaluate(()=>{(window as any).copies[0].open.push('?? late.ts');});await page.locator('#copy-remove-x').click();await expect(page.locator('.copy-lost')).toContainText('late.ts');await expect(page.locator('[data-copy=x]')).toHaveCount(1);
 await page.locator('#copy-remove-x').click();await expect(page.locator('[data-copy=x]')).toHaveCount(0);expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='remove').map((a:any)=>a.given.seen)).toEqual(['','l1','l2']);
});
test('a terminal in a copy reopens in that copy',async({page})=>{
 await opened(page,{accounts:2});await page.evaluate(()=>{(window as any).copies=[{name:'x',branch:'tx/x',folder:'/x',open:[],commits:0,files:[],missing:false}];document.getElementById('copies-open')!.click();});await page.locator('#copy-open-x').click();await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.evaluate(()=>document.getElementById('close-project')!.click());await page.locator('#leave-here').click();await expect(page.locator('#workspace-name')).toContainText('No project open');await page.locator('#welcome-open').click();
 await expect(page.locator('#terminal .pane-label')).toHaveText('Claude One · x');expect((await calls(page,'start_terminal')).at(-1).copy).toBe('x');
});
test('AIs in a copy are not offered as makers of a change in the project',async({page})=>{
 await opened(page,{accounts:2});await page.evaluate(()=>{(window as any).copies=[{name:'x',branch:'tx/x',folder:'/x',open:[],commits:0,files:[],missing:false}];document.getElementById('copies-open')!.click();});await page.locator('#copy-open-x').click();await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.locator('#challenge-open').click();await expect(page.locator('#challenge-builder option')).toHaveText(['Me, or somebody else']);await expect(page.locator('#challenge-dialog')).toContainText('bring it in first');
});

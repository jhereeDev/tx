import {expect,test} from '@playwright/test';
import {calls,opened} from './shell-fixture';

test('propose shows where it goes, private or public, and waits for the click',async({page})=>{
 await opened(page,{accounts:1});
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 const dialog=page.locator('#propose-dialog');
 await expect(dialog).toContainText('example-owner/example-repo');
 await expect(dialog).toContainText('Private');
 await expect(dialog.locator('#propose-title')).toHaveValue('Keep the cart');
 await dialog.locator('#propose-title').fill('Keep the cart after reload');
 await expect(dialog.getByRole('button',{name:'Propose this change on GitHub'})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'Put this on its own branch'})).toBeHidden();
});

test('the click carries the place that was shown',async({page})=>{
 await opened(page,{accounts:1});
 await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 await page.locator('#propose-go').click();
 const sent=await page.evaluate(()=>(window as any).sent);
 expect(sent.account).toBe('example-owner');
 expect(sent.destination).toBe('example-owner/example-repo');
 expect(sent.repository).toBe('example-owner/example-repo');
 expect(sent.private).toBe(true);
 expect(sent.branch).toBe('cart');
 expect(sent.head).toBe('abc123');
});

test('the default branch offers its own branch before proposing',async({page})=>{
 await opened(page,{accounts:1,proposeMain:true});
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 const dialog=page.locator('#propose-dialog');
 await expect(dialog).toContainText('default branch');
 await expect(dialog.getByRole('button',{name:'Propose this change on GitHub'})).toBeHidden();
 await dialog.getByRole('button',{name:'Put this on its own branch'}).click();
 await expect(dialog.getByRole('button',{name:'Propose this change on GitHub'})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'Put this on its own branch'})).toBeHidden();
});
test('the Title and Text labels focus their fields',async({page})=>{
 await opened(page,{accounts:1});
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 const dialog=page.locator('#propose-dialog');
 await dialog.locator('label[for="propose-title"]').click();await expect(dialog.locator('#propose-title')).toBeFocused();
 await dialog.locator('label[for="propose-body"]').click();await expect(dialog.locator('#propose-body')).toBeFocused();
});

test('checks say waiting, passed or failed, and a failed check can go to an AI',async({page})=>{
 await opened(page,{accounts:1});
 await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 await page.locator('#propose-go').click();
 const checks=page.locator('#propose-checks');
 await expect(checks).toContainText('Waiting');
 await expect(checks).toContainText('Passed');
 await expect(checks).toContainText('Failed');
 await expect(checks).toContainText('Cancelled');
 await expect(checks).toContainText('Skipped');
 await page.getByRole('button',{name:'Let an AI fix this'}).click();
 await expect(page.locator('#notice')).toContainText('Press Enter');
});

test('no checks is not shown as passed',async({page})=>{
 await opened(page,{accounts:1,noChecks:true});
 await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 await page.locator('#propose-go').click();
 await expect(page.locator('#propose-checks')).toContainText('No checks');
 await expect(page.locator('#propose-checks')).not.toContainText('Passed');
});

for(const [width,height] of [[1380,880],[360,640]])test(`the proposal fits ${width}`,async({page})=>{
 await opened(page,{accounts:1});
 await page.setViewportSize({width,height});
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 await expect(page.locator('#propose-dialog')).toBeVisible();
 await expect(page.locator('#propose-title')).toHaveValue('Keep the cart');
 await expect.poll(()=>page.locator('#propose-dialog').evaluate(d=>getComputedStyle(d).opacity)).toBe('1');
 expect(await page.evaluate(()=>{const d=document.getElementById('propose-dialog')!;return d.scrollWidth<=d.clientWidth+1;})).toBe(true);
 await page.screenshot({path:`test-results/propose-${width}.png`});
});
test('without an online place it says so and offers only what can work',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{const w=window as any;w.gitControl=async(q:any)=>{if(q.action==='remotes')return{remotes:[]};if(q.action==='status')return{head:'a',branch:'main',unborn:false,detached:false,upstream:null,ahead:null,behind:null,files:[],operation:null};throw Error('Unknown Git query.');};});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Propose this change');await page.locator('#palette-list [role=option]').first().click();const dialog=page.locator('#propose-dialog');
 await expect(dialog).toContainText('This project has no online place yet, so there is nothing to propose.');await expect(page.locator('#propose-go')).toBeHidden();await expect(page.locator('#propose-own')).toBeHidden();await expect(page.locator('#propose-title')).toBeHidden();
 expect((await calls(page,'pull_requests')).length).toBe(0);await page.locator('#propose-git').click();await expect(dialog).toHaveCount(0);await expect(page.locator('#git-dialog')).toContainText('This project has no online place yet');
});
test('Propose cannot be pressed before TX knows where it goes, or when that failed',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='pull_requests'&&a.given.action==='prepare'){await new Promise(r=>setTimeout(r,700));throw Error('2 files are not committed.');}return real(c,a);};});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Propose this change');await page.locator('#palette-list [role=option]').first().click();const dialog=page.locator('#propose-dialog');await expect(dialog).toBeVisible();
 await expect(page.locator('#propose-go')).toBeHidden();await expect(dialog).toContainText('2 files are not committed.');await expect(page.locator('#propose-go')).toBeHidden();await expect(page.locator('#propose-git')).toBeVisible();
});
test('untracked files are listed, said not to be part of it, and one click goes on',async({page})=>{
 await opened(page,{accounts:1,untracked:['notes.txt','tmp/out.log']});
 await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Propose this change on GitHub');await page.keyboard.press('Enter');
 const dialog=page.locator('#propose-dialog');
 await expect(dialog).toContainText('notes.txt');
 await expect(dialog).toContainText('tmp/out.log');
 await expect(dialog).toContainText('not part of');
 await expect(dialog.getByRole('button',{name:'Propose this change on GitHub'})).toBeHidden();
 await dialog.getByRole('button',{name:'Go on without these files'}).click();
 await expect(dialog.getByRole('button',{name:'Propose this change on GitHub'})).toBeVisible();
 await dialog.locator('#propose-go').click();
 await expect(dialog).toContainText('Pull request 3 is open.');
});

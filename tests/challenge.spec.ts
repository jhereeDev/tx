import {expect,test,type Page} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
const asked=async(page:Page,action:string)=>(await calls(page,'challenge')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
const set=(page:Page,over:object)=>page.evaluate(o=>{Object.assign((window as any).duel.at(-1),o);},over);
const run=(kind:string,exit:number)=>({kind,at:1,exit,seconds:2,output:exit?'expected 1 to be 2':'ok',counts:exit?[0,1,0]:[1,0,0]});
const proof={state:'broken',step:'',title:'A coupon works twice',why:'A customer can use the same coupon again.',expected:'refused',actual:'accepted <b>twice</b>',test:'tests/coupon.test.ts',testText:'it("refuses")',runs:[run('before',0),run('broken',1),run('broken',1)]};
async function begin(page:Page,accounts=4){
 await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(accounts);await expect(page.locator('.pane-status').first()).toHaveText('Ready');
 await page.locator('#challenge-open').click();await expect(page.locator('#challenge-goal')).toBeVisible();
}
test('a rival from the other company is proposed, and the proof goes back to the builder',async({page})=>{
 await begin(page);await expect(page.locator('#challenge-builder')).toHaveValue(/\d+/);await expect(page.locator('#challenge-rival option').first()).toHaveText('Codex One');await expect(page.locator('#challenge-rival option').last()).toHaveText('Claude One (the same account)');
 await expect(page.locator('#challenge-dialog')).toContainText('2 changed files');await page.locator('#challenge-goal').fill('one coupon per customer');await page.locator('#challenge-start').click();
 const start=(await asked(page,'start'))[0];expect(start).toMatchObject({accountId:'x1',builder:'Claude One',goal:'one coupon per customer',command:'npx vitest run {test}',check:'npm test',review:false});expect(start.workspaceRoot).toBe('C:\\fixture');
 await expect(page.locator('.proof-card')).toContainText('Challenge running');await expect(page.locator('#challenge-open')).toContainText('Copying the project');
 await page.locator('#challenge-close').click();await set(page,proof);await expect(page.locator('.toast')).toContainText('Proven: it breaks · A coupon works twice');await expect(page.locator('#challenge-open')).toHaveAttribute('data-state','broken');
 await page.locator('.toast button',{hasText:'Show'}).click();const card=page.locator('.proof-card');await expect(card).toContainText('accepted <b>twice</b>');await expect(card.locator('li')).toHaveCount(3);await expect(card.locator('li').nth(1)).toContainText('0 passed, 1 failed');
 await page.locator('#challenge-fix').click();await expect(page.locator('#challenge-dialog')).toHaveCount(0);expect(await asked(page,'adopt')).toHaveLength(1);
 const written=async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');await expect.poll(written).toContain('tests/coupon.test.ts');const typed=await written();expect(typed).toContain('Fix the code, not the test');expect(typed.endsWith('\r')).toBe(false);
 // The builder works, finishes, and the same test runs by itself.
 await say(page,0,'\x1b[2J\x1b[H✻ Working… (esc to interrupt)\r\n');await expect(page.locator('.pane-status').first()).toHaveText('Working');expect(await asked(page,'again')).toHaveLength(0);
 await say(page,0,'\x1b[2J\x1b[H❯ ');await expect.poll(async()=>(await asked(page,'again')).length).toBe(1);
 await set(page,{state:'fixed',step:'',runs:[...proof.runs,run('after',0),run('all',0)]});await expect(page.locator('#challenge-open')).toHaveAttribute('data-state','fixed');await page.locator('#challenge-open').click();await expect(card).toContainText('Fixed: the same test passes now');await expect(card).toContainText('All your tests pass');
});
test('nothing found, an unconfirmed pass and an old result are never shown as a success',async({page})=>{
 await begin(page,3);await page.locator('#challenge-start').click();await set(page,{state:'held',step:'',why:'Tried empty and repeated coupons.'});const card=page.locator('.proof-card');
 await expect(card).toContainText('No reproduced failure');await expect(card).toContainText('not a guarantee');await expect(page.locator('#challenge-share')).toHaveCount(0);
 await set(page,{...proof,state:'unconfirmed',error:'It may have been skipped.',omitted:['.env']});await page.locator('#challenge-close').click();await page.evaluate(()=>{(window as any).revisionNow='r2';});await page.locator('#challenge-open').click();
 await expect(card).toContainText('Passes, but not confirmed');await expect(card).toContainText('It may have been skipped.');await expect(card).toContainText('The project has changed since this result.');await expect(card).toContainText('Not in the copy: 1 file');await expect(page.locator('#challenge-share')).toHaveCount(0);await expect(page.locator('#challenge-again')).toBeVisible();
});
test('a review lists findings that open the file and go out of date',async({page})=>{
 await begin(page,3);await page.locator('#challenge-review').click();await set(page,{state:'reviewed',step:'',findings:[{file:'a.ts',line:2,severity:'high',text:'b is never used',stale:false},{file:'b.ts',line:1,severity:'low',text:'old',stale:true}]});
 await expect(page.locator('.finding')).toHaveCount(2);await expect(page.locator('.finding').nth(1)).toContainText('Outdated');await expect(page.locator('.proof-card')).toContainText('the reviewer’s opinion');
 await page.locator('.finding').first().click();await expect(page.locator('#source-title')).toContainText('a.ts');await expect(page.locator('#cursor-position')).toContainText('2');
 await page.locator('#challenge-open').click();await page.locator('#challenge-fix').click();const written=async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');await expect.poll(written).toContain('b is never used');expect(await written()).not.toContain('b.ts');expect(await asked(page,'adopt')).toHaveLength(0);
});
test('a test command is asked for once, and Stop stops',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{(window as any).suggest={command:'',check:''};});await page.locator('#challenge-open').click();await page.locator('#challenge-start').click();
 await expect(page.locator('#challenge-dialog [role=alert]')).toContainText('one test file');expect(await asked(page,'start')).toHaveLength(0);await page.locator('#challenge-command').fill('node --test {test}');await page.locator('#challenge-start').click();
 await page.locator('#challenge-stop').click();await expect(page.locator('.proof-card')).toContainText('Challenge stopped');await page.locator('#challenge-new').click();await expect(page.locator('#challenge-command')).toHaveValue('node --test {test}');
});
test('a project shows what is ready, and TX adds files only after a click',async({page})=>{
 await boot(page,{accounts:2});await page.evaluate(()=>{(window as any).look={git:false,commits:false,brief:false,command:'',check:''};});await page.locator('#welcome-open').click();
 const row=(name:string)=>page.locator('.setup-row',{hasText:name});await expect(row('AIs').first()).toContainText('2 ready for F10');await expect(row('Git').first()).toHaveAttribute('data-ok','false');await page.waitForTimeout(300);expect(await calls(page,'project_apply')).toEqual([]);
 await row('Git').first().getByRole('button').click();await expect(row('Git').first()).toContainText('Make a first commit');await expect(row('Git').first().getByRole('button')).toHaveCount(0);expect(await calls(page,'project_apply')).toEqual([{workspaceRoot:'C:\\fixture',git:true,brief:false}]);
 await row('Shared brief').getByRole('button').click();await expect(row('Shared brief')).toHaveAttribute('data-ok','true');
 await row('AIs can talk').getByRole('button').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await page.evaluate(()=>document.getElementById('close-project')!.click());await expect(page.locator('#workspace-name')).toContainText('No folder open');await expect(page.locator('#project-setup')).toBeHidden();
 await page.locator('#welcome-open').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
});
test('a new project is made where the last one is, and then opened',async({page})=>{
 await boot(page);await page.locator('#welcome-new').click();await expect(page.locator('#project-side')).toHaveValue('archlinux');await expect(page.locator('#project-parent')).toHaveValue('/home/me');await page.locator('#project-create').click();await expect(page.locator('#project-dialog [role=alert]')).toContainText('name');
 await page.evaluate(()=>{(window as any).failCreate=true;});await page.locator('#project-name').fill('tea');await page.locator('#project-goal').fill('Sell tea');await page.locator('#project-create').click();await expect(page.locator('#project-dialog [role=alert]')).toContainText('already exists');
 await page.evaluate(()=>{(window as any).failCreate=false;});await page.locator('#project-create').click();await expect(page.locator('#workspace-name')).toContainText('tea');expect((await calls(page,'project_create')).at(-1)).toEqual({distro:'archlinux',parent:'/home/me',name:'tea',goal:'Sell tea'});expect((await calls(page,'open_workspace')).at(-1).path).toBe('wsl://archlinux/home/me/tea');
});

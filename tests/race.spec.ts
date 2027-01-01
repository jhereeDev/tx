import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ',TRUST='\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n';
const command=async(page:Page,name:string)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type(name);await page.keyboard.press('Enter');};
const written=async(page:Page)=>{const all=await calls(page,'terminal_write'),of:Record<string,string>={};for(const w of all)of[w.id]=(of[w.id]??'')+w.data;return of;};
const terms=(page:Page)=>page.evaluate(()=>Object.keys((window as any).terms).length);
/** Its terminals show nothing until the test says so. */
const slow=(page:Page)=>page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004hLoading';});
async function start(page:Page,task='Fix the coupon rounding in checkout\nand add a test',names=['Claude One','Codex One']){
 await command(page,'One task, several AIs');const dialog=page.locator('#race-dialog');await dialog.getByRole('textbox',{name:'Task'}).fill(task);for(const n of names)await dialog.getByRole('checkbox',{name:n}).check();await dialog.locator('#race-start').click();return dialog;
}
test('each AI gets its own copy and the task once, after any question about the folder',async({page})=>{
 await opened(page);await slow(page);await expect(await start(page)).toHaveCount(0);
 expect((await calls(page,'copies')).map((a:any)=>a.given).filter((g:any)=>g.action==='create').map((g:any)=>[g.name,g.beside])).toEqual([['fix the coupon Claude One',undefined],['fix the coupon Codex One','fix the coupon Claude One']]);
 await expect.poll(()=>terms(page)).toBe(2);const started=await calls(page,'start_terminal');expect(started.map((a:any)=>[a.accountId,a.copy])).toEqual([['c1','fix the coupon Claude One'],['x1','fix the coupon Codex One']]);
 await say(page,0,TRUST);await say(page,1,BOX);await expect.poll(async()=>(await written(page))[started[1].id]??'',{timeout:9000}).toMatch(/Fix the coupon rounding[\s\S]*add a test[\s\S]*your own copy[\s\S]*\r$/);expect((await written(page))[started[0].id]).toBeUndefined();
 await say(page,0,BOX);await expect.poll(async()=>(await written(page))[started[0].id]??'',{timeout:9000}).toMatch(/before you finish\.[^\r]*\r$/);
 await page.waitForTimeout(3500);for(const text of Object.values(await written(page)))expect(text.split('Fix the coupon')).toHaveLength(2);
});
test('a wrong form starts nothing, and only as many AIs as fit can be chosen',async({page})=>{
 await opened(page);const dialog=await start(page,'Do it',['Claude One']);await expect(dialog.locator('.ax-dialog-error')).toContainText('at least two');await dialog.getByRole('textbox',{name:'Task'}).fill('日本語');await dialog.getByRole('checkbox',{name:'Claude Two'}).check();await dialog.locator('#race-start').click();await expect(dialog.locator('.ax-dialog-error')).toContainText('plain words');
 expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='create')).toEqual([]);expect(await calls(page,'start_terminal')).toEqual([]);
});
test('an AI whose copy fails is named, and the others still start',async({page})=>{
 await opened(page);await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='copies'&&a.given.action==='create'&&/Codex/.test(a.given.name))throw Error('A copy with this name exists.');return real(c,a);};});
 await start(page,undefined,['Claude One','Codex One','Claude Two']);await expect(page.locator('#notice')).toContainText('Codex One: A copy with this name exists.');await expect.poll(()=>terms(page)).toBe(2);
});
test('a prompt the user gives first is not followed by the task',async({page})=>{
 await opened(page);await slow(page);await start(page);await expect.poll(()=>terms(page)).toBe(2);const id=(await calls(page,'start_terminal'))[0].id;await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('something else');await page.keyboard.press('Enter');
 await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H✻ Thinking…\r\n');await page.waitForTimeout(2500);await say(page,0,BOX);await page.waitForTimeout(3500);expect((await written(page))[id]).not.toContain('coupon');
});
test('compare shows the changes side by side as text, and leads to the copies',async({page})=>{
 await opened(page);await command(page,'Compare what several');await expect(page.locator('#notice')).toContainText('Nothing to compare yet');await start(page);await expect.poll(()=>terms(page)).toBe(2);
 await page.evaluate(()=>{const c=(window as any).copies;c[0].open=[' M a.ts'];c[0].files=['a.ts'];});await command(page,'Compare what several');const cards=page.locator('#race-compare .copy-card');await expect(cards).toHaveCount(2);
 await expect(cards.first()).toContainText('1 file, +1 −1');await expect(cards.first().locator('.copy-diff')).toContainText('+<b>new</b>');await expect(cards.last()).toContainText('no changes yet');
 await page.evaluate(()=>{(window as any).copies.pop();});await page.locator('#race-refresh').click();await expect(cards.last()).toContainText('Its copy was removed.');await page.locator('#race-copies').click();await expect(page.locator('#copies-dialog')).toBeVisible();
});
test('a quick prompt of the user counts too, also when its work was never seen',async({page})=>{
 await opened(page);await slow(page);await start(page);await expect.poll(()=>terms(page)).toBe(2);const id=(await calls(page,'start_terminal'))[0].id;await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('something else');await page.keyboard.press('Enter');
 await say(page,0,BOX);await page.waitForTimeout(4500);expect((await written(page))[id]).not.toContain('coupon');await expect(page.locator('.toast').last()).toContainText('because you sent it something else first');
});
test('a copy that is ready only after the project changed opens nothing there and stays with its project',async({page})=>{
 await opened(page);await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='copies'&&a.given.action==='create')await new Promise(r=>{w.finish=r;});return real(c,a);};});
 await start(page);await expect.poll(()=>page.evaluate(()=>!!(window as any).finish)).toBe(true);
 // As if another project had been opened behind the dialog.
 await page.evaluate(()=>{(window as any).pick='C:\\other';document.querySelector<HTMLDialogElement>('#race-dialog')!.close();document.getElementById('close-project')!.click();});await expect(page.locator('#workspace-name')).toContainText('No project open');
 await page.evaluate(()=>(window as any).finish());await page.waitForTimeout(1500);expect(await calls(page,'start_terminal')).toEqual([]);expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='create').map((a:any)=>a.given.workspaceRoot)).toEqual(['C:\\fixture']);
 expect(await page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('ax.races.v1')??'{}')))).toEqual(['C:\\fixture']);
});
test('the same task again gets new copies',async({page})=>{
 await opened(page);await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='copies'&&a.given.action==='create'&&w.copies?.some((x:any)=>x.name===a.given.name))throw Error(`A copy named ${a.given.name} already exists.`);return real(c,a);};});
 await start(page);await expect.poll(()=>terms(page)).toBe(2);await start(page);await expect.poll(()=>terms(page)).toBe(4);
 expect((await calls(page,'start_terminal')).map((a:any)=>a.copy)).toEqual(['fix the coupon Claude One','fix the coupon Codex One','fix the coupon 2 Claude One','fix the coupon 2 Codex One']);
});
test('a name that is used again does not put new work under the old task',async({page})=>{
 await opened(page);await start(page);await expect.poll(()=>terms(page)).toBe(2);await page.evaluate(()=>{const w=window as any;w.copies=w.copies.filter((c:any)=>!/Codex/.test(c.name));});
 await start(page,'Fix the coupon text',['Codex One','Claude Two']);await expect.poll(()=>terms(page)).toBe(4);await command(page,'Compare what several');const cards=page.locator('#race-compare .copy-card');
 await expect(cards.first()).toContainText('no changes yet');await page.locator('#race-pick').selectOption({label:'Fix the coupon rounding in checkout'});await expect(cards.last()).toContainText('Codex One');await expect(cards.last()).toContainText('Its copy was removed.');await expect(cards.first()).toContainText('no changes yet');
});
test('the comparison keeps showing work that was brought in',async({page})=>{
 await opened(page);await start(page);await expect.poll(()=>terms(page)).toBe(2);await page.evaluate(()=>{const c=(window as any).copies[0];c.files=[];c.won=true;});await command(page,'Compare what several');const cards=page.locator('#race-compare .copy-card');
 await expect(cards.first()).toContainText('1 file, +1 −1');await expect(cards.last()).toContainText('no changes yet');expect((await calls(page,'copies')).filter((a:any)=>a.given.action==='diff'&&a.given.since).map((a:any)=>a.given.since)).toEqual(['base1','base1']);
});
test('the task survives a spinner after the question about the folder',async({page})=>{
 await opened(page);await slow(page);await start(page);await expect.poll(()=>terms(page)).toBe(2);const id=(await calls(page,'start_terminal'))[0].id;await say(page,0,TRUST);await expect(page.locator('.pane-status').first()).toHaveText('Needs you');
 await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.press('Enter');await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H✻ Loading…\r\n');await expect(page.locator('.pane-status').first()).toHaveText('Working');await page.waitForTimeout(2200);await say(page,0,BOX);
 await expect.poll(async()=>(await written(page))[id]??'',{timeout:9000}).toContain('Fix the coupon');
});

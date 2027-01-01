import {expect,test,type Page} from '@playwright/test';
import {boot,calls,opened} from './shell-fixture';
const VALUE='made-up-value-123',LINES='-----BEGIN MADE UP KEY-----\nabc\ndef\n-----END MADE UP KEY-----\n';
const show=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Give an AI a secret');await page.keyboard.press('Enter');return page.locator('#secret-dialog');};
const written=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const given=async(page:Page)=>(await calls(page,'secret')).map((a:any)=>a.given);
test('the prompt gets the path of a secret and never its value',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 const dialog=await show(page);await expect(dialog.locator('#secret-value')).toHaveCSS('-webkit-text-security','disc');await dialog.locator('#secret-give').click();await expect(dialog.locator('.ax-dialog-error')).toContainText('Give the secret a name');
 await dialog.locator('#secret-name').fill('STRIPE_KEY');await dialog.locator('#secret-value').fill(VALUE);await dialog.locator('#secret-to').selectOption({label:'Claude One'});await dialog.locator('#secret-give').click();await expect(dialog).toHaveCount(0);
 await expect.poll(()=>written(page)).toContain('STRIPE_KEY is in the file "C:\\Users\\me\\secrets\\1a\\STRIPE_KEY"');const text=await written(page);expect(text).not.toContain(VALUE);expect(text).not.toContain('\r');
 const first=(await calls(page,'start_terminal'))[0].id;expect((await calls(page,'terminal_write')).every((w:any)=>w.id===first)).toBe(true);expect((await given(page)).filter((g:any)=>g.name)).toEqual([{name:'STRIPE_KEY',value:VALUE}]);
 // Nothing of TX remembers it.
 expect(await page.evaluate(()=>JSON.stringify({...localStorage})+document.documentElement.outerHTML)).not.toContain(VALUE);
});
test('a failure keeps the dialog and types nothing',async({page})=>{
 await opened(page,{accounts:1});await expect(await show(page)).toHaveCount(0);await expect(page.locator('#notice')).toContainText('Open an AI first');await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.evaluate(()=>{(window as any).failSecret=true;});
 const dialog=await show(page);await dialog.locator('#secret-name').fill('A');await dialog.locator('#secret-value').fill(VALUE);await dialog.locator('#secret-give').click();await expect(dialog.locator('.ax-dialog-error')).toContainText('The disk is full');expect(await written(page)).toBe('');
});
test('the files go with the project, and on request',async({page})=>{
 await opened(page,{accounts:1});expect(await given(page)).toEqual([{sweep:true}]);await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');const dialog=await show(page);await dialog.locator('#secret-forget').click();await expect(page.locator('#notice')).toContainText('All secret files of this project are deleted');expect((await given(page)).at(-1)).toEqual({forget:true});
 await page.locator('.terminal-tab').first().waitFor();await page.evaluate(()=>document.getElementById('close-project')!.click());const ask=page.locator('dialog[open]');await ask.getByRole('button',{name:/stop|close/i}).first().click();await expect(page.locator('#workspace-name')).toContainText('No project open');expect((await given(page)).filter((g:any)=>g.forget)).toHaveLength(2);
});
test('old files also go after a crash recovery and while a project stays open',async({page})=>{
 await page.clock.install();await boot(page,{recovery:JSON.stringify({version:1,root:'C:\\fixture',active:'file:a.ts',tabs:[{path:'a.ts',text:'const a = 9;',baseline:'const a = 1;\nconst b = 2;\n',dirty:true}]})});
 await page.locator('#restore-yes').click();await expect(page.locator('#workspace-name')).toContainText('fixture');await expect.poll(()=>given(page)).toEqual([{sweep:true}]);
 await page.clock.fastForward(3601_000);await expect.poll(async()=>(await given(page)).length).toBeGreaterThan(1);
});
test('a key of several lines arrives unchanged',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');const dialog=await show(page);await dialog.locator('#secret-name').fill('PEM');await dialog.locator('#secret-value').fill(LINES);await dialog.locator('#secret-give').click();await expect(dialog).toHaveCount(0);
 expect((await given(page)).find((g:any)=>g.name).value).toBe(LINES);await expect.poll(()=>written(page)).toContain('The secret PEM');expect(await written(page)).not.toContain('BEGIN MADE UP');
});

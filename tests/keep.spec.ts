import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const set=(page:Page,name:string,value:unknown)=>page.evaluate(([n,v])=>{(window as any)[n as string]=v;},[name,value]);
const write=(page:Page,path:string,text:string|null)=>page.evaluate(([p,t])=>{const d=(window as any).disk;if(t===null)delete d[p!];else d[p!]=t;},[path,text]);
const close=(page:Page)=>page.evaluate(async()=>{const w=window as any,listen=w.calls.find((x:any)=>x.c==='plugin:event|listen'&&x.a.event==='tauri://close-requested');w.__TAURI_INTERNALS__.callbacks.get(listen.a.handler)({event:'tauri://close-requested',id:1,payload:null});});
const points=async(page:Page)=>(await calls(page,'checkpoints')).map((a:any)=>a.given).filter((g:any)=>g.action==='take').map((g:any)=>g.label);
test('closing with AIs open can keep them running, and nothing is stopped',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);
 await close(page);await expect(page.locator('#close-dialog h2')).toHaveText('Keep this project running?');await expect(page.locator('#close-keep')).toHaveClass(/primary/);await page.locator('#close-keep').click();
 await expect.poll(()=>page.evaluate(()=>(window as any).hidden)).toBe('TX · fixture · 2 AIs');expect((await calls(page,'notify_user')).length).toBe(1);
 expect(await calls(page,'stop_terminal')).toEqual([]);expect(await calls(page,'plugin:window|destroy')).toEqual([]);
 // Nobody is watching a hidden window, whatever the page believes about its focus.
 await say(page,1,'\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expect.poll(async()=>(await calls(page,'notify_user')).at(-1)?.body).toMatch(/needs your input to continue$/);
 await page.evaluate(()=>{const w=window as any;for(const x of w.calls.filter((x:any)=>x.c==='plugin:event|listen'&&x.a.event==='tx-shown'))w.__TAURI_INTERNALS__.callbacks.get(x.a.handler)({event:'tx-shown',id:2,payload:null});});
 // Shown again: everything still works, and the explanation is not repeated.
 await say(page,0,'still here');await expect(page.locator('.terminal-pane')).toHaveCount(2);
 await close(page);await page.locator('#close-keep').click();await expect.poll(async()=>(await calls(page,'hide_window')).length).toBe(2);expect((await calls(page,'notify_user')).length).toBe(2);
 await set(page,'failHide',true);await close(page);await page.locator('#close-keep').click();await expect(page.locator('#notice')).toContainText('no tray');
 await close(page);await page.locator('#close-save').click();await expect.poll(async()=>(await calls(page,'plugin:window|destroy')).length).toBe(1);
});
test('without a running terminal there is nothing to keep',async({page})=>{
 await opened(page);await close(page);await expect.poll(async()=>(await calls(page,'plugin:window|destroy')).length).toBe(1);expect(await calls(page,'hide_window')).toEqual([]);
});
test('changes since a checkpoint are listed and one file is put back',async({page})=>{
 await opened(page);await page.locator('#changes-tab').click();await expect(page.locator('#since-pick')).toHaveValue('');await expect(page.locator('.change-row')).toHaveCount(2);
 await page.locator('#since-save').click();await expect(page.locator('#since-pick option')).toHaveCount(2);await expect(page.locator('#since-pick option').nth(1)).toContainText('Saved by you');
 await page.locator('#since-pick').selectOption('abc0');await expect(page.locator('#file-list')).toHaveText('Nothing changed since this checkpoint.');
 await write(page,'a.ts','const broken = 9;\n');await write(page,'new.ts','n\n');await page.evaluate(()=>document.getElementById('refresh')!.click());
 await expect(page.locator('.change-row')).toHaveCount(2);await expect(page.locator('.change-row').first()).toHaveAttribute('data-change','modified');
 await page.locator('.change-row .file-row',{hasText:'a.ts'}).click();await expect(page.locator('.cm-content')).toContainText('broken');await expect(page.locator('#review-stage')).toBeHidden();await expect(page.locator('#review-revert')).toHaveText('Restore…');await expect(page.locator('#review-position')).toContainText('since the checkpoint');
 // Written again after it was shown: refused, and shown as it is now.
 await write(page,'a.ts','const newer = 10;\n');await page.locator('#review-revert').click();await page.locator('#discard-yes').click();await expect(page.locator('#notice')).toContainText('changed after you opened');expect(await page.evaluate(()=>(window as any).disk['a.ts'])).toContain('newer');
 await expect(page.locator('.cm-content')).toContainText('newer');await page.locator('#review-revert').click();await expect(page.locator('#discard-description')).toContainText('.lean-ide-trash');await page.locator('#discard-yes').click();
 await expect.poll(()=>page.evaluate(()=>(window as any).disk['a.ts'])).toBe('const a = 1;\nconst b = 2;\n');await expect(page.locator('.change-row')).toHaveCount(1);
 // A file made since then is taken away.
 await page.locator('.change-row .file-row',{hasText:'new.ts'}).click();await expect(page.locator('.cm-content')).toContainText('n');await page.locator('#review-revert').click();await expect(page.locator('#discard-description')).toContainText('was not in the checkpoint');await expect(page.locator('#discard-yes')).toHaveText('Move to trash');await page.locator('#discard-yes').click();
 await expect(page.locator('#file-list')).toHaveText('Nothing changed since this checkpoint.');
 // The normal review is as before.
 await page.locator('#since-pick').selectOption('');await page.locator('.change-row .file-row',{hasText:'b.ts'}).click();await expect(page.locator('#review-stage')).toBeVisible();await expect(page.locator('#review-revert')).toHaveText('Revert…');
});
test('a checkpoint is saved before a request, not for answers, and can be switched off',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');const box=page.locator('.xterm-helper-textarea');
 await say(page,0,'\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expect(page.locator('.pane-status')).toHaveText('Needs you');await box.focus();await page.keyboard.press('Enter');await page.waitForTimeout(200);expect(await points(page)).toEqual([]);
 await say(page,0,'\x1b[2J\x1b[H❯ ');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.keyboard.type('go');await page.keyboard.press('Enter');await expect.poll(()=>points(page)).toEqual(['Before you asked Claude One']);
 await page.keyboard.type('more');await page.keyboard.press('Enter');await page.waitForTimeout(200);expect((await points(page)).length).toBe(1);
});
test('a request waits for its checkpoint, but not for long',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('.xterm-helper-textarea').focus();
 const sent=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_write'||x.c==='checkpoints'&&x.a.given.action==='take'||x.c==='saved').map((x:any)=>x.c==='terminal_write'?x.a.data:x.c));
 await set(page,'slowPoints',700);await page.keyboard.type('go');await page.keyboard.press('Enter');await expect.poll(sent).toEqual(['g','o','checkpoints','saved','\r']);
 // The backend never answers: the request still goes out.
 await page.evaluate(()=>{(window as any).calls.length=0;(window as any).slowPoints=60000;const real=Date.now;Date.now=()=>real()+61000;});await page.keyboard.press('Enter');await page.waitForTimeout(1500);expect(await sent()).toEqual(['checkpoints']);await expect.poll(sent,{timeout:6000}).toEqual(['checkpoints','\r']);await expect(page.locator('#notice')).toContainText('No checkpoint before this request');
});
test('a checkpoint that finishes after its request is taken back',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('.xterm-helper-textarea').focus();
 await set(page,'slowPoints',4800);await page.keyboard.press('Enter');await expect.poll(async()=>(await calls(page,'checkpoints')).map((a:any)=>a.given.action),{timeout:8000}).toContain('drop');expect(await page.evaluate(()=>(window as any).points.length)).toBe(0);
 // In time: no message appears afterwards.
 await set(page,'slowPoints',0);await page.locator('#changes-tab').click();await page.locator('#since-save').click();await expect(page.locator('#notice')).toContainText('Checkpoint saved');await page.waitForTimeout(4300);await expect(page.locator('#notice')).not.toContainText('took too long');
});
test('a project without Git says so only when asked',async({page})=>{
 await opened(page,{accounts:1});await set(page,'failPoints',true);await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('.xterm-helper-textarea').focus();await page.keyboard.press('Enter');
 await expect.poll(async()=>(await points(page)).length).toBe(1);await expect(page.locator('#notice')).not.toContainText('Git repository');
 await page.keyboard.press('Enter');await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_write').length)).toBe(2);
 await page.locator('#changes-tab').click();await page.locator('#since-save').click();await expect(page.locator('#notice')).toContainText('Checkpoints need a Git repository');
});

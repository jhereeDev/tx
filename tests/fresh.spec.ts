import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ',BUSY='\x1b[2J\x1b[H✻ Working… (3s · esc to interrupt)\r\n';
const command=async(page:Page,text:string)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type(text);await page.keyboard.press('Enter');};
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const started=async(page:Page)=>(await calls(page,'start_terminal')).map((a:any)=>a.id as number);
const full=async(page:Page,over={})=>{const id=(await started(page))[0];await page.evaluate(v=>{(window as any).fresh=[{tokens:301000,point:300000,busy:false,ready:7,missed:false,parts:1,...v}];},{id,...over});return id;};
/** One Claude, idle, with an empty message box. */
async function claude(page:Page,mode?:string){
 if(mode)await page.addInitScript(m=>localStorage.setItem('ax.fresh.v1',m),mode);
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect.poll(async()=>(await started(page)).length).toBe(1);await say(page,0,BOX);await expect(page.locator('.pane-status')).toHaveText('Ready');
}
test('a full chat goes on in a fresh session after a click, and the Enter stays with the user',async({page})=>{
 await claude(page);await full(page);const offer=page.locator('.pane-fresh');await expect(offer).toHaveText('Continue fresh',{timeout:8000});await expect(page.locator('.toast')).toContainText('nearly full (301K tokens)');
 // Nothing happens without the click.
 await page.waitForTimeout(3500);expect(await started(page)).toHaveLength(1);expect(await calls(page,'stop_terminal')).toHaveLength(0);
 await offer.click();await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);const [from,to]=await started(page);
 await expect.poll(()=>typed(page),{timeout:9000}).toContain('HANDOFF TEXT');await page.waitForTimeout(1000);expect(await typed(page)).not.toContain('\r');await expect(page.locator('#notice')).toContainText('Press Enter to continue');
 // It is a new conversation, not the old one opened again.
 expect((await calls(page,'start_terminal'))[1].resume??null).toBeNull();expect((await calls(page,'terminal_fresh')).map((a:any)=>a.given).filter((g:any)=>g.action==='link')).toEqual([{action:'link',from,to}]);
 await expect(page.locator('.pane-part')).toHaveText('Part 2');await expect(page.locator('.terminal-pane')).toHaveCount(1);
 await page.locator('.pane-part').click();await expect(page.locator('#fresh-dialog summary')).toContainText('Handoff 1');await expect(page.locator('#fresh-dialog pre')).toHaveText('What was done');
});
test('by itself: TX goes on and sends the handoff once',async({page})=>{
 await claude(page,'auto');await full(page);await expect.poll(()=>typed(page),{timeout:15000}).toMatch(/HANDOFF TEXT[^\r]*\r$/);
 await page.waitForTimeout(4000);expect(await started(page)).toHaveLength(2);expect((await typed(page)).split('HANDOFF TEXT')).toHaveLength(2);await expect(page.locator('.toast')).toContainText('went on in a fresh session');
});
test('by itself never interrupts: not while the AI works, nor over a half-written prompt',async({page})=>{
 await claude(page,'auto');await say(page,0,BUSY);await expect(page.locator('.pane-status')).toHaveText('Working');await full(page);await page.waitForTimeout(4000);expect(await started(page)).toHaveLength(1);
 await say(page,0,BOX+'fix the');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.waitForTimeout(4000);expect(await started(page)).toHaveLength(1);expect(await calls(page,'stop_terminal')).toHaveLength(0);
});
test('a question at the start of the new session is not answered with the handoff',async({page})=>{
 await claude(page);await full(page);await page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004h\x1b[2J\x1b[HDo you trust the files in this folder?\r\n❯ 1. Yes\r\n  2. No\r\n';});
 await page.locator('.pane-fresh').click({timeout:8000});await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);await page.waitForTimeout(2500);expect(await typed(page)).toBe('');
 await say(page,1,BOX);await expect.poll(()=>typed(page),{timeout:9000}).toContain('HANDOFF TEXT');expect(await typed(page)).not.toContain('\r');
});
test('a handoff that was not saved is said, and nothing is replaced',async({page})=>{
 await claude(page,'auto');await full(page,{ready:null,missed:true});await expect(page.locator('.toast')).toContainText('did not save a handoff',{timeout:8000});await expect(page.locator('.pane-fresh')).toHaveCount(0);expect(await started(page)).toHaveLength(1);
});
test('when the old session cannot be stopped, no new one starts',async({page})=>{
 await claude(page);await full(page);await page.evaluate(()=>{(window as any).failStop=true;});await page.locator('.pane-fresh').click({timeout:8000});await expect(page.locator('#notice')).toContainText('No fresh session was started',{timeout:8000});expect(await started(page)).toHaveLength(1);
});
test('the user can ask for it at any time, and choose how it goes on',async({page})=>{
 await claude(page);await command(page,'Continue this Claude chat');await expect.poll(()=>typed(page),{timeout:8000}).toMatch(/ASK TEXT[^\r]*\r$/);
 await command(page,'Fresh session before');await expect(page.locator('#notice')).toContainText('by itself');await command(page,'Fresh session before');await expect(page.locator('#notice')).toContainText('will not ask');
 await expect.poll(async()=>(await calls(page,'terminal_fresh')).map((a:any)=>a.given.mode).filter(Boolean).at(-1),{timeout:8000}).toBe('off');
});
test('AIs that finished while the user looked elsewhere stay marked until they were seen',async({page})=>{
 await claude(page);const mark=page.locator('.ai-row[data-done]');await expect(mark).toBeHidden();
 // In view it needs no mark.
 await say(page,0,BUSY);await expect(page.locator('.pane-status')).toHaveText('Working');await say(page,0,BOX);await expect(page.locator('.pane-status')).toHaveText('Ready');await expect(mark).toBeHidden();
 await page.evaluate(()=>{(window as any).focused=false;document.hasFocus=()=>(window as any).focused;});await say(page,0,BUSY);await expect(page.locator('.pane-status')).toHaveText('Working');await say(page,0,BOX);
 await expect(mark).toContainText('Finished');await expect(page.locator('#terminal-tabs [data-finished]')).toHaveCount(1);await page.waitForTimeout(7000);await expect(mark).toBeVisible();
 await page.evaluate(()=>{(window as any).focused=true;});await expect(mark).toBeHidden();
});
test('what runs in the background is not ended, and TX says so by offering nothing',async({page})=>{
 await claude(page,'auto');await full(page,{busy:true});await page.waitForTimeout(6500);expect(await started(page)).toHaveLength(1);expect(await calls(page,'stop_terminal')).toHaveLength(0);await expect(page.locator('.pane-fresh')).toHaveCount(0);
});
test('switched off or typed while TX reads the handoff: nothing is stopped',async({page})=>{
 await claude(page,'auto');await page.evaluate(()=>{(window as any).slowText=2500;});await full(page);
 await expect.poll(async()=>(await calls(page,'terminal_fresh')).some((a:any)=>a.given.action==='text'),{timeout:9000}).toBe(true);
 await page.evaluate(()=>localStorage.setItem('ax.fresh.v1','off'));await page.waitForTimeout(4000);expect(await calls(page,'stop_terminal')).toHaveLength(0);expect(await started(page)).toHaveLength(1);
});
test('switched off while the new session starts: the handoff waits for a click',async({page})=>{
 await claude(page,'auto');await page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004hstarting';});await full(page);await expect.poll(async()=>(await started(page)).length,{timeout:12000}).toBe(2);
 await page.evaluate(()=>localStorage.setItem('ax.fresh.v1','off'));await say(page,1,BOX);await page.waitForTimeout(4000);expect(await typed(page)).toBe('');await expect(page.locator('.pane-fresh')).toHaveText('Insert handoff');
});
test('two clicks insert the handoff once',async({page})=>{
 await claude(page);await full(page);await page.evaluate(()=>{(window as any).firstScreen='\x1b[?2004h\x1b[2J\x1b[HDo you trust the files in this folder?\r\n❯ 1. Yes\r\n  2. No\r\n';});await page.locator('.pane-fresh').click({timeout:8000});await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);
 const more=page.locator('.pane-fresh');await expect(more).toHaveText('Insert handoff',{timeout:8000});
 // In one go: TX also inserts it by itself as soon as the message box is there.
 await more.evaluate((b,box)=>{(Object.values((window as any).terms)[1] as any).output.onmessage(new TextEncoder().encode(box).buffer);(b as HTMLButtonElement).click();(b as HTMLButtonElement).click();},BOX);
 await page.waitForTimeout(3000);expect((await typed(page)).split('HANDOFF TEXT')).toHaveLength(2);
});
test('the faint suggestion in an empty message box is not something the user typed',async({page})=>{
 // Without the focus Claude draws its first letter like normal text.
 await claude(page);await say(page,0,BOX+'N\x1b[2mext number, please.\x1b[22m');await full(page);await page.locator('.pane-fresh').click({timeout:8000});await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);
});
test('one click is enough, also while Claude is just drawing its box again',async({page})=>{
 await claude(page);await full(page);const offer=page.locator('.pane-fresh');await expect(offer).toHaveText('Continue fresh',{timeout:8000});
 await say(page,0,'\x1b[2J\x1b[H');await offer.click();await page.waitForTimeout(400);await say(page,0,BOX);await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);
});
test('when TX itself knows better than the window, nothing is stopped, and messages flow again',async({page})=>{
 await claude(page);await page.evaluate(()=>{(window as any).refuseText='A message from another AI is on its way to this terminal.';});await full(page);await page.locator('.pane-fresh').click({timeout:8000});
 await expect(page.locator('#notice')).toContainText('on its way');expect(await calls(page,'stop_terminal')).toHaveLength(0);await expect.poll(async()=>(await calls(page,'terminal_fresh')).filter((a:any)=>a.given.action==='stay').length).toBe(1);
});
test('a letter typed at a question is not taken for the suggestion behind it',async({page})=>{
 await claude(page);await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(page.locator('.pane-status')).toHaveText('Needs you');await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('q');
 await say(page,0,BOX+'q\x1b[2muit now\x1b[22m');await expect(page.locator('.pane-status')).toHaveText('Ready');await full(page);await page.waitForTimeout(2200);await page.locator('.pane-fresh').click({timeout:8000});await expect(page.locator('#notice')).toContainText('is not free',{timeout:8000});expect(await started(page)).toHaveLength(1);
});

import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ';
async function claude(page:Page){await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await say(page,0,BOX);await page.locator('.xterm-helper-textarea').focus();}
test('the talk key holds Claude’s own dictation, and nothing is sent',async({page})=>{
 await claude(page);const badge=page.locator('#local-voice');await page.keyboard.down('F11');await expect(badge).toContainText('Starting the dictation of Claude One');
 await say(page,0,BOX+'\r\n  listening…');await expect(badge).toContainText('Claude One is listening. Let go of F11');await page.waitForTimeout(300);await page.keyboard.up('F11');await expect(badge).toBeHidden();
 const all=await typed(page);expect(all).toMatch(/^ {3,}$/);await page.waitForTimeout(300);expect(await typed(page)).toBe(all);expect(await calls(page,'local_ai').then(c=>c.filter((a:any)=>a.given.action==='hear'))).toEqual([]);
});
test('Escape drops the recording in Claude, but never stops an AI that does not record',async({page})=>{
 await claude(page);const badge=page.locator('#local-voice');await page.keyboard.down('F11');await say(page,0,BOX+'\r\n  listening…');await expect(badge).toContainText('is listening');await page.keyboard.press('Escape');await page.keyboard.up('F11');await expect(badge).toBeHidden();await expect.poll(()=>typed(page)).toMatch(/^ +\x1b$/);
 await say(page,0,BOX);await expect(page.locator('.xterm-rows')).not.toContainText('listening');const before=(await typed(page)).length;await page.keyboard.down('F11');await expect(badge).toContainText('Starting');await page.waitForTimeout(200);await page.keyboard.press('Escape');await page.keyboard.up('F11');await expect(badge).toBeHidden();
 await expect.poll(async()=>(await typed(page)).slice(before)).toMatch(/^( +)\x7f+$/);const more=(await typed(page)).slice(before);expect(more.split(' ').length).toBe(more.split('\x7f').length);
});
test('a dictation that does not start leaves no spaces, and the next try uses this PC',async({page})=>{
 await claude(page);const badge=page.locator('#local-voice');await page.keyboard.down('F11');await expect(page.locator('#notice')).toContainText('did not start',{timeout:6000});await page.keyboard.up('F11');await expect(badge).toBeHidden();
 const all=await typed(page);expect(all).toMatch(/^ +\x7f+$/);expect(all.split(' ').length).toBe(all.split('\x7f').length);
 await page.keyboard.down('F11');await page.waitForTimeout(300);await page.keyboard.up('F11');expect(await typed(page)).toBe(all);
});
test('a question of the AI is never answered by the talk key',async({page})=>{
 await claude(page);await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(page.locator('.pane-status')).toHaveText(/needs|answer|waiting/i);
 await page.keyboard.down('F11');await expect(page.locator('#notice')).toContainText('asking you a question');await page.waitForTimeout(200);await page.keyboard.up('F11');expect(await typed(page)).toBe('');
});
const mics=(page:Page)=>page.evaluate(()=>{navigator.mediaDevices.enumerateDevices=async()=>[{kind:'audioinput',deviceId:'default',label:'Default - Microphone (DGM20 USB Microphone)'},{kind:'audioinput',deviceId:'b',label:'Microphone (rapoo camera)'}] as any;});
test('a muted microphone is named, and the text box is not taken for a draft',async({page})=>{
 await claude(page);await mics(page);await page.keyboard.down('F11');await say(page,0,BOX+'\r\n  listening…');await expect(page.locator('#local-voice')).toContainText('is listening');await page.keyboard.up('F11');
 await say(page,0,BOX+'\r\n  No audio detected from microphone. Open Settings → System → Sound');await expect(page.locator('#notice')).toContainText('No sound from DGM20 USB Microphone. Is it muted?');
 // Words that arrive are no reason for a warning.
 await page.evaluate(()=>{document.querySelector('#notice')!.textContent='';});await say(page,0,BOX);await expect(page.locator('.xterm-rows')).not.toContainText('No audio');await page.keyboard.down('F11');await say(page,0,BOX+'\r\n  listening…');await expect(page.locator('#local-voice')).toContainText('is listening');await page.keyboard.up('F11');await say(page,0,BOX+'rename the cart file');await page.waitForTimeout(1000);await expect(page.locator('#notice')).not.toContainText('No sound');
});

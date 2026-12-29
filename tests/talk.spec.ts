import {expect,test} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
const given=async(page:any)=>(await calls(page,'terminal_talk')).map((a:any)=>a.given);
const message=(over={})=>({id:1,exchange:1,number:1,from:'Claude One',to:'Codex One',text:'Please check a.ts\n<b>not markup</b>',at:1798434000,state:'waiting',note:'',...over});
test('the switch starts off, shows every message and stops at once',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(3);
 const toggle=page.locator('#talk-toggle');await expect(toggle).toHaveAttribute('aria-pressed','false');await expect(page.locator('#talk-log')).toBeHidden();
 await page.waitForTimeout(1300);expect(await given(page)).toEqual([]);
 await toggle.click();await expect(toggle).toHaveText('AIs can talk: on');
 const first=(await given(page))[0];expect(first.on).toBe(true);expect(first.members.map((m:any)=>[m.name,m.status])).toEqual([['Claude One','ready'],['Claude Two','ready'],['Codex One','ready']]);
 await page.evaluate(m=>{(window as any).talk.messages.push(m);},message());
 await expect(page.locator('#talk-log')).toHaveText('Messages 1');await page.locator('#talk-log').click();
 const card=page.locator('#talk-dialog article');await expect(card).toContainText('Claude One → Codex One');await expect(card).toContainText('1 of 6 · Waiting');await expect(card.locator('p')).toHaveText(/<b>not markup<\/b>/);
 await page.locator('#talk-stop').click();await expect(toggle).toHaveText('AIs can talk');expect((await given(page)).at(-1).on).toBe(false);
 const count=(await given(page)).length;await page.waitForTimeout(1300);expect((await given(page)).length).toBe(count);
 await page.locator('#talk-log').click();await expect(card).toContainText('Cancelled');
});
test('only the user pressing Enter outside a question starts a new exchange',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('#talk-toggle').click();
 const entered=async()=>(await given(page)).filter((g:any)=>g.members.some((m:any)=>m.entered)).length;
 await page.waitForTimeout(1200);expect(await entered()).toBe(0);
 await say(page,0,'\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expect(page.locator('.pane-status')).toHaveText('Needs you');
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.press('Enter');await page.waitForTimeout(1200);expect(await entered()).toBe(0);
 await say(page,0,'\x1b[2J\x1b[H❯ ');await expect(page.locator('.pane-status')).toHaveText('Ready');await page.keyboard.type('go');await page.keyboard.press('Enter');
 await expect.poll(entered).toBe(1);await page.waitForTimeout(1200);expect(await entered()).toBe(1);
});
test('closing the project switches it off, and a failure never leaves it shown as on',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');const toggle=page.locator('#talk-toggle');
 await toggle.click();await page.evaluate(()=>{(window as any).failTalk=true;});await expect(toggle).toHaveText('AIs can talk');await expect(page.locator('#notice')).toContainText('AIs stopped talking');
 await page.evaluate(()=>{(window as any).failTalk=false;});await toggle.click();await expect(toggle).toHaveText('AIs can talk: on');
 await page.evaluate(()=>document.getElementById('close-project')!.click());await page.locator('#leave-here').click();await expect(page.locator('#workspace-name')).toContainText('No folder open');
 const all=await page.evaluate(()=>(window as any).calls.map((x:any)=>x.c==='terminal_talk'?'talk:'+x.a.given.on:x.c));expect(all.lastIndexOf('talk:false')).toBeLessThan(all.lastIndexOf('close_workspace'));expect(all.lastIndexOf('talk:false')).toBeGreaterThan(all.lastIndexOf('talk:true'));
 await expect(toggle).toHaveText('AIs can talk');await expect(toggle).toBeDisabled();
});
test('a project open in another window is shown instead of opened twice',async({page})=>{
 await boot(page);await page.evaluate(()=>{(window as any).elsewhere=['wsl://archlinux/home/me/shop'];});
 await page.locator('.recent-project').first().click();await expect(page.locator('#notice')).toContainText('shop is open in another window');expect(await calls(page,'open_workspace')).toEqual([]);
 await page.evaluate(()=>{(window as any).elsewhere=[];});await page.locator('.recent-project').first().click();await expect(page.locator('#workspace-name')).toContainText('shop');
 expect((await calls(page,'announce_project')).at(-1)).toEqual({path:'wsl://archlinux/home/me/shop'});
});
test('Windows is told when an unseen AI needs an answer, unless that is off',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.evaluate(()=>{document.hasFocus=()=>false;});
 const ask='\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n',clear='\x1b[2J\x1b[H❯ ';
 await say(page,0,ask);await expect.poll(async()=>(await calls(page,'notify_user')).length).toBe(1);expect((await calls(page,'notify_user'))[0]).toEqual({title:'Claude One · fixture',body:'Needs your answer.'});
 // A short answer does not interrupt.
 await say(page,0,clear+'\x1b]0;\u2802 busy\x07');await expect(page.locator('.pane-status')).toHaveText('Working');await say(page,0,'\x1b]0;done\x07');await expect(page.locator('.pane-status')).toHaveText('Ready');expect((await calls(page,'notify_user')).length).toBe(1);
 await page.evaluate(()=>localStorage.setItem('ax.notify.v1','off'));await say(page,0,ask);await expect(page.locator('.pane-status')).toHaveText('Needs you');await page.waitForTimeout(300);expect((await calls(page,'notify_user')).length).toBe(1);
});
test('a window started for a project opens it even when another window has it',async({page})=>{
 await page.addInitScript(()=>{(window as any).elsewhere=['C:\\\\fixture'];});await boot(page,{startup:'C:\\\\fixture'});await expect(page.locator('#workspace-name')).toContainText('fixture');
});
test('the user is told once which terminal needs a prompt before it can read its messages',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 const id=(await calls(page,'start_terminal'))[1].id,hint=page.getByText('Codex Pro has a message from Claude. Send Codex Pro any prompt to pass it on.');
 const messages=(...needs:boolean[])=>page.evaluate(([id,needs])=>{const w=window as any;w.talk.messages=(needs as boolean[]).map((needsUser,i)=>({id:i+1,exchange:1,number:i+1,from:'Claude',to:'Codex Pro',text:'hi',at:1798434000,state:needsUser?'waiting':'delivered',note:'',session:id,needsUser}));},[id,needs] as const);
 await messages(true);await expect(hint).toHaveCount(1);await messages(true,true);await page.waitForTimeout(2300);await expect(hint).toHaveCount(1);
 // It worked for a moment without reading them: the same messages are not announced again.
 const shown=()=>page.evaluate(()=>(window as any).hints);await page.evaluate(()=>{const w=window as any;w.hints=0;new MutationObserver(list=>{for(const m of list)for(const n of m.addedNodes)if(n.textContent?.includes('any prompt to pass it on'))w.hints++;}).observe(document.body,{childList:true,subtree:true});for(const m of w.talk.messages)m.needsUser=false;});
 await page.waitForTimeout(1300);await page.evaluate(()=>{for(const m of (window as any).talk.messages)m.needsUser=true;});await page.waitForTimeout(1300);expect(await shown()).toBe(0);
 // Its action leads to that terminal.
 await page.locator('.terminal-tab').first().click();await page.getByRole('button',{name:'Show',exact:true}).click();await expect(page.locator(`[data-terminal="${id}"]`)).toHaveClass(/selected/);
});

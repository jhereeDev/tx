import {expect,test} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
const given=async(page:any)=>(await calls(page,'terminal_talk')).map((a:any)=>a.given);
const message=(over={})=>({id:1,exchange:1,number:1,from:'Claude One',to:'Codex One',text:'Please check a.ts\n<b>not markup</b>',at:1798434000,state:'waiting',note:'',...over});
test('the switch starts off, shows every message and stops at once',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(3);
 const toggle=page.locator('#talk-toggle');await expect(toggle).toHaveAttribute('aria-pressed','false');await expect(page.locator('#talk-log')).toHaveText('Messages');
 await page.waitForTimeout(1300);expect(await given(page)).toEqual([]);
 await toggle.click();await expect(toggle).toHaveText('AIs can talk: on');
 const first=(await given(page))[0];expect(first.on).toBe(true);expect(first.members.map((m:any)=>[m.name,m.status])).toEqual([['Claude One','ready'],['Claude Two','ready'],['Codex One','ready']]);
 await page.evaluate(m=>{(window as any).talk.messages.push(m);},message());
 await expect(page.locator('#talk-log')).toHaveText('Messages');await page.locator('#talk-log').click();
 const card=page.locator('#talk-dialog article');await expect(card).toContainText('Claude One → Codex One');await expect(card).toContainText('1 · Waiting');await expect(card.locator('p')).toHaveText(/<b>not markup<\/b>/);
 await page.locator('#talk-stop').click();await expect(toggle).toHaveText('AIs can talk');expect((await given(page)).at(-1).on).toBe(false);
 const count=(await given(page)).length;await page.waitForTimeout(1300);expect((await given(page)).length).toBe(count);
 await page.locator('#talk-log').click();await expect(card).toContainText('Not delivered');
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
 await page.evaluate(()=>document.getElementById('close-project')!.click());await page.locator('#leave-here').click();await expect(page.locator('#workspace-name')).toContainText('No project open');
 const all=await page.evaluate(()=>(window as any).calls.map((x:any)=>x.c==='terminal_talk'?'talk:'+x.a.given.on:x.c));expect(all.lastIndexOf('talk:false')).toBeLessThan(all.lastIndexOf('close_workspace'));expect(all.lastIndexOf('talk:false')).toBeGreaterThan(all.lastIndexOf('talk:true'));
 await expect(toggle).toHaveText('AIs can talk');await expect(toggle).toBeDisabled();
});
test('a project open in another window is shown instead of opened twice',async({page})=>{
 await boot(page);await page.evaluate(()=>{(window as any).elsewhere=['wsl://archlinux/home/me/shop'];});
 await page.locator('.recent-project').first().click();await expect(page.locator('#notice')).toContainText('shop is open in another window');expect(await calls(page,'open_workspace')).toEqual([]);
 await page.evaluate(()=>{(window as any).elsewhere=[];});await page.locator('.recent-project').first().click();await expect(page.locator('#workspace-name')).toContainText('shop');
 expect((await calls(page,'announce_project')).at(-1)).toEqual({path:'wsl://archlinux/home/me/shop'});
});
test('a notification names the task, and a click on it shows that AI',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);await page.evaluate(()=>{document.hasFocus=()=>false;});
 await say(page,1,'\x1b]0;✳ Fix the login page\x07\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expect.poll(async()=>(await calls(page,'notify_user')).length).toBe(1);
 const told=(await calls(page,'notify_user'))[0];expect(told).toMatchObject({title:'Fix the login page · fixture',body:'Claude Two needs your input to continue'});
 const click=(id:number)=>page.evaluate(id=>{const w=window as any;for(const x of w.calls.filter((x:any)=>x.c==='plugin:event|listen'&&x.a.event==='tx-notice'))w.__TAURI_INTERNALS__.callbacks.get(x.a.handler)({event:'tx-notice',id:3,payload:id});},id);
 const panes=page.locator('.terminal-pane');await panes.nth(0).getByRole('button',{name:/^Expand/}).click();await expect(panes.nth(1)).toBeHidden();await click(told.id);await expect(panes.nth(1)).toBeVisible();
 // An AI that is gone changes nothing.
 await click(9999);await expect(panes.nth(1)).toBeVisible();
});
test('Windows is told when an unseen AI needs an answer, unless that is off',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.evaluate(()=>{document.hasFocus=()=>false;});
 const ask='\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n',clear='\x1b[2J\x1b[H❯ ';
 await say(page,0,ask);await expect.poll(async()=>(await calls(page,'notify_user')).length).toBe(1);expect((await calls(page,'notify_user'))[0]).toEqual({title:'fixture',body:'Claude One needs your input to continue',id:expect.any(Number)});
 // A short answer does not interrupt.
 await say(page,0,clear+'\x1b]0;\u2802 busy\x07');await expect(page.locator('.pane-status')).toHaveText('Working');await say(page,0,'\x1b]0;done\x07');await expect(page.locator('.pane-status')).toHaveText('Ready');expect((await calls(page,'notify_user')).length).toBe(1);
 await page.evaluate(()=>localStorage.setItem('ax.notify.v1','off'));await say(page,0,ask);await expect(page.locator('.pane-status')).toHaveText('Needs you');await page.waitForTimeout(300);expect((await calls(page,'notify_user')).length).toBe(1);
});
test('a window started for a project opens it even when another window has it',async({page})=>{
 await page.addInitScript(()=>{(window as any).elsewhere=['C:\\\\fixture'];});await boot(page,{startup:'C:\\\\fixture'});await expect(page.locator('#workspace-name')).toContainText('fixture');
});
test('the user is told once which terminal needs a prompt before it can read its messages',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 const id=(await calls(page,'start_terminal'))[1].id,hint=page.getByText('Codex Two has a message from Claude. Send Codex Two any prompt to pass it on.');
 const messages=(...needs:boolean[])=>page.evaluate(([id,needs])=>{const w=window as any;w.talk.messages=(needs as boolean[]).map((needsUser,i)=>({id:i+1,exchange:1,number:i+1,from:'Claude',to:'Codex Two',text:'hi',at:1798434000,state:needsUser?'waiting':'delivered',note:'',session:id,needsUser}));},[id,needs] as const);
 // The user is writing there, so TX does not type.
 await page.locator('.terminal-pane').nth(1).click();await page.keyboard.type('draft');
 await messages(true);await expect(hint).toHaveCount(1,{timeout:9000});expect((await calls(page,'terminal_write')).filter((a:any)=>a.id===id&&a.data.includes('hi'))).toEqual([]);await messages(true,true);await page.waitForTimeout(2300);await expect(hint).toHaveCount(1);
 // It worked for a moment without reading them: the same messages are not announced again.
 const shown=()=>page.evaluate(()=>(window as any).hints);await page.evaluate(()=>{const w=window as any;w.hints=0;new MutationObserver(list=>{for(const m of list)for(const n of m.addedNodes)if(n.textContent?.includes('any prompt to pass it on'))w.hints++;}).observe(document.body,{childList:true,subtree:true});for(const m of w.talk.messages)m.needsUser=false;});
 await page.waitForTimeout(1300);await page.evaluate(()=>{for(const m of (window as any).talk.messages)m.needsUser=true;});await page.waitForTimeout(1300);expect(await shown()).toBe(0);
 // Its action leads to that terminal.
 await page.locator('.terminal-pane').first().click();await page.getByRole('button',{name:'Show',exact:true}).click();await expect(page.locator(`[data-terminal="${id}"]`)).toHaveClass(/selected/);
});
test('a message is typed into an idle AI and sent once, but never into something the user began to write',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);
 for(const i of [0,1])await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 const id=(await calls(page,'start_terminal'))[1].id,written=async()=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id).map((a:any)=>a.data).join('');
 const add=(n:number,text:string)=>page.evaluate(([n,id,text])=>{(window as any).talk.messages.push({id:n,exchange:1,number:n,from:'Claude',to:'Codex Two',text,at:1798434000,state:'waiting',note:'',session:id,needsUser:true});},[n,id,text] as const);
 const state=(n:number)=>page.evaluate(n=>(window as any).talk.messages.find((m:any)=>m.id===n).state,n),entered=async()=>(await calls(page,'terminal_talk')).flatMap((a:any)=>a.given.members??[]).filter((m:any)=>m.id===id&&m.entered).length;
 await add(1,'first one');await expect.poll(()=>state(1),{timeout:6000}).toBe('delivered');
 expect(await written()).toBe('\x1b[200~[TX] first one\x1b[201~\r');
 // The Enter of TX is not one of the user, so it starts no new exchange. Nobody had to be asked.
 await page.waitForTimeout(1200);expect(await entered()).toBe(0);await expect(page.getByText('any prompt to pass it on')).toHaveCount(0);
 // The user is writing there: the message waits, TX says so, and it goes out after their own Enter.
 await page.locator('.terminal-pane').nth(1).click();await page.keyboard.type('my own');await add(2,'second one');await expect(page.getByText('any prompt to pass it on')).toHaveCount(1,{timeout:9000});
 expect(await state(2)).toBe('waiting');expect(await written()).not.toContain('second one');
 await page.keyboard.press('Enter');await expect.poll(()=>state(2),{timeout:8000}).toBe('delivered');expect((await written()).endsWith('my own\r\x1b[200~[TX] second one\x1b[201~\r')).toBe(true);await expect.poll(entered).toBe(1);
 // A question on the screen is never answered by TX.
 await say(page,1,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(page.locator('.pane-status').last()).toHaveText('Needs you');await add(3,'third one');await page.waitForTimeout(3500);expect(await state(3)).toBe('waiting');expect(await written()).not.toContain('third one');
 // The user answers it with one key, without Enter. That is no beginning of a prompt, so the message goes out once the box is back.
 await page.keyboard.press('y');await say(page,1,'\x1b[2J\x1b[H❯ ');await expect.poll(()=>state(3),{timeout:8000}).toBe('delivered');
 // One that comes up between the text and its Enter is not answered either.
 await page.waitForTimeout(2300);const enters=(await written()).split('\r').length;await add(4,'fourth one');await expect.poll(written,{timeout:8000,intervals:[20]}).toContain('fourth one');await say(page,1,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');
 await expect(page.locator('#notice')).toContainText('Press Enter there to send it');expect((await written()).split('\r').length).toBe(enters);
});
test('an unfinished prompt is never sent with a message, however it was written',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);
 const box=(text='')=>say(page,1,`\x1b[?2004h\x1b[2J\x1b[H› ${text}`);await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');await box();await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await page.locator('.terminal-pane').nth(1).click();
 const id=(await calls(page,'start_terminal'))[1].id,written=async()=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id).map((a:any)=>a.data).join('');
 await page.evaluate(id=>{(window as any).talk.messages.push({id:1,exchange:1,number:1,from:'Claude',to:'Codex Two',text:'from a teammate',at:1798434000,state:'waiting',note:'',session:id,needsUser:true});(window as any).talk.messages[0].needsUser=false;},id);
 const offer=(on:boolean)=>page.evaluate(on=>{(window as any).talk.messages[0].needsUser=on;},on),held=async()=>{await offer(true);await page.waitForTimeout(3400);expect(await written()).not.toContain('teammate');await offer(false);};
 // A new line with Shift+Enter, also in an empty box.
 await page.keyboard.press('Shift+Enter');expect(await written()).toBe('\x1b\r');await held();await page.keyboard.press('Enter');
 // A backslash and Enter is a new line too.
 await page.keyboard.type('one\\');await page.keyboard.press('Enter');await held();await page.keyboard.press('Enter');
 // Enter picked a file name, so the text is still in the box.
 await page.keyboard.type('fix @a');await page.keyboard.press('Enter');await box('fix @a.ts ');await held();
 // Sent. A faint suggestion is no text of the user.
 await page.keyboard.press('Enter');await box('\x1b[2mAsk Codex to do anything\x1b[0m');await offer(true);await expect.poll(written,{timeout:8000}).toContain('from a teammate\x1b[201~\r');
});
test('switching the AIs off, or a screen TX does not know, leaves a typed message without its Enter',async({page})=>{
 const box='\x1b[?2004h\x1b[2J\x1b[H❯ ',strange='\x1b[2J\x1b[HSomething new\r\n';
 for(const end of ['off','strange']){
  await opened(page,{accounts:2});await page.keyboard.press('F10');await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(2);for(const i of [0,1])await say(page,i,box);await expect(page.locator('.pane-status').last()).toHaveText('Ready');
  await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await page.waitForTimeout(2200);
  const id=(await calls(page,'start_terminal'))[1].id;await page.evaluate(id=>{(window as any).talk.messages=[{id:1,exchange:1,number:1,from:'Claude One',to:'Claude Two',text:'hello there',at:1798434000,state:'waiting',note:'',session:id,needsUser:true}];},id);
  const written=async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');await expect.poll(written,{timeout:8000,intervals:[20]}).toContain('hello there');
  if(end==='off')await page.locator('#talk-toggle').click();else await say(page,1,strange);await page.waitForTimeout(3600);expect(await written()).not.toContain('\r');
 }
});
test('switching off or leaving stops a typed message at once, also when the answer of the backend is late',async({page})=>{
 const box='\x1b[?2004h\x1b[2J\x1b[H❯ ';
 for(const end of ['off','leave']){
  await opened(page,{accounts:2});await page.keyboard.press('F10');await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(2);for(const i of [0,1])await say(page,i,box);
  await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await page.waitForTimeout(2200);
  // Every answer about switching off takes three seconds.
  await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='terminal_talk'&&a.given.on===false)await new Promise(r=>setTimeout(r,3000));return real(c,a);};});
  const id=(await calls(page,'start_terminal'))[1].id;await page.evaluate(id=>{(window as any).talk.messages=[{id:1,exchange:1,number:1,from:'Claude One',to:'Claude Two',text:'hello there',at:1798434000,state:'waiting',note:'',session:id,needsUser:true}];},id);
  const written=async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');await expect.poll(written,{timeout:8000,intervals:[10]}).toContain('hello there');
  await page.evaluate(e=>document.getElementById(e==='off'?'talk-toggle':'close-project')!.click(),end);await page.waitForTimeout(100);const dialog=page.locator('dialog[open]');if(await dialog.count())await dialog.getByRole('button',{name:/stop|close/i}).first().click();
  await page.waitForTimeout(2600);expect(await written(),end).not.toContain('\r');
 }
});
test('the switch stays on for every project, and another window can turn it off here too',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');const toggle=page.locator('#talk-toggle'),kept=()=>page.evaluate(()=>localStorage.getItem('ax.talk.always'));
 await toggle.click();await expect(toggle).toHaveText('AIs can talk: on');expect(await kept()).toBe('on');
 // What the browser tells a window when another one changed the setting.
 const other=(value:string|null)=>page.evaluate(v=>{if(v)localStorage.setItem('ax.talk.always',v);else localStorage.removeItem('ax.talk.always');dispatchEvent(new StorageEvent('storage',{key:'ax.talk.always',newValue:v}));},value);
 await other(null);await expect(toggle).toHaveText('AIs can talk');expect((await given(page)).at(-1).on).toBe(false);expect(await kept()).toBeNull();
 await other('on');await expect(toggle).toHaveText('AIs can talk: on');
 // Also without the event, within a second.
 await page.evaluate(()=>localStorage.removeItem('ax.talk.always'));await expect(toggle).toHaveText('AIs can talk',{timeout:4000});expect((await given(page)).at(-1).on).toBe(false);
});
test('the switch is still on after TX starts again and the workspace is restored',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('ax.talk.always','on'));
 await boot(page,{accounts:1,recovery:JSON.stringify({version:1,root:'C:\\fixture',active:'file:a.ts',tabs:[{path:'a.ts',baseline:'',text:'',dirty:false}]})});
 await page.locator('#restore-yes').click();await expect(page.locator('#workspace-name')).toContainText('fixture');
 await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');expect((await given(page))[0].on).toBe(true);
});
test('a failure while TX starts does not forget that the switch was on',async({page})=>{
 await page.addInitScript(()=>{localStorage.setItem('ax.talk.always','on');(window as any).failTalk=true;});
 await opened(page,{accounts:1});await expect.poll(async()=>(await given(page)).length).toBeGreaterThan(0);await page.waitForTimeout(500);
 await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk');expect(await page.evaluate(()=>localStorage.getItem('ax.talk.always'))).toBe('on');
});
test('the first AI leads until the user chooses another one or none',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(3);await expect(page.locator('.ai-lead')).toHaveCount(0);
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id),lead=async()=>(await given(page)).at(-1).lead??null;await expect.poll(lead).toBe(ids[0]);await expect(page.locator(`.ai-row[data-ai="${ids[0]}"]`)).toContainText('Lead');
 const choose=async()=>{await page.locator('.terminal-pane').nth(1).locator('.xterm-screen').click({button:'right'});await page.getByRole('menuitemradio',{name:'Let this AI lead the others'}).click();};
 await choose();await expect.poll(lead).toBe(ids[1]);await expect(page.locator('.ai-lead')).toHaveCount(1);
 await choose();await expect.poll(lead).toBeNull();await expect(page.locator('.ai-lead')).toHaveCount(0);await page.waitForTimeout(1500);expect(await lead()).toBeNull();
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('lead the others');await page.keyboard.press('Enter');await expect(page.locator('.ai-lead')).toHaveCount(1);
});
test('of two terminals with one account, the chosen one leads',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(3);await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('New terminal: Claude One');await page.keyboard.press('Enter');await expect(page.locator('.terminal-pane')).toHaveCount(4);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(4);
 const all=await calls(page,'start_terminal'),lead=async()=>(await given(page)).at(-1).lead??null;expect(all[3].accountId).toBe(all[0].accountId);await expect.poll(lead).toBe(all[0].id);
 await page.locator('.terminal-pane').nth(3).locator('.xterm-screen').click({button:'right'});await page.getByRole('menuitemradio',{name:'Let this AI lead the others'}).click();
 await expect.poll(lead).toBe(all[3].id);await page.waitForTimeout(1500);expect(await lead()).toBe(all[3].id);await expect(page.locator(`.ai-row[data-ai="${all[3].id}"] .ai-lead`)).toHaveCount(1);await expect(page.locator('.ai-lead')).toHaveCount(1);
});
/** Grok folds a long text into its box. Here it also swallows the first Enters, as seen in TX 1.11.0. */
async function folding(page:Page,swallow:number,/** The rest of the text comes this much later, and an Enter before it is lost. */slow=0){
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(2);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);
 const line='─'.repeat(40),box=(text:string)=>`\x1b[?2004h\x1b[2J\x1b[H ┌${line}┐\r\n │ > ${text}\r\n └── Grok 4.7 (high) · always-approve ─┘\r\n`;for(const i of [0,1])await say(page,i,box(''));await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 const id=(await calls(page,'start_terminal'))[1].id;
 await page.evaluate(([id,empty,part,full,swallow,slow])=>{const w=window as any,t=w.__TAURI_INTERNALS__,real=t.invoke.bind(t);let left=swallow as number,whole=!slow;const show=(x:string)=>setTimeout(()=>w.terms[id as number].output.onmessage(new TextEncoder().encode(x).buffer),30);
  t.invoke=async(c:string,a:any)=>{const r=await real(c,a);if(c==='terminal_write'&&a.id===id){if(a.data.includes('\x1b[200~')){if(slow){show(part as string);setTimeout(()=>{whole=true;show(full as string);},slow as number);}else show(full as string);}else if(a.data==='\r'&&whole&&left--<=0)show(empty as string);}return r;};},[id,box(''),box('[Pasted: 17 lines]'),box('[Pasted: 17 lines][Pasted: 5 lines]'),swallow,slow] as const);
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await page.waitForTimeout(2200);
 await page.evaluate(([id,text])=>{(window as any).talk.messages=[{id:1,exchange:1,number:1,from:'Claude One',to:'Claude Two',text,at:1798434000,state:'waiting',note:'',session:id,needsUser:true}];},[id,slow?'a long line of a real task\n'.repeat(130):'a long task\nwith many lines'] as const);
 const enters=async()=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id&&a.data==='\r').length;await expect.poll(enters,{timeout:14000}).toBeGreaterThan(0);return{enters,id};
}
test('a text folded by Grok whose Enter got lost is sent with one more Enter',async({page})=>{
 const {enters}=await folding(page,1);await expect.poll(enters,{timeout:6000}).toBe(2);await page.waitForTimeout(2500);expect(await enters()).toBe(2);await expect(page.locator('#notice')).not.toContainText('Press Enter there');
});
test('a message that went out gets no second Enter',async({page})=>{const {enters}=await folding(page,0);await page.waitForTimeout(3500);expect(await enters()).toBe(1);});
test('a text that stays in the box is said, not called sent',async({page})=>{const {enters}=await folding(page,99);await expect(page.locator('#notice')).toContainText('Press Enter there to send it',{timeout:8000});expect(await enters()).toBeLessThanOrEqual(3);});
test('no second Enter once the user types there or a question comes up',async({page})=>{
 const {enters}=await folding(page,99);await say(page,1,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await page.waitForTimeout(3500);expect(await enters()).toBe(1);
});
test('a long text that Grok takes in piece by piece gets its Enter after the last piece',async({page})=>{
 const {enters}=await folding(page,0,900);await page.waitForTimeout(2500);expect(await enters()).toBe(1);expect(await page.evaluate(()=>{const t=Object.values((window as any).terms)[1] as any;return !!t;})).toBe(true);await expect(page.locator('#notice')).not.toContainText('Press Enter there');
});

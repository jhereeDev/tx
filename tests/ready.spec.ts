import {test,expect} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
import {account} from './actions';
const status=(page:any,index:number)=>page.locator('.terminal-pane').nth(index).locator('.pane-status');
const end=(page:any,index:number,code=0)=>page.evaluate(({index,code}:any)=>{const w=window as any;(Object.values(w.terms)[index] as any).lifecycle.onmessage({kind:'closed',exit_code:code});},{index,code});
const add=async(page:any)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Add an AI account');await page.keyboard.press('Enter');return page.getByRole('dialog',{name:'Add AI account'});};

test('adding an account needs only the AI and a name, asks first and signs in',async({page})=>{
 await opened(page,{accounts:0});const dialog=await add(page);
 // A new person never starts with an AI that does not ask.
 await expect(dialog.getByLabel('Work without asking for permission')).not.toBeChecked();
 // The first Claude is the login already here.
 await expect(dialog.getByRole('radio',{name:/Claude/})).toBeChecked();await expect(dialog.getByRole('radio',{name:/Use my existing login/})).toBeChecked();
 await expect(dialog.getByLabel('Account name',{exact:true})).toHaveValue('Claude');await expect(dialog.getByLabel('Account ID',{exact:true})).toBeHidden();
 await dialog.getByRole('button',{name:'Add account'}).click();await expect(dialog).toHaveCount(0);
 const second=await add(page);
 // The next one is another account, already named, with its own sign-in.
 await expect(second.getByLabel('Account name',{exact:true})).toHaveValue('Claude 2');await expect(second.getByRole('radio',{name:/New sign-in/})).toBeChecked();await expect(second.getByRole('radio',{name:/Use my existing login/})).toBeDisabled();
 await second.getByLabel('Account name',{exact:true}).fill('Work Claude!');await second.getByRole('button',{name:'Save and sign in'}).click();
 await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(1);
 const saved=(await calls(page,'agent_accounts_save')).map((a:any)=>a.account);
 expect(saved.map((a:any)=>[a.id,a.name,a.provider,a.authMode,a.runtime,a.permissions])).toEqual([['claude','Claude','claude','cli-current','native','normal'],['work-claude','Work Claude!','claude','cli-isolated','native','normal']]);
 expect((await calls(page,'start_terminal'))[0]).toMatchObject({accountId:'work-claude',login:true});
 // A finished sign-in opens the account itself.
 await end(page,0);await expect.poll(async()=>(await calls(page,'start_terminal')).map((s:any)=>[s.accountId,!!s.login])).toEqual([['work-claude',true],['work-claude',false]]);
 await expect(page.locator('.terminal-pane')).toHaveCount(1);await expect(page.locator('.pane-bypass')).toHaveCount(0);await expect(page.getByText('Work Claude! is signed in.')).toBeVisible();
});
test('a new account works without asking only when it is chosen, or when another account already does',async({page})=>{
 await opened(page,{accounts:0});const box=(d:any)=>d.getByLabel('Work without asking for permission');
 const first=await add(page);await expect(box(first)).not.toBeChecked();await box(first).check();await first.getByRole('button',{name:'Add account'}).click();await expect(first).toHaveCount(0);
 const second=await add(page);await expect(box(second)).toBeChecked();await box(second).uncheck();await second.getByRole('button',{name:'Add without signing in'}).click();await expect(second).toHaveCount(0);
 expect((await calls(page,'agent_accounts_save')).map((a:any)=>a.account.permissions)).toEqual(['bypass','normal']);
});
test('a failed sign-in stays open, and a new account joins the chosen launch list',async({page})=>{
 await opened(page);await page.evaluate(()=>localStorage.setItem('ax.launch.v1','["account:c1"]'));
 const dialog=await add(page);await dialog.getByRole('radio',{name:/Codex/}).check();await expect(dialog.getByLabel('Account name',{exact:true})).toHaveValue('Codex');
 await dialog.getByRole('button',{name:'Save and sign in'}).click();
 await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(1);await end(page,0,1);
 await expect(status(page,0)).toHaveText('Stopped');expect((await calls(page,'start_terminal')).length).toBe(1);
 expect((await calls(page,'agent_accounts_save'))[0].account.permissions).toBe('normal');
 expect(await page.evaluate(()=>localStorage.getItem('ax.launch.v1'))).toBe('["account:c1","account:codex"]');
});
test('a project reopens its terminals in the same conversations',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);await expect(status(page,1)).toHaveText('Ready');
 const first=await calls(page,'start_terminal');expect(first.map((s:any)=>s.resume)).toEqual([null,null]);
 // Only the first one was used.
 await page.locator('.terminal-pane').first().locator('.xterm-helper-textarea').focus();await page.keyboard.type('hello');await page.keyboard.press('Enter');
 await expect.poll(()=>page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('ax.session.v1:')).map(([,v])=>JSON.parse(v as string).terminals.map((t:any)=>t.used)))).toEqual([[true,false]]);
 await page.reload();await page.locator('#welcome-open').click();await expect(page.locator('.terminal-pane')).toHaveCount(2);
 await expect.poll(async()=>(await calls(page,'start_terminal')).map((s:any)=>[s.accountId,s.resume])).toEqual([['c1',first[0].id],['c2',null]]);
 await expect(page.locator('#terminal')).toHaveAttribute('data-split','columns');await expect(page.locator('#maximize-terminals')).toHaveAttribute('aria-pressed','true');await expect(page.getByText('2 terminals reopened where you left off.')).toBeVisible();
});
test('a conversation that cannot be reopened is kept for the next try',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(status(page,0)).toHaveText('Ready');
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('x');await page.keyboard.press('Enter');const id=(await calls(page,'start_terminal'))[0].id;
 await page.addInitScript(()=>{(window as any).failResume=true;});await page.reload();await page.locator('#welcome-open').click();
 await expect(page.locator('#notice')).toContainText('already open in another');await expect(status(page,0)).toHaveText('Stopped');
 await page.evaluate(()=>{(window as any).failResume=false;});await page.locator('.pane-reopen').click();await expect(status(page,0)).toHaveText('Ready');
 expect((await calls(page,'start_terminal')).map((s:any)=>s.resume)).toEqual([id,id]);await expect(page.locator('.terminal-pane')).toHaveCount(1);
});
test('an AI that exited reopens in its conversation, and reopening can be turned off',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(status(page,0)).toHaveText('Ready');await expect(page.locator('.pane-reopen')).toBeHidden();
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('x');await page.keyboard.press('Enter');await end(page,0);
 await page.locator('.pane-reopen').click();await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);const starts=await calls(page,'start_terminal');expect(starts[1].resume).toBe(starts[0].id);
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Reopen terminals with');await page.keyboard.press('Enter');
 await page.reload();await page.locator('#welcome-open').click();await expect(page.locator('#workspace-name')).toContainText('fixture');await page.waitForTimeout(300);expect(await calls(page,'start_terminal')).toEqual([]);
});
test('closing a project keeps its terminals for next time; closing a terminal forgets it',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);await expect(status(page,1)).toHaveText('Ready');
 await page.getByRole('button',{name:'Close Claude Two'}).click();await page.getByRole('dialog').getByRole('button',{name:'Continue'}).click();await expect(page.locator('.terminal-pane')).toHaveCount(1);
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Close project');await page.keyboard.press('Enter');await page.locator('#leave-here').click();await expect(page.locator('#workspace-name')).toContainText('No project open');
 await page.locator('#welcome-open').click();await expect.poll(async()=>(await calls(page,'start_terminal')).map((s:any)=>s.accountId)).toEqual(['c1','c2','c1']);
});
test('F4 opens Lazygit once, over the other terminals, and closes with it',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(status(page,1)).toHaveText('Ready');
 await page.keyboard.press('F4');await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);await expect(page.locator('.terminal-pane:visible .pane-label')).toHaveText('Lazygit');
 await page.keyboard.press('F4');expect((await calls(page,'start_terminal')).filter((s:any)=>s.profile==='lazygit').length).toBe(1);
 await end(page,2);await expect(page.locator('.terminal-pane:visible')).toHaveCount(2);
 expect(await page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('ax.session')).flatMap(([,v])=>JSON.parse(v as string).terminals.map((t:any)=>t.profile)))).toEqual(['account:c1','account:c2']);
});
test('Codex conversation ids come from its title, also after it starts a new one',async({page})=>{
 await opened(page,{accounts:3});await page.evaluate(()=>localStorage.setItem('ax.launch.v1','["account:x1"]'));await page.keyboard.press('F10');await expect(status(page,0)).toHaveText('Ready');
 const title=(text:string)=>page.evaluate(text=>{const w=window as any;(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode(`\x1b]0;${text}\x07`).buffer);},text);
 await title('⠋ | fixture | 01a2bb0c-dd2c-70c1-83f7-60d2e...');await expect(status(page,0)).toHaveText('Working');
 const hints=async()=>[...new Set((await calls(page,'terminal_tools_state')).map((a:any)=>a.hint).filter(Boolean))];
 await expect.poll(hints).toEqual(['01a2bb0c-dd2c-70c1-83f7-60d2e']);
 await title('fixture | 01a2bb0d-dd2c-70c1-83f7-60d2e...');await expect.poll(hints).toEqual(['01a2bb0c-dd2c-70c1-83f7-60d2e','01a2bb0d-dd2c-70c1-83f7-60d2e']);
 await expect(status(page,0)).toHaveText('Ready');
});
test('saved terminals that do not fit or have no account yet are kept until forgotten',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(3);await expect(status(page,2)).toHaveText('Ready');
 const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('ax.session')).flatMap(([,v])=>JSON.parse(v as string).terminals.map((t:any)=>t.profile)));
 // One account is not available, and there is room for only one terminal.
 await page.addInitScript(()=>{const w=window as any,s=JSON.stringify({version:1,terminal:{scrollback:3000,maxSessions:1,profiles:[]},language:{enabled:false,command:'tsc',args:[]}});w.settings=s;});
 await page.reload();await page.locator('#welcome-open').click();await expect(page.getByText(/Not reopened: Claude Two, because the terminal limit/)).toBeVisible();await expect(page.locator('.terminal-pane')).toHaveCount(1);
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('x');await page.keyboard.press('Enter');expect((await saved()).sort()).toEqual(['account:c1','account:c2','account:x1']);
 await page.getByRole('button',{name:'Forget'}).click();expect(await saved()).toEqual(['account:c1']);
});
test('a sign-in that ends before its start is confirmed still opens the account',async({page})=>{
 await opened(page,{accounts:1});await page.evaluate(()=>{const w=window as any;w.instantLogin=true;});await page.locator('#agents-open').click();await account(page,'Claude One','Sign in');
 await expect.poll(async()=>(await calls(page,'start_terminal')).map((s:any)=>!!s.login)).toEqual([true,false]);await expect(page.locator('.terminal-pane')).toHaveCount(1);
});
test('a conversation open elsewhere is reported once',async({page})=>{
 await opened(page,{accounts:3});await page.evaluate(()=>{(window as any).conflict=true;localStorage.setItem('ax.launch.v1','["account:x1"]');});await page.keyboard.press('F10');await expect(status(page,0)).toHaveText('Ready');
 for(const n of ['c','d'])await page.evaluate(n=>{const w=window as any;(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode(`\x1b]0;01a2bb0${n}-dd2c-70c1-83f7-60d2e...\x07`).buffer);},n);
 await expect(page.getByText(/also open in another terminal/)).toHaveCount(1);
});
test('the list of AIs shows the task from the title, never the id of a conversation',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(3);const row=(name:string)=>page.locator('.ai-row',{hasText:name}).locator('small');
 await say(page,0,'\x1b]0;✳ Fix the cart total\x07');await expect(row('Claude One')).toHaveText('Fix the cart total');
 await say(page,2,'\x1b]0;project | 6970828c-8a93-4ad6-8b71-b36434b7...\x07');await page.waitForTimeout(800);await expect(row('Codex One')).toHaveText('Ready');
});

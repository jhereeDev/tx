import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const toggle=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Recording mode');await page.keyboard.press('Enter');};
/** Text elements of the page, outside terminals, that show one of these words in a visible colour. */
const shown=(page:Page,words:string[])=>page.evaluate(words=>{const out:string[]=[],walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);for(let n=walk.nextNode();n;n=walk.nextNode()){const e=n.parentElement!;if(!words.some(w=>n.textContent!.includes(w))||e.closest('.xterm,script,style,dialog:not([open]),option')||!e.checkVisibility({visibilityProperty:true}))continue;if(!e.getClientRects().length||e.classList.contains('sr-only'))continue;const c=getComputedStyle(e).color;if(!/, 0\)$/.test(c)&&c!=='transparent')out.push(`${e.tagName}.${e.className}#${e.id}: ${n.textContent}`);}return out;},words);
test('names of projects and accounts are covered in the main window, also in tooltips and Windows',async({page})=>{
 await opened(page,{recent:['wsl://archlinux/home/me/shop']});await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');const words=['fixture','Claude One','Codex Two','shop','main','Claude Two','Codex One'];
 expect((await shown(page,words)).length).toBeGreaterThan(5);await toggle(page);await expect(page.locator('#recording')).toBeVisible();await expect.poll(()=>shown(page,words)).toEqual([]);
 await page.locator('#workspace-name').hover();expect(await page.locator('#workspace-name').getAttribute('title')).toBeNull();
 // A message that arrives later is covered too, and Windows shows none.
 await page.evaluate(()=>{document.hasFocus=()=>false;});await say(page,0,'\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n');await expect(page.locator('.toast')).toHaveCount(1);expect(await shown(page,words)).toEqual([]);expect(await calls(page,'notify_user')).toEqual([]);
 await page.locator('#recording').click();await expect(page.locator('#recording')).toBeHidden();expect((await shown(page,words)).length).toBeGreaterThan(5);
});
test('it stays on after a restart, from the first moment',async({page})=>{
 await opened(page);await toggle(page);await page.reload();await expect(page.locator('body')).toHaveAttribute('data-recording','');await expect(page.locator('#recording')).toBeVisible();expect(await shown(page,['shop'])).toEqual([]);
});
test('the Agents pane and the tooltips of a split are covered too',async({page})=>{
 await opened(page);await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');await toggle(page);await page.locator('.pane-focus').first().hover();await expect(page.locator('.pane-focus').first()).not.toHaveAttribute('title',/.+/);
 await page.locator('#agents-open').click();await expect(page.locator('.agents-account-name').first()).toBeVisible();expect(await shown(page,['fixture','Claude One','Claude Two','Codex One','Codex Two'])).toEqual([]);
});
test('the chat pane and the open profile menu are covered too',async({page})=>{
 await opened(page);await toggle(page);const words=['fixture','Claude One','Claude Two','Codex One','Codex Two'];await page.locator('#profile-menu').click();await expect(page.locator('.ax-menu.names')).toBeVisible();expect(await shown(page,words)).toEqual([]);await page.keyboard.press('Escape');
 await page.locator('#agents-open').click();await page.locator('.agents-account .icon-button').first().click();await page.locator('.ax-menu:visible').getByText('Chat with fallback',{exact:true}).click();await expect(page.locator('.ax-chat')).toBeVisible();await page.waitForTimeout(400);expect(await shown(page,words)).toEqual([]);
});
test('names that appear later in the panes are covered as well',async({page})=>{
 await opened(page);await toggle(page);await page.locator('#agents-open').click();await page.locator('.agents-account .icon-button').first().click();await page.locator('.ax-menu:visible').getByText('Chat with fallback',{exact:true}).click();
 // As the chat writes them while an account works, answers or asks about charges.
 await page.evaluate(()=>{const chat=document.querySelector('.ax-chat')!;chat.querySelector('.chat-status')!.textContent='Working with Claude One…';const row=document.createElement('article'),who=document.createElement('strong');who.textContent='Claude One';row.append(who);chat.querySelector('.chat-log')!.append(row);const note=document.createElement('div'),text=document.createElement('p');note.className='chat-note';text.textContent='Claude One → Codex One';note.append(text);chat.querySelector('.chat-log')!.append(note);const pay=chat.querySelector<HTMLElement>('[data-pay-chat]')!;pay.hidden=false;pay.textContent='Allow charges for Claude One';});
 expect(await shown(page,['Claude One','Codex One'])).toEqual([]);
});

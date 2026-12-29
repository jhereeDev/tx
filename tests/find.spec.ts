import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
/** Its terminal takes output only once it has started. */
const launched=async(page:Page)=>{await page.keyboard.press('F10');await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(1);};
test('find in terminal walks through matches and never types into the program',async({page})=>{
 await opened(page,{accounts:1});await launched(page);await say(page,0,'first apple\r\nsecond pear\r\nthird apple\r\n❯ ');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.press('Control+f');const field=page.getByRole('textbox',{name:'Find in terminal'});await expect(field).toBeFocused();
 const row=()=>page.evaluate(()=>{const s=document.querySelector('.xterm-selection div');if(!s)return -1;return Math.round(s.getBoundingClientRect().top);});
 await field.fill('apple');await expect.poll(row).toBeGreaterThan(0);const last=await row();await page.keyboard.press('Enter');await expect.poll(row).toBeLessThan(last);await page.keyboard.press('Shift+Enter');await expect.poll(row).toBe(last);
 await field.fill('plum');await expect(page.locator('.terminal-find [role=status]')).toHaveText('Not found');
 // A paste goes into the field.
 await field.fill('');await field.evaluate(e=>{const d=new DataTransfer();d.setData('text/plain','pear');e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));});
 await page.keyboard.press('Escape');await expect(field).toHaveCount(0);await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
 expect((await calls(page,'terminal_write')).map((a:any)=>a.data).join('')).toBe('');
});

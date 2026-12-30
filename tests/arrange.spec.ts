import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
async function ready(page:Page,accounts=4){await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(Array(accounts).fill('Ready'));}
const rows=(page:Page)=>page.locator('.ai-row strong').allTextContents();
/** Panes as the user sees them, not as they are in the document. */
const panes=(page:Page)=>page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('.terminal-pane')].filter(e=>e.offsetWidth).map(e=>({r:e.getBoundingClientRect(),n:e.querySelector('.pane-label')!.textContent!})).sort((a,b)=>Math.round(a.r.top-b.r.top)||a.r.left-b.r.left).map(x=>x.n));
async function drag(page:Page,from:any,to:any,part=.5,drop=true){const a=(await from.boundingBox())!,b=(await to.boundingBox())!;await page.mouse.move(a.x+40,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height*part,{steps:6});if(drop)await page.mouse.up();}
test('the logo already says TX, so the name is not written next to it',async({page})=>{
 await opened(page,{accounts:2});await expect(page.locator('.app-name')).toHaveText('');await expect(page.locator('.app-name img')).toHaveAttribute('alt','TX');
});
test('dragging in the AI list arranges list and panes, and does not open the dragged AI',async({page})=>{
 await ready(page);const [a,b,c,d]=await rows(page),row=page.locator('.ai-row'),active=await page.locator('.ai-row[aria-current] strong').textContent();
 await drag(page,row.nth(0),row.nth(2),.8,false);await expect(row.nth(2)).toHaveAttribute('data-drop','after');await page.waitForTimeout(1500);await page.mouse.up();
 await expect.poll(()=>rows(page)).toEqual([b,c,a,d]);expect(await panes(page)).toEqual([b,c,a,d]);await expect(page.locator('.ai-row[aria-current] strong')).toHaveText(active!);
 await drag(page,row.nth(3),row.nth(0),.2);await expect.poll(()=>rows(page)).toEqual([d,b,c,a]);
 await row.nth(0).click();await expect(page.locator('.ai-row[aria-current] strong')).toHaveText(d);
 await row.nth(0).focus();await page.keyboard.press('Alt+ArrowDown');await expect.poll(()=>rows(page)).toEqual([b,d,c,a]);await expect(row.nth(1)).toBeFocused();
});
test('a pane dragged onto another trades places, keeps the focus and starts nothing again',async({page})=>{
 await ready(page);const [a,b,c,d]=await panes(page),title=(n:string)=>page.locator('.terminal-pane',{hasText:n}).locator('.terminal-pane-title');
 await page.locator('.terminal-pane',{hasText:a}).locator('.xterm-helper-textarea').focus();
 await drag(page,title(a),page.locator('.terminal-pane',{hasText:d}));
 await expect.poll(()=>panes(page)).toEqual([d,b,c,a]);expect(await rows(page)).toEqual([d,b,c,a]);await expect(page.locator('.terminal-pane',{hasText:a}).locator('.xterm-helper-textarea')).toBeFocused();
 expect(await calls(page,'start_terminal')).toHaveLength(4);expect(await calls(page,'stop_terminal')).toHaveLength(0);
 const saved=await page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('ax.session.v1:')).map(([,v])=>JSON.parse(v as string).terminals.map((t:any)=>t.source))[0]),ids=(await calls(page,'start_terminal')).map((x:any)=>x.id);
 expect(saved).toEqual([ids[3],ids[1],ids[2],ids[0]]);
});
test('Escape and a drop outside change nothing, and Escape does not reach the AI',async({page})=>{
 await ready(page);const before=await panes(page),title=page.locator('.terminal-pane-title').first(),last=page.locator('.terminal-pane').last();
 await page.locator('.xterm-helper-textarea').first().focus();const typed=(await calls(page,'terminal_write')).length;
 await drag(page,title,last,.5,false);await expect(last).toHaveAttribute('data-drop','swap');await page.keyboard.press('Escape');await expect(page.locator('[data-drop],[data-dragging]')).toHaveCount(0);await page.mouse.up();
 expect(await panes(page)).toEqual(before);expect(await calls(page,'terminal_write')).toHaveLength(typed);
 await drag(page,title,page.locator('.statusbar'));expect(await panes(page)).toEqual(before);await expect(page.locator('body')).not.toHaveAttribute('data-arranging');
});

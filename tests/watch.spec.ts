import {expect,test,type Page} from '@playwright/test';
import {action} from './actions';
import {calls,opened,say} from './shell-fixture';
import {columns,latest,spread} from '../src/watch';
const card=(page:Page,name:string)=>page.locator('.watch-card').filter({hasText:name});
async function eight(page:Page){await opened(page,{accounts:8});await page.keyboard.press('F10');await expect(page.locator('.watch-card')).toHaveCount(8,{timeout:15000});await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(8);}
test('no place stays empty, whatever the number',()=>{
 for(let n=1;n<=16;n++)for(let c=1;c<=5;c++){const s=spread(n,c),spans=Array.from({length:n},(_,i)=>s.span(i));expect(spans.reduce((a,b)=>a+b,0),`${n} in ${c}`).toBe(s.rows*s.tracks);expect(spans.every(Number.isInteger)).toBe(true);}
 expect(columns(8,1600,850)).toBe(3);expect(columns(1,1600,850)).toBe(1);expect(columns(8,360,700)).toBeLessThanOrEqual(2);
});
test('a card shows the work, not the frame of the CLI',()=>{
 expect(latest('⏺ Fixing the coupon rounding in cart.ts.\n✻ Thinking… (12s · esc to interrupt)\n╭──────╮\n│ > hello │\n╰──────╯\n ? for shortcuts')).toEqual(['Fixing the coupon rounding in cart.ts.']);
 expect(latest('Do you want to proceed?\n❯ 1. Yes\n  2. No').join(' ')).toMatch(/proceed\?.*1\. Yes.*2\. No/);
});
test('eight AIs fit on one screen as cards, and one that needs the user stands out',async({page})=>{
 await eight(page);await expect(page.locator('#terminal')).toHaveAttribute('data-split','watch');await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
 await say(page,0,'\x1b]0;✳ Fix the coupon rounding\x07\x1b[?2004h\x1b[2J\x1b[H⏺ The rounding happens twice, I am moving it to one place.\r\n\r\n✻ Thinking… (12s · esc to interrupt)\r\n');
 await say(page,2,'\x1b[2J\x1b[HDo you want to run npm test?\r\n❯ 1. Yes\r\n  2. No\r\n');
 await expect(card(page,'Claude One')).toContainText('Fix the coupon rounding');await expect(card(page,'Claude One')).toContainText('The rounding happens twice');await expect(card(page,'Claude One')).not.toContainText('esc to interrupt');
 await expect(card(page,'Codex One')).toHaveAttribute('data-status','waiting');await expect(card(page,'Codex One')).toContainText('Do you want to run npm test?');await expect(page.locator('.watch>header')).toContainText('1 needs you');
 const cut=await page.evaluate(()=>{const area=document.querySelector('.watch-cards')!,a=area.getBoundingClientRect();return{scroll:area.scrollHeight-area.clientHeight,out:[...document.querySelectorAll('.watch-card')].filter(c=>{const r=c.getBoundingClientRect();return r.width<200||r.height<110||r.bottom>a.bottom+1||r.right>a.right+1;}).length};});expect(cut).toEqual({scroll:0,out:0});
 await page.screenshot({path:'test-results/watch-all.png'});
});
test('a click opens one AI large and keeps the others in sight; its terminal gets the keys',async({page})=>{
 await eight(page);const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);await card(page,'Codex Two').click();await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);await expect(page.locator('.terminal-pane:visible .pane-label')).toHaveText('Codex Two');await expect(page.locator('.watch-card:visible')).toHaveCount(8);
 await page.waitForTimeout(300);await page.keyboard.type('hi');await expect.poll(async()=>(await calls(page,'terminal_write')).filter((w:any)=>w.data.includes('h')).map((w:any)=>w.id)).toEqual([ids[3]]);
 const place=await page.evaluate(()=>{const a=document.querySelector('.watch-cards')!;return a.scrollHeight-a.clientHeight;});expect(place).toBe(0);await page.screenshot({path:'test-results/watch-big.png'});
 await card(page,'Claude Two').click();await expect(page.locator('.terminal-pane:visible .pane-label')).toHaveText('Claude Two');
 await page.locator('.watch-back').click();await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);await page.keyboard.press('F6');await expect(page.locator('.terminal-pane:visible .pane-label')).toHaveText('Claude Two');await page.keyboard.press('F6');await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
 await page.locator('#ai-list .ai-row').filter({hasText:'Claude One'}).click();await expect(page.locator('.terminal-pane:visible .pane-label')).toHaveText('Claude One');
});
test('a terminal that is only a card keeps its size, so its CLI does not redraw',async({page})=>{
 await eight(page);await page.waitForTimeout(500);const before=(await calls(page,'terminal_resize')).length;await page.setViewportSize({width:1200,height:760});await page.waitForTimeout(500);expect((await calls(page,'terminal_resize')).length).toBe(before);
});
test('the picker changes the view and says which one is on; the grid has no hole',async({page})=>{
 await eight(page);const pick=(name:string)=>page.locator('#layout-picker').getByRole('button',{name,exact:true});await expect(pick('Watch all')).toHaveAttribute('aria-pressed','true');
 await pick('Grid').click();await expect(page.locator('.terminal-pane:visible')).toHaveCount(8);await expect(page.locator('.watch')).toBeHidden();await expect(pick('Grid')).toHaveAttribute('aria-pressed','true');
 const right=await page.evaluate(()=>{const host=document.querySelector('#terminal')!.getBoundingClientRect(),last=[...document.querySelectorAll('.terminal-pane')].at(-1)!.getBoundingClientRect();return Math.abs(host.right-last.right);});expect(right).toBeLessThan(8);await page.screenshot({path:'test-results/watch-grid.png'});
 await pick('One').click();await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);await action(page,'watch-terminal');await expect(page.locator('.watch-card:visible')).toHaveCount(8);
});
test('text of an AI is only text on its card, and a closed AI leaves',async({page})=>{
 await eight(page);await say(page,0,'\x1b]0;<img src=x onerror=alert(1)>\x07\x1b[2J\x1b[H⏺ <b>bold</b> claim\r\n');await expect(card(page,'Claude One')).toContainText('<b>bold</b> claim');expect(await page.locator('.watch img, .watch-now b').count()).toBe(0);
 await card(page,'Claude Two').click();await page.locator('.terminal-pane:visible .pane-close').click();await page.getByRole('button',{name:'Continue'}).click();await expect(page.locator('.watch-card')).toHaveCount(7);await expect(page.locator('.terminal-pane:visible')).toHaveCount(0);
});
test('a narrow window keeps every AI reachable',async({page})=>{
 await eight(page);await page.setViewportSize({width:620,height:800});await expect(card(page,'Grok Three')).toBeAttached();await card(page,'Claude One').click();await expect(page.locator('.terminal-pane:visible')).toHaveCount(1);
 const wide=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);expect(wide).toBeLessThanOrEqual(0);await page.screenshot({path:'test-results/watch-narrow.png'});
});
test('a shell has its card but is not counted as an AI',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(2);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('New terminal: PowerShell');await page.locator('#palette-list [role=option]').first().click();await expect(page.locator('.terminal-pane')).toHaveCount(3);
 await page.evaluate(()=>(document.querySelector('#watch-terminal') as HTMLElement).click());await expect(page.locator('.watch-card')).toHaveCount(3);await expect(page.locator('.watch>header strong')).toHaveText('2 AIs');
});

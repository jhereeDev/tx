import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const NEWS=`News window: today.

## Elon Musk

- SpaceX Lunarlink: SpaceX posted that it is developing a network for the Moon. **Original post:** [SpaceX on X](https://x.com/SpaceX/status/1). Reuters reported the filing. **Only a report:** [Reuters](https://www.reuters.com/a).
- Congress: He is named to testify. **Only a report:** [AP](https://apnews.com/b), [Axios](https://www.axios.com/c).

## Sam Altman

Nothing original from Altman was found in the last day.

## Theo - t3.gg

- Dec. 29: published a video about running agents in a terminal. **Original post:** [YouTube](https://www.youtube.com/watch?v=1). X post: [Theo on X](https://x.com/theo/status/2).
- **A new release**: It has a <img src=x onerror="window.pwned=1"> fix. [bad](javascript:window.pwned=1) [GitHub](https://github.com/a/b)
`;
async function ready(page:Page,text=NEWS){await opened(page,{accounts:2});await page.evaluate(text=>{const w=window as any;w.asks={plans:[],runs:[{id:4,plan:1,title:'News',prompt:'p',at:1798434000,slot:'2026-12-30 09:00',seen:false,answers:[{account:'a',name:'Grok',provider:'grok',state:'done',text,note:'',ended:1798434100}]}]};},text);}
const kept=async(page:Page)=>(await calls(page,'library')).map((a:any)=>a.given).filter((g:any)=>g.action!=='view');
const links=async(page:Page)=>(await calls(page,'open_link')).map((a:any)=>a.url);
test('news is shown as cards, and a click opens the source in the browser',async({page})=>{
 await ready(page);const button=page.locator('#status-news');await expect(button).toHaveText('New stories',{timeout:25_000});await button.click();
 const d=page.locator('#reader-dialog'),cards=d.locator('.story');await expect(cards).toHaveCount(4);
 await expect(cards.nth(0).locator('.story-title')).toHaveText('SpaceX Lunarlink');await expect(cards.nth(0).locator('p')).toHaveText('SpaceX posted that it is developing a network for the Moon. Reuters reported the filing.');await expect(cards.nth(0).locator('.story-kind')).toHaveText('Original post');
 await expect(cards.nth(1).locator('.story-kind')).toHaveText('Report');await expect(cards.nth(2).locator('.story-title')).toHaveText('Published a video about running agents in a terminal');await expect(cards.nth(2).locator('.story-day')).toHaveText('Dec. 29');await expect(cards.nth(3).locator('.story-title')).toHaveText('A new release');
 await expect(d).toContainText('Nothing with a link for: Sam Altman.');
 await cards.nth(0).locator('.story-title').click();await cards.nth(1).locator('summary').click();await cards.nth(1).getByRole('button',{name:'Axios'}).click();expect(await links(page)).toEqual(['https://x.com/SpaceX/status/1','https://www.axios.com/c']);
 await d.getByRole('button',{name:/^Theo/}).click();await expect(cards).toHaveCount(2);
 expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();expect(await d.locator('img').count()).toBe(0);
 await expect.poll(async()=>(await calls(page,'asks')).map((a:any)=>a.given).some((g:any)=>g.action==='seen'&&g.id===4)).toBe(true);
});
test('another way of writing news gives cards too',async({page})=>{
 await ready(page,'**Elon Musk**\n- Original post: Musk said the price is “the same as everyone else” for chips. [X](https://x.com/a/status/1) (archive: [mirror](https://m.org/1)). Report: [Yahoo Finance](https://finance.yahoo.com/1).\n- Reports: [The Verge](https://www.theverge.com/1), [Axios](https://www.axios.com/1).\n\n**lauren**\n- Nothing found.\n\n**Theo**\n- Report only: Business Insider said something new happened today. [Business Insider](https://www.businessinsider.com/1)');
 await page.locator('#status-news').click({timeout:25_000});const c=page.locator('.story');await expect(c).toHaveCount(2);await expect(c.nth(0).locator('.story-from')).toHaveText('Elon Musk');await expect(c.nth(0).locator('.story-title')).toHaveText('Musk said the price is “the same as everyone else” for chips');await expect(c.nth(0).locator('.story-kind')).toHaveText('Original post');await expect(c.nth(0).locator('summary')).toHaveText('5 sources');
 await expect(c.nth(1).locator('.story-kind')).toHaveText('Report');await expect(page.locator('#reader-dialog')).toContainText('Nothing with a link for: lauren.');
});
test('a saved story stays after its news is gone, and the full text is one click away',async({page})=>{
 await ready(page);await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('button',{name:'Save “SpaceX Lunarlink”'}).click();await expect(d.getByRole('button',{name:'Remove “SpaceX Lunarlink” from saved'})).toHaveAttribute('aria-pressed','true');
 expect(await kept(page)).toEqual([expect.objectContaining({action:'add',kind:'link',title:'SpaceX Lunarlink',url:'https://x.com/SpaceX/status/1',from:'Elon Musk'})]);
 await d.getByRole('button',{name:'Show full text'}).click();await expect(d.locator('.reader-article h2').first()).toHaveText('Elon Musk');await expect(d.locator('.reader-article a[href^="javascript"]')).toHaveCount(0);await d.locator('.reader-article a').first().click();expect(await links(page)).toEqual(['https://x.com/SpaceX/status/1']);
 await d.getByRole('button',{name:'Show cards'}).click();await page.evaluate(()=>{(window as any).asks.runs=[];});await d.getByRole('tab',{name:/Saved/}).click();await expect(d.locator('.story')).toHaveCount(1);
 await d.getByRole('button',{name:/^Remove “SpaceX/}).click();await expect(d).toContainText('Nothing saved yet');
});
test('documents open as an article, and nothing overflows a small window',async({page})=>{
 await ready(page);await page.evaluate(()=>{(window as any).library=[{id:1,kind:'document',title:'Cart',text:'# Cart\n\nAdds **items**.\n\n## Use\n\n```\nnpm test\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |',url:'',from:'Draft documentation',at:1798434000},{id:2,kind:'document',title:'Second',text:'# Second',url:'',from:'Summarize',at:1798434100}];});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');const d=page.locator('#reader-dialog');await d.getByRole('tab',{name:/Documents/}).click();await expect(d.locator('.reader-article h1')).toHaveText('Second');
 await d.locator('.reader-item').filter({hasText:'Cart'}).click();await expect(d.locator('.reader-article h1')).toHaveText('Cart');await expect(d.locator('.reader-article td')).toHaveText(['1','2']);
 await d.getByRole('button',{name:'Remove'}).click();expect(await kept(page)).toEqual([]);await d.getByRole('button',{name:'Remove for good?'}).click();await expect(d.locator('.reader-item')).toHaveCount(1);
 for(const width of [640,1280]){await page.setViewportSize({width,height:600});expect(await d.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);}
});
test('without news the window says how to get some',async({page})=>{
 await ready(page,'All good, nothing to report.');await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');await expect(page.locator('#reader-dialog')).toContainText('No news yet');await expect(page.locator('#status-news')).toBeHidden();
});

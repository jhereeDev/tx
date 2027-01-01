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
/** TX looks for new answers every 20 seconds. The clock of the page jumps there instead of waiting. */
async function ready(page:Page,text=NEWS){await page.clock.install();await opened(page,{accounts:2});await page.evaluate(text=>{const w=window as any;w.asks={plans:[],runs:[{id:4,plan:1,title:'News',prompt:'p',at:1798434000,slot:'2026-12-30 09:00',seen:false,answers:[{account:'a',name:'Grok',provider:'grok',state:'done',text,note:'',ended:1798434100}]}]};},text);await page.clock.fastForward(20_500);}
const kept=async(page:Page)=>(await calls(page,'library')).map((a:any)=>a.given).filter((g:any)=>g.action==='add'||g.action==='remove');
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
const ITEM=(over:Record<string,unknown>={})=>({title:'Playwright locators',kind:'article',topics:['testing','typescript'],shared_by:'Ada',url:'https://playwright.dev/docs/locators',date:'2026-12-30',minutes:8,why:'This project already uses Playwright tests.',try:'Rewrite one locator in tests/reader.spec.ts.',sure:'read',...over});
const STEP=(goal:string,url:string,explain:string)=>({goal,items:[url],explain,exercise:'Rewrite one locator in this project.',check:'The rewritten test still passes.',minutes:15});
const LESSON={theme:'Locators for this project',why:'The first source is about tests this project already runs.',steps:[STEP('Read the locator guide','https://playwright.dev/docs/locators','Locators find elements by role and name. Stable locators keep tests from breaking when the page markup changes.'),STEP('Rewrite one locator','https://playwright.dev/docs/locators','A locator in this project is the next small change. The same guide shows the role and name to use.'),STEP('Run the rewritten test','https://playwright.dev/docs/locators','The check is the test run, not a feeling that the page looks right. Keep the change only if that test still passes.')]};
const FEED=(items:unknown[],lesson?:unknown)=>JSON.stringify(lesson?{v:1,items,lesson}:{v:1,items});
test('bad JSON items are dropped and markup in titles stays text',async({page})=>{
 await ready(page,FEED([ITEM({title:'<img src=x onerror="window.pwned=1"> Locators'}),ITEM({title:'Bad',url:'javascript:alert(1)'}),ITEM({title:'No',kind:'tweet'})]));
 await page.locator('#status-news').click({timeout:25_000});const cards=page.locator('#reader-dialog .story');
 await expect(cards).toHaveCount(1);await expect(cards.locator('.story-title')).toHaveText('<img src=x onerror="window.pwned=1"> Locators');
 expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();expect(await page.locator('#reader-dialog img').count()).toBe(0);
 await cards.locator('.story-title').click();expect(await links(page)).toEqual(['https://playwright.dev/docs/locators']);
});
test('the same source is not shown twice across days',async({page})=>{
 await ready(page,FEED([ITEM(),ITEM({title:'Copy of locators'})]));
 await page.evaluate(text=>{(window as any).asks.runs.push({id:5,plan:1,title:'News',prompt:'p',at:1798520400,slot:'2026-12-31 09:00',seen:false,answers:[{account:'a',name:'Grok',provider:'grok',state:'done',text,note:'',ended:1798520500}]});},FEED([ITEM({title:'Locators again'}),ITEM({title:'Rust book',kind:'repo',topics:['rust'],url:'https://doc.rust-lang.org/book/',why:'Useful if this project adds Rust.',try:'Read one chapter and note one check.',sure:'post'})]));await page.clock.fastForward(20_500);
 await page.locator('#status-news').click({timeout:25_000});const cards=page.locator('#reader-dialog .story');
 await expect(cards).toHaveCount(2);await expect(cards.locator('.story-title')).toHaveText(['Locators again','Rust book']);
});
test('an empty JSON result says nothing useful was kept',async({page})=>{
 await ready(page,FEED([]));await page.locator('#status-news').click({timeout:25_000});
 await expect(page.locator('#reader-dialog')).toContainText('Nothing useful today');await expect(page.locator('#reader-dialog .story')).toHaveCount(0);
});
test('broken JSON does not become cards',async({page})=>{
 await ready(page,'{"v":1,"items":[');await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');
 await expect(page.locator('#reader-dialog')).toContainText('No news yet');await expect(page.locator('#reader-dialog .story')).toHaveCount(0);
});
test('learning cards stay in one column at 360 px',async({page})=>{
 await ready(page,FEED([ITEM(),ITEM({title:'Cargo features',kind:'tool',topics:['rust'],url:'https://doc.rust-lang.org/cargo/reference/features.html',why:'Useful if this project builds with Cargo.',try:'Turn on one unused feature and run the tests.',sure:'post'})],LESSON));
 await page.setViewportSize({width:360,height:740});await page.locator('#status-news').click({timeout:25_000});
 const d=page.locator('#reader-dialog'),cards=d.locator('.story');await expect(cards).toHaveCount(2);
 expect(await d.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);
 const box=await cards.nth(0).boundingBox(),next=await cards.nth(1).boundingBox();
 expect(box&&next&&next.y>=box.y+box.height-1).toBeTruthy();
 await d.getByRole('button',{name:'Not useful: Playwright locators'}).click();await expect(cards).toHaveCount(1);
 await d.getByRole('tab',{name:'Plan'}).click();await expect(d.locator('.lesson-step')).toHaveCount(3);
 await expect(d).toContainText('Locators for this project');
 await d.getByRole('button',{name:'Copy exercise'}).first().click();
});
test('a project language ranks above a newer item that does not fit',async({page})=>{
 await ready(page,FEED([ITEM({title:'Old TypeScript notes',date:'2026-12-01',topics:['typescript']}),ITEM({title:'Brand new Rust book',kind:'repo',topics:['rust'],url:'https://doc.rust-lang.org/book/',date:'2026-12-31',why:'Useful if this project adds Rust.',try:'Read one chapter and note one check.',sure:'read'})]));
 await page.locator('#status-news').click({timeout:25_000});
 await expect(page.locator('#reader-dialog .story-title')).toHaveText(['Old TypeScript notes','Brand new Rust book']);
});
test('saving keeps the original sure value and kind',async({page})=>{
 await ready(page,FEED([ITEM({sure:'post',kind:'repo'})]));
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('button',{name:'Save “Playwright locators”'}).click();
 expect(await kept(page)).toEqual([expect.objectContaining({action:'add',kind:'link',learn:'repo',sure:'post',title:'Playwright locators'})]);
 await d.getByRole('tab',{name:/Saved/}).click();
 await expect(d.locator('.story-meta')).toContainText('repo');await expect(d.locator('.story-meta')).toContainText('Only saw the post');
});
test('no valid lesson says No lesson today and is not stored',async({page})=>{
 await ready(page,FEED([ITEM()]));
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('tab',{name:'Plan'}).click();await expect(d).toContainText('No lesson today');
 expect((await calls(page,'library')).map((a:any)=>a.given).filter((g:any)=>g.action==='prefs'&&g.lesson)).toEqual([]);
});
test('a new lesson is offered beside a started one',async({page})=>{
 await ready(page,FEED([ITEM()],LESSON));
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('tab',{name:'Plan'}).click();await d.getByRole('button',{name:'Mark learned'}).first().click();
 await expect(d.locator('.lesson-progress').first()).toHaveText('1 of 3 done');
 const next={...LESSON,theme:'Cargo after locators'};
 await page.evaluate(text=>{(window as any).asks.runs.push({id:5,plan:1,title:'News',prompt:'p',at:1798520400,slot:'2026-12-31 09:00',seen:false,answers:[{account:'a',name:'Grok',provider:'grok',state:'done',text,note:'',ended:1798520500}]});},FEED([ITEM()],next));
 await d.getByRole('button',{name:'Close'}).click();
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Scheduled tasks');await page.keyboard.press('Enter');
 await expect(page.locator('#plans-dialog')).toBeVisible();await page.locator('#plans-close').click();
 await page.locator('#status-news').click();
 await d.getByRole('tab',{name:'Plan'}).click();
 await expect(d).toContainText('Locators for this project');await expect(d).toContainText('Cargo after locators');
 await expect(d.locator('.lesson-progress').first()).toHaveText('1 of 3 done');
 await d.getByRole('button',{name:'Use this new lesson'}).click();
 await expect(d).toContainText('Cargo after locators');await expect(d).not.toContainText('Locators for this project');
});
test('old Markdown news still opens as cards',async({page})=>{
 await ready(page);await page.locator('#status-news').click({timeout:25_000});await expect(page.locator('#reader-dialog .story')).toHaveCount(4);
});
test('a long lesson theme is cut at a word',async({page})=>{
 const theme='Check the compiler and npm scripts before you ship this change today';
 await ready(page,FEED([ITEM()],{...LESSON,theme}));
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('tab',{name:'Plan'}).click();
 const shown=await d.locator('.lesson h3').first().textContent();
 expect(shown!.length).toBeLessThanOrEqual(60);expect(shown).toMatch(/…$/);expect(shown).not.toMatch(/np…$/);expect(shown).not.toContain('today');
});
test('an item older than 14 days before the run is marked older',async({page})=>{
 await ready(page,FEED([ITEM({date:'2026-12-01'}),ITEM({title:'Cargo features',kind:'tool',topics:['rust'],url:'https://doc.rust-lang.org/cargo/reference/features.html',date:'2026-12-30',why:'Useful if this project builds with Cargo.',try:'Turn on one unused feature and run the tests.',sure:'post'})]));
 await page.locator('#status-news').click({timeout:25_000});
 const cards=page.locator('#reader-dialog .story');
 await expect(cards.filter({hasText:'Playwright locators'}).locator('.story-older')).toHaveText('older');
 await expect(cards.filter({hasText:'Cargo features'}).locator('.story-older')).toHaveCount(0);
});
test('empty news offers daily news in one click, or a Grok account',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');
 const bare=page.locator('#reader-dialog');await expect(bare).toContainText('No news yet');await expect(bare).toContainText('News needs a Grok account.');
 await expect(bare.getByRole('button',{name:'Add a Grok account'})).toBeVisible();await page.locator('#reader-close').click();
 await page.evaluate(async()=>{const w=window as any;await w.__TAURI_INTERNALS__.invoke('agent_accounts_save',{account:{id:'g1',name:'Grok One',provider:'grok',runtime:'native',model:'',authMode:'cli-isolated',permissions:'bypass'}});});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');
 const d=page.locator('#reader-dialog');await expect(d).toContainText('Uses the Grok plan, held back from 75%.');
 await d.getByRole('button',{name:'Get news every day'}).click();
 await expect(d.getByRole('button',{name:'Get the first news now'})).toBeVisible();
 const plan=(await calls(page,'asks')).map((a:any)=>a.given).filter((g:any)=>g.action==='plan').at(-1);
 expect(plan).toMatchObject({kind:'news',people:'',title:'News',accountIds:['g1'],time:'09:00',days:[0,1,2,3,4,5,6],date:''});
 expect(plan.prompt).toContain('typescript');
 await d.getByRole('button',{name:'Change'}).click();await expect(page.locator('#plans-dialog')).toBeVisible();
 await page.locator('#plans-close').click();
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Reading');await page.keyboard.press('Enter');
 await page.locator('#reader-dialog').getByRole('button',{name:'Get the first news now'}).click();
 await expect.poll(async()=>(await calls(page,'asks')).map((a:any)=>a.given).filter((g:any)=>g.action==='now')).toHaveLength(1);
});
test('a saved item without minutes does not invent a time',async({page})=>{
 await ready(page,FEED([]));
 await page.evaluate(()=>{(window as any).library=[{id:1,kind:'link',title:'Saved notes',text:'Useful for this project.',url:'https://ex.com/saved',from:'Ada',at:1798434000,learn:'article',sure:'read',topics:['typescript']}];});
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await d.getByRole('tab',{name:/Saved/}).click();
 await expect(d.locator('.story-title')).toHaveText('Saved notes');
 await expect(d.locator('.story-meta')).not.toContainText('min');
 await expect(d.locator('.story-meta')).not.toContainText('10');
});
test('the plan shows one open step, and cards keep try behind How to try it',async({page})=>{
 await ready(page,FEED([ITEM()],LESSON));
 await page.locator('#status-news').click({timeout:25_000});const d=page.locator('#reader-dialog');
 await expect(d.getByText('Rewrite one locator in tests/reader.spec.ts.')).toBeHidden();
 await d.getByText('How to try it').click();
 await expect(d.getByText('Rewrite one locator in tests/reader.spec.ts.')).toBeVisible();
 const cover=await d.locator('.story-cover').first().boundingBox(),card=await d.locator('.story').first().boundingBox();
 expect(cover&&card&&Math.abs(cover.x-card.x)<=1&&Math.abs(cover.width-card.width)<=2&&cover.height<=66&&cover.height>=62).toBeTruthy();
 await d.getByRole('tab',{name:'Plan'}).click();
 await expect(d.locator('.lesson-progress')).toHaveText('0 of 3 done');
 await expect(d.locator('.lesson-step[data-open=true]')).toHaveCount(1);
 await expect(d.locator('.lesson-step[data-open=false]')).toHaveCount(2);
 await expect(d).toContainText('Do this:');
 await expect(d.locator('.lesson-sources .story-link').first()).toHaveText('Playwright locators');
 await d.getByRole('button',{name:/2\. Rewrite one locator/}).click();
 await expect(d.locator('.lesson-step[data-open=true]')).toHaveCount(1);
 await expect(d.locator('.lesson-step[data-open=true] .lesson-head')).toContainText('Rewrite one locator');
});

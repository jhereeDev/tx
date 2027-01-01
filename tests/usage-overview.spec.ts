import {expect,test,type Page} from '@playwright/test';
import {opened} from './shell-fixture';
import {used} from '../src/usage-overview';

const day=(back:number)=>{const d=new Date();d.setDate(d.getDate()-back);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const tokens=(n:number)=>({input:n,output:1,cacheRead:2,cacheWrite:3,total:n+6});
const view=(over:Record<string,unknown>={})=>({
 ready:true,computerOnly:true,note:'Only this computer is counted.',
 days:[{date:day(0),tokens:tokens(10),claude:16,codex:null,grok:null},{date:day(2),tokens:{input:null,output:4,cacheRead:null,cacheWrite:null,total:null},claude:null,codex:null,grok:null}],
 tokens:tokens(10),sessions:2,activeDays:2,mostActiveDay:day(0),longestSessionSeconds:90,mostUsedModel:'claude-opus',
 accounts:[{id:'c1',name:'Claude One',provider:'claude',found:true,tokens:tokens(10),sessions:2}],
 projects:[{id:'/proj',name:'/proj',provider:'claude',found:true,tokens:tokens(10),sessions:2}],
 providers:[{id:'claude',name:'claude',provider:'claude',found:true,tokens:tokens(10),sessions:2},{id:'codex',name:'codex',provider:'codex',found:false,tokens:{input:null,output:null,cacheRead:null,cacheWrite:null,total:null},sessions:0},{id:'grok',name:'grok',provider:'grok',found:true,tokens:tokens(4),sessions:1}],
 choices:{accounts:[{id:'c1',name:'Claude One',provider:'claude',found:true,tokens:tokens(10),sessions:2}],projects:[{id:'/proj',name:'/proj',provider:'claude',found:true,tokens:tokens(10),sessions:2}],providers:[]},
 bytesRead:12,elapsedMs:3,...over
});

async function open(page:Page){
 await opened(page);
 await page.evaluate(v=>{(window as any).usageHistory=v;},view());
 await page.keyboard.press('Control+Shift+P');
 await page.locator('#palette-input').fill('AI usage and limits');
 await page.keyboard.press('Enter');
 await expect(page.locator('#usage-overview-dialog')).toBeVisible();
}

test('the overview opens from AI usage and limits and names only this computer',async({page})=>{
 await open(page);
 await expect(page.locator('#usage-overview-dialog').getByText('Only this computer is counted.')).toHaveCount(1);await expect(page.locator('.usage-note')).toHaveCount(0);
 await expect(page.locator('[data-stat="Input"]')).toHaveText('10');
 await expect(page.locator('[data-stat="Most used model"]')).toHaveText('claude-opus');
 await expect(page.locator('.usage-providers')).toContainText('Codex: not recorded');
 await expect(page.locator('.usage-providers')).not.toContainText('Codex: 0');
 const square=page.locator(`.usage-day[data-date="${day(0)}"]`);
 await square.hover();
 await expect(square).toHaveAttribute('aria-label',`${day(0)}: 16 tokens`);
 await square.focus();
 await expect(square).toBeFocused();
 await page.locator(`.usage-day[data-date="${day(2)}"]`).focus();
 await expect(page.locator(`.usage-day[data-date="${day(2)}"]`)).toHaveAttribute('aria-label',`${day(2)}: tokens not recorded`);
});

test('filters ask again and a missing field stays not recorded',async({page})=>{
 await open(page);
 await page.getByLabel('Time',{exact:true}).selectOption('7');
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='usage_history').at(-1)?.a.days)).toBe(7);
 await page.getByLabel('AI',{exact:true}).selectOption('claude');
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='usage_history').at(-1)?.a.provider)).toBe('claude');
 await page.getByLabel('Account',{exact:true}).selectOption('c1');
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='usage_history').at(-1)?.a.account)).toBe('c1');
 await page.evaluate(()=>{(window as any).usageHistory={...(window as any).usageHistory,tokens:{input:null,output:4,cacheRead:null,cacheWrite:null,total:null}};});
 await page.getByLabel('Project',{exact:true}).selectOption('/proj');
 await expect(page.locator('[data-stat="Input"]')).toHaveText('not recorded');
 await expect(page.locator('[data-stat="Output"]')).toHaveText('4');
});

test('the year grid stays reachable and readable at 360 px',async({page})=>{
 await page.setViewportSize({width:360,height:740});
 await page.emulateMedia({colorScheme:'dark'});
 await open(page);
 await expect(page.locator('.usage-weekdays')).toContainText('Mon');
 await expect(page.locator('.usage-months')).toContainText('Jan');
 const box=await page.locator('#usage-overview-dialog').boundingBox();
 expect(box!.width).toBeLessThanOrEqual(360);
 await page.locator('.usage-day:not(:disabled)').first().focus();
 await page.keyboard.press('ArrowRight');
 await expect(page.locator('.usage-day:focus')).toHaveCount(1);
 await expect(page.locator('[data-stat="Input"]')).toHaveText('10');
 await page.locator('#usage-overview-dialog').screenshot({path:test.info().outputPath('overview-360.png')});
});

test('a wide window shows the overview',async({page})=>{
 await page.setViewportSize({width:1380,height:880});
 await page.emulateMedia({colorScheme:'dark'});
 await open(page);
 await expect(page.locator('[data-stat="Total"]')).toHaveText('16');
 await page.locator('#usage-overview-dialog').screenshot({path:test.info().outputPath('overview-1380.png')});
 await page.emulateMedia({colorScheme:'light'});
 await expect(page.locator('#usage-overview-dialog h2')).toHaveText('AI usage and limits');
 await page.locator('#usage-overview-dialog').screenshot({path:test.info().outputPath('overview-1380-light.png')});
 await expect(page.locator('.usage-day:not(:disabled)')).toHaveCount(365);
});

test('counting stays visible, names the days already counted, and the window can close',async({page})=>{
 await page.setViewportSize({width:1380,height:880});
 await page.emulateMedia({colorScheme:'dark'});
 await opened(page);
 await page.evaluate(v=>{(window as any).usageHistory=v;},view({ready:false,percent:40,daysCounted:3,note:'Counting your earlier work, 40%'}));
 await page.keyboard.press('Control+Shift+P');
 await page.locator('#palette-input').fill('AI usage and limits');
 await page.keyboard.press('Enter');
 await expect(page.locator('#usage-overview-dialog')).toBeVisible();
 await expect(page.locator('#usage-overview-count')).toHaveText('Counting your earlier work, 40%');
 await expect(page.locator('#usage-overview-days')).toHaveText('3 days counted');
 await expect(page.locator('[data-stat="Input"]')).toHaveText('10');
 await page.screenshot({path:test.info().outputPath('overview-counting.png')});
 await page.locator('#usage-overview-close').click();
 await expect(page.locator('#usage-overview-dialog')).toBeHidden();
});
test('the use of one AI is told in whole sentences',()=>{
 const of=(total:number|null,sessions:number,found=true)=>used({found,sessions,tokens:{total}});
 expect([used(),of(null,0,false),of(null,0),of(null,1),of(null,3),of(1200,1),of(0,2)]).toEqual(['not recorded','not recorded','no use recorded','1 session, tokens not recorded','3 sessions, tokens not recorded',`${(1200).toLocaleString()} tokens · 1 session`,'0 tokens · 2 sessions']);
});
test('a year that is wider than the window shows today first',async({page})=>{
 await page.setViewportSize({width:700,height:740});await open(page);const today=page.locator(`.usage-day[data-date="${day(0)}"]`);await expect(today).toBeInViewport();
});
test('opened a second time it reads the numbers again, without an error',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 await open(page);await expect(page.locator('[data-stat="Input"]')).toHaveText('10');
 for(const count of [20,30]){
  await page.keyboard.press('Escape');await expect(page.locator('#usage-overview-dialog')).not.toBeVisible();
  await page.evaluate(v=>{(window as any).usageHistory=v;},view({tokens:tokens(count)}));
  await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('AI usage and limits');await page.keyboard.press('Enter');
  await expect(page.locator('[data-stat="Input"]')).toHaveText(String(count));
 }
 expect(errors).toEqual([]);
});

test('numbers of last time are replaced by themselves when the new count is over',async({page})=>{
 await opened(page);await page.evaluate(v=>{(window as any).usageHistory={...v,counting:true};},view());
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('AI usage and limits');await page.keyboard.press('Enter');
 await expect(page.locator('[data-stat="Input"]')).toHaveText('10');
 await page.evaluate(v=>{(window as any).usageHistory=v;},view({tokens:tokens(77)}));
 await expect(page.locator('[data-stat="Input"]')).toHaveText('77',{timeout:3000});
});

test('the year fits at 900 and 920 px without scrolling sideways',async({page})=>{
 for(const width of [900,920,1400]){await page.setViewportSize({width,height:640});if(width===900)await open(page);
  expect(await page.locator('.usage-heat').evaluate(e=>e.scrollWidth-e.clientWidth),`${width} px`).toBeLessThanOrEqual(0);}
});

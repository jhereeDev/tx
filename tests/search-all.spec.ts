import {expect,test,type Page} from '@playwright/test';
import {opened} from './shell-fixture';

const hit=(over:Record<string,unknown>={})=>({
 id:'c:0',conversation:'claude:s1',who:'You',ai:'Claude One',provider:'claude',kind:'Conversation',
 when:'2026-12-30T10:00:00.000Z',before:'Earlier line',line:'Please find the café receipt',after:'Later line',
 marked:'café',canContinue:true,session:'s1',...over
});

async function open(page:Page){
 await opened(page);
 await page.evaluate(()=>{
  (window as any).searchAll={ready:true,hits:[
   {id:'c:0',conversation:'claude:s1',who:'You',ai:'Claude One',provider:'claude',kind:'Conversation',when:'2026-12-30T10:00:00.000Z',before:'Earlier line',line:'Please find the café receipt',after:'Later line',marked:'café',canContinue:true,session:'s1'},
   {id:'t:0',conversation:'task:t1',who:'Task',ai:'Codex',provider:'codex',kind:'Task',when:'1798675200',before:'',line:'Repair the café window',after:'',marked:'café',canContinue:false}
  ],more:false,text:'You: Please find the café receipt\nClaude One: The café receipt is in the folder.'};
 });
 await page.locator('#explorer-options summary').click();await page.locator('#search-all').click();
 await expect(page.locator('#search-all-dialog')).toBeVisible();
}

test('search everything opens from the search button and finds a remembered word',async({page})=>{
 await open(page);
 await page.locator('#search-all-input').fill('café');
 await page.locator('#search-all-go').click();
 await expect(page.locator('.search-all-hit')).toHaveCount(2);
 await expect(page.locator('.search-all-line mark').first()).toHaveText('café');
 await expect(page.locator('#search-all-status')).toContainText('2 found');
});

test('filters, keys and opening keep the text as text',async({page})=>{
 await open(page);
 await page.evaluate(()=>{(window as any).searchAll.hits=[{id:'h:0',conversation:'claude:s1',who:'You',ai:'Claude One',provider:'claude',kind:'Conversation',when:'now',before:'',line:'see <img src=x onerror=alert(1)> please',after:'',marked:'onerror',canContinue:true}];(window as any).searchAll.text='You: see <img src=x onerror=alert(1)> please';});
 await page.locator('#search-all-input').fill('onerror');
 await page.locator('#search-all-go').click();
 await expect(page.locator('.search-all-line')).toHaveText('see <img src=x onerror=alert(1)> please');
 await expect(page.locator('.search-all-line img')).toHaveCount(0);
 await page.locator('#search-all-results').focus();
 await page.keyboard.press('ArrowDown');
 await page.keyboard.press('Enter');
 await expect(page.locator('#search-all-open')).toContainText('<img src=x onerror=alert(1)>');
 await expect(page.locator('#search-all-open img')).toHaveCount(0);
 await page.getByLabel('Kind',{exact:true}).selectOption('Task');
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='search_all'&&c.a.given.action==='start').at(-1)?.a.given.kind)).toBe('Task');
});

test('the search window stays readable at 1380 and 360, dark and light',async({page})=>{
 await page.setViewportSize({width:1380,height:880});
 await page.emulateMedia({colorScheme:'dark'});
 await open(page);
 await page.locator('#search-all-input').fill('café');
 await page.locator('#search-all-go').click();
 await expect(page.locator('.search-all-hit').first()).toBeVisible();
 await page.screenshot({path:test.info().outputPath('wide.png')});
 await page.emulateMedia({colorScheme:'light'});
 await expect.poll(()=>page.locator('#search-all-close').evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgb(230, 233, 239)');
 await page.screenshot({path:test.info().outputPath('light.png')});
 await page.setViewportSize({width:360,height:740});
 await page.emulateMedia({colorScheme:'dark'});
 const box=await page.locator('#search-all-dialog').boundingBox();
 expect(box!.width).toBeLessThanOrEqual(360);
 await expect(page.locator('.search-all-hit').nth(1)).toBeVisible();
 await expect(page.locator('#search-all-close')).toBeVisible();
 await page.screenshot({path:test.info().outputPath('search-360.png')});
 await page.emulateMedia({colorScheme:'light'});
 await page.screenshot({path:test.info().outputPath('search-360-light.png')});
});

test('the command palette opens search everything',async({page})=>{
 await opened(page);
 await page.keyboard.press('Control+Shift+P');
 await page.locator('#palette-input').fill('Search everything');
 await page.keyboard.press('Enter');
 await expect(page.locator('#search-all-dialog')).toBeVisible();
});


test('continue uses the saved source and strict CLI resume',async({page})=>{
 await open(page);
 await page.evaluate(()=>{const w=window as any;const previous=w.__TAURI_INTERNALS__.invoke;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>c==='terminal_continue'?{canContinue:true,source:710,provider:'claude',conversation:'saved-session'}:previous(c,a);});
 await page.locator('#search-all-input').fill('café');await page.locator('#search-all-go').click();
 await page.locator('.search-all-hit').first().click();await page.locator('#search-all-continue').click();
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='start_terminal').at(-1)?.a.resume)).toBe(710);
 expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='start_terminal').at(-1)?.a.strictResume)).toBe(true);
});
test('missing resume identity offers a hand-over without starting an AI',async({page})=>{
 await open(page);
 await page.evaluate(()=>{const w=window as any;const previous=w.__TAURI_INTERNALS__.invoke;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>c==='terminal_continue'?{canContinue:false,reason:'The saved account is missing.'}:previous(c,a);});
 await page.locator('#search-all-input').fill('café');await page.locator('#search-all-go').click();
 await page.locator('.search-all-hit').first().click();await page.locator('#search-all-continue').click();
 await expect(page.getByText('The saved account is missing.',{exact:true})).toBeVisible();await expect(page.locator('#continue-copy')).toBeVisible();
 expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.c==='start_terminal').length)).toBe(0);
});

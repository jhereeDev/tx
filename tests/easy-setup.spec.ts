import {test,expect,type Page} from '@playwright/test';
import {boot,calls} from './shell-fixture';
async function setup(page:Page,o:{missing?:boolean;unknown?:boolean;signedOut?:boolean;hold?:string;fresh?:boolean;installFails?:boolean;loginFallback?:boolean;persist?:boolean;accounts?:number;startup?:string}={}){
 await page.addInitScript(o=>{
  const w=window as any;w.easyCalls=[];w.easyInstalled=!o.missing;w.easySigned=!o.signedOut;let internals:any;
  Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>internals,set(v){const old=v.invoke;v.invoke=async(c:string,a:any)=>{
   if(c==='open_workspace'){const path=await old.call(v,c,a);return path.startsWith('C:')?'\\\\?\\'+path:path;}
   if(o.persist&&c==='agent_accounts_list'){const saved=sessionStorage.getItem('fixture.setup.accounts');if(saved)return JSON.parse(saved);}
   if(o.persist&&c==='agent_accounts_save'){const saved=await old.call(v,c,a);sessionStorage.setItem('fixture.setup.accounts',JSON.stringify(saved));return saved;}
   if(c.startsWith('easy_setup_')){w.easyCalls.push({c,a});
    if(c==='easy_setup_begin'){if(o.hold==='begin')await new Promise(r=>w.easyBegin=r);return;}
    if(c==='easy_setup_cancel'){w.easyRelease?.({state:'cancelled'});return;}
    if(c==='easy_setup_folder')return 'C:\\fixture';
    if(c==='easy_setup_step'){
     if(o.hold===a.action)return await new Promise(r=>w.easyRelease=r);
     if(a.action==='detect')return {state:o.unknown?'unknown':w.easyInstalled?'installed':'missing',version:'2.1.358'};
     if(a.action==='install'){if(o.installFails)return{state:'installFailed'};w.easyInstalled=true;return{state:'installed'};}
     if(a.action==='status')return{state:w.easySigned?'signedIn':'signedOut'};
     if(a.action==='login'){w.easySigned=!o.loginFallback;return{state:o.loginFallback?'needsTerminal':'signedIn'};}
    }
   }
   return old.call(v,c,a);
  };internals=v;}});
 },o);
 await boot(page,{accounts:o.accounts??0,startup:o.startup,recent:o.fresh?[]:['C:\\existing']});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Set up Claude');await page.keyboard.press('Enter');await expect(page.locator('#easy-setup-dialog')).toBeVisible();
}
const easyCalls=(p:Page,action?:string)=>p.evaluate(action=>(window as any).easyCalls.filter((x:any)=>!action||x.a?.action===action),action);
async function choose(page:Page,p='claude'){await page.locator('#easy-'+p).click();}
async function folder(page:Page){await page.locator('#easy-use').click();await page.locator('#easy-browse').click();}
test('existing users stay quiet until opening setup',async({page})=>{await boot(page,{recent:['C:\\existing'],accounts:0});await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);await expect(page.locator('#welcome-easy-setup')).toHaveCount(0);});
test('pristine welcome offers setup without opening a modal',async({page})=>{await boot(page,{recent:[],accounts:0});await expect(page.locator('#welcome-easy-setup')).toBeVisible();await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);});
test('new users start with the chat, others keep the terminal',async({page})=>{await boot(page,{recent:[],accounts:0});await expect(page.locator('#welcome-easy-setup')).toBeVisible();expect(await page.evaluate(()=>localStorage.getItem('tx.view.v1'))).toBe('{"*":"chat"}');});
test('missing CLI is installed only by an explicit click',async({page})=>{await setup(page,{missing:true,signedOut:true});await choose(page);await expect(page.locator('#easy-install')).toBeVisible();expect(await easyCalls(page,'install')).toHaveLength(0);await expect(page.locator('#easy-setup-dialog')).not.toContainText('https://');await expect(page.locator('#easy-setup-dialog')).toContainText('download');await page.locator('#easy-install').click();await expect(page.locator('#easy-login')).toBeVisible();expect((await easyCalls(page,'install'))[0].a.confirmed).toBe(true);});
test('installed Codex has no reinstall action',async({page})=>{await setup(page);await choose(page,'codex');await expect(page.locator('#easy-use')).toBeVisible();await expect(page.locator('#easy-install')).toHaveCount(0);expect(await easyCalls(page,'install')).toHaveLength(0);});
test('unknown detection never offers installation',async({page})=>{await setup(page,{unknown:true});await choose(page);await expect(page.locator('#easy-setup-dialog')).toContainText('Could not check');await expect(page.locator('#easy-install')).toHaveCount(0);await page.locator('#easy-check').click();expect(await easyCalls(page,'detect')).toHaveLength(2);});
test('browser login requires its own click and checks completion',async({page})=>{await setup(page,{signedOut:true});await choose(page,'codex');expect(await easyCalls(page,'login')).toHaveLength(0);await page.locator('#easy-login').click();await expect(page.locator('#easy-use')).toBeVisible();expect((await easyCalls(page,'login'))[0].a.confirmed).toBe(true);});
test('provider code prompt stays in this window without answering it',async({page})=>{await setup(page,{signedOut:true,loginFallback:true});await choose(page);await page.locator('#easy-login').click();await expect(page.locator('#easy-login')).toBeVisible();await expect(page.locator('#easy-setup-status')).toContainText('Click Sign in');await expect(page.locator('#easy-manual')).toHaveText('Sign in inside Claude instead');expect(await calls(page,'terminal_write')).toHaveLength(0);});
for(const action of ['detect','install','login'])test('Cancel stops '+action+' and ignores its late result',async({page})=>{await setup(page,{hold:action,missing:action==='install',signedOut:action==='login'});await choose(page);if(action==='install')await page.locator('#easy-install').click();if(action==='login')await page.locator('#easy-login').click();await expect.poll(()=>easyCalls(page,action)).toHaveLength(1);await page.locator('#easy-setup-close').click();await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);expect((await easyCalls(page)).filter((x:any)=>x.c==='easy_setup_cancel')).toHaveLength(1);expect(await calls(page,'start_terminal')).toHaveLength(0);});
test('Escape during startup waits for registration before cancelling',async({page})=>{await setup(page,{hold:'begin'});await page.keyboard.press('Escape');await expect(page.locator('#easy-setup-status')).toContainText('Stopping');await page.evaluate(()=>(window as any).easyBegin());await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);expect((await easyCalls(page)).filter((x:any)=>x.c==='easy_setup_cancel')).toHaveLength(1);});
test('new folder goes through the plain-folder command',async({page})=>{await setup(page);await choose(page);await page.locator('#easy-use').click();await page.locator('#easy-new').click();await page.locator('#easy-folder-name').fill('First project');await page.locator('#easy-create').click();await expect(page.locator('#easy-open')).toBeVisible();expect((await easyCalls(page)).find((x:any)=>x.c==='easy_setup_folder').a).toEqual({parent:'C:\\fixture',name:'First project'});expect(await calls(page,'project_create')).toHaveLength(0);});
test('handoff opens the selected account without sending a question',async({page})=>{await setup(page);await choose(page);await folder(page);await page.locator('#easy-open').click();await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);await expect.poll(()=>calls(page,'start_terminal')).toHaveLength(1);expect(await calls(page,'terminal_write')).toHaveLength(0);});
test('somebody new chooses chat or terminal for all AIs, and others only for the new one',async({page})=>{
 const views=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('tx.view.v1')??'{}'));
 await setup(page,{fresh:true});await choose(page);await folder(page);await expect(page.locator('#easy-view-chat')).toBeChecked();await page.locator('#easy-view-terminal').check();await page.locator('#easy-open').click();await expect.poll(()=>calls(page,'start_terminal')).toHaveLength(1);expect(await views()).toEqual({'*':'terminal'});await expect(page.locator('.terminal-pane')).not.toHaveAttribute('data-view','chat');
});
test('a known user keeps the view of the other AIs',async({page})=>{
 await setup(page);await choose(page);await folder(page);await page.locator('#easy-open').click();await expect.poll(()=>calls(page,'start_terminal')).toHaveLength(1);const all=await page.evaluate(()=>JSON.parse(localStorage.getItem('tx.view.v1')??'{}'));expect(all['*']).toBeUndefined();expect(Object.values(all)).toEqual(['chat']);
});
for(const width of [700,1000])test('keyboard and fit at '+width+'px',async({page})=>{await page.setViewportSize({width,height:750});await setup(page);await expect(page.locator('#easy-claude')).toBeFocused();await page.keyboard.press('Tab');await expect(page.locator('#easy-codex')).toBeFocused();await page.keyboard.press('Enter');await expect(page.locator('#easy-use')).toBeVisible();await page.locator('#easy-use').focus();await page.keyboard.press('Enter');await expect(page.locator('#easy-browse')).toBeVisible();const box=await page.locator('#easy-setup-dialog').boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width);expect(await page.locator('#easy-setup-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);await page.keyboard.press('Escape');await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);});

for(const accounts of [0,1])test(`cancelled setup keeps its welcome entry and reuses saved account (${accounts})`,async({page})=>{
 await setup(page,{fresh:true,persist:true,accounts});await choose(page);await expect(page.locator('#easy-use')).toBeVisible();
 expect(await calls(page,'agent_accounts_save')).toHaveLength(1);await page.locator('#easy-setup-close').click();await page.reload();
 await expect(page.locator('#welcome-easy-setup')).toBeVisible();await page.locator('#welcome-easy-setup').click();await choose(page);
 await expect(page.locator('#easy-use')).toBeVisible();expect(await calls(page,'agent_accounts_save')).toHaveLength(0);
});
for(const decision of ['cancel','window'])test(`declining this window tells how to open the AI (${decision})`,async({page})=>{
 await setup(page,{startup:'C:\\old',accounts:1});await page.locator('#easy-setup-close').click();
 await page.keyboard.press('F10');
 await expect.poll(()=>calls(page,'start_terminal')).toHaveLength(1);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Set up Claude');await page.keyboard.press('Enter');
 await choose(page);await folder(page);await page.locator('#easy-open').click();
 await page.locator('#leave-'+decision).click();await expect(page.locator('#notice')).toContainText('The AI was not opened');
 await expect(page.locator('#notice')).toContainText('under Agents');expect(await calls(page,'start_terminal')).toHaveLength(1);
});

import {expect,test,type Page} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
/** A workspace with projects/ in it. */
async function brain(page:Page,folders=['cart-mobile','library','sales'],o={},open=true){
 await page.addInitScript(folders=>{const w=window as any;w.folders=folders;let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{
  if(c==='list_directory'&&a.path==='projects'){if(!w.folders)throw Error('not found');return{truncated:false,entries:[...w.folders.map((n:string)=>({name:n,path:'projects/'+n,directory:true})),{name:'_old',path:'projects/_old',directory:true},{name:'x.md',path:'projects/x.md',directory:false}]};}
  if(c==='list_directory'&&a.path&&a.path!=='apps/web')throw Error('not found');if(c==='terminal_fresh'&&a.given.action==='parts'){w.calls.push({c,a});return[{part:1,at:1798000000,summary:'First part'},{part:2,at:1798200000,summary:'Second part'}];}return old(c,a);};real=v;}});},folders);
 if(open)await opened(page,{accounts:2,...o});else await boot(page,{accounts:2,recovery:JSON.stringify({version:1,root:'C:\\fixture',active:'file:a.ts',tabs:[{path:'a.ts',baseline:'const a = 1;\nconst b = 2;\n',text:'const a = 1;\nconst b = 2;\n',dirty:false}]}),...o});}
const items=(page:Page)=>page.locator('.rail-item'),started=(page:Page)=>calls(page,'start_terminal');
const icon=(page:Page,name:string)=>page.locator(`.rail-item[data-group="projects/${name}"]`);
const panes=(page:Page)=>page.locator('.terminal-pane:visible .pane-label');
test('a folder without projects looks as before',async({page})=>{await opened(page,{accounts:1});await page.waitForTimeout(1300);await expect(page.locator('#group-rail')).toBeHidden();await expect(page.locator('#group-head')).toBeHidden();});
test('projects are found, and each has its own sessions, which go on while another one is shown',async({page})=>{
 await brain(page);await expect(items(page)).toHaveText(['','CM','LI','SA']);await expect(page.locator('#group-head')).toContainText('Whole workspace');
 await icon(page,'cart-mobile').click();await expect(page.locator('#group-head')).toContainText('projects/cart-mobile');await page.keyboard.press('F10');await expect(panes(page)).toHaveCount(2);await expect(page.locator('.pane-status:visible')).toHaveText(['Ready','Ready']);
 expect((await started(page)).map((a:any)=>a.work)).toEqual(['projects/cart-mobile','projects/cart-mobile']);
 // The same accounts again, for another project.
 await icon(page,'library').click();await expect(panes(page)).toHaveCount(0);await expect(page.locator('#terminal-empty')).toBeVisible();await page.keyboard.press('F10');await expect(panes(page)).toHaveCount(2);
 expect((await started(page)).map((a:any)=>a.work).slice(2)).toEqual(['projects/library','projects/library']);expect(new Set((await started(page)).map((a:any)=>a.accountId)).size).toBe(2);
 await say(page,0,'text while hidden');await icon(page,'cart-mobile').click();await expect(panes(page)).toHaveCount(2);await expect(page.locator('.terminal-pane:visible').first()).toContainText('text while hidden');expect(await calls(page,'stop_terminal')).toEqual([]);
 await expect(icon(page,'library')).toHaveAttribute('data-state','open');await expect(icon(page,'sales')).not.toHaveAttribute('data-state');await expect(page.locator('.ai-row')).toHaveCount(2);
 await page.screenshot({path:'/tmp/groups.png'});
});
test('all AIs of one launch belong to the project it began in, also when another one is shown meanwhile',async({page})=>{
 await brain(page);await icon(page,'sales').click();await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,old=t.invoke;t.invoke=async(c:string,a:any)=>{if(c==='start_terminal')await new Promise(r=>setTimeout(r,500));return old(c,a);};});
 await page.keyboard.press('F10');await expect(panes(page)).toHaveCount(1);await icon(page,'cart-mobile').click();await expect.poll(async()=>(await started(page)).length,{timeout:8000}).toBe(2);await page.waitForTimeout(900);
 expect((await started(page)).map((a:any)=>a.work)).toEqual(['projects/sales','projects/sales']);await expect(panes(page)).toHaveCount(0);await icon(page,'sales').click();await expect(panes(page)).toHaveCount(2);
});
test('a shell starts in the folder of its project, and Show leads to the right project',async({page})=>{
 await brain(page);await icon(page,'sales').click();await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('New terminal: PowerShell');await page.keyboard.press('Enter');await expect.poll(async()=>(await started(page)).length).toBe(1);expect((await started(page))[0]).toMatchObject({at:'projects/sales',work:null});
 await icon(page,'library').click();await page.keyboard.press('F10');await expect(panes(page)).toHaveCount(2);await items(page).first().click();await expect(panes(page)).toHaveCount(0);
 await say(page,1,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await expect(icon(page,'library')).toHaveAttribute('data-state','waiting',{timeout:6000});await page.keyboard.press('F8');await expect(icon(page,'library')).toHaveAttribute('aria-current','true');await expect(panes(page)).toHaveCount(2);
});
test('the project on the screen and the project of every terminal come back',async({page})=>{
 await brain(page);await icon(page,'cart-mobile').click();await page.keyboard.press('F10');await expect(page.locator('.pane-status:visible')).toHaveText(['Ready','Ready']);await icon(page,'sales').click();await page.waitForTimeout(300);
 const saved=await page.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('ax.session.v1:')).map(([,v])=>JSON.parse(v as string).terminals.map((t:any)=>t.work))[0]);expect(saved).toEqual(['projects/cart-mobile','projects/cart-mobile']);
 await page.reload();await page.locator('#welcome-open').click();await expect(icon(page,'sales')).toHaveAttribute('aria-current','true');await expect(panes(page)).toHaveCount(0);await expect.poll(async()=>(await started(page)).map((a:any)=>a.work)).toEqual(['projects/cart-mobile','projects/cart-mobile']);await icon(page,'cart-mobile').click();await expect(panes(page)).toHaveCount(2);
});
test('restoring a workspace brings the bar too, and closing it takes the bar away',async({page})=>{
 await brain(page,undefined,{},false);await page.locator('#restore-yes').click();await expect(items(page)).toHaveText(['','CM','LI','SA']);await expect(page.locator('#group-head')).toContainText('Whole workspace');
 await icon(page,'sales').click();await expect(page.locator('#group-head')).toContainText('projects/sales');await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Close project');await page.keyboard.press('Enter');await expect(page.locator('#group-rail')).toBeHidden();await expect(page.locator('#group-head')).toBeHidden();
});
test('earlier handoffs stand under their session and open',async({page})=>{
 await brain(page);await icon(page,'library').click();await page.keyboard.press('F10');await expect(panes(page)).toHaveCount(2);const id=(await started(page))[0].id;
 await page.evaluate(id=>{(window as any).fresh=[{id,tokens:1000,point:200000,busy:false,ready:null,missed:false,parts:3}];},id);await expect(page.locator('.ai-fold')).toHaveText('2 handoffs',{timeout:9000});await page.locator('.ai-fold').click();await expect(page.locator('.ai-handoff')).toHaveText([/Handoff 2/,/Handoff 1/]);
 await page.locator('.ai-handoff').last().click();await expect(page.locator('#fresh-dialog details[open]')).toContainText('First part');await page.locator('#fresh-close').click();await page.locator('.ai-fold').click();await expect(page.locator('.ai-handoff')).toHaveCount(0);
});
test('the bar can be arranged, hidden, added to and given its own signs',async({page})=>{
 await brain(page);const a=(await icon(page,'cart-mobile').boundingBox())!,b=(await icon(page,'sales').boundingBox())!;await page.mouse.move(a.x+19,a.y+19);await page.mouse.down();await page.mouse.move(b.x+19,b.y+30,{steps:6});await page.mouse.up();await expect(items(page)).toHaveText(['','LI','SA','CM']);
 await icon(page,'sales').click({button:'right'});await page.locator('[data-command=group-icon]').click();await page.locator('#group-mark').fill('🎙 voice');await page.locator('#group-save').click();await expect(icon(page,'sales')).toHaveText('🎙');
 await icon(page,'library').click({button:'right'});await page.locator('[data-command=group-hide]').click();await expect(icon(page,'library')).toHaveCount(0);
 await page.locator('#group-new').click();await page.locator('#group-folder').fill('../secret');await page.locator('#group-add-save').click();await expect(page.locator('#group-add')).toContainText('Enter a folder inside');await page.locator('#group-folder').fill('nowhere');await page.locator('#group-add-save').click();await expect(page.locator('#group-add')).toContainText('There is no folder nowhere');
 await page.locator('#group-folder').fill('apps\\web\\');await page.locator('#group-add-save').click();await expect(page.locator('#group-head')).toContainText('apps/web');await expect(items(page)).toHaveText(['','🎙','CM','WE']);
});

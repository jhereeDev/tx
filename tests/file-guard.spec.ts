import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const blocked={id:'n1',kind:'blocked',file:'src/cart.ts',session:2,name:'Codex One',owners:[{session:1,name:'Claude One',task:4,revision:2}],message:'',at:1798734600};
const set=(page:Page,v:object)=>page.evaluate(v=>Object.assign((window as any).guard,v),v);
const asked=async(page:Page,action:string)=>(await calls(page,'file_guard')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
async function ready(page:Page,first:object={}){
 await page.addInitScript(first=>{const w=window as any;w.guard={enabled:true,automatic:true,open:2,notices:[],capabilities:[{provider:'claude',mode:'before',detail:'Its edit tools ask TX first.'},{provider:'codex',mode:'after',detail:'It has no way to ask first.'}],limitations:['Commands in a terminal that write files cannot be held back.'],...first};let real:any;
  Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c!=='file_guard')return old(c,a);w.calls.push({c,a});const g=a.given;if(w.failGuard)throw Error(w.failGuard);if(g.action==='enabled'){w.guard.enabled=g.enabled;w.guard.automatic=false;}if(g.action==='allow'||g.action==='dismiss')w.guard.notices=w.guard.notices.filter((n:any)=>n.id!==g.id);
   w.guard.rules??=[];w.guard.proposed??=[];
   if(g.action==='ready'&&!w.guard.rules.some((r:any)=>r.id===g.id))w.guard.rules.push({id:g.id,kind:'ready',text:g.id==='force-push'?'force push':g.id==='delete-folders'?'deleting whole folders':'reading or changing .env'});
   if(g.action==='rule')w.guard.rules.push({id:'r'+w.guard.rules.length,kind:g.kind,text:g.text});
   if(g.action==='drop')w.guard.rules=w.guard.rules.filter((r:any)=>r.id!==g.id);
   if(g.action==='propose')w.guard.proposed.push({id:'p'+w.guard.proposed.length,kind:g.kind,text:g.text});
   if(g.action==='accept'){w.guard.rules.push(...w.guard.proposed);w.guard.proposed=[];}
   if(g.action==='reject')w.guard.proposed=[];
   return structuredClone(w.guard);};real=v;}});},first);
 await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');await expect.poll(async()=>(await asked(page,'view')).length,{timeout:9000}).toBeGreaterThan(0);
}
const open=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Never do this');await page.keyboard.press('Enter');await expect(page.locator('#file-guard-dialog')).toBeVisible();};
test('a held back edit is told once, and only the click of the user lets it through',async({page})=>{
 await ready(page);await set(page,{notices:[blocked]});const toast=page.locator('.toast');await expect(toast).toContainText('Codex One wanted to change src/cart.ts. Claude One has it, so TX held it back.',{timeout:9000});expect(await asked(page,'allow')).toEqual([]);
 await toast.getByRole('button',{name:'Let it edit'}).click();await expect.poll(()=>asked(page,'allow')).toEqual([{action:'allow',id:'n1'}]);await expect(page.locator('#notice')).toContainText('Codex One may change src/cart.ts now');
});
test('an unknown writer is never blamed, and has nothing to allow',async({page})=>{
 await ready(page,{notices:[{...blocked,id:'n2',kind:'changed',session:null,name:'Unknown writer'}]});await expect(page.locator('.toast')).toHaveCount(0);await open(page);const d=page.locator('#file-guard-dialog');
 await expect(d.locator('article')).toContainText('TX cannot tell who changed it');await expect(d.getByRole('button',{name:'Let it edit'})).toHaveCount(0);await d.getByRole('button',{name:'Remove'}).click();await expect(d).toContainText('No AI has wanted a file of another one.');
});
test('the switch, the limits of each AI and an error are shown',async({page})=>{
 await ready(page);await open(page);const d=page.locator('#file-guard-dialog');await expect(d).toContainText('On by itself');await d.locator('#file-guard-on').uncheck();await expect.poll(()=>asked(page,'enabled')).toEqual([{action:'enabled',enabled:false}]);await expect(d.locator('#file-guard-on')).not.toBeChecked();
 await d.getByText('What TX can hold back').click();await expect(d).toContainText('Codex: TX cannot hold it back.');await expect(d).toContainText('cannot be held back');
 await page.evaluate(()=>{(window as any).failGuard='The list is busy.';});await d.locator('#file-guard-on').check();await expect(d.locator('[role=alert]')).toContainText('The list is busy.');
 await page.setViewportSize({width:360,height:640});const box=(await d.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(360);
});

test('a ready rule switches on with one click, and a fault is shown',async({page})=>{
 await ready(page,{fault:'The rule check could not finish, so TX let the work go on.'});await open(page);const d=page.locator('#file-guard-dialog');
 await expect(d).toContainText('This catches mistakes. It is not a lock.');
 await expect(d).toContainText('The rule check could not finish, so TX let the work go on.');
 await d.getByRole('button',{name:'No force push'}).click();await expect.poll(()=>asked(page,'ready')).toEqual([{action:'ready',id:'force-push'}]);
 await expect(d.getByRole('button',{name:'No force push · on'})).toBeDisabled();
 await d.getByText('What TX can hold back').click();await expect(d).toContainText('Codex cannot be held back before it acts');
 await d.locator('#file-guard-kind').selectOption('command');await d.locator('#file-guard-rule').fill('git push --force');await d.getByRole('button',{name:'Add this rule'}).click();
 await expect(d).toContainText('No AI may run git push --force.');
});
test('a proposed rule waits for the user',async({page})=>{
 await ready(page,{proposed:[{id:'p1',kind:'file',text:'secrets'}]});await open(page);const d=page.locator('#file-guard-dialog');
 await expect(d).toContainText('An AI proposed: no AI may change secrets.');
 await d.getByRole('button',{name:'Use this rule'}).click();await expect.poll(()=>asked(page,'accept')).toEqual([{action:'accept'}]);
 await expect(d).toContainText('No AI may change secrets.');
});
test('the palette name matches the window, and the rule fields have names',async({page})=>{
 await ready(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Files two AIs want');await page.keyboard.press('Enter');
 const d=page.locator('#file-guard-dialog');await expect(d).toBeVisible();await expect(d).toContainText('Never do this');
 await expect(d.getByLabel('Kind of rule')).toBeVisible();await expect(d.getByLabel('The rule')).toBeVisible();
});

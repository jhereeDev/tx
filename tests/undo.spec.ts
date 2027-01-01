import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const chat={mode:'filesOnly',text:'Only the files go back. The AI still remembers this prompt.'};
const why=(text:string,code='ready')=>({code,text});
const point=(over={})=>({id:'u1',sessionId:1,copyName:null,created:1798734600,state:'ready',reason:why('You can put back the files.'),ambiguous:false,chat,...over});
const files=[{path:'src/app.ts',change:'modified',eligible:true,selected:true,reason:why('ok')},{path:'src/new.ts',change:'created',eligible:true,selected:true,reason:why('ok')},{path:'README.md',change:'modified',eligible:false,selected:false,reason:why('This file changed again, so TX will leave it.','changed')}];
const ready=async(page:Page,undo:object)=>{await opened(page);await page.evaluate(u=>{(window as any).undo=u;},undo);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Undo a prompt');await page.keyboard.press('Enter');const d=page.locator('#undo-dialog');await expect(d).toBeVisible();return d;};
const applied=async(page:Page)=>(await calls(page,'prompt_undo')).map((c:any)=>c.given).filter((g:any)=>g.action==='apply');

test('the files are shown first, and only the chosen ones go back after one click',async({page})=>{
 const d=await ready(page,{points:[point()],files,result:{state:'done',restored:['src/app.ts'],left:[],undoPointId:'u2',chat,noticePending:true}});
 await d.getByRole('button',{name:'See files'}).click();
 await expect(d.getByRole('button',{name:'Put back 2 files'})).toBeFocused();expect(await applied(page)).toEqual([]);
 await expect(d).toContainText('new, will be removed');await expect(d).toContainText('This file changed again, so TX will leave it.');await expect(d.getByRole('checkbox')).toHaveCount(2);
 await expect(d).toContainText('The AI still remembers this prompt.');
 await d.getByRole('checkbox',{name:/new\.ts/}).uncheck();await d.getByRole('button',{name:'Put back 1 file'}).click();
 await expect(d.getByRole('status')).toContainText('1 file put back');await expect(d.getByRole('status')).toContainText('TX tells it with your next prompt');
 expect(await applied(page)).toEqual([{action:'apply',previewId:'p-u1',paths:['src/app.ts'],confirmed:true}]);
});
test('an undo can be undone, again with the files shown first',async({page})=>{
 const d=await ready(page,{points:[point()],files,result:{state:'done',restored:['src/app.ts'],left:[{path:'src/new.ts',reason:why('This file changed again.')}],undoPointId:'u2',chat,noticePending:false}});
 await d.getByRole('button',{name:'See files'}).click();await d.locator('#undo-apply').click();
 await expect(d.getByRole('status')).toContainText('src/new.ts stays as it is. This file changed again.');
 await d.getByRole('button',{name:'Undo this again'}).click();await d.getByRole('button',{name:'Put back 2 files'}).click();
 await expect.poll(async()=>(await applied(page)).map((g:any)=>g.previewId)).toEqual(['p-u1','p-u2']);
});
test('with several AIs in one folder nothing is chosen, and TX says why',async({page})=>{
 const d=await ready(page,{points:[point({ambiguous:true})],files:files.map(f=>({...f,selected:false}))});
 await d.getByRole('button',{name:'See files'}).click();
 await expect(d).toContainText('TX cannot tell which AI changed these files.');await expect(d.getByRole('button',{name:'Choose a file first'})).toBeDisabled();
 await d.getByRole('checkbox',{name:/app\.ts/}).check();await expect(d.getByRole('button',{name:'Put back 1 file'})).toBeEnabled();
});
test('a prompt that cannot be undone says why and has no button',async({page})=>{
 const d=await ready(page,{points:[point({state:'unavailable',reason:why('This AI is still working.','busy')})]});
 await expect(d).toContainText('This AI is still working.');await expect(d.getByRole('button',{name:'See files'})).toHaveCount(0);
});
test('nothing to undo yet, and a refusal, are told plainly',async({page})=>{
 const d=await ready(page,{points:[]});await expect(d).toContainText('No prompt to undo yet.');
 await page.keyboard.press('Escape');await page.evaluate(()=>{(window as any).undo={fail:'The folder could not be read.'};});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Undo a prompt');await page.keyboard.press('Enter');
 await expect(page.locator('#undo-dialog').getByRole('alert')).toHaveText('The folder could not be read.');
});
test('TX remembers the files before a prompt is sent, and a failure there never stops the prompt',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(1);
 await page.evaluate(()=>{(window as any).undo={fail:'broken'};});
 await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('hi');await page.keyboard.press('Enter');
 await expect.poll(async()=>(await calls(page,'prompt_undo')).filter((c:any)=>c.given.action==='beforePrompt').length).toBe(1);
 await expect.poll(async()=>(await calls(page,'terminal_write')).map((c:any)=>c.data).join('')).toContain('\r');
});
for(const width of [1200,380])test(`it fits a window of ${width}`,async({page})=>{
 await page.setViewportSize({width,height:760});const d=await ready(page,{points:[point(),point({id:'u0',created:1798734000})],files:[...files,{...files[0],path:'src/a/very/long/folder/name/that/goes/on/and/on/component-with-a-long-name.test.ts'}]});
 await d.locator('article').first().getByRole('button',{name:'See files'}).click();await expect(d.locator('#undo-apply')).toBeVisible();
 expect(await d.evaluate(e=>[...e.querySelectorAll('.undo *')].filter(x=>x.getBoundingClientRect().right>e.getBoundingClientRect().right).length)).toBe(0);
 const tick=await d.getByRole('checkbox').first().boundingBox(),name=await d.locator('.undo-file strong').first().boundingBox();expect(Math.abs(tick!.y-name!.y)).toBeLessThan(8);expect(tick!.x).toBeLessThan(name!.x);
 await page.screenshot({path:`test-results/undo-${width}.png`});
});

for(const response of [{fail:'TX cannot read this AI conversation.'},{before:{pointId:null,state:'unavailable',reason:{code:'captureUnavailable',text:'Saving this prompt took too long.'}}}])test(`capture refusal is visible: ${JSON.stringify(response)}`,async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(1);
 await page.evaluate(r=>{(window as any).undo=r;},response);
 await expect(page.locator('.pane-status')).toHaveText('Ready');await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('hi');await page.keyboard.press('Enter');
 await expect(page.getByText('This prompt cannot be undone: '+(response.fail??response.before!.reason.text),{exact:true})).toBeVisible();
 await expect.poll(async()=>(await calls(page,'terminal_write')).map((c:any)=>c.data).join('')).toContain('\r');
});

test('a capture failure during terminal delivery is shown without dropping input',async({page})=>{
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText('Ready');
 await page.evaluate(()=>{const i=(window as any).__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(c:string,a:any)=>{const result=await old(c,a);return c==='terminal_write'&&a.data.includes('\r')?'Saving the files took too long.':result;};});
 await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('hi');await page.keyboard.press('Enter');
 await expect(page.getByText('This prompt cannot be undone: Saving the files took too long.',{exact:true})).toBeVisible();
 await expect.poll(async()=>(await calls(page,'terminal_write')).map((c:any)=>c.data).join('')).toContain('hi\r');
 // Said once, not at every prompt.
 await page.getByText('This prompt cannot be undone').evaluate(e=>{e.textContent='';});await page.locator('.xterm-helper-textarea').first().focus();await page.keyboard.type('again');await page.keyboard.press('Enter');
 await expect.poll(async()=>(await calls(page,'terminal_write')).map((c:any)=>c.data).join('')).toContain('again\r');await page.waitForTimeout(300);await expect(page.getByText('This prompt cannot be undone')).toHaveCount(0);
});

test('files that were put back are told as that, not as a typed prompt',async({page})=>{
 const d=await ready(page,{points:[point({id:'u2',undo:true}),point({state:'applied',reason:why('You put the files of this prompt back.','applied')})]});
 await expect(d.locator('[data-point="u2"]')).toContainText('You put files back');await expect(d.locator('[data-point="u1"]')).toContainText('You put the files of this prompt back.');
});

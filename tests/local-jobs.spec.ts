import {expect,test} from '@playwright/test';
import {opened,calls} from './shell-fixture';
test('local opens on drafts, displays source as text and cancels without sending or saving',async({page})=>{
 await opened(page,{accounts:2});
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});if(a.given.action==='jobs')return{jobs:[{id:1,kind:'summary',text:'EXACT <img src=x onerror=alert(1)>',source:{project:'p',id:'task:r1'},status:'draft',draft:'<script>evil()</script>'},{id:2,kind:'document',text:'original',source:{project:'p',id:'task:r2'},status:'queued'}],availability:'',task_enabled:false};return{};};});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');
 const dialog=page.locator('#local-results');await expect(dialog).toBeVisible();await expect(dialog.locator('textarea')).toHaveCount(0);await expect(dialog).toContainText('<script>evil()</script>');await expect(dialog).toContainText('What this came from');await dialog.locator('summary').first().click();await expect(dialog).toContainText('EXACT <img src=x onerror=alert(1)>');await expect(dialog).toContainText('Summary');await expect(dialog).toContainText('Ready to read');await expect(dialog.locator('img,script')).toHaveCount(0);
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect.poll(async()=> (await calls(page,'local_ai')).some((c:any)=>c.given.action==='cancel'&&c.given.id===2)).toBe(true);
 expect(await calls(page,'terminal_write')).toEqual([]);expect((await calls(page,'reader')).filter((c:any)=>c.given?.action==='keep')).toEqual([]);
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await expect(dialog).toHaveCount(0);
});
test('missing Ollama is one quiet line in the draft viewer',async({page})=>{
 await opened(page,{accounts:2});await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>c==='local_ai'?{jobs:[],availability:'Local AI: Ollama is not running.',task_enabled:false}:old(c,a);});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await expect(page.locator('#local-results [role=status]')).toHaveText('The local helper is not running. Open Set up local AI.');await expect(page.locator('#local-results textarea')).toHaveCount(0);
});

const finishedTask=(over:object={})=>({id:'t1',sessionId:1,accountId:'c1',builder:'Claude One',provider:'claude',runtime:'native',revision:'r1',stopGeneration:1,state:'prepared',taskRevision:1,reason:{code:'',text:''},at:1,updated:1,request:{text:'Rename cart.ts.',sourceId:'m1',at:1,origin:'user',complete:true},corrections:[],capture:{complete:true,missing:[],source:'transcript',finished:true},capability:{mode:'automatic',reason:{code:'',text:''}},claims:{text:'Renamed the file.',sourceId:'a1',verified:false},attemptedBehaviours:[],proofIds:[],budget:{attempts:0,repairs:0,startedAt:null,deadlineAt:null},mixedChanges:false,claimedFiles:['a.ts'],...over});
const records=(tasks:object[])=>({version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks,running:false,events:[]});
test('a finished task starts local drafts by itself, and an unfinished task does not',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='view')return{running:true,models:['qwen3.5:4b'],skills:[],folder:'C:\\skills',hears:false,setup:{model:'qwen3.5:4b',whisper:'',speech:''}};if(g.action==='jobs')return{jobs:w.localJobs??[],availability:'',task_enabled:false};if(g.action==='finished'){w.localJobs=[{id:1,kind:'summary',text:g.text,source:g.source,status:'draft',draft:'The cart file was renamed.'},{id:2,kind:'document',text:g.files?.[0]?.text??'',source:{...g.source,path:g.files?.[0]?.path},status:'draft',draft:'This file holds the cart values.'}];return{summary:{accepted:true}};}return{};};});
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask({capture:{complete:true,missing:[],source:'transcript',finished:false}})]));
 await page.waitForTimeout(2500);
 expect((await calls(page,'local_ai')).map((a:any)=>a.given).filter((g:any)=>g.action==='finished')).toEqual([]);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask()]));
 await expect.poll(async()=>(await calls(page,'local_ai')).map((a:any)=>a.given).filter((g:any)=>g.action==='finished'),{timeout:8000}).toHaveLength(1);
 const [done]= (await calls(page,'local_ai')).map((a:any)=>a.given).filter((g:any)=>g.action==='finished');
 expect(done.source.project).toBeTruthy();expect(done.source.taskId).toBe('t1');expect(done.source.revision).toBe('r1');
 expect(done.text).toContain('Rename cart.ts.');expect(done.text).toContain('Renamed the file.');
 expect(done.files).toEqual([]);expect(done.text).toContain('a.ts');expect(await calls(page,'read_file')).toEqual([]);
 expect(await calls(page,'terminal_write')).toEqual([]);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');
 const dialog=page.locator('#local-results');await expect(dialog).toContainText('The cart file was renamed.');await expect(dialog).toContainText('Summary');await expect(dialog).toContainText('Notes on a file');
 await expect(dialog).not.toContainText('summary · draft');
 await expect.poll(async()=>page.locator("#local-results").evaluate(el=>getComputedStyle(el).opacity)).toBe("1");
 await page.screenshot({path:"/tmp/tx-local-drafts-1380.png"});
 await page.setViewportSize({width:360,height:740});await page.screenshot({path:'/tmp/tx-local-drafts-360.png'});
 const box=await dialog.boundingBox();expect(box!.width).toBeLessThanOrEqual(360);
});

const readyView={running:true,models:['qwen3.5:4b'],skills:[],folder:'C:\\skills',hears:false,setup:{model:'qwen3.5:4b',whisper:'',speech:''}};
const unsetView={running:false,models:[],skills:[],folder:'C:\\skills',hears:false,setup:{model:'',whisper:'',speech:''}};
async function mockLocal(page:import('@playwright/test').Page,ready=true){
 await page.evaluate(({ready,readyView,unsetView})=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.localReady=ready;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='view')return w.localReady?readyView:unsetView;if(g.action==='jobs')return{jobs:w.localJobs??[],availability:'',task_enabled:false};if(g.action==='finished'){w.localJobs=[{id:1,kind:'summary',text:g.text,source:g.source,status:'draft',draft:'A short note.'}];return{summary:{accepted:true}};}return{};};},{ready,readyView,unsetView});
}
const localCalls=(page:import('@playwright/test').Page,action:string)=>calls(page,'local_ai').then(all=>all.map((a:any)=>a.given).filter((g:any)=>g.action===action));

test('finished drafts send file names only, never file contents, and never call read_file',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page);await page.waitForTimeout(2500);
 await page.evaluate(()=>{(window as any).disk['.env']='SECRET=1';(window as any).disk['id_rsa']='KEY';(window as any).disk['cert.pem']='PEM';(window as any).disk['store.key']='KEY';(window as any).disk['credentials.json']='{}';});
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask({claimedFiles:['a.ts','.env','id_rsa','cert.pem','store.key','credentials.json','secrets.txt']})]));
 await expect.poll(async()=>(await localCalls(page,'finished')).length,{timeout:8000}).toBe(1);
 const [done]=await localCalls(page,'finished');
 expect(done.files).toEqual([]);
 expect(done.text).toContain('a.ts');
 for(const name of ['.env','id_rsa','cert.pem','store.key','credentials.json','secrets.txt'])expect(done.text).not.toContain(name);
 expect(await calls(page,'read_file')).toEqual([]);
});

test('switching project or a missing task list deletes no drafts',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page);await page.waitForTimeout(2500);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask()]));
 await expect.poll(async()=>(await localCalls(page,'finished')).length,{timeout:8000}).toBe(1);
 await page.evaluate(v=>{(window as any).records=v;},records([]));
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'forget')).toEqual([]);
 await page.evaluate(()=>{(window as any).pick='C:\\other';document.getElementById('close-project')!.click();});
 await expect(page.locator('#workspace-name')).toContainText('No project open');
 await page.locator('#welcome-open').click();
 await expect(page.locator('#workspace-name')).toContainText('other');
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'forget')).toEqual([]);
});

test('old finished tasks stay undrafted at the first start after set-up, and a restart does not draft them again',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page,false);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask()]));
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'finished')).toEqual([]);
 await page.evaluate(()=>{(window as any).localReady=true;});
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'finished')).toEqual([]);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask(),finishedTask({id:'t2',revision:'r2',request:{text:'Add a total.',sourceId:'m2',at:2,origin:'user',complete:true}})]));
 await expect.poll(async()=>(await localCalls(page,'finished')).map((g:any)=>g.source.taskId),{timeout:8000}).toEqual(['t2']);
 await page.reload();
 await opened(page,{accounts:2});await mockLocal(page,true);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask(),finishedTask({id:'t2',revision:'r2',request:{text:'Add a total.',sourceId:'m2',at:2,origin:'user',complete:true}})]));
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'finished')).toEqual([]);
});

test('a text that is too long is skipped once, with a plain reason in the window',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page);await page.waitForTimeout(2500);
 const long='Rename cart.ts. '+'x'.repeat(20000);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask({request:{text:long,sourceId:'m1',at:1,origin:'user',complete:true}})]));
 await page.waitForTimeout(5000);
 expect(await localCalls(page,'finished')).toEqual([]);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');
 await expect(page.locator('#local-results')).toContainText('too long');
 await page.locator('#local-results-close').click();
 await page.evaluate(v=>{(window as any).records={...v,sequence:2};},records([finishedTask({request:{text:long,sourceId:'m1',at:1,origin:'user',complete:true}})]));
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'finished')).toEqual([]);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');
 await expect(page.locator('#local-results')).toContainText('too long');
});

test('without named files the draft says nothing about files and does not use git_changes as a stand-in',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page);await page.waitForTimeout(2500);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask({claimedFiles:[]})]));
 await expect.poll(async()=>(await localCalls(page,'finished')).length,{timeout:8000}).toBe(1);
 const [done]=await localCalls(page,'finished');
 expect(done.text).not.toContain('Changed files');
 expect(done.text).not.toContain('a.ts');
 expect(done.files).toEqual([]);
 expect(await calls(page,'read_file')).toEqual([]);
});

test('nothing is drafted when local AI is not set up',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page,false);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask()]));
 await page.waitForTimeout(2500);
 expect(await localCalls(page,'finished')).toEqual([]);
 expect(await localCalls(page,'enqueue')).toEqual([]);
 expect(await calls(page,'read_file')).toEqual([]);
});

test('only the user Forget deletes that task, and only that task',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;w.records={version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[],running:false,events:[]};});
 await opened(page,{accounts:2});await mockLocal(page);await page.waitForTimeout(2500);
 await page.evaluate(v=>{(window as any).records=v;},records([finishedTask(),finishedTask({id:'t2',revision:'r2',request:{text:'Add a total.',sourceId:'m2',at:2,origin:'user',complete:true}})]));
 await expect.poll(async()=>(await localCalls(page,'finished')).length,{timeout:8000}).toBe(2);
 await page.locator('#challenge-open').click();
 await page.locator('[data-record=t1] .record-head').click();
 await page.getByRole('button',{name:'Forget',exact:true}).click();
 await page.getByRole('button',{name:'Forget these words?'}).click();
 await expect.poll(async()=>(await localCalls(page,'forget')).map((g:any)=>g.taskId)).toEqual(['t1']);
});

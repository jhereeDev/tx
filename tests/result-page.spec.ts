import {test,expect,type Page} from '@playwright/test';
import {calls,say,opened} from './shell-fixture';
import {explained,kind,report} from '../src/result-page';
const BOX='\x1b[?2004h\x1b[2J\x1b[H'+'─'.repeat(40)+'\r\n❯ \r\n'+'─'.repeat(40)+'\r\n';
const task=(over:object={}):any=>({id:'t1',sessionId:1,builder:'Claude One',provider:'claude',revision:'r1',stopGeneration:2,state:'prepared',taskRevision:7,reason:'',at:1798434000,updated:1798434000,request:{text:'Add a <b>coupon</b> to the cart\nOne per customer',complete:true},corrections:[],capture:{complete:true,missing:[],finished:true},capability:{mode:'automatic',reason:''},claims:null,attemptedBehaviours:[],proofIds:[],budget:{attempts:0,repairs:0,startedAt:null,deadlineAt:null},mixedChanges:false,...over});
const view=(t:object)=>({version:1,sequence:1,project:'p',policy:null,proposal:null,capabilities:[],tasks:[t],running:false,events:[]});
const started=async(page:Page)=>Number((await calls(page,'start_terminal'))[0]?.id??1);
async function show(page:Page,over:object={},more:()=>void=()=>{}){await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.pane-status').first()).toHaveText('Ready');await page.evaluate(more);await page.evaluate(v=>{(window as any).records=v;},view(task({sessionId:await started(page),...over})));await expect.poll(async()=>(await calls(page,'task_records')).length,{timeout:8000}).toBeGreaterThan(2);await page.locator('#challenge-open').click();await page.getByRole('button',{name:'See the result'}).click();await expect(page.locator('#result-dialog')).toBeVisible();}
const part=(page:Page,name:string)=>page.locator(`#result-dialog [data-part=${name}]`);

test('the file that explains the change comes first, what a tool made comes last',()=>{
 const files=['package-lock.json','tests/cart.test.ts','src/data.ts','README.md','src/cart.ts','src/a.ts','package.json','dist/app.js'].map(path=>({path,status:'M'}));
 expect(explained(files,'I changed `src/cart.ts` so it works; package-lock.json too. See data.ts?').map(f=>f.path)).toEqual(['src/cart.ts','src/data.ts','src/a.ts','README.md','tests/cart.test.ts','package.json','package-lock.json','dist/app.js']);
 expect(explained([{path:'x/index.ts',status:'M'},{path:'y/index.ts',status:'M'}],'index.ts').map(f=>f.kind)).toEqual(['code','code']);expect(explained([{path:'a.ts',status:'M'}],'data.ts').map(f=>f.kind)).toEqual(['code']);expect(explained([],'')).toEqual([]);
 expect(['src/latest.ts','contest/x.ts','.env','Cargo.lock','src/a_test.go','docs/x.md'].map(kind)).toEqual(['code','code','settings','made','test','text']);
});
test('nothing is called tested that no test ran for, and something always stays for the user',()=>{
 const none=report(task());expect(none.tested).toEqual([]);expect(none.unchecked[0]).toContain('No other AI');expect(none.unchecked.at(-1)).toContain('Only you');
 const some=report(task({state:'broken',reason:{code:'',text:'Works twice'},proofIds:['p'],budget:{attempts:1},attemptedBehaviours:[{phase:'blind',text:'Use twice',evidenceRunIds:['a']},{phase:'blind',text:'Rename',evidenceRunIds:[]}]}));expect(some).toMatchObject({tested:['Use twice'],failed:['Works twice']});expect(some.unchecked).toContain('Rename (no test ran)');
});
test('the page shows the four parts as text, and yes leads to the commit with the user’s words',async({page})=>{
 await show(page,{claims:{text:'Changed b.ts <img src=x>'}});await expect(page.locator('#result-dialog h2')).toHaveText('Add a <b>coupon</b> to the cart');await expect(part(page,'changed').locator('.result-file').first()).toContainText('b.ts');await expect(part(page,'changed')).toContainText('not committed yet');await expect(page.locator('#result-dialog img')).toHaveCount(0);
 await expect(part(page,'failed')).toContainText('nothing was tested');await part(page,'ask').getByRole('button',{name:'Yes, I wanted this'}).click();await expect(part(page,'ask')).toContainText('You said yes');await page.evaluate(()=>{(window as any).gitControl=async(q:any)=>q.action==='status'?{branch:'main',unborn:false,detached:false,upstream:null,ahead:null,behind:null,operation:null,files:[{path:'b.ts',index:' ',worktree:'M',conflict:false}]}:{remotes:[]};});
 await part(page,'ask').getByRole('button',{name:'Commit it…'}).click();await expect(page.locator('#git-message')).toHaveValue('Add a <b>coupon</b> to the cart');
});
test('no sends the words to the AI that built it, with Enter',async({page})=>{
 await show(page);await say(page,0,BOX);await part(page,'ask').getByRole('button',{name:'No, change it'}).click();await expect(page.locator('#result-words')).toBeFocused();await expect(page.getByRole('button',{name:'Send to Claude One'})).toBeDisabled();await page.locator('#result-words').fill('Only one per day');await page.getByRole('button',{name:'Send to Claude One'}).click();
 await expect.poll(async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join(''),{timeout:9000}).toMatch(/Only one per day[\s\S]*\r$/);await expect(page.locator('#result-dialog')).toHaveCount(0);
});
test('an AI that cannot take the words keeps them in the page',async({page})=>{
 await show(page,{sessionId:9999});await part(page,'ask').getByRole('button',{name:'No, change it'}).click();await page.locator('#result-words').fill('Stay');await page.getByRole('button',{name:'Send to Claude One'}).click();await expect(page.locator('#result-dialog .ax-dialog-error')).toContainText('Your words stay here');await expect(page.locator('#result-words')).toHaveValue('Stay');
});
test('with a checkpoint from before, only what came after is listed, and a click opens it',async({page})=>{
 await show(page,{},()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c==='checkpoints'){const g=a.given;if(g.action==='list')return[{id:'k0',tree:'aa11',at:1798433000,label:'Older'},{id:'k1',tree:'bb22',at:1798433999,label:'Before you asked'},{id:'k2',tree:'cc33',at:1798439999,label:'Later'}];if(g.action==='changes'){w.from=g.tree;return[{path:'a.ts',status:'M'}];}if(g.action==='compare')return{original:'x\n',current:'y\n',existed:true,exists:true,review:'r'};}return old(c,a);};});
 await expect(part(page,'changed')).toContainText('Since you asked');await expect(page.locator('.result-file')).toHaveCount(1);expect(await page.evaluate(()=>(window as any).from)).toBe('bb22');await page.locator('.result-file').click();await expect(page.locator('#source-title')).toContainText('since a checkpoint');
});
for(const [w,h] of [[1380,860],[380,700]])test(`the page fits ${w}`,async({page})=>{
 await show(page,{state:'broken',reason:{code:'',text:'The coupon works twice when the page is loaded again.'},proofIds:['p1'],budget:{attempts:2,repairs:1,startedAt:1,deadlineAt:2},claims:{text:'The cart now takes one coupon. See b.ts.'},attemptedBehaviours:[{phase:'blind',text:'Use the same coupon twice',evidenceRunIds:['a']},{phase:'claims',text:'Coupon with a space at the end',evidenceRunIds:[]}]});
 await page.setViewportSize({width:w,height:h});await page.waitForTimeout(400);expect(await page.locator('#result-dialog').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);await page.screenshot({path:`test-results/result-${w}.png`});
});

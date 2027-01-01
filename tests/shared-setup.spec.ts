import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
const open=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Rules and tools for all AIs');await page.keyboard.press('Enter');const d=page.locator('#shared-setup-dialog');await expect(d).toBeVisible();return d;};
const ask=(page:Page,id:string,args:object={},over:object={})=>page.evaluate(([id,args,over])=>{const w=window as any,entry=w.catalogue.find((a:any)=>a.id===id);if(!entry)throw Error('Not published: '+id);w.asks_=[...(w.asks_??[]),{request:'r'+((w.n=(w.n??0)+1)),id,label:entry.label,args,why:'You asked me to',from:{id:1,name:'Claude One'},level:entry.level,expires:Math.floor(Date.now()/1000)+600,...over as object}];},[id,args,over] as const);
const kept=(page:Page)=>page.evaluate(()=>(window as any).shared);

test('a ready rule and an own one are kept, and can go again',async({page})=>{
 await opened(page);const d=await open(page);
 await d.getByLabel('Ask me before you delete files.').check();
 await d.getByLabel('Your own rule',{exact:true}).fill('Use Taglish with me.');await page.keyboard.press('Enter');
 await expect(d.getByText('Use Taglish with me.')).toBeVisible();await expect(d.locator('#shared-rule')).toHaveValue('');await expect(d.locator('#shared-rule')).toBeFocused();
 expect((await kept(page)).rules).toEqual(['Ask me before you delete files.','Use Taglish with me.']);
 await d.getByRole('button',{name:'Remove the rule: Use Taglish with me.'}).click();await d.getByLabel('Ask me before you delete files.').uncheck();
 await expect.poll(async()=>(await kept(page)).rules).toEqual([]);
});
test('a ready connection takes one click, shows what it is, and can be switched off and removed',async({page})=>{
 await opened(page);const d=await open(page);
 await d.getByRole('button',{name:'Connect A browser'}).click();
 await expect(d.getByText('npx -y @playwright/mcp@latest')).toBeVisible();await expect(d.getByRole('button',{name:'Connect A browser'})).toHaveCount(0);
 await d.getByRole('checkbox',{name:/A browser/}).uncheck();await expect.poll(async()=>(await kept(page)).connections[0].on).toBe(false);
 await d.getByRole('button',{name:'Remove A browser'}).click();await expect(d.getByRole('button',{name:'Connect A browser'})).toBeVisible();
 await expect(d.getByText('Grok gets these connections through its launch plugin')).toBeVisible();
});
test('a refusal is shown, and the switch goes back',async({page})=>{
 await opened(page);const d=await open(page);await page.evaluate(()=>{(window as any).failShared='The disk is full.';});
 const rule=d.getByLabel('Answer in plain, short words.');await rule.click();
 await expect(d.getByRole('alert')).toHaveText('The disk is full.');await expect(rule).not.toBeChecked();
});
test('open AIs keep what they started with, and the window says so',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);
 const d=await open(page);await expect(d.getByText('The 2 already open keep what they started with.')).toBeVisible();
});
for(const size of [{width:1280,height:800},{width:560,height:760}])test(`nothing runs over at ${size.width}`,async({page})=>{
 await page.setViewportSize(size);await opened(page);await page.evaluate(()=>{(window as any).shared={rules:['Ask me before you delete files.','a'.repeat(300)],connections:[{name:'long',label:'Long one',command:'node',args:['/home/me/'+'folder/'.repeat(40)],url:'',variables:['LONG_KEY'],on:true},{name:'linear',label:'Linear',command:'',args:[],url:'https://mcp.linear.app/mcp',variables:[],on:false}]};});
 const d=await open(page);await expect(d.getByText('Long one')).toBeVisible();
 // Both at the same moment: the window still moves while it opens.
 const word=(await d.getByText('Answer in plain, short words.').elementHandle())!,off=await d.getByLabel('Answer in plain, short words.').evaluate((box,word)=>{const a=box.getBoundingClientRect(),b=(word as Element).getBoundingClientRect();return Math.abs(a.y+a.height/2-b.y-b.height/2);},word);expect(off).toBeLessThan(4);
 expect(await d.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);
 for(const b of await d.getByRole('button').all())expect(await b.evaluate(e=>e.getBoundingClientRect().height)).toBeLessThan(40);
 await page.screenshot({path:`test-results/shared-${size.width}.png`});
});

test('an AI can propose a program for all AIs, and only a click of the user adds it',async({page})=>{
 await opened(page,{accounts:2});await page.keyboard.press('F10');const given=async(action:string)=>(await calls(page,'terminal_control')).map((a:any)=>a.given).filter((g:any)=>g.action===action);
 await expect.poll(async()=>(await given('publish')).length,{timeout:15000}).toBeGreaterThan(0);
 await ask(page,'connect-program',{name:'figma',program:'npx',arguments:'-y\nfigma-mcp'});
 const card=page.locator('.control-card');await expect(card).toContainText('figma runs: npx -y figma-mcp',{timeout:6000});await expect(card).toContainText('Say yes only if you know who made it');
 expect(await kept(page)?.then(k=>k?.connections??[])).toEqual([]);
 await page.waitForTimeout(800);await card.getByRole('button',{name:'Yes, do it'}).click();
 await expect.poll(async()=>(await kept(page))?.connections?.[0]).toMatchObject({name:'figma',command:'npx',args:['-y','figma-mcp'],on:true});
});

 test('Codex connection sign-in opens only its account terminal and status comes from the CLI',async({page})=>{
 await opened(page,{accounts:4});const d=await open(page);await d.getByRole('button',{name:'Connect Linear'}).click();
 await d.getByLabel('Connection account').selectOption('x2');
 await d.getByRole('button',{name:'Sign in to Linear with Codex Two',exact:true}).click();
 await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(1);
 expect((await calls(page,'start_terminal'))[0]).toMatchObject({accountId:'x2',profile:'codex',login:true,mcpLogin:'linear',args:[]});
 expect(await calls(page,'terminal_write')).toEqual([]);await expect(d).not.toBeVisible();await open(page);
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=(c:string,a:any)=>c==='shared_connection_status'?Promise.resolve({state:'signedIn',text:'Codex reports that this connection is signed in.'}):old(c,a);});
 await d.getByRole('button',{name:'Check Linear sign-in',exact:true}).click();await expect(d.getByText(/Codex reports that this connection is signed in/)).toBeVisible();
 await d.getByLabel('Connection account').selectOption('c1');await expect(d.getByRole('button',{name:/Sign in to Linear/})).toHaveCount(0);await expect(d.getByText(/Check \/mcp inside this AI/)).toBeVisible();
 });

test('a status-check failure stays unknown and does not launch an AI',async({page})=>{
 await opened(page,{accounts:4});const d=await open(page);await d.getByRole('button',{name:'Connect Linear'}).click();
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.__TAURI_INTERNALS__.invoke=(c:string,a:any)=>c==='shared_connection_status'?Promise.reject(Error('fixture-private-error')):old(c,a);});
 await d.getByRole('button',{name:'Check Linear sign-in',exact:true}).click();await expect(d.getByText(/TX could not check this connection/)).toBeVisible();await expect(d).not.toContainText('fixture-private-error');expect(await calls(page,'start_terminal')).toEqual([]);
});

test('finishing a connection login does not start an AI or claim account login',async({page})=>{
 await opened(page,{accounts:4});const d=await open(page);await d.getByRole('button',{name:'Connect Linear'}).click();
 await page.evaluate(()=>{(window as any).instantLogin=true;});
 await d.getByRole('button',{name:'Sign in to Linear with Codex One',exact:true}).click();
 await page.waitForTimeout(700);expect((await calls(page,'start_terminal')).length).toBe(1);await expect(page.locator('#notice')).not.toContainText('is signed in.');
});

test('shared settings say that keys do not belong there',async({page})=>{
 await opened(page);const d=await open(page);
 await expect(d).toContainText('Never put a key or password here. TX cannot recognize every one.');
});
test('unusable saved shared entries are reported to the user',async({page})=>{
 await opened(page);await page.evaluate(()=>{(window as any).shared={rules:[],connections:[],left_out:2};});const d=await open(page);
 await expect(d).toContainText('2 saved entries could not be used');
});

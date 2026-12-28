import {test,expect,type Page} from '@playwright/test';
import {build} from 'vite';
import {readFileSync} from 'node:fs';
const files=new Map<string,string>();
test.beforeAll(async()=>{
 const main=readFileSync('src/main.ts','utf8');
 const begin=main.indexOf('async function closeEditorTabs('),end=main.indexOf('function filePathText(',begin);
 if(begin<0||end<begin)throw Error('The guarded bulk-close handler is missing.');
 const entry=`
 import {bindContextMenu,openContextMenu} from './src/context-menu';
 import {createTerminals} from './src/terminals';
 import {createExplorer} from './src/explorer';
 const w=window;w.calls=[];w.notices=[];w.acted=[];w.answer=true;
 w.mountMenu=()=>bindContextMenu(document.querySelector('#target'),()=>({label:'Test actions',notice:e=>w.notices.push(String(e)),items:[
  {id:'disabled',label:'Disabled',enabled:()=>false},
  {id:'first',label:'First',enabled:()=>!w.stale,run:()=>w.acted.push('first')},
  {separator:true},{id:'more',label:'More',children:()=>[{id:'child',label:'Child',run:()=>w.acted.push('child')}]},
  {id:'failure',label:'Failure',run:async()=>{throw Error('Action failed');}}
 ]}));w.mountMenu();
 w.mountTree=()=>{const tree=createExplorer(document.querySelector('#tree'),{list:async()=>({entries:[{path:'folder',name:'folder',directory:true},{path:'a.ts',name:'a.ts',directory:false}],truncated:false}),open:e=>w.opened=e.path,select:()=>{},menu:(entry,target,event)=>{w.treeTarget=entry?.path??'empty';openContextMenu({target,items:[{id:'tree-action',label:'Tree action',run:()=>{}}]});}});tree.refresh();return tree;};
 w.mountTerminals=()=>w.terminals=createTerminals(document.querySelector('#host'),document.querySelector('#tabs'),{
  workspace:()=>'/workspace',notice:e=>w.notices.push(String(e)),changed(){},activity(){},openFile(){},
  confirm:async m=>{w.question=m;if(w.holdConfirm)await new Promise(r=>w.releaseConfirm=r);return w.answer;},
  onNewTerminal:()=>{w.newTerminal=true;},canStart:()=>true,canSplitAccount:()=>false,
  onToggleMaximized:()=>w.maximized=!w.maximized,isMaximized:()=>!!w.maximized,...w.panelHooks
 },()=>({terminal:{maxSessions:8,scrollback:100,profiles:[]}}));
 w.mountBatch=()=>{
  let root='project',closing=false,switching=false,sourceRequest=0;
  const saves=new Set();const records=new Map([['a',{key:'a',path:'a.ts',version:1,dirty:true}],['b',{key:'b',path:'b.ts',version:1,dirty:true}],['c',{key:'c',path:'c.ts',version:1,dirty:false}]]);
  const editor={snapshot:key=>records.has(key)?{...records.get(key)}:undefined,close:key=>{records.delete(key);w.closedTabs.push(key);},current:()=>records.size?'c':'',focus:()=>{}};
  const $=()=>document.querySelector('#tabs'),notice=m=>w.notices.push(String(m));
  const confirmDiscard=async text=>{w.confirmed=text;if(w.holdConfirm)await new Promise(r=>w.releaseConfirm=r);return w.answer;};
  ${main.slice(begin,end)}
  w.closedTabs=[];w.batch={close:closeEditorTabs,records,saves,switchRoot:()=>root='other'};
 };
 `;
 const result:any=await build({configFile:false,logLevel:'error',build:{write:false,minify:false,rollupOptions:{input:'virtual:menu-tests',output:{entryFileNames:'entry.js'}}},plugins:[{name:'menu-tests',resolveId:id=>id==='virtual:menu-tests'?process.cwd()+'/virtual-menu-tests.ts':null,load:id=>id.endsWith('virtual-menu-tests.ts')?entry:null}]});
 for(const output of result.output)files.set('/'+output.fileName,String(output.code??output.source));
});
test.beforeEach(async({page})=>{
 await page.addInitScript(()=>{
  const w=window as any;let next=0;
  w.__TAURI_INTERNALS__={transformCallback:()=>++next,unregisterCallback(){},async invoke(command:string,args:any){
   w.calls.push({command,args});if(command==='windows_build_number')return null;
   if(command==='stop_terminal')return {state:'stopped',warning:null,cleanupConfirmed:!w.failCleanup};return null;
  }};
  Object.defineProperty(navigator,'clipboard',{value:{writeText:async(text:string)=>{w.copied=text;},readText:async()=>{if(w.clipboardError)throw Error('Clipboard unavailable');return w.paste??'';}}});
 });
 await page.route('http://menu.test/**',route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><head>'+[...files.keys()].filter(p=>p.endsWith('.css')).map(p=>`<link rel="stylesheet" href="${p}">`).join('')+'</head><body><button id="target">Target</button><button id="outside" style="position:absolute;right:10px;top:10px">Outside</button><div id="tree"></div><div id="tabs"></div><div id="host" style="height:500px;width:900px"></div><style>.terminal-pane{height:350px}.terminal-instance{height:300px}.terminal-pane[hidden]{display:none}</style><script type="module" src="/entry.js"></script></body>'});
  return route.fulfill({status:files.has(path)?200:404,contentType:path.endsWith('.css')?'text/css':'text/javascript',body:files.get(path)??''});
 });
 await page.goto('http://menu.test/');await page.waitForFunction(()=>!!(window as any).mountMenu);
});
const menu=(page:Page)=>page.locator('.tx-context-menu').first();
async function terminal(page:Page,command='powershell',label='One'){
 await page.evaluate(()=>{const w=window as any;if(!w.terminals)w.mountTerminals();});
 await page.evaluate(async({command,label})=>{await (window as any).terminals.spawn({id:label,label,command,args:[]});},{command,label});
}
test('keyboard invocation skips disabled actions and restores focus',async({page})=>{
 await page.locator('#target').focus();await page.keyboard.press('Shift+F10');await expect(menu(page)).toBeVisible();await expect(page.getByRole('menuitem',{name:'First',exact:true})).toBeFocused();
 await page.keyboard.press('End');await expect(page.getByRole('menuitem',{name:'Failure',exact:true})).toBeFocused();
 await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowRight');await expect(page.getByRole('menuitem',{name:'Child',exact:true})).toBeFocused();await page.keyboard.press('ArrowLeft');await expect(page.getByRole('menuitem',{name:'More',exact:true})).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.locator('#target')).toBeFocused();await page.keyboard.press('ContextMenu');await expect(menu(page)).toBeVisible();
});
test('outside clicks keep focus, stale actions do not run and errors are reported',async({page})=>{
 await page.locator('#target').click({button:'right'});await page.locator('#outside').click();await expect(page.locator('#outside')).toBeFocused();await expect(menu(page)).toHaveCount(0);
 await page.locator('#target').click({button:'right'});await page.evaluate(()=>{(window as any).stale=true;});await page.getByRole('menuitem',{name:'First',exact:true}).click();expect(await page.evaluate(()=>(window as any).acted)).toEqual([]);
 await page.getByRole('menuitem',{name:'Failure',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).notices)).toContain('Error: Action failed');
});
test('menus clamp to viewport and replace the previous root',async({page})=>{
 await page.setViewportSize({width:420,height:240});await page.locator('#target').evaluate(el=>{el.style.position='fixed';el.style.right='0';el.style.bottom='0';});await page.locator('#target').click({button:'right'});
 const box=await menu(page).boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(420);expect(box!.y+box!.height).toBeLessThanOrEqual(240);
 await page.locator('#target').dispatchEvent('contextmenu',{clientX:5,clientY:5});await expect(page.locator('.tx-context-menu')).toHaveCount(1);
});
test('Explorer routes file, folder and empty keyboard menus',async({page})=>{
 await page.evaluate(()=>(window as any).mountTree());await expect(page.getByRole('treeitem')).toHaveCount(2);
 await page.getByRole('treeitem',{name:'a.ts',exact:true}).focus();await page.keyboard.press('Shift+F10');expect(await page.evaluate(()=>(window as any).treeTarget)).toBe('a.ts');await page.keyboard.press('Escape');
 await page.getByRole('treeitem',{name:'folder',exact:true}).click({button:'right'});expect(await page.evaluate(()=>(window as any).treeTarget)).toBe('folder');await page.keyboard.press('Escape');
 await page.locator('#tree').focus();await page.keyboard.press('ContextMenu');expect(await page.evaluate(()=>(window as any).treeTarget)).toBe('empty');
});
test('terminal rename is session-local and menu keys send no PTY input',async({page})=>{
 await terminal(page);await page.locator('[data-terminal]').focus();await page.keyboard.press('Shift+F10');await page.getByRole('menuitem',{name:'Rename...',exact:true}).click();await page.getByLabel('Terminal name',{exact:true}).fill('Build shell');await page.locator('#terminal-rename-save').click();await expect(page.locator('[data-terminal]')).toContainText('Build shell');
 expect(await page.evaluate(()=>(window as any).terminals.active().profile.label)).toBe('One');expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='terminal_write'))).toEqual([]);
});
test('AI split requires another account; shell split starts a fresh process',async({page})=>{
 await terminal(page,'claude');await page.locator('[data-terminal]').click({button:'right'});await expect(page.getByRole('menuitem',{name:'Split',exact:true})).toBeDisabled();await page.keyboard.press('Escape');
 await terminal(page,'powershell','Shell');await page.locator('[data-terminal]').last().click({button:'right'});await page.getByRole('menuitem',{name:'Split',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).terminals.count())).toBe(3);await expect.poll(()=>page.evaluate(()=>(window as any).terminals.split())).toBe('columns');
});
test('menu paste confirms multiline text and refuses changed output',async({page})=>{
 await terminal(page);await page.evaluate(()=>{const w=window as any;w.paste='first\nsecond';w.answer=false;});await page.locator('.terminal-instance').click({button:'right'});await page.getByRole('menuitem',{name:'Paste',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).question)).toContain('Multiple lines');expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='terminal_write'))).toEqual([]);
 await page.evaluate(()=>{const w=window as any;w.answer=true;w.holdConfirm=true;});await page.locator('.terminal-instance').click({button:'right'});await page.getByRole('menuitem',{name:'Paste',exact:true}).click();await page.waitForFunction(()=>!!(window as any).releaseConfirm);
 await page.evaluate(async()=>{const w=window as any;await new Promise<void>(resolve=>w.terminals.active().term.write('changed',resolve));w.releaseConfirm();});await expect.poll(()=>page.evaluate(()=>(window as any).notices.join(' '))).toContain('terminal changed');expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='terminal_write'))).toEqual([]);
});
test('kill targets an inactive tab and preserves failed cleanup',async({page})=>{
 await terminal(page,'powershell','One');await terminal(page,'powershell','Two');const ids=await page.evaluate(()=>(window as any).terminals.sessions().map((t:any)=>t.id));
 await page.locator('[data-terminal]').first().click({button:'right'});await page.getByRole('menuitem',{name:'Kill Terminal',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).terminals.count())).toBe(1);expect(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.command==='stop_terminal').map((c:any)=>c.args.id))).toEqual([ids[0]]);
 await page.evaluate(()=>{(window as any).failCleanup=true;});await page.locator('[data-terminal]').click({button:'right'});await page.getByRole('menuitem',{name:'Kill Terminal',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).terminals.active().cleanupConfirmed)).toBe(false);expect(await page.evaluate(()=>(window as any).terminals.count())).toBe(1);
 // Stopped already, so closing again asks about what may be left, and then lets the user go on.
 const kill=async()=>{await page.locator('[data-terminal]').click({button:'right'});await page.getByRole('menuitem',{name:'Kill Terminal',exact:true}).click();};
 await page.evaluate(()=>{(window as any).answer=false;});await kill();await expect.poll(()=>page.evaluate(()=>(window as any).question)).toContain('may still be running');expect(await page.evaluate(()=>(window as any).terminals.count())).toBe(1);
 await page.evaluate(()=>{(window as any).answer=true;});await kill();await expect.poll(()=>page.evaluate(()=>(window as any).terminals.count())).toBe(0);
});
test('bulk close asks once and cancellation keeps every dirty tab',async({page})=>{
 await page.evaluate(()=>{const w=window as any;w.mountBatch();w.answer=false;});expect(await page.evaluate(()=>(window as any).batch.close(['a','b']))).toBe(false);expect(await page.evaluate(()=>(window as any).closedTabs)).toEqual([]);
 await page.evaluate(()=>{(window as any).answer=true;});expect(await page.evaluate(()=>(window as any).batch.close(['a','b']))).toBe(true);expect(await page.evaluate(()=>(window as any).closedTabs)).toEqual(['a','b']);expect(await page.evaluate(()=>(window as any).confirmed)).toBe('a.ts\nb.ts');
});
test('bulk close rejects edits and project switches during confirmation',async({page})=>{
 await page.evaluate(()=>{const w=window as any;w.mountBatch();w.holdConfirm=true;w.result=w.batch.close(['a','b']);});await page.waitForFunction(()=>!!(window as any).releaseConfirm);await page.evaluate(()=>{const w=window as any;w.batch.records.get('b').version++;w.releaseConfirm();});expect(await page.evaluate(()=>(window as any).result)).toBe(false);expect(await page.evaluate(()=>(window as any).closedTabs)).toEqual([]);
 await page.evaluate(()=>{const w=window as any;w.releaseConfirm=null;w.result=w.batch.close(['a','b']);});await page.waitForFunction(()=>!!(window as any).releaseConfirm);await page.evaluate(()=>{const w=window as any;w.batch.switchRoot();w.releaseConfirm();});expect(await page.evaluate(()=>(window as any).result)).toBe(false);expect(await page.evaluate(()=>(window as any).closedTabs)).toEqual([]);
});

test('a choice shows which one is in use, and the panel can be moved, aligned and hidden from the terminal menu',async({page})=>{
 await page.evaluate(()=>{const w=window as any;w.place={position:'bottom',alignment:'center'};w.panelHooks={panel:()=>w.place,onMovePanel:(position:string)=>w.place={...w.place,position},onAlignPanel:(alignment:string)=>w.place={position:'bottom',alignment},onHidePanel:()=>w.hidden=true};});
 await terminal(page);
 const pick=async(parent:string,child?:string)=>{await page.locator('#tabs [data-terminal]').click({button:'right'});await page.locator(`[data-command="${parent}"]`).click();if(child)await page.locator(`[data-command="${child}"]`).click();};
 await pick('terminal-position');await expect(page.getByRole('menuitemradio',{checked:true})).toHaveText('Bottom');await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await pick('terminal-position','panel-right');expect(await page.evaluate(()=>(window as any).place.position)).toBe('right');
 await pick('terminal-align','align-justify');expect(await page.evaluate(()=>(window as any).place)).toEqual({position:'bottom',alignment:'justify'});
 await pick('terminal-hide');expect(await page.evaluate(()=>(window as any).hidden)).toBe(true);
});

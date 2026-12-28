import {test,expect,type Page} from '@playwright/test';
// The real page with a fake backend: the explorer menu and its shortcuts reach the right command with the right folder.
test.beforeEach(async({page})=>{await page.addInitScript(()=>{
 const w=window as any;w.isTauri=true;w.calls=[];w.disk={'a.ts':'one','src/b.ts':'two'};
 w.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 w.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'}},callbacks:new Map(),next:0,transformCallback(fn:any){const id=++this.next;this.callbacks.set(id,fn);return id;},unregisterCallback(){},async invoke(c:string,a:any){w.calls.push({c,a});switch(c){
  case'plugin:event|listen':return 1;case'plugin:event|unlisten':return;
  case'plugin:dialog|open':case'open_workspace':return 'C:\\work';case'read_settings':return {path:'x',text:JSON.stringify({version:1,terminal:{scrollback:3000,maxSessions:8,profiles:[{id:'claude',label:'Claude Code',command:'claude',args:[]},{id:'powershell',label:'PowerShell',command:'powershell',args:[]}]},language:{enabled:false,command:'tsc',args:[]}})};case'read_recovery':case'read_terminal_checkpoints':return {text:''};
  case'list_directory':{const base=a.path?a.path+'/':'',names=new Set(Object.keys(w.disk).filter(p=>p.startsWith(base)).map(p=>p.slice(base.length).split('/')[0]));return {entries:[...names].map(name=>({name,path:base+name,directory:!(base+name in w.disk)})),truncated:false};}
  case'git_changes':return [];case'git_branch':return 'main';case'read_document':return {path:a.path,text:w.disk[a.path]};
  case'copy_entry':{const to=(a.to?a.to+'/':'')+a.from;w.disk[to]=w.disk[a.from];return to;}
  case'rename_entry':w.disk[a.to]=w.disk[a.from];delete w.disk[a.from];return;
  case'agent_accounts_list':return {accounts:[],revision:'0'};case'windows_build_number':return null;
  case'stop_terminal':return {state:'stopped',warning:null,cleanupConfirmed:true};default:return null;}}};
});});
async function workspace(page:Page){await page.goto('/');await page.locator('#welcome-open').click();await expect(row(page,'a.ts')).toBeVisible();}
const row=(page:Page,path:string)=>page.locator(`#file-list [data-path="${path}"] [role=treeitem]`);
const choose=async(page:Page,path:string,command:string)=>{await row(page,path).click({button:'right'});await page.locator(`.tx-context-menu [data-command="${command}"]`).click();};
const calls=(page:Page,command:string)=>page.evaluate(c=>(window as any).calls.filter((x:any)=>x.c===c).map((x:any)=>x.a),command);
test('copy, cut and paste use the folder that was chosen',async({page})=>{
 await workspace(page);
 await row(page,'src').click({button:'right'});await expect(page.locator('[data-command="entry-paste"]')).toBeDisabled();await page.keyboard.press('Escape');
 await choose(page,'a.ts','entry-copy');await choose(page,'src','entry-paste');
 await expect.poll(()=>calls(page,'copy_entry')).toEqual([{workspaceRoot:'C:\\work',from:'a.ts',to:'src'}]);
 await row(page,'a.ts').focus();await page.keyboard.press('Control+x');await row(page,'src').focus();await page.keyboard.press('Control+v');
 await expect.poll(()=>calls(page,'rename_entry')).toEqual([{workspaceRoot:'C:\\work',from:'a.ts',to:'src/a.ts'}]);
 await expect(row(page,'a.ts')).toHaveCount(0);
 // Moved once: nothing is left to paste.
 await row(page,'src').click({button:'right'});await expect(page.locator('[data-command="entry-paste"]')).toBeDisabled();
});
test('a renamed file is no longer marked for Paste',async({page})=>{
 await workspace(page);await choose(page,'a.ts','entry-cut');await choose(page,'a.ts','entry-rename');await page.locator('#file-path-input').fill('c.ts');await page.locator('#file-dialog-submit').click();await expect(row(page,'c.ts')).toBeVisible();
 await row(page,'src').click({button:'right'});await expect(page.locator('[data-command="entry-paste"]')).toBeDisabled();
});
test('reveal and open in terminal use the entry, and a shell is chosen',async({page})=>{
 await workspace(page);await choose(page,'a.ts','entry-reveal');
 await expect.poll(()=>calls(page,'reveal_entry')).toEqual([{workspaceRoot:'C:\\work',path:'a.ts'}]);
 await choose(page,'src','entry-terminal');
 await expect.poll(async()=>(await calls(page,'start_terminal')).map((a:any)=>[a.profile,a.at])).toEqual([['powershell','src']]);
 await expect(page.locator('#terminal-tabs')).toContainText('PowerShell · src');
});
test('F2 and Delete work on the focused entry, and the menu of the terminal bar moves the real panel',async({page})=>{
 await workspace(page);await row(page,'a.ts').focus();await page.keyboard.press('F2');await expect(page.locator('#file-path-input')).toHaveValue('a.ts');await page.locator('#file-dialog-cancel').click();
 await row(page,'a.ts').focus();await page.keyboard.press('Delete');await expect(page.getByText('Move file to workspace Trash?')).toBeVisible();await page.keyboard.press('Escape');expect(await calls(page,'trash_entry')).toEqual([]);
 await page.locator('.terminal-toolbar').click({button:'right',position:{x:3,y:3}});await page.locator('[data-command="terminal-position"]').click();await page.locator('[data-command="panel-right"]').click();
 const editor=await page.locator('.source-panel').boundingBox(),panel=await page.locator('#terminal-panel').boundingBox();
 expect(panel!.x).toBeGreaterThanOrEqual(editor!.x+editor!.width-1);
 // The tabs have a row of their own there.
 const tabs=await page.locator('#terminal-tabs').boundingBox(),actions=await page.locator('.terminal-actions').boundingBox();
 expect(tabs!.width).toBeGreaterThan(panel!.width*.9);expect(actions!.y).toBeGreaterThanOrEqual(tabs!.y+tabs!.height);expect(actions!.x+actions!.width).toBeLessThanOrEqual(panel!.x+panel!.width);
 await page.locator('.terminal-toolbar').click({button:'right',position:{x:3,y:3}});await page.locator('[data-command="terminal-align"]').click();await page.locator('[data-command="align-justify"]').click();
 const side=await page.locator('#sidebar').boundingBox(),wide=await page.locator('#terminal-panel').boundingBox();
 expect(wide!.x).toBeLessThanOrEqual(side!.x+1);expect(wide!.y).toBeGreaterThanOrEqual(side!.y+side!.height-1);
});

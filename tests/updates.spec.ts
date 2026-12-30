import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const settingsFixture={version:1,editor:{vimMode:false},terminal:{scrollback:3000,maxSessions:8,profiles:[
 {id:'powershell',label:'PowerShell',command:'powershell',args:[]},
 {id:'cmd',label:'Command Prompt',command:'cmd',args:[]},
 {id:'claude',label:'Claude Code',command:'claude',args:[]},
 {id:'codex',label:'Codex',command:'codex',args:[]},
]},language:{enabled:false,command:'tsc',args:['--lsp','--stdio']}};
async function mock(page:Page){await page.evaluate(settings=>{
 const w=window as any;w.settings=JSON.stringify(settings);w.updateConfigured=true;w.updateOffer={version:'1.12.0',notes:'A quieter TX. <b>Plain text</b>'};
 const old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
 w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{
  if(c==='updates'){w.calls.push({c,a});if(a.action==='check'&&w.updateHold)await new Promise(resolve=>{w.releaseUpdate=resolve;});if(w.updateFail===a.action)throw Error(w.updateError??'Update failed; nothing was installed.');if(a.action==='status')return{enabled:w.updateConfigured};if(a.action==='check')return w.updateOffer;return null;}
  if(c==='write_settings'){w.settings=a.text;return{path:'s',text:a.text};}
  if(c==='write_terminal_checkpoints'&&w.checkpointFail)throw Error('Checkpoint disk is full.');
  return old(c,a);
 };
},settingsFixture);}
async function check(page:Page){await page.locator('#settings-open').click();await page.locator('#settings-update-check').click();await page.locator('#settings-cancel').click();}
const actions=async(page:Page)=>(await calls(page,'updates')).map(a=>a.action);
test('manual check shows a quiet notice and plain release notes, never installs',async({page})=>{
 await opened(page);await mock(page);await check(page);await expect(page.locator('#update-line')).toContainText('TX 1.12.0 is ready');await expect(page.locator('dialog[open]')).toHaveCount(0);
 await page.locator('#update-notes').click();await expect(page.locator('#update-notes-dialog pre')).toHaveText('A quieter TX. <b>Plain text</b>');await expect(page.locator('#update-notes-dialog b')).toHaveCount(0);expect(await actions(page)).not.toContain('download');
});
test('cancel after verified download does not close sharing or save handoffs',async({page})=>{
 await opened(page,{accounts:1});await mock(page);await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(1);await check(page);
 const before=(await calls(page,'write_terminal_checkpoints')).length;
 await page.locator('#update-install').click();await expect(page.locator('#close-dialog')).toBeVisible();await expect(page.locator('#close-keep')).toBeHidden();await page.locator('#close-cancel').click();
 await expect.poll(()=>actions(page)).toContain('discard');expect(await actions(page)).not.toContain('install');expect((await calls(page,'write_terminal_checkpoints')).length).toBe(before);expect(await calls(page,'stop_terminal')).toEqual([]);expect(await calls(page,'plugin:window|destroy')).toEqual([]);
 await expect(page.locator('#update-install')).toBeEnabled();
});
test('failed verification never reaches closing',async({page})=>{
 await opened(page);await mock(page);await check(page);await page.evaluate(()=>{(window as any).updateFail='download';});await page.locator('#update-install').click();await expect(page.locator('#notice')).toContainText('nothing was installed');await expect(page.locator('#close-dialog')).not.toBeVisible();expect(await actions(page)).not.toContain('prepare');expect(await actions(page)).not.toContain('install');
});
test('confirmation saves checkpoints before installation through the close flow',async({page})=>{
 await opened(page,{accounts:1});await mock(page);await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(1);await check(page);await page.locator('#update-install').click();await page.locator('#close-save').click();await expect.poll(()=>actions(page)).toContain('install');
 const log=await page.evaluate(()=>(window as any).calls.map((c:any)=>c.c==='updates'?c.a.action:c.c));expect(log.lastIndexOf('write_terminal_checkpoints')).toBeLessThan(log.lastIndexOf('install'));expect(log.lastIndexOf('write_terminal_checkpoints')).toBeGreaterThan(log.lastIndexOf('download'));expect(await calls(page,'plugin:window|destroy')).toEqual([]);
});
test('a failed checkpoint prevents installing and leaves the editor usable',async({page})=>{
 await opened(page,{accounts:1});await mock(page);await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(1);await check(page);await page.evaluate(()=>{(window as any).checkpointFail=true;});await page.locator('#update-install').click();await page.locator('#close-save').click();await expect(page.locator('#notice')).toContainText('Checkpoint disk is full');expect(await actions(page)).not.toContain('install');await expect(page.locator('#source')).not.toHaveAttribute('inert','');
});
test('placeholder builds never check the remote endpoint',async({page})=>{
 await opened(page);await mock(page);await page.evaluate(()=>{(window as any).updateConfigured=false;});await check(page);await expect(page.locator('#notice')).toContainText('not configured');expect(await actions(page)).not.toContain('check');await expect(page.locator('#update-line')).toBeHidden();
});
test('automatic checks are silent offline and the switch survives saving',async({page})=>{
 await page.clock.install();await opened(page);await mock(page);await page.locator('#settings-open').click();await page.locator('#settings-cancel').click();await page.evaluate(()=>{(window as any).updateFail='check';});await page.clock.fastForward(13_000);await expect.poll(()=>actions(page)).toContain('check');await expect(page.locator('#notice')).not.toContainText('Update failed');
 await page.locator('#settings-open').click();await page.locator('#settings-updates').uncheck();await page.locator('#settings-save').click();const before=(await actions(page)).filter(a=>a==='check').length;await page.clock.fastForward(6*3600_000+60_000);expect((await actions(page)).filter(a=>a==='check').length).toBe(before);
 await check(page);await expect(page.locator('#notice')).toContainText('Update failed');
});

test('automatic checking runs again after six hours without installing',async({page})=>{
 await page.clock.install();await opened(page);await mock(page);await page.locator('#settings-open').click();await page.locator('#settings-cancel').click();await page.clock.fastForward(13_000);await expect.poll(async()=>(await actions(page)).filter(a=>a==='check').length).toBe(1);
 await page.clock.fastForward(6*3600_000+60_000);await expect.poll(async()=>(await actions(page)).filter(a=>a==='check').length).toBe(2);expect(await actions(page)).not.toContain('download');
});
test('confirmation names working and waiting AIs by their display names',async({page})=>{
 await opened(page,{accounts:2});await mock(page);await page.keyboard.press('F10');await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(2);
 for(const [index,name] of ['Claude Personal','Codex Pro'].entries()){
  await page.locator('.terminal-pane-title').nth(index).click({button:'right'});await page.getByRole('menuitem',{name:'Rename...',exact:true}).click();await page.getByLabel('Terminal name',{exact:true}).fill(name);await page.locator('#terminal-rename-save').click();
 }
 await say(page,0,'\x1b[2J\x1b[H✻ Working… (3s · esc to interrupt)\r\n');await say(page,1,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n');
 await expect(page.locator('.pane-status').nth(0)).toHaveText('Working');await expect(page.locator('.pane-status').nth(1)).toHaveText('Needs you');
 await check(page);await page.locator('#update-install').click();
 await expect(page.locator('#close-description')).toHaveText('Updating stops TX. These AIs are still working and will stop: Claude Personal. These AIs are waiting for an answer and will stop: Codex Pro. Local checkpoints and existing handoffs will be saved.');await page.locator('#close-cancel').click();
});
test('default updates are omitted from saved settings, including Advanced JSON',async({page})=>{
 await opened(page);await mock(page);
 await page.locator('#settings-open').click();await expect(page.locator('#settings-updates')).toBeChecked();await page.locator('#settings-save').click();
 const saved=()=>page.evaluate(()=>JSON.parse((window as any).settings));expect((await saved()).updates).toBeUndefined();
 await page.locator('#settings-open').click();await page.locator('#settings-updates').uncheck();await page.locator('#settings-save').click();expect((await saved()).updates).toEqual({enabled:false});
 await page.locator('#settings-open').click();await page.locator('#settings-updates').check();await page.locator('#settings-save').click();expect((await saved()).updates).toBeUndefined();
 await page.locator('#settings-open').click();await page.locator('#settings-advanced').click();await page.locator('#settings-json').fill(JSON.stringify({...await saved(),updates:{enabled:true}}));await page.locator('#settings-save').click();expect((await saved()).updates).toBeUndefined();
});
test('another open window refuses preparation and nothing closes',async({page})=>{
 await opened(page);await mock(page);await check(page);await page.evaluate(()=>{const w=window as any;w.updateFail='prepare';w.updateError='Close the other TX windows, including hidden ones, before updating.';});
 await page.locator('#update-install').click();await expect(page.locator('#notice')).toContainText('Close the other TX windows');await expect(page.locator('#close-dialog')).not.toBeVisible();
 expect(await actions(page)).not.toContain('install');expect(await calls(page,'stop_terminal')).toEqual([]);expect(await calls(page,'close_workspace')).toEqual([]);expect(await calls(page,'plugin:window|destroy')).toEqual([]);await expect(page.locator('#source')).not.toHaveAttribute('inert','');
});
for(const result of ['available','current','offline'])test(`manual click joins the automatic check: ${result}`,async({page})=>{
 await page.clock.install();await opened(page);await mock(page);await page.locator('#settings-open').click();await page.locator('#settings-cancel').click();
 await page.evaluate(result=>{const w=window as any;w.updateHold=true;if(result==='current')w.updateOffer=null;if(result==='offline')w.updateFail='check';},result);
 await page.clock.fastForward(13_000);await expect.poll(()=>page.evaluate(()=>typeof (window as any).releaseUpdate)).toBe('function');
 await page.locator('#settings-open').click();await page.locator('#settings-update-check').click();await page.locator('#settings-cancel').click();await page.evaluate(()=>{(window as any).releaseUpdate();});
 await expect(page.locator('#notice')).toContainText(result==='available'?'TX 1.12.0 is ready':result==='current'?'TX is up to date.':'Update failed');expect((await actions(page)).filter(a=>a==='check')).toHaveLength(1);
});

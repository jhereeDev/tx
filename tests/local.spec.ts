import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
test.use({launchOptions:{args:['--disable-3d-apis','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']},permissions:['microphone']});
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
async function ready(page:Page){await opened(page,{accounts:3});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready','Ready']);for(let i=0;i<3;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.local={setup:{model:'small',whisper:'',speech:''},heard:'Rename cart.ts.',running:true,models:['small','big'],hears:true,files:[]};
  w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='jobs')return{jobs:[],availability:'',task_enabled:false};if(g.action==='view')return{running:w.local.running,models:w.local.running?w.local.models:[],skills:[{id:'tidy',name:'Tidy dictation',input:'raw text',most:6000},{id:'commit',name:'Commit message',input:'a git diff',most:20000}],folder:'C:\\skills',hears:w.local.hears,setup:w.local.setup};if(g.action==='setup'){const has=(p:string)=>w.local.files.includes(p);for(const p of [g.setup.whisper,g.setup.speech])if(p&&!has(p))throw Error(`There is no speech file at ${p}.`);w.local.setup=g.setup;if(g.setup.whisper||g.setup.speech)w.local.hears=has(g.setup.whisper)&&has(g.setup.speech);return{};}if(g.action==='hear'){if(!w.local.heard)throw Error('I heard no words.');return{text:w.local.heard};}return{text:'CLEAN: '+g.input};};});
 await page.locator('.xterm-helper-textarea').last().focus();}
const heard=async(page:Page)=>(await calls(page,'local_ai')).map((a:any)=>a.given).filter((g:any)=>g.action==='hear');
test('holding F11 writes what was said into the terminal and does not send it',async({page})=>{
 await ready(page);const badge=page.locator('#local-voice');await page.keyboard.down('F11');await expect(badge).toContainText('Listening');await page.waitForTimeout(900);await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');expect(await typed(page)).not.toMatch(/Rename cart\.ts\.[^]*\r/);await expect(badge).toBeHidden();
 const [one]=await heard(page),bytes=Buffer.from(one.sound,'base64');expect(bytes.toString('latin1',0,4)).toBe('RIFF');expect(bytes.readUInt32LE(24)).toBe(16000);expect(bytes.length).toBeGreaterThan(16000);expect(one.hints).toContain('a.ts');
 await page.evaluate(()=>{(window as any).local.heard='';});await page.keyboard.down('F11');await expect(badge).toContainText('Listening');await page.waitForTimeout(400);await page.keyboard.up('F11');await expect(page.locator('#notice')).toContainText('I heard no words');
});
test('Escape and leaving the window drop the recording, and Escape does not reach the AI',async({page})=>{
 await ready(page);const badge=page.locator('#local-voice'),before=(await calls(page,'terminal_write')).length;
 await page.keyboard.down('F11');await expect(badge).toContainText('Listening');await page.keyboard.press('Escape');await expect(badge).toBeHidden();await page.keyboard.up('F11');
 await page.keyboard.down('F11');await expect(badge).toContainText('Listening');await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await expect(badge).toBeHidden();await page.keyboard.up('F11');
 await page.waitForTimeout(500);expect(await heard(page)).toEqual([]);expect(await calls(page,'terminal_write')).toHaveLength(before);
});
test('a skill runs on the chosen text, and its result goes only where the user puts it',async({page})=>{
 await ready(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-manual').click();
 const dialog=page.locator('#local-dialog');await dialog.locator('#local-skill').selectOption('commit');await expect(dialog.locator('#local-input')).toHaveValue(/a\.ts/);
 await dialog.locator('#local-input').fill('um hello');await dialog.locator('#local-model').selectOption('big');await dialog.locator('#local-run').click();await expect(dialog.locator('#local-output')).toHaveValue('CLEAN: um hello');
 expect((await calls(page,'local_ai')).map((a:any)=>a.given).filter((g:any)=>!['view','jobs'].includes(g.action))).toEqual([{action:'setup',setup:{model:'big',whisper:'',speech:''}},{action:'run',skill:'commit',input:'um hello'}]);
 expect(await typed(page)).not.toContain('CLEAN');await dialog.locator('#local-send').click();await expect.poll(()=>typed(page)).toContain('CLEAN: um hello');await expect(dialog).toHaveCount(0);
});
test('the talk key can be changed, and a key that is needed elsewhere is refused',async({page})=>{
 await ready(page);const open=async()=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-manual').click();await page.locator('#local-dialog summary').click();},key=page.locator('#local-key'),note=page.locator('#local-key-note');
 await open();await expect(key).toHaveText('F11');await key.click();for(const no of ['a','F8','Control+c','Control+Space']){await page.keyboard.press(no);await expect(note).toContainText(/needed for typing|already|could be a shortcut/);}
 await page.keyboard.press('Escape');await expect(key).toHaveText('F11');await expect(page.locator('#local-dialog')).toBeVisible();
 await key.click();await page.keyboard.press('Control+Alt+Space');await expect(key).toHaveText('Ctrl+Alt+Space');await expect(page.locator('#local-dialog summary')).toContainText('hold Ctrl+Alt+Space');await page.locator('#local-close').click();
 const badge=page.locator('#local-voice');await page.locator('.xterm-helper-textarea').last().focus();await page.keyboard.down('F11');await page.waitForTimeout(300);await expect(badge).toBeHidden();await page.keyboard.up('F11');
 await page.keyboard.down('Control');await page.keyboard.down('Alt');await page.keyboard.down('Space');await expect(badge).toContainText('Let go of Ctrl+Alt+Space');await page.waitForTimeout(700);await page.keyboard.up('Space');await page.keyboard.up('Alt');await page.keyboard.up('Control');await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
 await open();await key.click();await page.keyboard.press('ControlRight');await expect(key).toHaveText('Right Ctrl');await page.locator('#local-close').click();await page.locator('.xterm-helper-textarea').last().focus();const before=(await heard(page)).length;
 await page.keyboard.down('ControlRight');await expect(badge).toContainText('Right Ctrl');await page.keyboard.press('b');await expect(badge).toBeHidden();await page.keyboard.up('ControlRight');await page.waitForTimeout(400);expect(await heard(page)).toHaveLength(before);
});
const openLocal=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-manual').click();await expect(page.locator('#local-dialog')).toBeVisible();};
const set=(page:Page,value:object)=>page.evaluate(v=>Object.assign((window as any).local,v),value);
test('what is missing is listed with the next step, and the list goes when all is ready',async({page})=>{
 const program='C:\\ai\\whisper-cli.exe',model='C:\\ai\\speech.bin';
 await ready(page);await set(page,{running:false,hears:false,models:[],setup:{model:'',whisper:'',speech:''},files:[program,model]});await openLocal(page);
 const dialog=page.locator('#local-dialog'),todo=dialog.locator('#local-steps'),line=todo.locator('li'),done=todo.locator('li[data-done=true]');
 await expect(line).toHaveCount(4);await expect(done).toHaveCount(0);await expect(line.nth(0)).toContainText('Set up local AI');await expect(line.nth(2)).toContainText('whisper-cli.exe');await expect(todo).toContainText('Open Set up local AI');
 // The user starts Ollama and comes back: TX looks by itself.
 await dialog.locator('#local-input').fill('my text');await set(page,{running:true});await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));});await expect(line.nth(0)).toHaveText('✓ The local helper is running');await expect(line.nth(1)).toContainText('Set up local AI');await expect(dialog.locator('#local-input')).toHaveValue('my text');
 // Models on Ollama's own servers are not offered.
 await set(page,{models:['gemma4:cloud','gpt-oss:120b-cloud','small']});await dialog.locator('#local-check').click();await expect(line.nth(1)).toContainText('Choose the writing model below');await expect(dialog.locator('#local-model option')).toHaveText(['Choose a model','small']);
 await dialog.locator('#local-model').selectOption('small');await expect(line.nth(1)).toHaveText('✓ Writing model: small');
 // A path that is wrong is said at once, and the next choice repairs it.
 const pick=(path:string|null)=>page.evaluate(p=>{const w=window as any;if(!w.realInvoke){w.realInvoke=w.__TAURI_INTERNALS__.invoke;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='plugin:dialog|open')return w.realInvoke(c,a);w.calls.push({c,a});return w.picked;};}w.picked=p;},path);
 await pick('C:\\ai\\gone.exe');await dialog.locator('#local-whisper-choose').click();await expect(dialog.locator('.ax-dialog-error')).toContainText('gone.exe');
 await pick(program);await dialog.locator('#local-whisper-choose').click();await expect(dialog.locator('#local-whisper')).toHaveValue(program);await expect(line.nth(2)).toHaveText('✓ The speech program is chosen');await expect(dialog.locator('.ax-dialog-error')).toBeHidden();
 await pick(null);await dialog.locator('#local-speech-choose').click();await expect(done).toHaveCount(3);
 await pick(model);await dialog.locator('#local-speech-choose').click();await expect(todo).toBeHidden();await expect(dialog.locator('summary')).toContainText('Speech is ready');
 expect(await page.evaluate(()=>(window as any).local.setup)).toEqual({model:'small',whisper:program,speech:model});expect((await calls(page,'plugin:dialog|open')).slice(-4).map((a:any)=>a.options.filters[0].extensions[0])).toEqual(['exe','exe','bin','bin']);
});
test('a chosen model is kept while Ollama is off, and lost speech files are named',async({page})=>{
 const setup={model:'small',whisper:'C:\\ai\\w.exe',speech:'C:\\ai\\s.bin'};await ready(page);await openLocal(page);await expect(page.locator('#local-steps')).toBeHidden();await page.locator('#local-close').click();
 await set(page,{running:false,hears:false,setup});await openLocal(page);await expect(page.locator('#local-model')).toHaveValue('small');await expect(page.locator('#local-steps li').nth(2)).toContainText('Choose this one again');
 await page.locator('#local-close').click();await expect(page.locator('#local-dialog')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).local.setup)).toEqual(setup);
 await set(page,{running:true,models:['big']});await openLocal(page);await expect(page.locator('#local-model option:checked')).toHaveText('small (not in Ollama)');await expect(page.locator('#local-steps li').nth(1)).toHaveText('○ Choose the writing model below');
});

test('the speech steps name the speech program and the speech model',async({page})=>{
 await ready(page);await set(page,{hears:false,setup:{model:'small',whisper:'C:\\ai\\whisper-cli.exe',speech:''}});await openLocal(page);
 await expect(page.locator('#local-steps li').nth(2)).toHaveText('✓ The speech program is chosen');
 await page.evaluate(()=>{(window as any).local.files=['C:\\ai\\whisper-cli.exe','C:\\ai\\speech.bin'];(window as any).local.running=false;});
 await page.locator('#local-speech').fill('C:\\ai\\speech.bin');await page.locator('#local-speech').dispatchEvent('change');
 await expect(page.locator('#local-steps li').nth(3)).toHaveText('✓ The speech model is chosen');
});
test('a muted microphone is told instead of being written down as nothing',async({page})=>{
 await ready(page);await page.evaluate(()=>{const real=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async c=>{const s=await real(c);s.getAudioTracks().forEach(t=>t.enabled=false);return s;};});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('Listening');await page.waitForTimeout(700);await page.keyboard.up('F11');await expect(page.locator('#notice')).toContainText('Is it muted?');expect(await heard(page)).toEqual([]);
});

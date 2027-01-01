import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
test.use({launchOptions:{args:['--disable-3d-apis','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']},permissions:['microphone']});
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ';
async function ready(page:Page,who:'codex'|'grok'|'claude'){
 const accounts=who==='claude'?1:who==='grok'?6:3;
 await opened(page,{accounts});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(Array(accounts).fill('Ready'));
 for(let i=0;i<accounts;i++)await say(page,i,BOX);
 const name=who==='claude'?'Claude One':who==='grok'?'Grok One':'Codex One';
 await page.locator('.ai-row').filter({hasText:name}).click();
 await page.locator('.terminal-pane').filter({has:page.locator('.pane-label',{hasText:name})}).locator('.xterm-helper-textarea').focus();
}
async function speech(page:Page,state:object){
 await page.evaluate(s=>{
  const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
  w.speech={hasKey:false,warned:false,interim:'',final:'Rename cart.ts.',fail:'',...s};
  w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{
   if(c!=='live_speech')return old(c,a);
   w.calls.push({c,a});
   const g=a.given??{};
   if(g.action==='state')return{hasKey:!!w.speech.hasKey,warned:!!w.speech.warned};
   if(g.action==='put'){if(!g.key)throw Error('Enter a Deepgram key.');w.speech.hasKey=true;return{hasKey:true};}
   if(g.action==='warn'){w.speech.warned=true;return{warned:true};}
   if(g.action==='start'){if(w.speech.fail)throw Error(w.speech.fail);if(!w.speech.hasKey)throw Error('Enter a Deepgram key first.');return{id:'s1'};}
   if(g.action==='audio')return{};
   if(g.action==='poll')return{interim:w.speech.interim,text:''};
   if(g.action==='stop')return{text:w.speech.final};
   if(g.action==='cancel')return{};
   return{};
  };
 },state);
}
test('without a key Codex still uses the speech program on this PC',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:false});
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
  w.local={hears:true};w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c==='local_ai'){w.calls.push({c,a});if(a.given.action==='hear')return{text:'Rename cart.ts.'};if(a.given.action==='view')return{running:true,models:[],skills:[],folder:'',hears:true,setup:{model:'',whisper:'',speech:''}};if(a.given.action==='jobs')return{jobs:[],availability:'',task_enabled:false};return{};}return old(c,a);};});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('Listening');await page.waitForTimeout(500);await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>a.given?.action==='start'))).toEqual([]);
 expect(await typed(page)).not.toMatch(/\r/);
});
test('Codex live dictation shows interim words and pastes the final text once, never Enter',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.keyboard.down('F11');
 await expect(page.locator('#local-voice')).toContainText('rename the');
 await page.evaluate(()=>{(window as any).speech.interim='rename the cart';});
 await expect(page.locator('#local-voice')).toContainText('rename the cart');
 await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
 const all=await typed(page);
 expect(all.split('Rename cart.ts.').length).toBe(2);
 expect(all).not.toMatch(/\r/);
 expect(await calls(page,'local_ai').then(c=>c.filter((a:any)=>a.given?.action==='hear'))).toEqual([]);
 const start=(await calls(page,'live_speech')).map((a:any)=>a.given).filter((g:any)=>g.action==='start');
 expect(start).toHaveLength(1);
 expect(JSON.stringify(await calls(page,'live_speech'))).not.toMatch(/dg_|Token /);
});
test('Grok uses the same live dictation',async({page})=>{
 await ready(page,'grok');await speech(page,{hasKey:true,warned:true,interim:'hello grok',final:'hello grok'});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('hello grok');await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('hello grok');
 expect(await typed(page)).not.toMatch(/\r/);
});
test('Claude keeps its own dictation and does not open Deepgram',async({page})=>{
 await ready(page,'claude');await speech(page,{hasKey:true,warned:true});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('Starting the dictation of Claude One');
 await say(page,0,BOX+'\r\n  listening…');await expect(page.locator('#local-voice')).toContainText('Claude One is listening');
 await page.keyboard.up('F11');
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>['start','audio'].includes(a.given?.action)))).toEqual([]);
});
test('the first live dictation says that sound goes to Deepgram and costs money',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:false,interim:'hi'});
 await page.keyboard.down('F11');
 await expect(page.locator('#live-speech-warn')).toBeVisible();
 await expect(page.locator('#live-speech-warn')).toContainText('Deepgram');
 await expect(page.locator('#live-speech-warn')).toContainText(/cost|money/i);
 await page.keyboard.up('F11');
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>a.given?.action==='start'))).toEqual([]);
 await page.locator('#live-speech-warn-ok').click();
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('hi');await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
});
test('a wrong key, no credit and no internet are shown, and hostile words stay text',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,fail:'The Deepgram key is wrong.'});
 await page.keyboard.down('F11');await expect(page.locator('#notice')).toContainText('key is wrong');await page.keyboard.up('F11');
 await speech(page,{hasKey:true,warned:true,fail:'The Deepgram account has no credit.'});
 await page.keyboard.down('F11');await expect(page.locator('#notice')).toContainText('no credit');await page.keyboard.up('F11');
 await speech(page,{hasKey:true,warned:true,fail:'TX cannot reach Deepgram. Check the internet.'});
 await page.keyboard.down('F11');await expect(page.locator('#notice')).toContainText('internet');await page.keyboard.up('F11');
 await speech(page,{hasKey:true,warned:true,interim:'<img src=x onerror=alert(1)>',final:'<b>safe</b>'});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('<img src=x onerror=alert(1)>');
 expect(await page.locator('#local-voice img').count()).toBe(0);
 await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('<b>safe</b>');
});
test('the key can be entered and is not shown again',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:false});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Deepgram');await page.keyboard.press('Enter');
 const field=page.locator('#live-speech-key');
 await expect(field).toHaveAttribute('type','password');
 await field.fill('dg_secret_value');
 await page.locator('#live-speech-save').click();
 await expect(page.locator('#live-speech-dialog')).toHaveCount(0);
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Deepgram');await page.keyboard.press('Enter');
 await expect(page.locator('#live-speech-key')).toHaveValue('');
 expect(await page.content()).not.toContain('dg_secret_value');
 const puts=(await calls(page,'live_speech')).map((a:any)=>a.given).filter((g:any)=>g.action==='put');
 expect(puts).toEqual([{action:'put',key:'dg_secret_value'}]);
});

const audioCalls=async(page:Page)=>(await calls(page,'live_speech')).filter((a:any)=>a.given?.action==='audio');
test('the microphone sends only while the badge is visible',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 expect(await audioCalls(page)).toEqual([]);
 await page.keyboard.down('F11');
 await expect(page.locator('#local-voice')).toBeVisible();
 await expect.poll(()=>audioCalls(page).then(c=>c.length)).toBeGreaterThan(0);
 await page.keyboard.up('F11');
 await expect(page.locator('#local-voice')).toBeHidden();
 const after= (await audioCalls(page)).length;
 await page.waitForTimeout(400);
 expect((await audioCalls(page)).length).toBe(after);
});
test('Escape ends live dictation and writes nothing',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');
 await page.keyboard.press('Escape');await page.keyboard.up('F11');
 await expect(page.locator('#local-voice')).toBeHidden();
 await page.waitForTimeout(300);
 expect(await typed(page)).not.toContain('Rename cart.ts.');
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>a.given?.action==='cancel'))).toHaveLength(1);
});
test('a closed window ends live dictation and writes nothing',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');
 await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
 await expect(page.locator('#local-voice')).toBeHidden();
 await page.keyboard.up('F11');
 await page.waitForTimeout(300);
 expect(await typed(page)).not.toContain('Rename cart.ts.');
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>a.given?.action==='cancel'))).toHaveLength(1);
});
test('a lost connection ends live dictation with a clear sentence',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.evaluate(()=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
  w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c==='live_speech'&&a.given?.action==='poll'){w.calls.push({c,a});throw Error('TX cannot reach Deepgram. Check the internet.');}return old(c,a);};});
 await page.keyboard.down('F11');
 await expect(page.locator('#notice')).toContainText('internet');
 await expect(page.locator('#local-voice')).toBeHidden();
 await page.keyboard.up('F11');
 expect(await typed(page)).not.toContain('Rename cart.ts.');
});
test('the two minute limit ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.evaluate(()=>{(window as any).__liveSpeechLimit=1;});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');
 await expect(page.locator('#local-voice')).toBeHidden({timeout:4000});
 await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
 expect(await typed(page)).not.toMatch(/\r/);
});
test('chat dictation goes into that AI message box and is not sent',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the',final:'Rename cart.ts.'});
 const pane=page.locator('.terminal-pane').filter({has:page.locator('.pane-label',{hasText:'Codex One'})});
 await pane.locator('.pane-view').click();
 await expect(pane).toHaveAttribute('data-view','chat');
 await pane.getByRole('textbox',{name:'Message to Codex One'}).focus();
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');
 await page.keyboard.up('F11');
 await expect(pane.getByRole('textbox',{name:'Message to Codex One'})).toHaveValue(/Rename cart\.ts\./);
 expect(await typed(page)).not.toMatch(/\r/);
 expect(await calls(page,'terminal_write').then(c=>c.filter((a:any)=>String(a.data).includes('\r')))).toEqual([]);
});
test('the saved key never reaches the AI or the page',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:false});
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Deepgram');await page.keyboard.press('Enter');
 await page.locator('#live-speech-key').fill('dg_secret_value');
 await page.locator('#live-speech-save').click();
 await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');
 await page.keyboard.up('F11');
 await expect.poll(()=>typed(page)).toContain('Rename cart.ts.');
 expect(await typed(page)).not.toContain('dg_secret_value');
 expect(await page.content()).not.toContain('dg_secret_value');
 const leaked=(await calls(page,'live_speech')).filter((a:any)=>JSON.stringify(a).includes('dg_secret_value')&&a.given?.action!=='put');
 expect(leaked).toEqual([]);
});

const cancelCount=async(page:Page)=>(await calls(page,'live_speech')).filter((a:any)=>a.given?.action==='cancel').length;
async function listening(page:Page){
 await page.keyboard.down('F11');
 await expect(page.locator('#local-voice')).toContainText('rename the');
}
async function hiddenStop(page:Page){
 await expect(page.locator('#local-voice')).toBeHidden();
 await page.keyboard.up('F11');
 await page.waitForTimeout(300);
 expect(await typed(page)).not.toContain('Rename cart.ts.');
 expect(await cancelCount(page)).toBeGreaterThan(0);
}
test('hiding the page ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});document.dispatchEvent(new Event('visibilitychange'));});
 await hiddenStop(page);
});
test('minimizing the window ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.getByRole('button',{name:'Minimize window'}).click();
 await hiddenStop(page);
});
test('keeping TX in the tray ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.evaluate(async()=>{const w=window as any,listen=w.calls.find((x:any)=>x.c==='plugin:event|listen'&&x.a.event==='tauri://close-requested');w.__TAURI_INTERNALS__.callbacks.get(listen.a.handler)({event:'tauri://close-requested',id:1,payload:null});});
 await expect(page.locator('#close-dialog')).toBeVisible();
 await page.locator('#close-keep').click();
 await hiddenStop(page);
});
test('closing the AI terminal ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.getByRole('button',{name:'Close Codex One'}).click();
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await hiddenStop(page);
});
test('showing another terminal ends live dictation',async({page})=>{
 await opened(page,{accounts:4});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(Array(4).fill('Ready'));
 for(let i=0;i<4;i++)await say(page,i,BOX);
 await page.locator('.ai-row').filter({hasText:'Codex One'}).click();
 await page.locator('.terminal-pane').filter({has:page.locator('.pane-label',{hasText:'Codex One'})}).locator('.xterm-helper-textarea').focus();
 await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.locator('.ai-row').filter({hasText:'Codex Two'}).click();
 await hiddenStop(page);
});
test('showing another project ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.evaluate(()=>{(window as any).pick='C:\\\\other';});
 await page.locator('#file-actions-toggle').click();
 await page.locator('#open-workspace').click();
 await expect(page.locator('#leave-dialog')).toBeVisible();
 await page.locator('#leave-here').click();
 await hiddenStop(page);
});
test('waking after sleep ends live dictation',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await listening(page);
 await page.evaluate(()=>{document.dispatchEvent(new Event('freeze'));document.dispatchEvent(new Event('resume'));});
 await hiddenStop(page);
});
test('after the microphone is allowed the same visible terminal must still be there',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.evaluate(()=>{
  const media=navigator.mediaDevices,old=media.getUserMedia.bind(media);
  media.getUserMedia=(c:any)=>new Promise((resolve,reject)=>{(window as any).grantMic=()=>old(c).then(resolve,reject);});
 });
 await page.keyboard.down('F11');
 await page.locator('.ai-row').filter({hasText:'Claude Two'}).click();
 await page.evaluate(async()=>{await (window as any).grantMic();});
 await page.waitForTimeout(400);
 await expect(page.locator('#local-voice')).toBeHidden();
 expect(await calls(page,'live_speech').then(c=>c.filter((a:any)=>a.given?.action==='start'))).toEqual([]);
 await page.keyboard.up('F11');
 expect(await typed(page)).not.toContain('Rename cart.ts.');
});
test('Remove key says so when deleting failed',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true});
 await page.evaluate(()=>{
  const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
  w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{
   if(c==='live_speech'&&a.given?.action==='forget'){w.calls.push({c,a});throw Error('TX could not remove the Deepgram key.');}
   return old(c,a);
  };
 });
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Deepgram');await page.keyboard.press('Enter');
 await page.locator('#live-speech-forget').click();
 await expect(page.locator('#live-speech-dialog [role=alert]')).toContainText('TX could not remove the Deepgram key.');
});
test('nothing said is dropped when sending is slow, not even the last words',async({page})=>{
 await ready(page,'codex');await speech(page,{hasKey:true,warned:true,interim:'rename the'});
 await page.evaluate(()=>{const w=window as any,t=w.__TAURI_INTERNALS__,old=t.invoke.bind(t);w.order=[];t.invoke=async(c:string,a:any)=>{const g=a?.given;if(c==='live_speech'&&g?.action==='audio'){await new Promise(r=>setTimeout(r,250));w.order.push('audio');return{};}if(c==='live_speech'&&g?.action==='stop')w.order.push('stop');return old(c,a);};});
 await page.keyboard.down('F11');await expect(page.locator('#local-voice')).toContainText('rename the');await page.waitForTimeout(1500);await page.keyboard.up('F11');
 await expect.poll(()=>typed(page),{timeout:15000}).toContain('Rename cart.ts.');
 // One piece is about a tenth of a second, and only six could be sent in that time.
 const order:string[]=await page.evaluate(()=>(window as any).order);expect(order.at(-1)).toBe('stop');expect(order.length).toBeGreaterThan(10);
});

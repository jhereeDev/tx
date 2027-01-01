import {expect,test,type Page} from '@playwright/test';
import {opened,calls} from './shell-fixture';
const plan=[
 {step:'install',name:'Ollama for Windows',source:'https://github.com/ollama/ollama/releases/download/v0.40.26/OllamaSetup.exe',bytes:2109369192,where:'C:\\data\\local-ai\\setup',install:'C:\\Users\\me\\AppData\\Local\\Programs\\Ollama',verification:'SHA-256 from the official Ollama v0.40.26 sha256sum.txt.'},
 {step:'model',name:'qwen3.5:4b',source:'https://ollama.com/library/qwen3.5:4b',bytes:3324173934,where:'C:\\Users\\me\\.ollama\\models',verification:'Digest checked after Ollama finishes.'},
 {step:'speech_program',name:'whisper.cpp b5907 (CPU)',source:'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip',bytes:9168428,where:'C:\\data\\local-ai\\setup',verification:'SHA-256 from the official whisper.cpp b5907 GitHub release asset digest.'},
 {step:'speech_model',name:'Whisper small.en q5',source:'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en-q5_1.bin',bytes:190098681,where:'C:\\data\\local-ai\\setup',verification:'SHA-256 from the Hugging Face LFS object id for ggml-small.en-q5_1.bin.'},
];
const view=(extra:object={})=>({id:'s',busy:false,step:'install',activeStep:'',error:'',snapshot:{machine:{memory:16e9,free:40e9,gpu:0,nvidia:false,recommended:true,reasons:[],warnings:['No graphics card with 6 GB was detected. Local AI can still run on the processor, more slowly. Speech will use the smaller model.']},modelBytes:0,modelLocation:'C:\\Users\\me\\.ollama\\models',installLocation:'C:\\Users\\me\\AppData\\Local\\Programs\\Ollama',downloadLocation:'C:\\data\\local-ai\\setup',speech:false},progress:{bytes:0,total:0,message:''},download:plan[0],plan,canRemove:false,...extra});
async function mock(page:Page){
 await page.evaluate(v=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.setup=v;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='jobs')return{jobs:[],availability:'Local AI: Ollama is not running.',task_enabled:false};if(g.action==='wizard_begin'||g.action==='wizard_view'||g.action==='wizard_refresh')return w.setup;if(g.action==='wizard_start'){if(g.confirmed!==true)throw Error('Click Yes');w.setup={...w.setup,busy:true,progress:{bytes:10,total:100,message:'Downloading current file'}};return w.setup;}if(g.action==='wizard_cancel'){w.setup={...w.setup,busy:false,progress:{bytes:0,total:0,message:'Cancelled'}};return w.setup;}return w.setup;};},view());
}
async function openSetup(page:Page){await opened(page,{accounts:2});await mock(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-setup').click();await expect(page.locator('#local-setup-dialog')).toBeVisible();}
async function yesOnScreen(page:Page){
 const yes=page.locator('#local-setup-yes'),stop=page.locator('#local-setup-close');
 await expect(yes).toBeVisible();await expect(stop).toBeVisible();
 const view=page.viewportSize()!,box=await page.locator('#local-setup-dialog').boundingBox(),y=await yes.boundingBox(),s=await stop.boundingBox();
 expect(y!.y).toBeGreaterThanOrEqual(box!.y);expect(y!.y+y!.height).toBeLessThanOrEqual(box!.y+box!.height);
 expect(s!.y).toBeGreaterThanOrEqual(box!.y);expect(s!.y+s!.height).toBeLessThanOrEqual(box!.y+box!.height);
 expect(y!.y+y!.height).toBeLessThanOrEqual(view.height);expect(s!.y+s!.height).toBeLessThanOrEqual(view.height);
}
test('setup shows every download, source, size and folder before any yes',async({page})=>{
 await openSetup(page);const dialog=page.locator('#local-setup-dialog');
 await expect(dialog).toContainText('Ollama for Windows');await expect(dialog).toContainText('https://github.com/ollama/ollama/releases/download/v0.40.26/OllamaSetup.exe');await expect(dialog).toContainText('2,109,369,192 bytes');await expect(dialog).toContainText('C:\\data\\local-ai\\setup');
 await expect(dialog).toContainText('qwen3.5:4b');await expect(dialog).toContainText('3,324,173,934 bytes');await expect(dialog).toContainText('whisper.cpp b5907 (CPU)');await expect(dialog).toContainText('Whisper small.en q5');
 expect((await calls(page,'local_ai')).map((a:any)=>a.given.action).filter((a:string)=>a==='wizard_start')).toEqual([]);
 await expect(dialog.locator('#local-setup-yes')).toHaveText('Yes, set up local AI');
 await expect(dialog.locator('#local-setup-close')).toHaveText('Close');
 await yesOnScreen(page);
 await page.screenshot({path:'/tmp/tx-local-setup-1380.png'});
});
test('one yes starts setup, progress is shown, and stop cancels',async({page})=>{
 await openSetup(page);await page.locator('#local-setup-yes').click();
 await expect.poll(async()=>(await calls(page,'local_ai')).some((a:any)=>a.given.action==='wizard_start'&&a.given.step==='all'&&a.given.confirmed===true)).toBe(true);
 await expect(page.locator('#local-setup-progress')).toBeVisible();await expect(page.locator('#local-setup-status')).toContainText('Downloading');
 await expect(page.locator('#local-setup-close')).toHaveText('Stop');
 await page.locator('#local-setup-close').click();
 await expect.poll(async()=>(await calls(page,'local_ai')).some((a:any)=>a.given.action==='wizard_cancel')).toBe(true);
 await expect(page.locator('#local-setup-dialog')).toHaveCount(0);
});
test('setup window stays usable at 360 px',async({page})=>{
 await page.setViewportSize({width:360,height:740});await openSetup(page);
 const dialog=page.locator('#local-setup-dialog');await expect(dialog.locator('#local-setup-yes')).toBeVisible();
 const box=await dialog.boundingBox();expect(box!.width).toBeLessThanOrEqual(360);
 await yesOnScreen(page);
 await page.screenshot({path:'/tmp/tx-local-setup-360.png'});
});

test('speech can be skipped before the one yes',async({page})=>{
 await openSetup(page);
 await expect(page.locator('#local-setup-skip-speech')).toBeVisible();
 await page.locator('#local-setup-skip-speech').click();
 await expect.poll(async()=>(await calls(page,'local_ai')).some((a:any)=>a.given.action==='wizard_skip_speech')).toBe(true);
});
test('low disk still offers Remove model',async({page})=>{
 await opened(page,{accounts:2});
 await page.evaluate(v=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.setup=v;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='jobs')return{jobs:[],availability:'Local AI: Ollama is not running.',task_enabled:false};if(g.action==='wizard_begin'||g.action==='wizard_view'||g.action==='wizard_refresh')return w.setup;return w.setup;};},view({step:'not_recommended',canRemove:true,snapshot:{machine:{memory:16e9,free:4e9,gpu:0,nvidia:false,recommended:false,reasons:['Not enough free space for a new setup: allow 12 GB across the download, install and model drives.'],warnings:[]},modelBytes:3324173934,modelLocation:'C:\\Users\\me\\.ollama\\models',installLocation:'C:\\Users\\me\\AppData\\Local\\Programs\\Ollama',downloadLocation:'C:\\data\\local-ai\\setup',speech:false}}));
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-setup').click();
 await expect(page.locator('#local-setup-dialog')).toBeVisible();
 await expect(page.locator('#local-setup-remove')).toBeVisible();
 await expect(page.locator('#local-setup-close')).toHaveText('Close');
});
test('when local AI is ready, the close button says Close',async({page})=>{
 await opened(page,{accounts:2});
 await page.evaluate(v=>{const w=window as any,old=w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);w.setup=v;w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{if(c!=='local_ai')return old(c,a);w.calls.push({c,a});const g=a.given;if(g.action==='jobs')return{jobs:[],availability:'Local AI: Ollama is not running.',task_enabled:false};if(g.action==='wizard_begin'||g.action==='wizard_view'||g.action==='wizard_refresh')return w.setup;if(g.action==='wizard_cancel'){w.setup={...w.setup,busy:false};return w.setup;}return w.setup;};},view({step:'done',busy:false}));
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Local AI');await page.keyboard.press('Enter');await page.locator('#local-setup').click();
 await expect(page.locator('#local-setup-dialog')).toContainText('Local AI is ready');
 await expect(page.locator('#local-setup-close')).toHaveText('Close');
 await page.locator('#local-setup-close').click();
 await expect(page.locator('#local-setup-dialog')).toHaveCount(0);
});

import {expect,test,type Page} from '@playwright/test';
import {boot,opened} from './shell-fixture';
test.describe.configure({mode:'parallel'});
// The smallest window TX allows, a laptop and an ultrawide screen.
const sizes=[[900,640],[1280,720],[3440,1440]];
/** Nothing may be cut off, lie over something else, or need scrolling where there is enough room. */
async function look(page:Page,name:string){
 await page.waitForTimeout(350);
 const bad=await page.evaluate(()=>{
  const W=innerWidth,H=innerHeight,out:string[]=[],say=(e:Element)=>(e.id?'#'+e.id:e.tagName.toLowerCase()+'.'+String((e as HTMLElement).className?.baseVal??e.className).split(' ')[0])+' "'+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,28)+'"';
  for(const g of document.querySelectorAll('#terminal,#sidebar,.topbar,.statusbar,.terminal-toolbar'))if(g.scrollWidth>g.clientWidth+2||g.id==='terminal'&&g.scrollHeight>g.clientHeight+2)out.push('has to scroll: '+(g.id||g.className)+' '+g.scrollWidth+'x'+g.scrollHeight+' in '+g.clientWidth+'x'+g.clientHeight);
  if(document.documentElement.scrollWidth>W+1)out.push('page wider than window: '+document.documentElement.scrollWidth);
  const modal=[...document.querySelectorAll('dialog[open]')].at(-1),scope:ParentNode=modal??document;
  const seen=(e:Element)=>(e as any).checkVisibility({opacityProperty:true,visibilityProperty:true})&&e.getBoundingClientRect().width>1&&e.getBoundingClientRect().height>1;
  const scrolls=(e:Element|null):boolean=>{for(let p=e?.parentElement;p;p=p.parentElement){const s=getComputedStyle(p);if(/auto|scroll/.test(s.overflowY+s.overflowX))return true;}return false;};
  const parts=[...scope.querySelectorAll('button,input,select,textarea,summary,[role=menuitem],h1,h2,.pane-label,.pane-status,.ai-row strong,.ai-row small')].filter(e=>seen(e)&&!e.closest('.xterm,.cm-editor'));
  for(const e of parts){const r=e.getBoundingClientRect();
   if(!scrolls(e)&&(r.left<-1||r.top<-1||r.right>W+1||r.bottom>H+1))out.push('outside window: '+say(e));
   for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const s=getComputedStyle(p);if(/auto|scroll/.test(s.overflowX+s.overflowY))break;if(/hidden|clip/.test(s.overflowX)){const q=p.getBoundingClientRect();if(r.right>q.right+2||r.left<q.left-2||r.bottom>q.bottom+2){out.push('cut off by '+say(p).slice(0,30)+': '+say(e));break;}}}
   const s=getComputedStyle(e);if((e as HTMLElement).scrollWidth>(e as HTMLElement).clientWidth+3&&s.textOverflow!=='ellipsis'&&/hidden|clip/.test(s.overflowX)&&!/INPUT|SELECT|TEXTAREA/.test(e.tagName))out.push('text cut without dots: '+say(e));}
  const press=parts.filter(e=>/BUTTON|INPUT|SELECT|SUMMARY/.test(e.tagName)&&!scrolls(e));
  for(let i=0;i<press.length;i++)for(let j=i+1;j<press.length;j++){const a=press[i],b=press[j];if(a.contains(b)||b.contains(a))continue;const x=a.getBoundingClientRect(),y=b.getBoundingClientRect(),w=Math.min(x.right,y.right)-Math.max(x.left,y.left),h=Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top);if(w>3&&h>3&&!a.closest('.ax-menu')&&!b.closest('.ax-menu'))out.push('overlap: '+say(a)+' and '+say(b));}
  for(const p of document.querySelectorAll('.terminal-pane')){const r=p.getBoundingClientRect();if(seen(p)&&(r.width<150||r.height<70))out.push(`small terminal ${Math.round(r.width)}x${Math.round(r.height)}`);}
  return [...new Set(out)].slice(0,14);
 });
 expect(bad,name).toEqual([]);
}
for(const [width,height] of sizes)for(const n of [4])test(`everything fits at ${width} x ${height}`,async({page})=>{
 test.setTimeout(55000);const at=`${width}x${height}-${n}`;await page.setViewportSize({width,height});await opened(page,{accounts:n});
 if(n===4)await look(page,at+'-start');
 await page.keyboard.press('F10');await page.waitForTimeout(1400);await look(page,at+'-ais');
 await page.locator('#profile-menu').click();await look(page,at+'-menu');await page.keyboard.press('Escape');
 await page.keyboard.press('Control+Shift+P');await look(page,at+'-commands');await page.keyboard.press('Escape');
 await page.locator('#settings-open').click();await look(page,at+'-settings');await page.keyboard.press('Escape');
 await page.locator('.tree-name',{hasText:'a.ts'}).first().click({timeout:3000}).catch(()=>{});await look(page,at+'-file');
 for(const side of ['right','left','bottom']){await page.keyboard.press('Control+Shift+P');await page.keyboard.type(`Move the terminal panel to the ${side}`);await page.keyboard.press('Enter');await look(page,at+'-panel-'+side);}
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Move the files to the');await page.keyboard.press('Enter');await look(page,at+'-files-right');
 // Smaller while it is open, and back again.
 await page.setViewportSize({width:900,height:640});await look(page,at+'-then-small');await page.setViewportSize({width,height});await look(page,at+'-and-back');
});

async function geometry(page:Page) {
 return page.evaluate(()=>{
  const bad:string[]=[], W=innerWidth,H=innerHeight;
  const visible=(e:Element)=>(e as HTMLElement).checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&e.getBoundingClientRect().width>2&&e.getBoundingClientRect().height>2;
  const label=(e:Element)=>e.id||e.getAttribute('aria-label')||e.textContent?.trim().slice(0,35)||e.tagName;
  const modal=[...document.querySelectorAll('dialog[open]')].at(-1);
  const scope=modal??document.querySelector('.ax-menu:not([hidden])')??document.querySelector('details[open] .command-list')??document.body;
  const scroller=(e:Element)=>{for(let p=e.parentElement;p&&p!==scope.parentElement;p=p.parentElement)if(/auto|scroll/.test(getComputedStyle(p).overflowX+getComputedStyle(p).overflowY))return p;return null;};
  const controls=[...scope.querySelectorAll('button,input,select,textarea,summary')].filter(e=>visible(e)&&!e.closest('.xterm,.cm-editor,.sr-only')&&!(document.querySelector('.agents-host:not([hidden])')&&e.closest('.source-panel')&&!e.closest('.agents-host')));
  for(const e of controls) {
   if(!visible(e)||e.closest('.xterm,.cm-editor,.sr-only'))continue;
   const r=e.getBoundingClientRect(),scroll=scroller(e);
   if(!scroll&&(r.left<-1||r.top<-1||r.right>W+1||r.bottom>H+1))bad.push('outside: '+label(e));
   if(!scroll)for(let p=e.parentElement;p&&p!==scope.parentElement;p=p.parentElement){const s=getComputedStyle(p),q=p.getBoundingClientRect();if(/hidden|clip/.test(s.overflowX+s.overflowY)&&(r.left<q.left-2||r.right>q.right+2||r.top<q.top-2||r.bottom>q.bottom+2)){bad.push('clipped: '+label(e)+' by '+label(p));break;}}
  }
  for(const e of (modal?[modal]:document.querySelectorAll('.topbar,.statusbar,.terminal-toolbar,.ax-menu,.command-list,#update-line'))) {
   if(!visible(e))continue;
   const r=e.getBoundingClientRect();
   if(r.left<-1||r.top<-1||r.right>W+1||r.bottom>H+1)bad.push('container outside: '+label(e));
   if(e.scrollWidth>e.clientWidth+2)bad.push('horizontal overflow: '+label(e));
  }
  const clipped=(e:Element)=>{const r=e.getBoundingClientRect(),v={left:Math.max(0,r.left),right:Math.min(W,r.right),top:Math.max(0,r.top),bottom:Math.min(H,r.bottom)};
   for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),q=p.getBoundingClientRect();if(/auto|scroll|hidden|clip/.test(s.overflowX)){v.left=Math.max(v.left,q.left);v.right=Math.min(v.right,q.right);}if(/auto|scroll|hidden|clip/.test(s.overflowY)){v.top=Math.max(v.top,q.top);v.bottom=Math.min(v.bottom,q.bottom);}}return v;};
  const rects=controls.map(clipped);
  for(let i=0;i<controls.length;i++)for(let j=i+1;j<controls.length;j++){
   const a=controls[i],b=controls[j];if(a.contains(b)||b.contains(a)||a.closest('.ax-menu,.command-list')||b.closest('.ax-menu,.command-list'))continue;
   const x=rects[i],y=rects[j];
   if(Math.min(x.right,y.right)-Math.max(x.left,y.left)>3&&Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)>3)bad.push('overlap: '+label(a)+' / '+label(b));
  }
  if(document.documentElement.scrollWidth>W+1)bad.push('page overflow');
  return [...new Set(bad)];
 });
}
async function clickId(page:Page,id:string) { await page.locator('#'+id).click(); }
async function command(page:Page,text:string) {
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill(text);await page.keyboard.press('Enter');
}

const longName='A very long project and account name for the responsive layout';
async function auditBoot(page:Page) {
 await page.addInitScript(longName=>{
  const w=window as any;w.pick='C:/projects/'+longName;
  w.settings=JSON.stringify({version:1,terminal:{scrollback:3000,maxSessions:8,profiles:[{id:'cmd',label:'Command Prompt',command:'cmd',args:[]}]},language:{enabled:false,command:'tsc',args:[]}});
  let real:any;
  Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{
   const old=v.invoke.bind(v);
   v.invoke=async(c:string,a:any)=>{
    if(c==='agent_accounts_list')return{revision:1,accounts:Array.from({length:8},(_,i)=>({id:'a'+i,name:longName+' '+i,provider:i%2?'codex':'claude',runtime:'native',model:'',authMode:'cli-isolated'}))};
    if(c==='git_branch')return 'feature/'+longName.replaceAll(' ','-');
    if(c==='local_ai')return{running:true,models:['small'],skills:[{id:'tidy',name:'Tidy dictation',input:'raw text',most:6000}],folder:'C:/skills',hears:false,setup:{model:'small',whisper:'',speech:''}};
    if(c==='list_wsl_distributions')return['archlinux'];
    if(c==='updates')return a.action==='status'?{enabled:true}:a.action==='check'?{version:'1.12.0',notes:longName}:null;
    if(c==='machines')return{ok:true,value:{machine:{id:'me',name:longName},on:false,projects:[],peers:[{id:'pc',name:longName,address:'http://example.test:47900',state:'paired',persistent:true}],requests:[],grants:[],capabilities:{start:false},transport:''}};
    return old(c,a);
   };real=v;
  }});
 },longName);
 await boot(page,{accounts:4,recent:['C:/projects/'+longName]});
}
async function checkGeometry(page:Page,where:string) {
 await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
 expect.soft(await geometry(page),where).toEqual([]);
}
async function checkDialog(page:Page,where:string) {
 const modal=page.locator('dialog[open]').last();await expect(modal,where).toBeVisible();
 await checkGeometry(page,where);
 const exit=modal.locator('button:visible').filter({hasText:/^(Close|Cancel|Keep editing|Not now|Done|Start fresh)$/}).first();
 if(await exit.count()) {
  await exit.scrollIntoViewIfNeeded();
  const box=await exit.boundingBox(),viewport=page.viewportSize()!;
  expect.soft(box&&box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width+1&&box.y+box.height<=viewport.height+1,where+' exit reachable').toBe(true);
  if(await exit.isEnabled())await exit.click({trial:true});
 }
 await page.keyboard.press('Escape');await expect(modal).not.toBeVisible();
}
// Windows scaling reduces CSS viewport size while increasing physical pixels per CSS pixel.
// This models the layout effect; it is not a native Windows DPI-change test.
for(const [width,height] of [[700,500],[900,600],[1100,700],[1380,880],[1920,1080]])for(const scale of [1,1.25,1.5]) {
 test.describe(`${width}x${height} at ${scale*100}%`,()=>{
  test.use({viewport:{width:Math.floor(width/scale),height:Math.floor(height/scale)},deviceScaleFactor:scale});
  test('main screens, long names and one through eight terminals',async({page})=>{
   test.setTimeout(120000);await auditBoot(page);
   await checkGeometry(page,'welcome');
   await clickId(page,'welcome-open');await expect(page.locator('#workspace-name')).toContainText(longName);
   await checkGeometry(page,'project');await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(8);
   await expect(page.locator('.pane-status').last()).toHaveText('Ready');await checkGeometry(page,'AI list');
   for(let count=8;count>=1;count--) {
    if(await page.locator('#terminal').getAttribute('data-split')!=='grid')await command(page,'Arrange terminals in a grid');
    await checkGeometry(page,`${count} grid terminals`);
    // Every pane can be brought into view without horizontal scrolling.
    const terminal=page.locator('#terminal');
    expect.soft(await terminal.evaluate(e=>e.scrollWidth<=e.clientWidth+2),'grid width').toBe(true);
    await page.locator('.terminal-pane').last().scrollIntoViewIfNeeded();
    await command(page,'Arrange terminals in a grid');await checkGeometry(page,`${count} terminal tabs`);
    if(count>1){
     const close=page.locator('#terminal-tabs button[aria-label^="Close terminal"]').last();
     await close.scrollIntoViewIfNeeded();await close.click();
     const ask=page.locator('dialog[open]').last();await expect(ask).toBeVisible();
     await ask.getByRole('button',{name:'Continue',exact:true}).click();await expect(page.locator('.terminal-pane')).toHaveCount(count-1);
    }
   }
   await page.locator('.tree-name',{hasText:'a.ts'}).first().click();await checkGeometry(page,'editor');
   for(const side of ['right','left','bottom']){await command(page,'Move the terminal panel to the '+side);await checkGeometry(page,'editor panel '+side);}
   await page.keyboard.press('F7');await checkGeometry(page,'review');
   await page.locator('#agents-open').click();await checkGeometry(page,'Agents');await page.locator('.agents-host-close').click();
   for(const id of ['file-actions-toggle','view-actions-toggle','terminal-actions-toggle','agents-actions-toggle','profile-menu']){
    if(!await page.locator('#'+id).count())continue;
    await clickId(page,id);await checkGeometry(page,id);await page.keyboard.press('Escape');
   }
   await page.keyboard.press('F9');await checkDialog(page,'projects palette');
   await page.keyboard.press('Control+Shift+P');await checkDialog(page,'command palette');
   await clickId(page,'settings-open');await checkDialog(page,'Settings');
   await clickId(page,'settings-open');await page.locator('#settings-update-check').click();await page.locator('#settings-cancel').click();
   await expect(page.locator('#update-line')).toBeVisible();await checkGeometry(page,'update notice');
   await clickId(page,'update-notes');await checkDialog(page,'update release notes');
   for(const text of ['Your machines','Reading: news','Plan: one AI','Team board and inbox','Add an AI account','Choose AIs to launch','Give an AI a secret','Local AI','Separate copies','One task, several AIs','Ask several AIs','Scheduled tasks','AI usage and limits',"What's new in TX",'New project']){
    await command(page,text);await checkDialog(page,text);
   }
   // Static dialogs are created at startup. Exercise their bounds and dismissal,
   // including dialogs whose real trigger needs a disk conflict or a crash.
   const shells=await page.locator('dialog:not([open])').evaluateAll(ds=>ds.map(d=>d.id));
   for(const id of shells){
    if(!id||['command-palette','settings-dialog'].includes(id)||!await page.locator('#'+id).count())continue;
    await page.locator('#'+id).evaluate((d:HTMLDialogElement)=>d.showModal());
    await checkDialog(page,'static dialog '+id);
   }
  });
 });
}

// Layout evidence: keep matching before/after pictures beside the test results.
async function overrides(page:Page,on:boolean){
 await page.evaluate(on=>{
  for(const sheet of document.styleSheets)for(const rule of sheet.cssRules)
   if(rule instanceof CSSMediaRule&&rule.cssText.includes('terminal-body / inline-size'))rule.media.mediaText=on?'screen':'not all';
 },on);
 await page.waitForTimeout(250);
}

for(const width of [1380,1920])test(`base appearance preserved at ${width}`,async({page},info)=>{
 await page.setViewportSize({width,height:width===1380?880:1080});await opened(page);
 for(const state of ['project','terminals','menu','settings']){
  if(state==='terminals'){await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');}
  if(state==='menu')await page.locator('#profile-menu').click();
  if(state==='settings'){await page.keyboard.press('Escape');await page.locator('#settings-open').click();}
  if(state==='project'||state==='terminals')await page.locator('#workspace-name').focus();await page.waitForTimeout(400);
  const options={animations:'disabled' as const,mask:[page.locator('#notice'),page.locator('.xterm-cursor')]};
  await overrides(page,false);const base=await page.screenshot({...options,path:info.outputPath(state+'-base.png')});
  await overrides(page,true);const updated=await page.screenshot({...options,path:info.outputPath(state+'-updated.png')});
  const difference=await page.evaluate(async([a,b])=>{
   const pixels=async(s:string)=>{const image=await createImageBitmap(new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],{type:'image/png'}));const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const context=canvas.getContext('2d')!;context.drawImage(image,0,0);return context.getImageData(0,0,image.width,image.height).data;};
   const x=await pixels(a),y=await pixels(b);let changed=0,strong=0;
   for(let i=0;i<x.length;i+=4){const delta=Math.max(...[0,1,2].map(c=>Math.abs(x[i+c]-y[i+c])));if(delta)changed++;if(delta>8)strong++;}return{changed,strong};
  },[base.toString('base64'),updated.toString('base64')]);
  // Chromium rounds a few blurred border and SVG edge pixels differently after reflow.
  expect(difference.changed,state+' changed pixels').toBeLessThanOrEqual(64);
  // With the fonts of GitHub's Linux, four pixels at the edge of one letter in the status bar change more.
  expect(difference.strong,state+' clearly changed pixels').toBeLessThanOrEqual(6);
 }
});
test('small window fixes have a failing base and terminals refit after wrapping',async({page},info)=>{
 await page.setViewportSize({width:700,height:500});await auditBoot(page);
 await page.locator('#welcome-open').click();
 await overrides(page,false);expect((await geometry(page)).length,'base toolbar is clipped or overlapping').toBeGreaterThan(0);
 await page.screenshot({path:info.outputPath('700-base.png')});
 await overrides(page,true);await checkGeometry(page,'fixed top bar');
 await page.screenshot({path:info.outputPath('700-updated.png')});
 await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 await command(page,'Arrange terminals in a grid');
 await page.setViewportSize({width:466,height:333});
 await overrides(page,false);
 // The shipped grid never overflows, but without the overrides its panes are too narrow to read.
 const narrowest=()=>page.evaluate(()=>Math.min(...[...document.querySelectorAll('.terminal-pane')].map(e=>e.getBoundingClientRect().width))),narrow=await narrowest();
 await overrides(page,true);expect(await narrowest(),'panes get wider').toBeGreaterThan(narrow+10);
 expect(await page.locator('#terminal').evaluate(e=>e.scrollWidth<=e.clientWidth+2),'fixed grid fits').toBe(true);
 await page.screenshot({path:info.outputPath('scaled-grid.png')});
 await command(page,'Arrange terminals in a grid');
 const before=await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_resize').length);
 await page.setViewportSize({width:1100,height:700});
 await expect.poll(()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_resize').length)).toBeGreaterThan(before);
 await page.waitForTimeout(500);
 const settled=await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_resize').length);
 await page.waitForTimeout(500);
 expect(await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_resize').length),'no repeated resize loop').toBe(settled);
 await page.setViewportSize({width:466,height:333});
 await command(page,"What's new in TX");await expect(page.locator('#whats-new-dialog')).toBeVisible();
 await overrides(page,false);expect(await geometry(page)).toContain('container outside: whats-new-dialog');
 await overrides(page,true);await checkGeometry(page,'release notes fit');
 await page.screenshot({path:info.outputPath('scaled-dialog.png')});
});

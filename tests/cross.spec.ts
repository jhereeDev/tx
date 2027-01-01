import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';

async function palette(page:Page,name:string){
 await page.keyboard.press('Control+Shift+P');
 await page.locator('#palette-input').fill(name);
 await page.keyboard.press('Enter');
}

async function slowSearch(page:Page){
 await page.evaluate(()=>{
  const w=window as any, old=w.__TAURI_INTERNALS__.invoke;
  w.__TAURI_INTERNALS__.invoke=async(c:string,a:any)=>{
   if(c==='search_all'&&a?.given?.action!=='stop'&&a?.given?.action!=='open'){
    w.calls.push({c,a});
    await new Promise(r=>setTimeout(r,700));
    return{searchId:'s1',ready:false,stopped:false,hits:[],more:false};
   }
   return old(c,a);
  };
 });
}

async function slowGit(page:Page){
 await page.evaluate(()=>{
  const w=window as any;
  let n=0; const plans=new Map<string,any>(), jobs=new Map<string,any>();
  w.g={head:'a'.repeat(40),branch:'main',unborn:false,detached:false,upstream:'origin/main',ahead:1,behind:0,operation:null,files:[{path:'a.ts',index:' ',worktree:'M',conflict:false}]};
  w.ran=[];
  w.gitControl=async(q:any)=>{
   const s=w.g;
   switch(q.action){
    case'status':return structuredClone({...s,activeAis:[]});
    case'remotes':return{remotes:[{name:'origin',host:'example.invalid',fetchAddress:'https://example.invalid/shop.git',pushAddress:'https://example.invalid/shop.git'}]};
    case'conflicts':return{files:[],operation:null,oursMeaning:'Your current branch',theirsMeaning:'The incoming change'};
    case'log':return{commits:[],cursor:null,limited:false};
    case'branches':return{branches:[{name:'main',oid:'a',current:true,remote:false,upstream:'origin/main'}]};
    case'stashes':return{stashes:[]};case'tags':return{tags:[]};case'recoveries':return{checkpoints:[]};
    case'prepare':{const id='p'+ ++n;const level=q.operation==='add'||q.operation==='unstage'?'now':'confirm';plans.set(id,{...q,level});return{planId:id,operation:q.operation,level,summary:'',details:q.args?.message?{message:q.args.message}:{},activeAis:[],checkpointRequired:q.operation!=='add'&&q.operation!=='unstage'};}
    case'execute':{const p=plans.get(q.planId);plans.delete(q.planId);w.ran.push(p.operation);const id='j'+ ++n;const running=p.operation==='commit';jobs.set(id,{jobId:id,state:running?'running':'done',message:running?'Git is working…':'Git finished this action.'});if(!running&&p.operation==='add')for(const f of s.files){f.index='M';f.worktree=' ';}return{jobId:id,state:running?'running':'done'};}
    case'result':return jobs.get(q.jobId);
    case'stop':{const job=jobs.get(q.jobId);if(job){job.state='stopped';job.message='Git was stopped before changing your files.';}return{};}
   }
   throw Error('Unknown Git query.');
  };
 });
}

async function machinesReady(page:Page){
 await page.addInitScript(()=>{
  const w=window as any;
  w.m={on:true,projects:[{id:'L1',name:'fixture',shared:true,remember:false}],peers:[],requests:[],grants:[],done:[],may:true};
  let real:any;
  Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{
   const old=v.invoke.bind(v);w.listeners={};
   v.invoke=async(c:string,a:any)=>{
    if(c==='plugin:event|listen'){w.listeners[a.event]=v.callbacks.get(a.handler);return old(c,a);}
    if(c!=='machines')return old(c,a);
    w.calls.push({c,a});
    const g=a.given,m=w.m;
    const ok=(value:any)=>({ok:true,value:structuredClone(value)});
    const over=()=>ok({machine:{id:'me',name:'Laptop'},current_project_id:'L1',on:m.on,address:null,network_id:null,projects:m.projects,peers:m.peers,requests:m.requests,grants:m.grants,capabilities:{start:false}});
    switch(g.action){
     case'view':return over();
     case'restore':return over();
     case'publish':return ok({on:m.on});
     case'still':return ok({may:m.may});
     case'complete':m.done.push(g);return ok(null);
    }
    return{ok:false,error:{code:'unsupported',message:'Not in this version.'}};
   };
   real=v;
  }});
 });
}

test('closing a project stops a search that is still counting',async({page})=>{
 await opened(page);
 await slowSearch(page);
 await palette(page,'Search everything');
 await expect(page.locator('#search-all-dialog')).toBeVisible();
 await page.locator('#search-all-input').fill('café');
 await page.locator('#search-all-go').click();
 await expect(page.locator('#search-all-status')).toContainText('Searching');
 await expect.poll(async()=>(await calls(page,'search_all')).filter((a:any)=>a.given?.action==='start').length).toBeGreaterThan(0);
 await page.evaluate(()=>document.getElementById('close-project')?.click());
 await expect(page.locator('#notice')).toHaveText('Project closed.',{timeout:8000});
 await expect(page.locator('#search-all-dialog')).toBeHidden();
 await expect.poll(async()=>(await calls(page,'search_all')).filter((a:any)=>a.given?.action==='stop').length).toBeGreaterThan(0);
 const after=await calls(page,'search_all');
 await page.waitForTimeout(900);
 const later=await calls(page,'search_all');
 expect(later.length).toBe(after.length);
});

for(const name of ['Undo a prompt','Plan: one AI hands out the work','Challenge this change','Never do this','Team board and inbox','Ask several AIs…','Scheduled tasks…','Your machines…','Your AIs on your phone or laptop…']){
 test('closing a project closes '+name,async({page})=>{
  await opened(page,{accounts:2});
  await page.evaluate(()=>{(window as any).undo={points:[]};});
  await palette(page,name);
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await page.evaluate(()=>document.getElementById('close-project')?.click());
  await expect(page.locator('#notice')).toHaveText('Project closed.',{timeout:8000});
  await expect(page.locator('dialog[open]'), name+' stayed open after the project closed').toHaveCount(0);
 });
}

test('closing a project closes Git',async({page})=>{
 await opened(page);
 await page.locator('#changes-tab').click();
 await page.locator('#git-open').click();
 await expect(page.locator('#git-dialog')).toBeVisible();
 await page.evaluate(()=>document.getElementById('close-project')?.click());
 await expect(page.locator('#notice')).toHaveText('Project closed.',{timeout:8000});
 await expect(page.locator('dialog[open]'), 'Git stayed open after the project closed').toHaveCount(0);
});

test('undo does not put files back while a Git action is still running',async({page})=>{
 await opened(page);
 await slowGit(page);
 await page.evaluate(()=>{(window as any).undo={points:[{id:'u1',sessionId:1,copyName:null,created:1798734600,state:'ready',reason:{code:'ready',text:'You can put back the files.'},ambiguous:false,chat:{mode:'filesOnly',text:'Only the files go back.'}}],files:[{path:'src/app.ts',change:'modified',eligible:true,selected:true,reason:{code:'ok',text:'ok'}}],result:{state:'done',restored:['src/app.ts'],left:[],undoPointId:null,chat:{mode:'filesOnly',text:'Only the files go back.'},noticePending:false}};});
 await page.locator('#changes-tab').click();
 await page.locator('#git-open').click();
 await expect(page.locator('#git-dialog')).toBeVisible();
 await page.locator('#git-message').fill('Cart keeps its items');
 await page.locator('#git-commit').click();
 await expect(page.locator('#git-card')).toBeVisible();
 await page.locator('#git-card-yes').click();
 await expect(page.locator('#git-line')).toContainText('Git is working');
 await page.locator('#git-close').click();
 await expect(page.locator('#git-dialog')).toHaveCount(0);
 await palette(page,'Undo a prompt');
 const undo=page.locator('#undo-dialog');
 await expect(undo).toBeVisible();
 await undo.getByRole('button',{name:'See files'}).click();
 await undo.getByRole('button',{name:'Put back 1 file'}).click();
 await page.waitForTimeout(400);
 const applied=(await calls(page,'prompt_undo')).filter((a:any)=>a.given?.action==='apply');
 expect(applied, 'undo wrote files while Git was still running').toEqual([]);
 await expect(undo.getByRole('alert')).toContainText(/Git/i);
});

test('Never do this while a plan dialog is open does not leave two questions',async({page})=>{
 await opened(page,{accounts:2});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 await expect.poll(async()=>page.evaluate(()=>!!(window as any).catalogue?.find((a:any)=>a.id==='file-guard')),{timeout:15000}).toBe(true);
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.evaluate(()=>{
  const w=window as any, entry=w.catalogue.find((a:any)=>a.id==='file-guard');
  w.asks_=[{request:'r-guard',id:'file-guard',label:entry.label,args:{},why:'rule',from:{id:1,name:'Claude One'},level:entry.level,expires:Math.floor(Date.now()/1000)+600}];
 });
 await page.waitForTimeout(1800);
 await expect(page.locator('.control-card')).toHaveCount(0);
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.keyboard.press('Escape');
 const card=page.locator('.control-card');
 await expect(card).toBeVisible({timeout:8000});
 await card.getByRole('button',{name:'Yes, do it'}).click();
 await expect(page.locator('#file-guard-dialog')).toBeVisible();
 await expect(page.locator('dialog[open]')).toHaveCount(1);
});

test('a second dialog does not open from the palette while the plan is open',async({page})=>{
 await opened(page,{accounts:2});
 await palette(page,'Plan: one AI hands out the work');
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.keyboard.press('Control+Shift+P');
 const paletteOpen=await page.locator('#palette-input').isVisible().catch(()=>false);
 if(paletteOpen){
  await page.locator('#palette-input').fill('Never do this');
  await page.keyboard.press('Enter');
 }
 await page.waitForTimeout(300);
 const open=await page.locator('dialog[open]').evaluateAll(nodes=>nodes.map(n=>(n as HTMLElement).id));
 expect(open.length, 'two dialogs asked at once: '+open.join(',')).toBeLessThan(2);
});

test('a control card waits until the open dialog can be left',async({page})=>{
 await opened(page,{accounts:2});
 await page.keyboard.press('F10');
 await expect.poll(async()=>(await calls(page,'terminal_control')).filter((a:any)=>a.given?.action==='publish').length,{timeout:15000}).toBeGreaterThan(0);
 await page.evaluate(()=>{(window as any).undo={points:[]};});
 await palette(page,'Undo a prompt');
 await expect(page.locator('#undo-dialog')).toBeVisible();
 await page.evaluate(()=>{
  const w=window as any, entry=w.catalogue.find((a:any)=>a.id==='talk');
  w.asks_=[{request:'r-talk',id:'talk',label:entry.label,args:{on:true},why:'talk',from:{id:1,name:'Claude One'},level:'confirm',expires:Math.floor(Date.now()/1000)+600}];
 });
 await page.waitForTimeout(1800);
 await expect(page.locator('.control-card')).toHaveCount(0);
 await page.keyboard.press('Escape');
 await expect(page.locator('#undo-dialog')).toBeHidden();
 const card=page.locator('.control-card');
 await expect(card).toBeVisible({timeout:8000});
 await card.getByRole('button',{name:'No'}).click();
 await expect.poll(async()=>(await calls(page,'terminal_control')).map((a:any)=>a.given).filter((g:any)=>g.action==='finish').at(-1)).toMatchObject({state:'refused'});
});

test('See changes opens while the plan is open, and Escape closes only that question',async({page})=>{
 await opened(page,{accounts:2});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await page.evaluate(ids=>{
  const w=window as any;
  w.plan={goal:'Faster cart',stage:'running',rev:2,lead:0,asked:'yes',sends:1,most:16,active:1,crew:ids.map((id:number,n:number)=>({key:'AB'[n],session:id,name:['Claude One','Codex One'][n],provider:['claude','codex'][n],open:true})),steps:[{n:1,title:'Step 1',detail:'Do it',files:['a.ts'],check:'npm test',who:'A',reviewer:'B',state:'yours',since:1,sent:'yes',tries:0,back:'',result:{summary:'Fixed',checks:'ok',at:1,nothing:false},verdict:null}]};
  w.planDiff='diff --git a/a.ts b/a.ts\n';
 },ids);
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.getByRole('button',{name:'See changes'}).click();
 await expect(page.locator('#plan-diff-dialog')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.locator('#plan-diff-dialog')).toHaveCount(0);
 await expect(page.locator('#plan-dialog')).toBeVisible();
});

test('closing a project closes See changes with the plan',async({page})=>{
 await opened(page,{accounts:2});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await page.evaluate(ids=>{
  const w=window as any;
  w.plan={goal:'Faster cart',stage:'running',rev:2,lead:0,asked:'yes',sends:1,most:16,active:1,crew:ids.map((id:number,n:number)=>({key:'AB'[n],session:id,name:['Claude One','Codex One'][n],provider:['claude','codex'][n],open:true})),steps:[{n:1,title:'Step 1',detail:'Do it',files:['a.ts'],check:'npm test',who:'A',reviewer:'B',state:'yours',since:1,sent:'yes',tries:0,back:'',result:{summary:'Fixed',checks:'ok',at:1,nothing:false},verdict:null}]};
  w.planDiff='diff --git a/a.ts b/a.ts\n';
 },ids);
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.getByRole('button',{name:'See changes'}).click();
 await expect(page.locator('#plan-diff-dialog')).toBeVisible();
 await page.evaluate(()=>document.getElementById('close-project')?.click());
 if(await page.locator('#leave-dialog').isVisible().catch(()=>false)) await page.locator('#leave-here').click();
 await expect(page.locator('#notice')).toHaveText('Project closed.',{timeout:8000});
 await expect(page.locator('dialog[open]'), 'See changes stayed open after the project closed').toHaveCount(0);
});

test('Escape closes each TX 2 dialog and focus does not fall to the page',async({page})=>{
 await opened(page,{accounts:2});
 await page.evaluate(()=>{(window as any).undo={points:[]};});
 const names=['Undo a prompt','Search everything','Never do this','Plan: one AI hands out the work','Challenge this change'];
 for(const name of names){
  await palette(page,name);
  const dialog=page.locator('dialog[open]').last();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const tag=await page.evaluate(()=>document.activeElement?.tagName??'');
  expect(tag, name+' left focus on '+tag).not.toBe('BODY');
 }
 await page.locator('#changes-tab').click();
 await page.locator('#git-open').click();
 await expect(page.locator('#git-dialog')).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.locator('dialog[open]')).toHaveCount(0);
 const tag=await page.evaluate(()=>document.activeElement?.tagName??'');
 expect(tag, 'Git left focus on '+tag).not.toBe('BODY');
});

test('hand-over in the middle of a plan step does not send that step to the stopped AI',async({page})=>{
 await opened(page,{accounts:2});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await page.evaluate(([ids])=>{
  const w=window as any;
  w.plan={goal:'Faster cart',stage:'running',rev:3,lead:0,asked:'yes',sends:1,most:16,active:1,crew:ids.map((id:number,n:number)=>({key:'AB'[n],session:id,name:['Claude One','Codex One'][n],provider:['claude','codex'][n],open:true})),steps:[{n:1,title:'Step 1',detail:'Do it',files:['a.ts'],check:'npm test',who:'A',reviewer:'B',state:'working',since:Math.floor(Date.now()/1000),sent:'yes',tries:0,back:'',result:null,verdict:null}]};
 },[ids]);
 await say(page,0,'\x1b[2J\x1b[H✻ Working… (esc to interrupt)\r\n');
 await expect(page.locator('.pane-status').first()).toHaveText('Working');
 const reset=Math.floor(Date.now()/1000)+1800, now=Math.floor(Date.now()/1000);
 await page.evaluate(([ids,reset,now])=>{(window as any).usage=[
  {id:ids[0],login:'claude|c1',windows:[{used:100,minutes:300,resets:reset}],at:now,until:reset,cut:reset},
  {id:ids[1],login:'claude|c2',windows:[{used:10,minutes:300,resets:reset}],at:now,until:null,cut:null}
 ];},[ids,reset,now] as const);
 const toast=page.locator('.toast').filter({hasText:'Continue in another AI'});
 await expect(toast).toBeVisible({timeout:12000});
 await toast.getByRole('button',{name:'Continue in another AI'}).click();
 await page.waitForTimeout(1500);
 const writes=(await calls(page,'terminal_write')).filter((a:any)=>a.id===ids[0]).map((a:any)=>a.data).join('');
 expect(writes).not.toContain('DO STEP');
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toContainText(/limit|closed|Needs you|stopped|hand/i);
});

test('switching projects quickly with 8 AIs leaves one project and its terminals',async({page})=>{
 await opened(page,{accounts:8,recent:['C:\\fixture','C:\\other']});
 await page.keyboard.press('F10');
 await expect(page.locator('.terminal-pane')).toHaveCount(8,{timeout:20000});
 await page.evaluate(()=>{(window as any).slowOpen=true;});
 await page.keyboard.press('F9');
 await page.locator('#palette-input').fill('other');
 await page.keyboard.press('Enter');
 await page.keyboard.press('F9');
 if(await page.locator('#palette-input').isVisible().catch(()=>false)){
  await page.locator('#palette-input').fill('fixture');
  await page.keyboard.press('Enter');
 }
 await expect(page.locator('#workspace-name')).toContainText(/other|fixture/,{timeout:12000});
 await expect(page.locator('#workspace-name')).not.toHaveText('');
 const panes=await page.locator('.terminal-pane').count();
 expect(panes).toBeLessThanOrEqual(8);
 const name=await page.locator('#workspace-name').innerText();
 expect(name.includes('other')||name.includes('fixture')).toBe(true);
});

test('every TX 2 dialog fits at 700 px in the light look',async({page})=>{
 await page.setViewportSize({width:700,height:760});
 await page.emulateMedia({colorScheme:'light'});
 await opened(page,{accounts:2});
 await page.evaluate(()=>{(window as any).undo={points:[{id:'u1',sessionId:1,copyName:null,created:1798734600,state:'ready',reason:{code:'ready',text:'You can put back the files.'},ambiguous:false,chat:{mode:'filesOnly',text:'Only the files go back. The AI still remembers this prompt.'}}],files:[{path:'src/a/very/long/folder/name/that/goes/on/and/on/component-with-a-long-name.test.ts',change:'modified',eligible:true,selected:true,reason:{code:'ok',text:'ok'}}]};});
 const names=['Undo a prompt','Search everything','Never do this','Plan: one AI hands out the work','Challenge this change','Git','Team board and inbox','Ask several AIs…','Scheduled tasks…','Your machines…','Your AIs on your phone or laptop…'];
 const bad:string[]=[];
 const check=async(name:string)=>{
  const dialog=page.locator('dialog[open]').last();
  await expect(dialog).toBeVisible();
  const report=await dialog.evaluate(el=>{
   const box=el.getBoundingClientRect();
   const buttons=[...el.querySelectorAll('button')].filter(b=>b.getClientRects().length);
   const outside=buttons.filter(b=>{const r=b.getBoundingClientRect();return r.right>box.right+1||r.left<box.left-1||r.bottom>innerHeight+1;}).map(b=>b.textContent);
   const cut=[...el.querySelectorAll('h2,p,button,label,strong')].filter(n=>{const s=getComputedStyle(n);return n.scrollWidth>n.clientWidth+2&&s.overflow!=='visible'&&s.textOverflow!=='ellipsis';}).map(n=>(n.textContent||'').slice(0,40));
   const lum=(c:string)=>{const m=c.match(/[\d.]+/g)?.map(Number)??[0,0,0];const f=(v:number)=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;};return 0.2126*f(m[0])+0.7152*f(m[1])+0.0722*f(m[2]);};
   const title=el.querySelector('h2');
   const contrast=title?(()=>{const a=lum(getComputedStyle(title).color),b=lum(getComputedStyle(el).backgroundColor);const hi=Math.max(a,b),lo=Math.min(a,b);return (hi+0.05)/(lo+0.05);})():0;
   return {width:box.width,right:box.right,outside,cut,contrast,bg:getComputedStyle(el).backgroundColor,color:title?getComputedStyle(title).color:''};
  });
  if(report.right>701||report.outside.length||report.cut.length||report.contrast<4.5) bad.push(name+' '+JSON.stringify(report));
 };
 for(const name of names){
  if(name==='Git'){await page.locator('#changes-tab').click();await page.locator('#git-open').click();}
  else await palette(page,name);
  if(name==='Undo a prompt') await page.locator('dialog[open]').last().getByRole('button',{name:'See files'}).click();
  await check(name);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
 }
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready']);
 const ids=(await calls(page,'start_terminal')).map((a:any)=>a.id);
 await page.evaluate(ids=>{
  const w=window as any;
  w.plan={goal:'Faster cart',stage:'running',rev:2,lead:0,asked:'yes',sends:1,most:16,active:1,crew:ids.map((id:number,n:number)=>({key:'AB'[n],session:id,name:['Claude One','Codex One'][n],provider:['claude','codex'][n],open:true})),steps:[{n:1,title:'Step 1',detail:'Do it',files:['a.ts'],check:'npm test',who:'A',reviewer:'B',state:'yours',since:1,sent:'yes',tries:0,back:'',result:{summary:'Fixed',checks:'ok',at:1,nothing:false},verdict:null}]};
  w.planDiff='diff --git a/a.ts b/a.ts\n+a very long line of a changed file that should stay readable at seven hundred pixels\n';
 },ids);
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toBeVisible();
 await page.getByRole('button',{name:'See changes'}).click();
 await check('See changes');
 expect(bad, bad.join('\n')).toEqual([]);
});

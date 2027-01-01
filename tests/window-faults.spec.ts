import {expect,test,type Page} from '@playwright/test';
import {boot,opened,say} from './shell-fixture';

const BOX='\x1b[2J\x1b[H❯ ';
const WORK='\x1b[2J\x1b[H✻ Thinking…\r\n❯ ';
const LONG=[{key:'u1',who:'you',text:'Fix the cart'},{key:'a1',who:'ai',text:Array.from({length:36},(_,i)=>`Answer line ${i+1}. The cart keeps its items and the total stays at zero or above.`).join('\n\n')}];

async function mockChat(page:Page){
 await page.addInitScript(messages=>{const w=window as any;let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{
  if(c==='terminal_conversation'){w.calls.push({c,a});return{rev:'r1',more:false,messages:structuredClone(messages)};}
  return old(c,a);};real=v;}});},LONG);
}

async function chatReady(page:Page,accounts:number){
 await page.evaluate(()=>localStorage.clear()).catch(()=>{});
 await opened(page,{accounts});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveCount(accounts);
 await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms??{}).length)).toBe(accounts);
 for(let i=0;i<accounts;i++)await say(page,i,BOX);
 if(await page.locator('#terminal').getAttribute('data-split')!=='grid')await page.evaluate(()=>document.querySelector<HTMLButtonElement>('#grid-terminal')!.click());
 await expect(page.locator('#terminal')).toHaveAttribute('data-split','grid');
}

const sizes=[{width:1000,height:650},{width:1280,height:800},{width:1600,height:1000}] as const;

for(const size of sizes)test(`chat fits its pane in a grid at ${size.width}x${size.height}`,async({page})=>{
 test.setTimeout(120000);
 await page.setViewportSize(size);
 await mockChat(page);
 for(const accounts of [2,3,4]){
  await chatReady(page,accounts);
  const panes=page.locator('.terminal-pane:not([hidden])');
  await expect(panes).toHaveCount(accounts);
  for(let i=0;i<accounts;i++){
   const pane=panes.nth(i);
   if(await pane.getAttribute('data-view')!=='chat')await pane.locator('.pane-view').click();
   const chat=pane.locator('.ai-chat');
   await expect(chat).toBeVisible();
   await expect(chat.locator('.ai-talk')).toContainText('Answer line 36');
   const seen=await pane.evaluate(el=>{
    const box=(n:Element)=>{const r=n.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height};};
    const pane=box(el),chat=box(el.querySelector('.ai-chat')!),talk=el.querySelector('.ai-talk')!,message=box(el.querySelector('.ai-box')!),term=el.querySelector('.terminal-instance')!,style=getComputedStyle(term),area=box(document.querySelector('#terminal')!);
    return{pane,chat,message,area,talk:{scroll:talk.scrollHeight,client:talk.clientHeight,overflow:getComputedStyle(talk).overflowY},minW:style.minWidth,minH:style.minHeight,view:el.getAttribute('data-view')};
   });
   expect(seen.view,`grid ${accounts} pane ${i}`).toBe('chat');
   expect(seen.minW).toBe('760px');
   expect(seen.minH).toBe('780px');
   expect(seen.chat.top).toBeGreaterThanOrEqual(seen.pane.top-1);
   expect(seen.chat.bottom).toBeLessThanOrEqual(seen.pane.bottom+1);
   expect(seen.chat.left).toBeGreaterThanOrEqual(seen.pane.left-1);
   expect(seen.chat.right).toBeLessThanOrEqual(seen.pane.right+1);
   expect(seen.message.top).toBeGreaterThanOrEqual(seen.pane.top-1);
   expect(seen.message.bottom).toBeLessThanOrEqual(seen.pane.bottom+1);
   expect(seen.message.bottom).toBeLessThanOrEqual(size.height+1);
   expect(seen.pane.bottom).toBeLessThanOrEqual(seen.area.bottom+1);
   expect(seen.talk.overflow).toMatch(/auto|scroll/);
   expect(seen.talk.scroll).toBeGreaterThan(seen.talk.client+8);
   await chat.locator('.ai-talk').evaluate(el=>{el.scrollTop=el.scrollHeight;});
   await expect(chat.locator('.ai-talk')).toContainText('Answer line 36');
  }
 }
});

test('the ready notice goes when an AI is no longer ready',async({page})=>{
 await page.setViewportSize({width:1280,height:800});
 await opened(page,{accounts:3});
 await page.keyboard.press('F10');
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready','Ready']);
 await expect(page.locator('#notice')).toHaveText('3 AI terminals are ready.');
 await say(page,0,WORK);
 await expect(page.locator('.pane-status').first()).toHaveText('Working');
 await expect(page.locator('#notice')).not.toHaveText('3 AI terminals are ready.');
});

for(const size of sizes)test(`the project name stays whole at ${size.width}x${size.height}`,async({page})=>{
 await page.setViewportSize(size);
 await boot(page);
 await page.evaluate(()=>{(window as any).pick='C:\\Users\\me\\work\\shop';});
 await page.locator('#welcome-open').click();
 const name=page.locator('#workspace-name strong');
 await expect(name).toHaveText('shop');
 const cut=await name.evaluate(el=>({text:el.textContent,scroll:el.scrollWidth,client:el.clientWidth}));
 expect(cut.scroll-cut.client,`${cut.text} is cut`).toBeLessThanOrEqual(1);
});

const repo=(page:Page)=>page.evaluate(()=>{const w=window as any;w.gitControl=async(q:any)=>{
 if(q.workspaceRoot!=='C:\\fixture')throw Error('Another project is open.');
 if(q.action==='status')return{head:'a'.repeat(40),branch:'main',unborn:false,detached:false,upstream:'origin/main',ahead:0,behind:0,operation:null,files:[],activeAis:[]};
 if(q.action==='remotes')return{remotes:[{name:'origin',host:'example.invalid',fetchAddress:'https://example.invalid/shop.git',pushAddress:'https://example.invalid/shop.git'}]};
 if(q.action==='conflicts')return{files:[],operation:null,oursMeaning:'',theirsMeaning:''};
 if(q.action==='log'){const n=w.manyLogs?24:1;return{commits:Array.from({length:n},(_,i)=>({oid:String(i).padStart(40,'b'),parents:[],subject:i?`Step ${i}`:'Cart keeps items',author:'Ana',at:1798734000-i,refs:i?[]:['HEAD -> main']})),cursor:null,limited:false};}
 if(q.action==='branches')return{branches:[{name:'main',oid:'a',current:true,remote:false,upstream:'origin/main'}]};
 if(q.action==='stashes')return{stashes:[]};if(q.action==='tags')return{tags:[]};if(q.action==='recoveries')return{checkpoints:[]};
 throw Error('Unknown Git query.');
};});

async function history(page:Page,many:boolean){
 await opened(page);await repo(page);await page.evaluate(many=>{(window as any).manyLogs=many;},many);
 await page.locator('#changes-tab').click();await page.locator('#git-open').click();await expect(page.locator('.git-top')).toBeVisible();
 await page.locator('#git-tab-history').click();await expect(page.locator('.git-line').first()).toBeVisible();
}

for(const size of sizes)test(`git history is as high as its content at ${size.width}x${size.height}`,async({page})=>{
 await page.setViewportSize(size);
 const cap=Math.min(430,Math.max(190,size.height-440));
 await history(page,false);
 const short=await page.locator('.git-page').evaluate(el=>{const last=el.lastElementChild!.getBoundingClientRect(),box=el.getBoundingClientRect();return{height:el.clientHeight,scroll:el.scrollHeight,gap:el.clientHeight-(last.bottom-box.top)};});
 expect(short.height).toBeLessThan(cap-8);
 expect(short.scroll-short.height).toBeLessThanOrEqual(2);
 expect(short.gap).toBeLessThan(12);
 await page.keyboard.press('Escape');
 await history(page,true);
 await expect(page.locator('.git-line')).toHaveCount(24);
 const tall=await page.locator('.git-page').evaluate(el=>({height:el.clientHeight,scroll:el.scrollHeight}));
 expect(Math.abs(tall.height-cap)).toBeLessThanOrEqual(2);
 expect(tall.scroll).toBeGreaterThan(tall.height+8);
});

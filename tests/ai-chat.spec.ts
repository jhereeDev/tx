import {expect,test,type Page} from '@playwright/test';
import {boot,calls,opened,say} from './shell-fixture';
/** The Rust side answers here with made-up conversations. Reading the real files is tested there. */
const PNG=[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,207,192,240,31,0,5,0,1,255,86,199,47,13,0,0,0,0,73,69,78,68,174,66,96,130];
const START=[{key:'u1',who:'you',text:'Fix the cart',pictures:[{key:'p1',name:'cart.png',mime:'image/png'},{key:'p2',name:'total.png',mime:'image/png'}]},
 {key:'s1',who:'steps',text:'',steps:[{kind:'command',label:'npm test',detail:'2 failed',state:'failed'},{kind:'command',label:'git status',state:'done'},{kind:'edit',label:'cart.ts',state:'done',file:'src/cart.ts',added:3,removed:1},{kind:'edit',label:'cart.ts',state:'done',file:'src/cart.ts',added:2,removed:0},{kind:'edit',label:'report.html',state:'done',file:'report.html',added:9,removed:0}]},
 {key:'a1',who:'ai',text:'**Done.** See `cart.ts`, [the docs](https://example.com/a) or [the shop](http://localhost:3000/).\n\n```\nnpm start\n```\n\n<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>'}];
async function ready(page:Page,messages:object[]=START,o:any={}){
 await page.addInitScript(({messages,PNG})=>{const w=window as any;w.chat={};w.first=messages;let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);w.listeners={};v.invoke=async(c:string,a:any)=>{
  if(c==='plugin:event|listen'){w.listeners[a.event]=v.callbacks.get(a.handler);return old(c,a);}
  if(c==='terminal_conversation'){w.calls.push({c,a});if(w.slowChat)await new Promise(r=>setTimeout(r,w.slowChat));const x=w.chat[a.id]??={rev:'r1',more:false,messages:structuredClone(w.first)};if(x.none)return null;return a.seen===x.rev?{rev:x.rev,more:x.more,messages:[]}:structuredClone(x);}
  if(c==='terminal_picture'){w.calls.push({c,a});if(w.noPicture)throw Error('gone');return new Uint8Array(PNG).buffer;}
  return old(c,a);};real=v;}});},{messages,PNG});
 await opened(page,{accounts:o.accounts??1});await page.keyboard.press('F10');await expect(page.locator('.pane-status').first()).toHaveText('Ready');await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(o.accounts??1);for(let i=0;i<(o.accounts??1);i++)await say(page,i,'\x1b[?2004h'+BOX);
}
const BOX='\x1b[2J\x1b[H❯ ',WORK='\x1b[2J\x1b[H✻ Thinking…\r\n❯ ';
const ids=async(page:Page)=>(await calls(page,'start_terminal')).map((a:any)=>a.id);
const typed=async(page:Page,id:number)=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===id).map((a:any)=>a.data).join('');
const grow=(page:Page,id:number,more:object[])=>page.evaluate(({id,more})=>{const c=(window as any).chat[id];c.messages.push(...more);c.rev=c.rev+'+';},{id,more});
const live=(page:Page,payload:object)=>page.evaluate(payload=>(window as any).listeners['conversation-live']({event:'conversation-live',id:1,payload}),payload);
const chat=(page:Page,n=0)=>page.locator('.ai-chat').nth(n);
const open=async(page:Page,n=0)=>{await page.locator('.pane-view').nth(n).click();await expect(chat(page,n)).toBeVisible();};

test('shows the conversation without terminal noise, and nothing in it can act by itself',async({page})=>{
 await ready(page);await expect(chat(page)).toBeHidden();expect(await calls(page,'terminal_conversation')).toEqual([]);await open(page);const c=chat(page);
 await expect(c.locator('.by-you')).toContainText('Fix the cart');await expect(c.locator('.ai-steps>summary')).toHaveText('Ran 2 commands, edited 2 files1 failed');await expect(c.locator('.ai-step').first()).toBeHidden();
 await expect(c.locator('.by-ai strong')).toHaveText('Done.');await expect(c.locator('.by-ai img')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).hacked)).toBeUndefined();
 await c.locator('.ai-steps>summary').click();await c.locator('.ai-step summary').click();await expect(c.locator('.ai-step pre')).toHaveText('2 failed');
 await page.locator('.pane-view').click();await expect(c).toBeHidden();await expect(page.locator('.pane-view')).toHaveText('Chat');
});
test('files, links and pictures open where they belong',async({page})=>{
 await ready(page);await page.evaluate(()=>{const w=window as any;w.disk['report.html']='<h1>Report</h1>';w.disk['src/cart.ts']='let n=1;\n';});await open(page);const c=chat(page);
 await expect(c.locator('.ai-file')).toHaveCount(2);await expect(c.locator('.ai-file').first()).toContainText('+5');await expect(c.locator('.ai-file').first()).toContainText('−1');
 await c.locator('.by-ai a').first().click();expect(await calls(page,'open_link')).toEqual([{url:'https://example.com/a'}]);
 await c.locator('.by-ai a').nth(1).click();await expect.poll(async()=>(await calls(page,'site_preview')).map((a:any)=>a.given.url).filter(Boolean)).toContain('http://localhost:3000/');expect(await calls(page,'open_link')).toHaveLength(1);
 await c.locator('.ai-picture').first().click();const d=page.locator('#ai-picture-dialog');await expect(d).toContainText('cart.png · 1 of 2');await d.getByRole('button',{name:'Next'}).click();await expect(d).toContainText('total.png · 2 of 2');await page.keyboard.press('ArrowRight');await expect(d).toContainText('1 of 2');await d.locator('#ai-picture-close').click();await expect(d).toHaveCount(0);
 await c.locator('.ai-file',{hasText:'report.html'}).click();await expect(page.locator('#media-title')).toHaveText('report.html');await page.locator('#media-close').click();
 await c.locator('.ai-file-word').click();await expect.poll(async()=>(await calls(page,'read_document')).map((a:any)=>a.path)).toContain('src/cart.ts');
});
test('a message goes once to this AI, stands there at once and is not shown twice',async({page})=>{
 await ready(page,START,{accounts:2});const [a,b]=await ids(page);await open(page);const box=chat(page).locator('textarea');await page.waitForTimeout(2100);
 await box.fill('Add a test\nfor the total');await box.press('Enter');await expect(chat(page).locator('.ai-ahead')).toContainText('Add a test');await expect(box).toHaveValue('');
 expect((await typed(page,a)).match(/Add a test/g)).toHaveLength(1);expect(await typed(page,a)).toMatch(/\r$/);expect(await typed(page,b)).not.toContain('Add a test');
 await grow(page,a,[{key:'u2',who:'you',text:'Add a test\nfor the total'}]);await expect(chat(page).locator('.ai-ahead')).toHaveCount(0);await expect(chat(page).locator('.by-you',{hasText:'Add a test'})).toHaveCount(1);
});
test('chat waits for the undo snapshot before any prompt bytes reach the AI',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);await page.waitForTimeout(2100);
 await page.evaluate(()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{if(n==='prompt_undo'&&x.given.action==='beforePrompt'){w.undoWaiting=true;await new Promise<void>(resolve=>w.releaseUndo=resolve);}return old(n,x);};});
 await chat(page).locator('textarea').fill('Capture before writing');await chat(page).locator('textarea').press('Enter');
 await expect.poll(()=>page.evaluate(()=>(window as any).undoWaiting)).toBe(true);
 expect(await typed(page,a)).not.toContain('Capture before writing');
 await page.evaluate(()=>(window as any).releaseUndo());
 await expect.poll(()=>typed(page,a),{timeout:8000}).toContain('Capture before writing');
});
test('while the AI works a message waits, can be taken back, and then goes out by itself',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await say(page,0,WORK);await expect(c.locator('.ai-foot')).toContainText('Working…');await expect(c.locator('.ai-stop')).toBeVisible();
 await box.fill('And the footer');await box.press('Enter');await expect(c).toContainText('goes out when the AI is free');await page.waitForTimeout(600);expect(await typed(page,a)).not.toContain('footer');
 await c.getByRole('button',{name:'Take it back'}).click();await expect(box).toHaveValue('And the footer');await box.press('Enter');await say(page,0,BOX);await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/And the footer[^]*\r$/);expect((await typed(page,a)).match(/footer/g)).toHaveLength(1);
});
test('a waiting message goes out while the user looks elsewhere, and not after Stop',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await say(page,0,WORK);await expect(c.locator('.ai-stop')).toBeVisible();await box.fill('First idea');await box.press('Enter');await box.fill('Second idea');
 await c.locator('.ai-stop').click();await expect(box).toHaveValue('First idea\n\nSecond idea');await say(page,0,BOX);await page.waitForTimeout(2500);expect(await typed(page,a)).not.toContain('idea');
 await say(page,0,WORK);await expect(c.locator('.ai-stop')).toBeVisible();await box.fill('Go on');await box.press('Enter');await page.locator('.pane-view').click();await say(page,0,BOX);await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/Go on[^]*\r$/);
});
test('text in the hidden terminal is not a riddle, and what TX inserts lands in the box',async({page})=>{
 await ready(page);const [a]=await ids(page);await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('half');await say(page,0,'half');await open(page);const c=chat(page),box=c.locator('textarea');
 await box.fill('My question');await box.press('Enter');await expect(c).toContainText('other text in the prompt of the terminal',{timeout:12000});await c.getByRole('button',{name:'Take it back'}).click();await expect(box).toHaveValue('My question');expect(await typed(page,a)).not.toContain('My question');
});
test('a message that looks like a list is sent, and is no question of the AI',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);
 // The box of the CLI shows what was pasted.
 await page.evaluate(a=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{const r=await old(n,x);if(n==='terminal_write'&&x.id===a&&x.data.includes('Add a button'))(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode('\x1b[2J\x1b[H❯ 1. Add a button\r\n  2. Can you allow uploads?').buffer);return r;};},a);
 await box.fill('1. Add a button\n2. Can you allow uploads?');await box.press('Enter');await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/uploads\?[^]*\r$/);await expect(c.locator('.ai-choice')).toHaveCount(0);
});
test('Stop interrupts only an AI that works',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);await expect(chat(page).locator('.ai-stop')).toBeHidden();await say(page,0,WORK);await chat(page).locator('.ai-stop').click();await expect.poll(()=>typed(page,a)).toMatch(/\x1b$/);
});
test('a question has its choices as buttons, and only the question shown is answered',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page);await say(page,0,'\x1b[2J\x1b[HRun this command?\r\n  1. an old list\r\n  npm test\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No, and say why\r\n');
 await expect(c.locator('.ai-choice')).toHaveText(['Yes','No, and say why']);await expect(c.locator('.ai-ask pre')).toContainText('npm test');await expect(c.locator('form')).toBeHidden();await page.waitForTimeout(1600);
 // The screen changes between the look and the click.
 await page.evaluate(()=>{const w=window as any,b=document.querySelector<HTMLButtonElement>('.ai-choice')!;(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode('\x1b[2J\x1b[HDelete everything?\r\n❯ 1. Yes\r\n  2. No\r\n').buffer);b.click();});
 await expect(c).toContainText('The screen changed');expect(await typed(page,a)).not.toMatch(/1$/);await expect(c.locator('.ai-ask pre')).toContainText('Delete everything?');
 await c.locator('.ai-choice',{hasText:'No'}).click();await expect.poll(()=>typed(page,a)).toMatch(/2$/);await say(page,0,BOX);await expect(c.locator('.ai-ask')).toBeHidden();await expect(c.locator('form')).toBeVisible();
});
test('an old list of the AI is not offered as answers, and the box gets the keys back',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page);await c.locator('textarea').focus();await say(page,0,'\x1b[2J\x1b[HMy plan:\r\n1. Read\r\n2. Write\r\n────────────────────\r\nOverwrite the file? [y/n]');
 await expect(c.locator('.ai-choice')).toHaveText(['Yes','No']);await expect(c.locator('.ai-ask pre')).toHaveText('Overwrite the file? [y/n]');await page.keyboard.press('Enter');await page.waitForTimeout(1600);expect(await typed(page,a)).toBe('');
 await c.locator('.ai-choice').first().click();await expect.poll(()=>typed(page,a)).toBe('y');await say(page,0,BOX);await expect(c.locator('textarea')).toBeFocused();
});
test('lines stay lines, as in the terminal',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);await say(page,0,WORK);await live(page,{id:a,message:'m8',index:0,delta:'First line\nSecond line\n',final:false});await expect(chat(page).locator('.ai-live br')).toHaveCount(1);
});
test('Stop also calls off a message on its way, and nothing starts the AI again',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);
 // The checkpoint before the message takes its time.
 await page.evaluate(()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;w.seenCalls=[];i.invoke=async(n:string,x:any)=>{w.seenCalls.push(n);if(/checkpoint/.test(n))await new Promise(r=>setTimeout(r,2500));return old(n,x);};});
 await say(page,0,WORK);await expect(c.locator('.ai-stop')).toBeVisible();await box.fill('Go on');await box.press('Enter');await say(page,0,BOX);await expect(c).toContainText('Sending…');await say(page,0,WORK);await c.locator('.ai-stop').click();await say(page,0,BOX);
 await expect(box).toHaveValue('Go on',{timeout:8000});await page.waitForTimeout(2500);expect(await typed(page,a)).not.toContain('Go on');
});
test('the next question with the same choices is not answered by an earlier click',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),ask=(what:string,on:number)=>`\x1b[2J\x1b[H ${what}\r\n\r\n ${on?'  No\r\n ❯ Yes':'❯ No\r\n   Yes'}\r\n\r\n enter to confirm · esc to cancel`;
 await page.evaluate(({a,other})=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{const r=await old(n,x);if(n==='terminal_write'&&x.id===a&&x.data==='\x1b[B')setTimeout(()=>(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode(other).buffer),30);return r;};},{a,other:ask('Delete the folder?',1)});
 await say(page,0,ask('Read the folder?',0));await expect(c.locator('.ai-choice')).toHaveText(['No','Yes']);await page.waitForTimeout(1600);await c.locator('.ai-choice',{hasText:'Yes'}).click();
 await expect(c).toContainText('The question changed');expect(await typed(page,a)).toMatch(/\x1b\[B$/);await expect(c.locator('.ai-ask pre')).toContainText('Delete the folder?');
});
test('a real question with the words of an earlier message is still asked, and a long one is whole',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);await box.fill('What does Overwrite the file? [y/n] mean');await box.press('Enter');await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/mean[^]*\r$/);
 await say(page,0,'\x1b[2J\x1b[H'+Array.from({length:30},(_,i)=>`part ${i} of the command`).join('\r\n')+'\r\nOverwrite the file? [y/n]');await expect(c.locator('.ai-choice')).toHaveText(['Yes','No']);await expect(c.locator('.ai-ask pre')).toContainText('part 0 of the command');
});
test('a question that ends like an earlier message is asked, also alone on the screen',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);await box.fill('Explain this prompt: Overwrite the file? [y/n]');await box.press('Enter');await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/y\/n[^]*\r$/);
 await say(page,0,'\x1b[2J\x1b[HOverwrite the file? [y/n]');await expect(c.locator('.ai-choice')).toHaveText(['Yes','No']);
});
test('words on their way are kept when the AI is opened again',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);
 await page.evaluate(()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{if(/checkpoint/.test(n))await new Promise(r=>setTimeout(r,6000));return old(n,x);};});
 await box.fill('Do not lose me');await box.press('Enter');await expect(c).toContainText('Sending…');await page.evaluate(()=>(Object.values((window as any).terms)[0] as any).lifecycle.onmessage({kind:'closed',exit_code:0}));
 await page.locator('.pane-reopen').click();await expect.poll(async()=>(await ids(page)).length).toBe(2);await expect(page.locator('.ai-chat textarea')).toHaveValue('Do not lose me');await page.waitForTimeout(5000);expect(await typed(page,a)).not.toContain('Do not lose me');await expect(page.locator('.ai-chat textarea')).toHaveValue('Do not lose me');
});
test('the title stays, and the newest message stays in view',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),talk=c.locator('.ai-talk'),far=()=>talk.evaluate(e=>Math.round(e.scrollHeight-e.clientHeight-e.scrollTop));
 expect(await page.locator('.terminal-pane').first().evaluate(e=>{e.scrollTop=50;return e.scrollTop;})).toBe(0);await expect(page.locator('.pane-view').first()).toBeInViewport();
 await say(page,0,WORK);const text=Array.from({length:60},(_,i)=>`Line ${i}`).join('\n');await live(page,{id:a,message:'m7',index:0,delta:text,final:true});await expect.poll(far).toBeLessThan(2);
 await grow(page,a,[{key:'q1',who:'ai',text}]);await expect(c.locator('.ai-live')).toHaveCount(0);await expect.poll(far).toBeLessThan(2);
 await say(page,0,'\x1b[2J\x1b[HProceed?\r\n❯ 1. Yes\r\n  2. No');await expect(c.locator('.ai-choice')).toHaveCount(2);await expect.poll(far).toBeLessThan(2);
 await say(page,0,BOX);await expect(c.locator('.ai-ask')).toBeHidden();await grow(page,a,[{key:'q2',who:'ai',text:'Here it is',pictures:[{key:'p1',name:'cart.png',mime:'image/png'}]},{key:'q3',who:'ai',text}]);await expect(c.locator('.ai-said')).not.toHaveCount(0);await page.waitForTimeout(1500);await expect.poll(far).toBeLessThan(2);
 // The user scrolls up and stays there.
 await talk.hover();await page.mouse.wheel(0,-400);await page.waitForTimeout(300);await grow(page,a,[{key:'q4',who:'ai',text}]);await page.waitForTimeout(3000);expect(await far()).toBeGreaterThan(300);
});
test('scrolling up wins over text and pictures that arrive in the same moment',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const talk=chat(page).locator('.ai-talk'),far=()=>talk.evaluate(e=>Math.round(e.scrollHeight-e.clientHeight-e.scrollTop));
 await say(page,0,WORK);await live(page,{id:a,message:'m6',index:0,delta:Array.from({length:80},(_,i)=>`Line ${i}`).join('\n')+'\n',final:false});await expect.poll(far).toBeLessThan(2);
 // The wheel, then more text before the browser tells about the new position.
 await talk.evaluate((e,a)=>{e.dispatchEvent(new WheelEvent('wheel',{deltaY:-150,bubbles:true}));e.scrollTop-=150;(window as any).listeners['conversation-live']({event:'conversation-live',id:1,payload:{id:a,message:'m6',index:1,delta:'More\nand more\n',final:false}});const img=document.createElement('img');e.lastElementChild!.append(img);img.dispatchEvent(new Event('load'));},a);
 await page.waitForTimeout(400);expect(await far()).toBeGreaterThan(140);
 for(let i=2;i<6;i++){await live(page,{id:a,message:'m6',index:i,delta:`Next ${i}\n`,final:false});await page.waitForTimeout(80);}expect(await far()).toBeGreaterThan(140);
 // Back at the end it follows again.
 await talk.evaluate(e=>{e.scrollTop=e.scrollHeight;});await page.waitForTimeout(200);await live(page,{id:a,message:'m6',index:6,delta:'x\n'.repeat(20),final:false});await expect.poll(far).toBeLessThan(2);
});
test('the line below names model, effort and permissions as the CLI recorded them',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page);await expect(c.locator('.ai-model')).toBeHidden();
 const about=(x:object)=>page.evaluate(({a,x})=>{const c=(window as any).chat[a];c.about=x;c.rev+='+';},{a,x});
 await about({model:'claude-opus-5-6',effort:'medium',mode:'bypassPermissions'});await expect(c.locator('.ai-model')).toHaveText('Opus 5.6');await expect(c.locator('.ai-effort')).toHaveText('Medium');await expect(c.locator('.ai-may')).toHaveText('Bypass permissions');await expect(c.locator('.ai-may')).toHaveAttribute('data-free','true');
 await about({model:'gpt-6-astra',mode:'on-request/workspace-write'});await expect(c.locator('.ai-model')).toHaveText('gpt-6-astra');await expect(c.locator('.ai-effort')).toBeHidden();await expect(c.locator('.ai-may')).toHaveText('on-request · workspace-write');
 await page.waitForTimeout(1500);await c.locator('.ai-model').click();await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/\/model[^]*\r$/);
});
test('a new conversation shows nothing of the one before it, and a refused command stays in the box',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea'),about=(x:object|undefined)=>page.evaluate(({a,x})=>{const c=(window as any).chat[a];c.about=x;c.rev+='+';},{a,x});
 await about({model:'claude-opus-5-6',mode:'default'});await expect(c.locator('.ai-may')).toHaveText('Asks first');await about({mode:'on-request/read-only'});await expect(c.locator('.ai-may')).toHaveText('Asks first');await about({mode:'auto'});await expect(c.locator('.ai-may')).toHaveText('Auto mode');await about(undefined);await expect(c.locator('.ai-model')).toBeHidden();await expect(c.locator('.ai-may')).toBeHidden();
 await say(page,0,WORK);await expect(c.locator('.ai-stop')).toBeVisible();await box.fill('/model');await box.press('Enter');await expect(c).toContainText('Wait until');await expect(box).toHaveValue('/model');expect(await typed(page,a)).toBe('');
});
test('the banner of the CLI is no part of its question',async({page})=>{
 await ready(page);await open(page);const c=chat(page);
 await say(page,0,'\x1b[2J\x1b[H▐▛███▛█ Claude Code v2.1.358\r\n▝▜██████▀ Opus 5.6\r\n'+'▔'.repeat(60)+'\r\n Select model\r\n Your pick is the default for new sessions.\r\n\r\n ❯ 1. Default (recommended)  Opus 5.6\r\n   2. Haiku 5.5  Fastest for quick answers\r\n\r\n Enter to confirm · Esc to cancel');
 await expect(c.locator('.ai-choice')).toHaveCount(2);await expect(c.locator('.ai-ask pre')).toHaveText(/^\s*Select model\s+Your pick is the default for new sessions\.$/);
});
test('the header of Codex is no part of its question',async({page})=>{
 await ready(page,START,{accounts:3});await open(page,2);await say(page,2,'\x1b[2J\x1b[H  >_ OpenAI Codex (v0.180.0)\r\n     ~\\my project\r\n\r\n  Select Model and Effort\r\n\r\n› 1. GPT-6.3 Astra (current)\r\n  2. GPT-6 Luna\r\n\r\n  Press enter to continue');
 await expect(chat(page,2).locator('.ai-choice')).toHaveCount(2);await expect(chat(page,2).locator('.ai-ask pre')).toHaveText('Select Model and Effort');
});
test('at a usage limit the box is closed until the reset, and the user can write anyway',async({page})=>{
 const report=(until:number|null)=>page.evaluate(u=>{(window as any).usage=[{login:'claude|',windows:[{minutes:300,used:u?100:3,resets:Math.floor(Date.now()/1000)+3600}],at:Math.floor(Date.now()/1000),until:u}];},until),soon=Math.floor(Date.now()/1000)+3600;
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(1600);await box.fill('half a thought');
 await report(soon);await expect(box).toBeDisabled({timeout:9000});await expect(box).toHaveValue('half a thought');await expect(c.locator('.ai-send')).toBeDisabled();await expect(c).toContainText('Usage limit reached. It can work again at ');await expect(c.getByRole('button',{name:'Continue in another AI'})).toBeVisible();
 await c.getByRole('button',{name:'Write anyway'}).click();await expect(box).toBeEnabled();await expect(box).toBeFocused();expect(await typed(page,a)).toBe('');
 await report(soon+600);await expect(box).toBeDisabled({timeout:9000});await report(null);await expect(box).toBeEnabled({timeout:9000});await expect(box).toHaveValue('half a thought');await expect(c).not.toContainText('Usage limit reached');
});
test('Settings chooses chat or terminal for every AI, and only when it was changed',async({page})=>{
 await ready(page,START,{accounts:2});await open(page);await page.evaluate(()=>{(window as any).settings=JSON.stringify({version:1,terminal:{scrollback:3000,maxSessions:8,profiles:[]},language:{enabled:false,command:'tsc',args:[]}});});const view=page.locator('#settings-view'),panes=page.locator('.terminal-pane'),save=async()=>{await page.locator('#settings-save').click();await expect(page.locator('#settings-dialog')).toBeHidden();},settings=async()=>{await page.locator('#settings-open').click();await expect(view).toBeVisible();};
 await settings();await expect(view).toHaveValue('terminal');await save();await expect(panes.nth(0)).toHaveAttribute('data-view','chat');
 await settings();await view.selectOption('chat');await page.locator('#settings-cancel').click();await expect(panes.nth(1)).not.toHaveAttribute('data-view','chat');
 await settings();await expect(view).toHaveValue('terminal');await view.selectOption('chat');await save();await expect(panes.nth(1)).toHaveAttribute('data-view','chat');
 await settings();await view.selectOption('terminal');await save();for(const n of [0,1])await expect(panes.nth(n)).not.toHaveAttribute('data-view','chat');expect(await page.evaluate(()=>localStorage.getItem('tx.view.v1'))).toBe('{"*":"terminal"}');
});
test('a project in WSL stays a terminal, whatever is chosen for all',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('tx.view.v1','{"*":"chat"}'));await boot(page,{startup:'wsl://archlinux/home/me/shop',accounts:0});await page.evaluate(()=>{(window as any).settings=JSON.stringify({version:1,terminal:{scrollback:3000,maxSessions:8,profiles:[{id:'claude',label:'Claude Code',command:'claude',args:[]}]},language:{enabled:false,command:'tsc',args:[]}});});
 await page.locator('#settings-open').click();await page.locator('#settings-save').click();await page.keyboard.press('F10');const pane=page.locator('.terminal-pane');await expect(pane).toHaveCount(1);
 await expect(pane).toHaveAttribute('data-view','terminal');await expect(pane.locator('.ai-chat')).toBeHidden();await expect(pane.locator('.pane-view')).toBeHidden();
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Show all AIs as a chat');await page.keyboard.press('Enter');await expect(pane).toHaveAttribute('data-view','terminal');expect(await page.evaluate(()=>localStorage.getItem('tx.view.v1'))).toBe('{"*":"chat"}');
});
test('how long Claude thinks is a menu, not its slider',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea');await page.waitForTimeout(2100);await box.fill('/eff');await box.press('Enter');
 await expect(page.getByRole('menuitemradio')).toHaveText(['Low','Medium','High','Extra high','Max']);expect(await typed(page,a)).toBe('');await page.getByRole('menuitemradio',{name:'High',exact:true}).click();await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/\/effort high[^]*\r$/);
});
test('a numbered list of Codex is answered with the mark and Enter, and a number without effect is told',async({page})=>{
 await ready(page,START,{accounts:3});const all=await ids(page),list=(on:number)=>'\x1b[2J\x1b[H Trust this folder?\r\n\r\n'+(on===1?'› 1. Trust and continue\r\n  2. Back':'  1. Trust and continue\r\n› 2. Back')+'\r\n\r\n enter continue · esc back · Press enter to continue';
 await page.evaluate(({id,moved})=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{const r=await old(n,x);if(n==='terminal_write'&&x.id===id&&x.data==='\x1b[B')setTimeout(()=>(Object.values(w.terms)[2] as any).output.onmessage(new TextEncoder().encode(moved).buffer),30);return r;};},{id:all[2],moved:list(2)});
 await open(page,2);await say(page,2,list(1));await expect(chat(page,2).locator('.ai-choice')).toHaveCount(2);await page.waitForTimeout(1600);await chat(page,2).locator('.ai-choice',{hasText:'Back'}).click();await expect.poll(()=>typed(page,all[2])).toMatch(/\x1b\[B\r$/);expect(await typed(page,all[2])).not.toContain('2');
 await open(page,0);await say(page,0,'\x1b[2J\x1b[HProceed?\r\n❯ 1. Yes\r\n  2. No\r\n Enter to confirm');await page.waitForTimeout(1600);await chat(page,0).locator('.ai-choice').first().click();await expect(chat(page,0)).toContainText('did not answer it yet',{timeout:6000});expect(await typed(page,all[0])).toMatch(/1$/);
});
test('a slash lists commands, and the chosen one goes out',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),box=c.locator('textarea'),list=c.locator('.ai-commands');await page.waitForTimeout(2100);
 await box.pressSequentially('/');await expect(list.locator('button')).toHaveCount(8);await box.pressSequentially('c');await expect(list.locator('strong')).toHaveText(['/compact','/clear','/context']);await box.press('ArrowDown');await expect(list.locator('[aria-selected=true]')).toContainText('/clear');
 await box.press('Escape');await expect(list).toBeHidden();expect(await typed(page,a)).toBe('');await box.fill('/comp');await box.press('Enter');await expect.poll(()=>typed(page,a),{timeout:8000}).toMatch(/\/compact[^]*\r$/);await expect(box).toHaveValue('');
 await box.fill('/what/a/path is this');await expect(list).toBeHidden();
});
test('live text without its end does not stay',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);await say(page,0,WORK);await live(page,{id:a,message:'m9',index:0,delta:'No end',final:false});await expect(chat(page).locator('.ai-live')).toHaveCount(1);await say(page,0,BOX);await expect(chat(page).locator('.ai-live')).toHaveCount(0,{timeout:9000});
});
test('a list without numbers has buttons too, and Enter comes only on the chosen line',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page),trust=(on:number,yes='Yes, I trust this folder')=>'\x1b[2J\x1b[H Trust this folder?\r\n\r\n C:\\shop\r\n\r\n Files here can run code.\r\n\r\n '+(on?'  No, exit\r\n \u276f '+yes:'\u276f No, exit\r\n   '+yes)+'\r\n\r\n enter to confirm · esc to cancel';
 // The CLI moves its mark when an arrow arrives.
 await page.evaluate(({a,moved})=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(n:string,x:any)=>{const r=await old(n,x);if(n==='terminal_write'&&x.id===a&&x.data==='\x1b[B'&&w.moves!==false)setTimeout(()=>(Object.values(w.terms)[0] as any).output.onmessage(new TextEncoder().encode(moved).buffer),30);return r;};},{a,moved:trust(1)});
 await say(page,0,trust(0));await expect(c.locator('.ai-choice')).toHaveText(['No, exit','Yes, I trust this folder']);await expect(c.locator('.ai-ask pre')).toContainText('Files here can run code.');await page.waitForTimeout(1600);
 await c.locator('.ai-choice',{hasText:'Yes'}).click();await expect.poll(()=>typed(page,a)).toMatch(/\x1b\[B\r$/);
 // The mark does not move: no Enter, and the user is told.
 await say(page,0,BOX);await expect(c.locator('.ai-ask')).toBeHidden();await page.evaluate(()=>{(window as any).moves=false;});await say(page,0,trust(0));await c.locator('.ai-choice',{hasText:'Yes'}).click();await expect(c).toContainText('The mark did not move');expect(await typed(page,a)).toMatch(/\x1b\[B$/);
});
test('below the chat the CLI keeps a useful size',async({page})=>{
 await page.setViewportSize({width:900,height:600});await ready(page,START,{accounts:2});const [a]=await ids(page);await open(page);await expect.poll(async()=>{const l=(await calls(page,'terminal_resize')).filter((x:any)=>x.id===a).at(-1);return!!l&&l.rows>=30&&l.cols>=80;}).toBe(true);
 await expect(chat(page).locator('form')).toBeInViewport();
});
test('text appears while it is written and is replaced by the message of the file',async({page})=>{
 await ready(page);const [a]=await ids(page);await open(page);const c=chat(page);await expect(c.locator('.by-ai')).toHaveCount(1);await say(page,0,WORK);
 await live(page,{id:a,message:'m1',index:0,delta:'First line\n',final:false});await expect(c.locator('.ai-live')).toContainText('First line');await live(page,{id:a,message:'m1',index:0,delta:'First line\n',final:false});
 await live(page,{id:a,message:'m1',index:1,delta:'Second line',final:true});await expect(c.locator('.ai-live')).toHaveText(/First line\s*Second line/);
 await grow(page,a,[{key:'a2',who:'ai',text:'First line\nSecond line'}]);await expect(c.locator('.ai-live')).toHaveCount(0);await expect(c.locator('.by-ai',{hasText:'Second line'})).toHaveCount(1);
 // A part is lost: nothing half stands there, and the file brings it.
 await live(page,{id:a,message:'m2',index:0,delta:'Half',final:false});await expect(c.locator('.ai-live')).toHaveCount(1);await live(page,{id:a,message:'m2',index:2,delta:'end',final:true});await expect(c.locator('.ai-live')).toHaveCount(0);
 await live(page,{id:a,message:'m3',index:3,delta:'late',final:true});await live(page,{id:9,message:'m4',index:0,delta:'elsewhere',final:true});await expect(c).not.toContainText('late');await expect(c).not.toContainText('elsewhere');
});
test('what the user opened or reads stays as it is while more arrives',async({page})=>{
 const many=[...START,...Array.from({length:40},(_,i)=>({key:'x'+i,who:'ai',text:`Paragraph ${i}\n\nMore words.`}))];await ready(page,many);const [a]=await ids(page);await open(page);const c=chat(page),talk=c.locator('.ai-talk');
 await expect.poll(()=>talk.evaluate(e=>e.scrollHeight-e.clientHeight-e.scrollTop)).toBeLessThan(2);await talk.evaluate(e=>{e.scrollTop=0;});await c.locator('.ai-steps>summary').click();await page.waitForTimeout(100);
 await say(page,0,WORK);await grow(page,a,[{key:'z',who:'ai',text:'The newest'}]);await expect(c).toContainText('The newest');expect(await talk.evaluate(e=>e.scrollTop)).toBeLessThan(5);await expect(c.locator('.ai-steps')).toHaveAttribute('open','');
});
test('the view is remembered, the keys go to what is shown, and both views are one session',async({page})=>{
 await ready(page);await open(page);await expect(chat(page).locator('textarea')).toBeFocused();await expect(page.locator('.terminal-instance')).toHaveAttribute('inert','');expect(await calls(page,'start_terminal')).toHaveLength(1);
 await page.locator('.pane-view').click();await expect(page.locator('.xterm-helper-textarea')).toBeFocused();await page.locator('.pane-view').click();expect(await calls(page,'start_terminal')).toHaveLength(1);
 expect(await page.evaluate(()=>localStorage.getItem('tx.view.v1'))).toBe('{"c1":"chat"}');
 await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('show all ais as a terminal');await page.keyboard.press('Enter');await expect(chat(page)).toBeHidden();
});
test('it says so when a conversation cannot be read, and a lost picture breaks nothing',async({page})=>{
 await ready(page);await page.evaluate(()=>{(window as any).noPicture=true;});await open(page);await expect(chat(page).locator('.ai-picture').first()).toContainText('not available');
 await say(page,0,'\x1b[2J\x1b[HSomething new entirely');await expect(chat(page)).toContainText('something TX does not know',{timeout:9000});await chat(page).getByRole('button',{name:'Show the terminal'}).click();await expect(chat(page)).toBeHidden();
});
for(const [w,h] of [[700,500],[1000,650],[1920,1080]] as const)test(`everything stays inside its pane at ${w} by ${h}`,async({page})=>{
 await page.setViewportSize({width:w,height:h});await ready(page,[...START,{key:'l',who:'ai',text:'A '+'verylongword'.repeat(30)+'\n\n| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n| '+Array(6).fill('wide-cell-content-here').join(' | ')+' |\n\n```\n'+'x'.repeat(300)+'\n```'}],{accounts:2});
 for(let i=0;i<2;i++){await open(page,i);await page.waitForTimeout(150);expect(await chat(page,i).evaluate(c=>{const r=c.getBoundingClientRect(),t=c.querySelector('.ai-talk')!;return{sideways:t.scrollWidth-t.clientWidth,out:[...c.querySelectorAll('form,textarea,.ai-foot button,.ai-file,.ai-said')].filter(e=>{const x=e.getBoundingClientRect();return x.width&&(x.left<r.left-1||x.right>r.right+1);}).length,box:c.querySelector('form')!.getBoundingClientRect().bottom<=innerHeight};})).toEqual({sideways:0,out:0,box:true});}
});

test('Grok recorded chat is neutral and read only with a terminal exit',async({page})=>{
 await ready(page,[{key:'u',who:'you',text:'Please check the greeting.'},{key:'s',who:'steps',text:'',steps:[{kind:'command',label:'printf hello',detail:'printf hello\nGrok does not keep the output. Look at the terminal.',state:'recorded'},{kind:'edit',label:'greeting.txt',file:'greeting.txt',detail:'-Hello\n+Welcome',state:'recorded'}]},{key:'a',who:'ai',text:'**Recorded** steps.'}],{accounts:6});
 await page.getByRole('button',{name:'Grok One, Ready. Open',exact:true}).click();await open(page,5);const c=chat(page,5);
 await expect(c.locator('.ai-steps>summary')).toContainText('Recorded 2 steps');
 await c.locator('.ai-steps>summary').click();await expect(c.locator('.ai-step').first()).toHaveAttribute('data-state','recorded');
 await expect(c.locator('.ai-file')).toHaveCount(0);await expect(c.locator('form')).toBeHidden();await expect(c).toContainText('Read-only Grok chat');
 await c.getByRole('button',{name:'Show the terminal',exact:true}).click();await expect(c).toBeHidden();
});

test('an open large picture survives message removal and is released on close',async({page})=>{
 await ready(page);await open(page);const c=chat(page);await c.getByRole('button',{name:'Show cart.png larger',exact:true}).click();const dialog=page.locator('#ai-picture-dialog');await expect(dialog).toBeVisible();const src=await dialog.locator('img').getAttribute('src');expect(src).toMatch(/^blob:/);
 const [id]=await ids(page);await page.evaluate(id=>{const x=(window as any).chat[id];x.messages=x.messages.filter((m:any)=>m.key!=='u1');x.rev+='gone';},id);await expect(c.locator('.by-you')).toHaveCount(0);expect(await page.evaluate(async u=>{try{return(await fetch(u!)).ok;}catch{return false;}},src)).toBe(true);
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await expect(dialog).toHaveCount(0);expect(await page.evaluate(async u=>{try{return(await fetch(u!)).ok;}catch{return false;}},src)).toBe(false);
});
test('hidden chat releases picture URLs and reloads the same kept pictures',async({page})=>{
 await ready(page);await open(page);const c=chat(page);await expect(c.locator('.ai-picture img').first()).toHaveAttribute('src',/^blob:/);const src=await c.locator('.ai-picture img').first().getAttribute('src');await page.locator('.pane-view').click();expect(await page.evaluate(async u=>{try{return(await fetch(u!)).ok;}catch{return false;}},src)).toBe(false);
 await page.locator('.pane-view').click();await expect(c.locator('.ai-picture img').first()).toHaveAttribute('src',/^blob:/);expect(await c.locator('.ai-picture img').first().getAttribute('src')).not.toBe(src);await expect(c.locator('.by-you')).toContainText('Fix the cart');expect(await calls(page,'terminal_picture')).toHaveLength(4);
});

test('picture budget eviction keeps decoded thumbnails and large view reloads originals',async({page})=>{
 // Six real pictures of 9 MiB are more than the 48 MiB that all chats together may keep.
 await page.addInitScript(()=>{const w=window as any;if(w.top!==w)return;const live=new Map<string,number>(),make=URL.createObjectURL.bind(URL),drop=URL.revokeObjectURL.bind(URL);w.kept=()=>[...live.values()].reduce((a,b)=>a+b,0);w.most=0;URL.createObjectURL=(b:any)=>{const u=make(b);if(/^image/.test(b.type)){live.set(u,b.size);w.most=Math.max(w.most,w.kept());}return u;};URL.revokeObjectURL=u=>{live.delete(u);drop(u);};});
 await ready(page,[{key:'pics',who:'you',text:'Pictures',pictures:[0,1,2,3,4,5].map(n=>({key:`p${n}`,name:`pic${n}.png`,mime:'image/png'}))}]);
 await page.evaluate(PNG=>{const w=window as any,i=w.__TAURI_INTERNALS__,invoke=i.invoke.bind(i);i.invoke=async(c:string,a:any)=>{if(c==='terminal_picture'){w.calls.push({c,a});const b=new Uint8Array(9*1024*1024);b.set(PNG);return b.buffer;}return invoke(c,a);};},PNG);
 await open(page);const c=chat(page),img=c.locator('.ai-picture img');await expect(img).toHaveCount(6);await expect.poll(()=>img.evaluateAll(all=>all.every(x=>(x as HTMLImageElement).naturalWidth===1))).toBe(true);
 const [kept,most]=await page.evaluate(()=>[(window as any).kept(),(window as any).most]);expect(most).toBeLessThanOrEqual(48*1024*1024);expect(kept).toBe(45*1024*1024);
 await c.getByRole('button',{name:'Show pic0.png larger',exact:true}).click();await expect.poll(()=>page.locator('#ai-picture-dialog img').evaluate(x=>(x as HTMLImageElement).naturalWidth)).toBe(1);
});

test('document visibility releases pictures before background timers can pause',async({page})=>{
 await ready(page);await open(page);const img=chat(page).locator('.ai-picture img').first();await expect(img).toHaveAttribute('src',/^blob:/);const src=await img.getAttribute('src');
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
 expect(await page.evaluate(async u=>{try{return(await fetch(u!)).ok;}catch{return false;}},src)).toBe(false);
 await page.evaluate(()=>{delete (document as any).hidden;document.dispatchEvent(new Event('visibilitychange'));});await expect(img).toHaveAttribute('src',/^blob:/);expect(await img.getAttribute('src')).not.toBe(src);
});
test('Grok stays a terminal when all AIs are shown as a chat, because nobody can write in its chat',async({page})=>{
 await ready(page,START,{accounts:6});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Show all AIs as a chat');await page.keyboard.press('Enter');
 const pane=page.locator('.terminal-pane');for(const n of [0,1,2,3,4])await expect(pane.nth(n)).toHaveAttribute('data-view','chat');await expect(pane.nth(5)).toHaveAttribute('data-view','terminal');
});
test('what TX brings for Grok goes into its terminal, also while its chat is open',async({page})=>{
 await ready(page,START,{accounts:6});await page.getByRole('button',{name:'Grok One, Ready. Open',exact:true}).click();await open(page,5);const id=(await ids(page))[5];
 await page.locator('.terminal-pane .xterm-helper-textarea').nth(5).evaluate(e=>{const d=new DataTransfer();d.items.add(new File([new Uint8Array([137,80,78,71])],'x.png',{type:'image/png'}));e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));});
 await expect.poll(()=>typed(page,id)).toContain('tx-1.png');await expect(chat(page,5)).toBeHidden();
});

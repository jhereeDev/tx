import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
const asked=async(page:Page,action:string)=>(await calls(page,'terminal_board')).map((a:any)=>{const {ais,...given}=a.given;return given;}).filter((g:any)=>g.action===action);
const ids=(page:Page)=>calls(page,'start_terminal').then(list=>list.map((a:any)=>a.id));
test('a task shows its owner limit and reset time until the limit expires',async({page})=>{
 await opened(page,{accounts:1});
 const until=Math.floor(Date.now()/1000)+3600;
 await page.evaluate(until=>{(window as any).board={goal:'',questions:[],tasks:[{id:98,title:'Usage awareness',state:'doing',files:[],note:'',byUser:true,changed:1,rev:1,clashes:[],owner:{session:99,name:'Limited AI',open:true,copy:false,limit_until:until}}]};},until);
 await page.locator('#status-team').click();await expect(page.locator('[data-card="98"]')).toContainText('Limit');await page.locator('[data-card="98"]').click();const card=page.locator('[data-task="98"]');
 await expect(card).toContainText('Limited AI reached its usage limit. It resets at');
 await expect(card.locator('p')).toContainText(new Date(until*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}));
 await page.evaluate(()=>{(window as any).board.tasks[0].owner.limit_until=Math.floor(Date.now()/1000)-1;});
 await expect(card).not.toContainText('reached its usage limit');
});
async function ready(page:Page,accounts=2){await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveCount(accounts);await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(accounts);await expect(page.locator('.pane-status').last()).toHaveText('Ready');for(let i=0;i<accounts;i++)await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');await expect(page.locator('.pane-status').last()).toHaveText('Ready');return ids(page);}
test('the user sets the goal, adds a task and gives it to an AI',async({page})=>{
 const [first]=await ready(page);await page.locator('#status-team').click();const dialog=page.locator('#team-dialog');await expect(dialog).toContainText('Nothing waits for you.');
 await expect(page.locator('#team-goal')).toBeHidden();await expect(page.locator('#team-task')).toBeHidden();await page.locator('#team-goal-change').click();await page.locator('#team-goal').fill('Ship the cart');await page.locator('#team-more').click();await page.locator('#team-task').fill('Fix <b>rounding</b>');await page.locator('#team-task').press('Enter');
 const small=dialog.locator('[data-column=todo] .team-card').filter({hasText:'Fix <b>rounding</b>'});await expect(small).toContainText('No AI yet');await small.click();const card=dialog.locator('article').filter({hasText:'Fix <b>rounding</b>'});await expect(card).toBeVisible();expect((await asked(page,'goal'))[0].text).toBe('Ship the cart');await expect(page.locator('#team-task')).toHaveValue('');
 await card.locator('select').selectOption(String(first));await expect.poll(()=>asked(page,'assign')).toEqual([{action:'assign',id:1,rev:1,session:first}]);
 await card.getByRole('button',{name:'Put in its prompt'}).click();await expect(dialog).toHaveCount(0);const put=(await calls(page,'terminal_write')).filter((a:any)=>a.data.includes('Work on task 1'));
 expect(put).toHaveLength(1);expect(put[0].id).toBe(first);expect(put[0].data).toMatch(/\x1b\[201~$/);
});
test('a question waits in the inbox and its answer goes only to the AI that asked',async({page})=>{
 const [,second]=await ready(page);
 await page.evaluate(id=>{(window as any).board={goal:'',tasks:[],questions:[{id:7,session:id,name:'Claude Two',open:true,task:null,text:'Red or blue?',at:1798434000,answer:'',answered:false},{id:8,session:99,name:'Old',open:false,task:null,text:'Which port?',at:1798434000,answer:'',answered:false}]};},second);
 await expect(page.locator('#status-team')).toHaveText('Team · 2 for you',{timeout:5000});await expect(page.locator('.toast').filter({hasText:'Claude Two left you a question.'})).toHaveCount(1);
 await page.locator('#status-team').click();const dialog=page.locator('#team-dialog'),card=dialog.locator('article').filter({hasText:'Red or blue?'});
 await expect(dialog.locator('article').filter({hasText:'Which port?'}).getByRole('button',{name:'Put answer in terminal'})).toBeDisabled();
 // An update while the user types does not take the words away.
 await card.locator('textarea').fill('Blue');await page.evaluate(()=>{(window as any).board.goal='Changed by another window';});await expect(page.locator('#team-goal')).toHaveValue('');await page.waitForTimeout(3300);await expect(card.locator('textarea')).toHaveValue('Blue');
 await card.getByRole('button',{name:'Put answer in terminal'}).click();await expect.poll(()=>asked(page,'inserted')).toHaveLength(1);
 const put=(await calls(page,'terminal_write')).filter((a:any)=>a.data.includes('Red or blue?'));expect(put).toHaveLength(1);expect(put[0].id).toBe(second);expect(put[0].data).toContain('Blue');expect(await asked(page,'answered')).toEqual([]);
 await page.keyboard.press('Enter');await expect.poll(()=>asked(page,'answered')).toEqual([{action:'answered',id:7}]);
 // TX cannot see what was sent, so the answer stays and can go in again.
 await page.locator('#status-team').click();await dialog.getByText('Answered questions 1 ·').click();await expect(card.locator('textarea')).toHaveValue('Blue');await expect(card.getByRole('button',{name:'Put in again'})).toBeEnabled();
});
test('an answer that cannot be inserted stays, and problems are shown',async({page})=>{
 const [first]=await ready(page,1);await page.evaluate(id=>{(window as any).board={goal:'',tasks:[],questions:[{id:1,session:id,name:'Claude One',open:true,task:null,text:'Go?',at:1798434000,answer:'',answered:false}]};},first);
 await expect(page.locator('#status-team')).toHaveText('Team · 1 for you',{timeout:5000});await say(page,0,'\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes');await expect(page.locator('#status-team')).toHaveText('Team · 2 for you');
 await page.locator('#status-team').click();await page.locator('#team-dialog textarea').fill('Yes, go');await page.getByRole('button',{name:'Put answer in terminal'}).click();
 await expect(page.locator('#notice')).toContainText('Nothing was inserted');expect(await asked(page,'inserted')).toEqual([]);await page.locator('#status-team').click();await expect(page.locator('#team-dialog textarea')).toHaveValue('Yes, go');
 await page.evaluate(()=>{(window as any).failBoard=true;});await page.locator('#team-more').click();await page.locator('#team-task').fill('x');await page.locator('#team-task').press('Enter');await expect(page.locator('#team-dialog .ax-dialog-error')).toContainText('nothing was changed');
});
test('at a limit the next free account is offered and nothing starts by itself',async({page})=>{
 await opened(page,{accounts:3});await page.keyboard.press('Control+Shift+P');await page.keyboard.type('New terminal: Claude One');await page.keyboard.press('Enter');await expect(page.locator('.pane-status')).toHaveText('Ready');await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await page.evaluate(()=>{(window as any).usage=[{login:'a',windows:[{minutes:300,used:100,resets:Date.now()/1000+3600}],at:Date.now()/1000,until:Math.round(Date.now()/1000+3600)}];});
 await expect(page.locator('#status-team')).toHaveText('Team · 1 for you',{timeout:9000});await page.locator('#status-team').click();await page.getByRole('button',{name:'Continue in another AI…'}).click();
 const target=page.getByLabel('Continue with AI');await expect(target.locator('option:checked')).toHaveText('Claude Two · usage not known');await expect(target.locator('option').filter({hasText:'Claude One'})).toContainText('limit until');expect(await calls(page,'start_terminal')).toHaveLength(1);
 await page.locator('#handoff-switch').click();await expect.poll(async()=>(await calls(page,'start_terminal')).length).toBe(2);const [from,to]=await ids(page);await expect.poll(()=>asked(page,'hand')).toEqual([{action:'hand',from,session:to}]);
});
test('a nearly used limit names who has room, and a task moves only on a click',async({page})=>{
 const [first,second]=await ready(page);await page.evaluate(([a,b])=>{const n=Math.floor(Date.now()/1000),task=(id:number,state:string)=>({id,title:'Task '+id,state,files:[],note:'half',byUser:false,changed:1,rev:4,owner:{session:a,name:'Claude One',open:true,copy:false},clashes:[]});
  (window as any).board={goal:'',tasks:[task(1,'doing'),task(2,'done')],questions:[],near:[{login:'a',ids:[a],minutes:300,used:92.7,resets:n+3600,room:[{id:b,used:30}]},{login:'a',ids:[a],minutes:10080,used:90,resets:n+90000,room:[]}]};},[first,second]);
 await expect(page.locator('#status-team')).toHaveText('Team · 2 for you',{timeout:5000});expect((await calls(page,'terminal_board')).filter((a:any)=>!String(a.given.action).startsWith('plan-')).at(-1).given.ais).toEqual([first,second]);
 await page.locator('#status-team').click();const cards=page.locator('#team-dialog article[data-kind=near]');await expect(cards).toHaveCount(2);
 await expect(cards.first()).toContainText('Claude One has used 92% of its limit for 5 hours.');await expect(cards.first()).toContainText('Claude Two still has room (30% used).');
 await expect(cards.last()).toContainText('for the week');await expect(cards.last()).toContainText('No other open AI is known to have room.');await expect(cards.last().getByRole('button')).toHaveText(['Dismiss']);
 await cards.last().getByRole('button',{name:'Dismiss'}).click();await expect(cards).toHaveCount(1);expect((await asked(page,'warned'))[0].limit).toMatchObject({login:'a',minutes:10080});
 // Showing it moves nothing, and a finished task is not offered.
 expect(await asked(page,'assign')).toEqual([]);await expect(cards.getByRole('button')).toHaveText(['Give “Task 1” to Claude Two','Dismiss']);
 await cards.getByRole('button',{name:'Give “Task 1” to Claude Two'}).click();await expect.poll(()=>asked(page,'assign')).toEqual([{action:'assign',id:1,rev:4,session:second}]);
 const put=()=>calls(page,'terminal_write').then(l=>l.filter((a:any)=>a.data.includes('Work on task 1')));await expect.poll(async()=>(await put()).length).toBe(1);const [text]=await put();expect(text.id).toBe(second);expect(text.data).toContain('Claude One worked on it before');expect(text.data).toMatch(/\x1b\[201~$/);
});
test('a limit offer never picks a used up account or another terminal',async({page})=>{
 await ready(page,2);await page.evaluate(()=>{const n=Date.now()/1000,u=(login:string,id:number)=>({id,login,windows:[{minutes:300,used:100,resets:n+3600}],at:n,until:Math.round(n+3600)});const s=(window as any).calls.filter((c:any)=>c.c==='start_terminal').map((c:any)=>c.a.id);(window as any).usage=[u('a',s[0]),u('b',s[1])];});
 const toast=page.locator('.toast').filter({hasText:'Claude One reached'});await expect(toast).toBeVisible({timeout:9000});await page.locator('#status-team').click();await page.locator('#team-dialog article').filter({hasText:'Claude One reached'}).getByRole('button').click();
 await expect(page.getByLabel('Continue with AI')).toHaveValue('');await page.locator('#handoff-switch').click();await expect(page.locator('.ax-dialog-error')).toContainText('No other account is free');expect(await calls(page,'stop_terminal')).toEqual([]);await page.locator('#handoff-cancel').click();
});
test('two AIs on one file are shown, apart from what they say',async({page})=>{
 const [first,second]=await ready(page);await page.evaluate(([a,b])=>{const w=window as any;w.disk['a.ts']+='x';const t=(id:number,s:number,name:string,other:number)=>({id,title:'Task '+id,state:'doing',files:['a.ts'],note:'All tests pass',byUser:false,changed:1,rev:1,owner:{session:s,name,open:true,copy:false},clashes:[{file:'a.ts',task:other}]});w.board={goal:'',tasks:[t(1,a,'Ana',2),t(2,b,'Ben',1)],questions:[]};},[first,second]);
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('team board');await page.keyboard.press('Enter');await expect(page.locator('[data-card="1"]')).toContainText('Same file');await expect(page.locator('#team-dialog')).not.toContainText('All tests pass');await page.locator('[data-card="1"]').click();const card=page.locator('#team-dialog article[data-task="1"]');await expect(card).toContainText('Ben is also working on a.ts.');await expect(card).toContainText('Ana says: All tests pass');
 await page.setViewportSize({width:900,height:640});expect(await page.evaluate(()=>{const d=document.getElementById('team-dialog')!;return d.scrollWidth<=d.clientWidth&&d.getBoundingClientRect().bottom<=innerHeight;})).toBe(true);
});
test('a window without running AIs follows what another window does, and leaves the notice to that one',async({page})=>{
 await opened(page,{accounts:1});await expect(page.locator('#status-team')).toHaveText('Team');
 const ask=(id:number,text:string)=>page.evaluate(([id,text])=>{const w=window as any;w.board={goal:'',tasks:[],questions:[...(w.board?.questions??[]),{id,session:99,name:'Claude Two',open:true,task:null,text,at:1798434000,answer:'',answered:false}]};},[id,text] as const);
 await ask(1,'Red or blue?');await expect(page.locator('#status-team')).toHaveText('Team · 1 for you',{timeout:14000});
 await ask(2,'Which port?');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.locator('#status-team')).toHaveText('Team · 2 for you',{timeout:1500});
 await expect(page.getByText('left you a question')).toHaveCount(0);
 // The other window closed before it could tell the user about its last one.
 await page.evaluate(()=>{(window as any).board.questions[1].open=false;window.dispatchEvent(new Event('focus'));});await expect(page.getByText('Claude Two left you a question.')).toHaveCount(1);
});
test('a question that was already open elsewhere when this window loaded is announced once its window closes',async({page})=>{
 const question=(open:boolean)=>({goal:'',tasks:[],questions:[{id:5,session:99,name:'Claude Two',open,task:null,text:'Which port?',at:1798434000,answer:'',answered:false}]});
 await page.addInitScript(board=>{(window as any).board=board;},question(true));await opened(page,{accounts:1});await expect(page.locator('#status-team')).toHaveText('Team · 1 for you');await expect(page.getByText('left you a question')).toHaveCount(0);
 await page.evaluate(board=>{(window as any).board=board;window.dispatchEvent(new Event('focus'));},question(false));await expect(page.getByText('Claude Two left you a question.')).toHaveCount(1);
});
const four=(page:Page)=>page.evaluate(()=>{const t=(id:number,state:string,title='Task '+id)=>({id,title,state,files:id===2?['a.ts','b.ts']:[],note:'A long note nobody needs to see at once',byUser:false,changed:id,rev:3,owner:null,clashes:[]});(window as any).board={goal:'Ship it',tasks:[t(1,'todo'),t(2,'doing','A very long title that goes on and on, so that it needs more than two lines on such a small card and has to be cut'),t(3,'blocked'),...Array.from({length:15},(_,i)=>t(10+i,'done'))],questions:[]};});
test('tasks stand in columns as short cards, and dragging one moves it',async({page})=>{
 await opened(page,{accounts:1});await four(page);await page.locator('#status-team').click();const column=(name:string)=>page.locator(`[data-column=${name}]`);
 await expect(column('todo').locator('.team-card')).toHaveCount(1);await expect(column('doing').locator('.team-card')).toContainText('2 files');await expect(column('blocked').locator('h3')).toHaveText('Stuck1');await expect(page.locator('#team-dialog')).not.toContainText('nobody needs to see');
 await expect(column('done').locator('.team-card')).toHaveCount(12);await expect(column('done').locator('.team-card').first()).toContainText('Task 24');await column('done').getByRole('button',{name:'Show all 15'}).click();await expect(column('done').locator('.team-card')).toHaveCount(15);
 await page.locator('[data-card="1"]').scrollIntoViewIfNeeded();const from=(await page.locator('[data-card="1"]').boundingBox())!,to=(await column('doing').boundingBox())!;await page.mouse.move(from.x+20,from.y+15);await page.mouse.down();await page.mouse.move(to.x+30,to.y+90,{steps:6});await expect(column('doing')).toHaveAttribute('data-drop','swap');await page.mouse.up();
 await expect.poll(()=>asked(page,'state')).toEqual([{action:'state',id:1,rev:3,state:'doing'}]);await expect(column('doing').locator('[data-card="1"]')).toBeVisible();await expect(page.locator('.team-details')).toBeHidden();
});
test('the same works with the keyboard, and Escape ends only a drag',async({page})=>{
 await opened(page,{accounts:1});await four(page);await page.locator('#status-team').click();const card=page.locator('[data-card="1"]');await card.focus();await page.keyboard.press('Enter');const side=page.locator('.team-details');await expect(side).toContainText('nobody needs to see');
 await side.getByLabel('Column of "Task 1"').selectOption('blocked');await expect.poll(()=>asked(page,'state')).toEqual([{action:'state',id:1,rev:3,state:'blocked'}]);await expect(page.locator('[data-column=blocked] [data-card="1"]')).toBeVisible();
 await side.getByRole('button',{name:'Close',exact:true}).click();await expect(side).toBeHidden();await expect(card).toBeFocused();
 const box=(await card.boundingBox())!;await page.mouse.move(box.x+20,box.y+15);await page.mouse.down();await page.mouse.move(box.x-200,box.y+40,{steps:5});await page.keyboard.press('Escape');await page.mouse.up();await expect(page.locator('#team-dialog')).toBeVisible();expect(await asked(page,'state')).toHaveLength(1);
});
for(const [width,height] of [[1400,880],[760,620],[360,640]])test(`the board fits a window of ${width} by ${height}`,async({page})=>{
 await opened(page,{accounts:1});await four(page);await page.setViewportSize({width,height});await page.evaluate(()=>document.getElementById('status-team')!.click());await expect(page.locator('.team-card').first()).toBeVisible();await page.evaluate(()=>(document.querySelector('[data-card="2"]') as HTMLElement).click());await expect(page.locator('.team-details')).toBeVisible();
 expect(await page.evaluate(()=>{const d=document.getElementById('team-dialog')!,t=d.querySelector('.team')!,r=d.getBoundingClientRect();return[d.scrollWidth<=d.clientWidth,t.scrollWidth<=t.clientWidth,r.left>=0,r.right<=innerWidth,r.bottom<=innerHeight];})).toEqual([true,true,true,true,true]);
 expect(await page.evaluate(()=>{const d=document.getElementById('team-dialog')!;return d.scrollHeight-d.clientHeight;})).toBeLessThanOrEqual(1);await page.waitForTimeout(500);await page.screenshot({path:`test-results/board-${width}.png`});
});

test('a left-behind task says why, and one click gives it away or puts it back',async({page})=>{
 const [first,second]=await ready(page);
 await page.evaluate(a=>{(window as any).board={goal:'',questions:[],tasks:[{id:4,title:'Half done',state:'doing',files:[],note:'',byUser:false,changed:1,rev:2,clashes:[],accepted:true,history:[{at:1,text:'The user gave it to Ana.'}],owner:{session:a,name:'Ana',open:false,copy:false},left:{kind:'closed',text:'Ana is closed. Its work may be half done.'}}]};},first);
 await page.locator('#status-team').click();await page.locator('[data-card="4"]').click();const card=page.locator('#team-dialog article[data-task="4"]');
 await expect(card).toContainText('Ana is closed. Its work may be half done.');
 await expect(card).toContainText('The user gave it to Ana.');
 await card.getByRole('button',{name:/^Give to /}).click();
 await expect.poll(()=>asked(page,'assign')).toEqual([{action:'assign',id:4,rev:2,session:second}]);
 await page.evaluate(a=>{(window as any).board.tasks[0]={id:4,title:'Half done',state:'doing',files:[],note:'',byUser:false,changed:1,rev:5,clashes:[],accepted:true,history:[{at:1,text:'The user gave it to Ana.'}],owner:{session:a,name:'Ana',open:false,copy:false},left:{kind:'closed',text:'Ana is closed. Its work may be half done.'}};},first);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.locator('#team-dialog article[data-task="4"]')).toBeVisible({timeout:5000});
 await page.locator('#team-dialog article[data-task="4"]').getByRole('button',{name:'Put back to to do'}).click();
 await expect.poll(()=>asked(page,'state')).toEqual([{action:'state',id:4,rev:5,state:'todo'}]);
});
test('an offer stays with the old owner until the other AI accepts',async({page})=>{
 const [first]=await ready(page,1);
 await page.evaluate(id=>{(window as any).board={goal:'',questions:[],tasks:[{id:5,title:'Offer me',state:'doing',files:[],note:'',byUser:false,changed:1,rev:3,clashes:[],accepted:true,offer:{session:99,name:'Codex'},history:[{at:1,text:'Ana offered it to Codex.'}],owner:{session:id,name:'Ana',open:true,copy:false},left:null}]};},first);
 await page.locator('#status-team').click();await expect(page.locator('[data-card="5"]')).toContainText('Offered to Codex');
 await page.locator('[data-card="5"]').click();await expect(page.locator('#team-dialog article[data-task="5"]')).toContainText('Ana offered it to Codex.');
});
test('a quiet AI is not treated as gone',async({page})=>{
 const [first]=await ready(page,1);
 await page.evaluate(id=>{(window as any).board={goal:'',questions:[],tasks:[{id:6,title:'Quiet work',state:'doing',files:[],note:'',byUser:false,changed:1,rev:1,clashes:[],accepted:true,owner:{session:id,name:'Ana',open:true,copy:false},left:null}]};},first);
 await page.locator('#status-team').click();await page.locator('[data-card="6"]').click();
 await expect(page.locator('#team-dialog article[data-task="6"]')).not.toContainText('closed');
 await expect(page.locator('#team-dialog article[data-task="6"]')).not.toContainText('not taken');
 await expect(page.getByRole('button',{name:'Put back to to do'})).toHaveCount(0);
});
for(const [width,height] of [[1380,880],[360,640]])test(`left-behind and offer fit ${width}`,async({page})=>{
 await opened(page,{accounts:1});
 await page.evaluate(()=>{(window as any).board={goal:'Ship',questions:[],tasks:[{id:8,title:'Left behind',state:'doing',files:[],note:'',byUser:false,changed:1,rev:1,clashes:[],accepted:false,history:[{at:1,text:'The user gave it to Ana.'}],owner:{session:1,name:'Ana',open:true,copy:false},left:{kind:'untaken',text:'Ana has not taken this task.'}},{id:9,title:'Waiting offer',state:'doing',files:[],note:'',byUser:false,changed:2,rev:1,clashes:[],accepted:true,offer:{session:2,name:'Codex'},history:[{at:2,text:'Ana offered it to Codex.'}],owner:{session:1,name:'Ana',open:true,copy:false},left:null}]};});
 await page.setViewportSize({width,height});await page.locator('#status-team').click();await page.locator('[data-card="8"]').click();
 await expect(page.locator('#team-dialog')).toContainText('Ana has not taken this task.');
 expect(await page.evaluate(()=>{const d=document.getElementById('team-dialog')!;return d.scrollWidth<=d.clientWidth+1;})).toBe(true);
 await page.screenshot({path:`test-results/board-left-${width}.png`});
 const back=page.locator('#team-dialog article[data-task="8"]').getByRole('button',{name:'Put back to to do'});
 await back.scrollIntoViewIfNeeded();
 await expect(back).toBeVisible();
 await page.screenshot({path:`test-results/board-left-${width}-actions.png`});
});


test('one limit click hands work to a known idle AI after stopping the old writer',async({page})=>{
 const [first,second]=await ready(page);
 await page.evaluate(([a,b])=>{const w=window as any,n=Date.now()/1000;w.usage=[{id:a,login:'old',windows:[{minutes:300,used:100,resets:n+3600}],at:n,until:n+3600},{id:b,login:'next',windows:[{minutes:300,used:20,resets:n+3600}],at:n,until:null}];},[first,second]);
 await expect(page.locator('#status-usage')).toContainText('limit until',{timeout:9000});
 await page.getByRole('button',{name:'Continue in another AI',exact:true}).click();
 await expect.poll(async()=>(await calls(page,'terminal_write')).filter((a:any)=>a.id===second&&a.data.includes('Continue this work')).length).toBe(1);
 const all=await page.evaluate(()=>(window as any).calls);
 const stopped=all.findIndex((c:any)=>c.c==='stop_terminal'&&c.a.id===first);
 const sent=all.findIndex((c:any)=>c.c==='terminal_write'&&c.a.id===second&&c.a.data.includes('Continue this work'));
 expect(stopped).toBeGreaterThanOrEqual(0);expect(stopped).toBeLessThan(sent);
 expect((await calls(page,'start_terminal')).length).toBe(2);
});

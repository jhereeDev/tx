import {readFileSync} from 'node:fs';
import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
/** The Rust side of link-contract.md, whose rules are tested there. Here: what the user sees, and what is typed. */
async function ready(page:Page,o:object={}){
 await page.addInitScript(o=>{const w=window as any,home={id:'P9',name:'shop',shared:true,remember:false};
  w.m={on:false,transport:'',projects:[],peers:[],requests:[],grants:[],far:{projects:[home],ais:[{id:'s1',project_id:'P9',name:'Claude PC',provider:'claude',status:'ready',screen:1},{id:'s2',project_id:'P9',name:'Codex PC',provider:'codex',status:'waiting',screen:4}]},
   snap:{s1:{status:'ready',screen:1,text:'❯ '},s2:{status:'waiting',screen:4,text:'Run this command?\n  npm test\n1. Yes\n2. No'}},chat:{rev:'r1',messages:[{who:'you',text:'Fix the cart'},{who:'steps',text:'Read, Edit',count:3},{who:'ai',text:'**Done.** See `cart.ts`.\n\n<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>'}]},poll:'pending',done:[],may:true,...o};
  const no=(code:string,message:string)=>({ok:false,error:{code,message}}),peer={id:'pc',name:'Big PC',address:'http://pc.tail1.ts.net:47900',state:'paired',persistent:true};if((o as any).paired){w.m.peers=[peer];if(!(o as any).elsewhere)localStorage.setItem('ax.machines.shown.v1',JSON.stringify({'C:\\fixture':['pc']}));}
  let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);w.listeners={};v.invoke=async(c:string,a:any)=>{
   if(c==='plugin:event|listen'){w.listeners[a.event]=v.callbacks.get(a.handler);return old(c,a);}if(c!=='machines')return old(c,a);w.calls.push({c,a});const g=a.given,m=w.m;if(m.fail?.[g.action])return no(...(m.fail[g.action] as [string,string]));
   const over=()=>({ok:true,value:structuredClone({machine:{id:'me',name:m.name??'Laptop'},...(m.current===undefined?{}:{current_project_id:m.current}),on:m.on,address:null,network_id:null,projects:m.projects,peers:m.peers,requests:m.requests,grants:m.grants,capabilities:{start:false},transport:m.transport,...(m.link?{link:m.link}:{})})}),ok=(value:any)=>({ok:true,value:structuredClone(value)});
   if(m.link&&g.action==='link_on'){m.link.enabled=true;m.on=true;return over();}if(m.link&&g.action==='link_code')return ok({code:'txlink1:'+'abcdEFGH'.repeat(40),expires_in:120,address:'iroh:x'});if(m.link&&g.action==='link_pair')return ok({ticket:'t1',host:{id:'pc',name:'Big PC'},digits:'402917'});
   switch(g.action){case'view':return over();case'network':return ok({id:'T1',host:'laptop.tail1.ts.net',owner:'me@example.com',name:'me@example.com'});case'host_on':m.on=true;return over();case'host_off':m.on=false;return over();case'restore':if(m.remembered){m.on=true;m.projects=[{id:'L1',name:'fixture',shared:true,remember:true}];}return over();
    case'rename':m.name=g.name;return over();case'project':m.projects=[{id:'L1',name:g.name,shared:g.shared,remember:g.remember}];return over();case'publish':return ok({on:m.on});case'pair_code':return ok({code:'0A1B2C3D4E5F',expires_in:120,address:'http://laptop.tail1.ts.net:47900'});
    case'pair_request':return ok({ticket:'t1',host:{id:'pc',name:'Big PC'},digits:'402917'});case'pair_poll':if(m.poll==='paired')m.peers=[peer];return ok({state:m.poll,...(m.poll==='paired'?{peer}:{})});
    case'pair_decide':{const r=m.requests.shift();if(g.allow)m.grants.push({peer_id:r.machine.id,name:r.machine.name,grants:g.grants});return over();}
    case'revoke':m.grants=[];return over();case'forget':m.peers=[];return over();case'list':return ok({machine:{id:'pc',name:'Big PC'},...m.far,capabilities:{start:false}});
    case'session':{const x=m.snap[g.session_id];return ok({...m.far.ais.find((y:any)=>y.id===g.session_id),request_epoch:m.epoch??3000001,...x});}case'chat':return ok(m.chat&&g.seen===m.chat.rev?{rev:m.chat.rev,messages:[]}:m.chat);
    case'prompt':case'answer':case'stop':return ok(m.reply??{state:'sent'});case'still':return ok({may:m.may});case'complete':m.done.push(g);return ok(null);}return no('unsupported','Not in this version.');};real=v;}});},o);
 await opened(page,{accounts:1});}
const show=async(page:Page)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('your machines');await page.keyboard.press('Enter');await expect(page.locator('#machines-dialog')).toBeVisible();};
const asked=async(page:Page,action:string)=>(await calls(page,'machines')).map((c:any)=>c.given).filter((g:any)=>g.action===action);
const set=(page:Page,o:object)=>page.evaluate(o=>Object.assign((window as any).m,o),o);

test('the window uses the names that Rust really sends and reads',()=>{
 // The other tests answer in the place of Rust, so they pass also when both sides call one thing by two names.
 const rust=readFileSync('src-tauri/src/machines.rs','utf8').split('#[cfg(test)]')[0],near=(from:string,to:string)=>{const a=rust.indexOf(from),b=rust.indexOf(to,a);expect(a,from).toBeGreaterThan(-1);expect(b,to).toBeGreaterThan(a);return rust.slice(a,b);};
 const has=(text:string,names:string)=>{for(const n of names.split(' '))expect(text,n).toContain(`"${n}":`);};
 has(near('let requests:Vec<Value>','.collect()'),'ticket machine digits expires_in');has(near('json!({"machine":s.saved.machine,"current_project_id"','}))')+'}','machine current_project_id on address network_id projects peers requests grants');
 has(near('let result = json!({"ticket":ticket','});'),'ticket host digits');has(near('json!({"id":id,"project_id":project,"name":label','})'),'id project_id name provider status screen request_epoch text incomplete');has(near('json!({"code":code','})'),'code expires_in address');
 for(const action of ['rename','project','publish','pair_code','pair_decide','revoke','forget','still','complete'])expect(rust,action).toMatch(new RegExp(`"${action}"( \\| "\\w+")* =>`));for(const code of ['expired','restarted'])expect(rust).toContain(`fail("${code}")`);
});
test('opens this PC, shares the project, and lets one machine in only as chosen',async({page})=>{
 await ready(page);await show(page);await page.locator('#machines-on').click();await expect(page.locator('.machines dl')).toContainText('me@example.com');expect(await asked(page,'host_on')).toHaveLength(0);
 await page.locator('#machines-on-yes').click();await expect(page.locator('#machines-share')).not.toBeChecked();await expect(page.locator('#machines-badge')).toBeVisible();expect(await asked(page,'host_on')).toEqual([{action:'host_on',network_id:'T1'}]);
 await page.locator('#machines-share').click();await expect(page.locator('#machines-share')).toBeChecked();await expect(page.locator('#machines-remember')).not.toBeChecked();
 await page.locator('#machines-code-new').click();await expect(page.locator('output')).toHaveText('0A1B 2C3D 4E5F');
 await set(page,{requests:[{ticket:'t9',machine:{id:'tab',name:'<b>Old laptop</b>'},digits:'402917',expires_in:100}]});const box=page.locator('.machines-wants');await expect(box).toContainText('<b>Old laptop</b> wants to use the AIs on this PC');
 await expect(box.locator('output')).toHaveText('402 917');await expect(box.locator('select')).toHaveValue('view');await expect(box.locator('.machines-warn')).toBeHidden();await box.locator('select').selectOption('control');await expect(box.locator('.machines-warn')).toBeVisible();
 await page.waitForTimeout(2500);await expect(box.locator('select')).toHaveValue('control');await page.locator('#machines-allow').click();
 await expect(page.locator('#machines-own')).toContainText('may type');expect((await asked(page,'pair_decide'))[0]).toEqual({action:'pair_decide',ticket:'t9',allow:true,grants:[{project_id:'L1',permission:'control',start:false}]});await expect(page.locator('#machines-badge')).toHaveText('Open to 1 machine');
 await page.locator('#revoke-tab').click();expect(await asked(page,'revoke')).toHaveLength(0);await page.locator('#revoke-tab-yes').click();await expect(page.locator('#revoke-tab')).toHaveCount(0);expect(await asked(page,'revoke')).toHaveLength(1);
});
test('connects to another PC with its code, and says when that PC refused',async({page})=>{
 await ready(page);await show(page);await page.locator('#machines-join').click();await page.locator('#machines-address-in').fill('http://pc.tail1.ts.net:47900');await page.locator('#machines-code-in').fill('abcd');await page.locator('#machines-connect').click();await expect(page.locator('.ax-dialog-error')).toContainText('whole code');
 await page.locator('#machines-code-in').fill('0a1b 2c3d-4e5f');await set(page,{fail:{pair_request:['denied','This machine does not have permission for that action.']}});await page.locator('#machines-connect').click();await expect(page.locator('.ax-dialog-error')).toContainText('This code is wrong');await set(page,{fail:{}});await page.locator('#machines-connect').click();await expect(page.locator('.machines')).toContainText('Now go to Big PC');await expect(page.locator('.machines output')).toHaveText('402 917');expect((await asked(page,'pair_request'))[1]).toMatchObject({code:'0A1B2C3D4E5F',name:'Laptop'});
 await set(page,{poll:'denied'});await expect(page.locator('.machines')).toContainText('Big PC said no');await expect(page.locator('#machines-code-in')).toHaveValue('');
 await page.locator('#machines-address-in').fill('http://pc.tail1.ts.net:47900');await page.locator('#machines-code-in').fill('0A1B2C3D4E5F');await page.locator('#machines-connect').click();await set(page,{poll:'paired'});await expect(page.locator('.machine').first()).toContainText('Connected');await expect(page.locator('.machines-ai')).toHaveCount(2);await expect(page.locator('#machines-show-pc')).toBeChecked();
 await page.locator('#forget-pc').click();await page.locator('#forget-pc-yes').click();await expect(page.locator('#machines-show-pc')).toHaveCount(0);expect(await page.evaluate(()=>localStorage.getItem('ax.machines.shown.v1'))).toBe('{}');
});
test('the AIs of the other PC stand in the list under its name, and open as a chat',async({page})=>{
 await ready(page,{paired:true});const far=page.locator('#ai-list .ai-far');await expect(far).toHaveCount(2,{timeout:9000});await expect(page.locator('.ai-far-head')).toContainText('Big PC');await expect(far.first()).toContainText('Codex PC');await expect(far.first()).toContainText('on Big PC · shop');
 await far.filter({hasText:'Claude PC'}).click();await expect(page.locator('.far-chat .by-you')).toHaveText('Fix the cart');await expect(page.locator('.far-chat .by-steps')).toContainText('3 steps');await expect(page.locator('.far-chat strong')).toHaveText('Done.');
 await expect(page.locator('.far-chat :is(img,script)')).toHaveCount(0);expect(await page.evaluate(()=>(window as any).hacked)).toBeUndefined();await expect(page.locator('.far-screen')).toBeHidden();
 await page.locator('#far-prompt').fill('Now the tests');await page.waitForTimeout(2500);await expect(page.locator('#far-prompt')).toBeFocused();await expect(page.locator('#far-prompt')).toHaveValue('Now the tests');await page.keyboard.press('Enter');
 await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');await expect(page.locator('#far-prompt')).toHaveValue('');const sent=await asked(page,'prompt');expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({peer_id:'pc',session_id:'s1',text:'Now the tests'});expect(sent[0].request_id).toMatch(/^3000001:[0-9a-f-]{36}$/);
 await page.locator('#far-swap').click();await expect(page.locator('.far-screen')).toBeVisible();
});
test('the AIs of another PC are shown only in the folders where that was chosen',async({page})=>{
 await ready(page,{paired:true,elsewhere:true});await show(page);const pc=page.locator('.machine').first();await expect(pc).toContainText('Its AIs are not shown in this window.');await expect(page.locator('#machines-show-pc')).not.toBeChecked();
 // Not even asked for, so nothing of the other PC can appear here.
 await page.waitForTimeout(3000);expect(await asked(page,'list')).toHaveLength(0);await expect(page.locator('.machines-ai,#ai-list .ai-far')).toHaveCount(0);await expect(pc).not.toContainText('shop');
 await page.locator('#machines-show-pc').click();await expect(page.locator('.machines-ai')).toHaveCount(2);await page.locator('#machines-done').click();await expect(page.locator('#ai-list .ai-far')).toHaveCount(2);
 // A second project folder in the same window shows nothing, and coming back shows them again.
 const move=async(path:string)=>{await page.evaluate(p=>{(window as any).pick=p;},path);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('open folder');await page.keyboard.press('Enter');const here=page.locator('#leave-here');await expect(page.locator('#workspace-name').or(here).first()).toBeVisible();if(await here.isVisible())await here.click();await expect(page.locator('#workspace-name')).toContainText(path.split('\\').pop()!);};
 await move('C:\\work');await expect(page.locator('#ai-list .ai-far')).toHaveCount(0);const before=(await asked(page,'list')).length;await page.waitForTimeout(6000);expect((await asked(page,'list')).length).toBe(before);
 await show(page);await expect(page.locator('#machines-show-pc')).not.toBeChecked();await page.locator('#machines-done').click();await move('C:\\fixture');await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});
 await show(page);await page.locator('#machines-show-pc').click();await expect(page.locator('.machines-ai,#ai-list .ai-far')).toHaveCount(0);
});
test('nobody is let in without the six digits to compare',async({page})=>{
 await ready(page,{on:true,projects:[{id:'L1',name:'fixture',shared:true,remember:false}],requests:[{ticket:'t9',machine:{id:'tab',name:'Tablet'},expires_in:100}]});await show(page);
 for(const digits of [undefined,'12345','<b>1</b>']){await set(page,{requests:[{ticket:'t9',machine:{id:'tab',name:'Tablet'},digits,expires_in:100}]});await page.waitForTimeout(2200);await expect(page.locator('.machines-wants')).toContainText('digits to compare are missing');await expect(page.locator('#machines-allow')).toBeDisabled();}
 await page.locator('#machines-deny').click();expect((await asked(page,'pair_decide'))[0]).toMatchObject({allow:false,grants:[]});
});
test('the name of this PC can be changed, and typing it is not disturbed',async({page})=>{
 await ready(page);await show(page);await page.locator('#machines-rename').click();await page.locator('#machines-name').fill('');await page.locator('#machines-name-save').click();await expect(page.locator('.ax-dialog-error')).toContainText('Enter a name');
 await page.locator('#machines-name').fill('Desk');await set(page,{grants:[{peer_id:'x',name:'X',grants:[]}]});await page.waitForTimeout(2500);await expect(page.locator('#machines-name')).toBeFocused();await page.keyboard.type(' PC');await page.keyboard.press('Enter');
 await expect(page.locator('#machines-own')).toContainText('This PC · Desk PC');expect(await asked(page,'rename')).toEqual([{action:'rename',name:'Desk PC'}]);
});
test('a project that may only be looked at has no message box and no keys',async({page})=>{
 await ready(page,{paired:true});await page.evaluate(()=>{(window as any).m.far.projects[0].permission='view';});await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.waitForTimeout(5500);
 await page.locator('#ai-list .ai-far').last().click();await expect(page.locator('.far-chat .by-you')).toBeVisible();await expect(page.locator('.machines')).toContainText('You may only look here.');await expect(page.locator('.far-form')).toBeHidden();
 await page.locator('.machines-back').click();await page.locator('.machines-ai').last().click();await expect(page.locator('.far-question')).toContainText('Run this command?');await expect(page.locator('.far-keys')).toBeHidden();
});
test('the open project is found by its number, not by its name',async({page})=>{
 // Two folders with one name: only the number says which of them is open here.
 await ready(page);await set(page,{on:true,current:'L2',projects:[{id:'L1',name:'fixture',shared:true,remember:false},{id:'L2',name:'fixture',shared:false,remember:false}]});await show(page);await expect(page.locator('#machines-share')).not.toBeChecked();await page.waitForTimeout(2500);expect(await asked(page,'publish')).toHaveLength(0);
 await set(page,{current:'L1'});await expect(page.locator('#machines-share')).toBeChecked();await expect.poll(async()=>(await asked(page,'publish')).at(-1)?.project_id).toBe('L1');
});
for(const code of ['expired','restarted'])test(`what the other PC no longer remembers (${code}) is not asked again, but sent anew by the user`,async({page})=>{
 await ready(page,{paired:true,reply:{state:'uncertain',why:'Connection ended.'}});await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').last().click();await expect(page.locator('.by-you')).toBeVisible();await page.locator('#far-prompt').fill('Delete it');await page.locator('#far-send').click();await expect(page.locator('.machines-sure')).toContainText('Nobody knows');
 // The number stays the one it was sent with, whatever the other PC counts now.
 await set(page,{epoch:3000003,fail:{prompt:[code,'Not known here.']}});await page.waitForTimeout(1500);await page.locator('#far-again').click();await expect(page.locator('.machines-sure')).toContainText('Big PC cannot say any more whether this arrived');await expect(page.locator('#far-again')).toBeHidden();await expect(page.locator('#far-send')).toBeDisabled();
 await set(page,{fail:{},reply:{state:'sent'}});await page.waitForTimeout(1500);expect(await asked(page,'prompt')).toHaveLength(2);
 await page.locator('#far-looked').click();await expect(page.locator('#far-prompt')).toHaveValue('Delete it');await page.locator('#far-send').click();await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');
 const [a,b,c]=(await asked(page,'prompt')).map((x:any)=>x.request_id);expect(b).toBe(a);expect(c).not.toBe(a);expect(c).toMatch(/^3000003:/);
});
test('a question is shown whole above its keys, and the answer names the screen that was seen',async({page})=>{
 await ready(page,{paired:true});await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').first().click();
 await expect(page.locator('.far-question')).toContainText('Run this command?');await expect(page.locator('.far-form')).toBeHidden();await page.getByRole('button',{name:'1',exact:true}).click();await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');
 expect((await asked(page,'answer'))[0]).toMatchObject({session_id:'s2',screen:4,key:'1'});
 await page.evaluate(()=>{(window as any).m.snap.s2.incomplete=true;});await expect(page.locator('.far-note')).toContainText('too long');await expect(page.getByRole('button',{name:'1',exact:true})).toBeDisabled();
});
test('without an answer nothing is sent again by itself, and asking again keeps its number',async({page})=>{
 await ready(page,{paired:true,fail:{prompt:['timeout','No answer.']}});await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').last().click();await expect(page.locator('.by-you')).toBeVisible();await page.locator('#far-prompt').fill('Delete it');await page.locator('#far-send').click();
 await expect(page.locator('.machines-sure')).toContainText('Nobody knows whether this arrived');await page.waitForTimeout(3000);expect(await asked(page,'prompt')).toHaveLength(1);await expect(page.locator('#far-send')).toBeDisabled();
 // Leaving and coming back does not forget it.
 await page.locator('.machines-back').click();await page.locator('.machines-ai').first().click();await expect(page.locator('.machines-sure')).toBeVisible();await expect(page.locator('#far-prompt')).toHaveValue('Delete it');
 // An error the second time says nothing about the first.
 await set(page,{fail:{prompt:['denied','Not now.']}});await page.locator('#far-again').click();await expect(page.locator('.machines-sure')).toContainText('Not now.');await expect(page.locator('#far-send')).toBeDisabled();
 await set(page,{fail:{}});await expect(page.locator('#far-again')).toBeEnabled();await page.locator('#far-again').click();await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');const sent=await asked(page,'prompt');expect(sent).toHaveLength(3);expect(sent[1]).toEqual(sent[0]);expect(sent[2]).toEqual(sent[0]);await expect(page.locator('#far-prompt')).toHaveValue('');
});
test('a PC that does not answer may still be working, and its AI cannot be used',async({page})=>{
 await ready(page,{paired:true});await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').last().click();await expect(page.locator('.by-you')).toBeVisible();await page.locator('#far-prompt').fill('Go on');
 await set(page,{fail:{list:['unreachable','gone'],session:['unreachable','gone'],chat:['unreachable','gone']}});await expect(page.locator('.machines>.machines-warn').first()).toContainText(/Not reachable since .+ may still be working/);await expect(page.locator('#far-send')).toBeDisabled();await expect(page.locator('.by-you')).toBeVisible();await expect(page.locator('#far-prompt')).toHaveValue('Go on');
 await page.locator('#machines-done').click();await expect(page.locator('#ai-list .ai-far').first()).toContainText('May still work');await set(page,{fail:{}});await expect(page.locator('#ai-list .ai-far').first()).toContainText('Needs you',{timeout:9000});
});
test('without a conversation the screen is shown, and only looking hides the box',async({page})=>{
 await ready(page,{paired:true,chat:null,far:{projects:[{id:'P9',name:'shop',shared:true,remember:false,permission:'view'}],ais:[{id:'s1',project_id:'P9',name:'Claude PC',provider:'claude',status:'ready',screen:1}]}});await expect(page.locator('#ai-list .ai-far')).toHaveCount(1,{timeout:9000});await page.locator('#ai-list .ai-far').click();
 await expect(page.locator('.far-screen')).toBeVisible();await expect(page.locator('.far-chat')).toBeHidden();await expect(page.locator('.machines')).toContainText('You may only look here.');await expect(page.locator('.far-form')).toBeHidden();
});
test('another window that shares already is named, and no Start is offered',async({page})=>{
 await ready(page,{paired:true,fail:{host_on:['host_busy','The window of “my-brain” already shares. Close it there first.']}});await show(page);await page.locator('#machines-on').click();await page.locator('#machines-on-yes').click();await expect(page.locator('.ax-dialog-error')).toHaveText('The window of “my-brain” already shares. Close it there first.');
 await expect(page.locator('#machines-dialog button',{hasText:'Start'})).toHaveCount(0);await expect(page.locator('#machines-badge')).toBeHidden();
});
test('a project is shared again only when that was chosen, and says so',async({page})=>{
 await ready(page,{remembered:true});await expect(page.locator('#machines-badge')).toBeVisible();await expect(page.locator('#notice')).toContainText('fixture is shared with your other machines again');expect(await asked(page,'restore')).toEqual([{action:'restore',project:'C:\\fixture'}]);
 await page.locator('#machines-badge').click();await page.locator('#machines-off').click();await expect(page.locator('#machines-badge')).toBeHidden();
});
test('a changed network is said, another window that shares is not',async({page})=>{
 await ready(page,{fail:{restore:['network_changed','The Tailscale network changed.']}});await expect(page.locator('#notice')).toContainText('fixture is not shared again. The Tailscale network changed.');await expect(page.locator('#machines-badge')).toBeHidden();
});
test('types what the other PC sent, once and only while it may',async({page})=>{
 await ready(page);await set(page,{on:true,projects:[{id:'L1',name:'fixture',shared:true,remember:false}]});await page.evaluate(()=>(window as any).listeners['machines-changed']({payload:{reason:'sharing'}}));await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready']);await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 await expect.poll(async()=>(await asked(page,'publish')).at(-1)?.ais?.[0]?.text).toContain('❯');const feed=(await asked(page,'publish')).at(-1);expect(feed.project_id).toBe('L1');expect(feed.ais[0].incomplete).toBe(false);
 // A long history is fine. Lines on the screen that do not fit are not.
 await say(page,0,Array.from({length:400},(_,i)=>'line '+i+'\r\n').join('')+'❯ ');await expect.poll(async()=>(await asked(page,'publish')).at(-1).ais[0].text).toContain('line 399');const long=(await asked(page,'publish')).at(-1).ais[0];expect(long.incomplete).toBe(false);expect(long.text.split('\n').length).toBeLessThanOrEqual(200);await say(page,0,'\x1b[2J\x1b[3J\x1b[H❯ ');
 const input=(token:string,project_id='L1')=>page.evaluate(([token,project_id,terminal_id])=>(window as any).listeners['machines-input']({payload:{token,kind:'prompt',project_id,terminal_id,text:'hello '+token,expires_in:40}}),[token,project_id,feed.ais[0].terminal_id] as any);
 const typed=()=>page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='terminal_write').map((x:any)=>JSON.stringify(x.a)).join('')),done=()=>page.evaluate(()=>(window as any).m.done.map((d:any)=>[d.token,d.state]));
 await input('a','OTHER');await expect.poll(done).toEqual([['a','refused']]);await set(page,{may:false});await input('b');await expect.poll(done).toEqual([['a','refused'],['b','refused']]);expect(await typed()).not.toContain('hello');
 await set(page,{may:true});await input('c');await expect.poll(done,{timeout:9000}).toHaveLength(3);expect((await done())[2][0]).toBe('c');expect(['sent','pasted']).toContain((await done())[2][1]);expect((await typed()).split('hello c')).toHaveLength(2);
});
test('an update closes the sharing after the user agrees and before the installer, and Cancel leaves it on',async({page})=>{
 await ready(page,{remembered:true});await expect(page.locator('#machines-badge')).toBeVisible();
 await page.evaluate(()=>{const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke;i.invoke=async(c:string,a:any)=>{if(c!=='updates')return old(c,a);w.calls.push({c,a});return a.action==='status'?{enabled:true}:a.action==='check'?{version:'1.12.0',notes:''}:null;};});
 const offs=async()=>(await asked(page,'host_off')).length,update=async()=>(await calls(page,'updates')).map((a:any)=>a.action);
 await page.locator('#settings-open').click();await page.locator('#settings-update-check').click();await page.locator('#settings-cancel').click();
 await page.locator('#update-install').click();await page.locator('#close-cancel').click();await expect.poll(update).toContain('discard');expect(await offs()).toBe(0);expect(await update()).not.toContain('install');
 await page.locator('#update-install').click();await page.locator('#close-save').click();await expect.poll(update).toContain('install');
 const log=await page.evaluate(()=>(window as any).calls.map((x:any)=>x.c==='updates'?x.a.action:x.c==='machines'?x.a.given.action:x.c));expect(log.indexOf('host_off')).toBeGreaterThan(-1);expect(log.indexOf('host_off')).toBeLessThan(log.lastIndexOf('install'));
});

const LINK={enabled:false,state:'off',disclosure:'When you turn this on, public relay servers can see your internet address.',relays:[]};
test('the link needs one click after saying who can see what, and its code is copied whole',async({page})=>{
 await ready(page,{link:LINK});await page.context().grantPermissions(['clipboard-read','clipboard-write']);await show(page);await page.locator('#machines-on').click();const d=page.locator('#machines-dialog');await expect(d).toContainText('public relay servers can see your internet address');
 expect(await asked(page,'link_on')).toEqual([]);expect(await asked(page,'network')).toEqual([]);await page.locator('#machines-link-yes').click();await expect.poll(()=>asked(page,'link_on')).toHaveLength(1);await expect(d).toContainText('Nothing of this PC is shared');
 await page.locator('#machines-share').check();await page.locator('#machines-code-new').click();await expect(d.locator('output')).toContainText('txlink1:');expect(await asked(page,'pair_code')).toEqual([]);await page.locator('#machines-copy').click();
 expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('txlink1:'+'abcdEFGH'.repeat(40));
 await expect(d.getByRole('img',{name:'Code to scan with TX on your phone'})).toBeHidden();await d.getByText('TX on a phone (test version)').click();
 await expect(d.getByRole('img',{name:'Code to scan with TX on your phone'})).toBeVisible();const picture=await d.locator('.machines-qr').boundingBox();expect(picture!.width).toBeGreaterThan(250);expect(Math.abs(picture!.width-picture!.height)).toBeLessThan(2);if(process.env.QR_SHOT)await d.locator('.machines-qr').screenshot({path:process.env.QR_SHOT});
 await page.evaluate(()=>document.body.setAttribute('data-recording',''));await expect(d.locator('.machines-qr svg')).toBeHidden();await page.evaluate(()=>document.body.removeAttribute('data-recording'));
await page.setViewportSize({width:360,height:640});expect(await d.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(1);
});
test('a pasted code connects without an address, and both PCs still compare six digits',async({page})=>{
 await ready(page,{link:LINK});await show(page);await page.locator('#machines-join').click();const d=page.locator('#machines-dialog');await expect(d).toContainText('public relay servers');await page.locator('#machines-code-in').fill(' txlink1:abc\nDEF ');await page.locator('#machines-connect').click();
 await expect(d).toContainText('402 917');expect((await asked(page,'link_pair'))[0].code).toBe('txlink1:abcDEF');expect(await asked(page,'link_on')).toHaveLength(1);expect(await asked(page,'pair_request')).toEqual([]);
});
test('the own network stays a choice, and a linked PC is connected again with a click',async({page})=>{
 await ready(page,{link:LINK,paired:true});await page.evaluate(()=>{(window as any).m.peers[0].road='link';});await show(page);await expect(page.locator('#link-again-pc')).toBeVisible({timeout:8000});await page.locator('#machines-on').click();await page.locator('#machines-own-network').click();await expect(page.locator('.machines dl')).toContainText('me@example.com');
 await page.locator('.machines-back').first().click();await page.locator('#link-again-pc').click();await expect.poll(()=>asked(page,'link_on')).toHaveLength(1);await expect(page.locator('#link-again-pc')).toHaveCount(0);
});

test('Stop sends once with a receipt, keeps the AI open, and is hidden for view-only access',async({page})=>{
 await ready(page,{paired:true,snap:{s1:{status:'working',screen:1,text:'Working'},s2:{status:'waiting',screen:4,text:'Question'}}});
 await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').last().click();
 await expect(page.locator('#far-stop')).toBeVisible();await page.locator('#far-stop').click();
 await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');
 const sent=await asked(page,'stop');expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({peer_id:'pc',session_id:'s1'});expect(sent[0].request_id).toMatch(/^3000001:/);
 expect(await calls(page,'terminal_close')).toHaveLength(0);
 await page.evaluate(()=>{const m=(window as any).m;m.far.projects[0].permission='view';});
 await expect(page.locator('#far-stop')).toBeHidden();
});

test('host Stop rechecks permission and working state and sends Escape without closing the terminal',async({page})=>{
 await ready(page);await set(page,{on:true,projects:[{id:'L1',name:'fixture',shared:true,remember:false}]});await page.evaluate(()=>(window as any).listeners['machines-changed']({payload:{reason:'sharing'}}));await page.keyboard.press('F10');await expect(page.locator('.pane-status')).toHaveText(['Ready']);
 await expect.poll(async()=>(await asked(page,'publish')).at(-1)?.ais?.length).toBe(1);
 const id=(await asked(page,'publish')).at(-1).ais[0].terminal_id;
 const input=(token:string)=>page.evaluate(([token,terminal_id])=>(window as any).listeners['machines-input']({payload:{token,kind:'stop',project_id:'L1',terminal_id,expires_in:40}}),[token,id] as any);
 const done=()=>page.evaluate(()=>(window as any).m.done.map((d:any)=>[d.token,d.state]));
 await input('idle');await expect.poll(done).toEqual([['idle','refused']]);
 await say(page,0,'esc to interrupt');await expect(page.locator('.pane-status')).toHaveText('Working');
 await set(page,{may:false});await input('denied');await expect.poll(done).toEqual([['idle','refused'],['denied','refused']]);
 const before=(await calls(page,'terminal_write')).length;
 await set(page,{may:true});await input('go');await expect.poll(done).toEqual([['idle','refused'],['denied','refused'],['go','sent']]);
 expect((await calls(page,'terminal_write')).slice(before)).toEqual([expect.objectContaining({id,data:'\x1b'})]);
 expect(await calls(page,'terminal_close')).toHaveLength(0);
 await say(page,0,'\x1b]0;'+ '界'.repeat(90)+'\x07');
 await expect.poll(async()=>(await asked(page,'publish')).at(-1)?.ais?.[0]?.title).toBe('界'.repeat(80));
});
test('uncertain Stop retry keeps its request ID and never retries by itself',async({page})=>{
 await ready(page,{paired:true,reply:{state:'uncertain',why:'Connection ended.'},snap:{s1:{status:'working',screen:1,text:'Working'},s2:{status:'waiting',screen:4,text:'Question'}}});
 await expect(page.locator('#ai-list .ai-far')).toHaveCount(2,{timeout:9000});await page.locator('#ai-list .ai-far').last().click();await page.locator('#far-stop').click();
 await expect(page.locator('.machines-sure')).toContainText('Nobody knows');await page.waitForTimeout(1600);expect(await asked(page,'stop')).toHaveLength(1);
 await set(page,{reply:{state:'sent'}});await page.locator('#far-again').click();await expect(page.locator('.far-note')).toHaveText('Sent to Big PC.');
 const requests=await asked(page,'stop');expect(requests).toHaveLength(2);expect(requests[1]).toEqual(requests[0]);
});

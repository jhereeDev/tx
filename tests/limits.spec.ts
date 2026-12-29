import {expect,test,type Page} from '@playwright/test';
import {calls,opened,say} from './shell-fixture';
import {action} from './actions';
/** Its terminal takes output only once it has started. */
const launched=async(page:Page)=>{await page.keyboard.press('F10');await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(3);};
const MIN=60_000,BOX='\x1b[?2004h\x1b[2J\x1b[H› ',MENU='\x1b[2J\x1b[HWhat do you want to do?\r\n› 1. Stop and wait\r\n  2. Upgrade\r\n';
const at=(page:Page,minutes:number)=>page.evaluate(m=>Math.floor(Date.now()/1000)+m*60,minutes);
const report=async(page:Page,over:object,terminal=2)=>{const id=(await calls(page,'start_terminal'))[terminal].id;await page.evaluate(o=>{(window as any).usage=[{login:'codex|',windows:[],at:1,until:null,cut:null,...o}];},{id,...over});};
const typed=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const GO='Continue where you stopped.';
/** One Codex whose last task a limit cut off, which resets in 30 minutes. */
async function limited(page:Page){
 await page.clock.install();await opened(page,{accounts:3});await launched(page);await say(page,2,BOX);await expect(page.locator('.pane-status').last()).toHaveText('Ready');
 const reset=await at(page,30);await report(page,{until:reset,cut:reset});await page.clock.runFor(6000);return reset;
}
const agree=async(page:Page)=>{await page.locator('.toast').getByRole('button',{name:'Continue when it resets'}).click();await expect(page.locator('#notice')).toContainText('goes on by itself a minute after');};
const awake=async(page:Page)=>(await calls(page,'keep_awake')).map((a:any)=>a.on);

test('after the reset TX continues once, only where the user asked for it, and keeps the PC awake until then',async({page})=>{
 const reset=await limited(page);await agree(page);expect(await awake(page)).toEqual([true]);
 await page.clock.runFor(20*MIN);expect(await typed(page)).not.toContain(GO);
 // The limit is over by the clock, but the first minute is left alone.
 await report(page,{until:null,cut:reset});await page.clock.runFor(10*MIN+30_000);expect(await typed(page)).not.toContain(GO);
 await page.clock.runFor(MIN);await expect.poll(()=>typed(page)).toContain(GO);await page.clock.runFor(2000);expect(await typed(page)).toMatch(/Continue where you stopped\.[^\r]*\r$/);
 // The CLI's note of the limit stays, and nothing is typed again.
 await page.clock.runFor(30*MIN);expect((await typed(page)).split(GO)).toHaveLength(2);expect(await awake(page)).toEqual([true,false]);
});
test('without a click nothing is ever typed',async({page})=>{
 const reset=await limited(page);await report(page,{until:null,cut:reset});await page.clock.runFor(60*MIN);expect(await typed(page)).toBe('');expect(await awake(page)).toEqual([]);
});
test('it is offered only for the terminal that the limit cut off',async({page})=>{
 await page.clock.install();await opened(page,{accounts:3});await launched(page);await say(page,2,BOX);await report(page,{until:await at(page,30),cut:null});await page.clock.runFor(6000);
 await expect(page.locator('.toast')).toContainText('reached its usage limit');await expect(page.getByRole('button',{name:'Continue when it resets'})).toHaveCount(0);
});
test('it is not offered where the AI continues anyway: Claude Code, and Codex while the AIs can talk',async({page})=>{
 await page.clock.install();await opened(page,{accounts:3});await launched(page);for(const i of [0,1])await say(page,i,'\x1b[?2004h\x1b[2J\x1b[H❯ ');await say(page,2,BOX);const reset=await at(page,30),offer=page.getByRole('button',{name:'Continue when it resets'});
 await report(page,{login:'claude|',until:reset,cut:reset},0);await page.clock.runFor(6000);await expect(page.locator('.toast')).toContainText('Claude One reached its usage limit');await expect(offer).toHaveCount(0);
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');await report(page,{until:reset,cut:reset});await page.clock.runFor(6000);await expect(page.locator('.toast').last()).toContainText('Codex One reached its usage limit');await expect(offer).toHaveCount(0);
});
test('work that began there meanwhile ends the plan, although the CLI still notes the limit',async({page})=>{
 const reset=await limited(page);await agree(page);await say(page,2,'\x1b[2J\x1b[H• Working (3s • esc to interrupt)\r\n');await page.clock.runFor(2000);await expect(page.locator('.pane-status').last()).toHaveText('Working');
 await say(page,2,BOX);await report(page,{until:null,cut:reset});await page.clock.runFor(45*MIN);expect(await typed(page)).toBe('');expect(await awake(page)).toEqual([true,false]);
});
test('a longer limit asks again instead of waiting for it silently',async({page})=>{
 const reset=await limited(page);await agree(page);await report(page,{until:await at(page,3000),cut:reset});await page.clock.runFor(6000);await expect(page.locator('.toast').last()).toContainText('has to wait longer');
 await report(page,{until:null,cut:reset});await page.clock.runFor(40*MIN);expect(await typed(page)).toBe('');
});
test('a limit menu or a half-written prompt is never answered or sent, and the user is told',async({page})=>{
 const reset=await limited(page);await agree(page);await say(page,2,MENU);await report(page,{until:null,cut:reset});await page.clock.runFor(35*MIN);expect(await typed(page)).toBe('');
 for(let i=0;i<120&&!(await page.locator('.toast',{hasText:'found no empty message box'}).count());i++)await page.clock.runFor(5000);await expect(page.locator('.toast',{hasText:'found no empty message box'})).toHaveCount(1);await say(page,2,BOX);await page.clock.runFor(10*MIN);expect(await typed(page)).toBe('');
});
test('a key in the moment before its Enter leaves the Enter to the user',async({page})=>{
 const reset=await limited(page);await agree(page);await report(page,{until:null,cut:reset});await page.locator('.xterm-helper-textarea').last().focus();
 await page.clock.runFor(30*MIN+50_000);for(let i=0;i<200&&!(await typed(page)).includes(GO);i++)await page.clock.runFor(100);
 await page.keyboard.type('x');await page.clock.runFor(3000);expect(await typed(page)).toContain(GO);expect(await typed(page)).not.toContain('\r');await expect(page.locator('#notice')).toContainText('Press Enter there to send it');
});
test('hours after the reset, for example after sleep, it does not start any more',async({page})=>{
 const reset=await limited(page);await agree(page);await report(page,{until:null,cut:reset});await page.clock.fastForward(8*60*MIN);await page.clock.runFor(6000);expect(await typed(page)).toBe('');await expect(page.locator('.toast').last()).toContainText('did not go on');
});
test('the Team board offers it too, and a plan can be called off there, also after the reset',async({page})=>{
 const reset=await limited(page);await page.locator('#status-team').click();const plan=page.locator('article[data-kind=later]');await page.locator('article[data-kind=limit]').getByRole('button',{name:'Continue Codex One when it resets'}).click();await page.clock.runFor(1500);await expect(plan).toContainText('Codex One goes on by itself');
 await say(page,2,MENU);await report(page,{until:null,cut:reset});await page.clock.runFor(33*MIN);await expect(page.locator('article[data-kind=limit]')).toHaveCount(0);await plan.getByRole('button',{name:'Do not continue'}).click();await page.clock.runFor(1500);await expect(plan).toHaveCount(0);
 await say(page,2,BOX);await page.clock.runFor(20*MIN);expect(await typed(page)).toBe('');expect(await awake(page)).toEqual([true,false]);
});
test('typing there calls it off, also when the text is deleted again',async({page})=>{
 const reset=await limited(page);await agree(page);await page.locator('.xterm-helper-textarea').last().focus();await page.keyboard.type('hm');await page.keyboard.press('Control+c');await page.clock.runFor(2000);await expect(page.locator('.toast').last()).toContainText('because you typed there');
 await report(page,{until:null,cut:reset});await page.clock.runFor(40*MIN);expect(await typed(page)).not.toContain(GO);
});
test('it is not planned while a limit menu or a draft is in the way',async({page})=>{
 await limited(page);await say(page,2,MENU);await page.clock.runFor(1500);await page.locator('.toast').getByRole('button',{name:'Continue when it resets'}).click();await expect(page.locator('#notice')).toContainText('Close the limit screen of Codex One first');expect(await awake(page)).toEqual([]);
});
test('switching on AIs can talk, or another interruption, ends the plan',async({page})=>{
 const reset=await limited(page);await agree(page);await page.locator('#talk-toggle').click();await page.clock.runFor(2000);await expect(page.locator('.toast').last()).toContainText('AIs can talk is on now');expect(await awake(page)).toEqual([true,false]);
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk');await report(page,{until:null,cut:reset});await page.clock.runFor(40*MIN);expect(await typed(page)).toBe('');
});
test('another limit in the same conversation is not the one the user agreed to',async({page})=>{
 const reset=await limited(page);await agree(page);await report(page,{until:null,cut:reset+7200});await page.clock.runFor(45*MIN);expect(await typed(page)).toBe('');expect(await awake(page)).toEqual([true,false]);
});
test('without numbers nothing is typed, and the plan still ends',async({page})=>{
 await limited(page);await agree(page);await page.evaluate(()=>{(window as any).usage=[];});await page.clock.runFor(60*MIN);expect(await typed(page)).toBe('');expect(await awake(page)).toEqual([true]);
 await page.clock.fastForward(7*60*MIN);await page.clock.runFor(3000);expect(await awake(page)).toEqual([true,false]);expect(await typed(page)).toBe('');
});
test('closing the terminal ends the plan and lets the PC sleep',async({page})=>{
 await limited(page);await agree(page);await page.getByRole('button',{name:'Close terminal Codex One'}).click();await page.getByRole('button',{name:'Continue',exact:true}).click();await page.clock.runFor(3000);await expect.poll(()=>awake(page)).toEqual([true,false]);
});
test('a refusal by Windows is said once and tried again',async({page})=>{
 await limited(page);await page.evaluate(()=>{const t=(window as any).__TAURI_INTERNALS__,real=t.invoke.bind(t);t.invoke=async(c:string,a:any)=>{if(c==='keep_awake'&&!(window as any).agrees){(window as any).calls.push({c,a});throw Error('no');}return real(c,a);};});
 await page.locator('.toast').getByRole('button',{name:'Continue when it resets'}).click();await expect(page.locator('#notice')).toContainText('did not agree to stay awake');await page.clock.runFor(30_000);expect(await awake(page)).toEqual([true]);
 await page.evaluate(()=>{(window as any).agrees=true;});await page.clock.runFor(MIN);expect(await awake(page)).toEqual([true,true]);
});
test('the PC stays awake during work only when that is switched on',async({page})=>{
 await opened(page,{accounts:3});await launched(page);const work=()=>say(page,2,'\x1b[2J\x1b[H• Working (3s • esc to interrupt)\r\n');await work();await expect(page.locator('.pane-status').last()).toHaveText('Working');await page.waitForTimeout(1200);expect(await awake(page)).toEqual([]);
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Keep the PC awake');await page.keyboard.press('Enter');await expect.poll(()=>awake(page)).toEqual([true]);
 await say(page,2,BOX);await expect.poll(()=>awake(page),{timeout:6000}).toEqual([true,false]);
});

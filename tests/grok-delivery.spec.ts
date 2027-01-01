import {expect,test} from '@playwright/test';
import {opened,calls,say} from './shell-fixture';
async function setup(page:any,screen:string){
 await page.addInitScript(()=>{(window as any).shotAccounts=[['g','Grok One','grok']];});
 await opened(page,{accounts:1});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(1);await expect.poll(()=>page.evaluate(()=>Object.keys((window as any).terms).length)).toBe(1);
 await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H'+screen);
 await page.locator('#talk-toggle').click();const id=(await calls(page,'start_terminal'))[0].id;
 await page.evaluate(id=>{(window as any).talk.messages=[{id:1,exchange:1,number:1,from:'Lead',to:'Grok One',text:'neutral task',at:1,state:'waiting',note:'',session:id,needsUser:true}];},id);
 return async()=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
}
test('resumed Grok accepts an empty double-border box with a status line below without any hook',async({page})=>{
 const written=await setup(page,'╔════════════╗\r\n║ >          ║\r\n╚════════════╝\r\n76% context');
 await expect.poll(written,{timeout:9000}).toContain('neutral task');
});
test('a resumed Grok with an unverified placeholder asks the user and never overwrites it',async({page})=>{
 const written=await setup(page,'╭────────────╮\r\n│ > Try a task │\r\n╰────────────╯\r\n76% context');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});
 expect(await written()).toBe('');await page.getByRole('button',{name:'Show',exact:true}).click();await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
});
test('a faint suggestion in a resumed Grok is accepted without a Stop hook',async({page})=>{
 const written=await setup(page,'│ > \x1b[2mTry a task\x1b[0m │\r\n╰────────────╯\r\n76% context');
 await expect.poll(written,{timeout:9000}).toContain('neutral task');
});
test('Grok text on a continuation line is never overwritten',async({page})=>{
 const written=await setup(page,'│ >           │\r\n│ unsent words │\r\n╰─────────────╯\r\n76% context');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});expect(await written()).toBe('');
});
test('Grok without safe paste explains why a Ready AI cannot receive a message',async({page})=>{
 const written=await setup(page,'\x1b[?2004l│ > │\r\n╰────╯');
 await expect(page.getByText(/A message waits for Grok One:.*safe multi-line paste/)).toBeVisible({timeout:9000});expect(await written()).toBe('');
});

test('a remembered Grok draft is protected until the user cancels it',async({page})=>{
 const written=await setup(page,'│ > │\r\n╰───╯');
 await page.locator('.xterm-helper-textarea').focus();await page.keyboard.type('draft');
 await say(page,0,'\x1b[2J\x1b[H│ > draft │\r\n╰─────────╯');
 await page.keyboard.press('Control+u');await say(page,0,'\x1b[2J\x1b[H│ > │\r\n╰───╯');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});expect(await written()).not.toContain('neutral task');
 await page.keyboard.press('Control+c');await expect.poll(written,{timeout:9000}).toContain('neutral task');
});

test('the recorded Grok border can contain model and mode labels',async({page})=>{
 const written=await setup(page,'┌──────────────────────────────────┐\r\n│ > \r\n└── Grok 4.7 (high) · always-approve ─┘\r\n76% context');
 await expect.poll(written,{timeout:9000}).toContain('neutral task');
});

test('plain suggestion text with a status footer remains protected even when Ready',async({page})=>{
 const written=await setup(page,'│ > \x1b[90mTry a task\x1b[0m │\r\n╰────────────╯\r\n76% context');
 await expect(page.locator('.pane-status')).toHaveText('Ready');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});expect(await written()).toBe('');
});

test('an ordinary first letter followed by faint text is not a proven Grok placeholder',async({page})=>{
 const written=await setup(page,'│ > x\x1b[2mrest\x1b[0m │\r\n╰────────────╯');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});expect(await written()).toBe('');
});

test('Show takes the user to the blocked Grok terminal even if its read-only chat is open',async({page})=>{
 const written=await setup(page,'│ > draft │\r\n╰─────────╯');
 await page.locator('.pane-view').click();await expect(page.locator('.terminal-pane')).toHaveAttribute('data-view','chat');
 await expect(page.getByText('A message waits for Grok One: its box is not empty')).toBeVisible({timeout:9000});
 await page.getByRole('button',{name:'Show',exact:true}).click();await expect(page.locator('.terminal-pane')).toHaveAttribute('data-view','terminal');expect(await written()).toBe('');
});

import {test,expect,type Page} from '@playwright/test';
import {calls,say,opened} from './shell-fixture';
import {place,prompt,type Note} from '../src/line-notes';
const BOX='\x1b[?2004h\x1b[2J\x1b[H'+'─'.repeat(40)+'\r\n❯ \r\n'+'─'.repeat(40)+'\r\n';
const note=(over:Partial<Note>={}):Note=>({id:'1',path:'a.ts',line:2,code:'b',words:'Wrong',...over});
const written=async(page:Page)=>(await calls(page,'terminal_write')).map((a:any)=>a.data).join('');
const review=async(page:Page,accounts=1)=>{await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(accounts);await page.keyboard.press('F7');await expect(page.locator('#review-stats')).toHaveText('+2−1');};
const write=async(page:Page,line:number,words:string)=>{await page.locator('.cm-lineNumbers .cm-gutterElement',{hasText:new RegExp(`^${line}$`)}).click();const area=page.locator('.line-note textarea');await expect(area).toBeFocused();await area.fill(words);await area.press('Enter');};

test('a note follows its line and says when the line is gone',()=>{
 const n=note();place([n],'a.ts',['b','x','y','b']);expect([n.line,n.gone]).toEqual([1,false]);
 place([n],'a.ts',['x','y','z','b']);expect(n.line).toBe(4);place([n],'a.ts',['x']);expect([n.line,n.gone]).toEqual([1,true]);
 const other=note({path:'b.ts',line:9});place([other],'a.ts',['x']);expect([other.line,other.gone]).toEqual([9,undefined]);
});
test('the prompt names file, line, code and words, and leaves out sent and empty notes',()=>{
 const text=prompt([note(),note({id:'2',words:' '}),note({id:'3',sent:'Codex',words:'old'}),note({id:'4',path:'c.ts',line:7,code:'  z()',words:'one\ntwo',gone:true})]);
 expect(text).toContain('these 2 notes');expect(text).toContain('1. a.ts, line 2\n   Code: b\n   Note: Wrong');expect(text).toContain('2. c.ts, line 7 (this line has changed since)\n   Code: z()\n   Note: one\n   two');expect(text).not.toContain('old');expect(prompt([])).toBe('');
});
test('a click on a line number takes a note, and one button sends it with Enter',async({page})=>{
 await review(page);await say(page,0,BOX);await expect(page.locator('#review-send')).toBeHidden();
 await write(page,2,'This should be 3');await expect(page.locator('.line-note p')).toHaveText('This should be 3');await expect(page.locator('#review-send')).toHaveText('Send 1 note');
 await page.locator('#review-send').click();await expect.poll(()=>written(page),{timeout:9000}).toMatch(/a\.ts, line 2[\s\S]*const b = 2;[\s\S]*This should be 3[\s\S]*\r$/);
 await expect(page.locator('.line-note')).toHaveAttribute('data-state','sent');await expect(page.locator('#review-send')).toBeHidden();
});
test('several AIs: the user chooses who gets the notes, and only that one gets them',async({page})=>{
 await review(page,2);await say(page,0,BOX);await say(page,1,BOX);await write(page,1,'Why 1?');await page.locator('#review-send').click();
 await page.getByRole('option',{name:/Claude Two/}).click();await expect.poll(()=>written(page),{timeout:9000}).toContain('Why 1?');
 const started=await calls(page,'start_terminal'),got=(await calls(page,'terminal_write')).filter((w:any)=>w.data.includes('Why 1?'));expect(got).toHaveLength(1);expect(got[0].id).toBe(started[1].id);
});
test('an AI that cannot take them loses nothing',async({page})=>{
 await review(page);await say(page,0,'\x1b[?2004h\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');await write(page,1,'Keep me');await page.locator('#review-send').click();
 await expect(page.locator('#notice')).toContainText('They stay here');expect(await written(page)).not.toContain('Keep me');await expect(page.locator('#review-send')).toHaveText('Send 1 note');
});
test('the button works without a line number, empty notes go, and words are only text',async({page})=>{
 await review(page);await page.locator('#review-note').click();await page.locator('.line-note textarea').press('Escape');await expect(page.locator('.line-note')).toHaveCount(0);
 await page.locator('#review-note').click();await page.locator('.line-note textarea').fill('<img src=x onerror=alert(1)>');await page.locator('.line-note').getByRole('button',{name:'Done'}).click();
 await expect(page.locator('.line-note p')).toHaveText('<img src=x onerror=alert(1)>');await expect(page.locator('.line-note img')).toHaveCount(0);
 await page.locator('.line-note').getByRole('button',{name:'Edit'}).click();await page.locator('.line-note').getByRole('button',{name:'Remove'}).click();await expect(page.locator('.line-note')).toHaveCount(0);await expect(page.locator('#review-send')).toBeHidden();
});
test('a note stays with its line while the AI changes the file, and with the project',async({page})=>{
 await review(page);await write(page,2,'Stay here');expect(await page.evaluate(()=>localStorage.getItem('ax.line-notes.v1'))).toContain('Stay here');
 await page.evaluate(()=>{(window as any).disk['a.ts']='const z = 0;\nconst a = 1;\nconst b = 2;\n';});await page.locator('.editor-tab.active [role=tab]').click();
 await expect(page.locator('.cm-content')).toContainText('const z = 0;');await expect(page.locator('.line-note')).toHaveCount(1);
 expect(await page.locator('.line-note').evaluate(e=>e.parentElement!.previousElementSibling?.textContent)).toBe('const b = 2;');await expect(page.locator('.line-note-label')).toHaveText('Your note');
});
test('line numbers stay beside their code, and the box fits a narrow window in the font of TX',async({page})=>{
 await page.setViewportSize({width:560,height:760});await opened(page);await page.keyboard.press('F7');await expect(page.locator('#review-stats')).toHaveText('+2−1');await write(page,1,'A note with several words that is long enough to need more than one line here');
 const top=(l:any)=>l.evaluate((e:Element)=>e.getBoundingClientRect().top);
 await expect.poll(async()=>Math.abs(await top(page.locator('.cm-lineNumbers .cm-gutterElement',{hasText:/^2$/}))-await top(page.locator('.cm-line',{hasText:'const b = 2;'})))).toBeLessThanOrEqual(1);
 const fit=await page.locator('.line-note').evaluate(e=>({right:e.getBoundingClientRect().right,edge:document.querySelector('.cm-scroller')!.getBoundingClientRect().right,font:getComputedStyle(e).fontFamily,body:getComputedStyle(document.body).fontFamily}));
 expect(fit.right).toBeLessThanOrEqual(fit.edge);expect(fit.font).toBe(fit.body);
});

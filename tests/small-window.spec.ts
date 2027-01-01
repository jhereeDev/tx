import {expect,test,type Page} from '@playwright/test';
import {opened} from './shell-fixture';
/** Faults seen in the real window on Windows, at the smallest size that TX allows and at 150 %. */
const command=async(page:Page,name:string)=>{await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill(name);await page.keyboard.press('Enter');};
const started=async(page:Page,accounts=3)=>{await opened(page,{accounts});await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');};
for(const size of [{width:900,height:640},{width:920,height:587}])test(`windows keep their buttons in sight and scroll in one place at ${size.width}x${size.height}`,async({page})=>{
 test.setTimeout(90000);await page.setViewportSize(size);await started(page);const bad:string[]=[];
 const bar=await page.evaluate(()=>{const y=(s:string)=>document.querySelector(s)!.getBoundingClientRect();return Math.abs(y('.window-controls').top-y('.topbar').top);});if(bar>6)bad.push(`window buttons on a second line (${bar}px)`);
 for(const name of ['Scheduled tasks','AI usage and limits','Challenge this change','Rules and tools for all AIs','Files two AIs want','One task, several AIs','Separate copies','Plan: one AI','Ask several AIs','Your machines','Team board and inbox','Search everything','Local AI','Settings']){
  await command(page,name);const d=page.locator('dialog[open]').last();await expect(d,name).toBeVisible();await page.waitForTimeout(400);
  bad.push(...await d.evaluate((e,name)=>{const out:string[]=[],box=e.getBoundingClientRect(),close=[...e.querySelectorAll('button')].filter(b=>/^(Close|Cancel)$/.test(b.textContent!.trim())&&b.checkVisibility()).at(-1),r=close?.getBoundingClientRect();
   if(!r||r.bottom>Math.min(innerHeight,box.bottom)||r.top<box.top)out.push(`${name}: Close is out of sight`);
   const rolls=(x:Element)=>x.scrollHeight>x.clientHeight+2&&/auto|scroll/.test(getComputedStyle(x).overflowY)&&x.clientHeight>0&&!x.matches('textarea,pre');
   for(const x of [e,...e.querySelectorAll('*')])if(rolls(x))for(let p=x.parentElement;p&&e.contains(p);p=p.parentElement)if(rolls(p))out.push(`${name}: ${x.className||x.tagName} scrolls inside ${p.className||p.id}`);
   for(const c of e.querySelectorAll<HTMLInputElement>('label input[type=checkbox]')){const l=c.closest('label')!,t=document.createRange();if(!c.checkVisibility())continue;t.selectNodeContents(l);const a=c.getBoundingClientRect(),words=[...t.getClientRects()].filter(q=>q.width>4&&q.left>=a.right-1);if(!words.some(q=>q.top<a.bottom&&q.bottom>a.top))out.push(`${name}: a tick box stands above its text`);}
   return[...new Set(out)];},name));
  if(name.startsWith('Challenge')&&await d.locator('#challenge-start').count()){const b=(await d.locator('#challenge-start').boundingBox())!,f=(await d.locator('.ax-dialog-actions').boundingBox())!;if(b.y+b.height>f.y)bad.push('Challenge: the main button is out of sight');}
  for(let i=0;i<2&&await page.locator('dialog[open]').count();i++)await page.keyboard.press('Escape');
 }
 expect(bad).toEqual([]);
});
test('a file or a change that is opened is shown, also when Accounts stood there',async({page})=>{
 await opened(page,{accounts:2});for(const again of [0,1]){await page.locator('#agents-open').click();await expect(page.locator('.agents-host')).toBeVisible();await page.locator('.tree-name',{hasText:'a.ts'}).first().click();await expect(page.locator('.agents-host'),`time ${again+1}`).toBeHidden();await expect(page.locator('#agents-open')).toHaveAttribute('aria-pressed','false');await expect(page.locator('.cm-editor').first()).toBeVisible();}
});
test('messages do not cover the message box of an AI',async({page})=>{
 await page.setViewportSize({width:1380,height:880});await started(page);
 const over=await page.evaluate(()=>{const t=document.createElement('div');t.className='toast';t.textContent='Codex is signed in. This is a message of the usual length.';document.getElementById('toasts')!.append(t);const a=t.getBoundingClientRect(),hit=[...document.querySelectorAll('.ai-foot,.agents-host-close,.window-controls')].filter(e=>e.checkVisibility()).filter(e=>{const b=e.getBoundingClientRect();return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;}).map(e=>e.className);t.remove();return hit;});
 expect(over).toEqual([]);
});
test('time and repeat of a scheduled task stand on one line',async({page})=>{
 await opened(page,{accounts:2});await command(page,'Scheduled tasks');await expect(page.locator('.plan-when')).toBeVisible();
 const tops=await page.locator('.plan-when>label').evaluateAll(l=>l.filter(e=>e.checkVisibility()).map(e=>[e.getBoundingClientRect().top,e.querySelector('input,select')!.getBoundingClientRect().height]));expect(Math.abs(tops[0][0]-tops[1][0])).toBeLessThan(2);expect(Math.abs(tops[0][1]-tops[1][1])).toBeLessThan(2);
});

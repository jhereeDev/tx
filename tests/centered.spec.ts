import {expect,test,type Page} from '@playwright/test';
import {boot,opened} from './shell-fixture';
/** The words of a button stand in its middle. A fixed height with left-over padding pushes them down. */
const off=(page:Page)=>page.evaluate(()=>{
 const out:string[]=[],modal=[...document.querySelectorAll('dialog[open]')].at(-1),scope:ParentNode=modal??document;
 for(const b of scope.querySelectorAll<HTMLElement>('button,summary,[role=tab]')){
  if(!b.checkVisibility({opacityProperty:true,visibilityProperty:true})||b.closest('.xterm,.cm-editor,.sr-only'))continue;
  const r=b.getBoundingClientRect();if(r.height<16||r.height>44||r.width<8)continue;
  const walk=document.createTreeWalker(b,NodeFilter.SHOW_TEXT);let top=Infinity,bottom=-Infinity,tall=0;
  for(let n=walk.nextNode();n;n=walk.nextNode()){if(!n.textContent!.trim()||!n.parentElement!.checkVisibility()||n.parentElement!.closest('.sr-only'))continue;const range=document.createRange();range.selectNodeContents(n);for(const q of range.getClientRects()){if(q.width<2)continue;top=Math.min(top,q.top);bottom=Math.max(bottom,q.bottom);tall=Math.max(tall,q.height);}}
  // Two lines of text have their own layout.
  if(!tall||bottom-top>tall*1.5)continue;const d=(top+bottom)/2-(r.top+r.bottom)/2;
  if(Math.abs(d)>1.6)out.push(`${b.id||b.className||b.tagName} "${b.textContent!.trim().slice(0,24)}" ${d.toFixed(1)}px`);
 }
 return[...new Set(out)];
});
test('the words of every button stand in its middle',async({page})=>{
 test.setTimeout(60000);await page.setViewportSize({width:1440,height:900});const bad:string[]=[],look=async(name:string)=>{await page.waitForTimeout(250);bad.push(...(await off(page)).map(x=>name+': '+x));};
 await boot(page,{accounts:2,recent:['C:\\code\\shop']} as any);await look('start');
 await opened(page,{accounts:3});await look('project');await page.locator('#agents-open').click();await look('agents');await page.locator('#agents-open').click();
 await page.keyboard.press('F10');await expect(page.locator('.pane-status').last()).toHaveText('Ready');await look('terminals');await page.locator('.pane-view').first().click();await look('chat');
 await page.locator('#profile-menu').click();await look('menu');await page.keyboard.press('Escape');await page.locator('#settings-open').click();await look('settings');await page.keyboard.press('Escape');
 for(const name of ['Watch all','Team','Files two AIs want','Search everything','AI usage','Undo a prompt','Challenge']){await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill(name);await page.keyboard.press('Enter');await look(name);for(let i=0;i<2&&await page.locator('dialog[open]').count();i++)await page.keyboard.press('Escape');}
 expect(bad).toEqual([]);
});

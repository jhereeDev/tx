import {expect,test,type Page} from '@playwright/test';
import {opened} from './shell-fixture';
// The smallest window TX allows, a laptop and an ultrawide screen.
const sizes=[[900,640],[1280,720],[3440,1440]];
/** Nothing may be cut off, lie over something else, or need scrolling where there is enough room. */
async function look(page:Page,name:string){
 await page.waitForTimeout(350);
 const bad=await page.evaluate(()=>{
  const W=innerWidth,H=innerHeight,out:string[]=[],say=(e:Element)=>(e.id?'#'+e.id:e.tagName.toLowerCase()+'.'+String((e as HTMLElement).className?.baseVal??e.className).split(' ')[0])+' "'+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,28)+'"';
  for(const g of document.querySelectorAll('#terminal,#sidebar,.topbar,.statusbar,.terminal-toolbar'))if(g.scrollWidth>g.clientWidth+2||g.id==='terminal'&&g.scrollHeight>g.clientHeight+2)out.push('has to scroll: '+(g.id||g.className)+' '+g.scrollWidth+'x'+g.scrollHeight+' in '+g.clientWidth+'x'+g.clientHeight);
  if(document.documentElement.scrollWidth>W+1)out.push('page wider than window: '+document.documentElement.scrollWidth);
  const modal=[...document.querySelectorAll('dialog[open]')].at(-1),scope:ParentNode=modal??document;
  const seen=(e:Element)=>(e as any).checkVisibility({opacityProperty:true,visibilityProperty:true})&&e.getBoundingClientRect().width>1&&e.getBoundingClientRect().height>1;
  const scrolls=(e:Element|null):boolean=>{for(let p=e?.parentElement;p;p=p.parentElement){const s=getComputedStyle(p);if(/auto|scroll/.test(s.overflowY+s.overflowX))return true;}return false;};
  const parts=[...scope.querySelectorAll('button,input,select,textarea,summary,[role=menuitem],h1,h2,.pane-label,.pane-status,.ai-row strong,.ai-row small')].filter(e=>seen(e)&&!e.closest('.xterm,.cm-editor'));
  for(const e of parts){const r=e.getBoundingClientRect();
   if(!scrolls(e)&&(r.left<-1||r.top<-1||r.right>W+1||r.bottom>H+1))out.push('outside window: '+say(e));
   for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const s=getComputedStyle(p);if(/auto|scroll/.test(s.overflowX+s.overflowY))break;if(/hidden|clip/.test(s.overflowX)){const q=p.getBoundingClientRect();if(r.right>q.right+2||r.left<q.left-2||r.bottom>q.bottom+2){out.push('cut off by '+say(p).slice(0,30)+': '+say(e));break;}}}
   const s=getComputedStyle(e);if((e as HTMLElement).scrollWidth>(e as HTMLElement).clientWidth+3&&s.textOverflow!=='ellipsis'&&/hidden|clip/.test(s.overflowX)&&!/INPUT|SELECT|TEXTAREA/.test(e.tagName))out.push('text cut without dots: '+say(e));}
  const press=parts.filter(e=>/BUTTON|INPUT|SELECT|SUMMARY/.test(e.tagName)&&!scrolls(e));
  for(let i=0;i<press.length;i++)for(let j=i+1;j<press.length;j++){const a=press[i],b=press[j];if(a.contains(b)||b.contains(a))continue;const x=a.getBoundingClientRect(),y=b.getBoundingClientRect(),w=Math.min(x.right,y.right)-Math.max(x.left,y.left),h=Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top);if(w>3&&h>3&&!a.closest('.ax-menu')&&!b.closest('.ax-menu'))out.push('overlap: '+say(a)+' and '+say(b));}
  for(const p of document.querySelectorAll('.terminal-pane')){const r=p.getBoundingClientRect();if(seen(p)&&(r.width<150||r.height<70))out.push(`small terminal ${Math.round(r.width)}x${Math.round(r.height)}`);}
  return [...new Set(out)].slice(0,14);
 });
 expect(bad,name).toEqual([]);
}
for(const [width,height] of sizes)for(const n of [4])test(`everything fits at ${width} x ${height}`,async({page})=>{
 test.setTimeout(55000);const at=`${width}x${height}-${n}`;await page.setViewportSize({width,height});await opened(page,{accounts:n});
 if(n===4)await look(page,at+'-start');
 await page.keyboard.press('F10');await page.waitForTimeout(1400);await look(page,at+'-ais');
 await page.locator('#profile-menu').click();await look(page,at+'-menu');await page.keyboard.press('Escape');
 await page.keyboard.press('Control+Shift+P');await look(page,at+'-commands');await page.keyboard.press('Escape');
 await page.locator('#settings-open').click();await look(page,at+'-settings');await page.keyboard.press('Escape');
 await page.locator('.tree-name',{hasText:'a.ts'}).first().click({timeout:3000}).catch(()=>{});await look(page,at+'-file');
 for(const side of ['right','left','bottom']){await page.keyboard.press('Control+Shift+P');await page.keyboard.type(`Move the terminal panel to the ${side}`);await page.keyboard.press('Enter');await look(page,at+'-panel-'+side);}
 await page.keyboard.press('Control+Shift+P');await page.keyboard.type('Move the files to the');await page.keyboard.press('Enter');await look(page,at+'-files-right');
 // Smaller while it is open, and back again.
 await page.setViewportSize({width:900,height:640});await look(page,at+'-then-small');await page.setViewportSize({width,height});await look(page,at+'-and-back');
});

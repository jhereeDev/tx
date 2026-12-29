import {test,expect,type Page} from '@playwright/test';
import {opened} from './shell-fixture';

/** The busiest bar: a long account name, messages on and the terminals beside the editor. */
async function busy(page:Page,name:string){
 await opened(page);await page.keyboard.press('F10');await expect(page.locator('.terminal-pane')).toHaveCount(4);
 await page.locator('#talk-toggle').click();await expect(page.locator('#talk-toggle')).toHaveText('AIs can talk: on');
 await page.evaluate(name=>{document.getElementById('talk-log')!.hidden=false;const select=document.getElementById('profile') as HTMLSelectElement;select.selectedOptions[0].textContent=name;select.dispatchEvent(new Event('change'));},name);
 await page.locator('.terminal-toolbar').click({button:'right',position:{x:3,y:3}});await page.locator('[data-command="terminal-position"]').click();await page.locator('[data-command="panel-right"]').click();
}
const bar=(page:Page)=>page.evaluate(()=>{const b=document.querySelector('.terminal-actions')!,p=document.getElementById('terminal-panel')!.getBoundingClientRect();
 return {panel:p.width,items:[...b.querySelectorAll(':scope>button')].map(e=>({id:e.id,box:e.getBoundingClientRect()})).filter(x=>x.box.width>1).map(x=>({id:x.id,height:x.box.height,middle:Math.round(x.box.y+x.box.height/2),inside:x.box.x>=p.x&&x.box.right<=p.right}))};});

for(const width of [1000,1380])test(`beside the editor the terminal buttons stay on one line at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:880});await busy(page,'Claude for the long client project');
 // Other computers have wider fonts.
 await page.addStyleTag({content:'.terminal-actions button{letter-spacing:.6px}'});const seen=await bar(page);
 expect(seen.items.length).toBeGreaterThan(7);for(const b of seen.items)expect(b,b.id).toMatchObject({inside:true});
 expect(Math.max(...seen.items.map(b=>b.height))).toBeLessThanOrEqual(28);const middles=seen.items.map(b=>b.middle);expect(Math.max(...middles)-Math.min(...middles)).toBeLessThanOrEqual(2);
 // Without their words the buttons still say what they are.
 await expect(page.locator('.terminal-actions').getByRole('button',{name:'Challenge',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Switch AI',exact:true})).toBeVisible();
});
test('in a very narrow panel whole buttons move down, none breaks or is cut off',async({page})=>{
 await busy(page,'Claude');const line=(await page.locator('#terminal-resize').boundingBox())!;await page.mouse.move(line.x+line.width/2,line.y+300);await page.mouse.down();await page.mouse.move(1130,line.y+300,{steps:5});await page.mouse.up();
 const seen=await bar(page);expect(seen.panel).toBeLessThan(300);for(const b of seen.items){expect(b,b.id).toMatchObject({inside:true});expect(b.height,b.id).toBeLessThanOrEqual(28);}
});

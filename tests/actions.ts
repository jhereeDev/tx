import type {Page} from '@playwright/test';
export async function action(page:Page,id:string){
 const target=page.locator('#'+id);
 const summary=await target.evaluate(el=>{const menu=el.closest('details');return menu&&!menu.open?menu.querySelector('summary')?.id:null;});
 if(summary)await page.locator('#'+summary).click();
 await target.click();
}

const chosen=new WeakMap<Page,string>();
/** Which profile the next `start` opens. */
export async function selectProfile(page:Page,id:string){chosen.set(page,id);}
export async function start(page:Page){
 const id=chosen.get(page),label=await page.locator('#profile option').evaluateAll((options,id)=>(options.find(o=>(o as HTMLOptionElement).value===id)??options[0])?.textContent,id);
 await page.locator('#profile-menu').click();const item=page.locator('.ax-menu:visible').getByRole('menuitem',{name:label??id,exact:true});if(!await item.count())await page.getByRole('menuitem',{name:'More AI profiles'}).click();await item.first().click();
}
/** What an account offers beside "Open terminal". */
export async function account(page:Page,name:string,item:string){await page.getByRole('button',{name:`More for ${name}`,exact:true}).click();await page.locator('.ax-menu:visible').getByRole('menuitem',{name:item,exact:true}).click();}

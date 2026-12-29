import {expect,test} from '@playwright/test';
import {opened} from './shell-fixture';
test('Settings names the version and the commit it was built from',async({page})=>{
 await page.addInitScript(()=>{const w=window as any;let inner:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>inner,set:value=>{const invoke=value.invoke.bind(value);value.invoke=(c:string,a:any)=>c==='build_label'?Promise.resolve('TX 9.9.9 · 7eb949e'):invoke(c,a);inner=value;}});});
 await opened(page,{accounts:1});await page.locator('#settings-open').click();await expect(page.locator('#settings-build')).toHaveText('TX 9.9.9 · 7eb949e');
});

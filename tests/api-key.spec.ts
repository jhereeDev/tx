import {expect,test,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
async function form(page:Page,answer:string[]|string){
 await page.addInitScript(answer=>{const w=window as any;let real:any;Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>real,set:v=>{const old=v.invoke.bind(v);v.invoke=async(c:string,a:any)=>{if(c==='agent_models'){w.calls.push({c,a});if(typeof answer==='string')throw Error(answer);return answer;}return old(c,a);};real=v;}});},answer);
 await opened(page,{accounts:1});await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill('Add an AI account');await page.keyboard.press('Enter');await page.locator('.account-form').getByText('API key',{exact:true}).first().click();}
test('an AI is added by API key: service, key, a model from its list',async({page})=>{
 await form(page,['deep/one','quick/two']);const f=page.locator('.account-form');await expect(f).toContainText('TX sends it only to https://openrouter.ai/api/v1');await expect(f.getByLabel('API endpoint')).toBeHidden();
 await f.getByLabel('API key',{exact:true}).last().fill('sk-secret');await page.locator('#account-models').click();await expect(page.locator('#account-models')).toContainText('2 models');expect((await calls(page,'agent_models'))[0]).toMatchObject({secret:'sk-secret',account:{provider:'openai-compatible',endpoint:'https://openrouter.ai/api/v1'}});
 await f.getByLabel('Model').fill('deep/one');await page.locator('#agents-account-save').click();await expect.poll(async()=>(await calls(page,'agent_secret_put')).length).toBe(1);
 const saved=(await calls(page,'agent_accounts_save')).at(-1).account;expect(saved).toMatchObject({name:'OpenRouter',provider:'openai-compatible',model:'deep/one',authMode:'api-key',endpoint:'https://openrouter.ai/api/v1'});expect(JSON.stringify(saved)).not.toContain('sk-secret');
 expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('sk-secret');
});
test('another service needs its address, and a refused key is explained',async({page})=>{
 await form(page,'The service does not accept this key.');const f=page.locator('.account-form');await f.getByLabel('Service').selectOption('other');await expect(f.getByLabel('API endpoint')).toBeVisible();await f.getByLabel('Service').selectOption('google');await expect(f).toContainText('generativelanguage.googleapis.com');
 await f.getByLabel('API key',{exact:true}).last().fill('bad');await page.locator('#account-models').click();await expect(page.getByRole('alert').filter({hasText:'does not accept this key'})).toBeVisible();await f.getByText('Codex',{exact:true}).click();await expect(f.getByLabel('Service')).toBeHidden();
});
test('a typed key is forgotten when the address changes',async({page})=>{
 await form(page,['a']);const f=page.locator('.account-form'),key=f.getByLabel('API key',{exact:true}).last();await key.fill('sk-one');await f.getByLabel('Service').selectOption('google');await expect(key).toHaveValue('');
 await f.getByLabel('Service').selectOption('other');await f.getByLabel('API endpoint').fill('https://one.example/v1');await key.fill('sk-two');await f.getByLabel('API endpoint').fill('https://two.example/v1');await expect(key).toHaveValue('');expect(JSON.stringify(await calls(page,'agent_models'))).not.toContain('sk-');
});

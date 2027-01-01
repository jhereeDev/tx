import {test,expect} from '@playwright/test';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
const code=stripTypeScriptTypes(readFileSync('src/display-recovery.ts','utf8'));
test.beforeEach(async({page})=>{await page.route('**/display-recovery-test.js',route=>route.fulfill({contentType:'text/javascript',body:code}));});
test('one quiet display recovery notice after confirmed AI reopening',async({page})=>{
 await page.goto('/');
 await page.evaluate(async()=>{
  const {displayRecoveryNotice}=await import('/display-recovery-test.js');
  const message=document.createElement('p');message.setAttribute('role','status');message.id='display-recovery-test';document.body.append(message);
  const notice=displayRecoveryNotice(text=>{message.textContent+=(message.textContent?' | ':'')+text;});
  notice.arm(true);notice.finish(2);notice.finish(2);
 });
 await expect(page.locator('#display-recovery-test')).toHaveText('TX restarted because its display stopped. Your AIs were reopened.');
});
test('no restart notice on ordinary startup; no false reopening claim',async({page})=>{
 await page.goto('/');
 const messages=await page.evaluate(async()=>{const {displayRecoveryNotice}=await import('/display-recovery-test.js');const messages:string[]=[];const notice=displayRecoveryNotice(text=>messages.push(text));notice.arm(false);notice.finish(2);notice.arm(true);notice.finish(1,true);return messages;});
 expect(messages).toEqual(['TX restarted because its display stopped.']);
});

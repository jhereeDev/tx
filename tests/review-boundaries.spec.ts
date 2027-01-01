import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
const security=()=>readFileSync(new URL('../SECURITY.md',import.meta.url),'utf8');
test('Challenge documents concurrent-writer and expectation limits',()=>{
 expect(security()).toContain('The copy and its parent folders must not be changed by another process while Challenge uses them.');
 expect(security()).toContain('A failing test does not prove that its expected behavior is correct.');
});
test('shared configuration documents local-account authority and secret-filter limits',()=>{
 expect(security()).toContain('Another program running as you can change the saved rules or connections');
 expect(security()).toContain('TX cannot recognize every key or password.');
});

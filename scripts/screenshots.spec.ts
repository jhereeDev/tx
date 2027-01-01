import {expect,test,type Page} from '@playwright/test';
import {boot,say} from '../tests/shell-fixture';
import {mkdirSync} from 'node:fs';

const OUT='docs/images';
const BOX='\x1b[?2004h\x1b[2J\x1b[H❯ ';
const WORK='\x1b[2J\x1b[H';
const CART_OLD=`import {tax} from './tax';
export function total(items: {price: number}[], discount = 0) {
  const sum = items.reduce((all, item) => all + item.price, 0);
  return sum - discount + tax(sum);
}
export function apply(code: string) {
  return code === 'SAVE10';
}
`;
const CART_NEW=`import {tax} from './tax';
export function total(items: {price: number}[], discount = 0) {
  const sum = items.reduce((all, item) => all + item.price, 0);
  return Math.max(0, sum + tax(sum) - discount);
}
export function apply(code: string) {
  return code === 'SAVE10';
}
`;
const CHECKOUT_OLD=`export function pay(total: number) {
  return {ok:true,total};
}
`;
const CHECKOUT_NEW=`export function pay(total: number) {
  if (total <= 0) throw Error('Nothing to pay');
  return {ok:true,total};
}
`;
const TEST_OLD=`import {test, expect} from 'vitest';
import {apply} from './cart';

test('SAVE10 is accepted', () => {
  expect(apply('SAVE10')).toBe(true);
});
`;
const TEST=`import {test, expect} from 'vitest';
import {apply} from './cart';

test('one coupon per customer', () => {
  expect(apply('SAVE10')).toBe(true);
  expect(() => apply('SAVE10')).toThrow('already used');
});
`;
const FILES={
 'cart.ts':CART_NEW,
 'checkout.ts':CHECKOUT_NEW,
 'tax.ts':`export function tax(sum: number) {\n  return Math.round(sum * 0.12);\n}\n`,
 'README.md':'# Shop\n\nA small cart with tax, checkout and one coupon per customer.\n',
 'coupon.test.ts':TEST,
};
const HEAD={
 ...FILES,
 'cart.ts':CART_OLD,
 'checkout.ts':CHECKOUT_OLD,
 'README.md':'# Shop\n\nA small cart.\n',
 'coupon.test.ts':TEST_OLD,
};

const CLAUDE_WORK=WORK+[
 'The total took the discount off first, so SAVE10',
 'on a small cart went below zero.',
 'Tax now comes first, then the discount.',
 'The total stays at zero or more.',
 'checkout.ts refuses a total of zero.',
 'The coupon test still fails: SAVE10 works twice.',
 '✢ Working…',
].join('\r\n')+'\r\n';
const CODEX_REVIEW='\x1b[2J\x1b[H'+[
 'Review of the cart change',
 '- tax is applied before the discount',
 '- the total stays at zero or more',
 '- checkout refuses a total of zero',
 '- one coupon test still fails',
 '',
 'cart.ts: the new total matches the shop rule.',
 'checkout.ts: a total of zero is refused.',
 '',
 'Verdict: send the coupon test back.',
 '',
 '❯ ',
].join('\r\n');
const GROK_README='\x1b[2J\x1b[H'+[
 'README now says how tax, checkout and the coupon work.',
 '',
 'README.md  +1 -1',
 'The shop notes match the cart change.',
 '',
 'Next: describe the coupon rule after the test passes.',
 'The cart, tax and checkout notes are in place.',
 'A customer still needs one coupon per order.',
 '',
 '❯ ',
].join('\r\n');
const CLAUDE_READY='\x1b[2J\x1b[H'+[
 'Fixed the cart total.',
 'Tax is added first, then the discount.',
 'A large coupon can no longer make a negative total.',
 '',
 'cart.ts     +1 -1',
 'checkout.ts +1 -0',
 'tax.ts      unchanged',
 '',
 'The coupon test still fails: SAVE10 can be used twice.',
 '',
 '❯ ',
].join('\r\n');

async function shop(page:Page, accounts=3){
 await page.addInitScript(({FILES,HEAD})=>{
  const w=window as any;
  w.shotAccounts=[['c1','Claude','claude'],['x1','Codex','codex'],['g1','Grok','grok']];
  w.shotDisk=structuredClone(FILES);
  w.shotHead=structuredClone(HEAD);
 },{FILES,HEAD});
 await boot(page,{accounts});
 await page.evaluate(()=>{(window as any).pick='C:\\shop';});
 await page.locator('#welcome-open').click();
 await expect(page.locator('#workspace-name')).toContainText('shop');
 await expect(page.locator('#workspace-name')).toContainText('C:\\shop');
}

async function launch(page:Page){
 await page.keyboard.press('F10');
 await expect(page.locator('.terminal-pane')).toHaveCount(3);
 await expect(page.locator('.pane-status')).toHaveText(['Ready','Ready','Ready']);
}

async function fillPanes(page:Page){
 await say(page,0,CLAUDE_WORK);
 await say(page,1,CODEX_REVIEW);
 await say(page,2,GROK_README);
 await expect(page.locator('.pane-status')).toHaveText(['Working','Ready','Ready']);
}

async function shot(page:Page,name:string){
 mkdirSync(OUT,{recursive:true});
 await page.screenshot({path:`${OUT}/${name}.png`,animations:'disabled'});
}

async function chatReady(page:Page){
 await page.evaluate(()=>{
  const w=window as any,i=w.__TAURI_INTERNALS__,old=i.invoke.bind(i);
  w.chat={rev:'r1',more:false,messages:[
   {key:'u1',who:'you',text:'Tax comes first, then the discount, and the total must not go below zero.'},
   {key:'s1',who:'steps',text:'',steps:[
    {kind:'command',label:'npm test',detail:'1 failed: coupon can be used twice',state:'failed'},
    {kind:'edit',label:'cart.ts',state:'done',file:'cart.ts',added:1,removed:1},
    {kind:'edit',label:'checkout.ts',state:'done',file:'checkout.ts',added:1,removed:0},
   ]},
   {key:'a1',who:'ai',text:'The total took the discount off first, so a large coupon made the total negative. Tax now comes first, then the discount, and the total stays at zero or more. The coupon test still fails because SAVE10 can be used twice.'},
   {key:'u2',who:'you',text:'Leave the failing coupon test in place until SAVE10 is refused the second time.'},
   {key:'a2',who:'ai',text:'The coupon test stays as it is. SAVE10 still works twice, and that is the fault Challenge is showing.'},
  ]};
  i.invoke=async(c:string,a:any)=>{
   if(c==='terminal_conversation'){
    w.calls.push({c,a});
    const x=w.chat;
    return a.seen===x.rev?{rev:x.rev,more:x.more,messages:[]}:structuredClone(x);
   }
   return old(c,a);
  };
 });
}

async function gitRepo(page:Page){
 await page.evaluate(()=>{
  const w=window as any;
  w.g={head:'a'.repeat(40),branch:'main',unborn:false,detached:false,upstream:'origin/main',ahead:1,behind:0,operation:null,files:[
   {path:'cart.ts',index:' ',worktree:'M',conflict:false},
   {path:'checkout.ts',index:'M',worktree:' ',conflict:false},
   {path:'README.md',index:' ',worktree:'M',conflict:false},
   {path:'coupon.test.ts',index:' ',worktree:'M',conflict:false},
  ]};
  w.gitControl=async(q:any)=>{
   const s=w.g;
   switch(q.action){
    case'status':return structuredClone({...s,activeAis:[]});
    case'remotes':return{remotes:[{name:'origin',host:'example.invalid',fetchAddress:'https://example.invalid/shop.git',pushAddress:'https://example.invalid/shop.git'}]};
    case'conflicts':return{files:[],operation:null,oursMeaning:'Your current branch',theirsMeaning:'The incoming change'};
    case'log':return{commits:[
     {oid:'a'.repeat(40),parents:['b'.repeat(40)],subject:'Keep the cart total from going below zero',author:'Mira',at:1798734000,refs:['HEAD -> main']},
     {oid:'b'.repeat(40),parents:[],subject:'Add tax to the cart',author:'Mira',at:1798647600,refs:[]},
    ],cursor:null,limited:false};
    case'show':return{oid:q.commit,parents:[],subject:'Keep the cart total from going below zero',changes:[{path:'cart.ts',status:'M'}],patch:'@@ -2,4 +2,4 @@\n export function total(items: {price: number}[], discount = 0) {\n   const sum = items.reduce((all, item) => all + item.price, 0);\n-  return sum - discount + tax(sum);\n+  return Math.max(0, sum + tax(sum) - discount);\n }\n',truncated:false};
    case'branches':return{branches:[{name:'main',oid:'a',current:true,remote:false,upstream:'origin/main'},{name:'coupon',oid:'b',current:false,remote:false,upstream:null}]};
    case'stashes':return{stashes:[]};
    case'tags':return{tags:[{name:'v1.0',oid:'a'}]};
    case'recoveries':return{checkpoints:[]};
    default:throw Error('Unknown Git query.');
   }
  };
 });
}

test.describe('readme shots',()=>{
 test.use({viewport:{width:1280,height:800},deviceScaleFactor:2.5});

 test('terminals',async({page})=>{
  await shop(page);await launch(page);
  await fillPanes(page);
  await expect(page.locator('.terminal-pane').nth(0)).toContainText('The total took the discount off first');
  await expect(page.locator('.terminal-pane').nth(0)).toContainText('Working…');
  await expect(page.locator('.terminal-pane').nth(0)).not.toContainText('esc to interrupt');
  await expect(page.locator('.terminal-pane').nth(1)).toContainText('tax is applied before the discount');
  await expect(page.locator('.terminal-pane').nth(2)).toContainText('README.md');
  await expect(page.locator('.terminal-pane').nth(2)).not.toContainText('src/');
  await shot(page,'terminals');
 });

 test('hero',async({page})=>{
  await shop(page);await launch(page);
  await page.getByRole('treeitem',{name:'cart.ts'}).click();
  await expect(page.locator('#source-title')).toContainText('cart.ts');
  await fillPanes(page);
  await expect(page.locator('.cm-content')).toContainText('Math.max(0, sum + tax(sum) - discount)');
  await expect(page.locator('.cm-content')).toContainText('SAVE10');
  await expect(page.locator('.terminal-pane').nth(0)).toContainText('Working…');
  await shot(page,'hero');
 });

 test('chat',async({page})=>{
  await shop(page);await launch(page);
  await chatReady(page);
  await say(page,0,BOX);
  await say(page,1,CODEX_REVIEW);
  await say(page,2,GROK_README);
  await page.locator('.pane-view').first().click();
  await expect(page.locator('.ai-chat').first()).toBeVisible();
  await page.locator('.terminal-pane').first().getByRole('button',{name:'Expand',exact:true}).click();
  await expect(page.locator('.ai-chat').first()).toContainText('Tax comes first, then the discount');
  await expect(page.locator('.ai-chat').first()).not.toContainText('Tax should still apply after the discount');
  await page.locator('.ai-chat .ai-steps > summary').click();
  await expect(page.locator('.ai-chat').first()).toContainText('coupon can be used twice');
  await expect(page.locator('.ai-chat').first()).toContainText('SAVE10 can be used twice');
  await expect(page.locator('.ai-chat').first()).toContainText('Leave the failing coupon test');
  await shot(page,'chat');
 });
});

test('plan',async({page})=>{
 await shop(page);await launch(page);
 await fillPanes(page);
 const ids=await page.evaluate(()=>(window as any).calls.filter((x:any)=>x.c==='start_terminal').map((x:any)=>x.a.id));
 await page.evaluate((ids:number[])=>{
  const w=window as any,now=Math.floor(Date.now()/1000);
  const blank={detail:'Keep the change small and run the shop tests.',files:['cart.ts'],check:'npm test',who:'A',reviewer:'B',state:'todo',since:now,sent:'no',tries:0,back:'',result:null,verdict:null};
  w.plan={goal:'Correct the cart total and keep checkout from taking a refused payment',stage:'running',rev:1,lead:0,asked:'yes',sends:3,most:16,active:3,crew:[
   {key:'A',session:ids[0],name:'Claude',provider:'claude',open:true},
   {key:'B',session:ids[1],name:'Codex',provider:'codex',open:true},
   {key:'C',session:ids[2],name:'Grok',provider:'grok',open:true},
  ],steps:[
   {...blank,n:1,title:'Failing discount test',state:'done',who:'A',reviewer:'B',result:{summary:'Added a test that a large discount cannot make a negative total.',checks:'npm test: 1 failed, as expected',at:now,nothing:false},verdict:{ok:true,findings:'The test fails on the old total.',name:'Codex',current:true}},
   {...blank,n:2,title:'Discount after tax',state:'working',who:'A',reviewer:'B',sent:'yes'},
   {...blank,n:3,title:'One coupon per customer',state:'yours',who:'B',reviewer:'A',files:['coupon.test.ts'],result:{summary:'SAVE10 can still be used twice on the same cart.',checks:'npm test: 1 failed, coupon still works twice',at:now,nothing:false},verdict:{ok:false,findings:'coupon.test.ts still lets SAVE10 apply twice.',name:'Claude',current:true}},
   {...blank,n:4,title:'Review the tax change',state:'review',who:'C',reviewer:'B'},
   {...blank,n:5,title:'README notes',state:'todo',who:'C',reviewer:null},
  ]};
 },ids);
 await page.locator('#plan-open').click();
 await expect(page.locator('#plan-dialog')).toContainText('Correct the cart total');
 await expect(page.locator('#plan-dialog [data-column=you]')).toContainText('One coupon per customer',{timeout:8000});
 await expect(page.locator('#plan-dialog [data-column=review]')).toContainText('Review the tax change');
 await expect(page.locator('#plan-dialog [data-column=working]')).toContainText('Discount after tax');
 await expect(page.locator('#plan-dialog [data-column=todo]')).toContainText('README notes');
 await expect(page.locator('#plan-dialog [data-column=done]')).toContainText('Failing discount test');
 await shot(page,'plan');
});

test('git',async({page})=>{
 await shop(page);await launch(page);
 await say(page,0,CLAUDE_READY);
 await say(page,1,CODEX_REVIEW);
 await say(page,2,GROK_README);
 await gitRepo(page);
 await page.locator('#changes-tab').click();
 await page.locator('#git-open').click();
 await expect(page.locator('.git-top')).toBeVisible();
 await page.locator('#git-message').fill('Keep the cart total from going below zero');
 await expect(page.locator('.git-page')).toContainText('cart.ts');
 await expect(page.locator('.git-page')).toContainText('coupon.test.ts');
 await page.locator('#git-tab-history').click();
 await page.locator('.git-line').first().click();
 await expect(page.locator('.git-page')).toContainText('Keep the cart total from going below zero');
 await expect(page.locator('.git-commit pre')).toContainText('Math.max');
 await shot(page,'git');
});

test('review',async({page})=>{
 await shop(page);await launch(page);
 await say(page,0,CLAUDE_READY);
 await say(page,1,CODEX_REVIEW);
 await say(page,2,GROK_README);
 await page.locator('#changes-tab').click();
 await page.locator('#file-list').getByRole('button',{name:'cart.ts',exact:true}).click();
 await expect(page.locator('#review-bar')).toBeVisible();
 await expect(page.locator('#review-stage')).toBeVisible();
 await expect(page.locator('#source-title')).toContainText('cart.ts');
 await expect(page.locator('#review-position')).toContainText('1 change');
 await shot(page,'review');
});

test('challenge',async({page})=>{
 await shop(page);await launch(page);
 await say(page,0,CLAUDE_READY);
 await say(page,1,CODEX_REVIEW);
 await say(page,2,GROK_README);
 await page.locator('#challenge-open').click();
 await page.locator('#challenge-goal').fill('one coupon per customer');
 await page.locator('#challenge-start').click();
 await expect(page.locator('.proof-card')).toContainText('Challenge running');
 await page.evaluate((testText:string)=>{
  const c=(window as any).duel.at(-1);
  Object.assign(c,{
   state:'broken',step:'',builder:'Claude',challenger:'Codex',
   title:'A coupon works twice',
   why:'A customer can apply SAVE10, pay, then apply SAVE10 again on the same cart.',
   expected:'The second SAVE10 is refused.',
   actual:'The second SAVE10 is accepted and the total drops again.',
   test:'coupon.test.ts',
   testText,
   runs:[
    {kind:'before',at:1,exit:0,seconds:2,output:'ok',counts:[1,0,0]},
    {kind:'broken',at:2,exit:1,seconds:2,output:'expected the second SAVE10 to be refused',counts:[0,1,0]},
    {kind:'broken',at:3,exit:1,seconds:2,output:'expected the second SAVE10 to be refused',counts:[0,1,0]},
   ],
  });
 },TEST);
 await expect(page.locator('.proof-card')).toContainText('A coupon works twice',{timeout:8000});
 await page.locator('.proof-card details summary',{hasText:'The test'}).click();
 await expect(page.locator('.proof-card details').filter({hasText:'The test'}).locator('pre')).toContainText('already used');
 await shot(page,'challenge');
});

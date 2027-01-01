import {test,expect,type Page} from '@playwright/test';
import {boot,calls,say} from './shell-fixture';

const SETTINGS='{"version":1,"terminal":{"scrollback":3000,"maxSessions":8,"profiles":[{"id":"powershell","label":"PowerShell","command":"powershell","args":[]},{"id":"cmd","label":"Command Prompt","command":"cmd","args":[]},{"id":"claude","label":"Claude Code","command":"claude","args":[]},{"id":"codex","label":"Codex","command":"codex","args":[]}]},"language":{"enabled":false,"command":"tsc","args":["--lsp","--stdio"]}}';

async function emptyStart(page:Page,o:{missing?:boolean;signedOut?:boolean;hold?:string;installFails?:boolean;loginFallback?:boolean;beginFail?:boolean;stepFail?:boolean}={}){
 await page.addInitScript(([settings,o])=>{
  const w=window as any;w.settings=settings;w.easyCalls=[];w.easyInstalled=!o.missing;w.easySigned=!o.signedOut;let internals:any;
  Object.defineProperty(w,'__TAURI_INTERNALS__',{configurable:true,get:()=>internals,set(v){const old=v.invoke;v.invoke=async(c:string,a:any)=>{
   if(c==='open_workspace'){const path=await old.call(v,c,a);return path.startsWith('C:')?'\\\\?\\'+path:path;}
   if(c.startsWith('easy_setup_')){w.easyCalls.push({c,a});
    if(c==='easy_setup_begin'){if(o.beginFail)throw Error('begin');if(o.hold==='begin')await new Promise(r=>w.easyBegin=r);return;}
    if(c==='easy_setup_cancel'){w.easyRelease?.({state:'cancelled'});return;}
    if(c==='easy_setup_folder')return 'C:\\fixture';
    if(c==='easy_setup_step'){
     if(o.stepFail)throw Error('step');
     if(o.hold===a.action)return await new Promise(r=>w.easyRelease=r);
     if(a.action==='detect')return {state:w.easyInstalled?'installed':'missing',version:'2.1.358'};
     if(a.action==='install'){if(o.installFails)return{state:'installFailed'};w.easyInstalled=true;return{state:'installed'};}
     if(a.action==='status')return{state:w.easySigned?'signedIn':'signedOut'};
     if(a.action==='login'){w.easySigned=!o.loginFallback;return{state:o.loginFallback?'needsTerminal':'signedIn'};}
    }
   }
   if(c==='terminal_conversation'){const x=w.chat??={rev:'r1',more:false,messages:[]};return a.seen===x.rev?{rev:x.rev,more:false,messages:[]}:structuredClone(x);}
   return old.call(v,c,a);
  };internals=v;}});
 },[SETTINGS,o] as const);
 await boot(page,{accounts:0,recent:[]});
}

const dialog=(page:Page)=>page.locator('#easy-setup-dialog');
const status=(page:Page)=>page.locator('#easy-setup-status');

test('a new person sees a plain welcome and one setup button',async({page})=>{
 await emptyStart(page);
 await expect(page.locator('#welcome-text')).not.toContainText(/terminal/i);
 await expect(page.locator('#welcome')).not.toContainText('SyntaxError');
 await expect(page.locator('#welcome-easy-setup')).toBeVisible();
 await expect(page.locator('#easy-setup-dialog')).toHaveCount(0);
 await expect(page.locator('#welcome .shortcuts')).toBeHidden();
});

test('setup waits say what TX does and how long it may take',async({page})=>{
 await emptyStart(page,{missing:true,signedOut:true,hold:'detect'});
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await expect(status(page)).toContainText('looking for Claude');
 await expect(status(page)).toContainText('15 seconds');
 await page.evaluate(()=>(window as any).easyRelease({state:'missing'}));
 await expect(page.locator('#easy-install')).toBeVisible();
 await page.evaluate(()=>{(window as any).easyHoldInstall=true;});
});

for(const [hold,need] of [['install',['installing','10 minutes']],['login',['browser','5 minutes']],['status',['signed in','15 seconds']]] as const){
 test('wait for '+hold+' says what TX does and how long',async({page})=>{
  await emptyStart(page,{missing:hold==='install',signedOut:hold!=='install',hold});
  await page.locator('#welcome-easy-setup').click();
  await page.locator('#easy-claude').click();
  if(hold==='install'){await expect(page.locator('#easy-install')).toBeVisible();await page.locator('#easy-install').click();}
  if(hold==='login'){await expect(page.locator('#easy-login')).toBeVisible();await page.locator('#easy-login').click();}
  await expect(status(page)).toContainText(need[0],{ignoreCase:true});
  await expect(status(page)).toContainText(need[1]);
 });
}

test('install does not show a download address, and a failed install names the next click',async({page})=>{
 await emptyStart(page,{missing:true,signedOut:true,installFails:true});
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await expect(dialog(page)).not.toContainText('https://');
 await expect(dialog(page)).not.toContainText('install.ps1');
 await expect(dialog(page)).toContainText('from its maker (claude.ai, Anthropic)');
 await page.locator('#easy-install').click();
 await expect(status(page)).toContainText('Click Install');
});

test('a setup failure names the next click',async({page})=>{
 await emptyStart(page,{stepFail:true});
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await expect(status(page)).toContainText('Click');
 await expect(status(page)).not.toContainText('Could not complete this step. Try again, or cancel and reopen setup.');
});

test('setup that cannot start names Cancel',async({page})=>{
 await emptyStart(page,{beginFail:true});
 await page.locator('#welcome-easy-setup').click();
 await expect(status(page)).toContainText('Click Cancel');
});

test('sign-in stays in this window first, and a failed one has another way out',async({page})=>{
 await emptyStart(page,{signedOut:true,loginFallback:true});
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await expect(page.locator('#easy-manual')).toHaveCount(0);
 await expect(dialog(page)).not.toContainText('own screen');
 await page.locator('#easy-login').click();
 await expect(page.locator('#easy-login')).toBeVisible();
 await expect(status(page)).toContainText('Click Sign in');
 await page.locator('#easy-manual').click();
 await expect(page.locator('#easy-browse')).toBeVisible();
});

test('a first folder can be made without typing a name',async({page})=>{
 await emptyStart(page);
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await page.locator('#easy-use').click();
 await page.locator('#easy-new').click();
 await expect(page.locator('#easy-default-name')).toBeVisible();
 await page.locator('#easy-default-name').click();
 await expect(page.locator('#easy-open')).toBeVisible();
});

test('first question, first prompt and first result stay in the chat',async({page})=>{
 await emptyStart(page);
 await page.locator('#welcome-easy-setup').click();
 await page.locator('#easy-claude').click();
 await page.locator('#easy-use').click();
 await page.locator('#easy-browse').click();
 await page.locator('#easy-open').click();
 await expect.poll(()=>calls(page,'start_terminal')).toHaveLength(1);
 await expect(page.locator('.ai-chat')).toBeVisible();
 // On a slow PC the AI can be ready before this looks.
 await expect(page.locator('.ai-empty')).toContainText(/Starting….*minute|Ask Claude anything/);
 await say(page,0,'\x1b[2J\x1b[HDo you trust the files in this folder?\r\n❯ 1. Yes\r\n  2. No\r\n');
 await expect(page.locator('.ai-choice',{hasText:'Yes'})).toBeVisible();
 await expect(page.locator('.ai-chat')).not.toContainText('Show the terminal');
 await page.locator('.ai-choice',{hasText:'Yes'}).click();
 await say(page,0,'\x1b[?2004h\x1b[2J\x1b[H❯ ');
 const box=page.locator('.ai-chat textarea');
 await expect(box).toBeVisible();
 await box.fill('Say hello in one sentence.');
 await box.press('Enter');
 await expect(page.locator('.ai-foot')).toContainText(/Send|work/i);
 await page.evaluate(()=>{const w=window as any;w.chat={rev:'r2',more:false,messages:[{key:'u1',who:'you',text:'Say hello in one sentence.'},{key:'a1',who:'ai',text:'Hello. I am ready to help with this folder.'}]};});
 await expect(page.locator('.ai-chat')).toContainText('Hello. I am ready to help with this folder.');
 expect(await calls(page,'terminal_write')).not.toHaveLength(0);
});

test('Connect an AI opens the same setup window',async({page})=>{
 await emptyStart(page);
 await page.locator('#welcome-open').click();
 await expect(page.locator('#status-next')).toHaveText('Next: Connect an AI',{timeout:8000});
 await expect(page.locator('#project-setup')).not.toContainText('Challenge');
 await expect(page.locator('#project-setup')).not.toContainText('Git');
 await page.locator('#status-next').click();
 await expect(page.locator('#easy-setup-dialog')).toBeVisible();
 await expect(page.getByRole('dialog',{name:'Add AI account'})).toHaveCount(0);
});

test('the bright button of the start page is what its text asks for',async({page})=>{
 await boot(page,{accounts:0,recent:[]});await expect(page.locator('#welcome-text')).toContainText('Set up Claude or Codex to begin');
 await expect(page.locator('.welcome-actions .primary')).toHaveText(['Set up Claude or Codex']);await expect(page.locator('.welcome-actions button').first()).toHaveId('welcome-easy-setup');
});

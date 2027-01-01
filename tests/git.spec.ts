import {test,expect,type Page} from '@playwright/test';
import {calls,opened} from './shell-fixture';
import {standing,staged,ASK} from '../src/git-view';
/** A small pretend repository that keeps the rules of docs/git-contract.md. */
const repo=(page:Page,over:object={})=>page.evaluate(over=>{const w=window as any;let n=0;const plans=new Map<string,any>(),jobs=new Map<string,any>();
 w.g={head:'a'.repeat(40),branch:'main',unborn:false,detached:false,upstream:'origin/main',ahead:1,behind:0,operation:null,files:[{path:'a.ts',index:' ',worktree:'M',conflict:false},{path:'<img src=x>.ts',index:'?',worktree:'?',conflict:false}],...over};w.ran=[];
 const NOW=['add','unstage','fetch','branchCreate','tagCreate'];
 w.gitControl=async(q:any)=>{const s=w.g;if(q.workspaceRoot!=='C:\\fixture')throw Error('Another project is open.');switch(q.action){
  case'status':return structuredClone({...s,activeAis:[]});case'remotes':return{remotes:s.noRemote?[]:[{name:'origin',host:'example.invalid',fetchAddress:'https://example.invalid/shop.git',pushAddress:'https://example.invalid/shop.git'}]};
  case'conflicts':return{files:s.files.filter((f:any)=>f.conflict).map((f:any)=>({path:f.path})),operation:s.operation,oursMeaning:'Your current branch',theirsMeaning:'The incoming change'};
  case'log':return q.cursor?{commits:[{oid:'c'.repeat(40),parents:[],subject:'First step',author:'Ana',at:1798434000,refs:[]}],cursor:null,limited:!!w.many}:{commits:[{oid:'a'.repeat(40),parents:['b'.repeat(40),'c'.repeat(40)],subject:'<b>Cart</b> keeps items',author:'Ana',at:1798734000,refs:['HEAD -> main']}],cursor:'p2',limited:!!w.many};
  case'show':return{oid:q.commit,parents:[],subject:'x',changes:[],patch:'@@ -1 +1 @@\n-old\n+<i>new</i>',truncated:false};
  case'branches':return{branches:[{name:'main',oid:'a',current:true,remote:false,upstream:'origin/main'},{name:'idea',oid:'b',current:false,remote:false,upstream:null},{name:'origin/main',oid:'a',current:false,remote:true,upstream:null}]};
  case'stashes':return{stashes:[{id:'stash@{0}',oid:'d',subject:'half done'}]};case'tags':return{tags:[{name:'v1.0',oid:'a'}]};case'recoveries':return{checkpoints:[{id:'k1',at:1798734000,label:'Commit the staged changes.',files:2}]};
  case'prepare':{if(w.refuse?.[q.operation])throw Error(w.refuse[q.operation]);const id='p'+ ++n,level=NOW.includes(q.operation)?'now':'confirm';plans.set(id,{...q,level});return{planId:id,operation:q.operation,level,summary:'',details:q.operation==='push'?{address:'https://example.invalid/shop.git',destination:'refs/heads/main',commits:[{oid:'1',subject:'Keep <items>'}]}:q.args?.message?{message:q.args.message}:w.details??{},activeAis:w.ais??[],checkpointRequired:!NOW.includes(q.operation)&&q.operation!=='push'};}
  case'execute':{const p=plans.get(q.planId);if(!p)throw Error('This action was already used');if(p.level==='confirm'&&q.confirmed!==true)throw Error('Confirm this action in TX first.');plans.delete(q.planId);w.ran.push([p.operation,p.args]);const id='j'+ ++n;jobs.set(id,{jobId:id,state:w.slow?'running':w.fail?'failed':'done',message:w.slow?'Git is working…':w.fail??'Git finished this action.'});
   if(!w.fail){const hit=(f:any)=>p.args.all||p.args.paths?.includes(f.path);if(p.operation==='add')for(const f of s.files)if(hit(f)){f.index=f.index==='?'?'A':'M';f.worktree=' ';}if(p.operation==='unstage')for(const f of s.files)if(hit(f)){f.worktree=f.index==='A'?'?':'M';f.index=f.index==='A'?'?':' ';}if(p.operation==='commit'){s.files=s.files.filter((f:any)=>f.index===' '||f.index==='?');s.ahead++;}if(p.operation==='push')s.ahead=0;}
   return{jobId:id,state:'running'};}
  case'signIn':{w.ran.push(['signIn',q.remote]);const id='j'+ ++n;jobs.set(id,{jobId:id,state:w.noHelper?'failed':'done',message:w.noHelper??'Git reached the remote.'});return{jobId:id,state:'running',message:'Git may open its sign-in window. Finish there, or choose Stop in TX.'};}
  case'result':return jobs.get(q.jobId);case'stop':jobs.set(q.jobId,{jobId:q.jobId,state:'stopped',message:'Git was stopped before changing your files.'});return{};
 }throw Error('Unknown Git query.');};},over);
const show=async(page:Page,over:object={})=>{await opened(page);await repo(page,over);await page.locator('#changes-tab').click();await page.locator('#git-open').click();await expect(page.locator('.git-top')).toBeVisible();};
const ran=(page:Page)=>page.evaluate(()=>(window as any).ran.map((r:any)=>r[0]));
const yes=(page:Page)=>page.locator('#git-card-yes').click();

test('one sentence says where the user stands',()=>{
 const s={head:'a',branch:'main',unborn:false,detached:false,upstream:'origin/main',ahead:2,behind:1,files:[],operation:null} as any;
 expect(standing(s)).toBe('2 commits not online yet, 1 new commit from others, at the last check.');expect(standing({...s,ahead:0,behind:0})).toContain('Same as online');expect(standing({...s,upstream:null})).toContain('only on this PC');expect(standing({...s,unborn:true})).toContain('Nothing is committed');expect(standing({...s,detached:true})).toContain('old state');
 expect([staged({path:'',index:'M',worktree:' ',conflict:false}),staged({path:'',index:'?',worktree:'?',conflict:false}),staged({path:'',index:'U',worktree:'U',conflict:true})]).toEqual([true,false,false]);
});
test('every action that asks has its own words',()=>{for(const op of ['commit','amend','pull','push','branchSwitch','branchRename','branchDelete','merge','rebase','conflictTake','continue','abort','stashSave','stashApply','stashDrop','tagDelete','undoCommit','discard','cherryPick','revert','recover'])expect(ASK[op],op).toBeTruthy();});
test('one message and one button commit everything, after one card',async({page})=>{
 await show(page);await expect(page.locator('#git-commit')).toBeDisabled();await page.locator('#git-message').fill('Cart keeps its items');await page.locator('#git-commit').click();
 await expect(page.locator('#git-card')).toContainText('Cart keeps its items');await expect(page.locator('#git-card')).toContainText('All 2 changes');expect(await ran(page)).toEqual(['add']);
 await yes(page);await expect(page.locator('#git-line')).toContainText('Committed');expect(await ran(page)).toEqual(['add','commit']);await expect(page.locator('.git-top')).toContainText('2 commits not online');await expect(page.locator('.git-page')).toContainText('No changes');
});
test('Not now commits nothing, chooses nothing and keeps the words',async({page})=>{
 await show(page);await page.locator('#git-message').fill('Keep me');await page.locator('#git-commit').click();await page.locator('#git-card-no').click();
 await expect.poll(()=>ran(page)).toEqual(['add','unstage']);await expect(page.locator('#git-message')).toHaveValue('Keep me');await expect(page.locator('.git-row input').first()).not.toBeChecked();
});
test('a ticked file is committed alone',async({page})=>{
 await show(page);await page.locator('.git-row input').first().click();await expect(page.locator('#git-commit')).toHaveText('Commit 1 chosen change');await page.locator('#git-message').fill('One');await page.locator('#git-commit').click();await yes(page);
 await expect(page.locator('#git-line')).toContainText('Committed');await expect(page.locator('.git-row')).toHaveCount(1);await expect(page.locator('.git-row')).toContainText('<img src=x>.ts');await expect(page.locator('.git img')).toHaveCount(0);
});
test('sending online shows place, branch and commits, and goes only after yes',async({page})=>{
 await show(page);await page.getByRole('button',{name:'Send 1 online'}).click();const card=page.locator('#git-card');await expect(card).toContainText('https://example.invalid/shop.git');await expect(card).toContainText('main');await expect(card).toContainText('Keep <items>');await expect(page.locator('#git-card-no')).toBeFocused();
 await page.keyboard.press('Escape');expect(await ran(page)).toEqual([]);await expect(page.locator('#git-dialog')).toBeVisible();await page.getByRole('button',{name:'Send 1 online'}).click();await yes(page);await expect(page.locator('#git-line')).toContainText('online');await expect(page.locator('.git-top')).toContainText('Same as online');
});
test('a card names the AIs whose files change, and unsaved files stop it',async({page})=>{
 await show(page,{behind:2,ahead:0,files:[]});await page.evaluate(()=>{(window as any).ais=[{name:'Codex One'}];});await page.getByRole('button',{name:'Get 2 new'}).click();await expect(page.locator('#git-card')).toContainText('Codex One is open in this folder');await page.locator('#git-card-no').click();
 await page.locator('#git-close').click();await page.locator('#files-tab').click();await page.getByRole('treeitem',{name:/a\.ts/}).click();await page.locator('.cm-content').click();await page.keyboard.type('x');
 await page.locator('#changes-tab').click();await page.locator('#git-open').click();await page.getByRole('button',{name:'Get 2 new'}).click();await expect(page.locator('#git-line')).toContainText('Save your open files first');expect(await ran(page)).toEqual([]);
});
test('a refusal and a failed action are told in the window',async({page})=>{
 await show(page);await page.evaluate(()=>{(window as any).refuse={push:'This push would replace remote history.'};});await page.getByRole('button',{name:'Send 1 online'}).click();await expect(page.locator('#git-line')).toHaveText('This push would replace remote history.');await expect(page.locator('#git-card')).toHaveCount(0);
 await page.evaluate(()=>{const w=window as any;w.refuse=undefined;w.fail='Git could not sign in.';});await page.getByRole('button',{name:'Check online'}).click();await expect(page.locator('#git-line')).toHaveText('Git could not sign in.');
});
test('a long action can be stopped, and nothing else starts meanwhile',async({page})=>{
 await show(page);await page.evaluate(()=>{(window as any).slow=true;});await page.getByRole('button',{name:'Check online'}).click();await expect(page.getByRole('button',{name:'Send 1 online'})).toBeDisabled();await page.locator('.git-state').getByRole('button',{name:'Stop'}).click();await expect(page.locator('#git-line')).toContainText('stopped');await expect(page.getByRole('button',{name:'Send 1 online'})).toBeEnabled();
});
test('a conflict offers both sides by name, and Continue waits for all files',async({page})=>{
 await show(page,{operation:'merge',files:[{path:'a.ts',index:'U',worktree:'U',conflict:true}]});const box=page.locator('.git-waiting');await expect(box).toContainText('A merge needs you: 1 file');await expect(box.getByRole('button',{name:'Continue'})).toBeDisabled();
 await box.getByRole('button',{name:'Take other side'}).click();await expect(page.locator('#git-card')).toContainText('The incoming change');await yes(page);await expect.poll(()=>page.evaluate(()=>(window as any).ran)).toEqual([['conflictTake',{path:'a.ts',side:'theirs'}]]);
});
test('history shows a commit as text, takes it back and loads older ones',async({page})=>{
 await show(page);await page.locator('#git-tab-history').click();await page.locator('.git-line').click();await expect(page.locator('.git-commit pre')).toContainText('+<i>new</i>');await expect(page.locator('.git-line span').first()).toHaveText('<b>Cart</b> keeps items');
 await page.getByRole('button',{name:'Take back…'}).click();await yes(page);await expect.poll(()=>page.evaluate(()=>(window as any).ran)).toEqual([['revert',{commit:'a'.repeat(40),mainline:1}]]);await page.getByRole('button',{name:'Older commits'}).click();await expect(page.locator('.git-line')).toHaveCount(2);
});
test('branches, stashes and the way back',async({page})=>{
 await show(page);await page.locator('#git-tab-branches').click();await page.getByLabel('New branch name').fill('try');await page.keyboard.press('Enter');await expect(page.locator('#git-line')).toContainText('The branch is there');
 const row=page.locator('.git-row',{hasText:'idea'});await row.getByRole('button',{name:'Rename'}).click();await page.getByLabel('New name').fill('plan');await page.keyboard.press('Enter');await yes(page);await expect.poll(()=>ran(page)).toEqual(['branchCreate','branchRename']);
 await page.locator('#git-tab-more').click();await page.getByRole('button',{name:'Bring back'}).click();await yes(page);await page.getByRole('button',{name:'Go back…'}).click();await yes(page);await expect.poll(()=>ran(page)).toEqual(['branchCreate','branchRename','stashApply','recover']);
});
test('arrow keys move between the Git tabs',async({page})=>{
 await show(page);await page.locator('#git-tab-changes').focus();await page.keyboard.press('ArrowRight');
 await expect(page.locator('#git-tab-history')).toHaveAttribute('aria-selected','true');await expect(page.locator('#git-tab-history')).toBeFocused();
 await page.keyboard.press('ArrowLeft');await expect(page.locator('#git-tab-changes')).toHaveAttribute('aria-selected','true');await expect(page.locator('#git-tab-changes')).toBeFocused();
});
test('closing the window after a question runs nothing',async({page})=>{
 await show(page);await page.getByRole('button',{name:'Send 1 online'}).click();await expect(page.locator('#git-card')).toBeVisible();await page.locator('#git-card-no').click();await page.locator('#git-close').click();await expect(page.locator('#git-dialog')).toHaveCount(0);expect(await ran(page)).toEqual([]);
});
for(const [w,h] of [[1380,860],[420,740]])test(`it fits a window of ${w}`,async({page})=>{
 await page.setViewportSize({width:w,height:h});await show(page);await page.locator('#git-message').fill('Cart keeps its items');expect(await page.locator('#git-dialog').evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(0);const [box,name]=await Promise.all([page.locator('.git-name input').first().boundingBox(),page.locator('.git-name span').first().boundingBox()]);expect(name!.x).toBeGreaterThan(box!.x);expect(Math.abs(name!.y+name!.height/2-box!.y-box!.height/2)).toBeLessThan(4);await page.waitForTimeout(400);await page.screenshot({path:`test-results/git-${w}.png`});
 await page.locator('#git-tab-branches').click();await expect(page.locator('.git-row')).toHaveCount(3);await page.screenshot({path:`test-results/gitb-${w}.png`});await page.getByRole('button',{name:'Send 1 online'}).click();await expect(page.locator('#git-card')).toBeVisible();await page.screenshot({path:`test-results/gitc-${w}.png`});
});
test('when Git cannot sign in, one button opens its own window, and the user tries again',async({page})=>{
 await show(page);await page.evaluate(()=>{(window as any).fail='Git could not sign in. Sign in with Git, then try again.';});
 await page.getByRole('button',{name:'Check online'}).click();await expect(page.locator('#git-line')).toContainText('could not sign in');
 await page.evaluate(()=>{const w=window as any;w.fail=undefined;w.noHelper='Git could not connect. Install Git Credential Manager.';});await page.locator('#git-sign-in').click();
 await expect(page.locator('#git-line')).toContainText('Install Git Credential Manager');await expect(page.locator('#git-sign-in')).toBeVisible();
 await page.evaluate(()=>{(window as any).noHelper=undefined;});await page.locator('#git-sign-in').click();
 await expect(page.locator('#git-line')).toContainText('Try again now');await expect(page.locator('#git-sign-in')).toHaveCount(0);expect((await ran(page)).filter((x:string)=>x==='signIn')).toHaveLength(2);
 await expect(page.locator('.git input[type=password]')).toHaveCount(0);
});
test('the history says when it does not show every branch',async({page})=>{
 await show(page);await page.evaluate(()=>{(window as any).many=true;});await page.getByRole('tab',{name:'History'}).click();await expect(page.locator('.git-page')).toContainText('Only the newest are in this list');
});
/** Answers of these questions come later, or never well. */
const slow=(page:Page,late:Record<string,number>,bad:Record<string,string>={})=>page.evaluate(([late,bad])=>{const w=window as any,real=w.gitControl;w.asked=[];w.gitControl=async(q:any)=>{w.asked.push(q.action);const answer=await real(q);if((late as any)[q.action])await new Promise(r=>setTimeout(r,(late as any)[q.action]));if((bad as any)[q.action])throw Error((bad as any)[q.action]);return answer;};},[late,bad] as const);
const tab=(page:Page,name:string)=>page.locator('#git-dialog').getByRole('tab',{name});
test('a list that is not there yet says Loading, never that it is empty',async({page})=>{
 await show(page);await slow(page,{log:900,branches:900,stashes:900,tags:900,recoveries:900});const at=page.locator('.git-page');
 await tab(page,'History').click();await expect(at).toHaveText('Loading…');await expect(at).toContainText('keeps items');
 await tab(page,'Branches').click();await expect(at).toContainText('Loading…');await expect(at).toContainText('idea');await expect(at).not.toContainText('Loading…');
 await tab(page,'More').click();await expect(at).toContainText('Loading…');await expect(at).not.toContainText('Nothing is put aside');await expect(at).toContainText('half done');await expect(at).toContainText('v1.0');
});
test('a late answer, or a late error, of another tab changes nothing on the open one',async({page})=>{
 await show(page);await slow(page,{log:900},{log:'The history is broken.'});await tab(page,'History').click();await tab(page,'Branches').click();const at=page.locator('.git-page');
 await expect(at).toContainText('idea');await page.waitForTimeout(1200);await expect(at).toContainText('idea');await expect(page.locator('#git-line')).toHaveText('');
});
test('the files are there before the online place is known, and questions do not wait for each other',async({page})=>{
 await opened(page);await repo(page);await slow(page,{remotes:1500});await page.locator('#changes-tab').click();await page.locator('#git-open').click();
 await expect(page.locator('.git-page')).toContainText('a.ts',{timeout:1000});await expect(page.locator('.git-top')).not.toContainText('no online place');await expect(page.getByRole('button',{name:'Send 1 online'})).toBeVisible();
 await slow(page,{status:700,log:700});await tab(page,'History').click();await expect.poll(()=>page.evaluate(()=>(window as any).asked).then((all:string[])=>all.includes('status')&&all.includes('log')),{timeout:400}).toBe(true);
});
test('a list that cannot be read says so and can be asked again',async({page})=>{
 await show(page);await slow(page,{},{log:'Git could not finish.'});await tab(page,'History').click();await expect(page.locator('#git-line')).toHaveText('Git could not finish.');const at=page.locator('.git-page');await expect(at).not.toContainText('No commits yet');await expect(at).not.toContainText('Loading…');
 await repo(page);await at.getByRole('button',{name:'Try again'}).click();await expect(at).toContainText('keeps items');await expect(page.locator('#git-line')).toHaveText('');
});
test('a name that is being typed survives an answer that comes meanwhile',async({page})=>{
 await show(page);await slow(page,{branches:900});await tab(page,'Branches').click();const name=page.getByLabel('New branch name');await name.fill('my-idea');await expect(page.locator('.git-page')).toContainText('You are here');await expect(name).toHaveValue('my-idea');await expect(name).toBeFocused();
});

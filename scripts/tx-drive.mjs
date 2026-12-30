#!/usr/bin/env node
// Drives a test build of TX from the command line, so that a person or an AI can check a change in the real app.
// It never touches the TX you work with: it starts only a build with an identity, accounts and data of its own.
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HELP=`Usage: node scripts/tx-drive.mjs <command> [arguments]

Start and stop
  start --app <lean-ide.exe>    Start a test build in a new, empty project. Build one with
                                npm run build:windows -- <commit> --helper <file> --test-app dev.scalelabs.txdrive
      --project <folder>        Use this Windows folder instead. It is changed for real.
      --wsl <distro>:<folder>   Use this Linux folder instead. It is changed for real.
      --real <cli,cli>          Use the real claude, codex or grok. They use your plan. Default: stand-ins,
                                which exist for Windows projects only.
      --keep                    Keep accounts, settings and sessions of the last run. If it used a
                                real AI, that one must be named with --real again.
  stop                          Close the app. Its temporary project is removed too.
  doctor                        Say whether the app runs and what blocks it.

Look
  status                        Project, terminals with their states, open dialog, last notice.
  read <terminal>               The text on the screen of a terminal.
  screenshot <file.png>
  snapshot [selector]           The page as roles and names. Good for finding things.
  log                           What the stand-ins were given.
  chat-lag <terminal> [count]    Send "lines <count>" to a Claude stand-in (default 40, max 200).
                                Wall-clock ms from its stdout write to first chat DOM observation,
                                per line. Negative values mean the hook reached chat before stdout.
                                This is not physical paint timing. Missing lines are reported, not zero.
                                Requires a test app with Chat and a disposable native project.
                                Stand-in prompts also accept edit (choose 1/2), picture, long (Esc).

Act
  open-ai <claude|codex|grok>   Add an account and open it. Real ones use the existing login.
      --ask                     It asks before it works. Default: works without asking.
  shell                         Open a shell.
  type <terminal> <text>        Type and press Enter. --no-enter leaves it in the prompt.
  talk <on|off>                 AIs can talk.
  messages                      Messages between the AIs.
  palette <text>                Run the first command that matches.
  menu <selector> <command...>  Right-click, then choose, for example:
                                menu '[data-terminal]' terminal-position panel-right
  click <selector>   fill <selector> <text>   press <keys>

Wait
  wait <terminal> <state>       starting, ready, working, waiting, unknown or exited.
  wait-for <selector>           Until it can be seen. --gone: until it cannot.
      --timeout <seconds>       Default: 20.

<terminal> is its name, its number from the left (1, 2, …) or its id. What there is to find: docs/FEATURES.md
Answers are JSON. An error says what to do next, and ends with code 1.`;
const TEST_ID='dev.scalelabs.txdrive',REAL_ID='dev.scalelabs.leanide',PORT=19478;
const home=join(process.env.LOCALAPPDATA??tmpdir(),'tx-drive'),stateFile=join(home,'state.json'),lastFile=join(home,'last.json'),here=dirname(fileURLToPath(import.meta.url));
class Problem extends Error{constructor(message,next){super(message);this.next=next;}}
const stop=(message,next)=>{throw new Problem(message,next);};
const delay=ms=>new Promise(done=>setTimeout(done,ms));
const valued=['app','project','wsl','real','timeout'],switches=['keep','ask','no-enter','gone','help'];
function parse(list){
 const options={},words=[];
 for(let i=0;i<list.length;i++){
  const name=list[i].startsWith('--')?list[i].slice(2):'';
  if(!name)words.push(list[i]);
  else if(switches.includes(name))options[name]=true;
  else if(valued.includes(name)){if(list[i+1]===undefined)stop(`--${name} needs a value.`,'See --help.');options[name]=list[++i];}
  else words.push(list[i]);
 }
 return {options,words};
}
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const state=()=>{try{return JSON.parse(readFileSync(stateFile,'utf8'));}catch{return undefined;}};
async function chromium(){try{return (await import('@playwright/test')).chromium;}catch{stop('Playwright is not installed here.','Run npm ci in this checkout.');}}
async function connect(){
 const now=state();
 if(!now||!alive(now.pid))stop('No test app is running.','node scripts/tx-drive.mjs start --app <lean-ide.exe>');
 const engine=await chromium();let browser;
 for(let i=0;i<40&&!browser;i++)try{browser=await engine.connectOverCDP(`http://127.0.0.1:${PORT}`,{timeout:4000});}catch{await delay(250);}
 if(!browser)stop('The app runs, but its page cannot be reached.','Stop it and start it again.');
 for(let i=0;i<60;i++){const page=browser.contexts().flatMap(c=>c.pages()).find(p=>/tauri\.localhost/.test(p.url()));if(page){page.setDefaultTimeout(15000);return {page,now};}await delay(250);}
 stop('The app has no page yet.','Try again in a moment.');
}
const invoke=(page,command,given={})=>page.evaluate(([command,given])=>window.__TAURI_INTERNALS__.invoke(command,given),[command,given]);
const terminals=page=>page.locator('#terminal-tabs [data-terminal]').evaluateAll(tabs=>tabs.map((tab,i)=>({number:i+1,id:tab.dataset.terminal,name:tab.textContent.replace(/\s*[●○◌]\s*$/,'').trim(),state:tab.dataset.status??(tab.textContent.trim().endsWith('●')?'shell running':'shell stopped'),selected:tab.classList.contains('selected')})));
async function terminal(page,wanted){
 if(!wanted)stop('Name the terminal.','See the names with: status');
 const all=await terminals(page),low=wanted.toLowerCase(),named=all.filter(t=>t.name.toLowerCase()===low),near=all.filter(t=>t.name.toLowerCase().startsWith(low));
 const found=all.find(t=>t.id===wanted||String(t.number)===wanted)??(named.length===1?named[0]:near.length===1?near[0]:undefined);
 return found??stop(`${named.length||near.length?'More than one terminal is':'No terminal is'} called "${wanted}".`,`There is: ${all.map(t=>`${t.number} ${t.name}`).join(', ')||'none'}. Use the number.`);
}
const tab=(page,t)=>page.locator(`#terminal-tabs [data-terminal="${t.id}"]`);
const dialog=page=>page.evaluate(()=>{const open=[...document.querySelectorAll('dialog[open]')].at(-1);return open?{id:open.id,title:open.querySelector('h1,h2,h3')?.textContent??'',error:open.querySelector('.ax-dialog-error,[role=alert]')?.textContent||undefined,buttons:[...open.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.disabled).map(b=>b.id?`#${b.id}`:b.textContent.trim())}:null;});
async function clear(page){const open=await dialog(page);if(open)stop(`The dialog "${open.title}" is open and blocks the page.`,`Answer it first with: click <one of ${open.buttons.join(', ')}>`);}
async function look(page){return {project:(await page.locator('#workspace-name').getAttribute('title')??'').split('\n')[0].replace(/^\\\\\?\\/,'')||null,terminals:await terminals(page),talk:await page.locator('#talk-toggle').getAttribute('aria-pressed')==='true',dialog:await dialog(page),notice:(await page.locator('#notice').textContent()).trim(),toasts:await page.locator('.toast').allInnerTexts()};}
const seconds=options=>{const n=Number(options.timeout??20);if(!(n>0&&n<=600))stop('--timeout must be 1 to 600 seconds.');return n*1000;};
async function until(options,what,check,next){for(const end=Date.now()+seconds(options);;await delay(200)){const got=await check();if(got)return got;if(Date.now()>end)stop(`Not within ${seconds(options)/1000} seconds: ${what}.`,typeof next==='function'?await next():next);}}
async function palette(page,text){await clear(page);await page.keyboard.press('Control+Shift+P');await page.locator('#palette-input').fill(text);const first=page.locator('#palette-list [role=option]').first();if(!await first.count()){await page.keyboard.press('Escape');stop(`The command palette has nothing for "${text}".`);}const label=(await first.innerText()).split('\n')[0];if(await first.getAttribute('aria-disabled')==='true'){const why=await first.innerText();await page.keyboard.press('Escape');stop(`"${label}" is not available now.`,why.split('\n').slice(1).join(' '));}await page.keyboard.press('Enter');return label;}
const ours=now=>{const path=now?.base;return !!path&&dirname(path)===realpathSync.native(tmpdir())&&/[\\/]tx-drive-[^\\/]+$/.test(path);};
async function removeOurs(now){if(ours(now)&&existsSync(now.base))for(let i=0;i<20;i++)try{rmSync(now.base,{recursive:true,force:true});return;}catch{await delay(300);}}

const commands={
 async start(words,options){
  if(process.platform!=='win32')stop('TX runs on Windows, so this does too.','From WSL: use Windows\' node.exe in a Windows checkout.');
  const old=state();if(old&&alive(old.pid))stop('A test app is already running.','Stop it first: node scripts/tx-drive.mjs stop');
  const app=options.app?resolve(options.app):stop('Name the test build with --app.','Build one: npm run build:windows -- <commit> --helper <file> --test-app '+TEST_ID);
  if(!existsSync(app))stop(`${app} does not exist.`);
  if(!readFileSync(app).includes(TEST_ID))stop('This is not a test build, so it would use your own accounts and projects.','Build one with --test-app '+TEST_ID);
  if(options.project&&options.wsl)stop('Choose --project or --wsl, not both.');
  const real=(options.real??'').split(',').map(x=>x.trim()).filter(Boolean),odd=real.find(x=>!['claude','codex','grok'].includes(x));if(odd)stop(`"${odd}" is not claude, codex or grok.`);
  const wsl=options.wsl&&/^([\w.-]+):(\/.+)$/.exec(options.wsl);if(options.wsl&&!wsl)stop('Write --wsl as <distro>:</linux/folder>.');
  // TX reopens the terminals of a project by itself. So what was real in the kept data needs the same yes again.
  if(options.keep){
   let last;try{last=JSON.parse(readFileSync(lastFile,'utf8'));}catch{stop('It is not known which AIs the kept data uses.','Start once without --keep.');}
   const missing=last.real.filter(cli=>!real.includes(cli));if(missing.length)stop(`The last run used the real ${missing.join(' and ')}, and TX would open it again.`,`Add --real ${last.real.join(',')} to go on with it. It uses your plan. Or start without --keep.`);
  }
  if(!options.keep)rmSync(join(home,'web'),{recursive:true,force:true});
  if(!options.keep)for(const place of [process.env.APPDATA,process.env.LOCALAPPDATA])if(place)rmSync(join(place,TEST_ID),{recursive:true,force:true});
  mkdirSync(home,{recursive:true});const base=mkdtempSync(join(realpathSync.native(tmpdir()),'tx-drive-'));let project=options.project&&resolve(options.project);
  if(project&&!existsSync(project))stop(`${project} does not exist.`);
  if(!project&&!wsl){project=join(base,'my project');mkdirSync(join(project,'src'),{recursive:true});writeFileSync(join(project,'a.ts'),'export const a = 1;\n');writeFileSync(join(project,'src','b.ts'),'export const b = 2;\n');const git=(...args)=>spawnSync('git',args,{cwd:project});git('init','-q');git('add','-A');git('-c','user.name=tx-drive','-c','user.email=tx-drive@example.invalid','commit','-q','-m','Start');}
  // Stand-ins come first on the path. In WSL there are none, because its path is not ours to change.
  for(const cli of ['claude','codex'])if(!real.includes(cli)){copyFileSync(join(here,'tx-drive','stand-in.cjs'),join(base,'stand-in.cjs'));writeFileSync(join(base,`${cli}.cmd`),`@echo off\r\n"${process.execPath}" "%~dp0stand-in.cjs" ${cli} %*\r\n`);}
  // Without 3D, terminals are drawn as text, which "read" needs.
  const env={...process.env,TX_DRIVE_LOG:base,WEBVIEW2_USER_DATA_FOLDER:join(home,'web'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${PORT} --remote-debugging-address=127.0.0.1 --disable-3d-apis`};
  const key=Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';env[key]=`${base};${env[key]??''}`;
  const child=spawn(app,wsl?[]:['--open',project],{env,detached:true,stdio:'ignore'});child.unref();
  if(!child.pid)stop('The app did not start.');
  const now={pid:child.pid,app,base,project:wsl?options.wsl:project,real};writeFileSync(stateFile,JSON.stringify(now,null,1));writeFileSync(lastFile,JSON.stringify({real}));
  const {page}=await connect(),settings=await invoke(page,'read_settings');
  if(!settings.path.includes(TEST_ID)||settings.path.includes(REAL_ID)){process.kill(child.pid);stop('The app opened data that is not its own, so it was closed.');}
  if(wsl){
   // Without a stand-in, a ready-made Claude or Codex entry would start the real one. So only the named ones stay.
   const kept=settings.text?JSON.parse(settings.text):{version:1,terminal:{scrollback:3000,maxSessions:8,profiles:[]},language:{enabled:false,command:'tsc',args:['--lsp','--stdio']}};
   kept.terminal.profiles=kept.terminal.profiles.filter(p=>!['claude','codex','grok'].includes(p.command));
   await invoke(page,'write_settings',{text:JSON.stringify(kept),expected:settings.text});await page.reload();
   await page.locator('#welcome-open').waitFor();await page.locator('#file-actions-toggle').click();await page.locator('#open-wsl').click();await until(options,'the list of distributions',()=>page.locator('#wsl-open').isEnabled());await page.locator('#wsl-distro').selectOption(wsl[1]);await page.locator('#wsl-path').fill(wsl[2]);await page.locator('#wsl-open').click();
  }
  await until({timeout:options.timeout??40},'the project opens',async()=>!/No folder open/.test(await page.locator('#workspace-name').textContent()),async()=>`TX says: ${(await look(page)).notice}`);
  return {started:now.project,build:await invoke(page,'build_label').catch(()=>'unknown'),...await look(page)};
 },
 async stop(){
  const now=state();if(!now)return {stopped:false,why:'nothing was running'};
  if(alive(now.pid))try{
   const {page}=await connect();if(await dialog(page))await page.keyboard.press('Escape');
   await page.locator('#window-close').click({timeout:5000});
   // It asks about running terminals and drafts. This is a test app, so nothing in it is worth keeping.
   for(let i=0;i<40&&alive(now.pid);i++){for(const id of ['#close-discard','#close-save'])if(await page.locator(id).isVisible().catch(()=>false)){await page.locator(id).click().catch(()=>{});break;}await delay(250);}
  }catch{/* Ended below. */}
  const forced=alive(now.pid);if(forced)spawnSync('taskkill',['/PID',String(now.pid),'/T','/F']);
  await removeOurs(now);rmSync(stateFile,{force:true});return {stopped:true,forced};
 },
 async doctor(){
  const now=state();if(!now||!alive(now.pid))return {running:false,next:'node scripts/tx-drive.mjs start --app <lean-ide.exe>'};
  const {page}=await connect(),open=await dialog(page);return {running:true,app:now.app,build:await invoke(page,'build_label').catch(()=>'unknown'),project:now.project,blockedBy:open,real:now.real};
 },
 async status(){return look((await connect()).page);},
 async read([name]){const {page}=await connect();await clear(page);const t=await terminal(page,name),all=await terminals(page);await tab(page,t).click();const pane=page.locator('.terminal-pane').nth(all.findIndex(x=>x.id===t.id));const text=await pane.locator('.xterm-rows>div').evaluateAll(rows=>rows.map(r=>r.textContent.replaceAll('\u00a0',' ').trimEnd()).join('\n').trimEnd());return {terminal:t.name,state:t.state,text};},
 async screenshot([file]){if(!/\.png$/i.test(file??''))stop('Name a .png file.');const {page}=await connect(),to=resolve(file);await page.screenshot({path:to});return {saved:to};},
 async snapshot([selector]){return {page:await (await connect()).page.locator(selector??'body').first().ariaSnapshot()};},
 async log(){const now=state();if(!now)stop('No test app is running.');try{return readFileSync(join(now.base,'tx-drive.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));}catch{return [];}},
 async 'chat-lag'([name,count='40'],options){
  const n=Number(count);if(!Number.isInteger(n)||n<1||n>200)stop('Choose 1 to 200 lines.');
  const {page,now}=await connect();await clear(page);
  if(!ours(now)||now.real.length||/^[\w.-]+:\//.test(now.project))stop('chat-lag needs a native test run with stand-ins only.');
  const t=await terminal(page,name),logFile=join(now.base,'tx-drive.jsonl');
  const logs=()=>{try{return readFileSync(logFile,'utf8').split('\n').filter(Boolean).flatMap(l=>{try{return[JSON.parse(l)];}catch{return[];}});}catch{return[];}};
  const started=logs().findLast(e=>e.cli==='claude'&&e.kind==='started'&&e.value?.txSession===t.id&&alive(e.pid));
  if(!started)stop('This terminal is not a known running Claude stand-in.','Open one with open-ai claude; never use a real account for this measurement.');
  const all=await terminals(page),pane=page.locator('.terminal-pane').nth(all.findIndex(x=>x.id===t.id));
  if(await tab(page,t).isVisible())await tab(page,t).click();else if(await page.locator(`.ai-row[data-ai="${t.id}"]`).isVisible())await page.locator(`.ai-row[data-ai="${t.id}"]`).click();
  if(await pane.getAttribute('data-view')!=='chat')await pane.locator('.pane-view').click();
  await pane.locator('.ai-chat').waitFor({state:'visible'});
  if((await terminal(page,t.id)).state!=='ready')stop('Wait until the stand-in is ready before measuring.');
  const offset=logs().length;
  await pane.evaluate(p=>{
   if(document.visibilityState!=='visible')throw Error('Keep the test window visible.');
   const seen={},scan=()=>{for(const e of p.querySelectorAll('.ai-talk .by-ai'))for(const m of e.textContent.matchAll(/W\d+ \[[\da-f-]{36}\]/g))seen[m[0]]??=Date.now();};
   const observer=new MutationObserver(scan);observer.observe(p,{subtree:true,childList:true,characterData:true});
   window.__txDriveLag={seen,stop:()=>observer.disconnect()};
  });
  try{
   await pane.locator('.ai-box textarea').fill(`lines ${n}`);await pane.locator('.ai-box button[type=submit]').click();
   let burst,printed=[],seen={},ended=false;const end=Date.now()+seconds(options);
   do{
    const events=logs().slice(offset).filter(e=>e.pid===started.pid);burst??=events.find(e=>e.kind==='burst');
    if(burst){printed=events.filter(e=>e.kind==='printed'&&e.value.run===burst.value.run);ended=events.some(e=>e.kind==='burst-end'&&e.value.run===burst.value.run);}
    seen=await page.evaluate(()=>window.__txDriveLag.seen);
    if(ended&&printed.length===n&&printed.every(e=>seen[e.value.text]!==undefined))break;
    await delay(50);
   }while(Date.now()<end);
   const lines=Array.from({length:n},(_,i)=>{const e=printed.find(e=>e.value.index===i),text=e?.value.text??(burst?`W${i+10} [${burst.value.run}]`:null),shownAt=text?seen[text]??null:null,printedAt=e?.value.printedAt??null;return{line:i+10,text,printedAt,shownAt,lagMs:shownAt!==null&&printedAt!==null?shownAt-printedAt:null};});
   return{terminal:t.name,measurement:'stdout write to first chat DOM observation; wall-clock; not physical paint',liveHookConfigured:started.value.live,hookResults:burst?logs().slice(offset).filter(e=>e.pid===started.pid&&e.kind==='display-hook'&&e.value.message===burst.value.message).map(e=>({index:e.value.index,ok:e.value.ok})):[],complete:ended&&lines.every(l=>l.lagMs!==null),lines};
  }finally{await page.evaluate(()=>{window.__txDriveLag?.stop();delete window.__txDriveLag;}).catch(()=>{});}
 },
 async 'open-ai'([cli],options){
  const label={claude:'Claude',codex:'Codex',grok:'Grok'}[cli]??stop('Choose claude, codex or grok.');const {page,now}=await connect(),wsl=/^[\w.-]+:\//.test(now.project),real=now.real.includes(cli);
  // The stand-ins are Windows programs. Never fall back to the real ones: they use somebody's plan and may change files.
  if(wsl&&!real)stop('There are no stand-ins in a WSL project.',`To use the real ${label} there, start with --wsl and --real ${cli}. It uses your plan.`);
  if(cli==='grok'&&!real)stop('There is no stand-in for Grok.','Start with --real grok. It uses your plan.');
  const before=(await terminals(page)).length;await palette(page,'Add an AI account');const form=page.getByRole('dialog',{name:'Add AI account'});
  await form.getByRole('radio',{name:new RegExp(`^${label}`)}).check();await form.getByRole('radio',{name:real?/existing login/:/New sign-in/}).check();
  // Its own name, so that the account just made is opened, with its permissions, and not a ready-made entry.
  const name=`${label} real ${before+1}`;if(real)await form.getByLabel('Account name').fill(name);
  await form.getByLabel('Work without asking for permission').setChecked(!options.ask);await form.locator(real?'#agents-account-save':'#agents-account-signin').click();
  const problem=async()=>(await dialog(page))?.error;await until(options,`the ${label} account is saved`,async()=>!await form.count(),async()=>`The form says: ${await problem()??'nothing'}`);
  if(real)await palette(page,`New terminal: ${name}`);
  const t=await until({timeout:options.timeout??40},`${label} opens`,async()=>{const all=await terminals(page);return all.length>before&&['ready','waiting'].includes(all.at(-1).state)?all.at(-1):undefined;},async()=>`TX says: ${(await look(page)).notice}`);
  return {opened:t};
 },
 async shell(words,options){const {page}=await connect();await clear(page);const before=(await terminals(page)).length,value=await page.locator('#profile option').evaluateAll(all=>all.map(o=>o.value).find(v=>['powershell','shell','cmd'].includes(v)));if(!value)stop('This project offers no shell.');await palette(page,`New terminal: ${await page.locator(`#profile option[value="${value}"]`).textContent()}`);await until(options,'a shell opens',async()=>(await terminals(page)).length>before);return {opened:(await terminals(page)).at(-1)};},
 async type([name,...words],options){const {page}=await connect();await clear(page);const t=await terminal(page,name),text=words.join(' ');if(!text)stop('Give the text to type.');await tab(page,t).click();await delay(200);await page.keyboard.type(text);if(!options['no-enter']){await delay(300);await page.keyboard.press('Enter');}return {typed:text,into:t.name,entered:!options['no-enter']};},
 async talk([wanted],options){if(!['on','off'].includes(wanted))stop('Say on or off.');const {page}=await connect();await clear(page);const button=page.locator('#talk-toggle'),is=async()=>(await button.getAttribute('aria-pressed')==='true')===(wanted==='on');if(!await is())await button.click();await until(options,`AIs can talk is ${wanted}`,is,async()=>`TX says: ${(await look(page)).notice}`);return {talk:wanted};},
 async messages(){const {page}=await connect();await clear(page);if(!await page.locator('#talk-log').isVisible())return [];await page.locator('#talk-log').click();const all=await page.locator('#talk-dialog article').evaluateAll(cards=>cards.map(c=>({between:c.querySelector('strong').textContent,state:c.dataset.state,text:c.querySelector('p').textContent,note:c.querySelector('small')?.textContent})));await page.locator('#talk-close').click();return all;},
 async palette(words){const {page}=await connect();return {ran:await palette(page,words.join(' ')||stop('Give some words of the command.'))};},
 async menu([selector,...chosen]){
  if(!selector||!chosen.length)stop('Give a selector and at least one command.','Example: menu \'[data-terminal]\' terminal-position panel-right');const {page}=await connect();await clear(page);await page.locator(selector).first().click({button:'right'});
  for(const id of chosen){const entry=page.locator(`.tx-context-menu [data-command="${id}"]`);const there=await page.locator('.tx-context-menu [data-command]:not(:disabled)').evaluateAll(all=>all.map(b=>b.dataset.command));if(!there.includes(id)){await page.keyboard.press('Escape');await page.keyboard.press('Escape');stop(`This menu cannot do "${id}" now.`,`It offers: ${there.join(', ')||'nothing'}`);}await entry.click();}
  return {chosen};
 },
 async click([selector]){const {page}=await connect();await page.locator(selector??stop('Give a selector.')).first().click();return {clicked:selector,dialog:await dialog(page)};},
 async fill([selector,...words]){const {page}=await connect();await page.locator(selector??stop('Give a selector.')).first().fill(words.join(' '));return {filled:selector};},
 async press([keys]){const {page}=await connect();await page.keyboard.press(keys??stop('Give the keys, for example Control+S.'));return {pressed:keys};},
 async wait([name,wanted],options){const states=['starting','ready','working','waiting','unknown','exited'];if(!states.includes(wanted))stop(`Wait for one of: ${states.join(', ')}.`);const {page}=await connect();let now;await until(options,`${name} is ${wanted}`,async()=>{now=await terminal(page,name);return now.state===wanted;},()=>`It is ${now.state}. Look at it with: read "${name}"`);return now;},
 async 'wait-for'([selector],options){const {page}=await connect(),found=page.locator(selector??stop('Give a selector.')).first();await until(options,`${selector} ${options.gone?'is gone':'can be seen'}`,async()=>await found.isVisible()!==!!options.gone);return {[options.gone?'gone':'visible']:selector};},
};
try{
 const {options,words}=parse(process.argv.slice(2)),name=words.shift();
 if(options.help||!name){console.log(HELP);process.exit(name||options.help?0:1);}
 if(!Object.hasOwn(commands,name))stop(`There is no command "${name}".`,`There is: ${Object.keys(commands).join(', ')}`);
 console.log(JSON.stringify(await commands[name](words,options),null,1));process.exit(0);
}catch(error){
 console.error(`tx-drive: ${error instanceof Problem?error.message:String(error.message??error).replace(/\x1b\[[\d;]*m/g,'').split('\n').slice(0,6).join('\n  ')}${error.next?`\n  ${error.next}`:''}`);process.exit(1);
}

import {invoke} from '@tauri-apps/api/core';
import {createDialog,labelledInput} from './ui';
import type {Account,AccountList} from './account-form';
type Reply={state:string;version?:string|null};
type Hooks={pick:()=>Promise<string|undefined>;open:(path:string,accountId:string,view:'chat'|'terminal')=>Promise<void>;closed?:()=>void};
const FIRST_FOLDER='My first project';
/** Closing waits for process cleanup, including a late begin. */
export function openEasySetup(hooks:Hooks){
 const id=crypto.randomUUID(),body=document.createElement('div');body.className='easy-setup';
 const stage=document.createElement('div'),status=document.createElement('p'),controls=document.createElement('div'),close=document.createElement('button');
 status.id='easy-setup-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');controls.className='easy-setup-controls';close.id='easy-setup-close';close.textContent='Cancel';close.type='button';body.append(stage,status,controls,close);
 let ended=false,stopping=false,busy=false,account:Account|undefined,path='',provider:'claude'|'codex'='claude',view:'chat'|'terminal'='chat';
 let beginError=false;const ready=invoke('easy_setup_begin',{id}).catch(()=>{beginError=true;});
 const dialog=createDialog({id:'easy-setup-dialog',title:'Set up your first AI',description:'Claude or Codex, on this Windows PC. Your plan’s limits still apply. Grok is opened later from Agents.',body,actions:[],dismissible:false,onClose:()=>{if(!ended)void stop();}});
 const alive=()=>!ended&&!stopping;
 const who=()=>provider==='claude'?'Claude':'Codex';
 const cli=()=>provider==='claude'?'Claude Code':'Codex';
 function message(text:string){status.textContent=text;}
 function paint(title:string,detail:string){stage.replaceChildren();const h=document.createElement('h3'),p=document.createElement('p');h.tabIndex=-1;h.textContent=title;p.textContent=detail;stage.append(h,p);controls.replaceChildren();message('');h.focus();}
 function button(label:string,key:string,run:()=>Promise<void>|void){const b=document.createElement('button');b.type='button';b.id=key;b.textContent=label;b.onclick=()=>void task(run);controls.append(b);return b;}
 async function task(run:()=>Promise<void>|void){if(!alive()||busy)return;busy=true;controls.inert=true;stage.setAttribute('aria-busy','true');try{await ready;if(beginError)throw Error('begin');if(alive())await run();}catch{if(alive())message(beginError?'Could not start setup. Click Cancel, then open Set up Claude or Codex again.':'Could not finish this step. Click the same button again, or click Cancel.');}finally{busy=false;controls.inert=false;stage.removeAttribute('aria-busy');}}
 async function stop(){if(ended||stopping)return;stopping=true;controls.inert=true;close.disabled=true;message('Stopping setup… This usually takes a few seconds.');await ready;
  try{if(!beginError)await invoke('easy_setup_cancel',{id});ended=true;dialog.destroy();hooks.closed?.();}
  catch{stopping=false;controls.inert=false;close.disabled=false;message('Could not confirm that setup stopped. Click Cancel again.');}
 }
 close.onclick=()=>void stop();dialog.element.addEventListener('cancel',e=>{e.preventDefault();void stop();});
 async function step(action:string,confirmed=false){return await invoke<Reply>('easy_setup_step',{id,accountId:account!.id,action,confirmed})??{state:'unknown'};}
 async function choose(p:'claude'|'codex'){
  provider=p;message('Preparing setup… TX is getting ready. This usually takes less than 15 seconds.');const list=await invoke<AccountList>('agent_accounts_list');if(!alive())return;
  const matches=(a:Account)=>a.provider===p&&a.runtime==='native';
  const existing=list.accounts.find(a=>matches(a)&&a.authMode==='cli-current')??list.accounts.find(a=>matches(a)&&a.authMode==='cli-isolated'&&a.id.startsWith('setup-'));
  if(existing)account=existing;
  else{
   const hasOther=list.accounts.some(a=>a.provider===p&&a.runtime==='native');
   const next:Account={id:'setup-'+crypto.randomUUID(),name:who(),provider:p,model:'',authMode:hasOther?'cli-isolated':'cli-current',runtime:'native',permissions:'normal',...(hasOther?{configDir:''}:{})};
   const saved=await invoke<AccountList>('agent_accounts_save',{account:next,revision:list.revision});
   account=saved.accounts.find(a=>a.id===next.id);if(!account)throw Error('account');
  }
  if(alive())await detect();
 }
 async function detect(){message(`Checking whether the AI is installed… TX is looking for ${who()}. This usually takes less than 15 seconds.`);const r=await step('detect');if(!alive())return;
  if(r.state==='installed'){await checkSignIn();return;}
  paint('Install '+cli(),r.state==='missing'?'This AI needs to be installed on your PC.':'Could not check. Click Check again. TX will not install over an AI that is already here.');
  if(r.state==='missing'){
   const note=document.createElement('p');note.textContent=`TX will download ${cli()} from its maker (${provider==='claude'?'claude.ai, Anthropic':'chatgpt.com, OpenAI'}) and install it. It may update itself later. TX will not ask to run as administrator. Cancel stops the download or installation, but files already installed may remain.`;stage.append(note);
   button('Install '+cli(),'easy-install',async()=>{message(`Installing… TX is installing ${cli()}. This can take up to 10 minutes.`);const r=await step('install',true);if(!alive())return;if(r.state==='installed')await checkSignIn();else{await detect();if(alive())message(`Installation did not finish. Check your internet connection and free disk space. Click Install ${cli()} again. A work PC may need help from your IT team.`);}});
  }
  button('Check again','easy-check',detect);
 }
 async function checkSignIn(){message('Checking sign-in… TX is checking whether you are signed in. This usually takes less than 15 seconds.');const r=await step('status');if(alive())showSignIn(r);}
 function showSignIn(r:Reply,failed=false){
  paint('Sign in to '+who(),r.state==='signedIn'?'You are signed in. Your plan’s limits still apply.':r.state==='signedOut'?(failed?'Sign-in did not finish. Click Sign in through browser again.':'A browser window will open for you to sign in. TX does not see your password.'):'Could not check whether you are signed in. Click Check sign-in again.');
  if(r.state==='signedIn')button('Use this sign-in','easy-use',folders);
  else if(r.state==='signedOut')button('Sign in through browser','easy-login',async()=>{message('Waiting for sign-in in your browser… TX is waiting for you to finish in the browser. This can take up to 5 minutes. You can click Cancel at any time.');const next=await step('login',true);if(!alive())return;
   if(next.state==='needsTerminal'||next.state==='signedOut')showSignIn({state:'signedOut'},true);else showSignIn(next);
  });
  button('Check sign-in again','easy-status',checkSignIn);
  // Some sign-ins need one more answer that only the AI itself can take. Without this the window would go round in circles.
  if(failed||r.state==='unknown')button(`Sign in inside ${who()} instead`,'easy-manual',folders);
  if(failed)message('Sign-in did not finish. Click Sign in through browser again.');
 }
 function folders(){
  paint('Choose where to work','The AI can read this folder. Use a small folder you trust. You can start without Git.');
  button('Browse for a folder','easy-browse',async()=>{const picked=await hooks.pick();if(alive()&&picked){path=picked;finish();}});
  button('Create an empty folder','easy-new',async()=>{const parent=await hooks.pick();if(!alive()||!parent)return;
   paint('Name your new folder','Create it in '+parent);const name=labelledInput('Folder name',{id:'easy-folder-name',placeholder:FIRST_FOLDER});stage.append(name.field);
   button('Use '+FIRST_FOLDER,'easy-default-name',async()=>{const made=await invoke<string>('easy_setup_folder',{parent,name:FIRST_FOLDER});if(alive()){path=made;finish();}});
   button('Create folder','easy-create',async()=>{if(!name.input.value.trim()){message('Enter a folder name, or click Use '+FIRST_FOLDER+'.');name.input.focus();return;}const made=await invoke<string>('easy_setup_folder',{parent,name:name.input.value.trim()});if(alive()){path=made;finish();}});
   button('Back','easy-back',folders);name.input.focus();
  });
 }
 function finish(){paint('Ready for your first question',path);const p=document.createElement('p');p.textContent=`${who()} may ask you a question first. You answer it yourself. Then type your first question. TX does not send anything for you.`;stage.append(p);
  const pick=document.createElement('fieldset'),legend=document.createElement('legend');pick.className='easy-view';legend.textContent='How do you want to see it?';pick.append(legend);
  for(const [value,name,about] of [['chat','Chat','Messages, pictures and buttons, like the Claude desktop app. Best to start with.'],['terminal','Terminal','The program itself, for people who like the command line.']] as const){
   const row=document.createElement('label'),radio=document.createElement('input'),words=document.createElement('span'),strong=document.createElement('strong'),small=document.createElement('small');radio.type='radio';radio.name='easy-view';radio.id='easy-view-'+value;radio.value=value;radio.checked=value===view;radio.onchange=()=>{view=value;};strong.textContent=name;small.textContent=about;words.append(strong,small);row.append(radio,words);pick.append(row);}
  const later=document.createElement('p');later.textContent='You can switch at any time.';stage.append(pick,later);
  button('Open '+who(),'easy-open',async()=>{const selected=account!.id;await invoke('easy_setup_cancel',{id});if(!alive())return;ended=true;dialog.destroy();hooks.closed?.();await hooks.open(path,selected,view);});
  button('Choose another folder','easy-another',folders);
 }
 paint('Choose Claude or Codex','Sign in with your Claude or ChatGPT account. You may need a paid plan. TX does not buy one for you.');
 button('Claude','easy-claude',()=>choose('claude'));button('Codex','easy-codex',()=>choose('codex'));
 dialog.open(controls.querySelector<HTMLElement>('button')!);
 void ready.then(()=>{if(beginError&&alive())message('Could not start setup. Click Cancel, then open Set up Claude or Codex again.');});
 return {close:stop};
}

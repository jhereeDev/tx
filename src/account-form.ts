import {invoke} from '@tauri-apps/api/core';
import {attachSuggestions,createDialog} from './ui';
import {isAiCommand} from './launch';
import {aiIcon} from './ai-icons';
import {SERVICES,serviceOf} from './services';
export type Account={id:string;name:string;provider:string;model:string;authMode:string;endpoint?:string;envKey?:string;configDir?:string;runtime:string;permissions?:string;hasSecret?:boolean};
export type AccountList={revision:number;accounts:Account[]};
type Options={old?:Account;list:AccountList;workspace:string;saved:(account:Account,isNew:boolean)=>void|Promise<void>;signIn:(id:string)=>void;closed?:()=>void};
export const providerName:Record<string,string>={claude:'Claude',codex:'Codex',grok:'Grok',openai:'OpenAI API',anthropic:'Anthropic API','openai-compatible':'Compatible API'};
const isCli=isAiCommand;
const slug=(name:string)=>name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48)||'account';
const unique=(wanted:string,taken:(value:string)=>boolean,join:string)=>{if(!taken(wanted))return wanted;let n=2;while(taken(`${wanted}${join}${n}`))n++;return `${wanted}${join}${n}`;};
export const runtimeOf=(workspace:string)=>{const distro=/^wsl:\/\/([^/]+)/.exec(workspace)?.[1];return distro?'wsl:'+distro:'native';};
/** Three choices for the usual case: which AI, what to call it, how to sign in. Everything else has a working default under Advanced. */
export function openAccountForm(options:Options){
 const {old}=options,accounts=options.list.accounts;let expected=options.list.revision,isNew=!old;
 const body=document.createElement('div');body.className='account-form';
 const field=(parent:HTMLElement,label:string,value='',type='text')=>{const holder=document.createElement('label');holder.className='ax-field';holder.append(label);const input=document.createElement('input');input.type=type;input.setAttribute('aria-label',label);input.value=value;holder.append(input);parent.append(holder);return input;};
 const select=(parent:HTMLElement,label:string,values:string[],value:string)=>{const holder=document.createElement('label');holder.className='ax-field';holder.append(label);const input=document.createElement('select');input.setAttribute('aria-label',label);for(const v of values){const o=document.createElement('option');o.value=o.textContent=v;input.append(o);}input.value=value;holder.append(input);parent.append(holder);return input;};
 const group=(label:string)=>{const g=document.createElement('div');g.className='account-choices';g.setAttribute('role','radiogroup');g.setAttribute('aria-label',label);body.append(g);return g;};
 const choice=(parent:HTMLElement,name:string,title:string,detail:string,run:()=>void,logo?:string)=>{const label=document.createElement('label'),input=document.createElement('input'),text=document.createElement('strong'),small=document.createElement('small');input.type='radio';input.name=name;text.textContent=title;{const mark=logo&&aiIcon(logo,16);if(mark)text.prepend(mark);}small.textContent=detail;label.append(input,text,small);parent.append(label);input.onchange=run;return {input,small};};

 const ais=group('AI');
 const claude=choice(ais,'account-ai','Claude','Claude Code',()=>pick('claude'),'claude'),codex=choice(ais,'account-ai','Codex','Codex CLI',()=>pick('codex'),'codex'),grok=choice(ais,'account-ai','Grok','Grok CLI',()=>pick('grok'),'grok'),byKey=choice(ais,'account-ai','API key','OpenRouter, OpenAI, Google and more',()=>pickService(service.value||'openrouter'));
 const keyed=document.createElement('div');keyed.className='account-key';keyed.hidden=true;body.append(keyed);
 const service=select(keyed,'Service',SERVICES.map(s=>s.id),old&&!isCli(old.provider)?serviceOf(old).id:'openrouter');for(const o of service.options)o.textContent=SERVICES.find(s=>s.id===o.value)!.name;
 const serviceHint=document.createElement('p');serviceHint.className='agents-login-help';keyed.append(serviceHint);
 const name=field(body,'Account name',old?.name??'');name.maxLength=128;
 const logins=group('Sign-in');
 const fresh=choice(logins,'account-login','New sign-in','For another account. It stays separate from the others.',()=>{auth.value='cli-isolated';update();});
 const current=choice(logins,'account-login','Use my existing login','The login already on this computer.',()=>{auth.value='cli-current';update();});
 const bypassRow=document.createElement('label');bypassRow.className='account-bypass';const bypass=document.createElement('input');bypass.type='checkbox';bypass.setAttribute('aria-label','Work without asking for permission');
 // A saved account keeps its mode. A new one asks first, unless this person already lets another account work without asking.
 bypass.checked=old?old.permissions==='bypass':accounts.some(a=>isCli(a.provider)&&a.permissions==='bypass');const bypassText=document.createElement('span');bypassRow.append(bypass,bypassText);body.append(bypassRow);

 const advanced=document.createElement('details');advanced.className='account-advanced';const summary=document.createElement('summary');summary.textContent='Advanced';advanced.append(summary);body.append(advanced);
 const provider=select(advanced,'Provider',Object.keys(providerName),old?.provider??'claude');
 const id=field(advanced,'Account ID',old?.id??'');id.disabled=!!old;
 const runtime=field(advanced,'Runtime',old?.runtime??runtimeOf(options.workspace));runtime.placeholder='native or wsl:Ubuntu-22.04';
 const auth=select(advanced,'Authentication',['cli-current','cli-isolated','api-key','env'],old?.authMode??'cli-isolated');
 const model=field(advanced,'Model',old?.model??'');model.placeholder='Default';
 const config=field(advanced,'CLI configuration folder',old?.configDir??'');config.placeholder='Chosen by TX';
 const endpoint=field(advanced,'API endpoint',old?.endpoint??''),env=field(advanced,'Environment variable',old?.envKey??''),secret=field(advanced,old?'API key (leave blank to keep existing)':'API key','','password');secret.autocomplete='off';
 const hint=document.createElement('p');hint.className='agents-login-help';body.append(hint);

 const runtimes=attachSuggestions(runtime,['native',runtimeOf(options.workspace),...accounts.map(a=>a.runtime)]);let models:ReturnType<typeof attachSuggestions>|undefined;
 const hasCurrent=()=>accounts.some(a=>a.id!==old?.id&&a.provider===provider.value&&a.authMode==='cli-current'&&a.runtime.toLowerCase()===runtime.value.trim().toLowerCase());
 let namedByUser=!!old,idByUser=!!old;
 const suggest=()=>{
  if(!namedByUser)name.value=unique(isCli(provider.value)?providerName[provider.value]:service.value==='other'?'My service':chosen().name.replace(/ \(.*/,''),v=>accounts.some(a=>a.name.toLowerCase()===v.toLowerCase()),' ');
  if(!idByUser)id.value=unique(slug(name.value),v=>accounts.some(a=>a.id.toLowerCase()===v),'-');
 };
 const pick=(value:string)=>{provider.value=value;chooseLogin();update();};
 const chosen=()=>SERVICES.find(s=>s.id===service.value)??SERVICES[0];
 const pickService=(id:string)=>{service.value=id;const s=chosen();provider.value=s.provider;auth.value='api-key';endpoint.value=s.endpoint??'';model.value='';moved();update();};
 /** A key was typed for one address. It is never sent to another. */
 const moved=()=>{secret.value='';offered=[];asked++;};let asked=0;
 let offered:string[]=[];
 const load=document.createElement('button');load.type='button';load.id='account-models';load.className='ax-button ax-button-secondary';load.textContent='Show the models';
 load.onclick=async()=>{const mine=++asked;load.disabled=true;load.textContent='Asking…';dialog?.setError('');try{const list=await invoke<string[]>('agent_models',{account:{id:id.value.trim()||'new',name:name.value.trim()||'new',provider:provider.value,model:model.value.trim(),runtime:runtime.value.trim(),authMode:'api-key',...(endpoint.value.trim()?{endpoint:endpoint.value.trim()}:{})},secret:secret.value||null})??[];if(mine!==asked)return;offered=list;update();model.focus();}catch(e){if(mine===asked)dialog?.setError(String(e).replace(/^Error: /,''));}finally{load.disabled=false;load.textContent=offered.length?`${offered.length} models found. Type to search them`:'Show the models';}};
 /** The first account of a kind normally is the login already here; later ones are other accounts. */
 const chooseLogin=()=>{if(!old&&isCli(provider.value))auth.value=hasCurrent()||accounts.some(a=>a.provider===provider.value&&a.runtime===runtime.value.trim())?'cli-isolated':'cli-current';};
 function update(){
  const cli=isCli(provider.value);
  for(const o of auth.options)o.disabled=cli?!o.value.startsWith('cli-'):o.value.startsWith('cli-');
  if(auth.selectedOptions[0]?.disabled)auth.value=cli?'cli-isolated':'api-key';
  if(!old&&auth.value==='cli-current'&&hasCurrent())auth.value='cli-isolated';
  byKey.input.checked=!cli;keyed.hidden=cli;
  // What the choice needs stands in front; the rest stays under Advanced.
  if(!cli){const other=service.value==='other';if(other)keyed.append(endpoint.parentElement!);else advanced.append(endpoint.parentElement!);if(auth.value==='api-key')keyed.append(secret.parentElement!);keyed.append(load,model.parentElement!);serviceHint.textContent=[chosen().hint,chosen().keys?`Make a key at ${chosen().keys}.`:'',endpoint.value?`TX sends it only to ${endpoint.value}.`:''].filter(Boolean).join(' ');}
  else advanced.append(model.parentElement!,endpoint.parentElement!,secret.parentElement!);
  model.placeholder=cli?'Default':'For example from “Show the models”';
  load.hidden=cli||auth.value!=='api-key';
  claude.input.checked=provider.value==='claude';codex.input.checked=provider.value==='codex';grok.input.checked=provider.value==='grok';
  logins.hidden=bypassRow.hidden=!cli;fresh.input.checked=auth.value==='cli-isolated';current.input.checked=auth.value==='cli-current';
  current.input.disabled=hasCurrent();current.small.textContent=hasCurrent()?'Already added.':'The login already on this computer.';
  bypassText.textContent='Works without asking for permission';
  endpoint.parentElement!.hidden=cli;config.parentElement!.hidden=!cli||auth.value!=='cli-isolated';secret.parentElement!.hidden=cli||auth.value!=='api-key';env.parentElement!.hidden=cli||auth.value!=='env';
  hint.textContent=!cli?'The service bills each use of this key. TX keeps the key encrypted for your Windows user and never shows it again. Open it under Agents, Chat. It can read your project’s files there; it changes some only if you allow it.'
   :bypass.checked?'It can edit files and run commands without asking, so use it on projects you trust. TX peer review is not offered from a terminal in this mode.'
   :'It asks before it edits files or runs commands that can change something.';
  suggest();models?.destroy();models=attachSuggestions(model,offered.length?offered:accounts.filter(a=>a.provider===provider.value&&a.model).map(a=>a.model));
  const signIn=dialog?.element.querySelector<HTMLElement>('#agents-account-signin'),save=dialog?.element.querySelector<HTMLElement>('#agents-account-save');
  if(signIn&&save){signIn.hidden=!!old||!cli||auth.value!=='cli-isolated';save.className='ax-button ax-button-'+(signIn.hidden?'primary':'secondary');save.textContent=signIn.hidden?(old?'Save account':'Add account'):'Add without signing in';}
 }
 const store=async()=>{
  const cli=isCli(provider.value);if(!name.value.trim())throw Error('Give this account a name.');
  const account:Account={id:id.value.trim(),name:name.value.trim(),provider:provider.value,model:model.value.trim(),runtime:runtime.value.trim(),authMode:auth.value};
  if(!old&&isNew&&accounts.some(a=>a.id===account.id))throw Error('That account ID is already used. Choose another under Advanced.');
  if(cli)account.permissions=bypass.checked?'bypass':'normal';
  if(cli&&auth.value==='cli-isolated')account.configDir=config.value.trim();
  if(!cli){if(endpoint.value.trim())account.endpoint=endpoint.value.trim();if(auth.value==='env')account.envKey=env.value.trim();}
  const list=await invoke<AccountList|null>('agent_accounts_save',{account,revision:expected});if(list)expected=list.revision;
  // Saved now, so a retry after a failed key updates this account instead of reporting a duplicate.
  const first=isNew;isNew=false;const key=secret.value;secret.value='';
  try{if(key&&auth.value==='api-key')await invoke('agent_secret_put',{id:account.id,secret:key});}finally{await options.saved(account,first);}
  return account;
 };
 let dialog:ReturnType<typeof createDialog>|undefined;
 dialog=createDialog({title:old?'Edit account':'Add AI account',body,onClose:()=>{secret.value='';runtimes.destroy();models?.destroy();dialog!.destroy();options.closed?.();},actions:[
  {id:'agents-account-cancel',label:'Cancel',cancel:true},
  {id:'agents-account-save',label:'Save account',variant:'primary',run:async()=>{await store();}},
  {id:'agents-account-signin',label:'Save and sign in',variant:'primary',run:async()=>{const account=await store();setTimeout(()=>options.signIn(account.id));}}]});
 name.oninput=()=>{namedByUser=!!name.value.trim();if(!idByUser&&namedByUser)id.value=unique(slug(name.value),v=>accounts.some(a=>a.id.toLowerCase()===v),'-');};
 id.oninput=()=>{idByUser=!!id.value.trim();};service.onchange=()=>pickService(service.value);endpoint.oninput=()=>{const had=!!secret.value||offered.length>0;moved();if(had)update();};provider.onchange=()=>{moved();chooseLogin();if(!isCli(provider.value))service.value=serviceOf({provider:provider.value,endpoint:endpoint.value}).id;update();};auth.onchange=update;bypass.onchange=update;runtime.oninput=()=>{chooseLogin();update();};
 if(!old)chooseLogin();update();dialog.open(old?name:provider.value==='codex'?codex.input:provider.value==='grok'?grok.input:claude.input);
 return dialog;
}

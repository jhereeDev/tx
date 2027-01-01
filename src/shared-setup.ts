import {invoke} from '@tauri-apps/api/core';
import type {Profile} from './settings';
import type {Action} from './control';
import {createDialog} from './ui';
import './shared-setup.css';

export type Connection={name:string;label:string;command:string;args:string[];url:string;variables:string[];on:boolean};
export type Shared={rules:string[];connections:Connection[];left_out?:number};
type Ready={name:string;label:string;detail:string}&Partial<Connection>;
/** One click. Everything else is asked of an AI, so nobody has to know how a connection is written. */
const READY:Ready[]=[
 {name:'browser',label:'A browser',detail:'Your AIs open web pages and click through them. Made by Microsoft (Playwright).',command:'npx',args:['-y','@playwright/mcp@latest']},
 {name:'docs',label:'Current manuals',detail:'Your AIs look up how a library works today. Made by Context7.',command:'npx',args:['-y','@upstash/context7-mcp']},
 {name:'linear',label:'Linear',detail:'Read and write your tasks.',url:'https://mcp.linear.app/mcp'},
 {name:'notion',label:'Notion',detail:'Read and write your pages.',url:'https://mcp.notion.com/mcp'},
 {name:'sentry',label:'Sentry',detail:'See the errors your app reports.',url:'https://mcp.sentry.dev/mcp'}];
const RULES=['Answer in plain, short words.','Ask me before you delete files.','Do not commit or push without my yes.','Say “done” only for what you ran and saw work.'];
const what=(c:Partial<Connection>)=>c.url||[c.command,...c.args??[]].join(' ');
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='',cls='')=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
type Hooks={accounts?:()=>Promise<Profile[]>;signIn?:(profile:Profile,name:string)=>Promise<void>;/** AIs that are open now. They keep what they started with. */open:()=>number;/** The project's own rules, if a project is open. */project:()=>(()=>void)|undefined;notice:(message:unknown,error?:boolean)=>void};

/** Rules and connections, set once for Claude, Codex and Grok. */
export function createSharedSetup(hooks:Hooks){
 let now:Shared={rules:[],connections:[]},paint=()=>{};let accounts:Profile[]=[];const states=new Map<string,string>();let accountId='';
 const call=async(given:object)=>{if((given as {action?:string}).action!=='view')states.clear();const got=await invoke<Shared|null>('shared_setup',{given});if(got&&Array.isArray(got.rules)&&Array.isArray(got.connections))now=got;paint();return now;};
 const connect=(c:Partial<Connection>&{name:string})=>call({action:'connect',connection:{name:c.name,label:c.label??c.name,command:c.command??'',args:c.args??[],url:c.url??'',variables:c.variables??[]}});
 const load=()=>call({action:'view'});
 const check=async(name:string)=>{if(!accountId)throw Error('Choose an account first.');const id=accountId;try{const got=await invoke<{text:string}>('shared_connection_status',{name,accountId:id});states.set(id+':'+name,got?.text||'The CLI did not report a sign-in status.');}catch{states.set(id+':'+name,'TX could not check this connection; check the account and try again.');}paint();};
 function show(){
  if(document.querySelector('#shared-setup-dialog[open]'))return;
  const body=node('div','','shared-setup');let busy=false;
  const dialog=createDialog({id:'shared-setup-dialog',title:'Rules and tools for all AIs',description:'Set them once. Claude, Codex and Grok get them each time you open one.',body,actions:[{id:'shared-setup-close',label:'Close',cancel:true}],onClose:()=>{paint=()=>{};}});
  const act=async(run:()=>Promise<unknown>,focus?:string)=>{if(busy)return;busy=true;dialog.setError('');try{await run();}catch(e){dialog.setError(String(e).replace(/^Error: /,''));}finally{busy=false;if(focus)(body.querySelector<HTMLElement>(focus)??body.querySelector<HTMLElement>('input'))?.focus();}};
  const button=(text:string,label:string,run:()=>Promise<unknown>,focus?:string)=>{const b=node('button',text);b.type='button';b.setAttribute('aria-label',label);b.onclick=()=>void act(run,focus);return b;};
  const input=node('input');input.id='shared-rule';input.maxLength=300;input.placeholder='Your own rule, in one sentence';input.setAttribute('aria-label','Your own rule');input.autocomplete='off';
  const add=button('Add','Add this rule',async()=>{if(!input.value.trim())return;await call({action:'add-rule',rule:input.value});input.value='';},'#shared-rule');
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();add.click();}};
  const rules=node('section'),tools=node('section'),foot=node('p','','shared-foot');body.append(rules,tools,foot);
  const row=(check:HTMLInputElement|undefined,title:string,detail:string,side:HTMLElement[])=>{const line=node('div','','shared-row'),label=node(check?'label':'div','','shared-name');if(check)label.append(check);const words=node('span');words.append(node('strong',title));if(detail)words.append(node('small',detail));label.append(words);line.append(label,...side);return line;};
  const tick=(on:boolean,run:(want:boolean)=>Promise<unknown>)=>{const box=node('input');box.type='checkbox';box.checked=on;box.onchange=()=>void act(async()=>{try{await run(box.checked);}catch(e){box.checked=!box.checked;throw e;}});return box;};
  paint=()=>{
   const typed=document.activeElement===input,own=now.rules.filter(r=>!RULES.includes(r)),line=node('div','','shared-add');line.append(input,add);
   rules.replaceChildren(node('h3','Rules every AI follows'),...RULES.map(r=>row(tick(now.rules.includes(r),want=>call({action:want?'add-rule':'remove-rule',rule:r})),r,'',[])),...own.map(r=>row(undefined,r,'',[button('Remove',`Remove the rule: ${r}`,()=>call({action:'remove-rule',rule:r}),'#shared-rule')])),line);
   const project=hooks.project();if(project){const b=node('button','Open the rules of this project','shared-link');b.type='button';b.onclick=()=>{dialog.close();project();};rules.append(b);}
   if(typed)input.focus();
   const select=node('select');select.setAttribute('aria-label','Connection account');for(const p of accounts){const o=node('option',p.label);o.value=p.accountId!;select.append(o);}select.value=accountId;select.onchange=()=>{accountId=select.value;paint();};
   const account=accounts.find(p=>p.accountId===accountId);
   const more=READY.filter(r=>!now.connections.some(c=>c.name===r.name));
   tools.replaceChildren(node('h3','What they can use'),...(accounts.length?[select]:[node('p','Open a project and add an AI account to check its connections.')]),
    ...now.connections.map(c=>row(tick(c.on,on=>call({action:'switch',name:c.name,on})),c.label,what(c)+(c.variables.length?` · uses ${c.variables.join(', ')}`:'')+(c.url&&account?' · '+(states.get(accountId+':'+c.name)??(account.command==='codex'?'Sign-in has not been checked.':'Check /mcp inside this AI; its CLI cannot report TX connection sign-in.')):''),[...(c.url&&c.on&&account?[button('Check sign-in',`Check ${c.label} sign-in`,()=>check(c.name)),...(account.command==='codex'&&!c.variables.length?[button('Sign in',`Sign in to ${c.label} with ${account.label}`,async()=>{await hooks.signIn?.(account,c.name);states.set(account.accountId+':'+c.name,'Finish sign-in in the Codex terminal, then click Check sign-in.');paint();dialog.close();})]:[])]:[]),button('Remove',`Remove ${c.label}`,()=>call({action:'disconnect',name:c.name}),'#shared-rule')])),
    ...more.map(r=>row(undefined,r.label,r.detail+(r.command?' Downloads it from npm the first time.':' Connect it, then choose your account to check sign-in.'),[button('Connect',`Connect ${r.label}`,()=>connect(r))])),
    node('p','Something else? Tell any of your AIs, for example “Connect Figma in TX”. TX shows you what it wants to add, and you say yes or no.','shared-hint'),
    ...(now.left_out?[node('p',`${now.left_out} saved ${now.left_out===1?'entry':'entries'} could not be used and ${now.left_out===1?'is':'are'} not given to any AI.`,'shared-hint')]:[]),
    node('p','Never put a key or password here. TX cannot recognize every one.','shared-hint'),
    node('p','Grok gets these connections through its launch plugin; existing conversations keep their original tools.','shared-hint'));
   const open=hooks.open();foot.textContent=open?`Counts for AIs you open from now on. The ${open===1?'one':open} already open ${open===1?'keeps':'keep'} what ${open===1?'it':'they'} started with.`:'Counts for AIs you open from now on.';
  };
  paint();dialog.open();void act(async()=>{accounts=await hooks.accounts?.()??[];if(!accounts.some(p=>p.accountId===accountId))accountId=(accounts.find(p=>p.command==='codex')??accounts[0])?.accountId??'';await load();});
 }
 /** The same for an AI that asks. What starts a program or changes a rule is always one click of the user. */
 function actions():Action[]{
  const names=now.connections.map(c=>c.name),list:Action[]=[
   {id:'shared-rule-add',label:'Add a rule for all AIs',detail:'Every AI opened from now on reads it, in every project.',level:'confirm',args:{rule:{type:'string',required:true,max:300}},effect:g=>`“${g.rule}”`,run:async g=>{await call({action:'add-rule',rule:g.rule});return'Counts for AIs opened from now on.';}},
   {id:'connect-web',label:'Connect a web service for all AIs',detail:'Claude, Codex and Grok opened from now on can use it.',level:'confirm',args:{name:{type:'string',required:true,max:40},address:{type:'string',required:true,max:500},variable:{type:'string',max:80}},
    effect:g=>`${g.name}: ${g.address}${g.variable?`, with what is in the environment variable ${g.variable}`:''}`,run:async g=>{await connect({name:String(g.name),url:String(g.address),variables:g.variable?[String(g.variable)]:[]});return'Counts for AIs opened from now on. The user may have to sign in.';}},
   {id:'connect-program',label:'Connect a program for all AIs',detail:'It runs on this computer each time an AI opens. Say yes only if you know who made it. Arguments: one on each line.',level:'confirm',args:{name:{type:'string',required:true,max:40},program:{type:'string',required:true,max:300},arguments:{type:'string',max:800},variables:{type:'string',max:300}},
    effect:g=>`${g.name} runs: ${[g.program,...lines(g.arguments)].join(' ')}${g.variables?`, with the environment variables ${lines(g.variables).join(', ')}`:''}`,run:async g=>{await connect({name:String(g.name),command:String(g.program),args:lines(g.arguments),variables:lines(g.variables)});return'Counts for AIs opened from now on.';}}];
  if(now.rules.length)list.push({id:'shared-rule-remove',label:'Remove a rule for all AIs',level:'confirm',args:{rule:{type:'choice',choices:[...now.rules],required:true}},effect:g=>`“${g.rule}”`,run:g=>call({action:'remove-rule',rule:g.rule}).then(()=>'Removed.')});
  if(names.length)list.push({id:'connection-switch',label:'Switch a connection for all AIs',level:'confirm',args:{name:{type:'choice',choices:names,required:true},on:{type:'boolean',required:true}},effect:g=>`${g.name}: ${g.on?'on':'off'}`,run:g=>call({action:'switch',name:g.name,on:g.on}).then(()=>'Counts for AIs opened from now on.')},
   {id:'connection-remove',label:'Remove a connection for all AIs',level:'confirm',args:{name:{type:'choice',choices:names,required:true}},effect:g=>String(g.name),run:g=>call({action:'disconnect',name:g.name}).then(()=>'Removed.')});
  return list;
 }
 return {show,load,actions};
}
const lines=(v:unknown)=>String(v??'').split('\n').map(l=>l.trim()).filter(Boolean);

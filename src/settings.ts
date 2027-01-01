import {createSettingsForm} from './settings-form';
import { invoke } from '@tauri-apps/api/core';
export type Profile={id:string;label:string;command:string;args:string[];accountId?:string;login?:boolean;mcpLogin?:string;permissions?:string;/** The separate copy of the project it works in. */copy?:string;/** The folder of the project where a shell starts. */at?:string;/** The project inside the workspace it is for. Empty: the workspace itself. */work?:string};
export type Settings={version:number;updates?:{enabled:boolean};editor?:{vimMode:boolean};terminal:{scrollback:number;maxSessions:number;profiles:Profile[]};language:{enabled:boolean;command:string;args:string[]}};
export const defaults:Settings={version:1,editor:{vimMode:false},terminal:{scrollback:3000,maxSessions:8,profiles:[{id:'powershell',label:'PowerShell',command:'powershell',args:[]},{id:'cmd',label:'Command Prompt',command:'cmd',args:[]},{id:'claude',label:'Claude Code',command:'claude',args:[]},{id:'codex',label:'Codex',command:'codex',args:[]}]},language:{enabled:false,command:'tsc',args:['--lsp','--stdio']}};
/** Omit the default so older TX versions can still read the saved settings. */
export function settingsText(value:Settings){
 const saved=structuredClone(value);
 if(saved?.updates?.enabled===true&&Object.keys(saved.updates).length===1)delete saved.updates;
 return JSON.stringify(saved,null,2);
}
export function createSettings(onChange:(settings:Settings)=>void,notice:(message:unknown,error?:boolean)=>void,checkUpdates:()=>void=()=>{},/** Kept by the window, not in the settings file. */view?:{get:()=>'chat'|'terminal';set:(view:'chat'|'terminal')=>void}){
 let current=structuredClone(defaults);let expected='';let loadError=false;let busy=false;
 const dialog=document.createElement('dialog');dialog.id='settings-dialog';dialog.innerHTML='<h2>Settings</h2><p id="settings-path"></p><p id="settings-build"></p><button id="settings-update-check">Look for updates now</button><p>Editor, language support and terminal profiles.</p><div class="settings-tabs" role="tablist" aria-label="Settings view"><button id="settings-general" role="tab" aria-selected="true">General</button><button id="settings-advanced" role="tab" aria-selected="false">Advanced JSON</button></div><section id="settings-view-row" class="settings-section"><h3>Claude and Codex</h3><label class="ax-field">Open as<select id="settings-view"><option value="chat">Chat</option><option value="terminal">Terminal</option></select></label><p class="settings-hint">A change counts for every AI, also the open ones. The button at the top of an AI still switches only that one. Grok and projects in WSL stay a terminal.</p></section><div id="settings-form"></div><div id="settings-raw" hidden><textarea id="settings-json" aria-label="Settings JSON" spellcheck="false"></textarea></div><label id="settings-replace" hidden><input id="settings-replace-check" type="checkbox"> Back up the unreadable settings file before replacing it</label><p id="settings-error" role="alert"></p><div class="dialog-actions"><button id="settings-cancel">Cancel</button><button id="settings-save" class="primary">Save settings</button></div>';document.body.append(dialog);
 dialog.querySelector('#settings-update-check')!.addEventListener('click',checkUpdates);
 const text=dialog.querySelector<HTMLTextAreaElement>('textarea')!;const error=dialog.querySelector<HTMLElement>('#settings-error')!;
 void invoke<string>('build_label').then(label=>{dialog.querySelector('#settings-build')!.textContent=typeof label==='string'?label:'';}).catch(()=>{});
 let form:ReturnType<typeof createSettingsForm>|undefined;let advanced=false;
 const formHost=dialog.querySelector<HTMLElement>('#settings-form')!,viewRow=dialog.querySelector<HTMLElement>('#settings-view-row')!,viewPick=dialog.querySelector<HTMLSelectElement>('#settings-view')!;formHost.prepend(viewRow);
 function renderForm(value:Settings){form?.destroy();form=createSettingsForm(formHost,value,draft=>{text.value=settingsText(draft);});}
 function tab(raw:boolean){
  try{if(raw&&form&&!form.valid())throw Error('Fix the highlighted settings first.');if(!raw)renderForm(JSON.parse(text.value));advanced=raw;dialog.querySelector<HTMLElement>('#settings-raw')!.hidden=!raw;formHost.hidden=raw;viewRow.hidden=raw||!view;dialog.querySelector('#settings-general')!.setAttribute('aria-selected',String(!raw));dialog.querySelector('#settings-advanced')!.setAttribute('aria-selected',String(raw));error.textContent='';}catch(e){error.textContent=String(e);}
 }
 dialog.querySelector('#settings-general')!.addEventListener('click',()=>tab(false));dialog.querySelector('#settings-advanced')!.addEventListener('click',()=>tab(true));
 dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
 const load=async()=>{try{const data=await invoke<{path:string;text:string}>('read_settings');const text=data.text.trim()?data.text:JSON.stringify(defaults);current=JSON.parse(text);expected=data.text;loadError=false;dialog.querySelector('#settings-path')!.textContent=data.path;onChange(current);}catch(e){loadError=true;notice(e,true);error.textContent=String(e);}};
 dialog.querySelector('#settings-cancel')!.addEventListener('click',()=>{if(!busy)dialog.close();});
 dialog.querySelector('#settings-save')!.addEventListener('click',async()=>{if(busy)return;busy=true;try{if(!advanced&&form&&!form.valid())throw Error('Fix the highlighted settings first.');if(loadError&&!dialog.querySelector<HTMLInputElement>('#settings-replace-check')!.checked)throw new Error('Confirm replacement of the unreadable settings file before saving.');JSON.parse(text.value);if(loadError){const backup=await invoke<string|null>('archive_user_file',{recovery:false});if(backup)notice(`Previous settings backed up to ${backup}`);const fresh=await invoke<{text:string}>('read_settings');expected=fresh.text;loadError=false;}const data=await invoke<{path:string;text:string}>('write_settings',{text:settingsText(JSON.parse(text.value)),expected});expected=data.text;current=JSON.parse(data.text);onChange(current);if(view&&viewPick.value!==view.get())view.set(viewPick.value as 'chat'|'terminal');dialog.close();notice('Settings saved. New sessions use the updated profiles.');}catch(e){error.textContent=String(e);}finally{busy=false;}});
 const change=async(next:(now:Settings)=>Settings)=>{
  if(busy)throw Error('Wait for settings to finish saving.');busy=true;
  try{
   await load();if(loadError)throw Error('Open Settings and repair the unreadable file first.');
   const value=next(structuredClone(current));
   const data=await invoke<{text:string}>('write_settings',{text:settingsText(value),expected});
   expected=data.text;current=JSON.parse(data.text);onChange(current);
  }finally{busy=false;}
 };
 return {load,get:()=>current,change,setVimMode:(enabled:boolean)=>change(now=>({...now,editor:{vimMode:enabled}})),open:async()=>{await load();text.value=settingsText(current);if(!loadError)error.textContent='';dialog.querySelector<HTMLElement>('#settings-replace')!.hidden=!loadError;dialog.querySelector<HTMLInputElement>('#settings-replace-check')!.checked=false;renderForm(current);advanced=false;formHost.hidden=false;viewRow.hidden=!view;if(view)viewPick.value=view.get();dialog.querySelector<HTMLElement>('#settings-raw')!.hidden=true;dialog.querySelector('#settings-general')!.setAttribute('aria-selected','true');dialog.querySelector('#settings-advanced')!.setAttribute('aria-selected','false');dialog.showModal();}};
}

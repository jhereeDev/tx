import {displayRecoveryNotice} from './display-recovery';
import {openEasySetup} from './easy-setup';
import {createUpdates} from './updates';
import {createWhatsNew} from './whats-new';
import {bindContextMenu,openContextMenu,contextMenuOpen,type ContextEntry} from './context-menu';
import { invoke, Channel, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {createTerminals} from './terminals';
import {defaultView,hasView,setAllViews,setView} from './ai-chat';
import {createTerminalContinuity} from './terminal-continuity';
import {createSettings} from './settings';
import {createFresh} from './fresh';
import {createFinished} from './finished';
import {createRecovery} from './recovery';
import {createAiList,task} from './ai-list';
import {createGroups} from './groups';
import {createRemote} from './remote';
import {createMachines,type Bridge} from './machines';
import {createPlan} from './plan';
import {aiIcon} from './ai-icons';
import {uiIcon,iconButton} from './ui-icons';
import {fileIcon} from './icons';
import {createExplorer} from './explorer';
import {attachSuggestions,createMenu,type MenuItem} from './ui';
import type { SourceEditor } from './source-view';
import { initLayout } from './layout';
import {createDialog} from './ui';
import {createPalette,type Command} from './palette';
import {createControl,fromCommands,type Action} from './control';
import {createToasts} from './toasts';
import {createResume} from './resume';
import {createAwake} from './awake';
import {recentProjects,rememberProject,forgetProject,plainPath,projectName,projectPlace} from './projects';
import {isAi,launchSet,chooseLaunch,includeInLaunch,isAiCommand} from './launch';
import {loadSession,saveSession,reopens,setReopens,sameTerminal,type SavedTerminal} from './session';
import {createTalk} from './talk';
import {createSince} from './since';
import {createUsage,clock as atTime} from './usage';
import {quietText} from './quiet';
import {createSearchAll} from './search-all';
import {createBoard} from './board';
import {createAsks} from './asks';
import {fillLong,resetLong} from './long-list';
import {openAccountForm,type AccountList} from './account-form';
import {createResult} from './result-page';
import {createUsageOverview} from './usage-overview';
import {createGit} from './git-view';
import {createLineNotes} from './line-notes';
import {createChallenge} from './challenge';
import {createRecords} from './task-records';
import {createSetup,newProject,setTalksHere,talksHere} from './setup';
import {createCopies} from './copies';
import {createRace} from './race';
import {inProject} from './links';
import {guide,nextStep,type Step} from './next';
import {createSharedSetup} from './shared-setup';
import {createUndo} from './undo';
import {createFileGuard} from './file-guard';
import {createSecrets} from './secrets';
import {createLocal} from './local';
import {openDeepgram} from './live-speech';
import {createReader} from './reader';
import {createBuilds} from './builds';
import {createPullRequests,watchOpened} from './pull-requests';
import {createRecording} from './recording';
import {createSite,quoted,siteAddress} from './site';
import {getCurrentWebview} from '@tauri-apps/api/webview';
import './style.css';
import './theme.css';
import './look.css';
import './responsive.css';
import txIcon from './assets/tx.png';

type Entry = { name: string; path: string; directory: boolean };
type Change = { status: string; path: string };
type Lifecycle = { kind: 'closed'; exit_code: number } | { kind: 'error'; message: string };
const desktop = isTauri();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
$('app').innerHTML = `
<header class="topbar"><span class="app-name"><img src="${txIcon}" alt="TX" width="22" height="22"></span><button id="new-project">New Project…</button><button id="open-workspace">Open Folder…</button><button id="open-wsl">Open WSL…</button><button id="save-file" disabled>Save</button><button id="quick-open" disabled>Go to File… <kbd>Ctrl P</kbd></button><button id="web-preview-open">Site preview</button><button id="settings-open" title="Settings JSON">⚙ Settings</button><button id="workspace-name" class="workspace-crumb">No project open</button><button id="toggle-sidebar" title="Toggle explorer (Ctrl+B)" aria-label="Toggle explorer">Explorer</button><button id="toggle-terminal" title="Toggle terminal (Ctrl+J)" aria-label="Toggle terminal">Terminal</button></header>
<div id="wsl-connection" role="alert" hidden><span id="wsl-connection-message"></span> <button id="wsl-reconnect">Reconnect</button></div>
<div id="save-warnings" role="alert" hidden></div>
<div class="with-rail"><nav id="group-rail" class="rail" aria-label="Projects" hidden></nav><main class="layout" id="layout"><aside class="sidebar" id="sidebar"><div id="group-head" class="group-head" hidden></div><div id="ai-list" class="ai-list" aria-label="AIs" hidden></div><div class="section-head"><span>EXPLORER</span><button id="open-folder" title="Open folder" aria-label="Open folder">…</button></div><div class="sidebar-tabs"><button id="files-tab" class="selected">Files</button><button id="changes-tab">Changes <span id="change-count">0</span></button><button id="refresh" title="Refresh explorer" aria-label="Refresh workspace">↻</button></div><div class="explorer-actions"><button id="new-file" title="New file">+ File</button><button id="new-folder" title="New folder">+ Folder</button><button id="search-workspace" title="Search project (Ctrl+Shift+F)">⌕ Search</button><button id="search-all" title="Search everything">Search everything</button></div><div id="since-bar" class="since-bar" hidden></div><div id="directory-path" class="directory-path"></div><div id="file-list" class="file-list"><p class="aside-note">No project open.</p></div></aside>
<div id="sidebar-resize" class="splitter vertical" role="separator" tabindex="0" aria-label="Resize explorer" aria-orientation="vertical"></div>
<section class="workbench"><section class="source-panel"><div id="editor-tabs" class="editor-tabs" role="tablist" aria-label="Open files"></div><div class="source-bar"><span id="source-title">Editor</span><span id="file-mode"></span><button id="language-enable" title="Start configured language server">Language</button><button id="send-context" disabled>Send context</button><button id="compare-file" disabled>Compare</button><button id="save-as" disabled>Save As…</button><button id="copy-file" disabled title="Copy the active buffer">Copy my version</button><button id="reload-file" disabled title="Reload the active file from disk">Reload</button><button id="viewer-only" disabled>Viewer only</button><button id="preview-file" disabled title="Toggle rendered preview">Preview</button></div>
<div id="review-bar" hidden><span id="review-stats"></span><span id="review-position"></span><span class="spacer"></span><button id="review-previous" title="Previous change (Shift+F3)">Previous</button><button id="review-next" title="Next change (F3)">Next</button><button id="review-note" title="Say what is wrong at this line. You can also click a line number.">Comment</button><button id="review-send" hidden></button><button id="review-open">Open file</button><button id="review-stage">Accept</button><button id="review-revert">Revert…</button></div>
<div id="welcome"><div class="welcome-main"><h1><img class="welcome-logo" src="${txIcon}" alt="TX" width="56" height="56"></h1><p id="welcome-text">Your AIs and your files, side by side. Set up Claude or Codex to begin.</p><div class="welcome-actions"><button id="welcome-open" class="primary">Open a project</button><button id="welcome-new">New project</button><button id="welcome-launch" hidden>Launch AIs <kbd>F10</kbd></button></div></div><div id="project-setup" hidden></div><div id="welcome-recent"></div><dl class="shortcuts"><dt>Command palette</dt><dd><kbd>Ctrl Shift P</kbd></dd><dt>Go to file</dt><dd><kbd>Ctrl P</kbd></dd><dt>Send selection to an AI</dt><dd><kbd>Ctrl L</kbd></dd><dt>Projects</dt><dd><kbd>F9</kbd></dd></dl></div>
<div id="editor-surface" hidden><div id="source"></div><section id="preview-pane" hidden><div class="preview-label">STATIC PREVIEW · scripts and external assets disabled</div><iframe id="preview-frame" title="File preview" sandbox="" referrerpolicy="no-referrer"></iframe></section></div></section>
<div id="terminal-resize" class="splitter horizontal" role="separator" tabindex="0" aria-label="Resize terminal" aria-orientation="horizontal"></div>
<section class="terminal-panel" id="terminal-panel"><div class="terminal-toolbar"><div class="terminal-heading"><strong>TERMINAL</strong><span id="session-state">Stopped</span></div><div class="terminal-actions"><label class="sr-only" for="profile">Terminal profile</label><select id="profile"><option value="powershell">PowerShell</option><option value="cmd">Command Prompt</option><option value="claude">Claude Code</option><option value="codex">Codex</option></select><button id="start-terminal" disabled title="New terminal">Start session</button><button id="copies-open">Separate copies…</button><button id="watch-terminal">Watch all AIs</button><button id="grid-terminal">Grid</button><button id="split-terminal" title="Split terminals side by side">◫</button><button id="stack-terminal" title="Split terminals vertically">⊟</button><button id="stop-terminal" disabled>Stop</button><div id="layout-picker" role="group" aria-label="How the AIs are shown" hidden><button data-layout="watch" title="Every AI as a card. Click one to open it.">Watch all</button><button data-layout="grid" title="All terminals side by side">Grid</button><button data-layout="none" title="One AI at a time, the others as tabs">One</button></div><button id="challenge-open">Challenge</button><button id="talk-toggle" aria-pressed="false">AIs can talk</button><button id="talk-log" hidden>Messages</button><button id="terminal-handoff" title="Checkpoints and switching AI">Switch AI</button><button id="insert-handoff" hidden>Insert handoff</button><button id="maximize-terminals" aria-label="Maximize terminals" title="Maximize terminals" aria-pressed="false">⛶</button><button id="hide-terminal" title="Hide terminal (session keeps running)" aria-label="Hide terminal">×</button></div></div><div id="terminal-tabs" class="terminal-tabs" role="tablist" aria-label="Terminal sessions"></div><div class="terminal-body"><div id="terminal"></div><div id="terminal-empty"><span>Select a shell or agent, then start a session.</span></div></div><div class="terminal-foot"><span id="session-detail">No active session</span><span id="terminal-profile-detail">Profiles configured in Settings</span></div></section></section></main></div>
<footer class="statusbar"><button id="status-project" title="Projects (F9)">TX</button><button id="status-branch" title="Git changes (F7)" hidden></button><span id="runtime-status">Local</span><span id="notice" role="status">${desktop ? 'Open a folder to begin.' : 'Browser preview — open the desktop app for files and terminal.'}</span><button id="status-next" hidden></button><button id="status-news" hidden></button><button id="status-team" hidden></button><button id="status-usage" hidden></button><span id="status-ai"></span><button id="status-finished" hidden></button><span id="cursor-position"></span><span id="render-time" hidden></span><span class="status-keys"><button data-key="F4">F4 Lazygit</button><button data-key="F6">F6 Zoom</button><button data-key="F7">F7 Review</button><button data-key="F8">F8 Next AI</button><button data-key="F9">F9 Projects</button><button data-key="F10">F10 Launch AIs</button></span><time id="status-clock"></time></footer>
<dialog id="wsl-dialog"><h2>Open a WSL project</h2><label>Distribution <select id="wsl-distro"></select></label><label>Linux folder <input id="wsl-path" value="/home/" placeholder="/home/you/project" spellcheck="false"></label><p>Files, Git and agent processes run inside this distribution.</p><p id="wsl-error" role="alert"></p><div class="dialog-actions"><button id="wsl-cancel">Cancel</button><button id="wsl-open" class="primary">Open project</button></div></dialog>
<dialog id="search-dialog"><input id="search-input" aria-label="Search project" placeholder="Search file contents…"><button id="search-run">Search</button><p id="search-status"></p><div id="search-results"></div></dialog>
<dialog id="file-dialog"><h2 id="file-dialog-title">File operation</h2><input id="file-path-input" aria-label="File path"><p id="file-dialog-error" role="alert"></p><div class="dialog-actions"><button id="file-dialog-cancel">Cancel</button><button id="file-dialog-submit" class="primary">Create</button></div></dialog>
<dialog id="compare-dialog"><h2>Disk version ↔ Your version</h2><div id="compare-editors"></div><div class="dialog-actions"><button id="compare-close">Keep editing</button><button id="compare-reload">Use disk version</button><button id="compare-save">Save my version over disk</button></div><p id="compare-error" role="alert"></p></dialog>
<dialog id="restore-dialog"><h2>Restore your previous workspace?</h2><p id="restore-info"></p><p id="restore-error" role="alert"></p><div class="dialog-actions"><button id="restore-no">Start fresh</button><button id="restore-yes" class="primary">Restore workspace and drafts</button></div></dialog>
<dialog id="media-dialog"><h2 id="media-title"></h2><div id="media-content"></div><div class="dialog-actions"><button id="media-edit">Open in editor</button><button id="media-close">Close</button></div></dialog>
<dialog id="quick-dialog"><input id="quick-input" aria-label="Find file" placeholder="Search file names…" autocomplete="off"><div id="quick-results"></div><p id="quick-status"></p></dialog>
<dialog id="discard-dialog"><h2>Discard unsaved changes?</h2><p id="discard-description"></p><div class="dialog-actions"><button id="discard-yes">Discard</button><button id="discard-no" class="primary">Keep editing</button></div></dialog>
<dialog id="copy-dialog"><h2>Your unsaved version</h2><p>Select and copy this text before reloading.</p><textarea id="copy-text" readonly aria-label="Your unsaved version"></textarea><button id="copy-close">Close</button></dialog>
<dialog id="close-dialog"><h2>Save changes before closing?</h2><p id="close-description"></p><div class="dialog-actions"><button id="close-keep" class="primary" hidden>Keep running</button><button id="close-save">Save all</button><button id="close-discard">Discard changes</button><button id="close-cancel">Cancel</button></div></dialog>`;

// Keep infrequent commands in keyboard-accessible dropdowns; preserve stable action IDs.
const topbar=document.querySelector<HTMLElement>('.topbar')!;
function commandMenu(id:string,label:string,actions:string[]) {
 const menu=document.createElement('details');menu.id=id;menu.className='command-menu';
 const summary=document.createElement('summary');summary.id=id+'-toggle';summary.textContent=label;summary.setAttribute('aria-label',label+' menu');
 const list=document.createElement('div');list.className='command-list';
 for(const action of actions)list.append($(action));menu.append(summary,list);
 menu.addEventListener('toggle',()=>{if(menu.open)for(const other of document.querySelectorAll<HTMLDetailsElement>('.command-menu'))if(other!==menu)other.open=false;});
 list.addEventListener('click',e=>{if((e.target as HTMLElement).closest('button:not(:disabled)'))menu.open=false;});
 menu.addEventListener('keydown',e=>{
  if(e.key==='Tab'){menu.open=false;return;}
  if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&menu.parentElement===topbar){e.preventDefault();const menus=[...topbar.querySelectorAll<HTMLDetailsElement>(':scope > .command-menu')];const next=menus[(menus.indexOf(menu)+(e.key==='ArrowRight'?1:-1)+menus.length)%menus.length];menu.open=false;next.open=true;next.querySelector<HTMLElement>('summary')?.focus();return;}
  if(e.key==='Escape'){e.preventDefault();menu.open=false;summary.focus();return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
  e.preventDefault();menu.open=true;const items=[...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const i=items.indexOf(document.activeElement as HTMLButtonElement),next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(i+1)%items.length:(i-1+items.length)%items.length;items[next]?.focus();
 });
 return menu;
}
const vimToggle=document.createElement('button');vimToggle.id='vim-mode';vimToggle.textContent='Vim keybindings';vimToggle.setAttribute('aria-pressed','false');topbar.append(vimToggle);
const shortcutButton=document.createElement('button');shortcutButton.id='keyboard-help';shortcutButton.textContent='Keyboard shortcuts';topbar.append(shortcutButton);
for(const [id,label] of [['new-window','New window'],['open-recent','Projects…'],['close-project','Close project'],['launch-choose','Choose AIs to launch…']] as const){const b=document.createElement('button');b.id=id;b.textContent=label;topbar.append(b);}
const fileActionsMenu=commandMenu('file-actions','File',['new-window','new-project','open-workspace','open-wsl','open-recent','close-project','new-folder','save-as','reload-file','compare-file','copy-file']);
const viewMenu=commandMenu('view-actions','View',['viewer-only','web-preview-open','toggle-sidebar','toggle-terminal','language-enable','vim-mode','keyboard-help']);
{const label=document.createElement('span');label.textContent='Switch AI';$('terminal-handoff').setAttribute('aria-label','Switch AI');$('terminal-handoff').replaceChildren(uiIcon('swap'),label);}
const terminalMenu=commandMenu('terminal-actions','Terminal',['launch-choose','copies-open','watch-terminal','grid-terminal','split-terminal','stack-terminal','stop-terminal']);
topbar.append(fileActionsMenu,viewMenu,terminalMenu);
$('stop-terminal').textContent='Stop this terminal';$('split-terminal').textContent='Split side by side';$('stack-terminal').textContent='Split vertically';
$('settings-open').textContent='Settings';$('quick-open').textContent='Go to file…';
document.querySelector('.source-bar')!.insertBefore($('save-file'),$('send-context'));
topbar.replaceChildren(document.querySelector('.app-name')!,fileActionsMenu,viewMenu,terminalMenu,$('workspace-name'),$('quick-open'),$('settings-open'));
document.addEventListener('pointerdown',e=>{for(const menu of document.querySelectorAll<HTMLDetailsElement>('.command-menu'))if(!menu.contains(e.target as Node))menu.open=false;});
const help=document.createElement('dialog');help.id='keyboard-dialog';help.innerHTML='<h2>Keyboard shortcuts</h2><dl class="shortcuts"><dt>Command palette</dt><dd>Ctrl Shift P</dd><dt>Send selection to an AI</dt><dd>Ctrl L</dd><dt>New window / Projects</dt><dd>Ctrl Shift N / F9</dd><dt>Launch AIs / Next AI</dt><dd>F10 / F8</dd><dt>Zoom terminal / Review changes</dt><dd>F6 / F7</dd><dt>Lazygit</dt><dd>F4</dd><dt>Next / previous change in a review</dt><dd>F3 / Shift F3</dd><dt>Go to file / Save</dt><dd>Ctrl P / Ctrl S</dd><dt>Project search</dt><dd>Ctrl Shift F</dd><dt>Explorer / Terminal</dt><dd>Ctrl B / Ctrl J</dd><dt>Vim: insert / normal</dt><dd>i / Escape</dd><dt>Vim: move / word</dt><dd>h j k l / w b</dd><dt>Vim: visual / visual line</dt><dd>v / V</dd><dt>Vim: delete line / undo</dt><dd>dd / u</dd><dt>Vim: search / next</dt><dd>/ / n</dd><dt>Vim: save current file</dt><dd>:w Enter</dd></dl><p>Enable Vim keybindings in View. This is Vim-style editing, not a Neovim runtime or plugin host. Terminal keys belong to the running program, except F4, F6 to F10 and Ctrl Shift P.</p><button id="keyboard-close">Close</button>';document.body.append(help);
$('keyboard-help').onclick=()=>help.showModal();$('keyboard-close').onclick=()=>help.close();

const collapseFolders=document.createElement('button');collapseFolders.id='collapse-folders';collapseFolders.textContent='Collapse all';collapseFolders.title='Collapse folders';document.querySelector('.explorer-actions')!.append(collapseFolders);
collapseFolders.onclick=()=>void explorer.collapse();
$('directory-path').tabIndex=0;$('directory-path').setAttribute('role','button');$('directory-path').title='Show workspace root';
$('directory-path').onclick=()=>{explorerBase='';directory='';void refresh();};
$('directory-path').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('directory-path').click();}};
function decorateDialog(dialog:HTMLDialogElement){
 if(dialog.dataset.decorated)return;dialog.dataset.decorated='true';
 const heading=dialog.querySelector('h2');if(heading){heading.id ||= dialog.id+'-heading';dialog.setAttribute('aria-labelledby',heading.id);}
 dialog.classList.add('ax-dialog');
 for(const button of dialog.querySelectorAll<HTMLButtonElement>('.dialog-actions button'))button.classList.add('ax-button',button.classList.contains('primary')?'ax-button-primary':'ax-button-secondary');
}
for(const dialog of document.querySelectorAll<HTMLDialogElement>('dialog'))decorateDialog(dialog);
new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node instanceof HTMLDialogElement)decorateDialog(node);}).observe(document.body,{childList:true});
let root = '', directory = '', explorerBase = '';
let sessionReady='';
/** Saved terminals that could not be reopened. They stay saved until they open or the user forgets them. */
let notReopened:SavedTerminal[]=[];
function forgetSaved(project:string,entries:SavedTerminal[]){
 if(root!==project){notice('Open that project again to forget its saved terminals.',true);return;}
 notReopened=notReopened.filter(k=>!entries.some(e=>sameTerminal(e,k)));rememberTerminals();
}
let agents:ReturnType<typeof import('./agents-view').createAgentsView>|undefined;let accountProfiles:import('./settings').Profile[]=[];
const explorer=createExplorer($('file-list'),{list:path=>invoke('list_directory',{path}),open:entry=>void showFile(entry.path,false),menu:(entry,target,event)=>void fileMenu(entry,target,event),key:(entry,event)=>fileKey(entry,event),select:path=>{directory=path;}});
const filePathSuggestions=attachSuggestions($<HTMLInputElement>('file-path-input'),[]);
let mode: 'files' | 'changes' = 'files';
let session: number | null = null;
let starting = false, switching = false, closing = false, closeGuardReady = !desktop, allowUnload = false;
let recoveryUndecided = desktop, closeInFlight = false, wslDisconnected = false, reconnecting = false;
let sourceRequest = 0, listRequest = 0;

let editor: SourceEditor | undefined, editorLoading: Promise<SourceEditor> | undefined;
const saves = new Map<string, Promise<boolean>>();
let preview = false, previewTimer = 0, previewRequest = 0, agentRefreshTimer = 0;
let quickGeneration = 0;
let quickPaths: string[] = [];
const pathKey = (path: string) => path.replaceAll('\\', '/');
function notice(message: unknown, error = false) { $('notice').textContent = String(message); $('notice').classList.toggle('error', error); }
function previewGuard() { if (desktop) return false; notice('Browser preview only. Run the Windows desktop app for workspace and terminal access.'); return true; }
const dirty = () => editor?.tabs().some(tab => tab.dirty) ?? false;
function buttons() {
  $<HTMLButtonElement>('terminal-handoff').disabled=!root;
  const running = session !== null;
  const emptyStart=$<HTMLButtonElement>('empty-start');if(emptyStart)emptyStart.disabled=!root||switching||closing;
  $<HTMLButtonElement>('wsl-reconnect').disabled = switching || closing || saves.size > 0 || languageBusy;
  (document.getElementById('profile-menu') as HTMLButtonElement|null)?.toggleAttribute('disabled', !root || switching || closing || terminals.count() >= appSettings.get().terminal.maxSessions);
  $<HTMLButtonElement>('start-terminal').disabled = !root || switching || closing || terminals.count() >= appSettings.get().terminal.maxSessions;
  $<HTMLButtonElement>('stop-terminal').disabled = !running;
  $<HTMLSelectElement>('profile').disabled = switching || closing;
  for (const id of ['open-workspace', 'open-folder', 'welcome-open', 'open-wsl', 'new-project', 'welcome-new']) $<HTMLButtonElement>(id).disabled = switching || closing;
  $<HTMLButtonElement>('close-project').disabled = !root || switching || closing;
  $<HTMLButtonElement>('quick-open').disabled = !root || switching || closing;
  $('session-state').textContent = starting ? 'Starting…' : terminals.active()?.running ? 'Running' : 'Stopped';
  $<HTMLButtonElement>('stop-terminal').disabled = !terminals.active()?.running;
  const tab = editor?.tabs().find(t => t.key === editor?.current());
  $<HTMLButtonElement>('save-file').disabled = !tab?.dirty || !!tab.reason || saves.has(tab.key) || switching || closing;
  $<HTMLButtonElement>('compare-file').disabled = !tab || tab.diff || switching || closing;
  $<HTMLButtonElement>('send-context').disabled = !tab || !running;
  $<HTMLButtonElement>('copy-file').disabled = !tab || switching || closing;
  $<HTMLButtonElement>('save-as').disabled=!tab||!!tab.reason||switching||closing||saves.size>0;
  $<HTMLButtonElement>('reload-file').disabled = !tab || saves.has(tab.key) || switching || closing;
  $<HTMLButtonElement>('viewer-only').disabled = !tab || tab.diff || switching || closing || !/\.(md|markdown|html?|svg|json|csv|txt)$/i.test(tab.path);
  $('preview-file').hidden=!tab||tab.diff||!/\.(md|markdown|html?|svg|json|csv|txt)$/i.test(tab.path);
  $<HTMLButtonElement>('preview-file').disabled = !tab || tab.diff || !/\.(md|markdown|html?|svg|json|csv|txt)$/i.test(tab.path);
}
async function ensureEditor() {
  if (!editorLoading) editorLoading = import('./source-view').then(({ createEditor }) => {
    editor = createEditor($('source'), editorChanged, (line, col) => { $('cursor-position').textContent = `Ln ${line}, Col ${col}`; });
    editor.setNoteHooks({ add: addNote, write: (id, words) => { lineNotes.write(id, words); const n = lineNotes.waiting().length; $('review-send').hidden = !n; $('review-send').textContent = `Send ${n} ${n === 1 ? 'note' : 'notes'}`; }, close: lineNotes.close, edit: lineNotes.edit, remove: lineNotes.remove });
    editor.setVim(!!appSettings.get().editor?.vimMode,()=>void saveFile(),message=>notice(message,true));
    return editor;
  }).catch(e => { editorLoading = undefined; throw e; });
  return editorLoading;
}
function editorChanged() {
  syncLanguageDocuments();
  const tabs = editor?.tabs() ?? []; const active = tabs.find(t => t.key === editor?.current());
  if(active)explorer.setActive(active.path);
  $('editor-tabs').replaceChildren();
  for (const tab of tabs) {
    const holder = document.createElement('div'); holder.className = `editor-tab${tab === active ? ' active' : ''}`;holder.dataset.editorKey=tab.key;
    const select = document.createElement('button'); select.setAttribute('role', 'tab'); select.setAttribute('aria-selected', String(tab === active));
    select.title = tab.path; select.textContent = `${tab.path.split('/').pop()}${tab.diff ? ' (diff)' : ''}${tab.dirty ? ' ●' : ''}${saves.has(tab.key) ? ' …' : ''}`;
    select.prepend(fileIcon(tab.path));
    select.onclick = () => activateFile(tab.key);bindContextMenu(select,()=>editorTabMenu(tab.key));
    const close = document.createElement('button'); close.className = 'tab-close'; close.append(uiIcon('close')); close.setAttribute('aria-label', `Close ${tab.path}${tab.diff ? ' diff' : ''}`); close.onclick = () => closeTab(tab.key);
    holder.append(select, close); $('editor-tabs').append(holder);
  }
  $('welcome').hidden = !!active; if (!active) renderWelcome(); $('editor-surface').hidden = !active;
  $('source-title').textContent = active ? `${active.path}${active.diff ? sinceKey(active.key) ? ' · changes since a checkpoint' : ' · changes against HEAD' : ''}` : 'Editor';
  $('file-mode').textContent = active?.reason || (active ? (active.eol === '\r\n' ? 'CRLF' : 'LF') : '');
  if (!active) $('cursor-position').textContent = '';
  buttons(); schedulePreview(); recovery.schedule(); paintReview();
}
/** What is opened must be seen: Accounts lies over the editor. */
function showSource(){if(agentsHost.hidden)return;agentsHost.hidden=true;agents?.close();agentsButton.setAttribute('aria-pressed','false');}
function activateFile(key: string) { showSource(); sourceRequest++; editor?.activate(key); void reloadActive(true); }
let discardPrompt: Promise<boolean> | undefined;
function confirmDiscard(path: string, action='Discard changes', title='Discard unsaved changes?'): Promise<boolean> {
  if (discardPrompt) return Promise.resolve(false);
  const dialog = $<HTMLDialogElement>('discard-dialog');
  $('discard-description').textContent = path;
  $('discard-yes').textContent=action;$('discard-no').textContent=action==='Discard changes'?'Keep editing':'Cancel';dialog.querySelector('h2')!.textContent=title;
  discardPrompt = new Promise<boolean>(resolve => {
    $('discard-yes').onclick = () => dialog.close('discard');
    $('discard-no').onclick = () => dialog.close('keep');
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'discard'), { once: true });
    dialog.returnValue = 'keep'; dialog.showModal();
  }).finally(() => { discardPrompt = undefined; });
  return discardPrompt;
}
async function closeTab(key = editor?.current()) {return key?closeEditorTabs([key]):false;}
async function closeEditorTabs(keys:string[],openedRoot=root):Promise<boolean>{
 if(closing||switching||root!==openedRoot)return false;
 const snapshots=keys.map(key=>editor?.snapshot(key)).filter((s):s is NonNullable<typeof s>=>!!s);
 if(!snapshots.length)return false;
 if(snapshots.some(s=>saves.has(s.key))){notice('Wait for these files to finish saving.',true);return false;}
 const changed=snapshots.filter(s=>s.dirty);
 if(changed.length&&!(await confirmDiscard(changed.map(s=>s.path).join('\n'))))return false;
 if(closing||switching||root!==openedRoot||snapshots.some(s=>saves.has(s.key)||editor?.snapshot(s.key)?.version!==s.version))return false;
 sourceRequest++;for(const snapshot of snapshots)editor?.close(snapshot.key);
 if(editor?.current())editor.focus();else{$('editor-tabs').tabIndex=0;$('editor-tabs').focus();}
 return true;
}
function filePathText(openedRoot:string,path:string,relative=false){
 if(relative)return path||'.';
 const linux=/^wsl:\/\/[^/]+(\/.*)$/.exec(openedRoot);
 if(linux)return linux[1].replace(/\/+$/,'')+(path?'/'+path:'');
 const separator=openedRoot.startsWith('/')?'/':'\\';
 return openedRoot.replace(/[\\/]+$/,'')+(path?separator+path.replaceAll('/',separator):'');
}
function editorTabMenu(key:string){
 const openedRoot=root,ordered=editor?.tabs().map(t=>t.key)??[],index=ordered.indexOf(key),tab=editor?.tabs().find(t=>t.key===key);
 if(!tab)return;
 const valid=()=>root===openedRoot&&!switching&&!closing&&!!editor?.snapshot(key);
 const close=(keys:string[])=>({enabled:()=>valid()&&keys.some(key=>!!editor?.snapshot(key)),run:()=>closeEditorTabs(keys,openedRoot)});
 return {label:'Editor tab actions',notice:(error:unknown)=>notice(error,true),restoreFocus:()=>{
  const holder=[...$('editor-tabs').querySelectorAll<HTMLElement>('[data-editor-key]')].find(row=>row.dataset.editorKey===key);
  if(holder)holder.querySelector<HTMLButtonElement>('[role=tab]')?.focus();else if(editor?.current())editor.focus();else{$('editor-tabs').tabIndex=0;$('editor-tabs').focus();}
 },items:[
  {id:'tab-close',label:'Close',shortcut:'Ctrl+W',...close([key])},
  {id:'tab-close-others',label:'Close Others',...close(ordered.filter(other=>other!==key))},
  {id:'tab-close-right',label:'Close to the Right',...close(ordered.slice(index+1))},
  {id:'tab-close-all',label:'Close All',...close(ordered)},
  {separator:true},
  {id:'tab-copy-path',label:'Copy Path',enabled:valid,run:()=>navigator.clipboard.writeText(filePathText(openedRoot,tab.path))}
 ] as ContextEntry[]};
}
/** Ask once about everything that leaving this project affects. */
async function leaveProject(next?: string): Promise<'here'|'window'|false> {
  if (agents?.running()) { notice('Pause or stop workflows before leaving this project.', true); return false; }
  if (saves.size) { notice('Wait for files to finish saving.', true); return false; }
  const running = terminals.sessions().filter(t => t.running || t.starting), unsaved = editor?.tabs().filter(t => t.dirty) ?? [];
  if (!root || (!running.length && !unsaved.length)) return 'here';
  const body = document.createElement('ul'); body.className = 'leave-list';
  for (const text of [...running.map(t => `${t.profile.label} will stop`), ...unsaved.map(t => `${t.path} has unsaved changes`)]) { const li = document.createElement('li'); li.textContent = text; body.append(li); }
  return new Promise(resolve => {
    let answer: 'here'|'window'|false = false;
    const stop = async () => { await terminals.dispose(); if (terminals.total()) throw Error('A terminal could not be stopped cleanly. Check it before leaving this project.'); answer = 'here'; };
    const verb = next ? 'open here' : 'close';
    const dialog = createDialog({ id: 'leave-dialog', title: next ? `Open ${projectName(next)}` : `Close ${projectName(root)}?`, description: next ? `${projectName(root)} is still in use. A new window keeps it running.` : 'Your files stay on disk.', body,
      actions: [{ id: 'leave-cancel', label: 'Cancel', cancel: true },
        ...(unsaved.length ? [{ id: 'leave-discard', label: `Discard and ${verb}`, variant: 'danger' as const, run: stop }] : []),
        { id: 'leave-here', label: unsaved.length ? `Save all and ${verb}` : `Stop and ${verb}`, variant: next ? 'secondary' as const : 'primary' as const, run: async () => { if (dirty() && !(await saveAll(true))) throw Error('Some files could not be saved.'); await stop(); } },
        ...(next ? [{ id: 'leave-window', label: 'Open in new window', variant: 'primary' as const, run: () => { answer = 'window'; } }] : [])],
      onClose: () => { dialog.destroy(); resolve(answer); } });
    dialog.open();
  });
}
/** Show the window that already has this project, if there is one. */
async function focusOpen(path: string) {
  if (path === root) return false;
  const shown = await invoke<boolean>('focus_project', { path }).catch(() => false);
  if (shown) notice(`${projectName(path)} is open in another window.`);
  return shown === true;
}
async function newWindow(path?: string) {
  if (previewGuard()) return;
  if (path && await focusOpen(path)) return;
  try { await invoke('open_window', { path }); notice(path ? `Opening ${projectName(path)} in a new window…` : 'Opening a new window…'); }
  catch (e) { notice(e, true); }
}
function forgetView() {
  directory = ''; explorerBase = ''; resetLong($('file-list')); explorer.reset(); sourceRequest++; listRequest++; quickGeneration++; quickPaths = []; editor?.clear();
  preview = false; $('preview-pane').hidden = true;
}
let projectsOpened = 0;
/** `here`: this window was started for that folder, so another one showing it must not take over. */
async function chooseWorkspace(selected?: string, here = false) {
  let openedNow = false;
  if (previewGuard() || switching || closing) return;
  if (starting || languageBusy) { notice('Wait for the terminal or language server to finish starting.', true); return; }
  if (launching) { notice('Wait for your AIs to finish opening.', true); return; }
  switching = true; buttons();
  try {
    const chosen = selected ?? await open({ directory: true, multiple: false, title: 'Open folder' });
    if (typeof chosen !== 'string') return;
    if (!here && await focusOpen(chosen)) return;
    // From the question until the switch ends, nothing can be typed that the answer did not cover.
    $('source').inert = true;
    const place = await leaveProject(chosen);
    if (!place) return;
    if (place === 'window') { switching = false; await newWindow(chosen); return 'window'; }
    if(languageClient)await disableLanguage();
    resume.leave(); race.leave(); git.leave(); await talk.leave(); await challenge.leave(); await asks.leave(); await remote.leave(); await machines.leave(); const left = await secrets.forget(); if (left) notice(left, true);
    const opened = await invoke<string>('open_workspace', { path: chosen });
    if(root!==opened)agents?.workspaceChanged();
    sessionReady = ''; openedNow = true; root = opened; wslDisconnected = false; $('wsl-connection').hidden = true; renderProfiles(appSettings.get()); forgetView(); showProject(); rememberProject(root);
    await refresh(); void startWatch(); recovery.schedule(); void loadAccountProfiles(); projectsOpened++; notice('Folder opened. Select a file to edit.'); void setup.load(); paintNext(); secrets.sweep();
    if (talksHere(root)) talkSoon = true;
    return true;
  } catch (e) { if (selected && recentProjects().some(p => p.path === selected) && /not found|no longer|does not exist|cannot find/i.test(String(e))) forgetProject(selected); notice(e, true); return false; }
  finally { switching = false; asks.stay(); $('source').inert = false; buttons(); renderWelcome(); if (openedNow) { void machines.restore(); void reopenTerminals(); void board.refresh(); void asks.refresh(); void plan.refresh(); } if (talkSoon) { talkSoon = false; void talk.follow(); } whatsNew.check(); }
}
let talkSoon = false;
async function closeProject() {
  if (previewGuard() || !root || switching || closing) return;
  if (starting || languageBusy) { notice('Wait for the terminal or language server to finish starting.', true); return; }
  if (launching) { notice('Wait for your AIs to finish opening.', true); return; }
  switching = true; buttons();
  try {
    $('source').inert = true;
    if (!(await leaveProject())) return;
    if (languageClient) await disableLanguage();
    resume.leave(); race.leave(); git.leave(); await talk.leave(); await challenge.leave(); await asks.leave(); await remote.leave(); await machines.leave(); const left = await secrets.forget(); if (left) notice(left, true);
    await invoke('close_workspace');
    // Nothing unsaved is left here, so the next start must not offer this project's old snapshot.
    sessionReady = ''; root = ''; watchGeneration++; watchAvailable = false; wslDisconnected = false; $('wsl-connection').hidden = true;
    agents?.workspaceChanged(); forgetView(); renderProfiles(appSettings.get()); showProject(); $('change-count').textContent = '0'; $('directory-path').textContent = ''; $('status-branch').hidden = true; $('file-list').innerHTML = '<p class="aside-note">No project open.</p>';
    layout.toggleTerminalMaximized(false);
    try { await recovery.discard(); } finally { recovery.enable(); } notice('Project closed.');
  } catch (e) { notice(e, true); }
  finally { switching = false; asks.stay(); $('source').inert = false; buttons(); renderWelcome(); }
}
/** Everything outside the editor that names the open project. */
let announced = '';
function showProject() {
  // Lets other windows find this one instead of opening the project twice.
  // Opening, restoring and closing all come through here, so what belongs to a project starts here.
  if (announced !== root) { announced = root; queueMicrotask(()=>{void asks.refresh();}); groups.open(); void invoke('announce_project', { path: root }).catch(() => {}); talk?.paint(); challenge?.changed(); if (site?.shown()) void site.close(); }
  const crumb = $('workspace-name'), name = root ? projectName(root) : 'No project open';
  crumb.replaceChildren(uiIcon('folder')); const strong = document.createElement('strong'); strong.textContent = name; crumb.append(strong);
  if (root) { const place = document.createElement('span'); place.textContent = projectPlace(root); crumb.append(place); }
  crumb.append(uiIcon('down')); crumb.title = root ? `${plainPath(root)}\nSwitch project (F9)` : 'Open a project (F9)';
  $('status-project').textContent = root ? name : 'TX'; $('runtime-status').textContent = root.startsWith('wsl://') ? 'WSL · ' + root.slice(6).split('/')[0] : 'Local';
  if (!root) $('status-branch').hidden = true;
  // The title is cosmetic; it must never interrupt opening a project.
  if (desktop) void Promise.resolve().then(() => getCurrentWindow().setTitle(root && localStorage.getItem('ax.recording.v1') !== 'on' ? `${name} — TX` : 'TX')).catch(() => {});
}
// Reopen the same backend while keeping all editor states and optimistic-save baselines.
async function reconnectWsl() {
  if (!root.startsWith('wsl://') || switching || closing || saves.size || languageBusy) return;
  switching = true; reconnecting = true; $('source').inert = true; buttons();
  const previousRoot = root, hadLanguage = !!languageClient;
  try {
    if (languageClient) await disableLanguage(); if(closing)return;
    const opened = await invoke<string>('open_workspace', {path: previousRoot}); if(closing)return;
    if (opened !== previousRoot) throw Error('The workspace path changed. Your buffers are retained; reopen the original folder.');
    wslDisconnected = false; $('wsl-connection').hidden = true;
    await startWatch(); if(closing)return;
    if (hadLanguage) await enableLanguage(); if(closing)return;
    await refresh(); if(closing)return; recovery.schedule(); notice('WSL reconnected. Your unsaved edits are preserved.');
  } catch (e) { notice(e, true); }
  finally { reconnecting = false; switching = false; if(!closing)$('source').inert = false; buttons(); }
}
$('wsl-reconnect').onclick = () => void reconnectWsl();
const connectionReady = desktop ? listen<{root:string;message:string}>('wsl-disconnected', ({payload}) => {
  if (payload.root !== root || closing) return;
  wslDisconnected = true; watchGeneration++; watchAvailable = false;
  $('wsl-connection-message').textContent = `WSL disconnected. Your edits are kept. ${payload.message}`;
  $('wsl-connection').hidden = false; buttons();
}).catch(e => notice(`WSL connection notifications unavailable: ${e}`, true)) : Promise.resolve();
function fileButton(label: string, detail: string, action: () => void, folder = false) {
  const b = document.createElement('button'); b.className = 'file-row'; b.title = label;
  const icon = fileIcon(label, folder);
  const text = document.createElement('span'); text.textContent = label; b.append(icon, text); b.onclick = action; return b;
}
async function refresh() {
  if (!root || wslDisconnected) return;
  const request = ++listRequest; const list = $('file-list');
  try {
    const changes = await invoke<Change[]>('git_changes').catch(e => { notice(e, true); return null; });
    if (request !== listRequest) return;
    $('change-count').textContent = changes ? String(changes.length) : '—';
    latestChanges = changes ?? []; explorer.setChanges(latestChanges); paintReview(); paintNext();
    void invoke<string>('git_branch').then(name => { if (request !== listRequest || typeof name !== 'string') return; const b = $('status-branch'); b.hidden = false; b.replaceChildren(uiIcon('branch'), `${name}${latestChanges.length ? ` · ${latestChanges.length}` : ''}`); }).catch(() => { $('status-branch').hidden = true; });
    $('directory-path').textContent = explorerBase || root.split(/[\\/]/).pop() || root; /* At the top the project's name stands in the title already. */ $('directory-path').toggleAttribute('data-root', !explorerBase);
    sinceView.paint();
    if (mode === 'changes') {
      if (sinceView.tree()) { explorer.cancel(); list.removeAttribute('role'); list.removeAttribute('aria-label'); await sinceView.fill(list, () => request === listRequest); return; }
      explorer.cancel();list.removeAttribute('role');list.removeAttribute('aria-label');
      if (!changes?.length) resetLong(list);
      if (!changes) { list.textContent = 'Git unavailable for this folder.'; return; }
      if (!changes.length) { list.textContent = 'Working tree is clean.'; return; }
      fillLong(list,changes,c=>{const row=document.createElement('div');row.className='change-row';row.dataset.change=c.status.includes('D')?'deleted':c.status==='??'||c.status.startsWith('A')?'added':'modified';row.append(fileButton(c.path,c.status,()=>void showFile(c.path,true)));const action=document.createElement('button');const staged=c.status[0]!==' '&&c.status[0]!=='?';action.textContent=staged?'−':'+';action.title=staged?'Unstage':'Stage';action.onclick=()=>void invoke('git_stage',{path:c.path,staged:!staged,workspaceRoot:root}).then(refresh).catch(e=>notice(e,true));row.append(action);return row;});
    } else {
      resetLong(list);list.setAttribute('role','tree');list.setAttribute('aria-label','Workspace files');await explorer.refresh(explorerBase);

    }
  } catch (e) { if (request === listRequest) notice(e, true); }
}
type Change2 = { text: string; original?: string };
/** What each open change tab showed, so Accept and Revert act on exactly that. */
const reviewed = new Map<string, string>();
/** Both sides when possible; the raw patch for files Git cannot show as text. */
async function readChange(path: string): Promise<Change2> {
  try {
    const data = await invoke<{ original: string; current: string; review: string } | null>('git_compare', { path });
    if (data && typeof data.current === 'string') { reviewed.delete(`${data.original}\0${data.current}`); reviewed.set(`${data.original}\0${data.current}`, data.review); while (reviewed.size > 24) reviewed.delete(reviewed.keys().next().value!); }
    if (data && typeof data.current === 'string') return { text: data.current, original: data.original };
  } catch { /* The patch below reports the real problem, if there is one. */ }
  return { text: await invoke<string>('git_diff', { path }) };
}
const reviewId = (text: string) => { const data = editor?.review(); return data && reviewed.get(`${data.original}\0${text}`); };
let latestChanges: Change[] = [];
const sinceKey = (key?: string) => /^since:([0-9a-f]+):(.*)$/s.exec(key ?? '');
/** The review bar belongs to change tabs: counts, navigation and a decision for this file. */
function paintReview() {
  const tab = editor?.tabs().find(t => t.key === editor?.current()), bar = $('review-bar');
  bar.hidden = !tab?.diff; if (!tab?.diff) return;
  paintNotes(tab.path);
  const since = sinceKey(tab.key); $('review-stage').hidden = !!since; $('review-revert').textContent = since ? 'Restore…' : 'Revert…';
  const data = editor?.review(), change = latestChanges.find(c => c.path === tab.path), at = latestChanges.findIndex(c => c.path === tab.path);
  const stats = $('review-stats'); stats.replaceChildren();
  if (data) for (const [kind, text] of [['add', `+${data.added}`], ['delete', `−${data.removed}`]]) { const e = document.createElement('b'); e.dataset.kind = kind; e.textContent = text; stats.append(e); }
  if (since) {
    $('review-position').textContent = data?.changes ? `${data.changes} ${data.changes === 1 ? 'change' : 'changes'} since the checkpoint` : 'Same as in the checkpoint';
    const seen = data && sinceView.shown(tab.key, data.original, editor?.snapshot(tab.key)?.text ?? '');
    $<HTMLButtonElement>('review-revert').disabled = !seen || switching || seen.existed === seen.exists && seen.original === seen.current; $('review-revert').title = 'Put this file back as it was in the checkpoint'; $<HTMLButtonElement>('review-open').disabled = !seen?.exists;
    for (const id of ['review-next', 'review-previous']) $<HTMLButtonElement>(id).disabled = !data?.changes;
    return;
  }
  $('review-position').textContent = !change ? 'No changes left in this file' : `${data ? `${data.changes} ${data.changes === 1 ? 'change' : 'changes'} · ` : ''}file ${at + 1} of ${latestChanges.length}`;
  const staged = !!change && change.status[0] !== ' ' && change.status[0] !== '?' && change.status[1] === ' ';
  $('review-stage').textContent = staged ? 'Accepted ✓' : data ? 'Accept' : 'Stage'; $('review-stage').title = staged ? 'Staged in Git. Click to unstage.' : 'Stage this file in Git';
  $<HTMLButtonElement>('review-stage').disabled = !change || switching; $<HTMLButtonElement>('review-revert').disabled = !change || !data || switching; $('review-revert').title = data ? '' : 'TX can only revert files it can show as text. Use Git in a terminal for this one.';
  $<HTMLButtonElement>('review-open').disabled = !!change?.status.includes('D');
  for (const id of ['review-next', 'review-previous']) $<HTMLButtonElement>(id).disabled = !data?.changes;
}
const lineNotes = createLineNotes(() => paintReview());
function paintNotes(path: string) {
  lineNotes.project(root); const lines = editor?.noteLines(), count = lineNotes.waiting().length;
  if (lines) { lineNotes.place(path, lines); editor!.showNotes(lineNotes.of(path)); }
  $<HTMLButtonElement>('review-note').disabled = !lines;
  $('review-send').hidden = !count; $('review-send').textContent = `Send ${count} ${count === 1 ? 'note' : 'notes'}`;
}
function addNote(line?: number, code = '') {
  const tab = editor?.tabs().find(t => t.key === editor?.current()); if (!tab?.diff || !editor?.noteLines()) return;
  const at = line ? { number: line, text: code } : editor.noteLine(); if (!at) return;
  if (!lineNotes.add(tab.path, at.number, at.text)) notice('There are 50 notes already. Send or remove some first.', true);
}
/** AIs in their own copy have other files, so they are not offered. */
const noteReaders = () => aiSessions().filter(t => t.running && !t.profile.copy);
async function sendNotes(id: number) {
  const list = lineNotes.waiting(), text = lineNotes.text(), own = root, to = aiSessions().find(t => t.id === id); if (!text || !to) return;
  const got = await terminals.deliver(id, text, 'Your notes', () => root === own && !switching && !closing);
  if (got === 'refused') { notice(`${to.profile.label} cannot take the notes right now. They stay here; send them when it is ready.`, true); return; }
  if (root === own) lineNotes.sent(list.map(n => n.id), to.profile.label);
  if (got === 'sent') terminals.submitted(id);
  notice(got === 'sent' ? `Sent to ${to.profile.label}.` : `The notes are in the prompt of ${to.profile.label}. Press Enter there to send them.`);
}
$('review-note').onclick = () => addNote();
$('review-send').onclick = () => {
  const list = noteReaders(); if (!list.length) { notice('No AI terminal is open. Press F10 to launch your AIs. Your notes stay here.', true); return; }
  if (list.length === 1) { void sendNotes(list[0].id); return; }
  pendingNotes = true; pendingText = ''; palette.open('Send to');
};
async function showNextChange(after: string) {
  const at = latestChanges.findIndex(c => c.path === after), rest = latestChanges.filter(c => c.path !== after && (c.status[1] !== ' ' || c.status === '??'));
  const next = rest.find(c => latestChanges.indexOf(c) > at) ?? rest[0];
  if (next) await showFile(next.path, true); else notice('Every change has been reviewed.');
}
$('review-next').onclick = () => editor?.stepChange(1); $('review-previous').onclick = () => editor?.stepChange(-1);
$('review-open').onclick = () => { const tab = editor?.snapshot(); if (tab) void showFile(tab.path, false); };
$('review-stage').onclick = async () => {
  const tab = editor?.snapshot(); if (!tab) return; const accept = $('review-stage').textContent !== 'Accepted ✓';
  try {
    const seen = reviewId(tab.text);
    // Files shown only as a patch are staged as they are; a reviewed file must match what was shown.
    if (accept && editor?.review() && !seen) throw Error('Check this change again before accepting it.');
    await invoke('git_stage', { path: tab.path, staged: accept, workspaceRoot: root, reviewed: accept ? seen : undefined }); await refresh(); if (accept) await showNextChange(tab.path); }
  catch (e) { await reloadActive(true); notice(e, true); }
};
$('review-revert').onclick = async () => {
  const tab = editor?.snapshot(), openedRoot = root; if (!tab) return; const since = sinceKey(tab.key);
  if (editor?.tabs().some(t => t.path === tab.path && !t.diff && t.dirty)) { notice(`Save or close your open edits to ${tab.path} before reverting it.`, true); return; }
  if (since) {
    const busy = aiSessions().some(t => t.status === 'working'), seen = sinceView.shown(tab.key, editor?.review()?.original ?? '', tab.text);
    const what = seen?.existed === false ? `${tab.path} was not in the checkpoint: it was created later, or Git ignored it then. Move it to .lean-ide-trash?` : `Put ${tab.path} back as it was at the checkpoint? Everything written to it since then goes, whoever wrote it. The current version is kept in .lean-ide-trash.`;
    if (!(await confirmDiscard(`${what}${busy ? ' An AI is working right now and may still expect its own version.' : ''}`, seen?.existed === false ? 'Move to trash' : 'Restore file', seen?.existed === false ? 'Remove this file?' : 'Restore this file?'))) return;
    if (root !== openedRoot || switching || closing) return;
    try {
      const kept = await invoke<string | null>('checkpoint_restore', { workspaceRoot: openedRoot, tree: since[1], path: tab.path, expected: sinceView.shown(tab.key, editor?.review()?.original ?? '', tab.text)?.review ?? '' });
      languageClient?.filesChanged([tab.path]); editor?.close(tab.key); await refresh(); await reloadActive(true);
      toasts.show({ text: `Restored ${tab.path}.${kept ? ' The previous version is in .lean-ide-trash.' : ''}`, tone: 'done' });
    } catch (e) { await reloadActive(true); notice(e, true); }
    return;
  }
  if (!(await confirmDiscard(`Put ${tab.path} back to the last commit? This removes every uncommitted change in the file, whoever made it. The current version is kept in .lean-ide-trash.`, 'Revert file', 'Revert this file?'))) return;
  if (root !== openedRoot || switching || closing) return;
  try {
    const kept = await invoke<string | null>('git_revert', { workspaceRoot: openedRoot, path: tab.path, expected: reviewId(tab.text) ?? '' });
    languageClient?.filesChanged([tab.path]); await refresh(); editor?.close(tab.key); await reloadActive(true);
    toasts.show({ text: `Reverted ${tab.path}.${kept ? ' The previous version is in .lean-ide-trash.' : ''}`, tone: 'done' }); await showNextChange(tab.path);
  } catch (e) { await reloadActive(true); notice(e, true); }
};
async function showSince(tree: string, path: string) {
  if (switching || closing) return;
  const request = ++sourceRequest, openedRoot = root, key = `since:${tree}:${pathKey(path)}`;
  try {
    const data = await sinceView.read(key, tree, path);
    if (request !== sourceRequest || root !== openedRoot || switching) return;
    const tab = editor?.snapshot(key);
    if (tab) { layout.toggleTerminalMaximized(false); activateFile(key); return; }
    if ((editor?.tabs().length ?? 0) >= 12) { notice('Close a tab before opening another (12-tab limit).', true); return; }
    const source = await ensureEditor();
    if (request !== sourceRequest || root !== openedRoot || switching) return;
    layout.toggleTerminalMaximized(false); source.open(key, data.text, pathKey(path), true, data.original); paintReview();
    notice('Showing what changed since the checkpoint.');
  } catch (e) { if (request === sourceRequest) notice(e, true); }
}
async function showFile(path: string, diff: boolean) {
  if (switching || closing) return;
  if(!diff && /\.(png|jpe?g|gif|webp|ico|pdf)$/i.test(path)){await showMedia(path);return;}
  const request = ++sourceRequest; const openedRoot = root;
  try {
    const existing = editor?.tabs().find(t => t.key === `${diff ? 'diff:' : 'file:'}${pathKey(path)}`);
    if (existing) { layout.toggleTerminalMaximized(false); activateFile(existing.key); return; }
    if ((editor?.tabs().length ?? 0) >= 12) { notice('Close a tab before opening another (12-tab limit).', true); return; }
    const result: { path: string; text: string; original?: string } = diff ? { path: pathKey(path), ...await readChange(path) } : await invoke<{ path: string; text: string }>('read_document', { path });
    if (request !== sourceRequest || root !== openedRoot || switching) return;
    if (!diff && !closeGuardReady) { notice('File editing is waiting for native close protection. Try again.', true); return; }
    const source = await ensureEditor();
    if (request !== sourceRequest || root !== openedRoot || switching) return;
    layout.toggleTerminalMaximized(false);
    showSource();
    source.open(`${diff ? 'diff:' : 'file:'}${pathKey(result.path)}`, result.text, pathKey(result.path), diff, result.original);
    notice(diff ? 'Reviewing changes since the last commit.' : 'File opened.');
  } catch (e) { if (request === sourceRequest) notice(e, true); }
}
function saveWarning(warning:string) {
        const row = document.createElement('div'); const message = document.createElement('span'); message.textContent = warning;
        const dismiss = document.createElement('button'); dismiss.textContent = 'Dismiss';
        dismiss.onclick = () => { row.remove(); $('save-warnings').hidden = !$('save-warnings').childElementCount; };
        row.append(message, dismiss); $('save-warnings').append(row); $('save-warnings').hidden = false;
}
async function saveFile(key = editor?.current(), expectedOverride?: string, leaving = false): Promise<boolean> {
  if (!key || switching && !leaving) return false;
  if (saves.has(key)) return saves.get(key)!;
  const snapshot = editor?.snapshot(key); if (!snapshot || snapshot.reason) return false;
  if (!snapshot.dirty && expectedOverride === undefined) return true;
  const savedRoot = root;
  const task = (async () => {
    try {
      const warning = await invoke<string | null>('save_file', { workspaceRoot: savedRoot, path: snapshot.path, expected: expectedOverride ?? snapshot.expected, text: snapshot.text });
      if (savedRoot === root) editor?.saved(key, snapshot.text, snapshot.doc);
      languageClient?.filesChanged([snapshot.path]);
      notice(warning || `Saved ${snapshot.path}`, !!warning);
      if(warning)saveWarning(warning);
      void refresh(); return true;
    } catch (e) { const message=`Could not save ${snapshot.path}: ${String(e)}`;notice(e, true);saveWarning(message);return false; }
    finally { saves.delete(key); editorChanged(); }
  })();
  saves.set(key, task); editorChanged(); return task;
}
async function saveAll(leaving = false) {
  for (const tab of editor?.tabs() ?? []) if ((tab.dirty || saves.has(tab.key)) && !(await saveFile(tab.key, undefined, leaving))) return false;
  return !dirty();
}
async function reloadActive(automatic = false) {
  if (switching || closing) return;
  const snapshot = editor?.snapshot(); if (!snapshot || saves.has(snapshot.key)) return;
  if (snapshot.dirty && !automatic && !(await confirmDiscard(`Reload ${snapshot.path} from disk? Your unsaved edits will be discarded.`))) return;
  if (switching || closing || saves.has(snapshot.key) || editor?.snapshot(snapshot.key)?.version !== snapshot.version) return;
  const savedRoot = root;
  try {
    const since = sinceKey(snapshot.key), isDiff = snapshot.key.startsWith('diff:') || !!since;
    const { text, original }: Change2 = since ? await sinceView.read(snapshot.key, since[1], snapshot.path) : isDiff ? await readChange(snapshot.path) : { text: await invoke<string>('read_file', { path: snapshot.path }) };
    if (savedRoot !== root || switching || saves.has(snapshot.key)) return;
    if (automatic && snapshot.dirty) {
      if (text !== snapshot.expected) notice(`${snapshot.path} changed on disk. Your edits are kept; use Copy my version before Reload.`, true);
      return;
    }
    if (text === snapshot.expected && !snapshot.dirty && (!isDiff || original === editor?.review()?.original)) return;
    if (editor?.reload(snapshot.key, text, snapshot.version, original)) notice(`Reloaded ${snapshot.path}`);
    else if (!automatic) notice('File changed while reload was pending; your edits were kept.', true);
  } catch (e) { if (savedRoot === root && editor?.current() === snapshot.key) notice(`Cannot reload ${snapshot.path}; it may have been deleted or become unavailable. Your buffer is kept. ${e}`, true); }
}
function schedulePreview() {
  clearTimeout(previewTimer); previewRequest++;
  const tab = editor?.tabs().find(t => t.key === editor?.current());
  const available = tab && !tab.diff && /\.(md|markdown|html?|svg|json|csv|txt)$/i.test(tab.path);
  $('preview-pane').hidden = !preview || !available;
  $('preview-file').classList.toggle('selected', preview && !!available);
  if (!preview || !available) return;
  const request = previewRequest;
  previewTimer = window.setTimeout(async () => {
    const data = editor?.snapshot(); if (!data) return;
    try {
      const { renderPreview } = await import('./preview');
      if (request === previewRequest) renderPreview($<HTMLIFrameElement>('preview-frame'), data.path, data.text);
    } catch (e) { if (request === previewRequest) notice(e, true); }
  }, 250);
}
function renderQuickResults() {
  const query = $<HTMLInputElement>('quick-input').value.toLowerCase(); $('quick-results').replaceChildren();
  const paths = quickPaths.filter(p => p.toLowerCase().includes(query)).slice(0, 60);
  for (const path of paths) $('quick-results').append(fileButton(path, '', () => { $<HTMLDialogElement>('quick-dialog').close(); quickGeneration++; void showFile(path, false); }));
}
async function quickOpen() {
  if (previewGuard() || !root || switching || closing) return;
  const dialog = $<HTMLDialogElement>('quick-dialog'); if (!dialog.open) dialog.showModal();
  $<HTMLInputElement>('quick-input').value = ''; $<HTMLInputElement>('quick-input').focus();
  quickPaths = []; const scan = ++quickGeneration; const folders = ['']; let visited = 0;
  $('quick-status').textContent = 'Loading file names…'; renderQuickResults();
  try {
    while (folders.length && visited < 200 && quickPaths.length < 5000 && scan === quickGeneration && dialog.open) {
      const folder = folders.shift()!; visited++;
      const data = await invoke<{ entries: Entry[]; truncated: boolean }>('list_directory', { path: folder });
      if (scan !== quickGeneration || !dialog.open) return;
      for (const entry of data.entries) {
        if (entry.directory) { if (folders.length < 500) folders.push(entry.path); }
        else quickPaths.push(pathKey(entry.path));
      }
      renderQuickResults();
    }
    if (scan === quickGeneration) $('quick-status').textContent = `${quickPaths.length} files${folders.length ? ' · scan limit reached' : ''} · Enter opens the first match · Esc closes`;
  } catch (e) { if (scan === quickGeneration) $('quick-status').textContent = String(e); }
}
let lastAgentRefresh = 0;
function availableProfiles(value:ReturnType<typeof appSettings.get>){
 value={...value,terminal:{...value.terminal,profiles:[...value.terminal.profiles,...accountProfiles]}};
 if(!root.startsWith('wsl://'))return value.terminal.profiles.filter(p=>p.command!=='shell');
 const profiles=value.terminal.profiles.filter(p=>!['powershell','cmd'].includes(p.command));
 if(!profiles.some(p=>p.command==='shell'))profiles.unshift({id:'shell',label:'Linux shell',command:'shell',args:[]});
 return profiles;
}
function renderProfiles(value:import('./settings').Settings){
 const profile=$<HTMLSelectElement>('profile'),old=profile.value;profile.replaceChildren();
 const choices=availableProfiles(value);
 for(const p of choices){const option=document.createElement('option');option.value=p.id;option.textContent=p.label;profile.append(option);}
 if(choices.some(p=>p.id===old))profile.value=old;
}
let updater:ReturnType<typeof createUpdates>|undefined;
const appSettings = createSettings(value=>{
 updater?.configure(value.updates?.enabled??true);updater?.start();
 renderProfiles(value);const enabled=!!value.editor?.vimMode;
 editor?.setVim(enabled,()=>void saveFile(),message=>notice(message,true));$('vim-mode').setAttribute('aria-pressed',String(enabled));
 $('vim-mode').textContent=enabled?'Vim keybindings ✓':'Vim keybindings';
},notice,()=>void updater?.check(true),{get:defaultView,set:view=>showAllAs(view)});
$('vim-mode').onclick=()=>void appSettings.setVimMode(!appSettings.get().editor?.vimMode).catch(e=>notice(e,true));
let continuity:ReturnType<typeof createTerminalContinuity>|undefined;
/** A checkpoint before the user's prompt, while no AI is changing files. */
const checkpointBefore=(item:import('./terminals').Item)=>item.launched&&isAiCommand(item.profile.command)&&!aiSessions().some(t=>t.status==='working')?sinceView.automatic(item.profile.label):undefined;
/** Everything TX does before a prompt of the user is sent. */
const beforePrompt=async(item:import('./terminals').Item)=>{const other=item.launched&&isAiCommand(item.profile.command)?undo.before(item):undefined;await Promise.all([checkpointBefore(item),other]);};
const terminals=createTerminals($('terminal'),$('terminal-tabs'),{canLead:t=>isAiCommand(t.profile.command)&&!t.profile.login,leads:t=>leadId()===t.id,onLead:t=>setLead(t),
 moved:()=>aiList.paint(),work:()=>groups.shown(),reveal:work=>groups.show(work),onNewTerminal:()=>start(),canStart:()=>!!root&&!switching&&!closing&&!wslDisconnected,
 onToggleMaximized:()=>{layout.toggleTerminalMaximized();fitTerminal();},isMaximized:()=>$('terminal-panel').parentElement!.classList.contains('terminal-maximized'),
 panel:()=>layout.panel(),onMovePanel:placePanel,onAlignPanel:alignment=>{unmaximize();layout.alignPanel(alignment);},onHidePanel:()=>$('hide-terminal').click(),
 canSplitAccount:item=>splitAccountProfiles(item).length>0,onSplitAccount:item=>splitAccount(item),
 openSite:url=>void site.open(url),
 watch:{lead:()=>leadId(),limit:t=>{const l=usage.limits().find(l=>l.ids.includes(t.id));return l?atTime(l.until):'';},used:t=>usage.used(t.id),pace:t=>usage.pace(t.id)},
 chat:{notice,limited:id=>usage.limits().find(l=>l.ids.includes(id))?.until,elsewhere:id=>void continuity?.continueFrom(id),mic:id=>{if(local.listening()===undefined)terminals.focus(id);local.click();},listening:()=>local.listening(),phone:()=>void remote.show(),reachable:()=>remote.on(),accounts:()=>$('agents-open').click(),room:()=>{if(agentsHost.hidden&&!editor?.tabs().length&&!$('terminal-panel').parentElement!.classList.contains('terminal-maximized')){layout.toggleTerminalMaximized(true);fitTerminal();}},openSite:url=>void site.open(url),openFile:(path,change)=>{if(!change&&/\.(html?|svg|md|markdown|csv|pdf|png|jpe?g|gif|webp)$/i.test(path))void showViewer(path);else void showFile(path,change);},
  keep:async file=>{if(file.size>10*1024*1024)throw Error('Pictures can be up to 10 MB.');const own=root,data=await new Promise<string>((done,no)=>{const reader=new FileReader();reader.onload=()=>done(String(reader.result).split(',')[1]);reader.onerror=()=>no(Error('This picture could not be read.'));reader.readAsDataURL(file);});const {path}=await invoke<{path:string}>('save_picture',{project:own,data});if(own!==root)throw Error('Another project was opened.');return quoted(path);}},
 offerCopy:(who,text)=>toasts.show({text:`${who} wants to copy ${text.length} characters: ${text.trim().replace(/\s+/g,' ').slice(0,140)}${text.trim().length>140?'…':''}`,tone:'attention',action:{label:'Copy',run:()=>void navigator.clipboard.writeText(text).catch(e=>notice(e,true))}}),picture:(item,file)=>{if(file.size>10*1024*1024){notice('Pictures can be up to 10 MB.',true);return;}const reader=new FileReader();reader.onload=()=>void givePicture(item.id,{data:String(reader.result).split(',')[1]});reader.readAsDataURL(file);},
  workspace:()=>root,checkpoint:(item,text)=>continuity?.capture(item,text),
  gridOpened:()=>layout.makeGridRoom(),notice,status:(item,previous)=>aiStatusChanged(item,previous),exited:item=>terminalExited(item),asked:item=>{board.asked(item);return beforePrompt(item);},reopen:item=>void reopenAi(item),conversation:item=>void noteConversation(item),confirm:message=>confirmDiscard(message,'Continue','Confirm terminal action'),openFile:(path,line,column)=>{const file=inProject(path,root);if(!file){notice('That file is outside the open project.',true);return;}void showFile(file,false).then(()=>{if(editor?.snapshot()?.path===file)editor.goTo(line??1,column);});},
  changed:()=>{continuity?.changed();rememberTerminals();const item=terminals.active();session=terminals.anyRunning()?item?.id??-1:null;starting=!!item?.starting;$('terminal-empty').hidden=terminals.count()>0;$('layout-picker').hidden=terminals.count()<2;for(const b of $('layout-picker').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.layout===terminals.split()));$('session-detail').textContent=`${terminals.count()} terminal tabs`;buttons();},
  activity:()=>{if(watchAvailable||!root)return;const now=Date.now();clearTimeout(agentRefreshTimer);const refreshNow=()=>{lastAgentRefresh=Date.now();void reloadActive(true);void refresh();};if(now-lastAgentRefresh>3000)refreshNow();else agentRefreshTimer=window.setTimeout(refreshNow,750);},
},appSettings.get);
const recovery=createRecovery(()=>root?{version:1,root,active:editor?.current()??'',tabs:editor?.recovery()??[]}:undefined,notice);
/** Moving a maximized panel shows it at its new place, as in VS Code. */
function unmaximize(){if($('terminal-panel').parentElement!.classList.contains('terminal-maximized')){layout.toggleTerminalMaximized(false);fitTerminal();}}
function placePanel(position:'left'|'right'|'bottom'){unmaximize();layout.movePanel(position);}
function fitTerminal(){
 terminals.fit();
 const button=$('maximize-terminals'),maximized=$('terminal-panel').parentElement!.classList.contains('terminal-maximized');
 button.setAttribute('aria-pressed',String(maximized));
 button.setAttribute('aria-label',maximized?'Restore terminal layout':'Maximize terminals');
 button.title=maximized?'Restore terminal layout':'Maximize terminals';
}
function queueResize(){terminals.fit();rememberTerminals();}
function splitAccountProfiles(item:import('./terminals').Item){
 return availableProfiles(appSettings.get()).filter(profile=>profile.accountId&&profile.accountId!==item.profile.accountId&&
  (item.profile.accountId||profile.command!==item.profile.command)&&!profile.login&&!profile.copy&&
  !terminals.sessions().some(other=>other.profile.accountId===profile.accountId&&(other.running||other.starting||other.cleanupConfirmed===false)));
}
async function splitAccount(item:import('./terminals').Item){
 if(item.removed||item.workspace!==root||switching||closing)return;
 const openedRoot=root,choices=splitAccountProfiles(item);if(!choices.length){notice('Choose another available account to split this AI terminal.',true);return;}
 const field=document.createElement('label');field.className='ax-field';field.textContent='Account for the new terminal';const select=document.createElement('select');field.append(select);
 for(const profile of choices){const option=document.createElement('option');option.value=profile.id;option.textContent=profile.label;select.append(option);}
 const dialog=createDialog({title:'Split Terminal',description:'The new terminal uses a different account and starts a new conversation.',body:field,actions:[
  {id:'terminal-split-cancel',label:'Cancel',cancel:true},
  {id:'terminal-split-start',label:'Split',run:async()=>{
   if(root!==openedRoot||switching||closing||item.removed)throw Error('The terminal or project changed.');
   const profile=splitAccountProfiles(item).find(p=>p.id===select.value);if(!profile)throw Error('That account is no longer available.');
   const fresh=await terminals.spawn(profile);if(fresh?.running&&!fresh.removed&&root===openedRoot)terminals.arrange('columns');
  }}],onClose:()=>dialog.destroy()});dialog.open(select);
}
async function start(){if(previewGuard()||!root||switching||closing)return;const profile=availableProfiles(appSettings.get()).find(p=>p.id===$<HTMLSelectElement>('profile').value);if(profile)await terminals.spawn(profile);}
async function stop(){await terminals.stop();}
const layout = initLayout({ container: $('layout'), sidebar: $('sidebar'), sidebarHandle: $('sidebar-resize'), terminal: $('terminal-panel'), terminalHandle: $('terminal-resize'), onResize: fitTerminal, onResizeEnd: queueResize });
continuity=createTerminalContinuity(terminals,$<HTMLButtonElement>('terminal-handoff'),$<HTMLButtonElement>('insert-handoff'),{
 workspace:()=>root,ready:()=>!!root&&!switching&&!closing&&!dirty()&&!saves.size&&!wslDisconnected,
 profiles:async()=>{await loadAccountProfiles();return availableProfiles(appSettings.get());},
 context:id=>`Open editor files: ${(editor?.tabs()??[]).map(t=>t.path).join(', ')||'none'}.\nRecorded work: ${JSON.stringify(records.tasks().filter(t=>t.sessionId===id).map(t=>({goal:t.request.text,scope:t.assignment?.text,state:t.state,claims:t.claims?.text,files:t.claimedFiles,openPoints:t.reason})))}`,notice,
 room:id=>usage.room(id),retire:id=>resume.cancel(id),transfer:(from,to)=>board.transfer(from,to),
 confirm:(message,yes='Continue',title='Terminal handoff')=>confirmDiscard(message,yes,title),conflict:item=>warnConflict(item),usage:label=>usage.of(label),moved:(from,to)=>board.moved(from,to)
});


for (const id of ['open-workspace', 'open-folder']) $(id).onclick = () => void chooseWorkspace();
$('open-wsl').onclick=async()=>{
 if(previewGuard()||switching||closing)return;
 const dialog=$<HTMLDialogElement>('wsl-dialog');$('wsl-error').textContent='Loading distributions…';
 $<HTMLButtonElement>('wsl-open').disabled=true;dialog.showModal();
 try{const names=await invoke<string[]>('list_wsl_distributions');const select=$<HTMLSelectElement>('wsl-distro');select.replaceChildren();for(const name of names){const option=document.createElement('option');option.value=option.textContent=name;select.append(option);}const last=[root,...recentProjects().map(p=>p.path)].map(p=>/^wsl:\/\/([^/]+)/.exec(p)?.[1]).find(name=>name&&names.includes(name));if(last)select.value=last;$('wsl-error').textContent=names.length?'':'No WSL distributions are installed.';$<HTMLButtonElement>('wsl-open').disabled=!names.length;}
 catch(e){$('wsl-error').textContent=String(e);}
};
$('wsl-cancel').onclick=()=>$<HTMLDialogElement>('wsl-dialog').close();
$('wsl-open').onclick=async()=>{
 const distro=$<HTMLSelectElement>('wsl-distro').value,path=$<HTMLInputElement>('wsl-path').value.trim();
 if(!distro||!path.startsWith('/')){$('wsl-error').textContent='Enter an absolute Linux folder, such as /home/you/project.';return;}
 $<HTMLButtonElement>('wsl-open').disabled=true;
 try{const target=`wsl://${distro}${path}`;if(root&&(terminals.anyRunning()||dirty())){$<HTMLDialogElement>('wsl-dialog').close();await chooseWorkspace(target);}else if(await chooseWorkspace(target))$<HTMLDialogElement>('wsl-dialog').close();else $('wsl-error').textContent=$('notice').textContent;}
 finally{$<HTMLButtonElement>('wsl-open').disabled=false;}
};
$('welcome-open').onclick = () => void (root ? quickOpen() : chooseWorkspace());
$('copy-file').onclick = () => { const snapshot = editor?.snapshot(); if (!snapshot) return; $<HTMLTextAreaElement>('copy-text').value = snapshot.text; $<HTMLDialogElement>('copy-dialog').showModal(); $<HTMLTextAreaElement>('copy-text').select(); };
$('copy-close').onclick = () => $<HTMLDialogElement>('copy-dialog').close();
$('save-as').onclick=()=>void fileOperation('saveas',editor?.snapshot()?.path??'');
$('save-file').onclick = () => void saveFile(); $('reload-file').onclick = () => void reloadActive();
$('settings-open').onclick=()=>void appSettings.open();
$('maximize-terminals').onclick=()=>{
 const maximized=layout.toggleTerminalMaximized();
 const button=$('maximize-terminals');
 button.setAttribute('aria-pressed',String(maximized));
 button.setAttribute('aria-label',maximized?'Restore terminal layout':'Maximize terminals');
 button.title=maximized?'Restore terminal layout':'Maximize terminals';
 terminals.active()?.term?.focus();
};
$('grid-terminal').onclick=()=>{layout.toggleTerminal(true);terminals.toggleSplit('grid');};
$('watch-terminal').onclick=()=>{layout.toggleTerminal(true);terminals.arrange('watch');};
for(const b of $('layout-picker').querySelectorAll<HTMLButtonElement>('button')){const kind=b.dataset.layout as import('./terminals').Split,label=document.createElement('span');label.textContent=b.textContent;b.setAttribute('aria-label',b.textContent!);b.replaceChildren(uiIcon(kind==='watch'?'monitor':kind==='grid'?'grid':'window'),label);b.onclick=()=>terminals.arrange(kind);}
$('split-terminal').onclick=()=>terminals.toggleSplit('columns');
$('stack-terminal').onclick=()=>terminals.toggleSplit('rows');
$('send-context').onclick=()=>{const tab=editor?.snapshot();if(tab)void terminals.send(`${tab.path}\n${editor?.selection()||tab.text}`);};
$('viewer-only').onclick=()=>{const snapshot=editor?.snapshot();if(snapshot)void showViewer(snapshot.path,snapshot.text,snapshot.dirty);};
$('preview-file').onclick = () => { preview = !preview; schedulePreview(); };
$('quick-open').onclick = () => void quickOpen();
$('toggle-sidebar').onclick = () => layout.toggleSidebar(); $('toggle-terminal').onclick = () => layout.toggleTerminal(); $('hide-terminal').onclick = () => layout.toggleTerminal(false);
$('start-terminal').onclick = () => { layout.toggleTerminal(true); void start(); }; $('stop-terminal').onclick = () => void stop();
$('refresh').onclick = () => { void refresh(); void reloadActive(true); };
for (const tab of ['files', 'changes'] as const) $(`${tab}-tab`).onclick = () => { mode = tab; $('files-tab').classList.toggle('selected', mode === 'files'); $('changes-tab').classList.toggle('selected', mode === 'changes'); void refresh(); };
$('quick-input').oninput = renderQuickResults;
$('quick-input').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); $('quick-results').querySelector<HTMLButtonElement>('button')?.click(); } };
$<HTMLDialogElement>('quick-dialog').addEventListener('close', () => quickGeneration++);
$('source').addEventListener('focusin', event => { if ((event.relatedTarget as HTMLElement | null)?.closest('#terminal')) void reloadActive(true); });
window.addEventListener('focus', () => void reloadActive(true));
window.addEventListener('beforeunload', event => { if (!allowUnload && (dirty() || saves.size)) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')||contextMenuOpen()) return;
  // These work everywhere, including inside a terminal, like tmux bindings.
  if (!event.isComposing && !event.altKey) {
    const plain = !event.ctrlKey && !event.metaKey && !event.shiftKey, combo = (event.ctrlKey || event.metaKey) && event.shiftKey ? event.key.toLowerCase() : '';
    const run = plain ? functionKeys[event.key] : combo === 'p' ? () => palette.open() : combo === 'n' ? () => void newWindow() : undefined;
    if (run) { event.preventDefault(); event.stopImmediatePropagation(); if (!event.repeat) run(); return; }
    if (event.key === 'F3' && !event.ctrlKey && !event.metaKey && !$('review-bar').hidden) { event.preventDefault(); event.stopImmediatePropagation(); editor?.stepChange(event.shiftKey ? -1 : 1); return; }
  }
  const inTerminal = !!(event.target as HTMLElement)?.closest('#terminal');
  if (inTerminal) return; // Preserve agent/shell keybindings.
  const mod = event.ctrlKey || event.metaKey; const key = event.key.toLowerCase();
  const vimEditor=appSettings.get().editor?.vimMode && !!(event.target as HTMLElement).closest('#source');
  if (event.key === 'F5' || (mod && key === 'r')) {
    if(vimEditor && key==='r' && !event.shiftKey && !event.altKey)return; // Let Vim redo handle plain Ctrl+R, never the browser.
    event.preventDefault();event.stopPropagation();notice('Use Refresh or Reload to update files without restarting your session.');return;
  }
  if(vimEditor && mod && !['s','p','j','l'].includes(key) && !(key==='f'&&event.shiftKey))return;
  if (!mod || event.altKey) return;
  if(key==='f' && event.shiftKey){event.preventDefault();openSearch();return;}
  const actions: Record<string, () => void> = { s: () => { void (event.shiftKey ? saveAll() : saveFile()); }, p: () => { void quickOpen(); }, b: () => { layout.toggleSidebar(); }, j: () => { layout.toggleTerminal(); }, w: () => closeTab(), l: () => void sendSelection() };
  if (actions[key]) { event.preventDefault(); actions[key](); }
}, true);
// Run after CodeMirror so plain Ctrl+R can redo; still cancel any browser reload it leaves unhandled.
window.addEventListener('keydown',event=>{if(event.key==='F5'||((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='r'))event.preventDefault();});
let closePrompt: Promise<boolean> | undefined;
let discardOnClose=false;
async function confirmClose(update=false): Promise<boolean> {
  if (closePrompt) return closePrompt;
  closePrompt = (async () => {
    if ((switching && !reconnecting) || saves.size) { notice('Wait for pending file operations before closing.', true); return false; }
    if (!update && !dirty() && session === null && !agents?.running()) return true;
    for (const modal of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) modal.close('cancel');
    const dialog = $<HTMLDialogElement>('close-dialog');
    const keep = dirty() && (reconnecting || wslDisconnected);
    $('close-description').textContent = (session !== null || agents?.running() ? `${session !== null && desktop && !wslDisconnected ? `Keep running hides only the window: terminals, AIs and unsaved files stay as they are${talk.on() ? ', and your AIs can go on messaging each other' : ''}. Open TX again or click its icon near the clock to come back or stop them. This does not survive a restart, sign-out, update or crash. ` : ''}${session !== null && desktop && !wslDisconnected ? 'Stop and close ends' : 'Closing will stop'} running terminals and interrupts agent workflows. ` : '') + (editor?.tabs().filter(t => t.dirty).map(t => t.path) ?? []).join(', ');
    if(update){
      const working=aiSessions().filter(t=>t.status==='working').map(t=>t.displayName??t.profile.label);
      const waiting=aiSessions().filter(t=>t.status==='waiting').map(t=>t.displayName??t.profile.label);
      const unsaved=editor?.tabs().filter(t=>t.dirty).map(t=>t.path)??[];
      $('close-description').textContent=['Updating stops TX.',working.length?`These AIs are still working and will stop: ${working.join(', ')}.`:'',waiting.length?`These AIs are waiting for an answer and will stop: ${waiting.join(', ')}.`:'','Local checkpoints and existing handoffs will be saved.',unsaved.length?`Unsaved files: ${unsaved.join(', ')}.`:''].filter(Boolean).join(' ');
    }
    const choice = await new Promise<string>(resolve => {
      for (const action of ['keep', 'save', 'discard', 'cancel']) $(`close-${action}`).onclick = () => dialog.close(action);
      dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
      dialog.querySelector('h2')!.textContent = dirty() ? 'Save changes before closing?' : 'Stop the running session and close?';
      $('close-save').textContent = keep ? 'Keep drafts and close' : dirty() ? 'Save all and close' : 'Stop and close';
      $('close-discard').hidden = !dirty();
      $('close-keep').hidden = !desktop || session === null || wslDisconnected; $('close-save').classList.toggle('primary', !!$('close-keep').hidden);
      if (!$('close-keep').hidden) dialog.querySelector('h2')!.textContent = 'Keep this project running?';
      if(update){dialog.querySelector('h2')!.textContent='Update and restart TX?';$('close-keep').hidden=true;$('close-discard').hidden=true;$('close-save').textContent=keep?'Keep drafts and update':'Save and update';$('close-save').classList.add('primary');}
      dialog.returnValue = 'cancel'; dialog.showModal();
    });
    if (choice === 'keep') { await keepRunning(); return false; }
    if (choice === 'cancel' || !choice) return false;
    closing = true; $('source').inert = true; buttons();
    discardOnClose=choice==='discard';
    const okay = choice === 'discard' || keep || await saveAll();
    if (!okay) { closing = false; $('source').inert = false; buttons(); }
    return okay;
  })().finally(() => { closePrompt = undefined; });
  return closePrompt;
}
/** Shared by closing and the updater; cancellation is decided before this starts. */
async function finishClosing(update=false){
  if(update)await continuity?.saveAll();
  if (!recoveryUndecided) {
    // Normal close can continue after a recovery failure when all files are saved.
    // An update must preserve recovery before replacing the running version.
    if (discardOnClose) await recovery.discard().catch(e => notice(`Draft cleanup failed: ${e}`, true));
    else await recovery.flush().catch(e => { if (update||dirty()) throw e; notice(`Draft recovery failed: ${e}`, true); });
  }
  await remote.leave(); await machines.leave();
  const left = await secrets.forget();
  if(update&&left)throw Error(`${left} TX stays open. Resolve the secret cleanup before updating.`);
  // With the window gone nobody would learn of it.
  if (left && !await confirmDiscard(`${left} A secret may still be on this PC.`, 'Close anyway', 'Secret files are left')) throw Error('TX stays open. Try “Delete all secret files” in the secret dialog, then close again.');
}
let updateClosing=false;
async function closeForUpdate():Promise<boolean>{
 if(closeInFlight||closing||recoveryUndecided){notice('Finish restoring or closing this window first.',true);return false;}
 closeInFlight=true;updateClosing=true;
 try{
  if(!await confirmClose(true))return false;
  await finishClosing(true);recovery.suspend();allowUnload=true;return true;
 }catch(e){notice(e,true);return false;}
}
/** Hidden in the background. The page itself cannot tell: its web view stays active so that output keeps flowing. */
let away = false;
if (desktop) void listen('tx-shown', () => { away = false; }).catch(() => {});
/** A click on a Windows notification shows the AI it was about, if it is still there. */
if (desktop) void listen<number>('tx-notice', ({payload:id}) => { if(!terminals.sessions().some(t=>t.id===id))return;layout.toggleTerminal(true);terminals.focus(id); }).catch(() => {});
async function keepRunning() {
  await recovery.flush().catch(() => {});
  const ais = aiSessions().length;
  away = true;
  window.dispatchEvent(new Event('tx-hidden'));
  try {
    await invoke('hide_window', { label: `TX · ${projectName(root)}${ais ? ` · ${ais} ${ais === 1 ? 'AI' : 'AIs'}` : ''}${remote.on() ? ' · open to your devices' : ''}${machines.on() ? ' · open to your machines' : ''}` });
    if (!localStorage.getItem('ax.background.v1') && !recording.on()) { localStorage.setItem('ax.background.v1', 'shown'); void invoke('notify_user', { title: `${projectName(root)} keeps running`, body: 'Open TX again, or click its icon near the clock, to come back.' }).catch(() => {}); }
  } catch (e) { away = false; notice(e, true); }
}
if (desktop) {
  try {
    const appWindow = getCurrentWindow();
    void appWindow.onCloseRequested(async event => {
      event.preventDefault();
      if (closeInFlight) return;
      closeInFlight = true;
      try {
      if (recoveryUndecided || await confirmClose()) {
        closing = true; $('source').inert = true; buttons();
        try {
          await finishClosing();
          recovery.suspend(); allowUnload = true; await appWindow.destroy();
        }
        catch(e) { allowUnload = false; discardOnClose=false; if(!recoveryUndecided)recovery.enable(); recovery.schedule(); closing = false; $('source').inert = false; buttons(); notice(e, true); }
      }
      } finally { closeInFlight = false; }
    }).then(() => { closeGuardReady = true; }).catch(e => notice(`Close protection unavailable: ${e}`, true));
  } catch (e) { notice(`Close protection unavailable: ${e}`, true); }
}

let watchGeneration=0;
let watchAvailable=false;
async function startWatch() {
  const generation = ++watchGeneration;
  watchAvailable=false;
  const watchedRoot = root;
  const output = new Channel<{root: string; paths: string[]}>();
  const paths = new Set<string>();
  let unknown = false, timer = 0, deadline = 0;
  const deliver = () => {
    clearTimeout(timer); clearTimeout(deadline); timer = deadline = 0;
    if (generation !== watchGeneration || root !== watchedRoot || wslDisconnected || closing) return;
    const batch = [...paths]; paths.clear();
    const restart = unknown; unknown = false;
    if (restart) void restartLanguage();
    else languageClient?.filesChanged(batch);
    void refresh(); void reloadActive(true);
  };
  output.onmessage = event => {
    if (generation !== watchGeneration || event.root !== watchedRoot || root !== watchedRoot) return;
    if (!event.paths.length) unknown = true;
    for (const path of event.paths) paths.add(path);
    if (paths.size > 2000) { paths.clear(); unknown = true; }
    clearTimeout(timer); timer = window.setTimeout(deliver, 150);
    if (!deadline) deadline = window.setTimeout(deliver, 750);
  };
  try { await invoke('watch_workspace', {changed: output});if(generation===watchGeneration)watchAvailable=true; }
  catch (e) { notice(`File watching unavailable: ${e}`, true); }
}
function openSearch(){if(!root)return;$<HTMLDialogElement>('search-dialog').showModal();$<HTMLInputElement>('search-input').focus();}
let searchRequest=0;
async function searchWorkspace(){const query=$<HTMLInputElement>('search-input').value;if(!query.trim())return;const generation=++searchRequest,workspaceRoot=root;$('search-status').textContent='Searching…';try{const data=await invoke<{matches:{path:string;line:number;column:number;text:string}[];truncated:boolean}>('search_workspace',{query,workspaceRoot});if(generation!==searchRequest||root!==workspaceRoot)return;$('search-results').replaceChildren();for(const result of data.matches){const row=fileButton(`${result.path}:${result.line}  ${result.text}`,'',()=>{$<HTMLDialogElement>('search-dialog').close();void showFile(result.path,false).then(()=>{if(editor?.snapshot()?.path===result.path)editor.goTo(result.line,result.column);});});$('search-results').append(row);}$('search-status').textContent=`${data.matches.length} ${data.matches.length===1?'match':'matches'}${data.truncated?' · results limited':''}`;}catch(e){$('search-status').textContent=String(e);}}
$('search-workspace').onclick=openSearch;$('search-run').onclick=()=>void searchWorkspace();$('search-input').onkeydown=e=>{if(e.key==='Enter')void searchWorkspace();};
const searchAll=createSearchAll({project:()=>root,continueConversation:hit=>{const open=terminals.sessions().find(t=>t.running&&(t.conversation===hit.session||t.conversation===hit.conversation));if(open){layout.toggleTerminal(true);terminals.focus(open.id);return;}void continuity?.resumeConversation({session:hit.session,provider:hit.provider},hit.text);}});
$('search-all').onclick=()=>searchAll.show();
function closeAffectedTabs(path:string){
  const prefix=pathKey(path);
  for(const tab of editor?.tabs()??[])if(tab.path===prefix||tab.path.startsWith(prefix+'/'))editor?.close(tab.key);
}
async function fileOperation(kind:'file'|'folder'|'rename'|'saveas',from='',parent=directory){
 if(!root||switching||closing)return;const openedRoot=root;
 const draft=kind==='saveas'?editor?.snapshot():undefined;
 if(kind==='saveas'&&(!draft||draft.reason||saves.size))return;
 if(kind==='rename'&&(dirty()||saves.size)){notice('Save or close modified files before renaming.',true);return;}
 const dialog=$<HTMLDialogElement>('file-dialog');let busy=false;const createdCopies=new Set<string>();
 const preventCancel=(e:Event)=>{if(busy)e.preventDefault();};dialog.addEventListener('cancel',preventCancel);
 dialog.addEventListener('close',()=>dialog.removeEventListener('cancel',preventCancel),{once:true});
 $('file-dialog-title').textContent=kind==='saveas'?'Save a copy':kind==='rename'?'Rename or move':'Create '+kind;
 $('file-dialog-submit').textContent=kind==='saveas'?'Save copy':kind==='rename'?'Rename':'Create';$('file-dialog-error').textContent='';
 $<HTMLInputElement>('file-path-input').value=from|| (parent?parent+'/':'');
 $('file-dialog-cancel').onclick=()=>{if(!busy)dialog.close();};
 $('file-dialog-submit').onclick=async()=>{
  if(busy||switching||closing||root!==openedRoot)return;
  if(kind==='rename'&&(dirty()||saves.size)){$('file-dialog-error').textContent='Save or close modified files before renaming.';return;}
  const path=$<HTMLInputElement>('file-path-input').value.trim();busy=true;switching=true;$('source').inert=true;buttons();
  $<HTMLButtonElement>('file-dialog-submit').disabled=true;
  try{
   if(kind==='rename'){await invoke('rename_entry',{workspaceRoot:openedRoot,from,to:path});unmark(from);languageClient?.filesChanged([from,path]);closeAffectedTabs(from);}
   else {
    if(!draft||!createdCopies.has(path)){await invoke('create_entry',{workspaceRoot:openedRoot,path,directory:kind==='folder'});if(draft)createdCopies.add(path);}
    if(draft){const warning=await invoke<string|null>('save_file',{workspaceRoot:openedRoot,path,expected:'',text:draft.text});if(warning)saveWarning(warning);if(editor?.snapshot(draft.key)?.version===draft.version)editor.close(draft.key);}
    languageClient?.filesChanged([path]);
   }
   dialog.close();await refresh();switching=false;
   if(kind==='file'||kind==='saveas')await showFile(path,false);
   notice(kind==='saveas'?`Saved ${path}`:kind==='rename'?`Renamed to ${path}`:`Created ${path}`);
  }catch(e){$('file-dialog-error').textContent=String(e);}
  finally{busy=false;switching=false;$('source').inert=false;$<HTMLButtonElement>('file-dialog-submit').disabled=false;buttons();}
 };
 filePathSuggestions.update([...quickPaths,...explorer.paths()]);dialog.showModal();$<HTMLInputElement>('file-path-input').focus();
}
$('new-file').onclick=()=>void fileOperation('file');$('new-folder').onclick=()=>void fileOperation('folder');
async function deleteEntry(entry:Entry,openedRoot:string){
 if(root!==openedRoot||switching||closing)return;
 if(dirty()||saves.size){notice('Save or close modified files before moving files to Trash.',true);return;}
 if(!(await confirmDiscard(`Move ${entry.path} to .lean-ide-trash? It will be retained there for recovery.`,'Move to Trash','Move file to workspace Trash?')))return;
 if(root!==openedRoot||switching||closing||dirty()||saves.size)return;
 switching=true;$('source').inert=true;buttons();
 try{const path=await invoke<string>('trash_entry',{workspaceRoot:openedRoot,path:entry.path});unmark(entry.path);languageClient?.filesChanged([entry.path]);closeAffectedTabs(entry.path);await refresh();notice(`Moved to workspace Trash: ${path}`);}
 catch(error){notice(error,true);}
 finally{switching=false;$('source').inert=false;buttons();}
}
/** What Cut or Copy marked, for this project only. The system clipboard keeps its text. */
let fileClip:{root:string;entry:Entry;cut:boolean}|undefined;
const parentOf=(path:string)=>path.replace(/\/?[^/]+$/,'');
/** A renamed or deleted entry is no longer what was marked. */
function unmark(path:string){if(fileClip&&(fileClip.entry.path===path||fileClip.entry.path.startsWith(path+'/')))fileClip=undefined;}
function markEntry(entry:Entry,cut:boolean){fileClip={root,entry,cut};notice(`${cut?'Cut':'Copied'} ${entry.path}. Choose Paste on a folder.`);}
async function pasteEntry(folder:string,openedRoot:string){
 const clip=fileClip;if(!clip||clip.root!==openedRoot||root!==openedRoot||switching||closing)return;
 const from=clip.entry.path,to=(folder?folder+'/':'')+from.split('/').pop();
 if(clip.cut&&to===from){fileClip=undefined;return;}
 if(clip.cut&&(dirty()||saves.size)){notice('Save or close modified files before moving files.',true);return;}
 switching=true;$('source').inert=true;buttons();
 try{
  if(clip.cut){await invoke('rename_entry',{workspaceRoot:openedRoot,from,to});unmark(from);languageClient?.filesChanged([from,to]);closeAffectedTabs(from);await refresh();notice(`Moved to ${to}`);}
  else{const made=await invoke<string>('copy_entry',{workspaceRoot:openedRoot,from,to:folder});languageClient?.filesChanged([made]);await refresh();notice(`Copied to ${made}`);}
 }catch(error){notice(error,true);}
 finally{switching=false;$('source').inert=false;buttons();}
}
/** A shell in this folder: the chosen profile when it is a shell, otherwise the first one. */
async function openInTerminal(folder:string){
 const shells=availableProfiles(appSettings.get()).filter(p=>!p.accountId&&!isAiCommand(p.command)),chosen=$<HTMLSelectElement>('profile').value;
 const profile=shells.find(p=>p.id===chosen)??shells[0];if(!profile){notice('Add a shell profile in Settings first.',true);return;}
 layout.toggleTerminal(true);await terminals.spawn(folder?inPlace(profile,{at:folder,work:groups.shown()}):profile);
}
/** The shortcuts VS Code has on a file or folder. */
function fileKey(entry:Entry,event:KeyboardEvent):boolean{
 if(event.isComposing||!root||switching||closing)return false;
 const openedRoot=root,combo=[event.ctrlKey||event.metaKey?'ctrl':'',event.shiftKey?'shift':'',event.altKey?'alt':'',event.key.toLowerCase()].filter(Boolean).join('+');
 const actions:Record<string,()=>unknown>={
  'f2':()=>{if(dirty()||saves.size)notice('Save or close modified files before renaming.',true);else return fileOperation('rename',entry.path);},
  'delete':()=>deleteEntry(entry,openedRoot),'ctrl+x':()=>markEntry(entry,true),'ctrl+c':()=>markEntry(entry,false),
  'ctrl+v':()=>pasteEntry(entry.directory?entry.path:parentOf(entry.path),openedRoot),
  'shift+alt+c':()=>navigator.clipboard.writeText(filePathText(openedRoot,entry.path)),
  'shift+alt+r':()=>invoke('reveal_entry',{workspaceRoot:openedRoot,path:entry.path})};
 const action=actions[combo];if(!action)return false;
 void Promise.resolve().then(action).catch(error=>notice(error,true));return true;
}
function fileMenu(entry:Entry|undefined,target:HTMLElement,event?:MouseEvent|KeyboardEvent){
 if(!root||switching||closing)return;
 const openedRoot=root,path=entry?.path??explorerBase,parent=entry?(entry.directory?entry.path:parentOf(entry.path)):explorerBase;
 const valid=()=>root===openedRoot&&!switching&&!closing;
 const items:ContextEntry[]=[];
 if(!entry||entry.directory)items.push(
  {id:'entry-new-file',label:'New File...',enabled:valid,run:()=>fileOperation('file','',parent)},
  {id:'entry-new-folder',label:'New Folder...',enabled:valid,run:()=>fileOperation('folder','',parent)},
  {separator:true});
 if(entry)items.push({id:'entry-open',label:'Open',enabled:valid,run:()=>entry.directory?explorer.toggle(entry.path):showFile(entry.path,false)});
 if(entry&&!entry.directory&&/\.(md|markdown|html?|svg|json|csv|txt|png|jpe?g|gif|webp|ico|pdf)$/i.test(entry.path))items.push({id:'entry-viewer',label:'Open Viewer',enabled:valid,run:()=>showViewer(entry.path)});
 if(entry?.directory)items.push(
  {id:'folder-focus',label:'Focus This Folder',enabled:valid,run:()=>{explorerBase=entry.path;directory=entry.path;return refresh();}},
  {id:'folder-root',label:'Open as Workspace...',enabled:valid,run:()=>{const separator=root.startsWith('wsl://')||root.startsWith('/')?'/':'\\';return chooseWorkspace(root.replace(/[\\/]+$/,'')+separator+entry.path.replaceAll('/',separator));}});
 items.push({separator:true},
  {id:'entry-reveal',label:'Reveal in File Explorer',shortcut:'Shift+Alt+R',enabled:()=>valid()&&desktop,run:()=>invoke('reveal_entry',{workspaceRoot:openedRoot,path})},
  {id:'entry-terminal',label:'Open in Integrated Terminal',enabled:()=>valid()&&desktop&&!wslDisconnected,run:()=>openInTerminal(parent)},
  {separator:true});
 if(entry)items.push(
  {id:'entry-cut',label:'Cut',shortcut:'Ctrl+X',enabled:()=>valid()&&!dirty()&&!saves.size,run:()=>markEntry(entry,true)},
  {id:'entry-copy',label:'Copy',shortcut:'Ctrl+C',enabled:valid,run:()=>markEntry(entry,false)});
 if(!entry||entry.directory)items.push({id:'entry-paste',label:'Paste',shortcut:'Ctrl+V',enabled:()=>valid()&&fileClip?.root===openedRoot&&(!fileClip.cut||!dirty()&&!saves.size),run:()=>pasteEntry(parent,openedRoot)});
 items.push({separator:true},
  {id:'entry-copy-path',label:'Copy Path',shortcut:'Shift+Alt+C',enabled:valid,run:()=>navigator.clipboard.writeText(filePathText(openedRoot,path))},
  {id:'entry-copy-relative',label:'Copy Relative Path',enabled:valid,run:()=>navigator.clipboard.writeText(filePathText(openedRoot,path,true))});
 if(entry)items.push({separator:true},
  {id:'entry-rename',label:'Rename...',shortcut:'F2',enabled:()=>valid()&&!dirty()&&!saves.size,run:()=>fileOperation('rename',entry.path)},
  {id:'entry-delete',label:'Delete',shortcut:'Delete',enabled:()=>valid()&&!dirty()&&!saves.size,run:()=>deleteEntry(entry,openedRoot)});
 openContextMenu({target,items,label:'Explorer actions',point:event instanceof MouseEvent?{x:event.clientX,y:event.clientY}:undefined,notice:error=>notice(error,true),restoreFocus:()=>{
  if(root!==openedRoot)return;const row=[...$('file-list').querySelectorAll<HTMLElement>('[data-path]')].find(row=>row.dataset.path===path);
  if(row)row.querySelector<HTMLButtonElement>('[role=treeitem]')?.focus();else{$('file-list').tabIndex=0;$('file-list').focus();}
 }});
}

let comparison:{destroy:()=>void}|undefined;
$('compare-close').onclick=()=>{$<HTMLDialogElement>('compare-dialog').close();comparison?.destroy();comparison=undefined;};
$('compare-file').onclick=async()=>{const mine=editor?.snapshot();if(!mine||mine.reason)return;const workspaceRoot=root;try{const disk=await invoke<string>('read_file',{path:mine.path});if(root!==workspaceRoot)return;comparison?.destroy();$('compare-editors').replaceChildren();const {renderCompare}=await import('./compare');comparison=renderCompare($('compare-editors'),disk,mine.text);$('compare-error').textContent='';const dialog=$<HTMLDialogElement>('compare-dialog');
 const current=()=>root===workspaceRoot&&editor?.snapshot(mine.key)?.version===mine.version&&!saves.has(mine.key);
 $('compare-reload').onclick=()=>{if(!current()){$('compare-error').textContent='The buffer changed. Reopen comparison.';return;}editor?.reload(mine.key,disk,mine.version);dialog.close();};
 $('compare-save').onclick=async()=>{if(!current()){$('compare-error').textContent='The buffer changed. Reopen comparison.';return;}if(await saveFile(mine.key,disk))dialog.close();else $('compare-error').textContent=$('notice').textContent;};
 dialog.addEventListener('close',()=>{comparison?.destroy();comparison=undefined;},{once:true});dialog.showModal();}catch(e){notice(e,true);}};
let mediaUrl='',mediaGeneration=0,viewedDocument='';
let pdfViewer:{destroy:()=>void}|undefined;
async function showViewer(path:string,draft?:string,dirty=false){
 if(switching||closing)return;
 if(/\.(png|jpe?g|gif|webp|ico|pdf)$/i.test(path)){await showMedia(path);return;}
 const buffer=editor?.snapshot('file:'+pathKey(path));
 if(draft===undefined&&buffer?.dirty){draft=buffer.text;dirty=true;}
 const own=++mediaGeneration,openedRoot=root;
 try{
  const text=draft??await invoke<string>('read_file',{path});
  const {renderPreview}=await import('./preview');
  if(own!==mediaGeneration||root!==openedRoot)return;
  pdfViewer?.destroy();pdfViewer=undefined;if(mediaUrl)URL.revokeObjectURL(mediaUrl);mediaUrl='';
  viewedDocument=path;$('media-edit').hidden=false;$('media-title').textContent=path+(dirty?' · unsaved version':'');
  const frame=document.createElement('iframe');frame.id='viewer-frame';frame.title=`Preview of ${path}`;frame.setAttribute('sandbox','');
  $('media-content').replaceChildren(frame);renderPreview(frame,path,text);
  const dialog=$<HTMLDialogElement>('media-dialog');if(!dialog.open)dialog.showModal();$('media-close').focus();
 }catch(e){notice(e,true);}
}
async function showMedia(path:string){
 const own=++mediaGeneration,openedRoot=root;
 try{
  const data=await invoke<{mime:string;bytes:number[]}>('read_image',{path});
  if(own!==mediaGeneration||root!==openedRoot)return;
  pdfViewer?.destroy();pdfViewer=undefined;
  if(mediaUrl)URL.revokeObjectURL(mediaUrl);mediaUrl='';
  viewedDocument='';$('media-edit').hidden=true;$('media-content').replaceChildren();$('media-title').textContent=path;
  const dialog=$<HTMLDialogElement>('media-dialog');if(!dialog.open)dialog.showModal();$('media-close').focus();
  if(data.mime==='application/pdf'){
   const {renderPdf}=await import('./pdf-view');if(own!==mediaGeneration)return;
   const viewer=await renderPdf($('media-content'),new Uint8Array(data.bytes),notice);
   if(own!==mediaGeneration)viewer.destroy();else pdfViewer=viewer;
  }else{
   mediaUrl=URL.createObjectURL(new Blob([new Uint8Array(data.bytes)],{type:data.mime}));
   const img=document.createElement('img');img.src=mediaUrl;img.alt=path;$('media-content').append(img);
  }
 }catch(e){notice(e,true);}
}
$('media-edit').onclick=()=>{const path=viewedDocument;$<HTMLDialogElement>('media-dialog').close();if(path)void showFile(path,false);};
$('media-close').onclick=()=>$<HTMLDialogElement>('media-dialog').close();
$('media-dialog').addEventListener('close',()=>{mediaGeneration++;viewedDocument='';pdfViewer?.destroy();pdfViewer=undefined;if(mediaUrl)URL.revokeObjectURL(mediaUrl);mediaUrl='';$('media-content').replaceChildren();});
let languageClient: Awaited<ReturnType<typeof import('./language').createLanguage>> | undefined;
let languageBusy = false, languageRestartPending=false;
function syncLanguageDocuments() {
  if (!languageClient || !editor) return;
  languageClient.syncDocuments(editor.tabs().filter(tab => tab.dirty && !tab.diff)
    .map(tab => ({path: tab.path, doc: editor!.snapshot(tab.key)!.doc})));
}
async function enableLanguage() {
  const {createLanguage} = await import('./language');
  const languageRoot=root.startsWith('wsl://')?root.slice(root.indexOf('/',6)):root;
  languageClient = await createLanguage(languageRoot, message => notice(message), (path, line) => {
    void showFile(path, false).then(() => { if (editor?.snapshot()?.path === path) editor.goTo(line ?? 1); });
  });
  (await ensureEditor()).setLanguage(languageClient.extension);
  syncLanguageDocuments();
  $('language-enable').textContent = 'Language ✓';
}
async function disableLanguage() {
  const previous = languageClient; languageClient = undefined;
  editor?.setLanguage(); $('language-enable').textContent = 'Language';
  await previous?.disconnect();
}
async function restartLanguage() {
  if(languageBusy){languageRestartPending=true;return;}
  if (!languageClient || switching || closing) return;
  languageRestartPending=false;languageBusy = true;
  try { await disableLanguage(); await enableLanguage(); }
  catch (e) { notice(`Language refresh failed: ${e}`, true); }
  finally { languageBusy = false;if(languageRestartPending){languageRestartPending=false;void restartLanguage();} }
}
$('language-enable').onclick = async () => {
  if (languageBusy || !root || switching || closing) return;
  if (!languageClient && !appSettings.get().language.enabled) {
    notice('Enable language support in Settings first. The configured language server must be installed.', true);
    void appSettings.open(); return;
  }
  languageBusy = true;
  try { if (languageClient) await disableLanguage(); else await enableLanguage(); }
  catch (e) { notice(e, true); }
  finally { languageBusy = false;if(languageRestartPending){languageRestartPending=false;void restartLanguage();} }
};
type Autostart={available:boolean;enabled:boolean;other:string|null;atStart:boolean;value:string|null};
let autostart:Autostart|undefined;
const whatsNew=createWhatsNew(()=>!switching&&!closing&&!recoveryUndecided);
const startLabel=()=>`Start TX with Windows: ${autostart?.other?'another path (click to replace)':autostart?.enabled?'on':'off'}`;
async function readAutostart(){autostart=await invoke<Autostart>('autostart_state').catch(()=>undefined);}
async function toggleAutostart(){
 if(!autostart?.available)return;
 const shown=autostart;
 autostart=await invoke<Autostart>('autostart_set',{on:!shown.enabled,expected:shown.value});
 notice(autostart.enabled?'TX will start with Windows.':'TX will not start with Windows.');
}
let displayRestarted=false;
const displayNotice=displayRecoveryNotice(text=>toasts.show({text,tone:'attention'}));
async function initialize() {
  if(!desktop){recovery.enable();whatsNew.start();return;}
  switching = true; buttons();
  await connectionReady; if(closing)return;
  await appSettings.load(); if(closing)return;
  const asked = await invoke<string | null>('startup_folder').catch(() => null);
  await readAutostart();
  displayRestarted=await invoke<boolean>('display_restarted').catch(()=>false);displayNotice.arm(displayRestarted);
  void invoke<number>('abandoned_drafts').then(count => { if (count > 0) toasts.show({ text: count === 1 ? 'A closed window still has unsaved drafts.' : `${count} closed windows still have unsaved drafts.`, tone: 'attention', action: { label: 'Recover', run: () => void invoke('open_window', { recover: true }).catch(e => notice(e, true)) } }); }).catch(() => {});
  const loaded = await recovery.load(); if(closing)return;
  const finish = () => {if(closing)return;recoveryUndecided=false;recovery.enable();switching=false;buttons();showProject();renderWelcome();if(root)rememberProject(root);else if(asked)void chooseWorkspace(asked,true);else if(autostart?.atStart&&loaded.kind==='none'){const last=recentProjects()[0];if(last)void chooseWorkspace(last.path,true);}whatsNew.start();};
  if(loaded.kind==='none'){finish();if(!asked)displayNotice.finish(0);return;}
  // A window opened for a specific project does not ask about an older one, unless drafts would be lost.
  if(typeof asked==='string'&&loaded.kind==='valid'&&!loaded.value.tabs.some(t=>t.dirty)){finish();return;}
  const saved = loaded.kind==='valid' ? loaded.value : undefined;
  const dialog=$<HTMLDialogElement>('restore-dialog');
  $('restore-info').textContent=saved ? `${plainPath(saved.root)} · ${saved.tabs.length} tabs · ${saved.tabs.filter(t=>t.dirty).length} unsaved drafts.${reopens()&&loadSession(saved.root)?' Its terminals will open again too.':''}` : 'The previous recovery file could not be read. Start fresh keeps it in a backup beside the original file.';
  $('restore-error').textContent=loaded.kind==='invalid'?loaded.error:'';
  $<HTMLButtonElement>('restore-yes').disabled=!saved;
  let busy=false,answered=false;
  // Without an answer no project can be opened. The browser lets a second Escape close it all the same, so it comes back.
  dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.preventDefault();});
  dialog.addEventListener('cancel',e=>e.preventDefault());
  dialog.addEventListener('close',()=>{if(!answered&&!closing&&!dialog.open)dialog.showModal();});
  const setBusy=(value:boolean)=>{busy=value;$<HTMLButtonElement>('restore-no').disabled=value;$<HTMLButtonElement>('restore-yes').disabled=value||!saved;};
  $('restore-no').onclick=async()=>{
    if(busy||closing)return;setBusy(true);
    try {const backup=await recovery.archive();if(closing)return;answered=true;dialog.close();finish();notice(backup?`Previous drafts preserved at ${backup}`:'Started a fresh workspace.');}
    catch(e){$('restore-error').textContent=String(e);}
    finally{setBusy(false);}
  };
  $('restore-yes').onclick=async()=>{
    if(busy||!saved||closing)return;setBusy(true);
    try{
      const opened=await invoke<string>('open_workspace',{path:saved.root});
      if(closing)return;
      root=opened;secrets.sweep();renderProfiles(appSettings.get());directory='';showProject();void loadAccountProfiles();
      const source=await ensureEditor(); if(closing)return;
      for(const tab of saved.tabs){
        if(tab.dirty){
          // A save may have completed just before a crash. Do not resurrect the saved text as dirty.
          let disk:string|undefined;try{disk=(await invoke<{text:string}>('read_document',{path:tab.path})).text;}catch{}
          if(closing)return;
          if(disk===tab.text)source.open('file:'+tab.path,disk,tab.path,false);
          else source.restore(tab.path,tab.baseline,tab.text);
        }else{
          try{const doc=await invoke<{path:string;text:string}>('read_document',{path:tab.path});if(closing)return;source.open('file:'+doc.path,doc.text,doc.path,false);}catch(e){notice(e,true);}
        }
      }
      if(closing)return;
      if(saved.active)source.activate(saved.active);
      answered=true;dialog.close();finish();await refresh();void startWatch();recovery.schedule();
      notice('Workspace restored. Unsaved drafts were kept.');void machines.restore();void reopenTerminals();void setup.load();void talk.follow();
    }catch(e){$('restore-error').textContent=`${e}. Your previous recovery file is untouched. Start fresh preserves it in a backup.`;if(!dialog.open)dialog.showModal();}
    finally{setBusy(false);}
  };
  if(saved&&(displayRestarted||(autostart?.atStart&&!saved.tabs.some(t=>t.dirty)))){ $('restore-yes').click(); }else dialog.showModal();
}
void initialize();

// Compact workbench chrome: two Explorer rows and one terminal toolbar.
const explorerHeader=document.querySelector<HTMLElement>('.sidebar-tabs')!;
explorerHeader.append($('new-file'),$('search-workspace'),$('collapse-folders'),$('open-folder'));
const explorerOverflow=commandMenu('explorer-options','Explorer actions',['search-all','refresh','new-folder']);explorerHeader.append(explorerOverflow);
iconButton(explorerOverflow.querySelector('summary')!,'more','Explorer actions');
document.querySelector('.section-head')!.remove();document.querySelector('.explorer-actions')!.remove();
for(const [id,icon,label] of [['new-file','plus','New file'],['search-workspace','search','Search project'],['collapse-folders','collapse','Collapse all folders'],['open-folder','folderOpen','Open folder'],['settings-open','settings','Settings'],['hide-terminal','close','Hide terminal'],['start-terminal','plus','Start session']] as const)iconButton($(id),icon,label);
const terminalToolbar=document.querySelector<HTMLElement>('.terminal-toolbar')!;
terminalToolbar.prepend($('terminal-tabs'));
document.querySelector('.terminal-heading')!.classList.add('sr-only');document.querySelector('.terminal-foot')!.classList.add('sr-only');
$('session-state').setAttribute('aria-live','polite');
const emptyStart=document.createElement('button');emptyStart.id='empty-start';emptyStart.textContent='New terminal';emptyStart.disabled=!root;emptyStart.className='primary';emptyStart.onclick=()=>$('start-terminal').click();$('terminal-empty').append(emptyStart);
const sourceMenu=commandMenu('source-actions','Editor actions',['send-context']);document.querySelector('.source-bar')!.append(sourceMenu);iconButton(sourceMenu.querySelector('summary')!,'more','Editor actions');
fileActionsMenu.querySelector('.command-list')!.prepend($('save-file'));$('save-file').textContent='Save';
// Controls moved out of View remain available by their existing shortcuts.
topbar.append($('toggle-sidebar'),$('toggle-terminal'));
iconButton($('toggle-sidebar'),'sidebar','Toggle explorer');iconButton($('toggle-terminal'),'panel','Toggle terminal');
$('quick-open').title='Go to file (Ctrl+P)';

const agentsButton=document.createElement('button');agentsButton.id='agents-open';agentsButton.textContent='Agents';topbar.insertBefore(agentsButton,$('workspace-name'));
const agentsHost=document.createElement('div');agentsHost.className='agents-host';agentsHost.hidden=true;document.querySelector('.source-panel')!.append(agentsHost);
const closeAgents=document.createElement('button');closeAgents.className='agents-host-close';iconButton(closeAgents,'close','Back to editor');agentsHost.append(closeAgents);closeAgents.onclick=()=>{agentsHost.hidden=true;agents?.close();agentsButton.setAttribute('aria-pressed','false');editor?.focus();};
async function loadAccountProfiles(){if(!desktop)return;try{const data=await invoke<{accounts:{id:string;name:string;provider:string;runtime:string;permissions?:string}[]}>('agent_accounts_list');const runtime=root.startsWith('wsl://')?'wsl:'+root.slice(6).split('/')[0]:'native';accountProfiles=data.accounts.filter(a=>isAiCommand(a.provider)&&a.runtime===runtime).map(a=>({id:'account:'+a.id,accountId:a.id,label:a.name,command:a.provider,args:[],permissions:a.permissions}));renderProfiles(appSettings.get());setup.paint();paintNext();}catch(e){notice(e,true);}}
async function accountTerminal(id:string,login=false){
 if(!root||switching||closing){notice('Open a project before starting an account terminal.',true);return;}
 await loadAccountProfiles();const profile=accountProfiles.find(p=>p.accountId===id);if(!profile){notice('Choose an account for this workspace runtime.',true);return;}
 agentsHost.hidden=true;agents?.close();layout.toggleTerminal(true);await terminals.spawn({...profile,login,label:profile.label+(login?' · Sign in':'')});
}
function showAllAs(view:'chat'|'terminal'){setAllViews(view);for(const t of terminals.sessions())t.chat?.show(view);}
let easySetup:ReturnType<typeof openEasySetup>|undefined;
function startEasySetup(){
 if(!desktop||closing||switching||document.querySelector('dialog[open]')||easySetup)return;
 easySetup=openEasySetup({pick:async()=>{const p=await open({directory:true,multiple:false,title:'Choose a Windows folder'});return typeof p==='string'?p:undefined;},closed:()=>{easySetup=undefined;},open:async(path,id,view)=>{
  // The first choice of somebody new counts for every AI they open later.
  const first=!localStorage.getItem('tx.project.opened');
  try{const openedHere=await chooseWorkspace(path);if(openedHere!==true||closing||switching){notice('The AI was not opened. Open your folder in the window you want, then choose your AI under Agents.',true);return;}accountSaved(id,true);
  if(first)setAllViews(view);else setView(id,view);
  await accountTerminal(id);}
  catch(e){notice(e,true);}
 }});
}
/** Pick an AI, name it, sign in. Usable from the palette, the terminal menu and the launch list. */
async function addAccount(){
 if(!desktop||previewGuard())return;
 try{
  const list=await invoke<AccountList>('agent_accounts_list');
  openAccountForm({list,workspace:root,signIn:id=>void accountTerminal(id,true),saved:async(account,isNew)=>{accountSaved(account.id,isNew);await loadAccountProfiles();void agents?.refresh();
   if(isNew&&account.authMode==='cli-current')toasts.show({text:`${account.name} added.`,tone:'done',action:{label:'Open',run:()=>void accountTerminal(account.id)}});}});
 }catch(e){notice(e,true);}
}
/** A new account joins one-click launch even when the user chose the launch list earlier. */
function accountSaved(id:string,isNew:boolean){if(isNew)includeInLaunch('account:'+id);}
agentsButton.onclick=async()=>{if(previewGuard())return;try{if(!agents){const {createAgentsView}=await import('./agents-view');agents=createAgentsView(agentsHost,{workspace:()=>root,ready:()=>!!root&&!switching&&!closing&&!dirty()&&!saves.size&&!wslDisconnected,notice,onApplied:async()=>{await reloadActive(true);await refresh();},openTerminal:(id,login)=>void accountTerminal(id,login),accountSaved});}layout.toggleTerminalMaximized(false);agentsHost.hidden=false;agents.open();agentsButton.setAttribute('aria-pressed','true');void loadAccountProfiles();}catch(e){notice(e,true);}};
const profileTrigger=document.createElement('button');profileTrigger.id='profile-menu';profileTrigger.title='Open an AI or a shell';profileTrigger.setAttribute('aria-label','New terminal');$('profile').after(profileTrigger);$('profile').hidden=true;
let profileMenu:ReturnType<typeof createMenu>|undefined;
/** The user's own AIs, then the terminals. An AI entry that an account already covers, or that has its name, is one step further. */
function profileItems(choose:(id:string)=>void):MenuItem[]{
 const all=availableProfiles(appSettings.get()),accounts=all.filter(p=>p.accountId),shells=all.filter(p=>!p.accountId&&!isAiCommand(p.command)),rest=all.filter(p=>!p.accountId&&isAiCommand(p.command)),item=(p:import('./settings').Profile):MenuItem=>({label:p.label,icon:aiIcon(p.command)??uiIcon('terminal'),run:()=>choose(p.id)});
 const known=(p:import('./settings').Profile)=>accounts.some(a=>a.command===p.command),first=[...accounts,...rest.filter(p=>!known(p))],later=rest.filter(known);
 return [...(first.length?[{label:'AIs',heading:true}]:[]),...first.map(item),...(later.length?[{label:'More AI profiles',more:later.map(item)}]:[]),{label:'Add AI account…',run:()=>void addAccount()},...(shells.length?[{label:'Terminals',heading:true}]:[]),...shells.map(item)];
}
/** One button for a new terminal: what is chosen opens at once. */
function updateProfileMenu(){const select=$<HTMLSelectElement>('profile'),text=document.createElement('span');text.textContent='New terminal';profileTrigger.replaceChildren(uiIcon('plus'),text,uiIcon('down'));profileMenu?.destroy();profileMenu=createMenu(profileTrigger,profileItems(id=>{select.value=id;void start();}));/* Recording mode covers them. */profileMenu.element.classList.add('names');}
new MutationObserver(updateProfileMenu).observe($('profile'),{childList:true});$('profile').addEventListener('change',updateProfileMenu);updateProfileMenu();

let narrowExplorer:boolean|undefined;
const adaptExplorer=()=>{const narrow=$('sidebar').clientWidth<220;if(narrow===narrowExplorer)return;narrowExplorer=narrow;$('sidebar').classList.toggle('narrow',narrow);const list=explorerOverflow.querySelector<HTMLElement>('.command-list')!;for(const [id,name,label] of [['new-file','plus','New file'],['search-workspace','search','Search project'],['collapse-folders','collapse','Collapse all folders']] as const){const button=$(id);if(narrow){button.classList.remove('icon-button');button.textContent=label;list.append(button);}else{iconButton(button,name,label);explorerHeader.insertBefore(button,explorerOverflow);}}};
new ResizeObserver(adaptExplorer).observe($('sidebar'));adaptExplorer();
/** Where the files stand, as in other editors: by a right click on their header, and in the command list. */
const moveFiles=()=>{const to=layout.sidebarSide()==='left'?'right':'left';layout.moveSidebar(to);notice(`The files are on the ${to} now.`);};
bindContextMenu($('sidebar'),event=>(event.target as HTMLElement).closest('#file-list,#changes-list,[data-path],input,textarea')?undefined:{label:'Files pane',notice:e=>notice(e,true),items:[{id:'sidebar-move',label:layout.sidebarSide()==='left'?'Move files to the right':'Move files to the left',run:moveFiles},{id:'sidebar-hide',label:'Hide files',shortcut:'Ctrl+B',run:()=>$('toggle-sidebar').click()},{separator:true},
 {id:'sidebar-terminals',label:'Terminal position',children:()=>(['left','right','bottom'] as const).map(position=>({id:'files-panel-'+position,label:position[0].toUpperCase()+position.slice(1),checked:layout.panel().position===position,run:()=>placePanel(position)}))}]});
// The browser's own menu offers Back, Print and Save as, which mean nothing here. In a text box it has Paste.
document.addEventListener('contextmenu',event=>{if(!(event.target as HTMLElement).closest?.('input,textarea,[contenteditable=true]'))event.preventDefault();});
explorerOverflow.addEventListener('toggle',()=>{if(!explorerOverflow.open)return;const rect=explorerOverflow.querySelector('summary')!.getBoundingClientRect(),list=explorerOverflow.querySelector<HTMLElement>('.command-list')!;list.style.position='fixed';list.style.left=Math.max(4,Math.min(rect.left,innerWidth-248))+'px';list.style.top=Math.max(4,Math.min(rect.bottom+4,innerHeight-list.offsetHeight-4))+'px';});
const panelState=()=>{$('toggle-sidebar').setAttribute('aria-pressed',String(!$('sidebar').hidden));$('toggle-terminal').setAttribute('aria-pressed',String(!$('terminal-panel').hidden));};new MutationObserver(panelState).observe($('sidebar'),{attributes:true,attributeFilter:['hidden']});new MutationObserver(panelState).observe($('terminal-panel'),{attributes:true,attributeFilter:['hidden']});panelState();

// ---- Shell: projects, AI launch, status, palette and window controls ----
const toasts=createToasts();
const launchButton=document.createElement('button');launchButton.id='launch-ais';launchButton.title='Open all your AI terminals (F10)';launchButton.append(uiIcon('launch'),'Launch AIs');
$('quick-open').replaceChildren(uiIcon('search'),'Go to file…');const quickKeys=document.createElement('kbd');quickKeys.textContent='Ctrl P';$('quick-open').append(quickKeys);
topbar.insertBefore($('workspace-name'),$('quick-open'));const paletteButton=document.createElement('button');paletteButton.id='palette-open';paletteButton.title='Everything TX can do (Ctrl+Shift+P)';{const text=document.createElement('span'),keys=document.createElement('kbd');text.textContent='Commands';keys.textContent='Ctrl Shift P';paletteButton.append(uiIcon('terminal'),text,keys);}paletteButton.onclick=()=>palette.open();topbar.insertBefore(paletteButton,$('settings-open'));topbar.insertBefore(launchButton,$('settings-open'));topbar.setAttribute('data-tauri-drag-region','');
if(desktop){
 const controls=document.createElement('div');controls.className='window-controls';
 const control=(id:string,icon:string,label:string,run:()=>Promise<void>)=>{const b=document.createElement('button');b.id=id;b.tabIndex=-1;b.append(uiIcon(icon));b.setAttribute('aria-label',label);b.title=label;b.onclick=()=>void run().catch(e=>notice(e,true));controls.append(b);};
 control('window-minimize','minimize','Minimize window',async()=>{window.dispatchEvent(new Event('tx-minimized'));await getCurrentWindow().minimize();});
 control('window-maximize','maximize','Maximize or restore window',()=>getCurrentWindow().toggleMaximize());
 control('window-close','close','Close window',()=>getCurrentWindow().close());
 topbar.append(controls);
}
let launching=false,launchQueued=false;
type Pane=ReturnType<typeof terminals.sessions>[number];
/** Set once the project's saved terminals were handled, so an empty screen never replaces them. */
function rememberTerminals(){
 if(!root||sessionReady!==root||switching||closing)return;
 const open=terminals.sessions().filter(t=>!t.profile.login&&t.profile.command!=='lazygit'&&t.workspace===root).map(t=>{
  // A terminal that never started still points at the one that held its conversation.
  const source=t.launched?t.id:t.resumed;return{source:source??t.id,profile:t.profile.id,used:source!==undefined&&!!t.used,...(t.profile.copy?{copy:t.profile.copy}:{}),...(t.profile.at?{at:t.profile.at}:{}),...(t.profile.work?{work:t.profile.work}:{}),...(t.cleanupConfirmed===false?{unclean:true}:{})};
 });
 saveSession(root,terminals.split(),[...open,...notReopened.filter(k=>!open.some(t=>sameTerminal(t,k)))],$('terminal-panel').parentElement!.classList.contains('terminal-maximized'));
}
function inPlace(p:import('./settings').Profile,{copy,at,work=''}:{copy?:string;at?:string;work?:string}){return copy?{...p,copy,work,label:`${p.label} · ${copy}`}:at?{...p,at,work,label:`${p.label} · ${at.split('/').pop()}`}:{...p,work};}
async function reopenTerminals(){
 const project=root,saved=reopens()?loadSession(project):undefined;
 notReopened=[];if(!saved||launching||terminals.total()){notReopened=saved?.terminals??[];sessionReady=project;displayNotice.finish(0);return;}
 launching=true;launchButton.disabled=true;let opened=0;const skipped:string[]=[];notReopened=[...saved.terminals];
 try{
  await loadAccountProfiles();const profiles=availableProfiles(appSettings.get());layout.toggleTerminal(true);if(saved.maximized)layout.toggleTerminalMaximized(true);
  for(const t of saved.terminals){
   if(root!==project||switching||closing)return;
   const profile=profiles.find(p=>p.id===t.profile);
   if(!profile){skipped.push('an account or profile that is not available');continue;}
   if(t.unclean){skipped.push(`${profile.label}, whose last process may still be running`);continue;}
   if(terminals.room(t.work??'')<=0){skipped.push(`${profile.label}, because the terminal limit is reached`);continue;}
   const item=await terminals.spawn(inPlace(profile,t),t.used?t.source:undefined);if(!item){skipped.push(profile.label);continue;}
   // From here the terminal itself is saved, and keeps the way back even when its start failed.
   notReopened=notReopened.filter(k=>k!==t);if(item.running)opened++;
   if(terminals.total()>1)terminals.arrange(saved.split);
  }
 }finally{launching=false;launchButton.disabled=false;if(root===project){sessionReady=project;rememberTerminals();}}
 displayNotice.finish(aiSessions().length,skipped.length>0||opened<saved.terminals.length);
 const left=[...notReopened];
 if(root===project&&skipped.length)toasts.show({text:`Not reopened: ${skipped.join('; ')}. TX will try again next time.`,tone:'attention',action:{label:'Forget',run:()=>forgetSaved(project,left)}});
 else if(opened)toasts.show({text:`${opened===1?'1 terminal':opened+' terminals'} reopened where you left off.`,tone:'done'});
}
const warned=new Set<number>();
/** Switching conversations inside a CLI cannot be stopped, so the user is told. */
function warnConflict(item:Pane){if(warned.has(item.id))return;warned.add(item.id);toasts.show({text:`${item.profile.label} is in a conversation that is also open in another terminal. Close one of them.`,tone:'attention',action:{label:'Show',run:()=>{layout.toggleTerminal(true);terminals.focus(item.id);}}});}
/** The id can appear before the backend has finished registering the terminal. */
async function noteConversation(item:Pane){
 const id=item.conversation;for(let i=0;i<200&&item.starting&&!item.removed;i++)await new Promise(r=>setTimeout(r,50));
 if(item.launched&&item.conversation===id&&item.workspace===root){const state=await invoke<{conflict?:boolean}|null>('terminal_tools_state',{id:item.id,hint:id}).catch(()=>null);if(state?.conflict)warnConflict(item);}
}
async function reopenAi(item:Pane){
 if(switching||closing||launching)return;
 try{await loadAccountProfiles();const found=availableProfiles(appSettings.get()).find(p=>p.id===item.profile.id),profile=found?inPlace(found,item.profile):item.profile;await terminals.replaceStopped(item.id,profile,item.used?(item.launched?item.id:item.resumed):undefined);}catch(e){notice(e,true);}
}
function terminalExited(item:Pane){
 if(item.profile.mcpLogin)return; // Connection OAuth is not an AI account login or a request to start work.
 if(item.profile.command==='lazygit'){if(item.exitCode===0){terminals.discard(item.id);void refresh();}else notice('Lazygit closed with an error. If it is not installed for this project, install it first.',true);return;}
 if(!item.profile.login||item.exitCode!==0||!item.profile.accountId||switching||closing)return;
 const id=item.profile.accountId,name=item.profile.label.replace(/ · Sign in$/,'');terminals.discard(item.id);
 void accountTerminal(id).then(()=>toasts.show({text:`${name} is signed in.`,tone:'done',action:{label:'Add another',run:()=>void addAccount()}}));
}
async function openLazygit(){
 if(previewGuard()||switching||closing)return;if(!root){notice('Open a project first.',true);return;}
 layout.toggleTerminal(true);const open=terminals.sessions().find(t=>t.profile.command==='lazygit'&&(t.running||t.starting));
 if(open){terminals.focus(open.id);return;}
 const item=await terminals.spawn({id:'lazygit',label:'Lazygit',command:'lazygit',args:[]});
 if(item?.running&&terminals.count()>1&&terminals.split()!=='none')terminals.zoom();
}
async function launchAis(){
 if(previewGuard()||launchQueued)return;
 // Pressed while a project is opening: launch in that project once it is ready, however long that takes.
 if(switching){
  if(document.querySelector('dialog[open]')||contextMenuOpen())return;
  launchQueued=true;const before=projectsOpened;notice('Your AIs will open when the project is ready.');
  try{while((switching||launching)&&!closing)await new Promise(r=>setTimeout(r,50));}finally{launchQueued=false;}
  // The open failed or was cancelled; its own message explains why.
  if(closing||root&&projectsOpened===before)return;
 }
 if(!root){notice('Open a project first, then launch your AIs.',true);palette.open('Projects');return;}
 if(launching||switching||closing)return;const openedRoot=root,/* The user may look at another project meanwhile. */work=groups.shown();launching=true;launchButton.disabled=true;
 try{
  await loadAccountProfiles();if(root!==openedRoot||switching||closing)return;const wanted=launchSet(availableProfiles(appSettings.get()));
  if(!wanted.length){notice('Add an AI account for this project in Agents first.',true);return;}
  const open=terminals.sessions().filter(t=>(t.running||t.starting)&&(t.profile.work??'')===work),missing=wanted.filter(p=>!open.some(t=>!t.profile.copy&&t.profile.id===p.id||!t.profile.copy&&!!p.accountId&&t.profile.accountId===p.accountId));
  layout.toggleTerminal(true);
  if(!missing.length){notice('Your AIs are already open.');terminals.arrange(roomy(terminals.count()));return;}
  const room=terminals.room(work);
  if(missing.length>room)notice(`Only ${Math.max(0,room)} more terminals fit. Raise the limit in Settings or close one.`,true);
  layout.toggleTerminalMaximized(true);let started=0;
  for(const profile of missing.slice(0,Math.max(0,room))){
   if(root!==openedRoot||switching||closing)break;const item=await terminals.spawn({...profile,work});if(item?.running)started++;
   const there=appSettings.get().terminal.maxSessions-terminals.room(work);terminals.arrange(roomy(there));
  }
  if(started)notice(`${started} AI ${started===1?'terminal is':'terminals are'} ready.`);
 }finally{launching=false;launchButton.disabled=false;}
}
launchButton.onclick=$('welcome-launch').onclick=()=>void launchAis();
$('launch-choose').onclick=()=>void (async()=>{if(!root){notice('Open a project first.',true);return;}await loadAccountProfiles();chooseLaunch(availableProfiles(appSettings.get()),()=>void launchAis(),()=>void addAccount());})();

type Terminal=ReturnType<typeof terminals.sessions>[number];
const aiSessions=()=>terminals.sessions().filter(t=>t.running&&isAiCommand(t.profile.command));
/** One AI for each project may lead: it messages the others without the usual limit. Kept by account, so Restore finds it. */
const LEAD='tx.lead.v1',leadKey=(t:{profile:{accountId?:string;label:string;work?:string}})=>`${t.profile.accountId??t.profile.label}|${t.profile.work??''}`;
const leads=():Record<string,string>=>{try{const v=JSON.parse(localStorage.getItem(LEAD)??'{}');return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}catch{return {};}};
const canLead=()=>terminals.sessions().filter(t=>t.running&&isAiCommand(t.profile.command)&&!t.profile.login);
/** The very terminal that leads. Two terminals can have one account, and the kept key alone cannot tell them apart. */
let leader:{root:string;id:number}|undefined;
/** The first AI of a project leads until the user chooses another one, or none. */
const leadId=()=>{if(!root)return;const key=leads()[root];if(key==='none')return;const open=canLead();
 if(key){const same=open.filter(t=>leadKey(t)===key),now=same.find(t=>leader?.root===root&&t.id===leader.id)??same[0];if(now)leader={root,id:now.id};return now?.id;}
 if(open.length<2||!talk?.on())return;localStorage.setItem(LEAD,JSON.stringify({...leads(),[root]:leadKey(open[0])}));leader={root,id:open[0].id};return open[0].id;};
function setLead(t:import('./terminals').Item){const all=leads(),off=leadId()===t.id;all[root]=off?'none':leadKey(t);leader=off?undefined:{root,id:t.id};localStorage.setItem(LEAD,JSON.stringify(all));aiList.paint();
 notice(off?`${t.displayName??t.profile.label} no longer leads. The AIs have the limit of six messages again.`:`${t.displayName??t.profile.label} leads now. It can hand out work to the other AIs without the limit of six messages, and that uses their limits too.${talk.on()?'':' Switch on “AIs can talk” so that it can reach them.'}`);}
const talk=createTalk($<HTMLButtonElement>('talk-toggle'),$<HTMLButtonElement>('talk-log'),{lead:leadId,chosen:on=>{setTalksHere(root,on);renderWelcome();},wanted:()=>talksHere(root),project:()=>root,ready:()=>!switching&&!closing,sessions:()=>terminals.sessions(),notice,
 blockedReason:id=>terminals.sessions().find(t=>t.id===id)?.profile.command==='grok'?terminals.deliveryReason(id):undefined,
 idle:id=>terminals.idle(id),type:async(id,text,wanted)=>(await terminals.deliver(id,text,undefined,wanted))!=='refused',
 needsUser:(text,id)=>toasts.show({text,tone:'attention',action:{label:'Show',run:()=>{layout.toggleTerminal(true);const item=terminals.sessions().find(t=>t.id===id);if(item?.profile.command==='grok')item.chat?.show('terminal');terminals.focus(id);}}})});
// Another TX window changed the switch: it counts here too.
window.addEventListener('storage',e=>{if(e.key!=='ax.talk.always'&&e.key!==null||!root||switching)return;renderWelcome();void talk.follow();});
const sinceView=createSince($('since-bar'),{project:()=>root,visible:()=>mode==='changes',refresh:()=>void refresh(),open:(tree,path)=>void showSince(tree,path),row:(path,status,run)=>fileButton(path,status,run),notice,git:()=>git.show()});
const result=createResult({project:()=>root,task:id=>records.tasks().find(t=>t.id===id),proof:id=>challenge.show(id),test:()=>records.show(),notice,
 changes:async t=>{
  if(t.copyName){const d=await invoke<{text:string}>('copies',{given:{action:'diff',name:t.copyName,workspaceRoot:root}});return{since:true,open:()=>copies.show(),files:[...d.text.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)].map(m=>({path:m[1],status:'M'}))};}
  const found=await sinceView.from(t.at).catch(()=>undefined);if(found)return{since:true,files:found.files,open:path=>void showSince(found.tree,path)};
  return{since:false,files:latestChanges.map(c=>({path:c.path,status:c.status})),open:path=>void showFile(path,true)};
 },
 say:async(t,text)=>{const own=root;if(!aiSessions().some(s=>s.id===t.sessionId&&s.running))return'refused';const got=await terminals.deliver(t.sessionId,text,'Your words',()=>root===own&&!switching&&!closing);if(got==='sent')terminals.submitted(t.sessionId);return got;},
 commit:message=>git.show('changes',message)});
const git=createGit({project:()=>root,blocked:()=>switching||closing?'Wait until the project is ready.':dirty()||saves.size?'Save your open files first.':undefined,changed:()=>{languageClient?.filesChanged(latestChanges.map(c=>c.path));void refresh().then(()=>reloadActive(true));},open:path=>void showFile(path,false),notice});
const challenge=createChallenge($<HTMLButtonElement>('challenge-open'),{asked:()=>records.asked(),project:()=>root,sessions:()=>aiSessions().filter(t=>!t.profile.copy),inCopies:()=>aiSessions().some(t=>t.running&&!!t.profile.copy),notice,send:sendTo,refresh:()=>void refresh(),
 ready:()=>switching||closing?'Wait until the project is ready.':wslDisconnected?'WSL is disconnected. Reconnect first.':dirty()||saves.size?'Save your files first, so the challenge sees them.':undefined,
 recorded:()=>{if(!records.on())return false;records.show();return true;},now:()=>records.on()?records.current()||undefined:undefined,
 accounts:async()=>{await loadAccountProfiles();return accountProfiles.filter(p=>p.accountId&&['claude','codex'].includes(p.command));},
 open:(file,line)=>void showFile(file,false).then(()=>{if(line&&editor?.snapshot()?.path===file)editor.goTo(line);}),
 tell:(text,tone,run)=>{toasts.show({text,tone,action:{label:'Show',run}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`Challenge · ${projectName(root)}`,body:text}).catch(()=>{});}});
let followLocal=async()=>{};
let forgetTask=(id:string)=>{void id;};
const records=createRecords({project:()=>root,sessions:()=>terminals.sessions(),notice,byHand:()=>challenge.show(),proof:id=>challenge.show(id),focus:id=>{layout.toggleTerminal(true);terminals.focus(id);},changed:()=>{challenge.paint();paintNext();board?.paint();void followLocal();},forgot:id=>forgetTask(id),result:id=>result.show(id),
 tell:(text,tone)=>{toasts.show({text,tone,action:{label:'Show',run:()=>records.show()}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`Challenge · ${projectName(root)}`,body:text}).catch(()=>{});}});
const setup=createSetup($('project-setup'),{project:()=>root,ais:()=>launchSet(availableProfiles(appSettings.get())).filter(p=>p.accountId).length,checkpoints:()=>sinceView.auto(),notice,refresh:()=>void refresh(),challenge:()=>challenge.show(),addAccount:()=>void (accountProfiles.length?addAccount():startEasySetup()),
 talk:async on=>{setTalksHere(root,on);if(talk.on()!==on)await talk.set(on);}});
const copies=createCopies({asked:()=>records.asked(),project:()=>root,notice,sessions:()=>terminals.sessions(),refresh:()=>void refresh(),ready:()=>!switching&&!closing&&!dirty()&&!saves.size,
 ais:aiProfiles,open:async(profile,copy)=>{await openInCopy(profile,copy);}});
async function aiProfiles(){await loadAccountProfiles();const all=availableProfiles(appSettings.get()).filter(isAi),own=all.filter(p=>p.accountId);return own.length?own:all;}
/** More than four terminals are too small to read, so they start as cards. */
function roomy(n:number):import('./terminals').Split{return n>4?'watch':n>2?'grid':n>1?'columns':'none';}
async function openInCopy(profile:import('./settings').Profile,copy:string){layout.toggleTerminal(true);const item=await terminals.spawn(inPlace(profile,{copy,work:groups.shown()}));if(item)terminals.arrange(roomy(terminals.count()));return item;}
const pullRequests=createPullRequests({project:()=>root,sessions:aiSessions,active:()=>terminals.active()?.id,send:sendTo,notice,git:()=>git.show()});
const openedPulls=watchOpened({project:()=>root,wanted:()=>asks.wants('pull'),drafts:()=>asks.drafts(),opened:(key,facts,draft)=>asks.happened('pull',key,facts,undefined,draft)});
const builds=createBuilds({project:()=>root,waited:()=>asks.wants('build'),failed:(key,facts)=>asks.happened('build',key,facts),sessions:aiSessions,active:()=>terminals.active()?.id,send:sendTo,notice,
 tell:(text,open)=>{toasts.show({text,tone:'attention',action:{label:'Give it to an AI…',run:open}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`GitHub · ${projectName(root)}`,body:text}).catch(()=>{});}});
/** What each local skill starts with: the open changes, the open code or the last output. */
async function forLocal(skill:string){
 if(skill==='commit'&&root){const files=latestChanges.slice(0,30),all=(await Promise.all(files.map(c=>invoke<string>('git_diff',{path:c.path}).catch(()=>'')))).map((d,i)=>d||`New or unreadable file: ${files[i].path}`);return all.length?{text:all.join('\n'),from:`${files.length} changed ${files.length===1?'file':'files'}${latestChanges.length>files.length?` of ${latestChanges.length}`:''}`}:undefined;}
 if(skill==='document'){const chosen=editor?.selected();if(chosen)return{text:`${chosen.path}\n${chosen.text}`,from:'your selection'};const open=editor?.snapshot();return open?{text:`${open.path}\n${open.text}`,from:open.path}:undefined;}
 if(skill==='summary'){const item=terminals.active();return item?{text:terminals.snapshot(item.id).slice(-15000),from:item.displayName??item.profile.label}:undefined;}
 return;
}
const local=createLocal({project:()=>root,keep:(text,from)=>reader.keep(text,from),read:()=>void reader.show('documents'),active:()=>terminals.active(),dictate:(id,listening,silent)=>terminals.dictate(id,listening,silent),send:sendTo,notice,given:forLocal,names:()=>['TypeScript','npm','GitHub',...new Set([...(editor?.tabs()??[]).map(t=>t.path),...latestChanges.map(c=>c.path)].map(p=>p.split('/').pop()!))].slice(0,40)});
/** A finished recorded task becomes local drafts. Nothing is sent, and a long text is not shortened. */
const DRAFTS='tx.localDrafts.v1';
type DraftStore={started:Record<string,true>;done:Record<string,string[]>;skipped:Record<string,{key:string;reason:string}[]>};
const emptyStore=():DraftStore=>({started:{},done:{},skipped:{}});
const loadDrafts=():DraftStore=>{try{const v=JSON.parse(localStorage.getItem(DRAFTS)||'null');if(v&&typeof v==='object')return{started:v.started??{},done:v.done??{},skipped:v.skipped??{}};}catch{}return emptyStore();};
const saveDrafts=(s:DraftStore)=>localStorage.setItem(DRAFTS,JSON.stringify(s));
const secretName=(path:string)=>{const name=path.replace(/\\/g,'/').split('/').pop()!.toLowerCase();return name.startsWith('.env')||name.endsWith('.pem')||name.endsWith('.key')||name.startsWith('id_')||name.includes('secret')||name.includes('credential');};
const finishedKey=(task:{id:string;revision:string})=>`${task.id}:${task.revision}`;
const alreadyFinished=(task:{parentTaskId?:string|null;capture?:{finished?:boolean};request?:{complete?:boolean;text?:string}})=>!task.parentTaskId&&!!task.capture?.finished&&task.request?.complete!==false&&!!task.request?.text?.trim();
async function localReady(){try{const view=await invoke<{running?:boolean;models?:string[];setup?:{model?:string}}>('local_ai',{given:{action:'view'}});return!!view?.running&&!!view.setup?.model&&Array.isArray(view.models)&&view.models.includes(view.setup.model);}catch{return false;}}
followLocal=async function(){
 const own=root;if(!own||!records.on())return;
 if(!await localReady()||own!==root||!records.on())return;
 const store=loadDrafts(),tasks=records.tasks();
 if(!store.started[own]){
  store.started[own]=true;
  store.done[own]=[...new Set([...(store.done[own]??[]),...tasks.filter(alreadyFinished).map(finishedKey)])];
  saveDrafts(store);return;
 }
 const done=new Set(store.done[own]??[]),skipped=[...(store.skipped[own]??[])];
 for(const task of tasks){
  if(!alreadyFinished(task))continue;
  const key=finishedKey(task);if(done.has(key))continue;
  const source={project:own,id:key,taskId:task.id,revision:task.revision,sourceId:task.request.sourceId||task.id};
  const parts=[`What you asked:\n${task.request.text}`];
  for(const extra of task.corrections)if(extra.text?.trim())parts.push(`What you added:\n${extra.text}`);
  if(task.claims?.text?.trim())parts.push(`What the AI said:\n${task.claims.text}`);
  const paths=(task.claimedFiles??[]).filter(path=>path&&!secretName(path));
  if(paths.length)parts.push(`Changed files:\n${paths.join('\n')}`);
  const text=parts.join('\n\n');
  if(!text.trim()){done.add(key);continue;}
  if(text.length>20000){done.add(key);if(!skipped.some(s=>s.key===key))skipped.push({key,reason:'This task was too long for a local note, so it was left as it is.'});continue;}
  done.add(key);store.done[own]=[...done];store.skipped[own]=skipped;saveDrafts(store);
  void local.capture({kind:'task',text:[task.request.text,...task.corrections.map(c=>c.text)].join('\n').trim(),source}).catch(()=>{});
  if(own!==root)return;
  void local.finished({text,source,files:[]}).catch(()=>{const again=loadDrafts();again.done[own]=(again.done[own]??[]).filter(k=>k!==key);saveDrafts(again);});
 }
 store.done[own]=[...done];store.skipped[own]=skipped;saveDrafts(store);
}
forgetTask=id=>{
 const own=root;if(!own)return;
 const store=loadDrafts();
 store.done[own]=(store.done[own]??[]).filter(k=>k!==id&&!k.startsWith(id+':'));
 store.skipped[own]=(store.skipped[own]??[]).filter(s=>s.key!==id&&!s.key.startsWith(id+':'));
 saveDrafts(store);void local.forget(id).catch(()=>{});
};
void followLocal();
const fileGuard=createFileGuard({project:()=>root,open:()=>aiSessions().filter(t=>t.running).length,tell:(text,tone,action,more)=>toasts.show({text,tone,action,more}),notice,openBoard:()=>$('status-team').click()});
const undo=createUndo({project:()=>root,sessions:()=>terminals.sessions(),notice});
const sharedSetup=createSharedSetup({accounts:async()=>{await loadAccountProfiles();return accountProfiles;},signIn:async(profile,name)=>{
 if(!root||switching||closing)throw Error('Open a project before signing in.');
 const existing=terminals.sessions().find(t=>t.running&&t.profile.accountId===profile.accountId&&t.profile.mcpLogin===name);if(existing){layout.toggleTerminal(true);terminals.focus(existing.id);return;}
 layout.toggleTerminal(true);const next=await terminals.spawn({...profile,id:'mcp-login:'+profile.accountId+':'+name,label:profile.label+' · Connection sign-in',login:true,mcpLogin:name,args:[],work:'',copy:undefined,at:undefined});
 if(!next||(!next.running&&next.exitCode!==0))throw Error('Codex could not open sign-in; check its account setup and try again.');terminals.focus(next.id);
},open:()=>aiSessions().filter(t=>t.running&&!t.profile.login).length,project:()=>{const at=root;return at?()=>{if(root===at)void openProjectRules();}:undefined;},notice});
if(desktop)void sharedSetup.load().catch(()=>{/* Shown when the user opens it. */});
async function openProjectRules(){try{await invoke('read_file',{path:'AGENTS.md'});await showFile('AGENTS.md',false);}catch{notice('This project has no rules of its own yet. Its start page adds them: “Shared brief”.');}}
const secrets=createSecrets({project:()=>root,sessions:aiSessions,active:()=>terminals.active()?.id,send:sendTo,notice});
const race=createRace({asked:()=>records.asked(),project:()=>root,notice,sessions:()=>terminals.sessions(),room:()=>appSettings.get().terminal.maxSessions-terminals.count(),ais:aiProfiles,open:openInCopy,copies:()=>copies.show(),
 ready:()=>!root?'Open a project first.':switching||closing?'Wait until the project is ready.':wslDisconnected?'WSL is disconnected. Reconnect first.':dirty()||saves.size?'Save your files first.':undefined,
 idle:id=>terminals.idle(id),type:(id,text,wanted)=>terminals.deliver(id,text,'Your task',wanted),
 tell:(text,id)=>toasts.show({text,tone:'attention',action:{label:'Show',run:()=>{layout.toggleTerminal(true);terminals.focus(id);}}})});
const site=createSite($('layout'),{project:()=>root,sessions:aiSessions,send:sendTo,notice,resized:()=>{fitTerminal();queueResize();}});
$('web-preview-open').onclick=()=>{if(!previewGuard())void site.toggle();};
/** A picture pasted or dropped on an AI: it gets the path of a stored copy. */
async function givePicture(id:number,given:{data?:string;file?:string}){
 const own=root;try{const {path}=await invoke<{path:string}>('save_picture',{project:own,...given});if(own!==root)return;await terminals.insert(id,`${quoted(path)} `);notice('The picture is in the prompt. Add your question, then press Enter.');}catch(e){notice(String(e).replace(/^Error: /,''),true);}
}
if(desktop)void Promise.resolve().then(()=>getCurrentWebview().onDragDropEvent(event=>{
 if(event.payload.type!=='drop')return;const {paths,position}=event.payload,at=document.elementFromPoint(position.x/devicePixelRatio,position.y/devicePixelRatio)?.closest<HTMLElement>('.terminal-pane'),item=at&&aiSessions().find(t=>t.host===at);
 if(!item){notice('Drop a picture on the terminal of an AI.');return;}
 void (async()=>{for(const file of paths.slice(0,5))await givePicture(item.id,{file});})();
})).catch(()=>{});
function startNewProject(){
 if(previewGuard()||switching||closing)return;
 const wsl=/^wsl:\/\/([^/]+)(\/.*)$/.exec(root||recentProjects()[0]?.path||''),here=wsl?wsl[2]:(root||recentProjects()[0]?.path||'').replace(/^\\\\\?\\/,'');
 newProject({near:{distro:wsl?.[1],parent:here.replace(/[\\/][^\\/]*[\\/]?$/,'')},distros:()=>invoke<string[]>('list_wsl_distributions').then(v=>v??[]),pick:async()=>{const p=await open({directory:true,multiple:false,title:'Create the project in'});return typeof p==='string'?p:undefined;},open:(path,note)=>void chooseWorkspace(path).then(()=>{if(note)notice(note,true);})});
}
const NOTIFY='ax.notify.v1';
const recording=createRecording(()=>showProject());
/** Windows would show names in them, on top of everything. */
const notifies=()=>!recording.on()&&localStorage.getItem(NOTIFY)!=='off';
const resume=createResume({sessions:()=>terminals.sessions(),talks:()=>talk.on(),reading:id=>usage.reading(id),idle:id=>terminals.idle(id),type:(id,text,wanted)=>terminals.deliver(id,text,'Your request to continue',wanted),changed:()=>{board.paint();keepAwake();},
 tell:(text,tone,id)=>{toasts.show({text,tone,action:{label:'Show',run:()=>{layout.toggleTerminal(true);terminals.focus(id);}}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`AI usage · ${projectName(root)}`,body:text}).catch(()=>{});}});
function goOnLater(id:number){const name=terminals.sessions().find(t=>t.id===id)?.profile.label,why=resume.plan(id);notice(why??`${name} goes on by itself a minute after ${atTime(resume.planned(id)!)}. Keep TX open and do not type there, or it is called off.`,!!why);}
const AWAKE='ax.awake.v1',staysAwake=()=>localStorage.getItem(AWAKE)==='on';
/** Windows may still turn off the screen, and closing the lid or choosing Sleep still works. Closing TX ends it. */
const awake=createAwake({wanted:()=>desktop&&(resume.any()||staysAwake()&&aiSessions().some(t=>t.status==='working')),set:on=>invoke('keep_awake',{on}),
 failed:e=>notice(`Windows did not agree to stay awake, so the PC may go to sleep: ${e}`,true)});
const keepAwake=()=>void awake.check();
const usage=createUsage($<HTMLButtonElement>('status-usage'),{sessions:()=>terminals.sessions(),reset:(ids,until)=>{const own=terminals.sessions().find(t=>ids.includes(t.id))?.profile.accountId;if(own)asks.happened('limit',`${own}|${until}`,'The usage limit of this AI is over.',own);},tell:(text,tone,title,body,limited)=>{
 const own=limited?resume.cut(limited):[];
 toasts.show({text,tone,...(limited?{action:{label:'Continue in another AI',run:()=>continuity?.continueFrom(limited[0])}}:{}),...(own.length?{more:{label:'Continue when it resets',run:()=>own.forEach(goOnLater)}}:{})});
 if(title&&desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title,body}).catch(()=>{});
}});
const usageOverview=createUsageOverview({working:()=>terminals.sessions().filter(t=>t.running&&t.launched&&!t.profile.login&&isAiCommand(t.profile.command)).length,limits:()=>usage.show()});
const fresh=createFresh({sessions:()=>terminals.sessions(),can:()=>!!root&&!switching&&!closing,idle:id=>terminals.idle(id),project:()=>root,send:(id,text,wanted)=>terminals.deliver(id,text,'The handoff',wanted),insert:(id,text)=>terminals.insert(id,text),notice,
 replace:async(item,prepare)=>{await loadAccountProfiles();const found=availableProfiles(appSettings.get()).find(p=>p.id===item.profile.id),text=await prepare();if(!text)return;await terminals.stopForSwitch(item.id);return{text,next:await terminals.replaceStopped(item.id,found?inPlace(found,item.profile):item.profile)};},moved:(from,to)=>{board.moved(from,to);challenge.moved(from,to);},
 tell:(text,tone,id,action)=>{toasts.show({text,tone,action:action??{label:'Show',run:()=>{layout.toggleTerminal(true);terminals.focus(id);}}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`AI chat · ${projectName(root)}`,body:text}).catch(()=>{});}});
const finishedAis=createFinished($<HTMLButtonElement>('status-finished'),{sessions:aiSessions,seen:item=>!away&&document.hasFocus()&&!!item.host.offsetParent,show:id=>{layout.toggleTerminal(true);terminals.focus(id);}});
const asks=createAsks({asked:()=>records.asked(),project:()=>root,sessions:aiSessions,usage:label=>usage.of(label),notice,send:sendTo,read:id=>void reader.show('news',id),changed:()=>{board?.paint();reader?.paint();},
 accounts:async()=>{await loadAccountProfiles();return accountProfiles.filter(p=>p.accountId&&['claude','codex','grok'].includes(p.command));},
 tell:(text,attention)=>{toasts.show({text,tone:attention?'attention':'done',action:{label:'Show',run:()=>board.show()}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`Team · ${projectName(root)}`,body:text}).catch(()=>{});},addAccount:()=>void addAccount()});
const reader=createReader($<HTMLButtonElement>('status-news'),{sessions:aiSessions,send:sendTo,active:()=>terminals.active()?.id,lead:leadId,project:()=>root,issues:()=>asks.issues(),seen:id=>asks.seen(id),notice,plans:()=>void asks.plans(),local:()=>void local.open('document'),addAccount:()=>void addAccount(),refreshAsks:()=>asks.refresh()});
/** What the next step is made from. */
const nowHere=()=>{const s=records.summary(),open=aiSessions().filter(t=>!t.profile.login);return{...s,ready:launchSet(availableProfiles(appSettings.get())).filter(p=>p.accountId).length,open:open.length,busy:s.busy||open.some(t=>t.status==='working'||t.status==='waiting'),changes:latestChanges.length};};
const nextNow=()=>root?nextStep(nowHere()):undefined;
function takeStep(step:Step){
 const lead=leadId(),ai=aiSessions().find(t=>t.id===lead)??aiSessions()[0];
 if(step.id==='connect')startEasySetup();else if(step.id==='open')void launchAis();else if(step.id==='look')reviewChanges();
 else if(step.id==='ask'){if(!ai)return;layout.toggleTerminal(true);terminals.focus(ai.id);notice(`Type what you want in ${ai.displayName??ai.profile.label}, then press Enter.`);}
 else records.show(step.task);
}
function paintNext(){const b=$<HTMLButtonElement>('status-next'),step=nextNow();b.hidden=!step;if(!step)return;b.textContent=`Next: ${step.button}`;b.title=step.text;b.onclick=()=>takeStep(step);}
const board=createBoard($<HTMLButtonElement>('status-team'),{records:()=>records.cards(),openRecord:id=>records.show(id),next:nextNow,take:takeStep,guide:()=>guide(nowHere()),project:()=>root,unseen:()=>away||document.hidden,sessions:aiSessions,limits:()=>usage.limits(),results:()=>asks.results(),openResult:id=>void asks.plans(id),ask:()=>void asks.show(),plans:()=>void asks.plans(),changes:()=>latestChanges.map(c=>c.path),notice,send:sendTo,
 focus:id=>{layout.toggleTerminal(true);terminals.focus(id);},goOn:id=>continuity?.continueFrom(id),later:{cut:ids=>resume.cut(ids),planned:id=>resume.planned(id),all:()=>resume.all(),plan:goOnLater,cancel:id=>resume.cancel(id)},
 tell:text=>{toasts.show({text,tone:'attention',action:{label:'Show',run:()=>board.show()}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`Team · ${projectName(root)}`,body:text}).catch(()=>{});}});
const plan=createPlan({project:()=>root,asked:()=>records.asked(),sessions:aiSessions,idle:id=>terminals.idle(id),limited:id=>usage.limits().find(l=>l.ids.includes(id))?.until,send:(id,text,wanted,still)=>terminals.deliver(id,text,'A step of the plan',wanted,still),
 focus:id=>{layout.toggleTerminal(true);terminals.focus(id);},changed:()=>aiList.paint(),notice,
 tell:text=>{toasts.show({text,tone:'attention',action:{label:'Show',run:()=>plan.show()}});if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`Plan · ${projectName(root)}`,body:text}).catch(()=>{});}});
/** What a project of this workspace is doing. An AI that waits for the user counts most. */
const groupState=(work:string)=>{const all=terminals.sessions().filter(t=>(t.running||t.starting)&&(t.profile.work??'')===work),ais=all.filter(t=>isAiCommand(t.profile.command));return ais.some(t=>t.status==='waiting')?'waiting':ais.some(t=>t.status==='working')?'working':ais.some(t=>t.host.dataset.finished!==undefined)?'finished':all.length?'open':'';};
const groups=createGroups($('group-rail'),$('group-head'),{root:()=>root,state:groupState,notice,start:()=>{layout.toggleTerminal(true);profileTrigger.click();},
 folders:async path=>(await invoke<{entries:Entry[]}>('list_directory',{path})).entries.filter(e=>e.directory).map(e=>e.path.replaceAll('\\','/')),
 changed:()=>{terminals.regroup();aiList.paint();terminals.active()?.term?.focus();}});
setInterval(()=>groups.tick(),1000);
const remoteBadge=document.createElement('button');remoteBadge.id='remote-badge';remoteBadge.hidden=true;document.querySelector('.statusbar')!.append(remoteBadge);
/** What another device or machine of the user may do with the AIs of this window. */
const bridge:Bridge={project:()=>root,ais:()=>aiSessions().filter(t=>!t.profile.login),screen:id=>terminals.snapshot(id),notice,
 deliver:(id,text,wanted,still)=>terminals.deliver(id,text,'A prompt from your other device',wanted,still),before:item=>beforePrompt(item),submitted:id=>{terminals.submitted(id);const t=terminals.sessions().find(t=>t.id===id);if(t)board.asked(t);},press:(id,key,same,wanted,still)=>terminals.press(id,key,same,wanted,still),interrupt:(id,still)=>terminals.interrupt(id,still),attention:(text,run)=>toasts.show({text,tone:'attention',action:{label:'Look',run}})};
const remote=createRemote(remoteBadge,bridge);
const machinesBadge=document.createElement('button');machinesBadge.id='machines-badge';machinesBadge.hidden=true;document.querySelector('.statusbar')!.append(machinesBadge);
const machines=createMachines(machinesBadge,{...bridge,name:projectName,changed:()=>aiList.paint()});
const aiList=createAiList($('ai-list'),{others:()=>machines.others(),openOther:(machine,ai)=>machines.open(machine,ai),lead:leadId,parts:id=>fresh.count(id),handoffs:id=>fresh.parts(id),openHandoff:(id,part)=>void fresh.show(id,part),plan:()=>plan.label(),openPlan:()=>plan.show(),sessions:()=>terminals.sessions().filter(t=>isAiCommand(t.profile.command)&&!t.profile.login&&(t.profile.work??'')===groups.shown()),active:()=>terminals.active()?.id,move:(id,target,place)=>terminals.move(id,target,place),show:id=>{layout.toggleTerminal(true);terminals.focus(id);},quiet:id=>{const t=terminals.sessions().find(t=>t.id===id);return t?quietText({status:t.status,limited:usage.limits().some(l=>l.ids.includes(id)),progress:t.progress,wroteAt:t.wroteAt,activeAt:t.activeAt}):'';},pace:id=>usage.pace(id)});
const workingSince=new Map<number,number>();
function paintAiStatus(){
 aiList.paint(); resume.tick();race.tick();if(desktop&&root&&!switching){void builds.check();void openedPulls.check();}board.paint();paintNext();keepAwake();
 const list=aiSessions(),host=$('status-ai'),count=(s:string)=>list.filter(t=>t.status===s).length;host.replaceChildren();
 for(const [status,label] of [['waiting','need you'],['working','working'],['ready','ready'],['unknown','unknown']] as const){const n=count(status);if(!n)continue;const b=document.createElement('span');b.dataset.status=status;b.textContent=`${n} ${status==='waiting'&&n===1?'needs you':label}`;host.append(b);}
}
function aiStatusChanged(item:Terminal,previous:string){
 if(previous==='working'&&item.status!=='working')void undo.scan(item);
 paintAiStatus();
 // The launch line is true only while every AI it counted is still ready.
 if(/^\d+ AI terminals? (?:is|are) ready\.$/.test($('notice').textContent??'')&&aiSessions().some(ai=>ai.status!=='ready'))notice('');
 if(item.status==='working'){resume.started(item.id);if(!workingSince.has(item.id))workingSince.set(item.id,Date.now());return;}
 const worked=Date.now()-(workingSince.get(item.id)??Date.now());if(item.status!=='waiting')workingSince.delete(item.id);
 const finished=item.status==='ready'&&previous==='working';if(finished)challenge.finished(item);if(item.status!=='waiting'&&!finished)return;
 const watching=!away&&document.hasFocus()&&!!item.host.offsetParent;if(watching)return;if(finished)finishedAis.add(item);
 toasts.show({text:item.status==='waiting'?`${item.profile.label} needs your answer.`:`${item.profile.label} finished.`,tone:item.status==='waiting'?'attention':'done',action:{label:'Show',run:()=>{layout.toggleTerminal(true);terminals.focus(item.id);}}});
 if(!desktop||!away&&document.hasFocus())return;
 void getCurrentWindow().requestUserAttention(2).catch(()=>{});
 // A short answer is not worth interrupting other work for.
 if(notifies()&&(item.status==='waiting'||worked>=10000)){const name=item.displayName??item.profile.label,about=task(item.title,item.profile.label);
  // What it is about first, as in Claude Desktop. The AI is named below, because there can be several.
  void invoke('notify_user',{title:about?`${about.length>70?about.slice(0,69).trimEnd()+'…':about} · ${projectName(root)}`:projectName(root),body:item.status==='waiting'?`${name} needs your input to continue`:`${name} finished a task`,id:item.id}).catch(()=>{});}
}
function nextAi(){
 const list=aiSessions();if(!list.length){notice('No AI terminals are open. Press F10 to launch them.');return;}
 const at=list.findIndex(t=>t.id===terminals.active()?.id),rotated=[...list.slice(at+1),...list.slice(0,at+1)];
 const target=rotated.find(t=>t.status==='waiting')??rotated[0];layout.toggleTerminal(true);terminals.focus(target.id);
}
async function sendTo(id:number,text:string,then='Inserted. Add your question, then press Enter.'){
 try{layout.toggleTerminal(true);await terminals.insert(id,text);notice(then);return true;}
 catch(e){let copied=false;try{await navigator.clipboard.writeText(text);copied=true;}catch{}notice(`${String(e).replace(/^Error: /,'')} Nothing was inserted.${copied?' The text is on your clipboard.':''}`,true);return false;}
}
function selectionText(){
 const range=editor?.selected();if(!range)return;
 const fence='`'.repeat(Math.max(3,...[...range.text.matchAll(/`+/g)].map(m=>m[0].length+1)));
 return `${range.path}:${range.from}${range.to>range.from?`-${range.to}`:''}\n${fence}\n${range.text.replace(/\n$/,'')}\n${fence}\n`;
}
async function sendSelection(){
 const text=selectionText()??(editor?.snapshot()?`${editor.snapshot()!.path}\n`:'');if(!text){notice('Open a file or select some code first.',true);return;}
 const list=aiSessions();if(!list.length){notice('No AI terminal is open. Press F10 to launch your AIs.',true);return;}
 selectionButton.hidden=true;
 if(list.length===1){await sendTo(list[0].id,text);return;}
 pendingNotes=false;pendingText=text;palette.open('Send to');
}
let pendingText='',pendingNotes=false;
const selectionButton=document.createElement('button');selectionButton.id='send-selection';selectionButton.hidden=true;selectionButton.append(uiIcon('send'),'Send to AI');const sendKeys=document.createElement('kbd');sendKeys.textContent='Ctrl L';selectionButton.append(sendKeys);
document.querySelector('.source-panel')!.append(selectionButton);selectionButton.onpointerdown=e=>e.preventDefault();selectionButton.onclick=()=>void sendSelection();
let selectionTimer=0;
$('source').addEventListener('selection-change',()=>{clearTimeout(selectionTimer);selectionButton.hidden=true;selectionTimer=window.setTimeout(()=>{
 const range=editor?.selected(),panel=document.querySelector('.source-panel')!.getBoundingClientRect();if(!range?.box||!aiSessions().length||!$('welcome').hidden||range.box.top<panel.top||range.box.bottom>panel.bottom)return;
 selectionButton.hidden=false;const above=range.box.top-panel.top>110;
 selectionButton.style.left=Math.max(8,Math.min(range.box.left-panel.left,panel.width-selectionButton.offsetWidth-12))+'px';selectionButton.style.top=(above?range.box.top-panel.top-selectionButton.offsetHeight-6:range.box.bottom-panel.top+6)+'px';
},250);});
$('source').addEventListener('scroll',()=>{selectionButton.hidden=true;},true);$('source').addEventListener('focusout',()=>{selectionButton.hidden=true;});

function commands():Command[]{
 const click=(id:string)=>()=>$(id).click(),off=(id:string,why:string)=>($(id) as HTMLButtonElement).disabled?why:false,noProject=root?false:'Open a project first';
 const list:Command[]=[{id:'easy-setup',label:'Set up Claude or Codex…',group:'AI',icon:'addAi',run:startEasySetup},{id:'whats-new',label:"What's new in TX",group:'TX',icon:'info',run:()=>whatsNew.show()}];
 if(autostart?.available)list.push({id:'autostart',label:startLabel(),detail:autostart.other??'Open your last workspace when Windows starts',group:'TX',icon:'reopen',run:toggleAutostart});
 if(pendingNotes&&lineNotes.waiting().length)for(const t of noteReaders())list.push({id:'send-'+t.id,label:t.profile.label,detail:{waiting:'Needs you',working:'Working',ready:'Ready',unknown:'Unknown',starting:'',exited:''}[t.status],group:'Send to',icon:'send',run:()=>sendNotes(t.id)});
 else if(pendingText)for(const t of aiSessions())list.push({id:'send-'+t.id,label:t.profile.label,detail:{waiting:'Needs you',working:'Working',ready:'Ready',unknown:'Unknown',starting:'',exited:''}[t.status],group:'Send to',icon:'send',run:()=>sendTo(t.id,pendingText)});
 list.push(
  {id:'launch',label:'Launch all AIs',group:'AI',icon:'launch',keys:'F10',disabled:noProject,run:launchAis},
  {id:'launch-choose',label:'Choose AIs to launch…',group:'AI',icon:'choose',disabled:noProject,run:click('launch-choose')},
  {id:'add-account',label:'Add an AI account…',group:'AI',icon:'addAi',disabled:noProject,run:addAccount},
  {id:'reopen',label:`Reopen terminals with a project: ${reopens()?'on':'off'}`,group:'AI',icon:'reopen',run:()=>{setReopens(!reopens());notice(reopens()?'Projects will open with their last terminals and conversations.':'Projects will open without terminals.');}},
  {id:'talk',label:`AIs can talk: ${talk.on()?'on':'off'}`,detail:'Let the AIs in this project message each other',group:'AI',icon:'talk',disabled:noProject,run:()=>talk.set(!talk.on())},
  {id:'challenge',label:'Challenge this change…',detail:'Another AI tries to break it, with a failing test as proof',group:'AI',icon:'challenge',disabled:noProject,run:()=>challenge.show()},
  {id:'plan',label:'Plan: one AI hands out the work…',detail:'It proposes steps, you approve, TX gives out one at a time',group:'AI',icon:'choose',disabled:noProject,run:()=>plan.show()},
  {id:'team',label:'Team board and inbox',detail:'Who works on what, and what waits for you',group:'AI',icon:'team',disabled:noProject,run:()=>board.show()},
  {id:'recording',label:`Recording mode: ${recording.on()?'on':'off'}`,detail:'Covers account, project and branch names. Not terminals, files or dialogs',group:'View',icon:'hidden',run:()=>{const next=!recording.on();recording.set(next);if(!next)notice('Names are shown again.');}},
  {id:'builds',label:`Watch the GitHub builds of this project: ${builds.on()?'on':'off'}`,detail:'Offers a failed build to an AI. Needs the GitHub CLI',group:'AI',icon:'builds',disabled:noProject,run:()=>builds.toggle()},
  {id:'remote',label:'Your AIs on your phone or laptop…',detail:'Through your own Tailscale network',group:'AI',icon:'send',disabled:noProject,run:()=>void remote.show()},
  {id:'machines',label:'Your machines…',detail:'The AIs of your other PC, and who may reach this one',group:'AI',icon:'send',run:()=>machines.show()},
  {id:'local-ai',label:'Local AI…',detail:'Notes from finished tasks, and a key to talk. Runs on this PC.',group:'AI',icon:'ask',run:()=>void local.open()},
  {id:'deepgram',label:'Deepgram dictation…',detail:'A key for live words in Codex and Grok. Sound goes to Deepgram and costs money on your account.',group:'AI',icon:'ask',run:()=>openDeepgram(notice)},
  {id:'file-guard',label:'Never do this',detail:'Files two AIs want, and one rule for every AI. This catches mistakes. It is not a lock.',group:'AI',icon:'users',disabled:noProject,run:()=>fileGuard.show()},
  {id:'undo-prompt',label:'Undo a prompt',detail:'Put back the files that changed during one prompt',group:'AI',icon:'undo',disabled:noProject,run:()=>undo.show()},
  {id:'shared-setup',label:'Rules and tools for all AIs',detail:'Set once for Claude, Codex and Grok',group:'AI',icon:'settings',run:()=>sharedSetup.show()},
  {id:'secret',label:'Give an AI a secret…',detail:'A key in a private file instead of in the prompt',group:'AI',icon:'secret',disabled:noProject,run:()=>secrets.show()},
  {id:'race',label:'One task, several AIs…',detail:'Each works in its own copy. You compare and bring in one',group:'AI',icon:'race',disabled:noProject,run:()=>race.show()},
  {id:'race-compare',label:'Compare what several AIs did…',detail:'Their changes side by side',group:'AI',icon:'compare',disabled:noProject,run:()=>race.compare()},
  {id:'ask-several',label:'Ask several AIs…',detail:'One question, their answers side by side',group:'AI',icon:'ask',disabled:noProject,run:()=>void asks.show()},
  {id:'lead',label:'Let this AI lead the others',detail:'The AI in the terminal you used last hands out work without the limit of six messages. Again: it stops leading',group:'AI',icon:'team',disabled:noProject,run:()=>{const t=terminals.active();if(!t?.running||!isAiCommand(t.profile.command)||t.profile.login){notice('Click the terminal of the AI that should lead first.',true);return;}setLead(t);}},
  {id:'reading',label:'Reading: news, documents and saved…',detail:'News as cards, what Local AI wrote, and your bookmarks',group:'AI',icon:'news',disabled:noProject,run:()=>void reader.show()},
  {id:'plans',label:'Scheduled tasks…',detail:'An AI looks at the project at a planned time',group:'AI',icon:'plans',disabled:noProject,run:()=>void asks.plans()},
  {id:'copies',label:'Separate copies…',detail:'Give an AI its own branch and folder, then bring its work in',group:'AI',icon:'copies',disabled:noProject,run:()=>copies.show()},
  {id:'usage',label:'AI usage and limits',detail:'What each subscription has used, and when it resets',group:'AI',icon:'usage',run:()=>usageOverview.show()},
  {id:'awake',label:`Keep the PC awake while an AI works: ${staysAwake()?'on':'off'}`,detail:'Not when you close the lid or choose Sleep. The screen may turn off',group:'AI',icon:'awake',run:()=>{localStorage.setItem(AWAKE,staysAwake()?'off':'on');keepAwake();notice(staysAwake()?'TX asks Windows not to go to sleep by itself while an AI works in this window.':'Windows may go to sleep while an AI works.');}},
  {id:'terminal-find',label:'Find in terminal',detail:'Ctrl+F in a terminal',group:'Terminal',icon:'find',disabled:terminals.active()?.find?false:'Open a terminal first.',run:()=>terminals.active()?.find?.()},
  {id:'notify',label:`Windows notifications: ${notifies()?'on':'off'}`,detail:'When an AI finishes or needs you',group:'AI',icon:'notify',run:()=>{localStorage.setItem(NOTIFY,notifies()?'off':'on');notice(notifies()?'TX will notify you when an AI finishes or needs you.':'TX will not send Windows notifications.');}},
  {id:'next-ai',label:'Go to the AI that needs you',group:'AI',icon:'next',keys:'F8',run:nextAi},
  {id:'send',label:'Send selection to an AI',group:'AI',icon:'selection',keys:'Ctrl L',disabled:editor?.current()?false:'Open a file first',run:sendSelection},
  {id:'fresh',label:'Continue this Claude chat in a fresh session',detail:'Claude writes a handoff first',group:'AI',icon:'reopen',disabled:noProject,run:()=>void fresh.now(terminals.active()?.id)},
  {id:'fresh-mode',label:`Fresh session before a Claude chat is full: ${fresh.label()}`,detail:'Off, you start it, or by itself. By itself uses your plan without asking',group:'AI',icon:'history',run:()=>{const m=fresh.next();notice(m==='auto'?'TX will pause a nearly full Claude chat, save a handoff and go on in a fresh session by itself.':m==='ask'?'Claude saves a handoff when its chat is nearly full. You start the fresh session.':'TX will not ask Claude for handoffs.');}},
  {id:'switch-ai',label:'Continue this work in another AI…',group:'AI',icon:'switchAi',disabled:noProject,run:click('terminal-handoff')},
  {id:'agents',label:'Agent workflows and accounts',group:'AI',icon:'agents',run:click('agents-open')});
 for(const p of availableProfiles(appSettings.get()))list.push({id:'start-'+p.id,label:`New terminal: ${p.label}`,group:'Terminal',icon:isAiCommand(p.command)?'ai:'+p.command:'terminal',disabled:noProject,run:()=>{layout.toggleTerminal(true);return terminals.spawn(p);}});
 list.push(
  {id:'files-side',label:`Move the files to the ${layout.sidebarSide()==='left'?'right':'left'}`,group:'View',icon:'sideRight',run:moveFiles},
  {id:'view-one',label:terminals.active()?.chat?.view()==='chat'?'Show this AI as a terminal':'Show this AI as a chat',group:'AI',icon:'terminal',disabled:!terminals.active()?.chat?'Select Claude or Codex first.':terminals.active()!.chat!.swap.hidden?'Projects in WSL stay a terminal.':false,run:()=>terminals.active()?.chat?.swap.click()},
  ...(['chat','terminal'] as const).map(v=>({id:'view-all-'+v,label:`Show all AIs as a ${v}`,detail:'Also those you open later',group:'AI',icon:'terminal' as const,run:()=>showAllAs(v)})),
  {id:'zoom',label:'Zoom the active terminal',group:'Terminal',icon:'zoom',keys:'F6',run:zoomTerminal},
  {id:'watch-all',label:'Watch all AIs on one screen',detail:'A card for each, click one to open it',group:'Terminal',icon:'monitor',run:click('watch-terminal')},
  {id:'grid',label:'Arrange terminals in a grid',group:'Terminal',icon:'grid',run:click('grid-terminal')},
  {id:'maximize',label:'Maximize or restore the terminal area',group:'Terminal',icon:'expand',run:click('maximize-terminals')},
  ...(['bottom','left','right'] as const).filter(p=>layout.panel().position!==p).map(p=>({id:'panel-'+p,label:`Move the terminal panel to the ${p}`,group:'Terminal',icon:'panel' as const,run:()=>placePanel(p)})),
  {id:'lazygit',label:'Open Lazygit',detail:'Commit, branch and push',group:'Code',icon:'branch',keys:'F4',disabled:noProject,run:openLazygit},
  {id:'checkpoint',label:'Save a checkpoint now',detail:'See later what changed, and take files back',group:'Code',icon:'history',disabled:noProject,run:()=>sinceView.take()},
  {id:'checkpoints-auto',label:`Automatic checkpoints: ${sinceView.auto()?'on':'off'}`,detail:'Before each thing you ask an AI',group:'Code',icon:'history',run:()=>sinceView.toggleAuto()},
  {id:'review',label:'Review changes',detail:latestChanges.length?`${latestChanges.length} changed files`:'',group:'Code',icon:'git',keys:'F7',disabled:noProject,run:reviewChanges},
  {id:'git',label:'Git: commit, send, history…',detail:'Pull, push, branches, stashes and tags',group:'Code',icon:'git',disabled:noProject,run:()=>git.show()},
  {id:'propose-change',label:'Propose this change on GitHub',detail:'Shows the title, the text, the account and whether the repository is private. Nothing goes out until you click. TX never merges.',group:'Code',icon:'git',disabled:noProject,run:()=>pullRequests.show()},
  {id:'line-note',label:'Comment on this line of the change',detail:'Tell an AI what is wrong at one place',group:'Code',icon:'send',disabled:editor?.noteLines()?false:'Open a change first (F7)',run:()=>addNote()},
  {id:'site',label:site.shown()?'Close the site preview':'Site preview beside the code',detail:'See your development server and send parts of it to an AI',group:'Code',icon:'window',disabled:noProject,run:()=>site.toggle()},
  {id:'file',label:'Go to file…',group:'Code',icon:'findFile',keys:'Ctrl P',disabled:noProject,run:()=>quickOpen()},
  {id:'search',label:'Search in project…',group:'Code',icon:'search',keys:'Ctrl Shift F',disabled:noProject,run:openSearch},
  {id:'search-all',label:'Search everything',detail:'Conversations, tasks, messages and saved Reading',group:'Code',icon:'history',disabled:noProject,run:()=>searchAll.show()},
  {id:'save',label:'Save file',group:'Code',icon:'save',keys:'Ctrl S',disabled:off('save-file','Nothing to save'),run:()=>saveFile()},
  {id:'vim',label:'Toggle Vim keybindings',group:'Code',icon:'vim',run:click('vim-mode')},
  {id:'new-project',label:'New project…',detail:'With Git and a shared brief for your AIs',group:'Projects',icon:'newProject',run:startNewProject},
  {id:'open-folder',label:'Open folder…',group:'Projects',icon:'folderOpen',run:()=>chooseWorkspace()},
  {id:'open-wsl',label:'Open WSL project…',group:'Projects',icon:'wsl',run:click('open-wsl')},
  {id:'new-window',label:'New window',group:'Projects',icon:'window',keys:'Ctrl Shift N',run:()=>newWindow()},
  {id:'close-project',label:'Close project',group:'Projects',icon:'close',disabled:noProject,run:closeProject});
 for(const p of recentProjects())if(p.path!==root){list.push({id:'open-'+p.path,label:projectName(p.path),detail:projectPlace(p.path),group:'Projects',icon:'folder',run:()=>chooseWorkspace(p.path)});if(root)list.push({id:'window-'+p.path,label:`${projectName(p.path)} in a new window`,detail:projectPlace(p.path),group:'Projects',icon:'window',run:()=>newWindow(p.path)});}
 list.push({id:'settings',label:'Settings',group:'TX',icon:'settings',run:click('settings-open')},{id:'keys',label:'Keyboard shortcuts',group:'TX',icon:'keyboard',run:click('keyboard-help')},
  {id:'sidebar',label:'Toggle explorer',group:'TX',icon:'sidebar',keys:'Ctrl B',run:click('toggle-sidebar')},{id:'panel',label:'Toggle terminal',group:'TX',icon:'panel',keys:'Ctrl J',run:click('toggle-terminal')});
 return list;
}
const palette=createPalette(commands,notice);
/** Everything an AI can ask TX for: the command list, and settings with a value. */
function actions():Action[]{
 const list=fromCommands(commands).filter(a=>a.id!=='vim'),now=appSettings.get(),ais=aiSessions(),named=new Map(ais.map(t=>[`${t.displayName??t.profile.label} (${t.id})`,t.id])),accounts=new Map(accountProfiles.filter(p=>p.accountId&&isAiCommand(p.command)).map(p=>[p.label,p]));
 const keep=async(next:Parameters<typeof appSettings.change>[0])=>{await appSettings.change(next);};
 list.push(
  {id:'setting-vim',label:'Vim keys in the editor',level:'now',args:{on:{type:'boolean',required:true}},value:!!now.editor?.vimMode,effect:g=>g.on?'On':'Off',run:g=>appSettings.setVimMode(g.on===true),undo:g=>appSettings.setVimMode(g.on!==true)},
  {id:'setting-updates',label:'Look for TX updates by itself',level:'confirm',args:{on:{type:'boolean',required:true}},value:now.updates?.enabled!==false,effect:g=>g.on?'Switch on':'Switch off',run:g=>keep(v=>({...v,updates:{enabled:g.on===true}}))},
  {id:'setting-terminals',label:'How many terminals can be open',level:'confirm',args:{number:{type:'number',required:true,max:8}},value:now.terminal.maxSessions,effect:g=>`${now.terminal.maxSessions} now, then ${g.number}`,run:g=>{const n=Number(g.number);if(!Number.isInteger(n)||n<1)throw Error('Choose a whole number from 1 to 8.');return keep(v=>({...v,terminal:{...v.terminal,maxSessions:n}}));}},
  {id:'show-ais-as',label:'Show all AIs as a chat or a terminal',level:'now',args:{view:{type:'choice',choices:['chat','terminal'],required:true}},run:g=>showAllAs(g.view as 'chat'|'terminal')},
  {id:'fresh-when-full',label:'When a Claude chat is nearly full',level:'confirm',args:{mode:{type:'choice',choices:['off','ask','auto'],required:true}},value:fresh.mode(),effect:g=>({off:'Do nothing',ask:'Offer a fresh session','auto':'Go on in a fresh session by itself, which uses your plan without asking'})[String(g.mode)]??'',run:g=>{for(let i=0;i<3&&fresh.mode()!==g.mode;i++)fresh.next();}});
 const whole=(value:unknown,min:number,max:number,what:string)=>{const n=Number(value);if(!Number.isInteger(n)||n<min||n>max)throw Error(`Choose a whole number from ${min} to ${max} for ${what}.`);return n;};
 list.push(
  {id:'setting',label:'Change a harmless setting',detail:'Vim keys, scrollback, or whether new AIs open as a chat or a terminal.',level:'now',args:{name:{type:'choice',choices:['vim','scrollback','view'],required:true},on:{type:'boolean'},number:{type:'number',max:50000},view:{type:'choice',choices:['chat','terminal']}},
   run:async g=>{
    if(g.name==='vim'){if(typeof g.on!=='boolean')throw Error('Say whether Vim keys are on.');await appSettings.setVimMode(g.on);return g.on?'Vim keys are on.':'Vim keys are off.';}
    if(g.name==='scrollback'){const n=whole(g.number,0,50000,'scrollback');await keep(v=>({...v,terminal:{...v.terminal,scrollback:n}}));return `Scrollback is ${n} lines.`;}
    if(g.name==='view'){if(g.view!=='chat'&&g.view!=='terminal')throw Error('Choose chat or terminal.');showAllAs(g.view);return `New AIs open as a ${g.view}.`;}
    throw Error('That setting is not one an AI changes at once.');
   },
   undo:async g=>{
    if(g.name==='vim')await appSettings.setVimMode(g.on!==true);
    else if(g.name==='scrollback')await keep(v=>({...v,terminal:{...v.terminal,scrollback:now.terminal.scrollback}}));
    else if(g.name==='view')showAllAs(g.view==='chat'?'terminal':'chat');
   }},
  {id:'setting-careful',label:'Look for TX updates and other settings that need a click',detail:'Updates, how many terminals can be open, and the language server.',level:'confirm',args:{name:{type:'choice',choices:['updates','terminals','language'],required:true},on:{type:'boolean'},number:{type:'number',max:8}},
   effect:g=>g.name==='updates'?`Look for TX updates: ${g.on?'on':'off'}`:g.name==='terminals'?`At most ${g.number} terminals`:`Language server: ${g.on?'on':'off'}`,
   run:async g=>{
    if(g.name==='updates'){if(typeof g.on!=='boolean')throw Error('Say whether TX looks for updates.');const on=g.on;await keep(v=>({...v,updates:{enabled:on}}));return g.on?'TX looks for updates by itself.':'TX does not look for updates by itself.';}
    if(g.name==='terminals'){const n=whole(g.number,1,8,'terminals');await keep(v=>({...v,terminal:{...v.terminal,maxSessions:n}}));return `At most ${n} terminals can be open.`;}
    if(g.name==='language'){if(typeof g.on!=='boolean')throw Error('Say whether the language server is on.');const on=g.on;await keep(v=>({...v,language:{...v.language,enabled:on}}));return g.on?'The language server is on.':'The language server is off.';}
    throw Error('That setting needs a different action.');
   }},
  {id:'view',label:'Change the layout or a view',detail:'Files, terminal panel, maximize, grid, zoom, and recording mode.',level:'now',args:{what:{type:'choice',choices:['sidebar','files','terminal','panel','maximize','align','grid','zoom','watch','recording','all-ais'],required:true},on:{type:'boolean'},side:{type:'choice',choices:['left','right','bottom']},align:{type:'choice',choices:['center','justify']},view:{type:'choice',choices:['chat','terminal']}},
   run:g=>{
    if(g.what==='sidebar'){const on=g.on!==false;layout.toggleSidebar(on);return on?'The files are shown.':'The files are hidden.';}
    if(g.what==='files'){if(g.side!=='left'&&g.side!=='right')throw Error('Choose left or right.');layout.moveSidebar(g.side);return `The files are on the ${g.side}.`;}
    if(g.what==='terminal'){const on=g.on!==false;layout.toggleTerminal(on);return on?'The terminal panel is shown.':'The terminal panel is hidden.';}
    if(g.what==='panel'){if(g.side!=='left'&&g.side!=='right'&&g.side!=='bottom')throw Error('Choose left, right, or bottom.');placePanel(g.side);return `The terminal panel is on the ${g.side}.`;}
    if(g.what==='maximize'){const on=layout.toggleTerminalMaximized(typeof g.on==='boolean'?g.on:undefined);return on?'The terminal area is maximized.':'The terminal area is restored.';}
    if(g.what==='align'){if(g.align!=='center'&&g.align!=='justify')throw Error('Choose center or justify.');layout.alignPanel(g.align);return `The terminal panel is aligned to ${g.align}.`;}
    if(g.what==='grid'){$('grid-terminal').click();return 'The terminals are in a grid.';}
    if(g.what==='zoom'){zoomTerminal();return 'The active terminal is zoomed.';}
    if(g.what==='watch'){$('watch-terminal').click();return 'Every AI is on one screen.';}
    if(g.what==='recording'){if(typeof g.on!=='boolean')throw Error('Say whether recording mode is on.');recording.set(g.on);return g.on?'Recording mode is on.':'Recording mode is off.';}
    if(g.what==='all-ais'){if(g.view!=='chat'&&g.view!=='terminal')throw Error('Choose chat or terminal.');showAllAs(g.view);return `All AIs are shown as a ${g.view}.`;}
    throw Error('That view is not offered.');
   }});
 const scheduled=accountProfiles.filter(p=>p.accountId&&isAiCommand(p.command));
 if(scheduled.length)list.push({id:'schedule',label:'Change a scheduled task',detail:'Add, run, turn on or off, or remove a task. A task can start at a time, when TX starts, when a GitHub build fails, or when a usage limit resets.',level:'confirm',args:{do:{type:'choice',choices:['add','run','switch','remove'],required:true},title:{type:'string',max:120},prompt:{type:'string',max:2000},account:{type:'choice',choices:scheduled.map(p=>p.label)},when:{type:'choice',choices:['days','once','start','build','limit']},time:{type:'string',max:5},days:{type:'string',max:20},date:{type:'string',max:10},id:{type:'number',max:100000},on:{type:'boolean'}},
  effect:g=>g.do==='add'?`Add ${g.title||'a task'}${g.when==='build'?', when a GitHub build fails':g.when==='limit'?', when a usage limit resets':''}`:`${g.do} task ${g.id??''}`,
  run:async g=>{
   const stamp=()=>{const d=new Date(),two=(n:number)=>String(n).padStart(2,'0');return `${d.getFullYear()}-${two(d.getMonth()+1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;};
   const call=async(given:object)=>{await invoke('asks',{project:root,given});await asks.refresh();};
   if(g.do==='add'){
    const person=scheduled.find(p=>p.label===g.account);if(!person?.accountId)throw Error('Choose an AI account.');
    const title=String(g.title??'').trim(),prompt=String(g.prompt??'').trim();if(!title||!prompt)throw Error('Give the task a name and what the AI should look at.');
    const when=String(g.when||'days'),days=when==='days'?String(g.days||'1,2,3,4,5').split(',').map(Number).filter(n=>n>=0&&n<=6):[];
    await call({action:'plan',id:0,event:when==='build'||when==='limit'?when:'',at_start:when==='start',kind:'',people:'',title,prompt,accountIds:[person.accountId],time:String(g.time||'09:00'),days,date:when==='once'?String(g.date||''):'',now:stamp()});
    return when==='build'?`Scheduled task ${title} starts when a GitHub build fails.`:when==='limit'?`Scheduled task ${title} starts when the usage limit resets.`:`Scheduled task ${title} is saved.`;
   }
   await asks.refresh();
   const task=asks.saved().find(p=>p.id===Number(g.id));if(!task)throw Error('That scheduled task is not there.');
   if(g.do==='run'){await call({action:'now',id:task.id,rev:task.rev,slot:stamp(),accountIds:[task.account]});return `Scheduled task ${task.title} is running now.`;}
   if(g.do==='switch'){if(typeof g.on!=='boolean')throw Error('Say whether the task is on.');await call({action:'switch',id:task.id,on:g.on,now:stamp()});return g.on?`Scheduled task ${task.title} is on.`:`Scheduled task ${task.title} is off.`;}
   if(g.do==='remove'){await call({action:'unplan',id:task.id});return `Scheduled task ${task.title} is removed.`;}
   throw Error('Choose add, run, switch, or remove.');
  }});
 const rivals=accountProfiles.filter(p=>p.accountId&&isAiCommand(p.command));
 list.push(
  {id:'board',label:'Change the team board',detail:'Set the goal, add a task, give it to an AI, move it, or remove it.',level:'confirm',args:{do:{type:'choice',choices:['goal','add','assign','state','remove'],required:true},text:{type:'string',max:1000},id:{type:'number',max:100000},state:{type:'choice',choices:['todo','doing','blocked','done']},ai:{type:'choice',choices:[...named.keys()]}},
   effect:g=>g.do==='add'?`Add ${g.text}`:g.do==='goal'?`Goal: ${g.text}`:g.do==='assign'?`Give task ${g.id??''} to ${g.ai??'an AI'}`:`${g.do} task ${g.id??''}`,
   run:async g=>{
    const call=async(given:object)=>{await invoke('terminal_board',{project:root,given});await board.refresh();};
    if(g.do==='goal'){const text=String(g.text??'').trim();if(!text)throw Error('Write the goal.');await call({action:'goal',text});return 'The goal of the team board is saved.';}
    if(g.do==='add'){const text=String(g.text??'').trim();if(!text)throw Error('Name the task.');await call({action:'add',text});return `Task ${text} is on the team board.`;}
    const view=await invoke<{tasks:{id:number;rev:number;title:string}[]}>('terminal_board',{project:root,given:{}});
    const task=view?.tasks?.find(t=>t.id===Number(g.id));if(!task)throw Error('That task is not on the board.');
    if(g.do==='assign'){const session=named.get(String(g.ai));if(session===undefined)throw Error('Choose an AI that is open.');await call({action:'assign',id:task.id,rev:task.rev,session});return `Task ${task.title} is with ${String(g.ai).replace(/ \(\d+\)$/,'')}.`;}
    if(g.do==='state'){if(!g.state)throw Error('Choose the column.');await call({action:'state',id:task.id,rev:task.rev,state:g.state});return `Task ${task.title} is ${g.state}.`;}
    if(g.do==='remove'){await call({action:'remove',id:task.id});return `Task ${task.title} is removed.`;}
    throw Error('Choose goal, add, state, or remove.');
   }},
  {id:'undo-do',label:'Undo a prompt',detail:'Puts back the files that changed during one prompt.',level:'confirm',args:{point:{type:'string',required:true,max:80}},
   effect:g=>`Put back the files from ${g.point}`,
   run:async g=>{
    const preview=await invoke<{previewId:string;files:{path:string;eligible:boolean}[]}>('prompt_undo',{given:{action:'preview',pointId:g.point}});
    const paths=(preview.files??[]).filter(f=>f.eligible).map(f=>f.path);if(!paths.length)throw Error('No file from that prompt can be put back.');
    const result=await invoke<{restored?:string[]}>('prompt_undo',{given:{action:'apply',previewId:preview.previewId,paths,confirmed:true}});
    const n=result.restored?.length??paths.length;return `${n} ${n===1?'file':'files'} put back.`;
   }},
  {id:'find',label:'Search in the project',level:'now',args:{query:{type:'string',required:true,max:200},where:{type:'choice',choices:['project','everything']}},
   run:async g=>{
    const query=String(g.query??'').trim();if(!query)throw Error('Write what to search for.');
    if(g.where==='everything'){searchAll.show();const input=document.querySelector<HTMLInputElement>('#search-all-input');if(!input)throw Error('Search everything did not open.');input.value=query;input.form?.requestSubmit();return `Search everything is looking for ${query}.`;}
    openSearch();$<HTMLInputElement>('search-input').value=query;$('search-status').textContent='Searching…';
    const data=await invoke<{matches?:{path:string;line:number;column:number;text:string}[];truncated?:boolean}|null>('search_workspace',{query,workspaceRoot:root});
    const matches=data?.matches??[];$('search-results').replaceChildren();
    for(const result of matches){const row=fileButton(`${result.path}:${result.line}  ${result.text}`,'',()=>{$<HTMLDialogElement>('search-dialog').close();void showFile(result.path,false).then(()=>{if(editor?.snapshot()?.path===result.path)editor.goTo(result.line,result.column);});});$('search-results').append(row);}
    $('search-status').textContent=matches.length?`${matches.length} matches${data?.truncated?' · results limited':''}`:'No matches';
    return matches.length?`${matches.length} ${matches.length===1?'match':'matches'} for ${query}.`:`No matches for ${query}.`;
   }},
  {id:'look',label:'Open a view',level:'now',args:{what:{type:'choice',choices:['git','reading','search','board','challenge','undo','plans'],required:true}},
   run:async g=>{
    if(g.what==='git'){git.show();return 'Git is open.';}
    if(g.what==='reading'){await reader.show();return 'Reading is open.';}
    if(g.what==='search'){searchAll.show();return 'Search everything is open.';}
    if(g.what==='board'){board.show();return 'The team board is open.';}
    if(g.what==='challenge'){challenge.show();return 'Challenge is open.';}
    if(g.what==='undo'){undo.show();return 'Undo is open.';}
    if(g.what==='plans'){await asks.plans();return 'Scheduled tasks are open.';}
    throw Error('Choose a view.');
   }},
  {id:'sharing',label:'Show phone or PC sharing',detail:'Opens the window. It does not switch sharing on.',level:'now',args:{what:{type:'choice',choices:['phone','pc'],required:true}},
   run:async g=>{
    if(g.what==='phone'){await remote.show();return remote.on()?'Phone sharing is shown. It was already on.':'Phone sharing is shown. It was not switched on.';}
    machines.show();return machines.on()?'PC sharing is shown. It was already on.':'PC sharing is shown. It was not switched on.';
   }});
 if(rivals.length)list.push({id:'challenge-do',label:'Start or stop a Challenge',detail:'Another AI tries to break the change, or only reviews it. This uses that account.',level:'confirm',args:{do:{type:'choice',choices:['start','stop'],required:true},review:{type:'boolean'},goal:{type:'string',max:4000},account:{type:'choice',choices:rivals.map(p=>p.label)},command:{type:'string',max:300},check:{type:'string',max:300}},
  effect:g=>g.do==='stop'?'Stop the Challenge':g.review?`Review: ${g.goal||'this change'}`:`Challenge: ${g.goal||'this change'}`,
  run:async g=>{
   if(g.do==='stop'){await invoke('challenge',{given:{action:'stop',workspaceRoot:root}});return 'The Challenge is stopped.';}
   const person=rivals.find(p=>p.label===g.account);if(!person?.accountId)throw Error('Choose the AI that challenges.');
   const review=g.review===true,command=String(g.command??'').trim();if(!review&&!command)throw Error('Say how this project runs one test file.');
   await invoke('challenge',{given:{action:'start',review,accountId:person.accountId,builder:'',goal:String(g.goal??'').trim(),command,check:String(g.check??'').trim(),workspaceRoot:root}});
   return review?'The review is started.':'The Challenge is started.';
  }});
 if(named.size)list.push(
  {id:'continue-conversation',label:'Continue this conversation',detail:'Reopens the saved conversation with its original account.',level:'confirm',args:{source:{type:'number',required:true,max:100000}},
   effect:g=>`Continue conversation ${g.source}`,
   run:async g=>{if(!continuity)throw Error('TX cannot continue a conversation yet.');const ok=await continuity.resumeConversation({source:Number(g.source)});if(!ok)throw Error('That conversation was not continued.');return 'The conversation is continued.';}},
  {id:'limit-handover',label:'Hand work over at a usage limit',detail:'Stops the AI that reached its limit and gives the work to another AI that has room.',level:'confirm',args:{ai:{type:'choice',choices:[...named.keys()],required:true}},
   effect:g=>`Hand over the work of ${g.ai}`,
   run:async g=>{const id=named.get(String(g.ai));if(id===undefined)throw Error('That AI is closed.');if(!continuity)throw Error('TX cannot hand the work over yet.');await continuity.continueFrom(id);const source=terminals.sessions().find(t=>t.id===id);if(source?.running)throw Error('The hand-over did not finish. The user can choose another AI.');return 'The old AI stopped and the work went to another AI.';}});
 list.push(...sharedSetup.actions());
 if(accounts.size)list.push({id:'permission-mode',label:'May an AI work without asking?',detail:'For new terminals of this account. Open ones keep their mode.',level:'confirm',args:{account:{type:'choice',choices:[...accounts.keys()],required:true},mode:{type:'choice',choices:['asks first','without asking'],required:true}},
  effect:g=>g.mode==='without asking'?`${g.account} edits files and runs commands WITHOUT asking you`:`${g.account} asks you before it edits or runs something`,
  run:async g=>{const wanted=accounts.get(String(g.account))?.accountId,data=await invoke<{revision:number;accounts:({id:string}&Record<string,unknown>)[]}>('agent_accounts_list'),old=data.accounts.find(a=>a.id===wanted);if(!old)throw Error('That account is not there any more.');
   const {id,name,provider,model,authMode,endpoint,envKey,configDir,runtime}=old;await invoke('agent_accounts_save',{account:{id,name,provider,model,authMode,endpoint,envKey,configDir,runtime,permissions:g.mode==='without asking'?'bypass':'normal'},revision:data.revision});await loadAccountProfiles();return'Counts for terminals opened from now on.';}});
 list.push({id:'propose-rule',label:'Propose a rule no AI may break',detail:'The user decides. An AI may not remove or weaken a rule.',level:'confirm',args:{kind:{type:'choice',choices:['file','command'],required:true},text:{type:'string',required:true}},effect:g=>`Propose that no AI may ${g.kind==='file'?'change':'run'} ${String(g.text)}`,run:async g=>{await invoke('file_guard',{project:root,given:{action:'propose',kind:g.kind,text:g.text}});return 'Proposed. You decide whether it becomes a rule.';}});
 if(named.size)list.push({id:'stop-ai',label:'Stop an AI',detail:'Its terminal ends. What it was doing is not finished.',level:'confirm',args:{ai:{type:'choice',choices:[...named.keys()],required:true}},effect:g=>`Stop ${String(g.ai).replace(/ \(\d+\)$/,'')}`,run:g=>{const id=named.get(String(g.ai));if(id===undefined)throw Error('That AI is closed.');return terminals.stopForSwitch(id);}});
 return list;
}
const control=createControl({project:()=>root,open:()=>!switching&&!closing&&aiSessions().some(t=>t.running&&!t.profile.login),actions,notice,
 toast:(text,undo)=>toasts.show({text,tone:'done',...(undo?{action:{label:'Undo',run:undo}}:{})}),
 attention:text=>{if(desktop&&notifies()&&(away||!document.hasFocus()))void invoke('notify_user',{title:`TX needs you · ${projectName(root)}`,body:text}).catch(()=>{});}});
void control;
$('command-palette').addEventListener('toggle',()=>{if(($('command-palette') as HTMLDialogElement).open)void readAutostart().then(()=>{for(const el of document.querySelectorAll<HTMLElement>('.palette-text'))if(el.textContent?.startsWith('Start TX with Windows:')){el.textContent=startLabel();const detail=el.parentElement?.querySelector('small');if(detail)detail.textContent=autostart?.other??'Open your last workspace when Windows starts';}});});
$('command-palette').addEventListener('close',()=>{queueMicrotask(()=>setTimeout(()=>{pendingText='';}));});
function zoomTerminal(){if(!terminals.count()){notice('No terminal is open.');return;}layout.toggleTerminal(true);if(terminals.count()===1)$('maximize-terminals').click();else terminals.zoom();}
function reviewChanges(){if(!root)return;layout.toggleTerminalMaximized(false);layout.toggleSidebar(true);$('changes-tab').click();const first=latestChanges[0];if(first&&!editor?.tabs().some(t=>t.diff))void showFile(first.path,true);}
const functionKeys:Record<string,()=>void>={F4:()=>void openLazygit(),F6:zoomTerminal,F7:reviewChanges,F8:nextAi,F9:()=>palette.open('Projects'),F10:()=>void launchAis()};
for(const b of document.querySelectorAll<HTMLButtonElement>('.status-keys button'))b.onclick=()=>functionKeys[b.dataset.key!]();
$('copies-open').onclick=()=>{if(!root){notice('Open a project first.',true);return;}copies.show();};
$('new-project').onclick=$('welcome-new').onclick=startNewProject;
$('new-window').onclick=()=>void newWindow();$('close-project').onclick=()=>void closeProject();
$('open-recent').onclick=$('workspace-name').onclick=$('status-project').onclick=()=>palette.open('Projects');$('status-branch').onclick=reviewChanges;
function renderWelcome(){
 if(root||recentProjects().length||Object.keys(localStorage).some(k=>k.startsWith('ax.session.v1:'))){localStorage.setItem('tx.project.opened','yes');$('welcome-easy-setup')?.remove();$('welcome-open').classList.add('primary');}
 $('welcome-open').textContent=root?'Go to File…':'Open a project';$('welcome-launch').hidden=!root;$('welcome-new').hidden=!!root;setup?.paint();
 $('welcome-text').textContent=root?'Open an AI, or pick a file from the list.':$('welcome-easy-setup')?'Your AIs and your files, side by side. Set up Claude or Codex to begin.':'Your AIs and your files, side by side. Open a project to begin.';
 const shortcuts=document.querySelector<HTMLElement>('#welcome .shortcuts');if(shortcuts)shortcuts.hidden=!!$('welcome-easy-setup');
 const host=$('welcome-recent');host.replaceChildren();const items=recentProjects().filter(p=>p.path!==root).slice(0,5);host.hidden=!items.length;if(!items.length)return;
 const heading=document.createElement('h2');heading.textContent='Recent projects';host.append(heading);
 for(const p of items){const b=document.createElement('button');b.className='recent-project';const name=document.createElement('strong'),place=document.createElement('span');name.textContent=projectName(p.path);place.textContent=projectPlace(p.path);b.append(uiIcon('folder'),name,place);b.onclick=()=>void chooseWorkspace(p.path);host.append(b);}
}
if(desktop&&!localStorage.getItem('tx.project.opened')&&!root&&!recentProjects().length&&!Object.keys(localStorage).some(k=>k.startsWith('ax.session.v1:'))){
 // Somebody new sees conversations. Who knows TX keeps the terminals.
 if(!hasView())setAllViews('chat');
 const b=document.createElement('button');b.id='welcome-easy-setup';b.textContent='Set up Claude or Codex';b.className='primary';b.onclick=startEasySetup;$('welcome-open').classList.remove('primary');$('welcome-open').before(b);
 const shortcuts=document.querySelector<HTMLElement>('#welcome .shortcuts');if(shortcuts)shortcuts.hidden=true;
}
const clock=()=>{const now=new Date();$('status-clock').textContent=now.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hour12:false});setTimeout(clock,60000-now.getSeconds()*1000);};clock();
setInterval(paintAiStatus,1000);setInterval(()=>secrets.sweep(),3600_000);showProject();renderWelcome();buttons();talk.paint();challenge.paint();

if(desktop){updater=createUpdates({notice,close:closeForUpdate,finished:()=>{if(!updateClosing)return;updateClosing=false;closeInFlight=false;if(!closing)return;allowUnload=false;discardOnClose=false;if(!recoveryUndecided)recovery.enable();recovery.schedule();closing=false;$('source').inert=false;buttons();}});updater.configure(appSettings.get().updates?.enabled??true);}

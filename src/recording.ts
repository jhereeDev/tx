const KEY='ax.recording.v1';
/** Where the main window shows names of accounts, projects, folders and branches. Dialogs, files and terminals are not here. */
const PRIVATE='#workspace-name,#status-project,#status-branch,#runtime-status,#directory-path,#notice,#status-usage,#session-detail,#profile-menu>span,.recent-project,.pane-label,.terminal-tab,.toast>span,.agents-location,.agents-accounts,.agents-history,.agents-view select,.chat-meta,.ax-chat select,.ax-chat [data-pool],.ax-menu.names button,.chat-status,.chat-log strong,.chat-note p,.ax-chat [data-pay-chat],.agents-backups';
/** Tooltips there name them too. */
const TIPS=PRIVATE+',.pane-focus,.terminal-tabs,.agents-view,.ax-chat';
/** Covers names while the user shares or records the screen. It stays on until switched off, also after a restart. */
export function createRecording(changed:()=>void){
 const chip=document.createElement('button');chip.id='recording';chip.textContent='Recording mode';chip.title='Names in the main window are covered. Click to show them again.';chip.onclick=()=>set(false);document.querySelector('.statusbar')!.prepend(chip);
 const on=()=>localStorage.getItem(KEY)==='on',hidden:[Element,string][]=[];
 // A tooltip would show what the bar covers.
 document.addEventListener('pointerover',e=>{if(!on()||!(e.target instanceof Element))return;for(let at=e.target.closest(TIPS);at;at=at.parentElement?.closest(TIPS)??null)for(const x of [at,...at.querySelectorAll('[title]')]){const title=x.getAttribute('title');if(title!==null){hidden.push([x,title]);x.removeAttribute('title');}}},true);
 const paint=()=>{document.body.toggleAttribute('data-recording',on());chip.hidden=!on();if(!on())for(const [x,title] of hidden.splice(0))if(!x.hasAttribute('title'))x.setAttribute('title',title);};
 function set(next:boolean){localStorage.setItem(KEY,next?'on':'off');paint();changed();}
 paint();return {on,set};
}

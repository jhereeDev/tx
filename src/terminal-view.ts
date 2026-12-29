import {plainText} from './paste';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { createFind } from './find';
import '@xterm/xterm/css/xterm.css';

export const terminalTheme = {
  background: '#121316', foreground: '#cdd6f4', cursor: '#f5e0dc', cursorAccent: '#121316',
  selectionBackground: '#585b7088', selectionInactiveBackground: '#585b7055',
  black: '#45475a', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#cba6f7', cyan: '#94e2d5', white: '#bac2de',
  brightBlack: '#6c7086', brightRed: '#f5a3ba', brightGreen: '#b9ecb5', brightYellow: '#fbebc6', brightBlue: '#a6c6fb', brightMagenta: '#dcc2fa', brightCyan: '#b0ebe1', brightWhite: '#f5f5ff',
};
/** The GPU renderer keeps full-screen CLIs smooth. Without WebGL, xterm keeps its DOM renderer. */
async function accelerate(terminal: Terminal) {
  try {
    const { WebglAddon } = await import('@xterm/addon-webgl');
    if (!terminal.element?.isConnected) return;
    const addon = new WebglAddon();
    // Windows drops contexts on sleep and driver resets; disposing returns to the DOM renderer.
    addon.onContextLoss(() => { addon.dispose(); terminal.element?.setAttribute('data-renderer', 'dom'); });
    terminal.loadAddon(addon); terminal.element?.setAttribute('data-renderer', 'webgl');
  } catch { terminal.element?.setAttribute('data-renderer', 'dom'); }
}

export function createTerminal(parent: HTMLElement, notice: (message: string) => void, buildNumber: number | null, confirmPaste: (message: string) => Promise<boolean> = async () => false, scrollback = 3000, picture?: (file: File) => void, canPaste:()=>boolean=()=>parent.isConnected, /** A program wants to copy something the user did not select. */ offer?: (text: string) => void) {
  const terminal = new Terminal({
    cursorBlink: true, cursorInactiveStyle: 'outline', scrollback, allowProposedApi: false, smoothScrollDuration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 110,
    fontFamily: '"MesloLGL Nerd Font Mono", "CaskaydiaCove Nerd Font Mono", "Cascadia Mono", Consolas, "Liberation Mono", monospace', fontSize: 13.5, lineHeight: 1.15,
    customGlyphs: true, rescaleOverlappingGlyphs: true, minimumContrastRatio: 1,
    windowsPty: buildNumber === null ? undefined : { backend: 'conpty', buildNumber }, theme: terminalTheme,
  });
  const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(parent); void accelerate(terminal);
  const search = new SearchAddon(); terminal.loadAddon(search); const find = createFind(parent.parentElement ?? parent, terminal, search);
  // Selected text is copied at once. A CLI that draws its own selection (Claude) asks for it through OSC 52. That is trusted
  // only for text that stood in the rows the user just marked, once. Anything else it wants to copy right after a key or a
  // selection is shown to the user first, and at any other time it is ignored. Reading the clipboard is never answered.
  let armed = -Infinity, asked = -Infinity, marked = '', lastClick = -Infinity;
  const packed = (text: string) => text.replace(/\s+/g, '');
  const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => notice('Clipboard copy was unavailable.'));
  const rowAt = (y: number) => { const screen = parent.querySelector('.xterm-screen')?.getBoundingClientRect(); return screen?.height ? Math.max(0, Math.min(terminal.rows - 1, Math.floor((y - screen.top) / screen.height * terminal.rows))) : 0; };
  parent.addEventListener('pointerdown', down => {
    if (down.button !== 0) return;
    marked = ''; armed = -Infinity;
    window.addEventListener('pointerup', up => {
      const moved = Math.hypot(up.clientX - down.clientX, up.clientY - down.clientY) > 4, again = performance.now() - lastClick < 500; lastClick = performance.now();
      if (!moved && !again) return;
      const from = rowAt(Math.min(down.clientY, up.clientY)), to = rowAt(Math.max(down.clientY, up.clientY)), buffer = terminal.buffer.active;
      for (let row = from; row <= to; row++) marked += packed(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
      armed = performance.now(); setTimeout(() => { if (parent.isConnected && terminal.hasSelection()) copy(terminal.getSelection()); });
    }, { once: true, capture: true });
  }, true);
  terminal.parser.registerOscHandler(52, data => {
    const encoded = data.slice(data.indexOf(';') + 1), now = performance.now(), selected = now - armed < 2000;
    if (!selected && now - asked > 2000 || !document.hasFocus() || !encoded || encoded === '?' || encoded.length > 1400000) return true;
    armed = asked = -Infinity;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
      if (!text.trim()) return true;
      if (selected && text.split('\n').every(line => marked.includes(packed(line)))) copy(text); else offer?.(text);
    } catch { /* Not text: nothing is copied. */ }
    return true;
  });
  terminal.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown' || event.isComposing || event.getModifierState('AltGraph')) return true;
    if (event.ctrlKey && event.key.toLowerCase() === 'v') return false; // Let the browser deliver a real paste event.
    if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); find.open(); return false; }
    if (event.ctrlKey && event.key.toLowerCase() === 'c' && marked) armed = performance.now();
    if (event.key === 'Enter') asked = performance.now(); // For example Claude's /copy.
    if (event.ctrlKey && event.key.toLowerCase() === 'c' && terminal.hasSelection()) {
      event.preventDefault();
      void navigator.clipboard.writeText(terminal.getSelection()).catch(() => notice('Clipboard copy was unavailable.'));
      return false;
    }
    if (event.shiftKey && !event.ctrlKey && !event.altKey && event.key === 'Enter') {
      event.preventDefault(); terminal.input('\x1b\r', true); return false; // Alt+Enter sequence; verify with both CLIs on Windows.
    }
    return true;
  });
  let outputRevision=0;
  terminal.onWriteParsed(()=>outputRevision++);
  // Keyboard and context-menu paste share the same validation and confirmation path.
  async function pasteText(raw:string){
    if(!parent.isConnected||!canPaste())return false;
    const text=plainText(raw);if(!text)return false;
    if(text.length>256*1024){notice('Paste exceeds the 256 KiB input limit.');return false;}
    await new Promise<void>(resolve=>terminal.write('',resolve));
    if(!parent.isConnected||!canPaste())return false;
    const revision=outputRevision;
    if(/[\r\n]/.test(text)&&!terminal.modes.bracketedPasteMode){
      if(!(await confirmPaste('This terminal has not enabled bracketed paste. Multiple lines may run as commands. Paste them?')))return false;
      if(!parent.isConnected||!canPaste()||revision!==outputRevision){notice('The terminal changed while confirming. Paste again after checking the prompt.');return false;}
    }
    if(!parent.isConnected||!canPaste())return false;
    terminal.paste(text);return true;
  }
  parent.addEventListener('paste',event=>{
    event.preventDefault();event.stopImmediatePropagation();
    const text=event.clipboardData?.getData('text/plain')??'';
    if(!plainText(text)){const file=[...event.clipboardData?.files??[]].find(f=>f.type.startsWith('image/'));if(file&&canPaste())picture?.(file);return;}
    void pasteText(text).catch(error=>notice(String(error)));
  },true);
  return { terminal, fit, pasteText, find: find.open };
}

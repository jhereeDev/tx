import {uiIcon} from './ui-icons';
/** File types as small coloured badges: readable at a glance, drawn locally, no icon font. */
const folders:[RegExp,string][]=[[/^\.?(claude)$/i,'orange'],[/^\.?(codex|agents?)$/i,'green'],[/^(src|app|lib|projects)$/i,'blue'],[/^(docs?|references|journal|context)$/i,'sky'],[/^(tests?|spec|__tests__)$/i,'green'],[/^(scripts?|bin|tools|templates)$/i,'yellow'],[/^(assets|public|images?|inputs|media)$/i,'pink'],[/^(archives?|dist|build|target|node_modules|\.git.*|\.lean-ide-trash)$/i,'gray']];
export function fileIcon(name:string,folder=false,expanded=false):HTMLElement{
 const icon=document.createElement('span');icon.className='file-icon';icon.setAttribute('aria-hidden','true');
 const base=name.split(/[\\/]/).pop()??name,ext=base.split('.').pop()?.toLowerCase()??'';
 if(folder){icon.classList.add('folder',folders.find(([match])=>match.test(base))?.[1]??'purple');icon.append(uiIcon(expanded?'folderOpen':'folder'));return icon;}
 const svg=(glyph:string,color:string)=>{icon.classList.add(color);icon.append(uiIcon(glyph));return icon;};
 if(base.startsWith('.git'))return svg('git','orange');
 if(/^\.env/.test(base)||ext==='lock'||/lock\.(json|yaml)$/.test(base))return svg('lock',/^\.env/.test(base)?'yellow':'gray');
 if(/^(png|jpe?g|gif|webp|ico|svg)$/.test(ext))return svg('image','purple');
 if(/^licen[sc]e/i.test(base))return svg('check','green');
 const kind=/^(ts|mts|cts|tsx|js|mjs|cjs|jsx|vue|svelte|rs|py|go|rb|php|java|kt|cs|c|h|cpp|lua|html?|xml)$/.test(ext)?'fileCode':/^(jsonc?|toml|ya?ml)$/.test(ext)?'fileJson':/^(md|markdown|mdx|txt|pdf)$/.test(ext)?'fileText':/^(sh|bash|zsh|ps1|cmd|bat)$/.test(ext)?'fileTerminal':/^(css|scss)$/.test(ext)?'hash':/^(sql|csv)$/.test(ext)?'data':'file';
 return svg(kind,'gray');
}

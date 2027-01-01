/** File places in terminal text, such as D:\My App\src\main.ts:42:7, and where such a path is in the open project. */
export type FileLink={start:number;length:number;path:string;line:number;column:number};
const PLACE=String.raw`:(\d{1,7})(?::(\d{1,5}))?(?!\d)`;
// Only a full path or one in quotes may contain spaces; otherwise the words before a file name would belong to it.
const FULL=new RegExp(String.raw`(?<![\p{L}\p{N}_])((?:[A-Za-z]:[\\/]|\\\\[\w.$-]+\\)[^<>:"|?*\n\r]*?\.[\p{L}\p{N}_]+)`+PLACE,'gu');
const QUOTED=new RegExp(String.raw`(["'\x60])((?!\s)[^"'\x60<>|?*\n\r:]*?\.[\p{L}\p{N}_]+)`+PLACE+String.raw`\1`,'gu');
const PLAIN=new RegExp(String.raw`((?:\/|\.{1,2}[\\/])?[\p{L}\p{N}_@+()\[\].\\/-]*[\p{L}\p{N}_)\]-]\.[\p{L}\p{N}_]+)`+PLACE,'gu');
export function fileLinks(text:string):FileLink[]{
 const found:FileLink[]=[];const add=(start:number,all:string,path:string,line:string,column?:string)=>{if(!found.some(f=>start<f.start+f.length&&f.start<start+all.length))found.push({start,length:all.length,path,line:Number(line),column:Number(column??1)});};
 for(const m of text.matchAll(FULL))add(m.index,m[0],m[1],m[2],m[3]);
 for(const m of text.matchAll(QUOTED))add(m.index+1,m[0].slice(1,-1),m[2],m[3],m[4]);
 for(const m of text.matchAll(PLAIN)){const at=m[0].search(/[^(\[]/),all=m[0].slice(at),path=m[1].slice(at);
  // The address of a page ends like a file with a line: http://localhost:5173 or example.com:443.
  if(/(?:^|[\s"'(])[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(text.slice(0,m.index+at))||/[a-z]:$/i.test(text.slice(0,m.index+at))&&path.startsWith('//'))continue;if(!/[\\/]/.test(path)&&/^(?:\d+\.){3}\d+$|\.(?:com|org|net|io|dev|local)$/i.test(path))continue;add(m.index+at,all,path,m[2],m[3]);}
 return found.sort((a,b)=>a.start-b.start);
}
const tidy=(path:string)=>{const out:string[]=[];for(const p of path.split('/')){if(p==='..'&&out.length&&out.at(-1)!=='..')out.pop();else if(p!=='.')out.push(p);}return out.join('/');};
/** The same place, written as Windows (D:/x) or as Linux (/mnt/d/x). */
const windows=(path:string)=>path.replace(/^\/mnt\/([a-z])(?=\/|$)/i,(_,d:string)=>`${d.toUpperCase()}:`),linux=(path:string)=>path.replace(/^([A-Za-z]):(?=\/|$)/,(_,d:string)=>`/mnt/${d.toLowerCase()}`);
/** The path inside the project, or undefined for a file that is somewhere else. */
export function inProject(path:string,root:string):string|undefined{
 let file=path.replaceAll('\\','/'),base=root.replaceAll('\\','/').replace(/^\/\/\?\//,'').replace(/\/+$/,'');
 const wsl=/^wsl:\/\/([^/]+)(\/.*)?$/i.exec(root.replaceAll('\\','/'));
 const share=/^\/\/wsl(?:\.localhost|\$)\/([^/]+)(\/.*)$/i.exec(file);
 if(share){if(!wsl||share[1].toLowerCase()!==decodeURIComponent(wsl[1]).toLowerCase())return;file=share[2];}
 if(wsl){base=(wsl[2]??'').replace(/\/+$/,'');file=linux(file);}else if(/^[A-Za-z]:/.test(base))file=windows(file);
 file=tidy(file);
 if(!/^(?:\/|[A-Za-z]:)/.test(file))return file.startsWith('..')?undefined:file;
 // Windows, and Windows drives seen from Linux, do not tell capitals apart.
 const loose=/^(?:[A-Za-z]:|\/mnt\/[a-z](?:\/|$))/.test(base),same=(s:string)=>loose?s.toLowerCase():s;
 return same(file).startsWith(same(base)+'/')?file.slice(base.length+1):undefined;
}

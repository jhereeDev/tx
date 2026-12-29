import {expect,test} from '@playwright/test';
import {readFileSync,readdirSync} from 'node:fs';
// docs/FEATURES.md is what AIs drive the app with, so a name in it that no longer exists would send them the wrong way.
const source=readdirSync('src').filter(f=>/\.(ts|css)$/.test(f)).map(f=>readFileSync('src/'+f,'utf8')).join('\n');
const quoted=[...readFileSync('docs/FEATURES.md','utf8').replace(/```[\s\S]*?```/g,'').matchAll(/`([^`\n]+)`/g)].map(m=>m[1]);
/** Whole, or put together in the source from a fixed part and a value: 'panel-'+position, `copy-open-${name}`, id+'-toggle'.
    Names that begin with xterm- belong to the terminal library. */
const exists=(name:string)=>{
 const cut=name.lastIndexOf('-'),before=name.slice(0,cut),after=name.slice(cut);
 return name.startsWith('xterm-')||new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(source)||cut>0&&(new RegExp(`(?<![\\w-])${before}-(?:['"]\\s*\\+|\\$\\{)`).test(source)||new RegExp(`['"]${before}['"]`).test(source)&&new RegExp(`(?:\\+\\s*['"]|\\})${after}['"\`]`).test(source));
};
test('every id, class and menu command in the feature map exists in the source',()=>{
 const selectors=quoted.flatMap(text=>/^(?:src|tests|scripts|docs)\//.test(text)?[]:[...text.matchAll(/(?<![\w/])[#.]([a-zA-Z][\w-]*)/g)].map(m=>m[1])).filter(name=>!/^(?:ts|md|mjs|css|disk|calls|asks)$/.test(name));
 const commands=quoted.filter(text=>/^(?:entry|folder|tab|terminal|panel|align)-[a-z-]+$/.test(text));
 expect(selectors.length).toBeGreaterThan(250);expect(commands.length).toBeGreaterThan(30);
 expect([...new Set([...selectors,...commands])].filter(name=>!exists(name))).toEqual([]);
});

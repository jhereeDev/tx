import {expect,test} from '@playwright/test';
import {fileLinks,inProject} from '../src/links';
const one=(text:string)=>fileLinks(text).map(f=>[f.path,f.line,f.column,text.slice(f.start,f.start+f.length)]);
test('a full path with spaces keeps its line and column',()=>{
 expect(one('  at D:\\My App\\src\\main.ts:42:7')).toEqual([['D:\\My App\\src\\main.ts',42,7,'D:\\My App\\src\\main.ts:42:7']]);
 expect(one('D:\\repo\\app.ts:42')).toEqual([['D:\\repo\\app.ts',42,1,'D:\\repo\\app.ts:42']]);
 expect(one('see "src/my file.ts:3:4" now')).toEqual([['src/my file.ts',3,4,'src/my file.ts:3:4']]);
 expect(one('(src/a.ts:5:6) and /home/j/b.rs:9, [x.py:1]')).toEqual([['src/a.ts',5,6,'src/a.ts:5:6'],['/home/j/b.rs',9,1,'/home/j/b.rs:9'],['x.py',1,1,'x.py:1']]);
 expect(one('src/größe.ts:2 src/a-b/[id].tsx:8:1')).toEqual([['src/größe.ts',2,1,'src/größe.ts:2'],['src/a-b/[id].tsx',8,1,'src/a-b/[id].tsx:8:1']]);
 expect(one('failed in src/a.ts:5 and src/b.ts:6')).toEqual([['src/a.ts',5,1,'src/a.ts:5'],['src/b.ts',6,1,'src/b.ts:6']]);
});
test('addresses of pages and times are not files',()=>{for(const text of ['http://localhost:5173/x','https://example.com:443/a.b','127.0.0.1:1420','example.com:443','at 10:42:07','v1.2.3'])expect(one(text),text).toEqual([]);});
test('Windows and WSL name the same file differently',()=>{
 expect(inProject('D:\\repo\\app.ts','wsl://Ubuntu/mnt/d/repo')).toBe('app.ts');expect(inProject('/mnt/d/repo/src/app.ts','D:\\repo')).toBe('src/app.ts');expect(inProject('/mnt/d/My App/src/main.ts','D:\\My App')).toBe('src/main.ts');
 expect(inProject('d:\\my app\\src\\main.ts','D:\\My App')).toBe('src/main.ts');expect(inProject('\\\\wsl.localhost\\Ubuntu\\home\\j\\p\\a.ts','wsl://Ubuntu/home/j/p')).toBe('a.ts');expect(inProject('/home/j/p/a.ts','wsl://Ubuntu/home/j/p')).toBe('a.ts');
 expect(inProject('.\\src\\a.ts','D:\\repo')).toBe('src/a.ts');expect(inProject('src/a.ts','\\\\?\\D:\\repo')).toBe('src/a.ts');
});
test('a file outside the project is never opened as one inside',()=>{
 for(const [path,root] of [['D:\\other\\a.ts','D:\\repo'],['D:\\repo2\\a.ts','D:\\repo'],['D:\\repo\\..\\x\\a.ts','D:\\repo'],['../a.ts','D:\\repo'],['/home/J/p/a.ts','wsl://Ubuntu/home/j/p'],['\\\\wsl.localhost\\Debian\\home\\j\\p\\a.ts','wsl://Ubuntu/home/j/p'],['/home/j/a.ts','D:\\repo']])expect(inProject(path,root),path).toBeUndefined();
});

// The guards of scripts/build-windows.mjs, against a small repository of its own. Nothing is compiled.
// Run on Windows: node --test scripts/build-windows.test.mjs
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {after,before,test} from 'node:test';
const script=resolve('scripts/build-windows.mjs'),base=mkdtempSync(join(tmpdir(),'tx build %PATH% & ')),remote=join(base,'remote.git'),mine=join(base,'mine');
const git=(cwd,...args)=>{const done=spawnSync('git',['-c','user.name=t','-c','user.email=t@example.invalid','-c','core.autocrlf=false',...args],{cwd,encoding:'utf8'});assert.equal(done.status,0,done.stderr);return done.stdout.trim();};
const helper=(name,stamp)=>{const file=join(base,name);writeFileSync(file,`\x7fELF....${stamp}`,'latin1');return file;};
const build=(work,...args)=>{const done=spawnSync(process.execPath,[script,'--repo',remote,'--work',join(base,work),'--check',...args],{encoding:'utf8'});return {code:done.status,text:done.stdout+done.stderr};};
let first,second;
before(()=>{
 git(base,'init','-q','--bare','-b','main',remote);git(base,'clone','-q',remote,mine);writeFileSync(join(mine,'package.json'),'{"version":"1.0.0"}\n');writeFileSync(join(mine,'a.txt'),'one\n');git(mine,'add','-A');git(mine,'commit','-q','-m','one');git(mine,'push','-q','origin','HEAD:main');first=git(mine,'rev-parse','HEAD');
 writeFileSync(join(mine,'a.txt'),'two\n');git(mine,'commit','-qam','two');second=git(mine,'rev-parse','HEAD');
},{timeout:60000});
after(()=>rmSync(base,{recursive:true,force:true,maxRetries:5}));
const windows={skip:process.platform!=='win32'&&'builds on Windows only',timeout:60000};
test('a pushed commit with its own helper is accepted, by hash, branch or tag',windows,()=>{
 git(mine,'tag','v1',first);git(mine,'push','-q','origin','v1');const file=helper('good',`tx-commit:${first}`);
 for(const name of [first,'main','v1']){const done=build('ok',name,'--helper',file);assert.equal(done.code,0,done.text);assert.match(done.text,/Ready to build TX 1\.0\.0/);}
});
test('its own clone is reset, so an edit and a new file do not get in',windows,()=>{
 const tree=join(base,'ok','tx');writeFileSync(join(tree,'a.txt'),'sneaky\n');writeFileSync(join(tree,'new.txt'),'x');
 assert.equal(build('ok',first,'--helper',helper('good',`tx-commit:${first}`)).code,0);assert.equal(readFileSync(join(tree,'a.txt'),'utf8'),'one\n');assert.equal(existsSync(join(tree,'new.txt')),false);
});
test('a folder that somebody else made is left alone, also when the request is wrong',windows,()=>{
 mkdirSync(join(base,'theirs'));git(base,'clone','-q',remote,join(base,'theirs','tx'));const edited=join(base,'theirs','tx','a.txt'),fresh=join(base,'theirs','tx','fresh.txt');writeFileSync(edited,'my work\n');writeFileSync(fresh,'my work\n');
 for(const args of [[first],[first,'--helper',helper('good',`tx-commit:${first}`)]]){const done=build('theirs',...args);assert.equal(done.code,1);assert.match(done.text,/--helper is missing|not made by this script/);assert.equal(readFileSync(edited,'utf8'),'my work\n');assert.equal(existsSync(fresh),true);}
});
test('a commit that was not pushed is refused, also when the clone knows it',windows,()=>{
 const file=helper('second',`tx-commit:${second}`);assert.match(build('ok',second,'--helper',file).text,/is not on/);
 git(join(base,'ok','tx'),'fetch','-q',mine,second);const done=build('ok',second,'--helper',file);assert.equal(done.code,1);assert.match(done.text,/is not on/);
});
test('a helper from another commit, with changes, or without a commit is refused',windows,()=>{
 assert.match(build('ok',first,'--helper',helper('other',`tx-commit:${second}`)).text,/the helper is from/);
 for(const stamp of [`tx-commit:${first}+changes`,'tx-commit:none',''])assert.match(build('ok',first,'--helper',helper('bad',stamp)).text,/not built from one exact commit/);
 const text=join(base,'text');writeFileSync(text,`tx-commit:${first}`);assert.match(build('ok',first,'--helper',text).text,/not a Linux program/);
});
test('of builds that start together in one folder only one goes on, and a killed one leaves nothing behind',windows,async()=>{
 const file=helper('good',`tx-commit:${first}`),args=[script,'--repo',remote,'--work',join(base,'ok'),'--check',first,'--helper',file];
 const run=()=>new Promise(done=>{const child=spawn(process.execPath,args);let text='';for(const out of [child.stdout,child.stderr])out.on('data',d=>text+=d);child.on('close',code=>done({code,text}));});
 // They overlap for almost a second, so at least one of eight meets another.
 const all=await Promise.all(Array.from({length:8},run)),busy=all.filter(r=>/another build uses/.test(r.text));assert.ok(busy.length>=1,JSON.stringify(all));assert.ok(all.some(r=>r.code===0));assert.ok(all.every(r=>r.code===0||busy.includes(r)),JSON.stringify(all));
 const killed=spawn(process.execPath,args);await new Promise(done=>setTimeout(done,250));killed.kill();await new Promise(done=>killed.on('close',done));assert.equal(build('ok',first,'--helper',file).code,0);
});
test('the identity of the real TX is refused',windows,()=>{assert.match(build('ok',first,'--helper','x','--test-app','dev.scalelabs.leanide').text,/must not be the identity/);});

#!/usr/bin/env node
// Builds the Windows installer from one exact commit, in a clone of its own, and proves that nothing else went in.
// Your working folder is never read, so an edit that was not committed, or an old copy, cannot end up in a release.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';

const HELP=`Usage: node scripts/build-windows.mjs <commit> --helper <file> [options]

  <commit>           A commit, tag or branch that is on the remote. Use a full commit for a release.
  --helper <file>    lean-ide-bridge, built with scripts/build-wsl-helper.sh from the same commit.
  --work <folder>    Where the clone is kept between builds. Default: %LOCALAPPDATA%\\tx-build
  --out <folder>     Where the results go. Default: <work>\\out\\<commit>
  --repo <url>       Default: https://github.com/jhereeDev/tx.git
  --test-app <id>    Build a debug app with its own identity and data for native checks, without an installer.
  --check            Prepare and check everything, but build nothing.
  --json             Print the result as JSON.
  --help             This text.`;
const flags={'--helper':'helper','--work':'work','--out':'out','--repo':'repo','--test-app':'testApp'},given={};
let wanted;
const fail=(message,next)=>{console.error(`Not built: ${message}${next?`\n  ${next}`:''}`);process.exit(1);};
for(let args=process.argv.slice(2);args.length;){
 const arg=args.shift();
 if(arg==='--help'){console.log(HELP);process.exit(0);}
 if(arg==='--check'||arg==='--json'){given[arg.slice(2)]=true;continue;}
 if(flags[arg]){const value=args.shift();if(!value||value.startsWith('--'))fail(`${arg} needs a value.`,'See --help.');given[flags[arg]]=value;continue;}
 if(arg.startsWith('-')||wanted)fail(`"${arg}" is not understood.`,'See --help.');
 wanted=arg;
}
if(!wanted)fail('name the commit to build.','See --help.');
if(process.platform!=='win32')fail('this builds on Windows only.','In WSL, build the helper with scripts/build-wsl-helper.sh.');
if(given.testApp&&!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/.test(given.testApp))fail('--test-app needs an identity such as dev.example.txtest.');
if(given.testApp==='dev.scalelabs.leanide')fail('--test-app must not be the identity of the real TX.','A test app would then use your own accounts and settings.');

const say=text=>{if(!given.json)console.log(text);};
// Git for Windows brings a link.exe that hides the one of Microsoft.
const env={...process.env},pathKey=Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
env[pathKey]=(env[pathKey]??'').split(';').filter(p=>!/\\Git\\(usr|mingw64)\\bin\\?$/i.test(p)).join(';');
/** Rust does not find every Visual Studio by itself, so take the build environment of the newest one. */
function visualStudio(){
 const roots=[...new Set([process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramW6432].filter(Boolean))].map(p=>join(p,'Microsoft Visual Studio')),finder=join(roots.find(r=>existsSync(join(r,'Installer','vswhere.exe')))??'.','Installer','vswhere.exe');
 const asked=existsSync(finder)?(spawnSync(finder,['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath','-utf8'],{encoding:'utf8'}).stdout??'').trim().split(/\r?\n/):[];
 // Its own finder can know nothing of an installation that works, so look in the usual folders too, newest first.
 const inside=folder=>{try{return readdirSync(folder,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>join(folder,d.name));}catch{return [];}};
 const usual=roots.flatMap(inside).flatMap(year=>inside(year)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
 const script=[...asked.filter(Boolean),...usual].map(place=>join(place,'VC','Auxiliary','Build','vcvars64.bat')).find(existsSync);
 if(!script)fail('the C++ tools of Visual Studio were not found.','Install the "Desktop development with C++" workload of Visual Studio or its Build Tools.');
 // cmd needs one more pair of quotes around the whole line when the path has quotes itself.
 const done=spawnSync('cmd.exe',['/d','/s','/c',`"call "${script}" >nul && set"`],{env,encoding:'utf8',windowsVerbatimArguments:true});
 if(done.status)fail('the C++ tools of Visual Studio could not be set up.',(done.stderr??'').trim());
 for(const line of done.stdout.split(/\r?\n/)){const at=line.indexOf('=');if(at<1)continue;const name=line.slice(0,at);env[Object.keys(env).find(k=>k.toUpperCase()===name.toUpperCase())??name]=line.slice(at+1);}
}
const quote=arg=>/^[\w./:@=+\\-]+$/.test(arg)?arg:`"${arg.replaceAll('"','\\"')}"`;
const run=(command,args,cwd,quiet=false)=>{
 // npm is a batch file, which needs the shell.
 const shell=command==='npm',done=spawnSync(shell?['npm',...args.map(quote)].join(' '):command,shell?[]:args,{cwd,env,shell,encoding:'utf8',maxBuffer:64*1024*1024,stdio:quiet?'pipe':['ignore',given.json?2:'inherit','inherit']});
 if(done.error||done.status)fail(`${command} ${args[0]} ended with ${done.error?.message??`code ${done.status}`}.`,quiet?(done.stderr??'').trim().split('\n').slice(-3).join('\n  '):undefined);
 return (done.stdout??'').trim();
};
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');

const work=resolve(given.work??join(process.env.LOCALAPPDATA??'.','tx-build')),tree=join(work,'tx');
mkdirSync(work,{recursive:true});
const git=(...args)=>run('git',['-c','core.autocrlf=false','-c','core.longpaths=true',...args],tree,true);
const repo=given.repo??'https://github.com/jhereeDev/tx.git';
if(!existsSync(join(tree,'.git'))){say(`Cloning ${repo}`);run('git',['-c','core.autocrlf=false','clone','--quiet','--no-checkout',repo,tree],work);}
if(git('remote','get-url','origin')!==repo)fail(`${tree} is a clone of another repository.`,'Choose another folder with --work.');
git('fetch','--quiet','--prune','--tags','--force','origin');
const find=name=>spawnSync('git',['rev-parse','--verify','--quiet',`${name}^{commit}`],{cwd:tree,encoding:'utf8'}).stdout.trim();
const commit=find(`refs/remotes/origin/${wanted}`)||find(wanted);
if(!commit)fail(`"${wanted}" is not on ${repo}.`,'Push it first: a release must be something others can look at.');
git('checkout','--quiet','--detach','--force',commit);
// Dependencies and compiled parts stay, because they are named in .gitignore and cost many minutes.
git('clean','-ffdq');
/** Every file as in the commit. Asked again after the build, because a build step could change one. */
const exact=when=>{
 if(git('rev-parse','HEAD')!==commit)fail(`the clone left ${commit} ${when}.`);
 const changed=git('status','--porcelain','--untracked-files=all');
 if(changed)fail(`the source differs from ${commit.slice(0,7)} ${when}:`,changed.split('\n').slice(0,20).join('\n  '));
};
exact('before the build');
say(`Source is exactly ${commit}`);

const stamp=`tx-commit:${commit}`,helper=join(tree,'src-tauri','resources','lean-ide-bridge');
if(!given.helper)fail('--helper is missing.','In WSL, at the same commit: bash scripts/build-wsl-helper.sh');
if(!existsSync(given.helper))fail(`${given.helper} does not exist.`);
const linux=readFileSync(given.helper);
if(linux.subarray(0,4).toString('latin1')!=='\x7fELF')fail(`${given.helper} is not a Linux program.`);
const at=linux.indexOf('tx-commit:'),found=at<0?'':/^tx-commit:(?:none|[0-9a-f]{40}(?:\+changes)?)/.exec(linux.subarray(at,at+80).toString('latin1'))?.[0]??'';
if(!linux.includes(stamp)||linux.includes(`${stamp}+changes`))fail(`the helper is from ${found.replace('tx-commit:','')||'an unknown source'}, not from ${commit}.`,'In WSL, at that commit and without changes: bash scripts/build-wsl-helper.sh');
mkdirSync(join(tree,'src-tauri','resources'),{recursive:true});copyFileSync(given.helper,helper);
say('Helper is from the same commit');

const lock=join(tree,'package-lock.json'),mark=join(tree,'node_modules','.tx-lock');
if(!existsSync(mark)||readFileSync(mark,'utf8')!==sha(lock)){say('Installing packages');run('npm',['ci','--no-audit','--no-fund'],tree);writeFileSync(mark,sha(lock));}
const version=JSON.parse(readFileSync(join(tree,'package.json'),'utf8')).version;
if(given.check){exact('after preparing');if(given.json)console.log(JSON.stringify({commit,version,checked:true}));else say(`Ready to build TX ${version} from ${commit.slice(0,7)}`);process.exit(0);}

visualStudio();
env.TX_BUILD_STAMP=stamp;
const mode=given.testApp?'debug':'release',target=join(tree,'src-tauri','target',mode),bundles=join(target,'bundle','nsis');
rmSync(join(tree,'dist'),{recursive:true,force:true});rmSync(join(target,'lean-ide.exe'),{force:true});
if(!given.testApp)rmSync(bundles,{recursive:true,force:true});
if(given.testApp){const config=join(work,'test-app.json');writeFileSync(config,JSON.stringify({identifier:given.testApp}));run('npm',['run','tauri','--','build','--debug','--no-bundle','--config',config,'--','--locked'],tree);}
else run('npm',['run','tauri','--','build','--bundles','nsis','--','--locked'],tree);
exact('after the build');
const program=join(target,'lean-ide.exe');
if(!existsSync(program)||!readFileSync(program).includes(stamp))fail('the built program does not carry the commit.');

const out=resolve(given.out??join(work,'out',commit.slice(0,12)+(given.testApp?'-test':'')));mkdirSync(out,{recursive:true});
const files=[[helper,'lean-ide-bridge']];
if(given.testApp)files.push([program,'lean-ide.exe']);
else{const made=readdirSync(bundles).filter(f=>f.endsWith('-setup.exe'));if(made.length!==1||!made[0].includes(version))fail(`expected one installer of ${version}, found: ${made.join(', ')||'none'}.`);files.push([join(bundles,made[0]),made[0]]);}
for(const [from,name] of files)copyFileSync(from,join(out,name));
const results=files.map(([,name])=>({name,bytes:statSync(join(out,name)).size,sha256:sha(join(out,name))}));
writeFileSync(join(out,'SHA256SUMS.txt'),results.map(f=>`${f.sha256}  ${f.name}\n`).join(''));
writeFileSync(join(out,'BUILD.json'),JSON.stringify({commit,version,mode,files:results},null,1)+'\n');
if(given.json)console.log(JSON.stringify({commit,version,mode,out,files:results}));
else{say(`\nTX ${version} from ${commit}\n${out}`);for(const f of results)say(`  ${f.sha256}  ${f.name}  ${f.bytes} bytes`);}

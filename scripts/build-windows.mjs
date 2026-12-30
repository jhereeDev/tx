#!/usr/bin/env node
// Builds the Windows installer from one exact commit, in a clone of its own that it checks before and after.
// Your working folder is not used, so an edit that was not committed, or an old copy, cannot end up in a release.
// It checks the source. Installed packages, compiled parts from earlier builds and the tools stay outside that.
import {updateManifest} from './update-manifest.mjs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {dirname,join,resolve} from 'node:path';

const HELP=`Usage: node scripts/build-windows.mjs <commit> --helper <file> [options]

  <commit>           A full commit, a branch or a tag that is on the remote.
  --helper <file>    lean-ide-bridge from the same commit: bash scripts/build-wsl-helper.sh <commit>
  --work <folder>    Where the clone is kept between builds. Default: %LOCALAPPDATA%\\tx-build
  --out <folder>     Where the results go. Default: <work>\\out\\<commit>
  --repo <url>       Default: https://github.com/jhereeDev/tx.git
  --test-app <id>    Build a debug app with its own identity and data for native checks, without an installer.
  --check            Check everything, but install and build nothing.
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

// Everything that can be wrong with the request comes before anything is touched.
const again=`In WSL: bash scripts/build-wsl-helper.sh ${wanted}`;
if(!given.helper)fail('--helper is missing.',again);
if(!existsSync(given.helper)||!statSync(given.helper).isFile())fail(`${given.helper} does not exist.`,again);
const linux=readFileSync(given.helper);
if(linux.subarray(0,4).toString('latin1')!=='\x7fELF')fail(`${given.helper} is not a Linux program.`,again);
const helperStamp=(()=>{const at=linux.indexOf('tx-commit:');return at<0?undefined:/^tx-commit:([0-9a-f]{40})(?!\+)/.exec(linux.subarray(at,at+60).toString('latin1'))?.[1];})();
if(!helperStamp)fail('the helper was not built from one exact commit.',again);

const say=text=>{if(!given.json)console.log(text);};
// Git for Windows brings a link.exe that hides the one of Microsoft.
const env={...process.env};
const signedUpdate=!given.testApp&&!!env.TAURI_SIGNING_PRIVATE_KEY;
// Test apps never produce update artifacts, even in a release-signing shell.
if(given.testApp){delete env.TAURI_SIGNING_PRIVATE_KEY;delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;}
// Some terminals, those of TX among them, do not pass these on. Without them Windows' build tools find nothing.
const drive=env.SystemDrive??'C:';
for(const [name,value] of Object.entries({SystemDrive:drive,ProgramFiles:`${drive}\\Program Files`,'ProgramFiles(x86)':`${drive}\\Program Files (x86)`,ProgramW6432:`${drive}\\Program Files`,ProgramData:`${drive}\\ProgramData`}))if(!Object.keys(env).some(k=>k.toUpperCase()===name.toUpperCase()))env[name]=value;
const variable=name=>env[Object.keys(env).find(k=>k.toUpperCase()===name.toUpperCase())??name];
const pathKey=Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
env[pathKey]=(env[pathKey]??'').split(';').filter(p=>!/\\Git\\(usr|mingw64)\\bin\\?$/i.test(p)).join(';');
/** Rust does not find every Visual Studio by itself, so take the build environment of the newest one. */
function visualStudio(){
 const roots=[...new Set([variable('ProgramFiles'),variable('ProgramFiles(x86)')])].map(p=>join(p,'Microsoft Visual Studio')),finder=join(roots.find(r=>existsSync(join(r,'Installer','vswhere.exe')))??'.','Installer','vswhere.exe');
 const asked=existsSync(finder)?(spawnSync(finder,['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath','-utf8'],{env,encoding:'utf8'}).stdout??'').trim().split(/\r?\n/):[];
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
const run=(command,args,cwd,quiet=false)=>{
 const done=spawnSync(command,args,{cwd,env,encoding:'utf8',maxBuffer:64*1024*1024,stdio:quiet?'pipe':['ignore',given.json?2:'inherit','inherit']}),name=command===process.execPath?args.slice(0,2).map(a=>a.split(/[\\/]/).at(-1)).join(' '):`${command} ${args.filter(a=>!/^(-c|core\.)/.test(a))[0]}`;
 if(done.error||done.status)fail(`${name} ended with ${done.error?.message??`code ${done.status}`}.`,quiet?(done.stderr??'').trim().split('\n').slice(-3).join('\n  '):undefined);
 return (done.stdout??'').trim();
};
// Started with Node itself: their batch files would give every path to cmd, which reads % and & in it.
const npm=[process.env.npm_execpath,join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js')].find(p=>p&&/npm-cli\.js$/.test(p)&&existsSync(p));
const node=(...args)=>run(process.execPath,args,tree);
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');

const work=resolve(given.work??join(variable('LOCALAPPDATA')??'.','tx-build')),tree=join(work,'tx'),owned=join(tree,'.git','tx-build-owned');
const git=(...args)=>run('git',['-c','core.autocrlf=false','-c','core.longpaths=true',...args],tree,true);
const repo=given.repo??'https://github.com/jhereeDev/tx.git';
mkdirSync(work,{recursive:true});
// Another build would change the files under this one. Windows gives a pipe of one name to one process only, and takes it
// back when that process ends in any way, so there is no old lock to judge.
const lock=createServer(),name=createHash('sha256').update(realpathSync.native(work).toLowerCase()).digest('hex').slice(0,24);
await new Promise(done=>{lock.once('error',()=>fail(`another build uses ${work}.`,'Wait for it, or choose another folder with --work.'));lock.listen(`\\\\.\\pipe\\tx-build-${name}`,done);});
lock.unref();
// What follows throws away every change in this folder, so it must be one that this script made.
if(!existsSync(tree)){say(`Cloning ${repo}`);run('git',['-c','core.autocrlf=false','clone','--quiet','--no-checkout',repo,tree],work);writeFileSync(owned,'Made by scripts/build-windows.mjs, which resets it for every build.\n');}
if(lstatSync(tree).isSymbolicLink()||!existsSync(owned)||!lstatSync(join(tree,'.git')).isDirectory()||realpathSync.native(tree).toLowerCase()!==join(realpathSync.native(work),'tx').toLowerCase())fail(`${tree} was not made by this script, so it stays as it is.`,'Choose another folder with --work.');
if(git('remote','get-url','origin')!==repo)fail(`${tree} is a clone of another repository.`,'Choose another folder with --work.');
git('fetch','--quiet','--prune','--prune-tags','--tags','--force','origin');
// Only what the remote has right now counts, not what this clone happens to know.
const remote=git('ls-remote','--heads','--tags','origin').split('\n').filter(Boolean).map(line=>line.split('\t'));
const named=['refs/heads/'+wanted,`refs/tags/${wanted}^{}`,'refs/tags/'+wanted].map(ref=>remote.find(r=>r[1]===ref)?.[0]).find(Boolean);
const full=named??(/^[0-9a-f]{7,40}$/i.test(wanted)?spawnSync('git',['rev-parse','--verify','--quiet',`${wanted}^{commit}`],{cwd:tree,env,encoding:'utf8'}).stdout.trim():'');
const published=full&&(remote.some(r=>r[0]===full)||spawnSync('git',['for-each-ref','--count=1','--contains',full,'refs/remotes/origin','refs/tags'],{cwd:tree,env,encoding:'utf8'}).stdout.trim());
if(!published)fail(`"${wanted}" is not on ${repo}.`,'Push it first: a release must be something others can look at.');
const commit=full;
if(helperStamp!==commit)fail(`the helper is from ${helperStamp}, not from ${commit}.`,`In WSL: bash scripts/build-wsl-helper.sh ${commit}`);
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
say(`Source and helper are from ${commit}`);
const version=JSON.parse(readFileSync(join(tree,'package.json'),'utf8')).version;
if(given.check){if(given.json)console.log(JSON.stringify({commit,version,checked:true}));else say(`Ready to build TX ${version} from ${commit.slice(0,7)}`);process.exit(0);}

const stamp=`tx-commit:${commit}`,helper=join(tree,'src-tauri','resources','lean-ide-bridge');
mkdirSync(dirname(helper),{recursive:true});writeFileSync(helper,linux);
const packages=join(tree,'package-lock.json'),mark=join(tree,'node_modules','.tx-lock');
if(!existsSync(mark)||readFileSync(mark,'utf8')!==sha(packages)){if(!npm)fail('npm was not found beside Node.','Install Node with npm.');say('Installing packages');node(npm,'ci','--no-audit','--no-fund');writeFileSync(mark,sha(packages));}
visualStudio();
env.TX_BUILD_STAMP=stamp;
// The incremental cache keeps a copy for every commit and grows by gigabytes; a build of one exact commit gains little from it.
env.CARGO_INCREMENTAL='0';
const tauri=join(tree,'node_modules','@tauri-apps','cli','tauri.js'),mode=given.testApp?'debug':'release',target=join(tree,'src-tauri','target',mode),bundles=join(target,'bundle','nsis');
rmSync(join(tree,'dist'),{recursive:true,force:true});rmSync(join(target,'lean-ide.exe'),{force:true});
if(!given.testApp)rmSync(bundles,{recursive:true,force:true});
if(given.testApp){const config=join(work,'test-app.json');writeFileSync(config,JSON.stringify({identifier:given.testApp}));node(tauri,'build','--debug','--no-bundle','--config',config,'--','--locked');}
else if(signedUpdate){const config=join(work,'signed-update.json');writeFileSync(config,JSON.stringify({bundle:{createUpdaterArtifacts:true}}));node(tauri,'build','--bundles','nsis','--config',config,'--','--locked');}
else node(tauri,'build','--bundles','nsis','--','--locked');
exact('after the build');
const program=join(target,'lean-ide.exe');
if(!existsSync(program)||!readFileSync(program).includes(stamp))fail('the built program does not carry the commit.');
if(sha(helper)!==createHash('sha256').update(linux).digest('hex'))fail('the helper changed during the build.');

const out=resolve(given.out??join(work,'out',commit.slice(0,12)+(given.testApp?'-test':'')));mkdirSync(out,{recursive:true});
const files=[[helper,'lean-ide-bridge']];
if(given.testApp)files.push([program,'lean-ide.exe']);
else{const made=readdirSync(bundles).filter(f=>f.endsWith('-setup.exe'));if(made.length!==1||!made[0].includes(version))fail(`expected one installer of ${version}, found: ${made.join(', ')||'none'}.`);files.push([join(bundles,made[0]),made[0]]);}
if(signedUpdate){
 const installer=files.find(([,name])=>name.endsWith('-setup.exe'));
 const signature=installer[0]+'.sig';if(!existsSync(signature))fail('Tauri did not produce the update signature.');
 let manifest;try{manifest=updateManifest({version,filename:installer[1],signature:readFileSync(signature,'utf8'),notes:env.TX_UPDATE_NOTES??''});}catch(e){fail(e.message);}
 const metadata=join(work,'update.json');writeFileSync(metadata,JSON.stringify(manifest,null,2)+'\n');
 files.push([signature,installer[1]+'.sig'],[metadata,'update.json']);
}
for(const [from,name] of files)copyFileSync(from,join(out,name));
const results=files.map(([,name])=>({name,bytes:statSync(join(out,name)).size,sha256:sha(join(out,name))}));
writeFileSync(join(out,'SHA256SUMS.txt'),results.map(f=>`${f.sha256}  ${f.name}\n`).join(''));
writeFileSync(join(out,'BUILD.json'),JSON.stringify({commit,version,mode,files:results},null,1)+'\n');
if(given.json)console.log(JSON.stringify({commit,version,mode,out,files:results}));
else{say(`\nTX ${version} from ${commit}\n${out}`);for(const f of results)say(`  ${f.sha256}  ${f.name}  ${f.bytes} bytes`);}

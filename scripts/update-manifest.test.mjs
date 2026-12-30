import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {updateManifest} from './update-manifest.mjs';
const signature=version=>Buffer.from(`untrusted comment: test only\nnot a real signature\ntrusted comment: timestamp:0\tversion:${version}\nnot a real signature\n`).toString('base64');
test('prerelease metadata uses an exact public tag, not latest',()=>{
 const m=updateManifest({version:'1.12.0-beta.1',filename:'TX_1.12.0-beta.1_x64-setup.exe',signature:signature('1.12.0-beta.1'),notes:'A quieter TX.'});
 assert.equal(m.version,'1.12.0-beta.1');assert.equal(m.notes,'A quieter TX.');
 assert.equal(m.platforms['windows-x86_64'].url,'https://github.com/jhereeDev/tx/releases/download/v1.12.0-beta.1/TX_1.12.0-beta.1_x64-setup.exe');
});
test('missing or different signed version and paths are refused',()=>{
 for(const patch of [{signature:'bad'},{signature:signature('1.11.0')},{filename:'../TX-setup.exe'},{version:'no'}])assert.throws(()=>updateManifest({version:'1.12.0',filename:'TX_1.12.0_x64-setup.exe',signature:signature('1.12.0'),...patch}));
});

test('the build helper and its test can be included in a normal commit',()=>{
 const root=fileURLToPath(new URL('../',import.meta.url));
 const build=readFileSync(new URL('./build-windows.mjs',import.meta.url),'utf8');
 assert.match(build,/from ['"]\.\/update-manifest\.mjs['"]/);
 for(const path of ['scripts/update-manifest.mjs','scripts/update-manifest.test.mjs']){
  const tracked=spawnSync('git',['ls-files','--error-unmatch','--',path],{cwd:root});
  if(tracked.status===0)continue;
  const ignored=spawnSync('git',['check-ignore','--quiet','--',path],{cwd:root});
  assert.equal(ignored.status,1,`${path} must be tracked or not ignored`);
 }
});

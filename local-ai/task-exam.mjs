import fs from 'node:fs';
import {cases} from './task-cases.mjs';
const host='http://127.0.0.1:11434',model='qwen3.5:4b';
const tags=await fetch(host+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(4000)}).then(r=>r.json());
if(!tags.models?.some(m=>m.name===model&&!m.remote_host&&!m.remote_model&&m.size>20000000))throw Error('Installed local qwen3.5:4b is missing; no downloads attempted.');
const prompt=fs.readFileSync(new URL('./skills/task.md',import.meta.url),'utf8').replace(/^\uFEFF/,'').replace(/^---[\s\S]*?\n---\r?\n/,'').trim();
const results=[];
for(const [input,title,corrections] of cases){
 const started=Date.now();let output='',failure='';
 try {
  const r=await fetch(host+'/api/chat',{method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),headers:{'Content-Type':'application/json'},body:JSON.stringify({model,stream:false,think:false,keep_alive:0,options:{temperature:0,num_ctx:8192,num_predict:1500},messages:[{role:'system',content:prompt},{role:'user',content:input}]})});
  if(!r.ok)throw Error('HTTP '+r.status);const body=await r.json();output=body.message?.content?.trim()??'';
  const parsed=JSON.parse(output);
  if(parsed.title!==title||JSON.stringify(parsed.corrections)!==JSON.stringify(corrections))failure='Does not match frozen expected extraction';
  if(!input.includes(parsed.title)||!parsed.corrections.every(c=>typeof c==='string'&&input.includes(c)))failure='Invented or rewritten text';
  if(body.done_reason==='length')failure='Truncated';
 }catch(e){failure=String(e);}
 results.push({input,expected:{title,corrections},output,failure,seconds:(Date.now()-started)/1000});
 console.log(`${results.length}/20 ${failure?'FAIL':'PASS'}`);
}
const score=results.filter(r=>!r.failure).length;
const report={model,score,total:20,pass:score>=18,review:'Pending human review; task remains disabled',results};
fs.writeFileSync(new URL('./task-exam-results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(`${score}/20; threshold 18/20; human review required; no runtime gate changed.`);

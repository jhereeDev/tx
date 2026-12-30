import http from 'node:http';import {spawnSync,spawn} from 'node:child_process';
// Checks the exam itself: a parrot and a silent model must fail.
const s=http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{const v=JSON.parse(b);r.end(JSON.stringify({message:{content:v.model==='parrot'?v.messages[1].content:''}}));});}).listen(0,'127.0.0.1',()=>{const c=spawn(process.execPath,['exam.mjs','parrot','silent'],{env:{...process.env,LOCAL_AI:'http://127.0.0.1:'+s.address().port},stdio:'inherit'});c.on('exit',x=>process.exit(x));});

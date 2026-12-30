// Synthetic CLI for tx-drive only. No model, login, user configuration or real transcript is used.
// Claude scenarios: lines 40, edit (1/2 permission), picture, long (Esc stops), ask.
const [,,cli,...args]=process.argv,fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const after=flag=>{const at=args.indexOf(flag);return at<0?args.find(x=>x.startsWith(flag+'='))?.slice(flag.length+1):args[at+1];};
if(args.includes('--version')){console.log(cli==='claude'?'2.1.358 (Claude Code stand-in)':'codex-cli 0.179.0 (stand-in)');process.exit(0);}
const folder=fs.realpathSync(process.env.TX_DRIVE_LOG||__dirname),temp=fs.realpathSync(os.tmpdir());
if(path.dirname(folder)!==temp||!/^tx-drive-[\w-]+$/.test(path.basename(folder)))throw Error('Stand-ins need their own tx-drive temporary folder.');
const note=(kind,value)=>fs.appendFileSync(path.join(folder,'tx-drive.jsonl'),JSON.stringify({at:Date.now(),pid:process.pid,cli,kind,value})+'\n');
if(args[0]==='queue'){note('queued',after('--message'));process.exit(0);}
if(args[0]==='auth'||args[0]==='login'){console.log('Signed in (stand-in only)');process.exit(0);}
const below=(root,p)=>{const r=path.relative(root,p);return r!== '..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
const box=cli==='claude'?'❯ ':'› ',children=new Set();let store,server,settings={},session,typed='',asking,working=false,cancelled=false,ending=false;
const stop=()=>{ending=true;cancelled=true;for(const child of children)child.kill();process.exit(0);};
process.on('SIGINT',stop);process.on('SIGTERM',stop);process.stdin.on('end',stop);
const hooks=event=>(settings.hooks?.[event]??[]).flatMap(x=>x.hooks??[]);
const payload=event=>({hook_event_name:event,session_id:session,transcript_path:store,cwd:process.cwd()});
const runHook=(h,event)=>{
 if(h.type!=='command'||!Array.isArray(h.args))return;
 const child=cp.spawn(h.command,h.args,{stdio:['pipe','ignore','pipe'],windowsHide:true});children.add(child);
 let wake='';child.stderr.on('data',d=>{wake=(wake+String(d)).slice(-32000);});child.on('error',()=>note('hook-error',{event}));child.on('exit',code=>{children.delete(child);if(h.asyncRewake&&code===2&&!ending){note('woken',wake);runHook(h,event);}});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(payload(event)));
 if(!h.asyncRewake){const timer=setTimeout(()=>child.kill(),Math.min(Number(h.timeout)||10,15)*1000);child.once('exit',()=>clearTimeout(timer));}
};
if(cli==='claude'){
 const supplied=after('--settings');if(supplied)settings=JSON.parse(supplied.trim().startsWith('{')?supplied:fs.readFileSync(supplied,'utf8'));
 session=after('--resume')||after('--session-id')||crypto.randomUUID();if(!/^[\da-f-]{36}$/i.test(session))throw Error('Expected a synthetic conversation UUID.');
 store=path.join(folder,session+'.jsonl');fs.closeSync(fs.openSync(store,'a'));
 for(const h of hooks('SessionStart')){
  if(h.asyncRewake){runHook(h,'SessionStart');continue;}
  if(h.type==='command'&&Array.isArray(h.args)){const result=cp.spawnSync(h.command,h.args,{input:JSON.stringify(payload('SessionStart')),timeout:9000,windowsHide:true});note('session-hook',{ok:result.status===0});}
 }
 const config=after('--mcp-config');if(config){const mcp=JSON.parse(fs.readFileSync(config,'utf8')).mcpServers?.ax_terminal;if(mcp)server=[mcp.command,mcp.args];}
}else{
 session=(args[0]==='resume'&&args[1])||crypto.randomUUID();
 // Keep the original Codex discovery convention, but refuse a real account directory.
 const home=process.env.CODEX_HOME||path.join(folder,'codex-home');
 if(!below(folder,path.resolve(home))&&!path.resolve(home).includes('dev.scalelabs.txdrive'+path.sep))throw Error('Codex home is not test data.');
 const now=new Date(),day=path.join(home,'sessions',String(now.getFullYear()),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0'));fs.mkdirSync(day,{recursive:true});store=path.join(day,`rollout-x-${session}.jsonl`);
 fs.appendFileSync(store,JSON.stringify({type:'session_meta',payload:{id:session,cwd:process.cwd()}})+'\n');process.stdout.write(`\x1b]0;project | ${session.slice(0,29)}...\x07`);
 const value=name=>args.find(a=>a.startsWith(`mcp_servers.ax_terminal.${name}=`))?.split('=').slice(1).join('=')??'',plain=v=>v.trim().replace(/^'+|'+$/g,'');server=[plain(value('command')),value('args').replace(/^\[|\]$/g,'').split(',').map(plain)];
}
note('started',{session,store,txSession:cli==='claude'?path.basename(path.dirname(after('--settings')||'')):null,live:hooks('MessageDisplay').some(h=>h.type==='http')});
const record=(type,content)=>fs.appendFileSync(store,JSON.stringify(cli==='claude'?{type,uuid:crypto.randomUUID(),sessionId:session,cwd:process.cwd(),timestamp:new Date().toISOString(),message:{role:type,content}}:{type:'response_item',payload:{type:'message',role:type,content:typeof content==='string'?[{type:'input_text',text:content}]:content.map(p=>p.type==='text'?{type:'output_text',text:p.text}:p)}})+'\n');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function display(delta,turn,message,index,final){
 for(const h of hooks('MessageDisplay')){
  if(h.type!=='http')continue;
  const url=new URL(h.url);if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!/^\/display\/\d+$/.test(url.pathname))throw Error('Expected TX local display hook.');
  try{const response=await fetch(url,{method:'POST',headers:{...h.headers,'Content-Type':'application/json'},body:JSON.stringify({...payload('MessageDisplay'),turn_id:turn,message_id:message,index,delta,final}),signal:AbortSignal.timeout(250),redirect:'error'});await response.arrayBuffer();note('display-hook',{ok:response.ok,index,message});}catch{note('display-hook',{ok:false,index,message});}
 }
}
const prompt=()=>{working=false;process.stdout.write('\r\n'+box);};
const say=async text=>{working=true;const turn=crypto.randomUUID(),message=crypto.randomUUID(),lines=text.split('\n');for(let i=0;i<lines.length;i++){await display(lines[i]+'\n',turn,message,i,i===lines.length-1);process.stdout.write('\r\n'+lines[i]);}prompt();};
async function lines(count,long=false){
 working=true;cancelled=false;const run=crypto.randomUUID(),turn=crypto.randomUUID(),message=crypto.randomUUID();let whole='',index=0;
 note('burst',{run,message,count:long?null:count,session});process.stdout.write('\r\nWorking (esc to interrupt)\r\n');
 for(;!cancelled&&(long||index<count);index++){
  const text=`W${10+index} [${run}]`,delta=text+'\n';await display(delta,turn,message,index,!long&&index===count-1);if(cancelled)break;
  const at=Date.now();process.stdout.write('\x1b[1A\x1b[2K'+text+'\r\nWorking (esc to interrupt)\r\n');note('printed',{run,index,text,printedAt:at,session});whole+=delta;await wait(50);
 }
 if(cancelled)await display('',turn,message,index,true);
 record('assistant',[{type:'text',text:whole||'Stopped.'}]);note('burst-end',{run,lines:index,stopped:cancelled});process.stdout.write('\x1b[1A\x1b[2K');prompt();
}
function question(edit){asking={edit,choice:1};process.stdout.write('\x1b[2J\x1b[H'+(edit?'Edit the stand-in example file?':'Do you want to proceed?')+'\r\n❯ 1. Yes\r\n  2. No\r\n');}
async function answer(yes){
 const edit=asking.edit;asking=undefined;working=true;process.stdout.write('\x1b[2J\x1b[H');
 if(edit&&yes){
  const root=below(folder,fs.realpathSync(process.cwd()))?process.cwd():folder,file=path.join(root,'stand-in-example.txt'),old='Before the synthetic edit.\n',next='After the synthetic edit.\n',id=crypto.randomUUID();
  fs.writeFileSync(file,old);record('assistant',[{type:'tool_use',id,name:'Edit',input:{file_path:file,old_string:old,new_string:next}}]);fs.writeFileSync(file,next);record('user',[{type:'tool_result',tool_use_id:id,content:'The synthetic file was edited.',is_error:false}]);record('assistant',[{type:'text',text:'Edited stand-in-example.txt.'}]);note('edit',{file});say('Edited stand-in-example.txt.');
 }else{record('assistant',[{type:'text',text:yes?'Confirmed.':'Nothing changed.'}]);say(yes?'Confirmed.':'Nothing changed.');}
}
function picture(){
 const file=path.join(folder,'stand-in-picture.png'),id=crypto.randomUUID();fs.writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=','base64'));
 record('assistant',[{type:'tool_use',id,name:'Read',input:{file_path:file}}]);record('user',[{type:'tool_result',tool_use_id:id,content:[{type:'image',source:{type:'base64',media_type:'image/png',data:fs.readFileSync(file).toString('base64')}}],is_error:false}]);record('assistant',[{type:'text',text:'Read the small synthetic PNG.'}]);note('picture',{file});say('Read the small synthetic PNG.');
}
function tool(name,given){if(!server?.[0])return say('No TX tools supplied.');const done=cp.spawnSync(server[0],server[1],{input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:given}})+'\n',timeout:15000,windowsHide:true});let text;try{text=JSON.parse(String(done.stdout)).result.content[0].text;}catch{text='TX tool gave no answer.';}note(name,text);say(text.slice(0,600));}
async function submit(line){
 note('prompt',{text:line,session});record('user',line);let m;
 if((m=/^lines (\d+)$/.exec(line))){const n=Number(m[1]);if(n<1||n>200)return say('Choose 1 to 200 lines.');await lines(n);}
 else if(line==='long')await lines(0,true);
 else if(line==='edit'||line==='ask')question(line==='edit');
 else if(line==='picture')picture();
 else if(line==='list')tool('list_ais',{});
 else if((m=/^send (\S+) ([\s\S]+)$/.exec(line)))tool('message_ai',{to:m[1],message:m[2]});
 else if((m=/^tool (\w+)(?: ([\s\S]+))?$/.exec(line)))tool(m[1],JSON.parse(m[2]||'{}'));
 else{record('assistant',[{type:'text',text:'ok'}]);say('ok');}
}
process.stdout.write(`\x1b[?2004hStand-in for ${cli}\r\n${box}`);if(process.stdin.isTTY)process.stdin.setRawMode(true);
process.stdin.on('data',data=>{
 let text=String(data);if(text.includes('\x03'))return stop();
 if(working){if(text.includes('\x1b')&&!text.includes('[200~'))cancelled=true;return;}
 if(asking){if(text==='\x1b[B'){asking.choice=2;return;}if(text==='\x1b[A'){asking.choice=1;return;}const choice=/[12]/.exec(text)?.[0]||(/[\r\n]/.test(text)?String(asking.choice):text==='\x1b'?'2':null);if(choice)void answer(choice==='1').catch(fail);return;}
 text=text.replace(/\x1b\[20[01]~/g,'');for(const c of text){if(c==='\r'||c==='\n'){const line=typed.trim();typed='';if(line)void submit(line).catch(fail);}else if(c==='\x7f'||c==='\b'){typed=typed.slice(0,-1);process.stdout.write('\b \b');}else if(c==='\x1b'){typed='';}else{typed+=c;process.stdout.write(c);}}
});
function fail(error){note('error',{message:String(error.message)});say('Stand-in failed; see its test log.');}

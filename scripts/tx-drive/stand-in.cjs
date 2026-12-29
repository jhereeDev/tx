// A stand-in for Claude Code or Codex. It costs nothing and answers nobody, but starts, reports its conversation and
// uses TX's tools as the real one does. Started as: stand-in.cjs <claude|codex> <arguments of the CLI>
//   list                      ask TX which other AIs are open
//   send <to> <text>          send a message to another AI
//   tool <name> <json>        call any other TX tool
//   ask                       show a permission question; any key closes it
// Everything it is given is written to tx-drive.jsonl beside its launcher.
const [,,cli,...args]=process.argv,fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const folder=process.env.TX_DRIVE_LOG||__dirname,note=(kind,value)=>fs.appendFileSync(path.join(folder,'tx-drive.jsonl'),JSON.stringify({cli,kind,value})+'\n');
const after=flag=>{const at=args.indexOf(flag);return at<0?undefined:args[at+1];};
if(args[0]==='queue'){note('queued',after('--message'));process.exit(0);}
if(args[0]==='auth'||args[0]==='login'){console.log('Signed in');process.exit(0);}
note('started',args.filter(a=>a.length<200));
const box=cli==='claude'?'❯ ':'› ';let store,server;
if(cli==='claude'){
 const settings=JSON.parse(fs.readFileSync(after('--settings'),'utf8')),id=after('--resume')||after('--session-id');store=path.join(folder,id+'.jsonl');
 const start=settings.hooks.SessionStart[0].hooks[0],done=cp.spawnSync(start.command,start.args,{input:JSON.stringify({session_id:id,transcript_path:store,hook_event_name:'SessionStart'}),timeout:9000});
 if(done.status!==0||String(done.stdout))note('hook failed',String(done.error||done.stderr)+done.stdout);
 const mcp=JSON.parse(fs.readFileSync(after('--mcp-config'),'utf8')).mcpServers.ax_terminal;server=[mcp.command,mcp.args];
 // TX wakes Claude by ending this hook with code 2; the message is its error output.
 const wait=settings.hooks.UserPromptSubmit[0].hooks[0],arm=()=>{const child=cp.spawn(wait.command,wait.args,{stdio:['pipe','ignore','pipe']});child.stdin.end('{}');let text='';child.stderr.on('data',d=>text+=d);child.on('exit',code=>{if(code===2){note('woken',text);arm();}});};arm();
}else{
 const time=Date.now().toString(16).padStart(12,'0'),given=args[0]==='resume'&&/^[0-9a-f-]{36}$/.test(args[1]||'')?args[1]:undefined,id=given??`${time.slice(0,8)}-${time.slice(8)}-7abc-8def-${crypto.randomBytes(6).toString('hex')}`;
 const now=new Date(),two=n=>String(n).padStart(2,'0'),day=path.join(process.env.CODEX_HOME||path.join(folder,'codex-home'),'sessions',String(now.getFullYear()),two(now.getMonth()+1),two(now.getDate()));
 fs.mkdirSync(day,{recursive:true});store=path.join(day,`rollout-x-${id}.jsonl`);process.stdout.write(`\x1b]0;project | ${id.slice(0,29)}...\x07`);
 const value=name=>args.find(a=>a.startsWith(`mcp_servers.ax_terminal.${name}=`))?.split('=').slice(1).join('=')??'',plain=v=>v.trim().replace(/^'+|'+$/g,'');
 server=[plain(value('command')),value('args').replace(/^\[|\]$/g,'').split(',').map(plain)];
}
const say=text=>process.stdout.write(`\r\n${text}\r\n${box}`);
const tool=(name,given)=>{
 const done=cp.spawnSync(server[0],server[1],{input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:given}})+'\n',timeout:15000});
 let text;try{text=JSON.parse(String(done.stdout)).result.content[0].text;}catch{text=`TX's tool gave no answer: ${done.error??done.stderr}`;}
 note(name,text);say(text.slice(0,600).replaceAll('\n','\r\n'));
};
let typed='',asking=false;
process.stdout.write(`\x1b[?2004hStand-in for ${cli}\r\n${box}`);
if(process.stdin.isTTY)process.stdin.setRawMode(true);
process.stdin.on('data',data=>{
 const text=String(data);if(text==='\x03')process.exit();note('typed',text);
 if(asking){asking=false;process.stdout.write(`\x1b[2J\x1b[H${box}`);return;}
 typed+=text;if(!/\r$/.test(text)||/\x1b\r$/.test(text)){process.stdout.write(text.replace(/\x1b\[20[01]~/g,'').replace(/[\r\n]+/g,' '));return;}
 const line=typed.replace(/\x1b\[20[01]~/g,'').trim();typed='';
 // A real one has a conversation on disk from its first prompt on.
 fs.writeFileSync(store,JSON.stringify({payload:{id:path.basename(store,'.jsonl').slice(10),cwd:process.cwd()}})+'\n');
 let m;
 if(line==='list')tool('list_ais',{});
 else if((m=/^send (\S+) ([\s\S]+)$/.exec(line)))tool('message_ai',{to:m[1],message:m[2]});
 else if((m=/^tool (\w+)(?: ([\s\S]+))?$/.exec(line))){try{tool(m[1],JSON.parse(m[2]||'{}'));}catch(e){say(String(e));}}
 else if(line==='ask'){asking=true;process.stdout.write('\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n');}
 else say('ok');
});

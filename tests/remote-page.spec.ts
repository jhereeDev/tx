import {expect, test, type Page, type Route} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// Serve only through routes: no preview server, credentials or connection to a real PC.
const origin = 'http://tx.test';
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const folder = resolve(import.meta.dirname, '../src-tauri/remote');
const files = new Map(['index.html','marks.js','app.js','link.js','app.css','sw.js','manifest.webmanifest'].map(name=>[name,readFileSync(resolve(folder,name),'utf8')]));
const icons = new Map(['icon.png','icon-192.png','icon-512.png'].map(name=>[name,readFileSync(resolve(folder,name))]));
type Call = {path:string; body:any; headers:Record<string,string>};
async function boot(page:Page, options:{paired?:boolean; may?:'look'|'type'; status?:string; text?:string} = {}) {
  const mock = {
    paired:options.paired ?? true, approval:'asked', pairWaitError:0, stateError:0, screenError:0,
    sendState:'sent', sendError:0, abortSend:false, sendWhy:'', keyError:0,
    screen:7, screenStatus:options.status ?? 'ready', text:options.text ?? 'Hello from the PC',
    calls:[] as Call[], chat:undefined as undefined | null | {rev:string; messages:{who:string; text:string; count?:number}[]}, gate:null as null | Promise<void>, screenGate:null as null | Promise<void>,
    state:{pc:'My PC',workspace:'Personal',may:options.may ?? 'type',rev:1,at:1700000000,ais:[
      {id:'ready',name:'Codex',provider:'codex',project:'Other',status:'ready',title:'Building'},
      {id:'ask /?&',name:'Claude',provider:'claude',project:'TX',status:'waiting',title:'Needs a choice'},
      {id:'second',name:'Grok',provider:'grok',project:'TX',status:'working',title:'Reviewing',session:'second:1'},
    ]},
  };
  if (mock.paired) await page.addInitScript(()=>localStorage.setItem('tx-remote-key','fixture-pair-key'));
  const usedCommands = new Set<string>();
  const json = (route:Route, body:unknown, status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  await page.route(origin+'/**', async route=>{
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const icon = icons.get(name);
      if (icon) return route.fulfill({status:200,body:icon,contentType:'image/png',headers:{'Content-Security-Policy':csp}});
      const body = files.get(name);
      const contentType = name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.webmanifest')?'application/manifest+json':'text/html';
      return route.fulfill({status:body ? 200 : 404,body:body ?? '',contentType,headers:{'Content-Security-Policy':csp}});
    }
    mock.calls.push({path:url.pathname,body:request.method()==='POST'?request.postDataJSON():null,headers:request.headers()});
    if (!['/api/pair','/api/pair-wait'].includes(url.pathname) && request.headers()['x-tx-key'] !== 'fixture-pair-key') return json(route,{error:'Missing page key'},401);
    if (['/api/send','/api/key','/api/stop'].includes(url.pathname)) {
      const once = request.postDataJSON().once;
      if (typeof once !== 'string' || !/^[a-z0-9-]{16,64}$/i.test(once) || usedCommands.has(once)) return json(route,{error:'Invalid or reused command ID'},400);
      usedCommands.add(once);
    }
    switch (url.pathname) {
      case '/api/pair': return json(route,{state:'asked',ticket:'ticket-1'});
      case '/api/pair-wait':
        if (mock.pairWaitError) return json(route,{error:'No connection'},mock.pairWaitError);
        if (mock.approval === 'yes') mock.paired = true;
        return json(route,{state:mock.approval,...(mock.approval==='yes'?{key:'fixture-pair-key'}:{})});
      case '/api/state':
        if (mock.stateError) return json(route,{error:'Server error'},mock.stateError);
        return mock.paired ? json(route,mock.state) : json(route,{error:'Unpaired'},401);
      case '/api/screen': {
        const data = {id:url.searchParams.get('id'),screen:mock.screen,text:mock.text,status:mock.screenStatus};
        if (mock.screenGate) await mock.screenGate;
        return mock.screenError ? json(route,{error:'Screen unavailable'},mock.screenError) : json(route,data);
      }
      case '/api/chat': return mock.chat === undefined ? json(route,{error:'Missing route'},404) : json(route,{id:url.searchParams.get('id'),chat:mock.chat && url.searchParams.get('seen') === mock.chat.rev ? {...mock.chat,messages:[]} : mock.chat});
      case '/api/send':
        if (mock.gate) await mock.gate;
        if (mock.abortSend) return route.abort('connectionfailed');
        return json(route,mock.sendError ? {error:'Send error'} : {state:mock.sendState,why:mock.sendWhy},mock.sendError || 200);
      case '/api/key': return json(route,mock.keyError ? {error:'Screen changed'} : {state:'sent'},mock.keyError || 200);
      case '/api/tasks': return json(route,{tasks:[]});
      case '/api/usage': return json(route,{usage:[]});
      case '/api/stop': return json(route,{state:'stopped'});
      default: return json(route,{error:'Missing route'},404);
    }
  });
  await page.goto(origin);
  return mock;
}
async function open(page:Page, name='Codex') {
  await page.getByRole('button',{name:name === 'Claude' ? 'Needs you' : 'AIs',exact:true}).click();
  const list = name === 'Claude' ? '#needs-list' : '#ais-list';
  await page.locator(list+' button.card').filter({hasText:name}).click();
  await expect(page.locator('#screen')).not.toHaveText('Loading screen…');
}
const calls = (mock:Awaited<ReturnType<typeof boot>>, path='/api/send')=>mock.calls.filter(call=>call.path===path);

for (const width of [360,1440]) {
  test.describe(`${width}px`,()=>{
    test.use({viewport:{width,height:800}});
    test('pairs only after PC approval, using same-origin JSON headers',async({page})=>{
      const mock = await boot(page,{paired:false});
      await page.getByLabel('Pairing code').fill('abcd1234');
      await page.getByLabel('Device name').fill('My phone');
      await page.getByRole('button',{name:'Ask to connect'}).click();
      await expect(page.locator('#pair-wait')).toBeVisible();
      await expect(page.locator('#needs')).toBeHidden();
      const call = calls(mock,'/api/pair')[0];
      expect(call.body).toEqual({code:'ABCD1234',name:'My phone'});
      expect(call.headers['x-tx']).toBe('1');
      expect(call.headers['content-type']).toBe('application/json');
      expect(call.headers.origin).toBe(origin);
      mock.approval='yes';
      await expect(page.locator('#needs')).toBeVisible();
      expect(calls(mock,'/api/pair')).toHaveLength(1);
      expect(call.headers['x-tx-key']).toBeUndefined();
      expect(await page.evaluate(()=>localStorage.getItem('tx-remote-key'))).toBe('fixture-pair-key');
      await page.reload();
      await expect(page.locator('#needs')).toBeVisible();
    });
    test('accepts the displayed pairing code with spaces or hyphens',async({page})=>{
      const mock=await boot(page,{paired:false});
      for (const code of ['abcd 2345','ABCD-2345']) {
        await page.getByLabel('Pairing code').fill(code);
        await page.getByLabel('Device name').fill('Phone');
        await page.getByRole('button',{name:'Ask to connect'}).click();
        await expect(page.locator('#pair-wait')).toBeVisible();
        expect(calls(mock,'/api/pair').at(-1)?.body.code).toBe('ABCD2345');
        await page.getByRole('button',{name:'Use another code'}).click();
      }
      expect(calls(mock,'/api/pair')).toHaveLength(2);
    });
    test('waits for a prompt delivery that takes 45 seconds',async({page})=>{
      await page.clock.install();
      const mock=await boot(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      await open(page);
      await page.locator('#prompt').fill('Wait for the prompt box');
      await page.locator('#send').click();
      await expect.poll(()=>calls(mock).length).toBe(1);
      await page.clock.runFor(45000);
      await expect(page.locator('#uncertain')).toBeHidden();
      await expect(page.locator('#send')).toBeDisabled();
      release();
      await expect(page.locator('#notice')).toHaveText('Sent to the PC.');
      expect(calls(mock)).toHaveLength(1);
    });
    test('marks a write unclear at 50 seconds without resending it',async({page})=>{
      await page.clock.install();
      const mock=await boot(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      await open(page);
      await page.locator('#prompt').fill('One slow request');
      await page.locator('#send').click();
      await expect.poll(()=>calls(mock).length).toBe(1);
      await page.clock.runFor(49000);
      await expect(page.locator('#uncertain')).toBeHidden();
      await page.clock.runFor(1001);
      await expect(page.locator('#uncertain')).toBeVisible();
      expect(calls(mock)).toHaveLength(1);
      release();
    });
    test('screen reads still time out after 10 seconds',async({page})=>{
      await page.clock.install();
      const mock=await boot(page);
      let release!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>release=resolve);
      const failed:string[]=[];
      page.on('requestfailed',request=>failed.push(new URL(request.url()).pathname));
      await page.getByRole('button',{name:'AIs',exact:true}).click();
      await page.locator('button.card').filter({hasText:'Codex'}).click();
      // Needs you also reads the waiting screen, so the open AI is the second read.
      await expect.poll(()=>calls(mock,'/api/screen').length).toBe(2);
      await page.clock.runFor(9000);
      expect(failed).toEqual([]);
      await page.clock.runFor(1001);
      await expect.poll(()=>failed).toContain('/api/screen');
      release();
    });
    test('PC denial returns to pairing without resubmitting',async({page})=>{
      const mock = await boot(page,{paired:false});
      mock.approval='no';
      await page.getByLabel('Pairing code').fill('ABCD1234');
      await page.getByLabel('Device name').fill('Laptop');
      await page.getByRole('button',{name:'Ask to connect'}).click();
      await expect(page.locator('#notice')).toContainText('did not approve');
      await expect(page.locator('#pair-form')).toBeVisible();
      expect(calls(mock,'/api/pair')).toHaveLength(1);
    });
    test('groups projects with waiting AIs first and keeps keyboard focus',async({page})=>{
      await boot(page);
      await expect(page.locator('#needs-list .card')).toContainText('Claude');
      await expect(page.locator('#needs-list .card strong')).toHaveText(['Hello from the PC']);
      await expect(page.locator('#needs-list .need-answers')).toHaveCount(0);
      await page.getByRole('button',{name:'AIs',exact:true}).click();
      await expect(page.locator('#ais-list .card strong')).toHaveText(['Codex','Claude','Grok']);
      await page.locator('#ais-list .card').first().focus();
      await page.waitForTimeout(2200);
      await expect(page.locator('#ais-list .card').first()).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#chat')).toBeVisible();
      await page.getByRole('button',{name:'Back'}).click();
      // Codex was opened from the AIs list, so Back returns there and keeps that card focused.
      await expect(page.locator('#ais-list .card').first()).toBeFocused();
    });
    test('renders terminal text and server names literally under CSP',async({page})=>{
      const errors:string[]=[];
      page.on('console',m=>{if(m.text().includes('Content Security Policy'))errors.push(m.text());});
      const text='<img src=x onerror="window.pwned=1"> <script>bad()</script>';
      const mock=await boot(page,{text});
      mock.state.pc=text;
      mock.state.ais[0].title=text;
      await open(page);
      await expect(page.locator('#screen')).toHaveText(text);
      await expect(page.locator('#place')).toContainText(text);
      expect(await page.locator('img,script:not([src]),[style]').count()).toBe(0);
      expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();
      expect(errors).toEqual([]);
    });
    test('look-only devices cannot send or press keys',async({page})=>{
      const mock=await boot(page,{may:'look',status:'waiting'});
      await open(page);
      await expect(page.locator('#send-form')).toBeHidden();
      await expect(page.locator('#keys')).toBeHidden();
      await expect(page.locator('#look-note')).toBeVisible();
      await page.locator('#send-form').evaluate(form=>form.dispatchEvent(new Event('submit',{cancelable:true})));
      await page.locator('[data-key="1"]').evaluate((button:HTMLButtonElement)=>button.click());
      expect(calls(mock)).toHaveLength(0);
      expect(calls(mock,'/api/key')).toHaveLength(0);
    });
    test('sends once, locks in-flight writes, and explains pasted',async({page})=>{
      const mock=await boot(page);
      await open(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      mock.sendState='pasted';
      await page.locator('#prompt').fill('Do this once');
      await page.locator('#send').click();
      await expect(page.locator('#send')).toBeDisabled();
      await page.locator('#send-form').evaluate(form=>form.dispatchEvent(new Event('submit',{cancelable:true})));
      await expect.poll(()=>calls(mock).length).toBe(1);
      release();
      await expect(page.locator('#notice')).toHaveText('It is in the prompt on the PC, not sent.');
      await expect(page.locator('#prompt')).toHaveValue('');
      expect(calls(mock)[0].body).toEqual({id:'ready',text:'Do this once',once:expect.stringMatching(/^[a-f0-9]{32}$/)});
      expect(calls(mock)[0].headers['x-tx-key']).toBe('fixture-pair-key');
    });
    test('an unclear send never retries and requires checking the screen',async({page})=>{
      const mock=await boot(page);
      mock.abortSend=true;
      await open(page);
      await page.locator('#prompt').fill('Maybe delivered');
      await page.locator('#send').click();
      await expect(page.locator('#uncertain')).toBeVisible();
      await expect(page.locator('#send')).toBeDisabled();
      await page.waitForTimeout(2200);
      expect(calls(mock)).toHaveLength(1);
      await expect(page.locator('#prompt')).toHaveValue('Maybe delivered');
      await page.getByRole('button',{name:'I checked the screen'}).click();
      mock.abortSend=false;
      await expect(page.locator('#send')).toBeEnabled();
      expect(calls(mock)).toHaveLength(1);
    });
    test('answer keys send the displayed screen number, not a newer unseen one',async({page})=>{
      const mock=await boot(page,{status:'waiting'});
      await open(page,'Claude');
      await expect(page.locator('#keys')).toBeVisible();
      await expect(page.locator('#send')).toBeDisabled();
      let releaseScreen!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>releaseScreen=resolve);
      mock.screen=8;
      await page.locator('[data-key="1"]').click();
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(1);
      expect(calls(mock,'/api/key')[0].body).toEqual({id:'ask /?&',key:'1',screen:7,once:expect.stringMatching(/^[a-f0-9]{32}$/)});
      mock.screenGate=null; releaseScreen();
      await expect(page.locator('[data-key="Esc"]')).toBeVisible();
      await page.locator('[data-key="Esc"]').click();
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(2);
      expect(calls(mock,'/api/key').at(-1)?.body.screen).toBe(8);
      expect(calls(mock,'/api/key')[0].body.once).not.toBe(calls(mock,'/api/key')[1].body.once);
    });
    test('a screen read started before an answer cannot enable another key',async({page})=>{
      const mock=await boot(page,{status:'waiting'});
      await open(page);
      let oldReply!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>oldReply=resolve);
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThanOrEqual(2);
      mock.screen=8;
      let newReply!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>newReply=resolve);
      await page.locator('[data-key="1"]').click();
      await expect(page.locator('#keys')).toBeHidden();
      oldReply();
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThanOrEqual(3);
      await expect(page.locator('#keys')).toBeHidden();
      newReply();
      await expect(page.locator('#keys')).toBeVisible();
      await page.locator('[data-key="2"]').click();
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(2);
      expect(calls(mock,'/api/key').at(-1)?.body.screen).toBe(8);
      expect(calls(mock,'/api/key')[0].body.once).not.toBe(calls(mock,'/api/key')[1].body.once);
    });
    test('revoked typing permission removes open controls',async({page})=>{
      const mock=await boot(page,{status:'waiting'});
      await open(page);
      await expect(page.locator('#keys')).toBeVisible();
      mock.state.may='look';
      await expect(page.locator('#keys')).toBeHidden();
      await expect(page.locator('#send-form')).toBeHidden();
      await expect(page.locator('#look-note')).toBeVisible();
    });
    test('screen disconnection disables input and recovers without sending',async({page})=>{
      const mock=await boot(page);
      await open(page);
      mock.screenError=503;
      await expect(page.locator('#notice')).toContainText('Your PC cannot be reached');
      await expect(page.locator('#send')).toBeDisabled();
      mock.screenError=0;
      await expect(page.locator('#retry')).toBeHidden();
      expect(calls(mock)).toHaveLength(0);
    });
    test('checks the byte limit for multibyte prompts',async({page})=>{
      const mock=await boot(page);
      await open(page);
      await page.locator('#prompt').fill('\u754c'.repeat(22000));
      await page.locator('#send').click();
      await expect(page.locator('#notice')).toContainText('too long');
      expect(calls(mock)).toHaveLength(0);
    });
    test('refusal reasons preserve the prompt',async({page})=>{
      const mock=await boot(page);
      mock.sendState='refused'; mock.sendWhy='Someone is typing on the PC.';
      await open(page);
      await page.locator('#prompt').fill('Keep this');
      await page.locator('#send').click();
      await expect(page.locator('#notice')).toHaveText(mock.sendWhy);
      await expect(page.locator('#prompt')).toHaveValue('Keep this');
    });
    test('explains rate limits, switched-off access and revoked pairing',async({page})=>{
      const mock=await boot(page);
      await open(page);
      mock.stateError=429;
      await expect(page.locator('#notice')).toContainText('Too many requests');
      await expect(page.locator('#send')).toBeDisabled();
      const count=mock.calls.length;
      await page.waitForTimeout(1200);
      expect(mock.calls.length).toBe(count);
      mock.stateError=409;
      await page.reload();
      await expect(page.locator('#notice')).toContainText('off or closing');
      mock.stateError=401;
      await page.getByRole('button',{name:'Check connection'}).click();
      await expect(page.locator('#pair')).toBeVisible();
      await expect(page.locator('#notice')).toContainText('not paired');
      await expect(page.locator('#screen')).toBeEmpty();
    });
    test('follows the end until scrolled up and can return to latest',async({page})=>{
      const mock=await boot(page,{text:Array.from({length:180},(_,i)=>'Line '+i).join('\n')});
      await open(page);
      const top=()=>page.locator('#screen').evaluate(el=>el.scrollTop);
      await expect.poll(top).toBeGreaterThan(500);
      await page.locator('#screen').evaluate(el=>{el.scrollTop=40;el.dispatchEvent(new Event('scroll'));});
      mock.text+='\nNew line';
      await expect(page.locator('#screen')).toContainText('New line');
      expect(await top()).toBe(40);
      await page.getByRole('button',{name:'Newest'}).click();
      await expect.poll(top).toBeGreaterThan(500);
    });
    test('shows the conversation as messages, and the screen on request',async({page})=>{
      const mock=await boot(page);
      mock.chat={rev:'1',messages:[{who:'you',text:'Check *this*',count:1},{who:'steps',text:'Bash',count:12},{who:'ai',text:'## Done\n\nAll **good**, see `a.ts`.\n\n| # | Do | See |\n|---|---|---|\n| A | Tap **it** | A `x` list |\n\n1. one\n2. two\n\n```\nnpm test\n```\n[site](https://example.com/a) and https://example.com/b.'},{who:'other',text:'[TX] Message 1 of 6 from Codex: hi'}]};
      await open(page);
      const chat=page.locator('#messages');
      await expect(chat).toBeVisible();await expect(page.locator('#screen')).toBeHidden();
      await expect(chat.locator('.by-you')).toContainText('Check *this*');await expect(chat.locator('.by-you')).toContainText('1 picture');
      await expect(chat.locator('.by-steps')).toHaveText('12 stepsBash');await expect(chat.locator('.by-ai h2')).toHaveText('Done');
      await expect(chat.locator('.by-ai p strong')).toHaveText('good');await expect(chat.locator('td')).toHaveText(['A','Tap it','A x list']);
      await expect(chat.locator('ol li')).toHaveText(['one','two']);await expect(chat.locator('.by-ai>pre')).toHaveText('npm test');
      await expect(chat.locator('a')).toHaveText(['site','https://example.com/b']);await expect(chat.locator('a').first()).toHaveAttribute('rel','noopener noreferrer');
      await expect(chat.locator('.by-other p')).toBeHidden();
      // Bubbles stay inside the chat, and a table row still uses the bubble.
      const wide=(await chat.boundingBox())!.width;expect((await chat.locator('.by-ai').boundingBox())!.width).toBeLessThanOrEqual(wide);expect((await chat.locator('.by-ai tr >> nth=-1').boundingBox())!.width).toBeGreaterThan(40);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
      await page.getByRole('button',{name:'Screen',exact:true}).click();await expect(page.locator('#screen')).toHaveText('Hello from the PC');await expect(chat).toBeHidden();
      await page.getByRole('button',{name:'Chat',exact:true}).click();await expect(chat).toBeVisible();
      mock.chat={rev:'2',messages:[...mock.chat.messages,{who:'ai',text:'More'}]};await expect(chat.locator('.said').last()).toHaveText('More');
      await page.getByRole('button',{name:'Back'}).click();mock.chat=null;await open(page,'Grok');await expect(page.locator('#screen')).toBeVisible();await expect(chat).toBeHidden();await expect(page.locator('#swap')).toBeHidden();
    });
    test('words of an AI never become HTML or a dangerous link',async({page})=>{
      const mock=await boot(page);const bad='<img src=x onerror="window.pwned=1"> [a](javascript:window.pwned=1) [b](data:text/html,x) **<script>window.pwned=1</script>**\n\n| <b>h</b> |\n|---|\n| <img src=x> |';
      mock.chat={rev:'1',messages:[{who:'ai',text:bad},{who:'you',text:bad},{who:'other',text:bad},{who:'<x>',text:'odd'}]};
      await open(page);await expect(page.locator('#messages')).toContainText('<img src=x onerror');
      expect(await page.locator('#messages img,#messages script,#messages a,#messages b').count()).toBe(0);expect(await page.evaluate(()=>(window as any).pwned)).toBeUndefined();
    });
    test('a question shows the end of the screen above its answer keys',async({page})=>{
      const mock=await boot(page,{status:'waiting',text:'First line\n'+'old\n'.repeat(60)+'─'.repeat(40)+' Allow this? '+'─'.repeat(40)+'\n│ Run npm test?        │\n│ 1. Yes               │\n│ 2. No                │\n\n'});
      mock.chat={rev:'1',messages:[{who:'ai',text:'I want to run the tests.'}]};
      await open(page,'Claude');const q=page.locator('#question');await expect(q).toBeVisible();await expect(q).toContainText('Run npm test?\n1. Yes\n2. No');expect(await q.textContent()).not.toContain('│');
      // Nothing is left out, and the end is in view.
      await expect(q).toContainText('First line');await expect(q).toContainText('──────── Allow this? ────────');expect(await q.evaluate(e=>e.scrollHeight-e.clientHeight-e.scrollTop)).toBeLessThan(3);
      await page.locator('#keys').getByRole('button',{name:'Yes',exact:true}).click();await expect.poll(()=>calls(mock,'/api/key').length).toBe(1);expect(calls(mock,'/api/key')[0].body).toMatchObject({key:'1',screen:7});
      mock.screenStatus='ready';await expect(q).toBeHidden();
    });
    test('the conversation stays where the user reads and a failing one leaves the screen',async({page})=>{
      const mock=await boot(page);const many=Array.from({length:30},(_,n)=>({who:'ai',text:`Answer ${n}\n\nwith a second line`}));mock.chat={rev:'1',messages:many};
      await open(page);const chat=page.locator('#messages'),top=()=>chat.evaluate(e=>e.scrollTop);await expect.poll(top).toBeGreaterThan(500);
      await chat.evaluate(e=>{e.scrollTop=30;e.dispatchEvent(new Event('scroll'));});mock.chat={rev:'2',messages:[...many,{who:'ai',text:'Newest'}]};
      await expect(chat).toContainText('Newest');expect(await top()).toBe(30);await page.getByRole('button',{name:'Newest'}).click();await expect.poll(top).toBeGreaterThan(500);
      const long='Start of the long answer. '+'The phone should keep this paragraph readable. '.repeat(40);
      mock.chat={rev:'4',messages:[...many,{who:'ai',text:long}]};
      await expect(chat).toContainText('Start of the long answer.');
      await expect(chat.getByText('Start of the long answer.')).toBeVisible();
      const tall=await chat.evaluate(el=>{const last=el.querySelector('.said:last-child');return !!last&&last.offsetHeight>el.clientHeight;});
      if(tall) await expect.poll(async()=>chat.evaluate(el=>{const last=el.querySelector('.said:last-child');return last?Math.round(last.getBoundingClientRect().top-el.getBoundingClientRect().top):999;})).toBeLessThan(20);
      mock.chat={rev:'5',messages:[{who:'ai'} as any]};await page.waitForTimeout(2300);await expect(chat).toContainText('Start of the long answer.');await expect(page.locator('#notice')).toBeEmpty();
    });
    test('fits the viewport with 44px targets, including a keyboard-height viewport',async({page})=>{
      await boot(page,{status:'waiting'});
      await open(page);
      const overflow=()=>page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
      expect(await overflow()).toBe(false);
      for(const button of await page.getByRole('button').all()) {
        if(!await button.isVisible())continue;
        const box=await button.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.width).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({path:test.info().outputPath('remote-page.png'),fullPage:true});
      await page.setViewportSize({width,height:360});
      await page.locator('#prompt').focus();
      expect(await overflow()).toBe(false);
      await page.locator('#send').scrollIntoViewIfNeeded();
      const box=await page.locator('#send').boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y+box!.height).toBeLessThanOrEqual(360);
    });
    test('reconnecting after off requires a fresh state before typing',async({page})=>{
      const mock=await boot(page);
      await open(page);
      mock.stateError=409;
      await expect(page.locator('#notice')).toContainText('off or closing');
      const count=calls(mock,'/api/screen').length;
      await page.getByRole('button',{name:'Back'}).click();
      await page.getByRole('button',{name:'Needs you',exact:true}).click();
      await page.locator('#needs-list button.card').filter({hasText:'Claude'}).click();
      await expect(page.locator('#retry')).toBeVisible();
      expect(calls(mock,'/api/screen')).toHaveLength(count);
      mock.stateError=0;
      mock.state.may='look';
      await page.locator('#retry').click();
      await expect(page.locator('#look-note')).toBeVisible();
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThan(count);
    });
    test('pairing retry preserves the ticket and does not read unpaired state',async({page})=>{
      const mock=await boot(page,{paired:false});
      mock.pairWaitError=503;
      await page.getByLabel('Pairing code').fill('ABCD1234');
      await page.getByLabel('Device name').fill('Phone');
      await page.getByRole('button',{name:'Ask to connect'}).click();
      await expect(page.locator('#retry')).toBeVisible();
      mock.pairWaitError=0;
      await page.locator('#retry').click();
      await expect(page.locator('#retry')).toBeHidden();
      await expect(page.locator('#pair-wait')).toBeVisible();
      expect(calls(mock,'/api/state')).toHaveLength(1);
      mock.approval='yes';
      await expect(page.locator('#needs')).toBeVisible();
    });
    test('restores answer focus and names additional supported answers',async({page})=>{
      const mock=await boot(page,{status:'waiting'});
      await open(page);
      await page.getByRole('button',{name:'Down arrow'}).focus();
      await page.keyboard.press('Enter');
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(1);
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThanOrEqual(2);
      await expect(page.getByRole('button',{name:'Down arrow'})).toBeEnabled();
      await expect(page.getByRole('button',{name:'Down arrow'})).toBeFocused();
      await page.getByText('More answers',{exact:true}).click();
      await page.locator('[data-key="y"]').click();
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(2);
      expect(calls(mock,'/api/key')[1].body.key).toBe('y');
    });
    test('keeps a late send result with its AI',async({page})=>{
      const mock=await boot(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      mock.sendState='pasted';
      await open(page);
      await page.locator('#prompt').fill('To Codex');
      await page.locator('#send').click();
      await page.getByRole('button',{name:'Back'}).click();
      await open(page,'Claude');
      release();
      await expect(page.locator('#prompt')).not.toHaveAttribute('readonly');
      await expect(page.locator('#notice')).toBeEmpty();
      await page.getByRole('button',{name:'Back'}).click();
      await open(page);
      await expect(page.locator('#notice')).toContainText('not sent');
    });
    test('screen success cannot hide a failed state poll',async({page})=>{
      const mock=await boot(page);
      await open(page);
      await page.locator('#prompt').fill('A draft');
      mock.stateError=503;
      await expect(page.locator('#notice')).toContainText('Your PC cannot be reached');
      const screens=calls(mock,'/api/screen').length;
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThan(screens);
      await expect(page.locator('#notice')).toContainText('Your PC cannot be reached');
      await expect(page.locator('#send')).toBeDisabled();
      await expect(page.locator('#prompt')).toBeEditable();
    });
    test('revocation and a removed AI give keyboard focus a useful home',async({page})=>{
      const mock=await boot(page);
      await open(page);
      mock.state.ais=mock.state.ais.filter(ai=>ai.id!=='ready');
      await expect(page.locator('#ais-title')).toBeFocused();
      await open(page,'Claude');
      mock.paired=false;
      await expect(page.locator('#pair-title')).toBeFocused();
      expect(await page.evaluate(()=>localStorage.getItem('tx-remote-key'))).toBeNull();
    });
    test('a late confirmed send clears its draft even after remote access stops',async({page})=>{
      const mock=await boot(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      await open(page);
      await page.locator('#prompt').fill('Delivered once');
      await page.locator('#send').click();
      mock.stateError=409;
      await expect(page.locator('#notice')).toContainText('off or closing');
      release();
      await expect(page.locator('#prompt')).toHaveValue('');
      mock.stateError=0;
      await page.locator('#retry').click();
      await expect(page.locator('#notice')).toHaveText('Sent to the PC.');
      await expect(page.locator('#send')).toBeDisabled();
      expect(calls(mock)).toHaveLength(1);
    });
    test('an unclear send replaces the previous successful result after navigation',async({page})=>{
      const mock=await boot(page);
      await open(page);
      await page.locator('#prompt').fill('First');
      await page.locator('#send').click();
      await expect(page.locator('#notice')).toHaveText('Sent to the PC.');
      mock.abortSend=true;
      await page.locator('#prompt').fill('Second');
      await page.locator('#send').click();
      await expect(page.locator('#uncertain')).toBeVisible();
      await page.getByRole('button',{name:'Back'}).click();
      await open(page);
      await expect(page.locator('#uncertain')).toBeVisible();
      await expect(page.locator('#notice')).not.toContainText('Sent to the PC.');
      expect(calls(mock)).toHaveLength(2);
    });
    test('late 400 errors stay with the AI that received the request',async({page})=>{
      const mock=await boot(page);
      let release!:()=>void;
      mock.gate=new Promise<void>(resolve=>release=resolve);
      mock.sendError=400;
      await open(page);
      await page.locator('#prompt').fill('To Codex');
      await page.locator('#send').click();
      await page.getByRole('button',{name:'Back'}).click();
      await open(page,'Claude');
      release();
      await expect(page.locator('#prompt')).not.toHaveAttribute('readonly');
      await expect(page.locator('#notice')).toBeEmpty();
      await page.getByRole('button',{name:'Back'}).click();
      await open(page);
      await expect(page.locator('#notice')).toHaveText('Send error');
    });
    test('a large draft does not block answer keys and pasted notices survive reconnect',async({page})=>{
      const mock=await boot(page);
      await open(page);
      await page.locator('#prompt').fill('Long draft '.repeat(3500));
      mock.screenStatus='waiting';
      await expect(page.locator('#keys')).toBeVisible();
      await page.locator('[data-key="1"]').click();
      await expect.poll(()=>calls(mock,'/api/key').length).toBe(1);
      mock.screenStatus='ready';
      mock.sendState='pasted';
      await page.locator('#prompt').fill('Paste this');
      await page.locator('#send').click();
      await expect(page.locator('#notice')).toContainText('not sent');
      mock.screenError=503;
      await expect(page.locator('#notice')).toContainText('Your PC cannot be reached');
      mock.screenError=0;
      await expect(page.locator('#notice')).toContainText('not sent');
    });
    test('checking an unclear send requires a screen read after that send finishes',async({page})=>{
      const mock=await boot(page);
      let finishSend!:()=>void;
      mock.gate=new Promise<void>(resolve=>finishSend=resolve);
      mock.abortSend=true;
      await open(page);
      await page.locator('#prompt').fill('Maybe delivered');
      await page.locator('#send').click();
      await page.getByRole('button',{name:'Back'}).click();
      let oldScreen!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>oldScreen=resolve);
      await page.getByRole('button',{name:'AIs',exact:true}).click();
      await page.locator('button.card').filter({hasText:'Codex'}).click();
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThanOrEqual(2);
      let freshScreen!:()=>void;
      mock.screenGate=new Promise<void>(resolve=>freshScreen=resolve);
      finishSend();
      await expect(page.locator('#uncertain')).toBeVisible();
      await expect(page.locator('#checked')).toBeDisabled();
      oldScreen();
      await expect.poll(()=>calls(mock,'/api/screen').length).toBeGreaterThanOrEqual(3);
      await expect(page.locator('#checked')).toBeDisabled();
      freshScreen();
      await expect(page.locator('#checked')).toBeEnabled();
      expect(calls(mock)).toHaveLength(1);
    });
    test('polls only while visible and resumes on return',async({page})=>{
      const mock=await boot(page);
      await open(page);
      await page.evaluate(()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'));});
      await page.waitForTimeout(300);
      const count=mock.calls.length;
      await page.waitForTimeout(2200);
      expect(mock.calls.length).toBe(count);
      await page.evaluate(()=>{Object.defineProperty(document,'hidden',{value:false,configurable:true});document.dispatchEvent(new Event('visibilitychange'));});
      await expect.poll(()=>mock.calls.length).toBeGreaterThan(count);
    });
  });
}

test('the page has the same marks as TX',()=>{
  const inTx=/const marks:Record<string,string\[\]>=(\{.*?\});/s.exec(readFileSync(resolve(import.meta.dirname,'../src/ai-icons.ts'),'utf8'))![1];
  expect(files.get('marks.js')).toContain(inTx);
});

test('on 360 the Screen button stays beside Stop',async({page})=>{
  await page.setViewportSize({width:360,height:740});
  const mock=await boot(page,{status:'working',text:'Reviewing'});
  mock.state.ais=[{id:'grok',name:'Grok',provider:'grok',project:'TX',status:'working',title:'Reviewing',session:'grok:1'}];
  mock.chat={rev:'1',messages:[{who:'ai',text:'Working'}]};
  await open(page,'Grok');
  const stop=await page.locator('#stop').boundingBox();
  const screen=await page.locator('#swap').boundingBox();
  expect(stop&&screen).toBeTruthy();
  expect(Math.abs(stop!.y-screen!.y)).toBeLessThan(4);
  expect(screen!.x).toBeGreaterThan(stop!.x);
});

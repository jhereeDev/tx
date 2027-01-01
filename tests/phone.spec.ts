import {expect, test, type Page} from '@playwright/test';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

// A server of its own: the port of TX_TEST_PORT belongs to the window's preview.
const basePort = (Number(process.env.TX_TEST_PORT) || 1434) + 200;
let port = basePort;
let origin = `http://127.0.0.1:${port}`;
const folder = resolve(import.meta.dirname, '../src-tauri/remote');
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const shots = resolve(import.meta.dirname, '../test-results/phone-shots');

type Mock = {
  paired: boolean;
  delay: number;
  drop: boolean;
  hostile: boolean;
  calls: string[];
  stop?: {at?: number};
};

function files(): Map<string, {body: Buffer; type: string}> {
  const map = new Map<string, {body: Buffer; type: string}>();
  const add = (name: string, type: string) => map.set('/' + name, {body: readFileSync(resolve(folder, name)), type});
  map.set('/', {body: readFileSync(resolve(folder, 'index.html')), type: 'text/html; charset=utf-8'});
  add('app.js', 'text/javascript; charset=utf-8');
  add('link.js', 'text/javascript; charset=utf-8');
  add('marks.js', 'text/javascript; charset=utf-8');
  add('app.css', 'text/css; charset=utf-8');
  add('sw.js', 'text/javascript; charset=utf-8');
  add('manifest.webmanifest', 'application/manifest+json');
  add('icon.png', 'image/png');
  add('icon-192.png', 'image/png');
  add('icon-512.png', 'image/png');
  return map;
}

function start(mock: Mock, usePort = basePort) {
  port = usePort;
  origin = `http://127.0.0.1:${port}`;
  const served = files();
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || '/', origin);
    if (!url.pathname.startsWith('/api/')) {
      const file = served.get(url.pathname);
      res.writeHead(file ? 200 : 404, {'content-type': file?.type || 'text/plain', 'content-security-policy': csp, 'cache-control': 'no-store'});
      res.end(file?.body || '');
      return;
    }
    mock.calls.push(url.pathname);
    if (mock.delay) await new Promise(resolve => setTimeout(resolve, mock.delay));
    if (mock.drop) { req.destroy(); return; }
    const json = (status: number, body: unknown) => {
      res.writeHead(status, {'content-type': 'application/json', 'content-security-policy': csp});
      res.end(JSON.stringify(body));
    };
    if (url.pathname !== '/api/pair' && url.pathname !== '/api/pair-wait' && req.headers['x-tx-key'] !== 'fixture-pair-key') return json(401, {error: 'unpaired'});
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    if (url.pathname === '/api/pair') return json(200, {state: 'asked', ticket: 'ticket-1'});
    if (url.pathname === '/api/pair-wait') return json(200, {state: 'yes', key: 'fixture-pair-key'});
    const hostile = '<img src=x onerror=alert(1)><script>alert(1)</script>';
    if (url.pathname === '/api/state') return json(200, {
      pc: 'My PC', workspace: 'Personal', may: 'type', rev: 1, at: 1700000000,
      ais: [
        {id: 'ask', name: mock.hostile ? hostile : 'Claude', provider: 'claude', project: 'TX', status: 'waiting', title: mock.hostile ? hostile : 'Needs a choice', session: 'ask:1'},
        {id: 'work', name: 'Grok', provider: 'grok', project: 'TX', status: 'working', title: 'Reviewing', session: 'work:1'},
      ],
    });
    if (url.pathname === '/api/screen') {
      const id = url.searchParams.get('id');
      return json(200, {id, screen: 3, text: mock.hostile ? hostile : 'Proceed?', status: id === 'work' ? 'working' : 'waiting'});
    }
    if (url.pathname === '/api/chat') return json(200, {id: url.searchParams.get('id'), chat: {rev: 'r1', messages: [{who: 'ai', text: mock.hostile ? hostile : 'Please choose.'}, {who: 'you', text: 'Yes, continue.'}]}});
    if (url.pathname === '/api/tasks') return json(200, {tasks: [{title: 'Show a greeting', state: 'Doing'}]});
    if (url.pathname === '/api/usage') return json(200, {usage: [{name: 'Claude', used: 40, reset: 12}, {name: 'Grok', used: null, reset: null}]});
    if (url.pathname === '/api/send' || url.pathname === '/api/key') return json(200, {state: 'sent'});
    if (url.pathname === '/api/stop') { mock.stop = body; return json(200, {state: 'stopped'}); }
    return json(404, {error: 'missing'});
  });
  return new Promise<ReturnType<typeof createServer>>(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function open(page: Page, mock: Mock) {
  await page.addInitScript(() => localStorage.setItem('tx-remote-key', 'fixture-pair-key'));
  await page.goto(origin + '/');
  await expect(page.getByRole('heading', {name: 'Needs you'})).toBeVisible();
  return mock;
}

for (const size of [{width: 360, height: 740}, {width: 412, height: 915}]) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({viewport: size});
    test('needs you comes first, then chat, tasks and usage', async ({page}, info) => {
      const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
      const server = await start(mock, basePort + 10 + info.parallelIndex);
      try {
        await open(page, mock);
        await expect(page.locator('#needs-list')).toContainText('Claude');
        await expect(page.locator('#needs-list')).toContainText('Proceed?');
        await expect(page.locator('#needs')).not.toContainText('Answer this on your PC');
        await expect(page.locator('#needs')).not.toContainText('broken');
        await expect(page.locator('#seen')).toBeHidden();
        await expect(page.locator('#permission')).toBeHidden();
        await page.screenshot({path: resolve(shots, `${size.width}-needs.png`), fullPage: true});
        await page.getByRole('button', {name: 'AIs'}).click();
        await expect(page.locator('#ais-list')).toContainText('Grok');
        await expect(page.locator('#ais-list')).toContainText('Reviewing');
        await page.locator('#ais-list button').filter({hasText: 'Claude'}).click();
        await expect(page.locator('#messages')).toContainText('Please choose.');
        await expect(page.locator('#prompt')).toBeVisible();
        await page.screenshot({path: resolve(shots, `${size.width}-chat.png`), fullPage: true});
        await expect(page.locator('#keys')).toBeVisible();
        await page.getByRole('button', {name: 'Back'}).click();
        await page.getByRole('button', {name: 'AIs'}).click();
        await page.locator('#ais-list button.card').filter({hasText: 'Grok'}).click();
        await page.getByRole('button', {name: 'Stop'}).click();
        await expect(page.locator('#notice')).toHaveText('Stopped.');
        await page.getByRole('button', {name: 'Back'}).click();
        await page.getByRole('button', {name: 'Tasks'}).click();
        for (const name of ['Waiting', 'Doing', 'Needs you', 'Done']) await expect(page.locator('#task-groups')).toContainText(name);
        await expect(page.locator('#task-groups')).toContainText('Show a greeting');
        await page.getByRole('button', {name: 'Usage'}).click();
        await expect(page.locator('#usage-list')).toContainText('Claude');
        await expect(page.locator('#usage-list')).toContainText('unknown');
        expect(mock.calls).toContain('/api/tasks');
        expect(mock.calls).toContain('/api/usage');
        expect(mock.calls).toContain('/api/stop');
        expect(mock.stop?.at).toBe(1700000000);
      } finally { server.close(); }
    });
  });
}

test('text at 200 percent still shows Needs you and the message box', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
  const server = await start(mock, basePort + 10 + info.parallelIndex);
  try {
    await page.setViewportSize({width: 360, height: 740});
    await open(page, mock);
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    await expect(page.getByRole('heading', {name: 'Needs you'})).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.locator('#needs-list button').first().click();
    await expect(page.locator('#prompt')).toBeVisible();
    await page.locator('#prompt').scrollIntoViewIfNeeded();
    await page.screenshot({path: resolve(shots, '360-text-200.png'), fullPage: true});
  } finally { server.close(); }
});


test('text at 200 percent still shows Screen beside Stop', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
  const server = await start(mock, basePort + 20 + info.parallelIndex);
  try {
    await page.setViewportSize({width: 360, height: 740});
    await open(page, mock);
    await page.getByRole('button', {name: 'AIs'}).click();
    await page.locator('#ais-list button.card').filter({hasText: 'Grok'}).click();
    await page.getByRole('button', {name: 'Stop'}).waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
    const screen = page.getByRole('button', {name: 'Screen', exact: true});
    await expect(screen).toBeVisible();
    await expect(screen).toHaveText('Screen');
    const box = await screen.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    const clip = await screen.evaluate(el => el.scrollWidth - el.clientWidth);
    expect(clip).toBeLessThanOrEqual(1);
    await page.screenshot({path: resolve(shots, '360-text-200-stop.png')});
  } finally { server.close(); }
});

test('a slow PC still arrives, and a lost PC says so with the last seen time', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 1500, drop: false, hostile: false, calls: []};
  const server = await start(mock, basePort + 10 + info.parallelIndex);
  try {
    await page.setViewportSize({width: 412, height: 915});
    await page.addInitScript(() => localStorage.setItem('tx-remote-key', 'fixture-pair-key'));
    await page.goto(origin + '/');
    await expect(page.locator('#needs-list')).toContainText('Claude', {timeout: 8000});
    await expect(page.locator('#seen')).toBeHidden();
    mock.drop = true;
    await page.getByRole('button', {name: 'Check connection'}).click({timeout: 1000}).catch(() => {});
    await expect(page.locator('#notice')).toHaveText('Your PC cannot be reached. Is it awake?', {timeout: 8000});
    await expect(page.locator('#seen')).toContainText('Last seen');
    await page.screenshot({path: resolve(shots, '412-lost.png'), fullPage: true});
  } finally { server.close(); }
});

test('a hostile answer stays text', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: true, calls: []};
  const server = await start(mock, basePort + 10 + info.parallelIndex);
  try {
    await page.setViewportSize({width: 360, height: 740});
    await open(page, mock);
    await expect(page.locator('#needs-list')).toContainText('<img src=x onerror=alert(1)>');
    expect(await page.locator('#needs-list img').count()).toBe(0);
    expect(await page.locator('#needs-list script').count()).toBe(0);
    await page.locator('#needs-list button').first().click();
    await expect(page.locator('#messages')).toContainText('<script>alert(1)</script>');
    expect(await page.locator('#messages script').count()).toBe(0);
    expect(await page.locator('#messages img').count()).toBe(0);
    await page.screenshot({path: resolve(shots, '360-hostile.png'), fullPage: true});
  } finally { server.close(); }
});

test('an update of TX reaches a phone that has the old pages, and they open without the PC', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
  let html = '';
  const plain = readFileSync(resolve(folder, 'index.html'), 'utf8');
  const server = await start(mock, basePort + 40 + info.parallelIndex);
  const own = origin;
  const handler = server.listeners('request')[0] as (req: IncomingMessage, res: ServerResponse) => void;
  server.removeAllListeners('request');
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (html && req.url === '/') { res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp}); res.end(html); return; }
    handler(req, res);
  });
  try {
    await page.goto(own);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    html = plain.replace('<title>TX</title>', '<title>TX new</title>');
    await page.reload();
    await expect(page).toHaveTitle('TX new');
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await page.reload();
    await expect(page).toHaveTitle('TX new');
  } finally { server.close(); }
});

test('the service worker stores app files and no conversation', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
  const server = await start(mock, basePort + 10 + info.parallelIndex);
  try {
    await open(page, mock);
    await page.waitForFunction(() => navigator.serviceWorker?.controller || navigator.serviceWorker?.ready);
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls: string[] = [];
      for (const key of keys) {
        const cache = await caches.open(key);
        for (const request of await cache.keys()) urls.push(new URL(request.url).pathname);
      }
      return {keys, urls, storage: {...localStorage}};
    });
    expect(cached.urls.some(path => path.startsWith('/api/'))).toBe(false);
    expect(cached.urls).toContain('/app.js');
    expect(JSON.stringify(cached.storage)).not.toContain('Please choose');
    expect(JSON.stringify(cached.storage)).not.toContain('Needs a choice');
    const source = readFileSync(resolve(folder, 'sw.js'), 'utf8');
    expect(source).toContain('An AI needs you');
    expect(source).toContain('An AI is done');
    expect(source).toContain("kind === 'needs'");
    const html = readFileSync(resolve(folder, 'index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*src=)/);
    const app = readFileSync(resolve(folder, 'app.js'), 'utf8') + readFileSync(resolve(folder, 'link.js'), 'utf8');
    expect(app).not.toMatch(/MediaRecorder|getUserMedia|webkitSpeechRecognition/);
    expect(readFileSync(resolve(folder, 'link.js'), 'utf8')).toContain('/api/state');
    expect(readFileSync(resolve(folder, 'app.js'), 'utf8')).not.toContain('fetch(');
  } finally { server.close(); }
});

test('a phone clock five minutes off still sends the time the PC gave', async ({page}, info) => {
  const mock: Mock = {paired: true, delay: 0, drop: false, hostile: false, calls: []};
  const server = await start(mock, basePort + 10 + info.parallelIndex);
  try {
    await page.setViewportSize({width: 360, height: 740});
    await open(page, mock);
    await page.evaluate(() => {
      const real = Date.now;
      Date.now = () => real() + 5 * 60 * 1000;
    });
    await page.getByRole('button', {name: 'AIs'}).click();
    await page.locator('#ais-list button.card').filter({hasText: 'Grok'}).click();
    await page.getByRole('button', {name: 'Stop'}).click();
    await expect(page.locator('#notice')).toHaveText('Stopped.');
    expect(mock.stop?.at).toBe(1700000000);
  } finally { server.close(); }
});

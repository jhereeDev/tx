/* Origin-scoped pairing key; no external assets, HTML insertion or write retries. */
'use strict';
const $ = id => document.getElementById(id);
const keyStorage = 'tx-remote-key';
let pageKey = '';
try { pageKey = localStorage.getItem(keyStorage) || ''; } catch { /* Pair for this visit if storage is unavailable. */ }
let state = null;
let selected = null;
let shown = null;
let ticket = null;
let epoch = 0;
let screenGeneration = 0;
let busy = false;
let connected = false;
let stateHealthy = false;
let pendingFocus = null;
let paused = false;
let follow = true;
let nextState = 0;
let nextScreen = 0;
let nextPair = 0;
let cooldown = 0;
let readingState = false;
let readingScreen = false;
let readingPair = false;
let connectionNotice = false;
let listSignature = '';
const drafts = new Map();
const actionNotices = new Map();
const uncertain = new Set();
// The conversation of the open AI: undefined until asked, null when the PC cannot read it. Then its screen is shown.
let chat;
let chatRev = '';
let nextChat = 0;
let readingChat = false;
let rawScreen = false;
let drawn = [];
const labels = {starting:'Starting', working:'Working', waiting:'Needs you', ready:'Ready', unknown:'Unknown', exited:'Closed'};

function notice(text, connection = false) {
  $('notice').textContent = text;
  connectionNotice = connection;
}
function actionNotice(id, text, show = true) {
  actionNotices.set(id, text);
  if (show && selected === id && !connectionNotice) notice(text);
}
function focusHome() {
  if (!$('detail').hidden) {
    if (!$('send-form').hidden && !$('prompt').disabled) $('prompt').focus();
    else pane().focus();
  } else if (!$('list').hidden) $('list-title').focus();
  else $('pair-title').focus();
}
function recovered() {
  connected = true;
  const retryFocused = document.activeElement === $('retry');
  $('retry').hidden = true;
  if (retryFocused) queueMicrotask(focusHome);
  if (connectionNotice && Date.now() >= cooldown) notice(actionNotices.get(selected) || '');
}
function view(name) {
  for (const id of ['pair', 'list', 'detail']) $(id).hidden = id !== name;
  document.body.dataset.view = name;
}
const chatting = () => !!chat && !rawScreen;
const pane = () => $(chatting() ? 'chat' : 'screen');
/** Rules drawn over the whole width of a PC would fill many lines of a phone. */
const narrow = text => text.replace(/[─━═╌┄▔▁_-]{12,}/g, '────────');
/** The screen as readable text, all of it: its keys answer exactly this screen, so nothing of the question may be missing. */
function question(text) {
  const lines = narrow(text).split('\n').map(line => line.replace(/^\s*[│┃]\s?/, '').replace(/\s*[│┃]?\s*$/, ''));
  while (lines.length && !lines.at(-1)) lines.pop();
  const kept = [];
  for (const line of lines) if (line || kept.at(-1)) kept.push(line);
  while (kept.length && /^─*$/.test(kept[0])) kept.shift();
  return kept.join('\n').trimEnd();
}
function toEnd() { const p = pane(); p.scrollTop = p.scrollHeight; }
function panes() {
  const asks = shown && shown.id === selected && shown.status === 'waiting';
  const was = pane() === $('chat') ? $('chat').hidden : $('screen').hidden;
  $('chat').hidden = !chatting();
  $('screen').hidden = chatting();
  $('screen').classList.toggle('wrap', !chat);
  $('swap').hidden = !chat;
  $('swap').textContent = rawScreen ? 'Chat' : 'Screen';
  $('question').hidden = !(asks && chatting());
  const words = asks && chatting() ? question(shown.text) : '';
  if ($('question').textContent !== words) { $('question').textContent = words; $('question').scrollTop = $('question').scrollHeight; }
  if (was || follow) toEnd();
}
function controls() {
  const canType = state?.may === 'type';
  const keyFocused = $('keys').contains(document.activeElement);
  const promptFocused = $('send-form').contains(document.activeElement);
  const live = shown && shown.id === selected;
  const locked = busy || !connected || !stateHealthy || paused || !live || uncertain.has(selected) || Date.now() < cooldown;
  $('send-form').hidden = !canType;
  $('look-note').hidden = canType;
  $('keys').hidden = !canType || !live || shown.status !== 'waiting';
  $('send').disabled = locked || shown?.status === 'waiting' || shown?.status === 'exited' || !$('prompt').value.trim();
  $('prompt').disabled = !canType;
  $('prompt').readOnly = busy || uncertain.has(selected);
  for (const button of $('keys').querySelectorAll('button')) button.disabled = locked;
  $('ai-state').dataset.status = (live && shown.status) || state?.ais.find(ai=>ai.id === selected)?.status || '';
  panes();
  $('uncertain').hidden = !uncertain.has(selected);
  $('checked').disabled = !connected || !live || busy;
  if ((!canType && promptFocused) || ($('keys').hidden && keyFocused && !busy && !pendingFocus)) queueMicrotask(focusHome);
}
function unpair() {
  pageKey = '';
  try { localStorage.removeItem(keyStorage); } catch { /* Already cleared in memory. */ }
  epoch++;
  state = null;
  selected = null;
  shown = null;
  ticket = null;
  connected = false;
  stateHealthy = false;
  pendingFocus = null;
  paused = true;
  listSignature = '';
  $('projects').replaceChildren();
  $('screen').textContent = '';
  forgetChat();
  $('prompt').value = '';
  $('place').textContent = "Your PC's AIs";
  $('permission').textContent = '';
  $('retry').hidden = true;
  $('pair-form').hidden = false;
  $('pair-wait').hidden = true;
  view('pair');
  controls();
  $('pair-title').focus();
}
class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
async function api(path, body) {
  const controller = new AbortController();
  const writing = path === '/api/send' || path === '/api/key';
  const timeout = setTimeout(() => controller.abort(), writing ? 50000 : 10000);
  try {
    const headers = body === undefined ? {} : {'Content-Type':'application/json', 'X-TX':'1'};
    if (!['/api/pair', '/api/pair-wait'].includes(path) && pageKey) headers['X-TX-Key'] = pageKey;
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers,
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    });
    if (!response.ok) {
      let message = '';
      try { message = (await response.json()).error; } catch { /* Status still gives a useful error. */ }
      throw new ApiError(response.status, typeof message === 'string' ? message : '');
    }
    return await response.json();
  } finally { clearTimeout(timeout); }
}
function failure(error, writing = false) {
  if (error.status === 401) {
    const before = !!pageKey;
    unpair();
    notice(before ? 'This device is not paired any more. Get a new code on the PC.' : 'Click “Add a device” in TX on the PC, then enter its code here.', true);
  } else if (error.status === 409) {
    epoch++; // Discard reads already in flight when remote access switched off.
    ticket = null;
    connected = false;
    paused = true;
    notice('TX remote access is off or closing. Check the PC, then check the connection here.', true);
    $('retry').hidden = false;
  } else if (error.status === 429) {
    cooldown = Date.now() + 10000;
    notice('Too many requests. Wait a moment before trying again.', true);
  } else if (error.status && error.status < 500) {
    notice(error.message || 'TX refused this request. Check the PC.', true);
  } else {
    connected = false;
    notice(writing ? writing + ': the result is unclear. Check its AI screen before trying again.' : 'No connection to the PC. Check that TX and Tailscale are running.', true);
    $('retry').hidden = false;
  }
  controls();
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}
function renderList() {
  const signature = JSON.stringify(state.ais);
  if (signature === listSignature) return; // Preserve keyboard focus during polling.
  listSignature = signature;
  const focused = document.activeElement?.dataset.ai;
  const groups = new Map();
  for (const ai of state.ais) {
    const project = ai.project || state.workspace || 'This project';
    if (!groups.has(project)) groups.set(project, []);
    groups.get(project).push(ai);
  }
  const sorted = [...groups].sort((a,b) => Number(b[1].some(ai=>ai.status==='waiting')) - Number(a[1].some(ai=>ai.status==='waiting')));
  const fragment = document.createDocumentFragment();
  for (const [project, ais] of sorted) {
    fragment.append(node('h2', project));
    const group = node('div', '', 'project-list');
    for (const ai of ais.sort((a,b)=>Number(b.status==='waiting')-Number(a.status==='waiting'))) {
      const button = node('button', '', 'ai');
      button.type = 'button';
      button.dataset.ai = ai.id;
      button.dataset.waiting = String(ai.status === 'waiting');
      const description = node('div', '');
      description.append(node('strong', ai.name), node('small', ai.title || ai.provider || ''));
      const status = node('span', labels[ai.status] || 'Unknown', 'state');
      status.dataset.status = ai.status;
      button.append(mark(ai), description, status);
      button.addEventListener('click', ()=>openAI(ai.id));
      group.append(button);
    }
    fragment.append(group);
  }
  if (!state.ais.length) fragment.append(node('p', 'No AIs are open on this PC. Open one in TX.'));
  $('projects').replaceChildren(fragment);
  if (focused) [...$('projects').querySelectorAll('button')].find(b=>b.dataset.ai === focused)?.focus();
}
function renderState() {
  $('place').textContent = [state.pc, state.workspace].filter(Boolean).join(' · ');
  $('permission').textContent = state.may === 'type' ? 'May type' : 'Look only';
  renderList();
  if (selected && !state.ais.some(ai=>ai.id === selected)) {
    back();
    notice('That AI is no longer open. Choose another AI.');
  }
  if (selected) {
    const ai = state.ais.find(ai=>ai.id === selected);
    $('ai-title').textContent = ai.name;
    if ($('ai-mark').dataset.of !== ai.id) { $('ai-mark').dataset.of = ai.id; $('ai-mark').replaceChildren(mark(ai)); }
    $('ai-state').textContent = labels[shown?.status || ai.status] || 'Unknown';
  }
  view(selected ? 'detail' : 'list');
  controls();
}
async function readState() {
  if (readingState) return;
  readingState = true;
  const generation = epoch;
  nextState = Date.now() + 2000;
  try {
    const result = await api('/api/state');
    if (generation !== epoch) return;
    if (!Array.isArray(result.ais) || !['look','type'].includes(result.may)) throw new Error('Invalid state');
    state = result;
    stateHealthy = true;
    paused = false;
    recovered();
    renderState();
  } catch (error) { if (generation === epoch) { stateHealthy = false; failure(error); } }
  finally { readingState = false; }
}
function mark(ai) {
  const box = node('span', '', 'mark');
  box.dataset.provider = ai.provider;
  box.setAttribute('aria-hidden', 'true');
  const paths = Object.hasOwn(marks, ai.provider) ? marks[ai.provider] : null;
  if (!paths) { box.textContent = (ai.name || '?').slice(0, 1).toUpperCase(); return box; }
  const space = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(space, 'svg');
  for (const [k, v] of Object.entries({viewBox:'0 0 24 24', width:'20', height:'20', fill:'currentColor', 'fill-rule':'evenodd'})) svg.setAttribute(k, v);
  for (const d of paths) { const path = document.createElementNS(space, 'path'); path.setAttribute('d', d); path.setAttribute('clip-rule', 'evenodd'); svg.append(path); }
  box.append(svg);
  return box;
}
/** The box grows with the text, up to its largest height in the styles. */
function grow() { const p = $('prompt'); p.rows = Math.min(6, Math.max(1, p.value.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 34)), 0))); }
function forgetChat() { chat = undefined; chatRev = ''; nextChat = 0; rawScreen = false; drawn = []; $('chat').replaceChildren(); }

/* Markdown as elements, never as HTML: an AI may repeat words of any page. */
function inline(parent, text) {
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+(?:\*(?!\*)[^*\n]+)*)\*\*|\[([^\]\n]+)\]\(([^()\s]+)\)|(https?:\/\/[^\s<>()"'`*]+)/g;
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    parent.append(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) parent.append(node('code', m[1]));
    else if (m[2] !== undefined) { const b = node('strong', ''); inline(b, m[2]); parent.append(b); }
    else {
      let target = m[4] ?? m[5];
      const end = m[5] ? /[.,;:!?]+$/.exec(target)?.[0] ?? '' : '';
      target = target.slice(0, target.length - end.length);
      if (/^https?:\/\//i.test(target)) { const a = node('a', m[3] ?? target); a.href = target; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = target; parent.append(a, end); }
      else parent.append(m[3]);
    }
  }
  parent.append(text.slice(at));
}
const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replaceAll('\\|', '|'));
function words(text) {
  const box = document.createDocumentFragment();
  const lines = text.split('\n');
  let list = null;
  let part = [];
  const flush = () => { if (part.length) { const p = node('p', ''); part.forEach((line, n) => { if (n) p.append(document.createElement('br')); inline(p, line); }); box.append(p); part = []; } };
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      flush(); list = null;
      const code = [];
      while (++n < lines.length && !lines[n].trim().startsWith(fence[1])) code.push(lines[n]);
      const pre = node('pre', ''); pre.append(node('code', code.join('\n'))); pre.tabIndex = 0; box.append(pre);
      continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[n + 1] ?? '') && lines[n + 1].includes('-')) {
      flush(); list = null;
      const heads = cells(line);
      const table = node('table', ''), top = node('tr', ''), head = node('thead', ''), body = node('tbody', '');
      for (const h of heads) { const th = node('th', ''); inline(th, h); top.append(th); }
      head.append(top); n++;
      while (lines[n + 1]?.includes('|')) {
        const row = node('tr', '');
        cells(lines[++n]).slice(0, heads.length).forEach((c, i) => { const td = node('td', ''); td.dataset.head = heads[i].replace(/[*`]/g, ''); inline(td, c); row.append(td); });
        body.append(row);
      }
      table.append(head, body); box.append(table);
      continue;
    }
    const title = /^(#{1,6})\s+(.*)$/.exec(line);
    if (title) { flush(); list = null; const h = node(title[1].length < 3 ? 'h2' : 'h3', ''); inline(h, title[2]); box.append(h); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); list = null; box.append(document.createElement('hr')); continue; }
    const item = /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const kind = /\d/.test(item[2]) ? 'ol' : 'ul';
      if (!list || (list.localName !== kind && !item[1])) { list = node(kind, ''); if (kind === 'ol') list.start = parseInt(item[2], 10); box.append(list); }
      const li = node('li', ''); if (item[1].length > 1) li.className = 'deep'; inline(li, item[3]); list.append(li);
      continue;
    }
    if (!line.trim()) { flush(); if (!/^\s*([-*+]|\d{1,4}[.)])\s/.test(lines[n + 1] ?? '') && !/^\s{2,}\S/.test(lines[n + 1] ?? '')) list = null; continue; }
    if (list && /^\s{2,}/.test(line)) { const li = list.lastElementChild; li.append(document.createElement('br')); inline(li, line.trim()); continue; }
    list = null;
    part.push(line.replace(/^>\s?/, ''));
  }
  flush();
  return box;
}
function bubble(m) {
  const box = node('div', '', 'said by-' + (['you', 'ai', 'other', 'steps'].includes(m.who) ? m.who : 'ai'));
  const many = Number.isSafeInteger(m.count) ? m.count : 0;
  if (m.who === 'steps') { box.append(node('span', many === 1 ? '1 step' : many + ' steps'), node('small', m.text || '')); return box; }
  if (m.who === 'other') { const more = node('details', ''); more.append(node('summary', 'Message from another AI'), node('p', m.text.replace(/^\[TX\]\s*/, ''))); box.append(more); return box; }
  if (many) box.append(node('small', many === 1 ? '1 picture' : many + ' pictures'));
  if (m.who === 'you') { if (m.text) box.append(node('p', m.text)); } else box.append(words(m.text));
  return box;
}
function drawChat() {
  const next = chat.map(m => JSON.stringify(m));
  let same = 0;
  while (same < drawn.length && same < next.length && drawn[same] === next[same]) same++;
  const box = $('chat');
  while (box.children.length > same) box.lastElementChild.remove(); // What stays keeps its selection and open parts.
  for (const m of chat.slice(same)) box.append(bubble(m));
  if (!chat.length) box.append(node('p', 'Nothing said yet.', 'empty'));
  drawn = chat.length ? next : ['empty'];
}
/** Never in the way: when it fails, the screen is still there and says what is wrong. */
async function readChat() {
  if (readingChat || !selected || !state || paused || chat === null || Date.now() < cooldown) return;
  readingChat = true;
  const id = selected;
  const generation = epoch;
  nextChat = Date.now() + 2000;
  try {
    const result = await api('/api/chat?id=' + encodeURIComponent(id) + '&seen=' + encodeURIComponent(chatRev));
    if (id !== selected || generation !== epoch) return;
    const got = result.chat;
    if (!got) { chat = null; }
    else if (got.rev !== chatRev || !chat) {
      if (!Array.isArray(got.messages) || got.messages.some(m => typeof m?.text !== 'string')) throw new Error('Invalid chat');
      chat = got.messages; chatRev = got.rev; drawChat();
    }
    controls();
  } catch (error) { if (id === selected && error.status === 404) { chat = null; controls(); } }
  finally { readingChat = false; if (id !== selected) nextChat = 0; }
}
async function readScreen() {
  if (readingScreen || !selected || !state || paused || Date.now() < cooldown) return;
  readingScreen = true;
  const id = selected;
  const generation = epoch;
  const screenVersion = screenGeneration;
  nextScreen = Date.now() + 1000;
  try {
    const result = await api('/api/screen?id=' + encodeURIComponent(id));
    if (id !== selected || generation !== epoch || screenVersion !== screenGeneration) return;
    if (result.id !== id || !Number.isSafeInteger(result.screen) || typeof result.text !== 'string') throw new Error('Invalid screen');
    shown = result;
    const screen = $('screen');
    const words = chat ? result.text : narrow(result.text);
    if (screen.textContent !== words) screen.textContent = words;
    $('ai-state').textContent = labels[result.status] || 'Unknown';
    if (stateHealthy && !paused) recovered();
    controls();
    if (pendingFocus && pendingFocus.id === selected && !busy) {
      const target = pendingFocus.element;
      if (document.activeElement === document.body || document.activeElement === target) {
        if (!target.disabled && !target.closest('[hidden]')) target.focus();
        else if (!$('send-form').hidden) $('prompt').focus();
        else pane().focus();
      }
      pendingFocus = null;
    }
  } catch (error) {
    if (id === selected && generation === epoch && screenVersion === screenGeneration) { shown = null; failure(error); }
  } finally { readingScreen = false; }
}
function openAI(id) {
  pendingFocus = null;
  if (!connectionNotice) notice(actionNotices.get(id) || '');
  screenGeneration++;
  if (selected) drafts.set(selected, $('prompt').value);
  selected = id;
  shown = null;
  follow = true;
  forgetChat();
  $('screen').textContent = 'Loading screen…';
  $('prompt').value = drafts.get(id) || '';
  $('latest').hidden = true;
  nextScreen = 0;
  grow();
  renderState();
  $('ai-title').focus();
  void readScreen();
  void readChat();
}
function back() {
  pendingFocus = null;
  if (!connectionNotice) notice('');
  screenGeneration++;
  if (selected) drafts.set(selected, $('prompt').value);
  const previous = selected;
  selected = null;
  shown = null;
  view('list');
  const button = [...$('projects').querySelectorAll('button')].find(b=>b.dataset.ai === previous);
  (button || $('list-title')).focus();
}
async function write(kind, key) {
  controls();
  if (busy || !selected || !shown || !connected || !stateHealthy || paused || state?.may !== 'type' || uncertain.has(selected) || Date.now() < cooldown) return;
  if (kind === 'key' && shown.status !== 'waiting') return;
  const id = selected;
  const generation = epoch;
  const name = state.ais.find(ai=>ai.id === id)?.name || 'This AI';
  const text = $('prompt').value;
  if (kind === 'send' && (!text.trim() || ['waiting','exited'].includes(shown.status))) return;
  let once;
  try { once = [...crypto.getRandomValues(new Uint8Array(16))].map(byte=>byte.toString(16).padStart(2,'0')).join(''); }
  catch { notice('This browser cannot safely send commands. Try a newer browser.'); return; }
  const body = kind === 'key' ? {id, key, screen:shown.screen, once} : {id, text, once};
  if ((kind === 'send' && new TextEncoder().encode(text).length > 32768) || new TextEncoder().encode(JSON.stringify(body)).length > 64000) { notice('This prompt is too long. Shorten it before sending.'); return; }
  pendingFocus = {id, element:document.activeElement};
  busy = true;
  screenGeneration++; // A read started before this write cannot authorize the next key.
  controls();
  actionNotices.delete(id);
  if (!connectionNotice) notice('');
  try {
    const result = await api('/api/' + kind, body);
    if (!['sent','pasted','refused'].includes(result.state) || (kind === 'key' && result.state === 'pasted')) throw new Error('Unknown result');
    if (result.state === 'sent' || result.state === 'pasted') {
      if (kind === 'send') {
        drafts.delete(id);
        if (selected === id) { $('prompt').value = ''; grow(); follow = true; nextChat = 0; }
      }
      actionNotice(id, result.state === 'pasted' ? 'It is in the prompt on the PC, not sent.' : 'Sent to the PC.', generation === epoch);
    } else { actionNotice(id, result.why || 'TX refused this request. Check the AI screen.', generation === epoch); }
  } catch (error) {
    if (!error.status || error.status >= 500) uncertain.add(id);
    if (error.status >= 400 && error.status < 500 && ![401,409,429].includes(error.status)) {
      actionNotice(id, error.message || 'TX refused this request. Check its AI screen.', generation === epoch);
    } else if (generation === epoch) failure(error, name);
  } finally {
    busy = false;
    // Require a new screen before another key, even if the previous answer was refused.
    if (selected === id) { screenGeneration++; shown = null; }
    nextScreen = 0;
    controls();
  }
}
$('send-form').addEventListener('submit', event=>{event.preventDefault(); void write('send');});
$('prompt').addEventListener('input', ()=>{grow(); controls();});
for (const button of $('keys').querySelectorAll('button')) button.addEventListener('click', ()=>void write('key', button.dataset.key));
$('back').addEventListener('click', back);
$('checked').addEventListener('click', ()=>{ if (connected && shown && !busy) { uncertain.delete(selected); actionNotices.delete(selected); notice(''); controls(); focusHome(); } });
for (const id of ['chat', 'screen']) $(id).addEventListener('scroll', ()=>{
  const p = $(id);
  if (p !== pane()) return;
  follow = p.scrollHeight - p.clientHeight - p.scrollTop < 24;
  $('latest').hidden = follow;
});
$('latest').addEventListener('click', ()=>{follow = true; toEnd(); $('latest').hidden = true; pane().focus();});
$('swap').addEventListener('click', ()=>{rawScreen = !rawScreen; follow = true; $('latest').hidden = true; if (shown) $('screen').textContent = shown.text; controls(); toEnd();});
$('retry').addEventListener('click', ()=>{
  if (Date.now() < cooldown) return;
  if (ticket) { void waitPair(); return; }
  nextState = 0; nextScreen = 0; void readState();
});
$('pair-cancel').addEventListener('click', ()=>{unpair(); notice('Get a new pairing code on the PC.'); $('code').focus();});
$('pair-form').addEventListener('submit', async event=>{
  event.preventDefault();
  if (busy || Date.now() < cooldown) return;
  const code = $('code').value.replace(/[\s-]/g, '').toUpperCase();
  const name = $('device').value.trim();
  if (code.length !== 8 || !name) { notice('Enter the eight-character code and a device name.'); return; }
  busy = true;
  const button = $('pair-form').querySelector('button');
  button.disabled = true;
  notice('');
  try {
    const result = await api('/api/pair', {code, name});
    if (result.state !== 'asked' || typeof result.ticket !== 'string') throw new Error('Invalid pairing result');
    ticket = result.ticket;
    $('code').value = '';
    $('pair-form').hidden = true;
    $('pair-wait').hidden = false;
    $('pair-cancel').focus();
    nextPair = 0;
  } catch (error) {
    failure(error);
    if (!error.status || error.status >= 500) notice('The pairing result is unclear. Check the PC and get a new code before trying again.');
  } finally { busy = false; button.disabled = false; }
});
async function waitPair() {
  if (readingPair || !ticket) return;
  readingPair = true;
  const current = ticket;
  nextPair = Date.now() + 2000;
  try {
    const result = await api('/api/pair-wait', {ticket:current});
    if (ticket !== current) return;
    if (result.state === 'yes') {
      if (typeof result.key !== 'string' || !result.key) throw new Error('Missing pairing key');
      pageKey = result.key;
      let saved = true;
      try { localStorage.setItem(keyStorage, pageKey); } catch { saved = false; }
      ticket = null;
      paused = false;
      notice(saved ? 'Connected.' : 'Connected for this visit. Your browser cannot save the pairing; pair again after reloading.');
      await readState();
      if (state) $('list-title').focus();
    } else if (result.state === 'no') {
      unpair();
      notice('The PC did not approve this device. Get a new code to try again.');
      $('code').focus();
    } else if (result.state === 'asked') {
      $('retry').hidden = true;
      if (connectionNotice) notice('');
    } else { throw new Error('Invalid pairing result'); }
  } catch (error) { if (current === ticket) failure(error); }
  finally { readingPair = false; }
}
setInterval(()=>{
  if (document.hidden || Date.now() < cooldown) return;
  const now = Date.now();
  if (ticket) { if (now >= nextPair) void waitPair(); return; }
  if (paused) return;
  if (now >= nextState) void readState();
  if (state && selected && now >= nextScreen && !busy) void readScreen();
  if (state && selected && now >= nextChat) void readChat();
  controls();
}, 250);
document.addEventListener('visibilitychange', ()=>{if (!document.hidden) {nextState = 0; nextScreen = 0; nextPair = 0;}});
// iPhones lay their keyboard over the page. Only then the page takes the height that is left.
if (window.visualViewport) {
  const fit = () => {
    const v = window.visualViewport;
    if (innerHeight - v.height > 80 && v.scale === 1) { document.body.style.height = v.height + 'px'; scrollTo(0, 0); }
    else document.body.removeAttribute('style');
    if (selected && follow) toEnd();
  };
  window.visualViewport.addEventListener('resize', fit);
}
// An iPhone keeps the pairing of a Home Screen app apart from Safari, so it is better to know this before pairing.
$('home-hint').hidden = !/iPhone|iPad/.test(navigator.userAgent) || navigator.standalone === true;
notice('Connecting to the PC…', true);
void readState();

/* Phone app. Every PC call goes through Link. Text is set as text. */
'use strict';
const $ = id => document.getElementById(id);
const labels = {starting:'Starting', working:'Working', waiting:'Needs you', ready:'Ready', unknown:'Unknown', exited:'Stopped'};
const pages = ['pair', 'needs', 'ais', 'chat', 'tasks', 'usage', 'details'];
let state = null;
let pcAt = 0;
let page = 'pair';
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
let chat;
let chatRev = '';
let nextChat = 0;
let readingChat = false;
let rawScreen = false;
let drawn = [];
let tasks = [];
let usage = [];
let seenStatus = new Map();
let cameFrom = 'needs';
const waitedAt = new Map();
const waitingScreens = new Map();

function notice(text, connection = false) {
  $('notice').textContent = text || '';
  connectionNotice = connection;
}
function actionNotice(id, text, show = true) {
  actionNotices.set(id, text);
  if (show && selected === id && !connectionNotice) notice(text);
}
function showSeen() {
  const at = Link.lastSeen();
  const lost = !connected && !!at;
  $('link-dot').dataset.on = connected ? 'yes' : 'no';
  $('seen').hidden = !lost;
  if (lost) $('seen').textContent = 'Last seen ' + new Date(at).toLocaleString([], {hour:'2-digit', minute:'2-digit', day:'numeric', month:'short'});
}
function mark(provider) {
  const paths = (typeof marks === 'object' && marks[provider]) || [];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mark');
  for (const d of paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
function choices(text) {
  const found = [];
  for (const line of question(text || '').split('\n')) {
    const match = /^\s*(?:❯\s*)?([1-9])[.)]\s+(\S.*)$/.exec(line);
    if (match) found.push({key: match[1], word: match[2].trim()});
  }
  return found;
}
function askedText(text) {
  const known = new Set(choices(text).map(item => item.key));
  return question(text).split('\n').filter(line => {
    const match = /^\s*(?:❯\s*)?([1-9])[.)]\s+/.exec(line);
    return !(match && known.has(match[1]));
  }).join('\n').trim();
}
function waited(id) {
  const at = waitedAt.get(id);
  if (!at) return 'Waiting';
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'Waiting just now';
  if (minutes === 1) return 'Waiting 1 min';
  return 'Waiting ' + minutes + ' min';
}
function focusHome() {
  if (page === 'chat') {
    if (!$('send-form').hidden && !$('prompt').disabled) $('prompt').focus();
    else pane().focus();
  } else if (page === 'needs') $('needs-title').focus();
  else if (page === 'ais') $('ais-title').focus();
  else $('pair-title').focus();
}
function recovered() {
  connected = true;
  const retryFocused = document.activeElement === $('retry');
  $('retry').hidden = true;
  if (retryFocused) queueMicrotask(focusHome);
  if (connectionNotice && Date.now() >= cooldown) notice(actionNotices.get(selected) || '');
}
function show(name) {
  page = name;
  for (const id of pages) $(id).hidden = id !== name;
  $('nav').hidden = name === 'pair' || name === 'chat' || name === 'details';
  for (const button of $('nav').querySelectorAll('button')) {
    if (button.dataset.page === name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  document.body.dataset.page = name;
}
const chatting = () => !!chat && !rawScreen;
const pane = () => $(chatting() ? 'messages' : 'screen');
const narrow = text => text.replace(/[─━═╌┄▔▁_-]{12,}/g, '────────');
function question(text) {
  const lines = narrow(text).split('\n').map(line => line.replace(/^\s*[│┃]\s?/, '').replace(/\s*[│┃]?\s*$/, ''));
  while (lines.length && !lines.at(-1)) lines.pop();
  const kept = [];
  for (const line of lines) if (line || kept.at(-1)) kept.push(line);
  while (kept.length && /^─*$/.test(kept[0])) kept.shift();
  return kept.join('\n').trimEnd();
}
function toEnd() { const p = pane(); p.scrollTop = p.scrollHeight; }
function toNewest() {
  const p = pane();
  if (p === $('messages')) {
    const last = p.querySelector('.said:last-child');
    if (last && last.offsetHeight > p.clientHeight) {
      p.scrollTop += last.getBoundingClientRect().top - p.getBoundingClientRect().top;
      return;
    }
  }
  toEnd();
}
function atNewest() {
  const p = pane();
  const atEnd = p.scrollHeight - p.clientHeight - p.scrollTop < 24;
  if (p !== $('messages')) return atEnd;
  const last = p.querySelector('.said:last-child');
  if (last && last.offsetHeight > p.clientHeight) {
    const gap = last.getBoundingClientRect().top - p.getBoundingClientRect().top;
    return gap >= -4 && gap <= 16;
  }
  return atEnd;
}
function panes() {
  const asks = shown && shown.id === selected && shown.status === 'waiting';
  const was = pane() === $('messages') ? $('messages').hidden : $('screen').hidden;
  $('messages').hidden = !chatting();
  $('screen').hidden = chatting();
  $('screen').classList.toggle('wrap', !chat);
  $('swap').hidden = !chat;
  $('swap').textContent = rawScreen ? 'Chat' : 'Screen';
  $('question').hidden = !(asks && chatting());
  const words = asks && chatting() ? question(shown.text) : '';
  if ($('question').textContent !== words) { $('question').textContent = words; $('question').scrollTop = $('question').scrollHeight; }
  if (was || follow) toNewest();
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
  $('quick').hidden = true;
  $('send').disabled = locked || shown?.status === 'waiting' || shown?.status === 'exited' || !$('prompt').value.trim();
  $('prompt').disabled = !canType;
  $('prompt').readOnly = busy || uncertain.has(selected);
  for (const button of $('keys').querySelectorAll('button')) button.disabled = locked;
  for (const button of $('quick').querySelectorAll('button')) button.disabled = locked;
  const working = live && (shown.status === 'working' || shown.status === 'starting');
  $('stop').hidden = !canType || !working;
  $('stop').disabled = !canType || busy || !selected || !working;
  const known = live && shown.status === 'waiting' ? choices(shown.text) : [];
  for (const button of $('keys').querySelectorAll('button')) {
    const choice = known.find(item => item.key === button.dataset.key);
    if (choice) button.textContent = choice.word;
    else if (/^[1-9]$/.test(button.dataset.key || '')) button.textContent = button.dataset.key;
    if (/^[1-9]$/.test(button.dataset.key || '')) button.hidden = known.length > 0 && !choice;
  }
  $('quick').hidden = true;
  $('chat-state').dataset.status = (live && shown.status) || state?.ais.find(ai => ai.id === selected)?.status || '';
  panes();
  $('uncertain').hidden = !uncertain.has(selected);
  $('checked').disabled = !connected || !live || busy;
  if ((!canType && promptFocused) || ($('keys').hidden && keyFocused && !busy && !pendingFocus)) queueMicrotask(focusHome);
}
function unpair() {
  Link.clearKey();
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
  $('needs-list').replaceChildren();
  $('ais-list').replaceChildren();
  $('screen').textContent = '';
  forgetChat();
  $('prompt').value = '';
  $('place').textContent = 'Your PC';
  $('permission').textContent = '';
  $('retry').hidden = true;
  $('pair-form').hidden = false;
  $('pair-wait').hidden = true;
  show('pair');
  controls();
  $('pair-title').focus();
}
function failure(error, writing = false) {
  if (error.status === 401) {
    const before = Link.hasKey();
    unpair();
    notice(before ? 'This device is not paired any more. Get a new code on the PC.' : 'Click “Add a device” in TX on the PC, then enter its code here.', true);
  } else if (error.status === 409) {
    epoch++;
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
    notice(writing ? writing + ': the result is unclear. Check its AI screen before trying again.' : 'Your PC cannot be reached. Is it awake?', true);
    $('retry').hidden = false;
    showSeen();
  }
  controls();
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function card(ai, waitingCard) {
  const button = node('button', '', waitingCard ? 'card' : 'card plain');
  button.type = 'button';
  button.dataset.ai = ai.id;
  button.dataset.waiting = String(ai.status === 'waiting');
  const words = node('span', '');
  const screen = waitingScreens.get(ai.id);
  const asked = screen ? askedText(screen.text) : '';
  if (waitingCard) {
    words.append(node('strong', asked || ai.title || labels[ai.status] || 'Unknown'));
    const meta = node('span', '', 'need-meta');
    meta.append(mark(ai.provider), document.createTextNode(' ' + (ai.name || 'AI') + ' · ' + waited(ai.id)));
    button.append(words, meta);
  } else {
    words.append(node('strong', ai.name || 'AI'));
    words.append(node('span', (ai.title || labels[ai.status] || 'Unknown') + ' · ' + (labels[ai.status] || 'Unknown')));
    button.append(mark(ai.provider), words);
  }
  button.addEventListener('click', () => openAI(ai.id));
  if (!waitingCard) return button;
  const box = node('div', '', 'need');
  box.append(button);
  const known = screen ? choices(screen.text) : [];
  if (known.length && state?.may === 'type') {
    const answers = node('div', '', 'need-answers');
    for (const choice of known) {
      const answer = node('button', choice.word);
      answer.type = 'button';
      answer.addEventListener('click', () => { void answerFromCard(ai.id, choice.key, screen.screen); });
      answers.append(answer);
    }
    box.append(answers);
  }
  return box;
}
function renderList() {
  const signature = JSON.stringify([state.ais, tasks, usage, [...waitingScreens.entries()], [...waitedAt.entries()].map(([id, at]) => [id, Math.floor((Date.now() - at) / 60000)])]);
  if (signature === listSignature) return;
  listSignature = signature;
  const focused = document.activeElement?.dataset.ai;
  const needs = $('needs-list');
  needs.replaceChildren();
  const waiting = state.ais.filter(ai => ai.status === 'waiting');
  if (!waiting.length) needs.append(node('p', 'Nothing needs you right now.'));
  for (const ai of waiting) needs.append(card(ai, true));
  const count = $('needs-count');
  count.hidden = waiting.length === 0;
  count.textContent = String(waiting.length);
  const ais = $('ais-list');
  ais.replaceChildren();
  if (!state.ais.length) ais.append(node('p', 'No AIs are open on this PC.'));
  for (const ai of state.ais) ais.append(card(ai, false));
  renderTasks();
  renderUsage();
  if (focused) [...document.querySelectorAll('button.card')].find(b => b.dataset.ai === focused)?.focus();
}
function renderTasks() {
  const box = $('task-groups');
  box.replaceChildren();
  for (const name of ['Waiting', 'Doing', 'Needs you', 'Done']) {
    const group = node('section', '', 'group');
    group.append(node('h2', name));
    const rows = tasks.filter(task => task.state === name);
    if (!rows.length) group.append(node('p', 'None.'));
    for (const task of rows) group.append(node('p', task.title));
    box.append(group);
  }
}
function renderUsage() {
  const box = $('usage-list');
  box.replaceChildren();
  if (!usage.length) { box.append(node('p', 'No usage numbers yet.')); return; }
  for (const row of usage) {
    const used = row.used == null ? 'unknown' : row.used + '% used';
    const reset = row.reset == null ? 'reset unknown' : 'resets in ' + row.reset + ' min';
    box.append(node('p', row.name + ' · ' + used + ' · ' + reset));
  }
}
function renderState() {
  $('place').textContent = state.pc || 'Your PC';
  $('link-dot').dataset.on = connected ? 'yes' : 'no';
  $('permission').hidden = state.may === 'type';
  $('permission').textContent = state.may === 'type' ? '' : 'Look only';
  $('details-pc').textContent = [state.pc, state.workspace].filter(Boolean).join(' · ') || 'Your PC';
  $('details-may').textContent = state.may === 'type' ? 'This phone may type.' : 'This phone may only look.';
  const seenAt = Link.lastSeen();
  $('details-seen').hidden = connected || !seenAt;
  $('details-seen').textContent = !connected && seenAt ? 'Last seen ' + new Date(seenAt).toLocaleString([], {hour:'2-digit', minute:'2-digit', day:'numeric', month:'short'}) : '';
  renderList();
  if (selected && !state.ais.some(ai => ai.id === selected)) {
    back();
    notice('That AI is no longer open. Choose another AI.');
  }
  if (selected) {
    const ai = state.ais.find(ai => ai.id === selected);
    $('chat-title').textContent = ai.name;
    $('chat-state').textContent = labels[shown?.status || ai.status] || 'Unknown';
  }
  if (page === 'pair' || page === 'needs' || page === 'ais' || page === 'tasks' || page === 'usage') {
    if (!selected && (page === 'pair')) show('needs');
  }
  if (selected) show('chat');
  else if (page === 'pair') show('needs');
  controls();
}
function rememberStatus() {
  if (!state) return;
  for (const ai of state.ais) {
    const before = seenStatus.get(ai.id);
    if (before && before !== ai.status) {
      if (ai.status === 'waiting') tell('needs');
      if (ai.status === 'ready' && before === 'working') tell('done');
    }
    seenStatus.set(ai.id, ai.status);
    if (ai.status === 'waiting' && !waitedAt.has(ai.id)) waitedAt.set(ai.id, Date.now());
    if (ai.status !== 'waiting') { waitedAt.delete(ai.id); waitingScreens.delete(ai.id); }
  }
}
function tell(kind) {
  if (!navigator.serviceWorker?.controller) return;
  navigator.serviceWorker.controller.postMessage({kind});
}
async function readExtras() {
  try {
    const got = await Link.tasks();
    if (Array.isArray(got.tasks)) tasks = got.tasks.filter(task => task && typeof task.title === 'string' && ['Waiting', 'Doing', 'Needs you', 'Done'].includes(task.state)).map(task => ({title: task.title, state: task.state}));
  } catch { /* Tasks stay as last shown. */ }
  try {
    const got = await Link.usage();
    if (Array.isArray(got.usage)) usage = got.usage.filter(row => row && typeof row.name === 'string').map(row => ({name: row.name, used: row.used == null ? null : row.used, reset: row.reset == null ? null : row.reset}));
  } catch { /* Usage stays as last shown. */ }
}
async function readState() {
  if (readingState) return;
  readingState = true;
  const generation = epoch;
  nextState = Date.now() + 2000;
  try {
    const result = await Link.state();
    if (generation !== epoch) return;
    if (!Array.isArray(result.ais) || !['look', 'type'].includes(result.may)) throw new Error('Invalid state');
    state = result;
    pcAt = Number.isSafeInteger(result.at) && result.at > 0 ? result.at : 0;
    rememberStatus();
    await readExtras();
    await readWaiting();
    if (generation !== epoch) return;
    stateHealthy = true;
    paused = false;
    recovered();
    showSeen();
    renderState();
  } catch (error) { if (generation === epoch) { stateHealthy = false; failure(error); } }
  finally { readingState = false; }
}
function grow() {
  const p = $('prompt');
  const lines = Math.min(5, Math.max(1, p.value.split('\n').length, Math.ceil(p.value.length / 36)));
  p.rows = lines;
}
async function readWaiting() {
  if (!state) return;
  const generation = epoch;
  for (const ai of state.ais.filter(item => item.status === 'waiting')) {
    try {
      const result = await Link.screen(ai.id);
      if (generation !== epoch) return;
      if (result.id === ai.id && Number.isSafeInteger(result.screen) && typeof result.text === 'string') waitingScreens.set(ai.id, result);
    } catch { /* The card still shows the title. */ }
  }
  if (generation === epoch && state) { listSignature = ''; renderList(); }
}
async function answerFromCard(id, key, screen) {
  openAI(id);
  for (let n = 0; n < 40 && (!shown || shown.id !== id); n++) await new Promise(resolve => setTimeout(resolve, 50));
  if (shown && shown.id === id && shown.screen === screen) await write('key', key);
  else notice('The screen changed. Look again.');
}
function forgetChat() { chat = undefined; chatRev = ''; nextChat = 0; rawScreen = false; drawn = []; $('messages').replaceChildren(); }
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
  const box = $('messages');
  while (box.children.length > same) box.lastElementChild.remove();
  for (const m of chat.slice(same)) box.append(bubble(m));
  if (!chat.length) box.append(node('p', 'Nothing said yet.', 'empty'));
  drawn = chat.length ? next : ['empty'];
}
async function readChat() {
  if (readingChat || !selected || !state || paused || chat === null || Date.now() < cooldown) return;
  readingChat = true;
  const id = selected;
  const generation = epoch;
  nextChat = Date.now() + 2000;
  try {
    const result = await Link.chat(id, chatRev);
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
    const result = await Link.screen(id);
    if (id !== selected || generation !== epoch || screenVersion !== screenGeneration) return;
    if (result.id !== id || !Number.isSafeInteger(result.screen) || typeof result.text !== 'string') throw new Error('Invalid screen');
    shown = result;
    const screen = $('screen');
    const text = chat ? result.text : narrow(result.text);
    if (screen.textContent !== text) screen.textContent = text;
    $('chat-state').textContent = labels[result.status] || 'Unknown';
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
  if (page === 'ais' || page === 'needs') cameFrom = page;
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
  show('chat');
  renderState();
  $('chat-title').focus();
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
  const home = cameFrom === 'ais' ? 'ais' : 'needs';
  show(home);
  const list = home === 'ais' ? 'ais-list' : 'needs-list';
  const button = [...$(list).querySelectorAll('button.card')].find(b => b.dataset.ai === previous);
  (button || $(home === 'ais' ? 'ais-title' : 'needs-title')).focus();
}
function once() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function write(kind, key) {
  controls();
  if (busy || !selected || !shown || !connected || !stateHealthy || paused || state?.may !== 'type' || uncertain.has(selected) || Date.now() < cooldown) return;
  if (kind === 'key' && shown.status !== 'waiting') return;
  const id = selected;
  const generation = epoch;
  const name = state.ais.find(ai => ai.id === id)?.name || 'This AI';
  const text = $('prompt').value;
  if (kind === 'send' && (!text.trim() || ['waiting', 'exited'].includes(shown.status))) return;
  let token;
  try { token = once(); }
  catch { notice('This browser cannot safely send commands. Try a newer browser.'); return; }
  const body = kind === 'key' ? {id, key, screen: shown.screen, once: token} : {id, text, once: token};
  if ((kind === 'send' && new TextEncoder().encode(text).length > 32768) || new TextEncoder().encode(JSON.stringify(body)).length > 64000) { notice('This prompt is too long. Shorten it before sending.'); return; }
  pendingFocus = {id, element: document.activeElement};
  busy = true;
  screenGeneration++;
  controls();
  actionNotices.delete(id);
  if (!connectionNotice) notice('');
  try {
    const result = kind === 'key' ? await Link.key(id, key, shown.screen, token) : await Link.send(id, text, token);
    if (!['sent', 'pasted', 'refused'].includes(result.state) || (kind === 'key' && result.state === 'pasted')) throw new Error('Unknown result');
    if (result.state === 'sent' || result.state === 'pasted') {
      if (kind === 'send') {
        drafts.delete(id);
        if (selected === id) { $('prompt').value = ''; grow(); follow = true; nextChat = 0; }
      }
      actionNotice(id, result.state === 'pasted' ? 'It is in the prompt on the PC, not sent.' : 'Sent to the PC.', generation === epoch);
    } else actionNotice(id, result.why || 'TX refused this request. Check the AI screen.', generation === epoch);
  } catch (error) {
    if (!error.status || error.status >= 500) uncertain.add(id);
    if (error.status >= 400 && error.status < 500 && ![401, 409, 429].includes(error.status)) {
      actionNotice(id, error.message || 'TX refused this request. Check its AI screen.', generation === epoch);
    } else if (generation === epoch) failure(error, name);
  } finally {
    busy = false;
    if (selected === id) { screenGeneration++; shown = null; }
    nextScreen = 0;
    controls();
  }
}
async function stopAI() {
  if (!selected || busy || state?.may !== 'type') return;
  const ai = state.ais.find(item => item.id === selected);
  if (!ai || typeof ai.session !== 'string' || !ai.session) { notice('This AI has no session to stop.'); return; }
  busy = true;
  controls();
  try {
    if (!pcAt) notice('Look again.');
    else {
      const result = await Link.stop(selected, once(), ai.session, pcAt);
      notice(result.state === 'stopped' ? 'Stopped.' : (result.why || 'The PC did not stop that AI.'));
    }
  } catch (error) { failure(error, ai.name); }
  busy = false;
  controls();
}
$('send-form').addEventListener('submit', event => { event.preventDefault(); void write('send'); });
$('prompt').addEventListener('input', () => { grow(); controls(); });
for (const button of $('keys').querySelectorAll('button')) button.addEventListener('click', () => void write('key', button.dataset.key));
for (const button of $('quick').querySelectorAll('button')) button.addEventListener('click', () => void write('key', button.dataset.answer));
$('back').addEventListener('click', back);
$('place').addEventListener('click', () => { if (!state) return; selected = null; show('details'); $('details-title').focus(); });
$('details-back').addEventListener('click', () => { show('needs'); if (state) renderState(); $('needs-title').focus(); });
$('stop').addEventListener('click', () => { void stopAI(); });
$('checked').addEventListener('click', () => { if (connected && shown && !busy) { uncertain.delete(selected); actionNotices.delete(selected); notice(''); controls(); focusHome(); } });
for (const id of ['messages', 'screen']) $(id).addEventListener('scroll', () => {
  const p = $(id);
  if (p !== pane()) return;
  follow = atNewest();
  $('latest').hidden = follow;
});
$('latest').addEventListener('click', () => { follow = true; toNewest(); $('latest').hidden = true; pane().focus(); });
$('swap').addEventListener('click', () => { rawScreen = !rawScreen; follow = true; $('latest').hidden = true; if (shown) $('screen').textContent = shown.text; controls(); toNewest(); });
$('retry').addEventListener('click', () => {
  if (Date.now() < cooldown) return;
  if (ticket) { void waitPair(); return; }
  nextState = 0; nextScreen = 0; void readState();
});
$('pair-cancel').addEventListener('click', () => { ticket = null; $('pair-form').hidden = false; $('pair-wait').hidden = true; notice('Get a new pairing code on the PC.'); });
$('pair-form').addEventListener('submit', async event => {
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
    const result = await Link.pair(code, name);
    if (result.state !== 'asked' || typeof result.ticket !== 'string') throw new Error('Invalid pairing result');
    ticket = result.ticket;
    $('code').value = '';
    $('pair-form').hidden = true;
    $('pair-wait').hidden = false;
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
    const result = await Link.pairWait(current);
    if (ticket !== current) return;
    if (result.state === 'yes') {
      if (typeof result.key !== 'string' || !result.key) throw new Error('Missing pairing key');
      Link.saveKey(result.key);
      ticket = null;
      paused = false;
      notice('Connected.');
      await readState();
      if (state) $('needs-title').focus();
    } else if (result.state === 'no') {
      ticket = null;
      $('pair-form').hidden = false;
      $('pair-wait').hidden = true;
      notice('The PC did not approve this device. Get a new code to try again.');
    } else if (result.state === 'asked') {
      $('retry').hidden = true;
      if (connectionNotice) notice('');
    } else throw new Error('Invalid pairing result');
  } catch (error) { if (current === ticket) failure(error); }
  finally { readingPair = false; }
}
for (const button of $('nav').querySelectorAll('button')) button.addEventListener('click', () => { selected = null; notice(''); show(button.dataset.page); if (state) renderState(); });
$('notify').addEventListener('click', async () => {
  if (!('Notification' in window)) { notice('This phone cannot show notices.'); return; }
  const permission = await Notification.requestPermission();
  notice(permission === 'granted' ? 'Notices will say only that an AI needs you, or that an AI is done.' : 'Notices stay off.');
});
setInterval(() => {
  if (document.hidden || Date.now() < cooldown) return;
  const now = Date.now();
  if (ticket) { if (now >= nextPair) void waitPair(); return; }
  if (paused) return;
  if (Link.hasKey() && now >= nextState) void readState();
  if (state && selected && now >= nextScreen && !busy) void readScreen();
  if (state && selected && now >= nextChat) void readChat();
  controls();
}, 250);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { nextState = 0; nextScreen = 0; nextPair = 0; } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
Link.loadKey();
showSeen();
if (Link.hasKey()) { show('needs'); notice('Connecting to the PC…', true); }
else { show('pair'); notice(''); }
void readState();

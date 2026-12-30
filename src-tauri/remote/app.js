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
    else $('screen').focus();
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
      description.append(node('strong', ai.name), node('small', [ai.provider, ai.title].filter(Boolean).join(' · ')));
      button.append(description, node('span', labels[ai.status] || 'Unknown', 'state'));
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
    if (screen.textContent !== result.text) screen.textContent = result.text;
    if (follow) screen.scrollTop = screen.scrollHeight;
    $('ai-state').textContent = labels[result.status] || 'Unknown';
    if (stateHealthy && !paused) recovered();
    controls();
    if (pendingFocus && pendingFocus.id === selected && !busy) {
      const target = pendingFocus.element;
      if (document.activeElement === document.body || document.activeElement === target) {
        if (!target.disabled && !target.closest('[hidden]')) target.focus();
        else if (!$('send-form').hidden) $('prompt').focus();
        else $('screen').focus();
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
  $('screen').textContent = 'Loading screen…';
  $('prompt').value = drafts.get(id) || '';
  $('latest').hidden = true;
  nextScreen = 0;
  renderState();
  $('ai-title').focus();
  void readScreen();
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
        if (selected === id) $('prompt').value = '';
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
$('prompt').addEventListener('input', controls);
for (const button of $('keys').querySelectorAll('button')) button.addEventListener('click', ()=>void write('key', button.dataset.key));
$('back').addEventListener('click', back);
$('checked').addEventListener('click', ()=>{ if (connected && shown && !busy) { uncertain.delete(selected); actionNotices.delete(selected); notice(''); controls(); focusHome(); } });
$('screen').addEventListener('scroll', ()=>{
  const screen = $('screen');
  follow = screen.scrollHeight - screen.clientHeight - screen.scrollTop < 24;
  $('latest').hidden = follow;
});
$('latest').addEventListener('click', ()=>{follow = true; $('screen').scrollTop = $('screen').scrollHeight; $('latest').hidden = true; $('screen').focus();});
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
  controls();
}, 250);
document.addEventListener('visibilitychange', ()=>{if (!document.hidden) {nextState = 0; nextScreen = 0; nextPair = 0;}});
notice('Connecting to the PC…', true);
void readState();

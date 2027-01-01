/* The only file that talks to the PC. Paths stay on this page's own address. */
'use strict';
const Link = (() => {
  const keyName = 'tx-remote-key';
  const seenName = 'tx-remote-seen';
  let pageKey = '';

  function loadKey() {
    try { pageKey = localStorage.getItem(keyName) || ''; } catch { pageKey = ''; }
    return pageKey;
  }
  function saveKey(key) {
    pageKey = key;
    try { localStorage.setItem(keyName, key); } catch { /* This visit only. */ }
  }
  function clearKey() {
    pageKey = '';
    try { localStorage.removeItem(keyName); } catch { /* Already gone. */ }
  }
  function markSeen() {
    try { localStorage.setItem(seenName, String(Date.now())); } catch { /* Time is optional. */ }
  }
  function lastSeen() {
    try {
      const n = Number(localStorage.getItem(seenName));
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch { return 0; }
  }

  class LinkError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  async function call(path, body) {
    const controller = new AbortController();
    const writing = path === '/api/send' || path === '/api/key' || path === '/api/stop';
    const timer = setTimeout(() => controller.abort(), writing ? 50000 : 10000);
    try {
      const headers = body === undefined ? {} : {'Content-Type': 'application/json', 'X-TX': '1'};
      if (!['/api/pair', '/api/pair-wait'].includes(path) && pageKey) headers['X-TX-Key'] = pageKey;
      const response = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        headers,
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
      });
      if (!response.ok) {
        let message = '';
        try { message = (await response.json()).error; } catch { /* Status is enough. */ }
        throw new LinkError(response.status, typeof message === 'string' ? message : '');
      }
      const data = await response.json();
      if (path === '/api/state') markSeen();
      return data;
    } finally { clearTimeout(timer); }
  }

  return {
    LinkError,
    loadKey,
    saveKey,
    clearKey,
    lastSeen,
    hasKey: () => !!pageKey,
    pair: (code, name) => call('/api/pair', {code, name}),
    pairWait: ticket => call('/api/pair-wait', {ticket}),
    state: () => call('/api/state'),
    screen: id => call('/api/screen?id=' + encodeURIComponent(id)),
    chat: (id, seen) => call('/api/chat?id=' + encodeURIComponent(id) + '&seen=' + encodeURIComponent(seen || '')),
    tasks: () => call('/api/tasks'),
    usage: () => call('/api/usage'),
    send: (id, text, once) => call('/api/send', {id, text, once}),
    key: (id, key, screen, once) => call('/api/key', {id, key, screen, once}),
    stop: (id, once, session, at) => call('/api/stop', {id, once, session, at}),
  };
})();

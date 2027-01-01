/* Stores only this app's own files. Never a conversation, an answer, or an API reply. */
'use strict';
const CACHE = 'tx-phone-shell-v1';
const SHELL = ['/', '/app.css', '/app.js', '/link.js', '/marks.js', '/manifest.webmanifest', '/icon.png', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  const shell = url.pathname === '/' || SHELL.includes(url.pathname);
  if (!shell) return;
  event.respondWith(fresh(event.request, url.pathname));
});

/* The PC comes first, so an update of TX reaches the phone. The kept copy is only for when the PC cannot be reached. */
async function fresh(request, path) {
  const cache = await caches.open(CACHE);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 4000);
  try {
    const reply = await fetch(path, {credentials: 'same-origin', cache: 'no-store', signal: stop.signal});
    if (reply.ok) await cache.put(path, reply.clone());
    return reply;
  } catch (error) {
    const kept = await cache.match(path);
    if (kept) return kept;
    throw error;
  } finally { clearTimeout(timer); }
}

/* The notice text is fixed here. A message may say only which of the two notices to show. */
self.addEventListener('message', event => {
  const kind = event.data && event.data.kind;
  const body = kind === 'done' ? 'An AI is done' : kind === 'needs' ? 'An AI needs you' : '';
  if (!body) return;
  event.waitUntil(self.registration.showNotification('TX', {body, tag: 'tx-ai', renotify: true}));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(clients => {
    if (clients[0]) return clients[0].focus();
    return self.clients.openWindow('/');
  }));
});

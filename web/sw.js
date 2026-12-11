// Release checklist: bump CACHE here and ?v= in index.html (and SHELL below).
const CACHE = 'notes-v9';
const SHELL = [
  './',
  'app.css?v=7',
  'app.js?v=7',
  'vendor/purify.min.js?v=3.5.1',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Note images: the URL carries the image digest, so a cached copy never goes stale.
  if (e.request.method === 'GET' && url.origin === location.origin && url.pathname.startsWith('/db/notes/') && url.searchParams.has('d')) {
    e.respondWith(caches.open('notes-img').then(c => c.match(e.request).then(r => r || fetch(e.request).then(res => {
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }))));
    return;
  }
  // Never touch the database or anything cross-origin.
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/db/')) return;
  if (e.request.mode === 'navigate') {
    // Network first so updates (and the Cloudflare Access login) win; cached shell when offline.
    e.respondWith(fetch(e.request).catch(() => caches.match('./')));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});

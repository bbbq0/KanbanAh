// Lets the app open with no connection. Uses the network when it answers
// quickly, so uploading new files is all it takes to update the app.
const CACHE = 'kanbanah-5';
const FILES = ['./', 'css/style.css', 'js/app.js', 'js/ui.js', 'js/drag.js', 'js/menu.js', 'js/host.js', 'js/setup.js', 'js/api.js', 'js/connect.js', 'js/model.js', 'js/store.js',
  'js/onedrive.js', 'js/todo.js', 'js/file.js', 'js/importer.js', 'js/sqlite.js', 'js/config.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('kanbanah-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Microsoft sign-in and OneDrive traffic never passes through the cache.
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = e.request.mode === 'navigate' && !url.pathname.includes('/tests/') ? './' : e.request;
    const fromNetwork = fetch(e.request, { cache: 'no-cache' }).then(res => {
      if (res.ok) cache.put(key, res.clone());
      return res;
    });
    const saved = await cache.match(key, { ignoreSearch: true });
    if (!saved) return fromNetwork;
    const timeout = new Promise(r => setTimeout(r, 3000));
    const res = await Promise.race([fromNetwork.catch(() => null), timeout]);
    return res?.ok ? res : saved;
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(w => (w[0] ? w[0].focus() : self.clients.openWindow('./'))));
});

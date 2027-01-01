// Service worker de Papote Pro (seulement pour /pro/ ; Papote a le sien dans /sw.js) :
// - permet d'installer Papote Pro comme une application, et de l'ouvrir même sans réseau
// - affiche les notifications et ouvre le bon canal au clic.
const CACHE = 'papote-pro-v1';
const SHELL = [
  './', 'style.css', 'theme.js', 'app.js', 'etat.js', 'outils.js', 'texte.js', 'messages.js', 'vues.js', 'repartir.js', 'dialogues.js', 'reunion.js', 'agenda.js',
  '../api.js', 'manifest.webmanifest', 'icons/icon-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch((err) => console.warn('cache', err)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // On n'efface que nos anciens caches : ceux de Papote (papote-v…) ne sont pas à nous
    for (const key of await caches.keys()) if (key.startsWith('papote-pro-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Toujours la dernière version quand il y a du réseau ; sinon, celle gardée en cache
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok && !res.redirected) cache.put(e.request, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = await cache.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' && await cache.match('./'));
      if (hit) return hit;
      throw err;
    }
  })());
});

const isPro = (c) => new URL(c.url).pathname.startsWith('/pro');
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => isPro(c) && c.visibilityState === 'visible' && c.focused)) return;
    await self.registration.showNotification(d.title || 'Papote Pro', {
      body: d.body || 'Du nouveau dans ton espace', tag: d.tag || 'papote-pro', renotify: true, data: { go: d.go || '' },
      icon: 'icons/icon-192.png', badge: 'icons/icon-192.png',
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const go = e.notification.data?.go || '';
  e.waitUntil((async () => {
    const win = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(isPro);
    if (win) { await win.focus(); if (go) win.postMessage({ go }); } else await self.clients.openWindow(`/pro/${go ? '#' + go : ''}`);
  })());
});

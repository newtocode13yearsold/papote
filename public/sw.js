// Service worker de Papote :
// - permet d'installer Papote comme une application (et de l'ouvrir même sans réseau)
// - affiche les notifications (obligatoire sur téléphone Android) et ouvre la bonne conversation au clic.
// Papote Pro (/pro/) a son propre service worker, ses caches et ses fenêtres : on n'y touche pas.
const CACHE = 'papote-v31';
const isPro = (url) => new URL(url).pathname.startsWith('/pro');
const SHELL = [
  './', 'style.css', 'app.js', 'api.js', 'safety.js', 'boutique.js', 'equipe.js', 'fete.js', 'theme-boot.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch((err) => console.warn('cache', err)) // pas grave : on réessaiera au prochain chargement
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE && !key.startsWith('papote-pro-')) await caches.delete(key);
    await self.clients.claim();
  })());
});

// Toujours la dernière version du site quand il y a du réseau ; sinon, celle gardée en cache.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Le serveur (/api/...) : jamais gardé en cache ici (les photos ont déjà leur propre cache)
  if (url.pathname.startsWith('/api/') || isPro(url)) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const cached = await caches.match(req, { ignoreSearch: true });
      if (cached) return cached;
      if (req.mode === 'navigate') return (await caches.match('./')) || Response.error();
      throw err;
    }
  })());
});

// Notification push envoyée par le serveur (même quand Papote est fermé)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil((async () => {
    // Papote déjà à l'écran : pas besoin de notification
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some((c) => !isPro(c.url) && c.visibilityState === 'visible' && c.focused)) return;
    await self.registration.showNotification(d.title || 'Papote', {
      body: d.body || 'Nouveau message',
      tag: d.tag || 'papote',
      renotify: true,
      data: { chatId: d.chatId || null },
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const chatId = e.notification.data?.chatId;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((c) => new URL(c.url).origin === self.location.origin && !isPro(c.url));
    if (win) {
      await win.focus();
      if (chatId) win.postMessage({ openChat: chatId });
    } else {
      await self.clients.openWindow(chatId ? `./#chat=${encodeURIComponent(chatId)}` : './');
    }
  })());
});

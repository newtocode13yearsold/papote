// Papote a déménagé sur https://papote.ciril8596.workers.dev/
// Ce service worker efface l'ancienne appli et renvoie vers la nouvelle.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) w.navigate('https://papote.ciril8596.workers.dev/').catch(() => {});
  })());
});

const CACHE_NAME = 'vinfast-ble-v1.0';
const ASSETS = [
  './',
  './index.html',
  './style.css?v=1.0',
  './app.js?v=1.0',
  './manifest.json',
  './icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Always fetch the HTML and manifest for this release, even with a warm HTTP cache.
    await cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith('vinfast-ble-v') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request, { cache: 'no-cache' });
      if (response.status === 200) {
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        } catch (_) {
          // A full cache should not block a successful network response.
        }
      }
      return response;
    } catch (_) {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(request) ||
        (request.mode === 'navigate' && await cache.match('./index.html')) || Response.error();
    }
  })());
});

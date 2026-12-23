// Cache the app shell, and cache the hand model + wasm after first load so it works offline later.
const CACHE = 'gesture-lab-v4';
const SHELL = ['./', 'index.html', 'style.css', 'js/app.js', 'js/geom.js', 'js/workshop.js', 'workshop/index.html', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(async (ks) => {
      const old = ks.filter((k) => k !== CACHE);
      await Promise.all(old.map((k) => caches.delete(k)));
      await self.clients.claim();
      // replacing an older version: reload open pages, since they are still showing it
      if (old.length) for (const c of await self.clients.matchAll({ type: 'window' })) if (c.url.startsWith(self.registration.scope)) c.navigate(c.url).catch(() => {});
    })
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === location.origin;
  const cdn = /jsdelivr\.net|storage\.googleapis\.com/.test(url.hostname);
  if (!sameOrigin && !cdn) return;
  // app shell: network first so updates show up, fall back to cache offline
  // CDN assets: cache first, they are versioned and large
  if (cdn) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }))
    );
  } else {
    e.respondWith(
      // no-cache: ask the server every time, GitHub Pages lets browsers keep files for ten minutes
      fetch(req.url, { cache: 'no-cache' }).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      }).catch(() => caches.match(req))
    );
  }
});

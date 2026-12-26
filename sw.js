// Keeps a copy of the app on the phone so it opens with no signal.
// The plan itself is not cached here: index.html keeps that in localStorage.
const CACHE = 'nz-planner-v1';
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/';
const STATIC_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdnjs.cloudflare.com'];
const SLOW_MS = 4000; // on a weak signal, stop waiting and open the saved copy

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.add(new Request('./', { cache: 'reload' }));
    // Nice to have: the app works without the map library
    await Promise.allSettled(['leaflet.min.js', 'leaflet.min.css'].map(f => cache.add(LEAFLET + f)));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('nz-planner-') && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  })());
});

// Newest version when there is signal, saved copy when there isn't
async function openPage(event) {
  const cache = await caches.open(CACHE);
  const key = new URL('./', self.registration.scope).href;
  const isApp = event.request.url.split(/[?#]/)[0].replace(/index\.html$/, '') === key;
  if (!isApp) return fetch(event.request);
  const fresh = fetch(event.request).then(async res => {
    if (res.ok) await cache.put(key, res.clone());
    return res;
  });
  event.waitUntil(fresh.catch(() => {}));
  const slow = new Promise(resolve => setTimeout(resolve, SLOW_MS));
  const saved = await cache.match(key);
  if (!saved) return fresh;
  const res = await Promise.race([fresh.catch(() => null), slow]);
  return res && res.ok ? res : saved;
}

// Fonts and the map library don't change at a given address
async function fromCache(event) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(event.request, { ignoreVary: true });
  if (saved) return saved;
  const res = await fetch(event.request);
  if (res.ok || res.type === 'opaque') event.waitUntil(cache.put(event.request, res.clone()));
  return res;
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate') event.respondWith(openPage(event));
  else if (STATIC_HOSTS.includes(new URL(event.request.url).hostname)) event.respondWith(fromCache(event));
});

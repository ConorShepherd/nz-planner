// Keeps the app's files on the phone so it opens with no signal.
// Tries the network first so a new version arrives when there is signal.
const CACHE = 'trip-companion-v46';
const FILES = ['./', 'index.html', 'style.css', 'times.js', 'app.js', 'data.js', 'engine.html'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.endsWith('version.json')) return;
  // On a weak signal, don't wait for ever: after 4 seconds show the saved copy, and let the fresh one arrive behind it.
  const saved = () => caches.match(e.request, { ignoreSearch: true }).then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined)); // only a page load may fall back to the app page
  const fresh = fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  });
  const slow = new Promise(res => setTimeout(res, 4000)).then(saved).then(r => r || fresh);
  e.respondWith(Promise.race([fresh.catch(() => saved().then(r => r || Response.error())), slow]));
  e.waitUntil(fresh.catch(() => {}));
});

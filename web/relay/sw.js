// web/relay/sw.js — the bootstrap's service worker: the shell, cache first, as web/src/sw.js
// serves the phone client's.
//
// THE SHELL IS EVERYTHING THIS ORIGIN SERVES, and nothing else is ever cached. The bootstrap
// reaches its machines over a WebSocket to the relay, which a service worker does not see; the
// machine's UI is kept in IndexedDB under its hash (src/loader.js), not here. So this worker
// only has to make the app open on a train, from what was installed.
//
// VERSION AND SHELL ARE WRITTEN BY THE BUILD (scripts/build-relay.mjs): SHELL is the list of
// files it emitted, and VERSION is a sha256 over their bytes and this file's, so a deploy whose
// bytes did not change ships the same worker and no phone refetches anything.
//
// PUSH IS NOT HERE YET. A notification from a machine through its relay needs the relay to hold a
// push subscription it cannot read, which is its own design (relay.md §14); until then the
// installed bootstrap is opened, not woken.
const VERSION = '__RELAY_SW_VERSION__';
const SHELL = __RELAY_SW_SHELL__;
const CACHE = `ghostfleet-relay-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ghostfleet-relay-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // A navigation is the shell whatever its query; the fragment never reaches here.
  const key = req.mode === 'navigate' ? new URL('./', self.registration.scope).href : url.origin + url.pathname;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(key);
    // Revalidated behind the paint, so the next open is current (web/src/sw.js does the same).
    const fresh = fetch(req.mode === 'navigate' ? key : req).then((r) => { if (r.ok && SHELL.some((f) => new URL(f, self.registration.scope).href === key)) c.put(key, r.clone()); return r; }).catch(() => null);
    if (hit) { e.waitUntil(fresh); return hit; }
    return (await fresh) || new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } });
  }));
});

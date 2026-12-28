/* Trova service worker: the cashier and rep screens must open without a network.
   API calls (/v1/*) are never cached: they carry company data and the session. */
const CACHE = 'trova-pos-v2';
const SHELLS = ['/pos', '/rep'];
const FONTS = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

async function saveShell(cache, shell) {
  const page = await fetch(shell, { cache: 'reload' });
  if (!page.ok) throw new Error('shell unavailable');
  const html = await page.clone().text();
  await cache.put(shell, page);
  // The page's own scripts and styles, so the very first offline start works.
  return html.match(/\/_next\/static\/[^"'\\\s)]+/g) ?? [];
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // The till must not lose its offline start because the rep screen failed to load.
      const found = await Promise.all(
        SHELLS.map((shell) =>
          saveShell(cache, shell).catch((error) => {
            if (shell === '/pos') throw error;
            return [];
          }),
        ),
      );
      await cache.addAll([...new Set(found.flat()), '/manifest.webmanifest']);
      await cache.add('/rep.webmanifest').catch(() => null);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('trova-pos-') && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

// The English dictionary is loaded on demand, possibly before this worker controlled the
// page. The page sends the build files it loaded so the till opens in English offline.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'cache-build-files') return;
  const files = event.data.urls.filter((u) =>
    u.startsWith(`${self.location.origin}/_next/static/`),
  );
  event.waitUntil(Promise.all(files.map((u) => cacheFirst(new Request(u)).catch(() => null))));
});

async function cacheFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok || response.type === 'opaque') {
    (await caches.open(CACHE)).put(request, response.clone());
  }
  return response;
}

// A slow or broken host must not keep the till closed: fall back to the saved page.
async function shellNetworkFirst(request, shell) {
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(4000) });
    if (response.ok) (await caches.open(CACHE)).put(shell, response.clone());
    if (response.status < 500) return response;
    return (await caches.match(shell)) ?? response;
  } catch {
    return (await caches.match(shell)) ?? Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (FONTS.includes(url.origin)) return event.respondWith(cacheFirst(request));
  if (url.origin !== self.location.origin || url.pathname.startsWith('/v1/')) return;
  if (request.mode === 'navigate') {
    if (SHELLS.includes(url.pathname)) {
      event.respondWith(shellNetworkFirst(request, url.pathname));
    }
    return;
  }
  // Build files are named by their content, so a cached copy is never stale.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(cacheFirst(request));
  }
});

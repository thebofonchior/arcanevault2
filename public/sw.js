// Arcane Vault 2.0 — Minimal, Safe App-Shell Service Worker
// Never caches /api/*, /__/auth/*, Firestore, Auth, or cross-origin dynamic endpoints.
const CACHE_NAME = 'arcane-vault-shell-__SW_BUILD_HASH__';
const PRECACHE_ENTRY_ASSETS = /* __SW_PRECACHE_ASSETS__ */ [];
const CRITICAL_SHELL_URLS = Array.from(
  new Set(['/', ...(Array.isArray(PRECACHE_ENTRY_ASSETS) ? PRECACHE_ENTRY_ASSETS : [])])
);
const OPTIONAL_ASSET_URLS = [
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/icon-maskable-512.png',
  '/icon-maskable.svg',
];

const CACHEABLE_ASSET_MIME_RE =
  /^(?:text\/javascript|application\/javascript|text\/css|image\/|font\/|application\/font-|application\/manifest\+json)/i;

function isSafeCacheableResponse(response, allowHtml) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) {
    return false;
  }
  const ct = (response.headers.get('content-type') || '').toLowerCase().trim();
  if (allowHtml) {
    return ct.includes('text/html');
  }
  if (ct.includes('text/html')) return false;
  return CACHEABLE_ASSET_MIME_RE.test(ct);
}

async function precacheUrl(cache, url) {
  // Content-hashed /assets/* bundles are immutable: allow HTTP cache hit so first visit doesn't download them twice!
  const cacheMode = url.startsWith('/assets/') ? 'default' : 'reload';
  const res = await fetch(new Request(url, { cache: cacheMode }));
  if (!isSafeCacheableResponse(res, url === '/')) {
    throw new Error(`Unsafe or non-cacheable response for ${url} (status=${res ? res.status : 'none'})`);
  }
  await cache.put(url, res);
}

self.addEventListener('install', (event) => {
  // Do NOT call self.skipWaiting() unconditionally here: active tabs must keep their
  // current SW & hashed asset cache until reload or explicit SKIP_WAITING, avoiding lazy ChunkLoadErrors.
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Critical app shell ('/' + hashed Vite entry bundles) must pass strict status/MIME/redirect checks
      await Promise.all(CRITICAL_SHELL_URLS.map((u) => precacheUrl(cache, u)));
      // Non-critical icons & manifest are best-effort so a transient icon blip never stalls SW updates
      await Promise.allSettled(OPTIONAL_ASSET_URLS.map((u) => precacheUrl(cache, u)));
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('arcane-vault-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Only handle same-origin HTTP(S) requests; bypass /api/*, /__/*, sitemaps and SW script
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/__/') ||
    url.pathname === '/sitemap.xml' ||
    url.pathname === '/sitemap_index.xml' ||
    /^\/sitemap-[^/]+\.xml$/i.test(url.pathname) ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  // Navigation requests: network-first with safe cached app-shell fallback (never resolves to undefined)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Only update the '/' shell cache from the root shell route (avoid caching dynamic /share/* HTML as '/')
          if (url.pathname === '/' && isSafeCacheableResponse(response, true)) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {})
            );
          }
          return response;
        })
        .catch(() =>
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.match('/'))
            .then(
              (cached) =>
                cached ||
                new Response('Arcane Vault non è raggiungibile offline. Riconnetti e riprova.', {
                  status: 503,
                  headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                })
            )
        )
    );
    return;
  }

  // Content-hashed immutable Vite bundles: pure cache-first scoped to current CACHE_NAME
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.match(request))
        .then((cached) => {
          if (cached) return cached;
          return fetch(request)
            .then((response) => {
              if (isSafeCacheableResponse(response, false)) {
                const copy = response.clone();
                event.waitUntil(
                  caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {})
                );
              }
              return response;
            })
            .catch(() => new Response('', { status: 503, statusText: 'Offline' }));
        })
    );
    return;
  }

  // Non-hashed static icons & manifest: stale-while-revalidate scoped to current CACHE_NAME
  if (
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.match(request))
        .then((cached) => {
          const networkFetch = fetch(request)
            .then((response) => {
              if (isSafeCacheableResponse(response, false)) {
                const copy = response.clone();
                event.waitUntil(
                  caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {})
                );
              }
              return response;
            })
            .catch(() => cached || new Response('', { status: 504 }));
          if (cached) {
            event.waitUntil(networkFetch.catch(() => {}));
            return cached;
          }
          return networkFetch;
        })
    );
  }
});

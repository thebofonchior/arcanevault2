// Arcane Vault 2.0 — Minimal, Safe App-Shell Service Worker
// Never caches /api/*, /__/auth/*, Firestore, Auth, or cross-origin dynamic endpoints.
const CACHE_NAME = 'arcane-vault-shell-__SW_BUILD_HASH__';
const APP_SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/icon-maskable-512.png',
  '/icon-maskable.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .catch(() => {})
      .then(() => self.skipWaiting())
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
    /^\/sitemap-[a-z0-9_-]+\.xml$/i.test(url.pathname) ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  // Navigation requests: network-first with safe cached app-shell fallback (never resolves to undefined)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const ct = (response.headers.get('content-type') || '').toLowerCase();
          if (response.ok && ct.includes('text/html')) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {})
            );
          }
          return response;
        })
        .catch(() =>
          caches.match('/').then(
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

  // Content-hashed immutable Vite bundles: pure cache-first with MIME guard (never cache HTML SPA fallbacks!)
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            const ct = (response.headers.get('content-type') || '').toLowerCase();
            if (response.ok && !ct.includes('text/html')) {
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

  // Non-hashed static icons & manifest: stale-while-revalidate (event.waitUntil keeps SW alive for background update)
  if (
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.svg') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            const ct = (response.headers.get('content-type') || '').toLowerCase();
            if (response.ok && !ct.includes('text/html')) {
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

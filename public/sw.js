// PrySt Studio PWA Service Worker
const CACHE_NAME = 'pryst-studio-shell-v30-pro-headerless';
const APP_SHELL_ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/vendor/tailwind.js',
  '/vendor/hls.min.js',
  '/js/windowControls.js',
  '/js/views.js',
  '/js/features.js',
  '/js/iceSelect.js',
  '/js/app.js',
  '/js/ui.js',
  '/js/preview.js',
  '/js/studio.js',
  '/js/sceneEditor.js',
  '/manifest.json',
  '/icons/icon.svg',
  '/icons/rubika.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png'
];

// Install: pre-cache core app shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
  self.skipWaiting();
});

// Activate: remove outdated caches and claim clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

// Fetch: Network-Only for live streams, APIs, uploads, recordings; Network-First for App Shell
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never intercept live HLS preview, API calls, uploads, recordings, or cross-origin streams
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/preview/') ||
    url.pathname.startsWith('/recordings/') ||
    url.pathname.startsWith('/uploads/')
  ) {
    return;
  }

  // Network-First strategy for same-origin App Shell so updates arrive immediately
  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkRes;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') {
            return caches.match('/index.html');
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
      )
  );
});

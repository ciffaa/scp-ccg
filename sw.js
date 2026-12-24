// sw.js — офлайн-кэш с приоритетом сети (network-first).
const CACHE_NAME = 'scp-ccg-v11';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './deckbuilder.js',
  './manifest.webmanifest',
  './icon.svg',
  './content/data/cards.json',
  './content/data/decks.json',
  './engine/core/state.js',
  './engine/core/combat.js',
  './engine/core/effects.js',
  './engine/core/ai.js',
  './engine/core/eventQueue.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});

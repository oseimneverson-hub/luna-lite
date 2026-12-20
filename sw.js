// Lets Luna Lite open with no connection. Caches the page, its code and the
// three.js libraries. (Her brain is cached separately by WebLLM itself.)
const CACHE = 'luna-lite-v16';
const CORE = ['./', './index.html', './app.js', './brain.js', './worker.js', './persona.js',
  './config.js', './animationManager.js', './audioManager.js', './avatarRecolor.js', './kemonoAttachment.js', './loadMixamoAnimation.js', './mixamoVRMRigMap.js', './eyes.js', './eyes-worker.js', './transformers.min.js', './voice.js', './wasm-cap.js', './voice-worker.js', './kokoro.web.js', './webllm.js', './manifest.json', './icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // Only clear OLD copies of this page's own cache. Never touch WebLLM's caches
  // (her downloaded brain lives there too).
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((k) => k.startsWith('luna-lite-') && k !== CACHE)
    .map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first for the page's own files (so updates show up), cache when offline.
// Cache first for the pinned three.js libraries from jsDelivr (they never change).
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    // no-cache: always check GitHub for a newer copy, so updates show up right away.
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
  } else if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    })));
  }
});

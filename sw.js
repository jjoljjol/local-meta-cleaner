const CACHE = 'aiorsi-local-meta-cleaner-v0.2.2';
const SHELL = [
  './', './index.html', './styles.css?v=0.2.2', './app.js?v=0.2.2', './app-core.js', './i18n.js',
  './zip-core.js', './tiff-core.js', './exif-core.js', './bmff-core.js', './report-core.js',
  './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png',
  './privacy.html', './terms.html',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined))),
  );
});

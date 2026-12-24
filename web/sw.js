// Service worker: lets the installed app open and read offline.
//
// - App files (HTML/CSS/JS/fonts/icons): network first, so a push to GitHub shows up
//   on the next online launch; falls back to the cached copy when offline.
// - Books (books/*.json): served from cache instantly, refreshed in the background.
//
// Bump VERSION when the list of SHELL files changes.
const VERSION = 'v17';
const SHELL_CACHE = `shell-${VERSION}`;
const BOOK_CACHE = 'books';
const NETWORK_TIMEOUT_MS = 4000;

const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'reminders.js',
  'habit.js',
  'finish.js',
  'epub.js',
  'my-books.js',
  'welcome.js',
  'reminder-settings.js',
  'manifest.json',
  'fonts/Libron-Regular.woff2',
  'fonts/Libron-Bold.woff2',
  'icons/icon-192.png',
  'icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  if (url.pathname.includes('/books/')) {
    event.respondWith(staleWhileRevalidate(req, event));
  } else {
    event.respondWith(networkFirst(req));
  }
});

async function networkFirst(req) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await withTimeout(fetch(req), NETWORK_TIMEOUT_MS);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    // ignoreSearch so "./?book=tell-tale-heart" still finds the cached "./"
    const cached = (await cache.match(req, { ignoreSearch: req.mode === 'navigate' }))
      || (req.mode === 'navigate' ? await cache.match('./') : undefined);
    return cached || Response.error();
  }
}

async function staleWhileRevalidate(req, event) {
  const cache = await caches.open(BOOK_CACHE);
  const cached = await cache.match(req);
  const refresh = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }
  return refresh;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);
}

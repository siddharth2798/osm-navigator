// Service worker: makes the app installable and lets the map work offline,
// using two caches — the static app shell, and map tiles.
// SHELL_BUILD is a hash of every file in SHELL_FILES below, and the shell cache is named after it. Change any of those
// files and this value has to change, which changes sw.js, which is what makes a browser install the new worker and
// refetch the files — so a forgotten manual version bump can no longer leave visitors on stale code. Never edit it by
// hand: run `npm run sw:hash` (tests/sw-shell.test.js fails while it is out of date).
const SHELL_BUILD = '9cd1fc816c30';
const SHELL_CACHE_NAME = `navigator-shell-${SHELL_BUILD}`;
const TILE_CACHE_NAME = 'offline-tiles'; // keep in sync with CONFIG.TILE_CACHE_NAME in config.js — explicit downloads only, never auto-evicted
// Tiles from ordinary browsing (not an explicit download) go in this
// separate, size-capped cache so they can't crowd out downloaded areas.
const INCIDENTAL_TILE_CACHE_NAME = 'incidental-tiles';
const INCIDENTAL_TILE_CACHE_MAX_ENTRIES = 3000; // a few hundred MB at typical vector-tile sizes

// Keep in sync with CONFIG.MAP_STYLE_URL's hostname in config.js (can't
// import that module here — Safari doesn't support module service workers).
const TILE_HOSTS = ['tiles.openfreemap.org'];

const SHELL_FILES = [
  './', // covers index.html too — avoids depending on redirect-following behavior
  './style.css',
  './app.js',
  './config.js',
  './idb.js',
  './spots.js',
  './native-location.js',
  './native-tts.js',
  './native-audio-focus.js',
  './native-back.js',
  './native-pip.js',
  // ES modules that app.js and spots.js import; without them an offline cold start cannot load the module graph.
  './lib/bounded-cache.js',
  './lib/collections.js',
  './lib/dialog-focus.js',
  './lib/format-utils.js',
  './lib/google-maps-url.js',
  './lib/kochi-geo.js',
  './lib/limiter.js',
  './lib/route-signals.js',
  './lib/stop-drag-utils.js',
  './lib/suggestion-a11y.js',
  './lib/sw-update.js',
  './lib/text-utils.js',
  './lib/trace-attributes.js',
  './lib/transit-labels.js',
  './vendor/open-location-code.js',
  './vendor/capacitor-core.js',
  './vendor/capacitor-text-to-speech.js',
  './vendor/capacitor-app.js',
  // Transit data app.js fetches when planning a Kochi metro / water metro / feeder-bus trip.
  './vendor/kochi-metro.json',
  './vendor/kochi-water-metro.json',
  './vendor/kochi-feeder-bus.json',
  './manifest.json',
  './icons/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Delete only old shell caches from a previous SW version; tile caches are user data.
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL_CACHE_NAME && k !== TILE_CACHE_NAME && k !== INCIDENTAL_TILE_CACHE_NAME).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

// Keeps the incidental-tile cache bounded. Only trims with low probability
// (checking length on every fetch would be wasteful); trims oldest-inserted
// first since Cache Storage has no access-time tracking for true LRU.
async function trimIncidentalTileCache(cache) {
  if (Math.random() > 0.02) return;
  const keys = await cache.keys();
  const excess = keys.length - INCIDENTAL_TILE_CACHE_MAX_ENTRIES;
  if (excess > 0) await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // /api/* is same-origin, so without this it falls into the cache-first branch below. Nothing writes API
  // responses into the shell cache today, but a stale match would hide a keyword change or a 401. Always the network.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;

  if (url.origin === self.location.origin) {
    // App shell: cache-first, network fallback (works fully offline once installed). A page navigation ignores the
    // query string, so `/?share=…` / `/?text=…` (the share target) opens the cached app instead of needing the network.
    const matchOptions = event.request.mode === 'navigate' ? { ignoreSearch: true } : undefined;
    event.respondWith(caches.match(event.request, matchOptions).then((cached) => cached || fetch(event.request)));
    return;
  }

  if (TILE_HOSTS.includes(url.hostname)) {
    // Map tiles: cache-first, checking the downloaded-areas cache before the
    // incidental one. Also opportunistically caches tiles from normal
    // browsing into the bounded incidental cache, for a bit of offline
    // coverage even without an explicit download.
    event.respondWith((async () => {
      const downloadedCache = await caches.open(TILE_CACHE_NAME);
      const downloaded = await downloadedCache.match(event.request);
      if (downloaded) return downloaded;

      const incidentalCache = await caches.open(INCIDENTAL_TILE_CACHE_NAME);
      const cached = await incidentalCache.match(event.request);
      if (cached) return cached;

      // Not cached: go to the network. If offline, let it reject — MapLibre
      // handles a failed tile by leaving that patch of map blank.
      const response = await fetch(event.request);
      if (response && response.ok) {
        // waitUntil keeps the worker alive until the write finishes; a bare, un-awaited put() can be cut off when the
        // worker is stopped right after responding. The response itself is not held up.
        event.waitUntil(incidentalCache.put(event.request, response.clone()).then(() => trimIncidentalTileCache(incidentalCache)).catch(() => {}));
      }
      return response;
    })());
    return;
  }

  // Nominatim, Valhalla, everything else: always live, never cached here.
});

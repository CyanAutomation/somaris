const CACHE_NAME = 'somaris-shell-v22';
// precache-manifest for the versioned, same-origin static app shell.
const PRECACHE = [
  '/',
  '/manifest.webmanifest',
  '/ui/style.css',
  '/ui/components.css',
  '/ui/panel.css',
  '/ui/app.mjs',
  '/ui/dom-reconcile.mjs',
  '/ui/primitives.mjs',
  '/ui/blind-control.mjs',
  '/ui/render-state.mjs',
  '/ui/batch-scope.mjs',
  '/ui/admin-auth.mjs',
  '/ui/add-page.mjs',
  '/ui/device-discovery.mjs',
  '/ui/lan-enrollment.mjs',
  '/ui/lazy-module.mjs',
  '/ui/clock.mjs',
  '/ui/pagination.mjs',
  '/ui/portable-config-import.mjs',
  '/ui/remembered-config-url.mjs',
  '/ui/config-sync-component.mjs',
  '/ui/config-sync-settings.mjs',
  '/ui/settings-page.mjs',
  '/ui/rooms-page.mjs',
  '/ui/components.mjs',
  '/ui/escape.mjs',
  '/ui/page-components.mjs',
  '/ui/batch-feedback.mjs',
  '/ui/snackbar.mjs',
  '/ui/snackbar-components.mjs',
  '/ui/api-docs.mjs',
  '/ui/favicon.svg',
  '/ui/favicon-32x32.png',
  '/ui/apple-touch-icon.png',
  '/ui/pwa-192.png',
  '/ui/pwa-512.png',
  '/ui/pwa-maskable-512.png',
];
const STATIC_PATHS = new Set(PRECACHE);
const CLIENT_CACHE = 'somaris-client-pins-v1';
const ACTIVE_KEY = new URL('/__somaris_shell__/active', self.location.origin).href;
const clientKey = id => new URL('/__somaris_shell__/client/' + encodeURIComponent(id), self.location.origin).href;

async function readPin(cache, key) {
  const response = await cache.match(key);
  return response ? response.text() : null;
}

async function writePin(cache, key, value) {
  await cache.put(key, new Response(value));
}

async function retainClientShells(pins, previous, windows) {
  const liveKeys = new Set();
  const retained = new Set([CACHE_NAME]);
  for (const client of windows) {
    const url = new URL(client.url);
    if (url.origin !== self.location.origin || url.pathname !== '/') continue;
    const key = clientKey(client.id);
    liveKeys.add(key);
    const shell = await readPin(pins, key) || previous || CACHE_NAME;
    await writePin(pins, key, shell);
    retained.add(shell);
  }
  // Activation is serialized per registration. Keep the active marker and
  // pins for the root-page clients captured above; remove other stale pins.
  for (const request of await pins.keys()) {
    if (request.url !== ACTIVE_KEY && !liveKeys.has(request.url)) await pins.delete(request);
  }
  return retained;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const existed = await caches.has(CACHE_NAME);
    if (existed) throw new Error('The shell cache version must advance for each update.');
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE);
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const oldShells = keys.filter(key => key.startsWith('somaris-shell-') && key !== CACHE_NAME);
    const pins = await caches.open(CLIENT_CACHE);
    // The previous worker may predate client pins. Its active shell is the
    // last installed old cache in that case.
    const previous = await readPin(pins, ACTIVE_KEY) || oldShells.at(-1);
    const windows = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const retained = await retainClientShells(pins, previous, windows);
    await writePin(pins, ACTIVE_KEY, CACHE_NAME);
    await Promise.all(oldShells.filter(key => !retained.has(key)).map(key => caches.delete(key)));
    await self.clients.claim();
    if (!oldShells.length) return;
    for (const client of windows) client.postMessage({type:'SHELL_UPDATED', cacheName:CACHE_NAME});
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  const path = url.pathname === '/' ? '/' : url.pathname;
  if (path !== '/' && !path.startsWith('/ui/') && !STATIC_PATHS.has(path)) return;

  event.respondWith((async () => {
    const pins = await caches.open(CLIENT_CACHE);
    let shell = CACHE_NAME;
    if (request.mode === 'navigate' && path === '/') {
      if (event.resultingClientId) await writePin(pins, clientKey(event.resultingClientId), CACHE_NAME);
    } else if (event.clientId) {
      shell = await readPin(pins, clientKey(event.clientId)) || CACHE_NAME;
    }
    // A missing cache or asset must never fall through to a different release.
    if (!await caches.has(shell)) return new Response('This app shell is unavailable. Reload to recover.', {status:503});
    const cache = await caches.open(shell);
    return await cache.match(request, {ignoreSearch:true})
      || new Response('This app shell is unavailable. Reload to recover.', {status:503});
  })());
});

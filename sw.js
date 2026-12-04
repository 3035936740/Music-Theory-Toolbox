// Update CACHE_VERSION when deploying changes to the offline app shell or assets.
const CACHE_VERSION = 7;
importScripts('./offline-release.js');
const SCOPE = self.registration.scope;
const CACHE_PREFIX = `jc-toolbox:${SCOPE}:v`;
const CACHE = `${CACHE_PREFIX}${CACHE_VERSION}`;
const LEGACY_CACHE = 'jc-toolbox-v1';
const INDEX = new URL('index.html', SCOPE).href;
const RELEASE = new Map(OFFLINE_RELEASE.map(([path, hash]) => [new URL(path, SCOPE).href, hash]));
const isScript = (path) => /\.m?js$/i.test(path);
const hasScriptType = (response) => {
  const type = response?.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  return /^(?:application\/(?:x-)?(?:java|ecma)script|text\/(?:x-)?(?:ecmascript|javascript)|text\/javascript1\.[0-5]|text\/(?:jscript|livescript))$/.test(type);
};

async function installRelease() {
  const cache = await caches.open(CACHE);
  const entries = [...RELEASE];
  // Settle every batch before cleanup so a late fetch cannot write into a failed release.
  try {
    for (let i = 0; i < entries.length; i += 12) {
      const results = await Promise.allSettled(entries.slice(i, i + 12).map(async ([url, hash]) => {
        const response = await fetch(new Request(url, { cache: 'reload' }));
        if (!response.ok || isScript(new URL(url).pathname) && !hasScriptType(response)) {
          throw new Error(`Invalid release asset: ${url}`);
        }
        const source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.clone().arrayBuffer());
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source.replace(/\r\n/g, '\n')));
        const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
        if (actual !== hash) throw new Error(`Release asset changed: ${url}`);
        await cache.put(url, response);
      }));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
  await self.skipWaiting();
}

self.addEventListener('install', (event) => {
  event.waitUntil(installRelease());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const oldNames = names.filter((key) => key !== CACHE && key.startsWith(CACHE_PREFIX) && /^\d+$/.test(key.slice(CACHE_PREFIX.length)));
    oldNames.sort((a, b) => Number(b.slice(CACHE_PREFIX.length)) - Number(a.slice(CACHE_PREFIX.length)));
    if (names.includes(LEGACY_CACHE)) oldNames.push(LEGACY_CACHE);
    const current = await caches.open(CACHE);
    for (const name of oldNames) {
      const previous = await caches.open(name);
      // Keep already downloaded tools available offline during an upgrade. The new shell wins,
      // and all copied resources are fetched from the network first when it is available.
      for (const request of await previous.keys()) {
        if (!request.url.startsWith(SCOPE) || await current.match(request)) continue;
        const response = await previous.match(request);
        const script = isScript(new URL(request.url).pathname);
        if (response && (!script || response.ok && hasScriptType(response))) {
          await current.put(request, response).catch(() => {});
        }
      }
      await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(SCOPE) || request.headers.has('Range')) return;
  const page = `${url.origin}${url.pathname}`;
  const appNavigation = request.mode === 'navigate' && (page === SCOPE || page === INDEX);
  if (request.mode === 'navigate' && !appNavigation) return;
  const key = appNavigation ? INDEX : request;
  // Keep HTML and its versioned module graph from the same installed release.
  if (RELEASE.has(appNavigation ? INDEX : url.href)) {
    event.respondWith(caches.open(CACHE).then((cache) => cache.match(key, { ignoreVary: true }))
      .then((response) => response || fetch(request)));
    return;
  }
  const script = !appNavigation && isScript(url.pathname);
  const isMedia = /\.(mp3|ogg|wav|jpg|jpeg|png|gif|webp)$/i.test(url.pathname);
  const fetchOptions = (script || isMedia) && request.cache !== 'reload' ? { cache: 'no-cache' } : undefined;
  const cache = caches.open(CACHE).catch(() => null);
  const network = fetch(request, fetchOptions).then((response) => {
    if (script && response.ok && !hasScriptType(response) && request.cache !== 'reload') {
      return fetch(request, { cache: 'reload' }).catch(() => response);
    }
    return response;
  }).catch(() => null);

  // Clone before delivering the response so cache writes can outlive the request.
  event.waitUntil(network.then(async (response) => {
    if (response?.ok && response.type === 'basic' && response.status !== 206 && (!script || hasScriptType(response))) {
      const copy = response.clone();
      await (await cache)?.put(key, copy);
    }
  }).catch(() => {}));

  event.respondWith(network.then(async (response) => {
    if (response && response.status < 500 && (!script || response.ok && hasScriptType(response))) return response;
    const cached = await cache.then((store) => store?.match(key)).catch(() => null);
    if (cached && (!script || cached.ok && hasScriptType(cached))) return cached;
    if (script && response && !hasScriptType(response)) {
      return new Response('JavaScript module unavailable', {
        status: response.ok ? 502 : (response.status >= 400 ? response.status : 502),
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return response || new Response('Offline', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }));
});

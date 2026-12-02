import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');
const scope = 'https://example.test/toolbox/';
const urlOf = (path) => new URL(path, scope).href;

function harness() {
  const handlers = new Map();
  const stores = new Map();
  const requests = [];
  let online = true;
  let writeGate;
  const files = new Map([['', 'shell'], ['index.html', 'shell'], ['manifest.webmanifest', '{}'], ['icon.svg', '<svg/>']]);
  const network = async (request, options) => {
    requests.push({ url: request.url, cache: options?.cache ?? request.cache });
    if (!online) throw new Error('offline');
    const body = files.get(request.url.slice(scope.length));
    const response = new Response(body ?? 'Not found', { status: body === undefined ? 404 : 200 });
    Object.defineProperty(response, 'type', { value: 'basic' });
    return response;
  };
  const keyOf = (key) => key.url ?? key;
  const caches = {
    keys: async () => [...stores.keys()], delete: async (key) => stores.delete(key),
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      const put = async (key, response) => { await writeGate; store.set(keyOf(key), response.clone()); };
      return {
        put, match: async (key) => store.get(keyOf(key))?.clone(),
        keys: async () => [...store.keys()].map((key) => new Request(key)),
        addAll: (entries) => Promise.all(entries.map(async (request) => put(request, await network(request)))),
      };
    },
  };
  const self = { registration: { scope }, clients: { claim: async () => {} }, skipWaiting: async () => {},
    addEventListener: (type, handler) => handlers.set(type, handler) };
  const start = (source = worker) => runInNewContext(source, { self, caches, Request, Response, URL, fetch: network });
  const dispatch = (type, request) => {
    const pending = [];
    let response;
    handlers.get(type)({ request, waitUntil: (promise) => pending.push(promise), respondWith: (promise) => { response = promise; } });
    return { response, done: Promise.all(pending), pending: pending.length };
  };
  const fetch = (path, mode = 'cors') => dispatch('fetch', { url: urlOf(path), mode, method: 'GET', headers: new Headers() });
  return { start, stores, files, requests, dispatch, fetch, setOnline: (value) => { online = value; },
    gateWrites: (gate) => { writeGate = gate; } };
}

test('workers precache the shell, isolate versions and refresh same-URL media', async () => {
  const h = harness();
  for (const name of ['another-app', 'jc-toolbox:https://example.test/other/:v1', 'jc-toolbox-v1']) h.stores.set(name, new Map());
  h.start();
  await h.dispatch('install').done;
  await h.dispatch('activate').done;
  const version = [...h.stores.keys()].find((key) => key.startsWith(`jc-toolbox:${scope}:v`));
  assert.ok(version);
  assert.deepEqual([...h.stores.keys()].sort(), ['another-app', 'jc-toolbox:https://example.test/other/:v1', version].sort());
  assert.ok(h.requests.every(({ cache }) => cache === 'reload'));

  for (const path of ['sample.mp3', 'cover.webp']) {
    for (const value of ['original', 'updated']) {
      h.files.set(path, value);
      const hit = h.fetch(path);
      assert.equal(hit.pending, 1);
      assert.equal(await (await hit.response).text(), value);
      await hit.done;
      assert.equal(h.requests.at(-1).cache, 'no-cache');
    }
    h.setOnline(false);
    assert.equal(await (await h.fetch(path).response).text(), 'updated');
    h.setOnline(true);
  }

  h.setOnline(false);
  assert.equal(await (await h.fetch('?source=offline#staff', 'navigate').response).text(), 'shell');
  assert.equal(await (await h.fetch('#staff', 'navigate').response).text(), 'shell');
  assert.equal((await h.fetch('unseen.js').response).status, 503);
  assert.equal((await h.fetch('unseen.wav').response).status, 503);
  assert.equal(h.fetch('/other/asset').response, undefined);

  h.setOnline(true);
  h.files.set('index.html', 'new shell');
  h.start(worker.replace(/const CACHE_VERSION = \d+;/, `const CACHE_VERSION = ${Number(version.split('v').at(-1)) + 1};`));
  await h.dispatch('install').done;
  assert.ok(h.stores.has(version), 'the old worker cache remains during install');
  await h.dispatch('activate').done;
  assert.ok(!h.stores.has(version));
  assert.ok(h.stores.has('another-app'));
  h.setOnline(false);
  assert.equal(await (await h.fetch('', 'navigate').response).text(), 'new shell');
  assert.equal(await (await h.fetch('sample.mp3').response).text(), 'updated', 'warmed resources survive an offline upgrade');
});

test('cache writes extend the FetchEvent lifetime without delaying the response', async () => {
  const h = harness();
  h.start();
  h.files.set('tool.js', 'script');
  let release;
  h.gateWrites(new Promise((resolve) => { release = resolve; }));
  const hit = h.fetch('tool.js');
  assert.equal(hit.pending, 1);
  assert.equal(await (await hit.response).text(), 'script');
  const store = [...h.stores.values()][0];
  assert.equal(store.size, 0);
  release();
  await hit.done;
  assert.equal(await store.get(urlOf('tool.js')).text(), 'script');
});

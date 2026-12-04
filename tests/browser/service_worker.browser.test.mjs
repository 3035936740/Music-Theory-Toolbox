import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const { JAZZ_COMPASS_PLAYWRIGHT: pw, JAZZ_COMPASS_BROWSER: chrome } = process.env;
const source = readFileSync(new URL('../../sw.js', import.meta.url), 'utf8');
const originalVersion = Number(source.match(/const CACHE_VERSION = (\d+);/)[1]);

test('a real service worker refreshes media, rejects HTML as modules and preserves local progress on upgrade', { skip: !pw || !chrome, timeout: 45000 }, async () => {
  let version = originalVersion;
  let media = 'first';
  let deployFallback = false;
  let transientFallbacks = 0;
  let online = true;
  const server = createServer((req, res) => {
    if (!online) { res.destroy(); return; }
    switch (req.url.split('?')[0]) {
      case '/toolbox/':
      case '/toolbox/index.html':
        res.setHeader('Content-Type', 'text/html');
        res.end(`<!doctype html><title>App shell ${version}</title>`);
        break;
      case '/toolbox/sw.js':
        res.setHeader('Content-Type', 'text/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(source.replace(/const CACHE_VERSION = \d+;/, `const CACHE_VERSION = ${version};`));
        break;
      case '/toolbox/offline-release.js': {
        const digest = createHash('sha256').update(`<!doctype html><title>App shell ${version}</title>`).digest('hex');
        res.setHeader('Content-Type', 'application/javascript');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(`const OFFLINE_RELEASE = [['index.html', '${digest}']];`);
        break;
      }
      case '/toolbox/manifest.webmanifest':
      case '/toolbox/icon.svg':
        res.end('shell asset');
        break;
      case '/toolbox/sideb_exam_tasks.js':
        if (deployFallback === 'missing') {
          res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Missing asset');
          break;
        }
        if (!deployFallback && transientFallbacks === 0) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.end('export const ready = true;');
          break;
        }
        // A server with an HTML fallback replies 200 even when a script is missing.
        if (transientFallbacks) transientFallbacks--;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end('<!doctype html><title>Fallback</title>');
        break;
      case '/toolbox/piano.mp3':
      case '/toolbox/cover.webp':
        res.setHeader('Cache-Control', 'max-age=86400');
        res.setHeader('ETag', `"${media}"`);
        if (req.headers['if-none-match'] === `"${media}"`) res.writeHead(304).end();
        else res.end(media);
        break;
      default:
        res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const browser = await require(pw).chromium.launch({ executablePath: chrome });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      const base = `http://127.0.0.1:${server.address().port}/toolbox/`;
      const progress = {
        'jc-learn-progress': JSON.stringify({ xp: 120, units: { keys: { stars: 3, done: true }, 'b:B1-1': { done: true, grade: 'A+' } } }),
        'jc-learn-review': JSON.stringify([{ key: 'keys', due: 1 }]),
        'jc-sideb-labs': JSON.stringify({ 'B1-1': { score: 100 } }),
        'jc-learn-side': '"b"',
        'jc-lang': 'ja',
      };
      const oldCache = `jc-toolbox:${base}:v${originalVersion}`;
      const otherScope = `jc-toolbox:${new URL('../other/', base).href}:v1`;
      await page.goto(base);
      assert.equal(await page.title(), `App shell ${originalVersion}`);
      await page.evaluate(async ({ progress, otherScope }) => {
        for (const [key, value] of Object.entries(progress)) localStorage.setItem(key, value);
        for (const key of ['another-app', otherScope, 'jc-toolbox-v1']) {
          const store = await caches.open(key);
          await store.put('./sentinel', new Response(key));
        }
        await navigator.serviceWorker.register('./sw.js');
      }, { progress, otherScope });
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      const mediaPaths = ['piano.mp3', 'cover.webp'];
      const read = (path) => page.evaluate(async (path) => (await fetch(path)).text(), path);
      for (const path of mediaPaths) assert.equal(await read(path), 'first');
      media = 'second';
      for (const path of mediaPaths) {
        assert.equal(await read(path), 'second');
        await page.waitForFunction(async ({ key, path }) => (await (await (await caches.open(key)).match(path))?.text()) === 'second', { key: oldCache, path });
      }

      online = false;
      await page.goto(`${base}#staff`);
      await page.reload();
      assert.equal(await page.title(), `App shell ${originalVersion}`);
      for (const path of mediaPaths) assert.equal(await read(path), 'second');
      assert.equal(await page.evaluate(async () => (await fetch('unseen.mp3')).status), 503);
      online = true;

      const script = 'sideb_exam_tasks.js?v=1';
      transientFallbacks = 1;
      assert.equal(await page.evaluate(async (path) => (await import(new URL(path, location.href))).ready, script), true);
      await page.waitForFunction(async (path) => Boolean(await caches.match(path)), script);
      deployFallback = 'html';
      assert.equal(await read(script), 'export const ready = true;');
      const missing = await page.evaluate(async () => {
        const response = await fetch('sideb_exam_tasks.js?v=2');
        return { status: response.status, type: response.headers.get('Content-Type') };
      });
      assert.deepEqual(missing, { status: 502, type: 'text/plain; charset=utf-8' });
      assert.equal(await page.evaluate(async () => Boolean(await caches.match('sideb_exam_tasks.js?v=2'))), false);
      deployFallback = 'missing';
      assert.equal(await read(script), 'export const ready = true;');
      assert.equal(await page.evaluate(async () => (await fetch('sideb_exam_tasks.js?v=2')).status), 404);

      version++;
      await page.evaluate(async () => {
        const changed = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
        await (await navigator.serviceWorker.getRegistration()).update();
        await changed;
      });
      online = false;
      await page.goto(`${base}index.html?offline=1#learn`);
      assert.equal(await page.title(), `App shell ${version}`);
      for (const path of mediaPaths) assert.equal(await read(path), 'second');
      assert.equal(await read(script), 'export const ready = true;');
      assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), ['another-app', otherScope, `jc-toolbox:${base}:v${version}`].sort());
      const saved = await page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])), Object.keys(progress));
      assert.deepEqual(saved, progress);
      for (const key of ['another-app', otherScope]) {
        const sentinel = await page.evaluate(async (key) => {
          const store = await caches.open(key);
          return (await store.match('./sentinel')).text();
        }, key);
        assert.equal(sentinel, key);
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a visited staff editor and drum sample remain usable offline at a fragment route', { skip: !pw || !chrome, timeout: 35000 }, async () => {
  let online = true;
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
  const server = createServer(async (req, res) => {
    if (!online) { res.destroy(); return; }
    const path = new URL(req.url, 'http://localhost').pathname;
    try {
      const file = new URL(`../../${path === '/' ? 'index.html' : path.slice(1)}`, import.meta.url);
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file.pathname)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await require(pw).chromium.launch({ executablePath: chrome });
    const page = await browser.newPage();
    const base = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(base);
    await page.locator('#panel-chord-body .chord-symbol').waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    await page.goto(`${base}#staff`);
    const staff = page.locator('.staff-settings-brief');
    await staff.waitFor();

    const sample = './resources/drums/kick.wav';
    const bytes = () => page.evaluate(async (sample) => Array.from(new Uint8Array(await (await fetch(sample)).arrayBuffer())), sample);
    const original = await bytes();
    assert.ok(original.length > 100);
    await page.waitForFunction(async (sample) => Boolean(await caches.match(sample)), sample);

    online = false;
    await page.reload();
    await staff.waitFor();
    assert.equal(new URL(page.url()).hash, '#staff');
    assert.deepEqual(await bytes(), original);
  } finally {
    await browser?.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

const v5Dir = process.env.JAZZ_COMPASS_V5_DIR;
test('a real v5 upgrade keeps both faces playable immediately offline and after reconnecting', { skip: !pw || !chrome || !v5Dir, timeout: 90000 }, async () => {
  const prefix = '/jazz-compass/';
  let deployNew = false;
  let offline = false;
  let missing = false;
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json' };
  const server = createServer(async (req, res) => {
    if (offline) { res.destroy(); return; }
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
    const name = url.pathname.slice(prefix.length) || 'index.html';
    if (deployNew && missing && name === 'src/sideb_exam_tasks.js') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Incorrect fallback</title>');
      return;
    }
    try {
      const file = deployNew ? new URL(`../../${name}`, import.meta.url) : join(v5Dir, name);
      const content = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(content);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await require(pw).chromium.launch({ executablePath: chrome });
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const old = await context.newPage();
    const base = `http://127.0.0.1:${server.address().port}${prefix}`;
    const { UNITS } = await import('../../src/learn_content.js');
    const units = Object.fromEntries(UNITS.filter((u) => u.section === 'basics').map((u) => [u.id, { done: true, stars: 3 }]));
    units['chapter@basics'] = { done: true, stars: 3 };
    const saved = {
      'jc-learn-progress': JSON.stringify({ xp: 500, units }),
      'jc-learn-review': JSON.stringify([{ id: 'fixture', due: '2026-12-02' }]),
      'jc-lang': 'ja',
      'jc-sideb-revealed': '1',
    };
    const errors = [];
    const openFaces = async (page) => {
      const entry = page.locator('.sideb-entry');
      await entry.click();
      await page.locator('.sideb-tab[data-page="basics"]').click();
      const lesson = page.locator('[data-sideb-level="B1-1"]');
      await lesson.locator('.sideb-track-main').click();
      await lesson.locator('.sideb-sheet-actions button.primary').first().click();
      await page.locator('.sideb-player').waitFor();
      await page.locator('.sideb-exit').click();
      await page.locator('.sideb-to-a').first().click();
      await page.locator('.learn-hero').waitFor();
    };
    const checkSaved = async (page) => {
      assert.deepEqual(await page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])), Object.keys(saved)), saved);
    };

    await old.goto(base);
    await old.waitForFunction(() => navigator.serviceWorker.controller);
    assert.ok(await old.evaluate((name) => caches.has(name), `jc-toolbox:${base}:v5`));
    await old.evaluate((values) => { for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value); }, saved);
    await old.goto(`${base}#learn`);
    await old.reload();
    await openFaces(old);
    const v5Module = 'src/script.js?v=20261203-map';
    await old.waitForFunction((url) => caches.match(url).then(Boolean), v5Module);

    deployNew = true;
    missing = true;
    await old.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const rejected = new Promise((resolve) => reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker.addEventListener('statechange', () => { if (worker.state === 'redundant') resolve(); });
      }, { once: true }));
      await reg.update();
      await rejected;
    });
    assert.ok(await old.evaluate((name) => caches.has(name), `jc-toolbox:${base}:v5`));
    assert.equal(await old.evaluate((name) => caches.has(name), `jc-toolbox:${base}:v${originalVersion}`), false);

    missing = false;
    await old.evaluate(async () => {
      const claimed = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
      await (await navigator.serviceWorker.getRegistration()).update();
      await claimed;
    });
    assert.equal(old.isClosed(), false);
    offline = true;
    for (const online of [false, true, false]) {
      offline = !online;
      const fresh = await context.newPage();
      fresh.on('pageerror', (error) => errors.push(error.message));
      await fresh.goto(`${base}#learn`);
      await fresh.waitForFunction(() => navigator.serviceWorker.controller);
      await openFaces(fresh);
      await checkSaved(fresh);
      const entry = await fresh.locator('#app-entry').getAttribute('src');
      assert.match(entry, /script\.js\?v=20261203-load$/);
      await fresh.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

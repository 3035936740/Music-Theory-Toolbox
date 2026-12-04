import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { openSideBNode } from './sideb_fixtures.mjs';

const require = createRequire(import.meta.url);
const { JAZZ_COMPASS_PLAYWRIGHT: pw, JAZZ_COMPASS_BROWSER: chrome, JAZZ_COMPASS_URL: base = 'http://127.0.0.1:5501/' } = process.env;
const options = { skip: !pw || !chrome, timeout: 60000 };

async function setup(browser, lang = 'en', viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(({ lang }) => {
    localStorage.setItem('jc-lang', lang);
    localStorage.setItem('jc-learn-debug', '1');
    localStorage.setItem('jc-learn-sfx', 'false');
  }, { lang });
  return { page, context };
}

const rootOf = (page) => page.locator('#panel-learn-body');
async function openLevel(page, key) {
  await page.waitForFunction(() => typeof document.querySelector('#panel-learn-body')?.openUnit === 'function');
  await rootOf(page).evaluate((host, key) => host.openUnit(key), key);
}

test('double-dotted note equations and time signatures are taught before the questions in all three languages', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    for (const lang of ['zh', 'ja', 'en']) {
      const { page, context } = await setup(browser, lang);
      await page.goto(`${base}#learn`);
      await openLevel(page, 'rhythm:2');
      const root = rootOf(page);
      await root.locator('.learn-guide-title').waitFor();
      const visual = root.locator('.learn-visual');
      const equations = await visual.locator('.lv-op').allTextContents();
      assert.equal(equations.filter((symbol) => symbol === '=').length, 3);
      assert.deepEqual(await visual.locator('.sd-note').evaluateAll((notes) => notes.map((note) => note.querySelectorAll('.sd-dot').length)),
        [1, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0]);

      await openLevel(page, 'meter');
      const next = root.locator('.learn-footer button.primary');
      await next.click(); await next.click(); await next.click();
      const simple = { zh: /上面的 3.*下面的 4.*四分音符/, ja: /上の 3.*下の 4.*4 分音符/, en: /upper 3.*lower 4.*quarter note/ }[lang];
      assert.match(await root.locator('.learn-step').last().innerText(), simple);
      await next.click();
      const compound = { zh: /上面的 6.*下面的 8.*附点四分音符/, ja: /上の 6.*下の 8.*付点 4 分音符/, en: /upper 6.*lower 8.*dotted-quarter beat/ }[lang];
      assert.match(await root.locator('.learn-step').last().innerText(), compound);
      assert.equal(await root.locator('.learn-visual .lv-sub').count(), 12);

      await openLevel(page, 'meter:1');
      assert.match(await root.locator('.learn-step').first().innerText(), { zh: /单拍子.*3\/4/, ja: /単純拍子.*3\/4/, en: /Simple meter.*3\/4/ }[lang]);
      await next.click();
      assert.match(await root.locator('.learn-step').last().innerText(), /6\/8.*9\/8.*12\/8/);

      await openSideBNode(page, 'B1-2x', 'explain', 'b12x-e2');
      const demo = root.locator('.sideb-demo');
      await demo.waitFor();
      assert.deepEqual(await demo.locator('.sd-note').evaluateAll((notes) => notes.map((note) => note.querySelectorAll('.sd-dot').length)), [1, 0, 0]);
      await root.locator('.sideb-footer button.primary').click();
      assert.deepEqual(await demo.locator('.sd-note').evaluateAll((notes) => notes.map((note) => note.querySelectorAll('.sd-dot').length)), [2, 0, 0, 0]);
      await context.close();
    }
  } finally { await browser.close(); }
});

test('later Side-A chapters reveal the additional explanations before any quiz cards', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const samples = [
      ['triads', /C E♭ G♭.*C E G♯/],
      ['nonchord', /A pedal holds one pitch/],
      ['jazzvoicing', /D–F♯–A are the ninth, sharp eleventh, and thirteenth/],
      ['world', /Nahawand.*Neva/],
      ['spectralharmony:3', /600 Hz and 450 Hz.*150 Hz/],
    ];
    const { page } = await setup(browser);
    await page.goto(`${base}#learn`);
    const root = rootOf(page);
    const primary = root.locator('.learn-footer button.primary');
    for (const [key, expected] of samples) {
      await openLevel(page, key);
      await root.locator('.learn-guide-title').waitFor();
      for (let i = 0; i < 12 && !expected.test(await root.locator('.learn-step').last().innerText()); i++) {
        assert.doesNotMatch(await primary.innerText(), /Got it/i, key);
        await primary.click();
      }
      assert.match(await root.locator('.learn-step').last().innerText(), expected, key);
      assert.match(await primary.innerText(), /Got it/i, key);
      await primary.click();
      assert.equal(await root.locator('.learn-guide-title').count(), 0, key);
    }
  } finally { await browser.close(); }
});

test('adding or removing a pair preserves the colors of existing answers and restores the draft', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser);
    await page.goto(`${base}#learn`);
    await openLevel(page, 'meter:3');
    const root = rootOf(page);
    const debugSkip = root.getByRole('button', { name: 'Skip this card', exact: true });
    for (let i = 0; i < 4 && !await root.locator('.learn-match').count(); i++) await debugSkip.click();
    const board = root.locator('.learn-match');
    const left = (i) => board.locator(`[data-left="${i}"]`);
    const right = (i) => board.locator(`[data-right="${i}"]`);
    const color = (tile) => tile.evaluate((node) => node.style.getPropertyValue('--pair'));
    await left(3).click(); await right(3).click();
    const first = await color(left(3));
    assert.ok(first);
    await left(0).click(); await right(0).click();
    assert.equal(await color(left(3)), first);
    assert.equal(await color(right(3)), first);
    assert.notEqual(await color(left(0)), first);
    await right(0).click();
    assert.equal(await color(left(3)), first);
    await left(1).click(); await right(1).click();
    await root.locator('.learn-close').click();
    await openLevel(page, 'meter:3');
    assert.equal(await color(left(3)), first);
    assert.equal(await board.locator('[data-left].is-paired').count(), 2);
    await page.waitForFunction(() => document.querySelectorAll('.learn-lines path').length === 2);
  } finally { await browser.close(); }
});

async function centered(page, selector) {
  await page.waitForFunction((selector) => {
    const node = document.querySelector(selector);
    if (!node) return false;
    const y = node.querySelector('button')?.getBoundingClientRect() || node.getBoundingClientRect();
    return y.top >= 0 && y.bottom <= innerHeight && scrollY > 0;
  }, selector);
}

test('Side-A map entry dismisses the player; level sheets can resume or restart a saved attempt', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser, 'zh');
    await page.goto(`${base}#learn`);
    await openLevel(page, 'meter2');
    const root = rootOf(page);
    const player = root.locator('.learn-player');
    await player.locator('.learn-footer button.primary').click();
    const secondStep = await player.locator('.learn-step').last().innerText();
    assert.equal(await player.locator('.learn-step').count(), 2);

    // Enter via the main navigation, then resume through the same map bubble as a learner.
    await page.locator('#tab-learn').click();
    await root.locator('.learn-chapters').waitFor();
    assert.equal(await player.count(), 0);
    const bubble = root.locator('[data-learn-level="meter2"] > button.learn-bubble');
    await bubble.click();
    const sheet = page.locator('.learn-sheet-layer');
    await sheet.getByRole('button', { name: '继续闯关', exact: true }).click();
    assert.equal(await sheet.count(), 0);
    assert.equal(await player.locator('.learn-step').last().innerText(), secondStep);

    await page.evaluate(() => { location.hash = '#chord'; });
    await page.locator('#panel-chord').waitFor();
    await page.evaluate(() => { location.hash = '#learn'; });
    await root.locator('.learn-chapters').waitFor();
    assert.equal(await player.count(), 0);
    assert.equal(await sheet.count(), 0);
    await bubble.click();
    await sheet.getByRole('button', { name: '重新开始', exact: true }).click();
    assert.equal(await sheet.count(), 0);
    assert.equal(await player.locator('.learn-step').count(), 1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('jc-learn-resume')).session.position), 0);

    await player.locator('.learn-close').click();
    await bubble.click();
    await page.keyboard.press('Escape');
    assert.equal(await sheet.count(), 0);
    const hero = root.locator('.learn-hero');
    const primary = hero.locator('.learn-hero-primary');
    assert.match(await primary.getAttribute('aria-label'), /拍子 2.*第 1 \/ 4 题/);
    assert.equal(await hero.getByRole('progressbar').getAttribute('aria-valuemax'), '65');
    assert.equal(await hero.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    await primary.click();
    await player.waitFor();
  } finally { await browser.close(); }
});

test('Side-A map scroll starts at the top, accelerates, then slows and stops at the saved node', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      localStorage.setItem('jc-learn-map-level', 'lcc');
      window.mapScrollFrames = [];
      const scrollTo = window.scrollTo.bind(window);
      window.scrollTo = (options) => {
        if (options?.behavior === 'instant') window.mapScrollFrames.push({ time: performance.now(), top: options.top });
        scrollTo(options);
      };
    });
    await page.goto(`${base}#learn`);
    await centered(page, '[data-learn-level="lcc"]');
    await page.waitForFunction(() => {
      const frames = window.mapScrollFrames;
      return frames.length > 12 && performance.now() - frames.at(-1).time > 100;
    });
    const frames = await page.evaluate(() => window.mapScrollFrames);
    const lastTop = frames.at(-1).top;
    assert.equal(frames[0].top, 0);
    assert.ok(lastTop > 1000);
    const lastZero = frames.findLastIndex((frame) => frame.top === 0);
    const path = frames.slice(lastZero);
    const start = path[0].time;
    const duration = path.at(-1).time - start;
    const sample = (time) => path.find((frame) => frame.time >= start + time * duration).top / lastTop;
    assert.ok(sample(0.25) < 0.18, 'starts slowly');
    assert.ok(sample(0.75) - sample(0.25) > 0.65, 'moves faster through the middle');
    assert.ok(sample(0.75) > 0.82, 'slows before arrival');
    assert.ok(path.every((frame, i) => i === 0 || frame.top >= path[i - 1].top), 'no backward scrolling or overshoot');
  } finally { await browser.close(); }
});

test('B-side module failure keeps the map usable and reload can recover without losing progress', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    for (const savedSide of ['a', 'b']) {
      const { page, context } = await setup(browser);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const progress = JSON.stringify({ xp: 120, units: { 'b:B1-1': { done: true, grade: 'A+' } } });
      await page.addInitScript(({ savedSide, progress }) => {
        if (!localStorage.getItem('jc-learn-side')) {
          localStorage.setItem('jc-learn-side', JSON.stringify(savedSide));
          localStorage.setItem('jc-learn-progress', progress);
        }
      }, { savedSide, progress });
      let requested, release;
      const fetching = new Promise((resolve) => { requested = resolve; });
      const blocked = new Promise((resolve) => { release = resolve; });
      const dependency = /\/src\/sideb_exam_tasks\.js(?:\?|$)/;
      await page.route(dependency, async (route) => {
        requested();
        await blocked;
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Fallback</title>' });
      });

      await page.goto(`${base}#learn`);
      const root = rootOf(page);
      const map = root.locator('.learn');
      const entry = root.locator('.sideb-entry');
      if (savedSide === 'a') await entry.click();
      await fetching;
      await root.getByRole('status').filter({ hasText: 'Loading Side B' }).waitFor();
      assert.equal(await map.evaluate((node) => node.inert || node.classList.contains('flip-out')), false);
      if (savedSide === 'a') assert.equal(await entry.isDisabled(), true);
      release();
      await root.getByRole('alert').filter({ hasText: 'Side B couldn’t load' }).waitFor();
      assert.equal(await map.evaluate((node) => node.inert || node.classList.contains('flip-out')), false);
      await root.locator('.learn-chapters').waitFor();
      assert.equal(await entry.isEnabled(), true);
      assert.equal(await page.evaluate(() => localStorage.getItem('jc-learn-progress')), progress);

      await page.unroute(dependency);
      const reloaded = page.waitForEvent('domcontentloaded');
      await root.getByRole('button', { name: 'Reload page' }).click();
      await reloaded;
      await entry.click();
      await root.locator('.sideb-book').waitFor();
      await page.waitForFunction(() => !document.querySelector('#panel-learn-body .learn').inert);
      assert.equal(await root.locator('.learn-sideb-load').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem('jc-learn-progress')), progress);
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally { await browser.close(); }
});

test('leaving during a slow Side-B import cancels that flip and allows a new one', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    let requested, release;
    const fetching = new Promise((resolve) => { requested = resolve; });
    const delayed = new Promise((resolve) => { release = resolve; });
    const route = /\/src\/sideb_ui\.js(?:\?|$)/;
    await page.route(route, async (request) => {
      requested();
      await delayed;
      await request.continue();
    });
    await page.goto(`${base}#learn`);
    const root = rootOf(page);
    const entry = root.locator('.sideb-entry');
    await entry.click();
    await fetching;
    assert.equal(await entry.isDisabled(), true);
    await page.locator('#tab-chord').click();
    await page.locator('#panel-chord').waitFor();
    assert.equal(await entry.isEnabled(), true);
    const response = page.waitForResponse(route);
    release();
    await response;
    // Wait for the same module graph to evaluate, then return to the map.
    await page.evaluate((url) => import(url).then(() => {}), (await response).url());
    assert.equal(await root.locator('.sideb-book').count(), 0);
    await page.locator('#tab-learn').click();
    await entry.click();
    await root.locator('.sideb-book').waitFor();
    await root.locator('.sideb-to-a').first().click();
    await root.locator('.learn-hero').waitFor();
    await page.waitForFunction(() => !document.querySelector('#panel-learn-body .learn').inert);
    assert.equal(await root.locator('.learn').evaluate((node) => node.inert), false);
  } finally { await browser.close(); }
});

test('the first-load screen offers reload when the entry module returns HTML', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser);
    const entry = /\/src\/script\.js(?:\?|$)/;
    await page.route(entry, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`${base}#learn`);
    const reload = page.locator('#page-loading').getByRole('button', { name: 'Reload page' });
    await reload.waitFor();
    await page.unroute(entry);
    await reload.click();
    await rootOf(page).locator('.learn-hero').waitFor();
  } finally { await browser.close(); }
});

test('A and B maps locate unfinished and completed lessons independently after exit, flip and reload', options, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const { page } = await setup(browser);
    await page.goto(`${base}#learn`);
    await openLevel(page, 'texture');
    const root = rootOf(page);
    const aNode = '[data-learn-level="texture"]';
    const bNode = '[data-sideb-level="B6-10"]';
    await root.locator('.learn-footer button.primary').click();
    const savedStep = await root.locator('.learn-step').last().innerText();
    await root.locator('.learn-close').click();
    await centered(page, aNode);
    await page.reload();
    await centered(page, aNode);
    await openLevel(page, 'texture');
    assert.equal(await root.locator('.learn-step').last().innerText(), savedStep);
    const skip = root.getByRole('button', { name: 'Skip this card', exact: true });
    for (let i = 0; i < 10 && await skip.count(); i++) {
      const right = root.getByRole('button', { name: 'Answer correctly', exact: true });
      if (await right.count()) {
        await right.click();
        await root.locator('.learn-footer button.primary').click();
      } else await skip.click();
    }
    assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('jc-learn-progress')).units.texture.done));
    await root.locator('.learn-finish').getByRole('button', { name: 'Back to map', exact: true }).click();
    await centered(page, aNode);

    await openLevel(page, 'b:B6-10');
    await root.locator('.sideb-node').waitFor();
    await root.locator('.sideb-exit').click();
    await centered(page, bNode);
    assert.equal(await root.locator('.sideb-tab[aria-selected="true"]').getAttribute('data-page'), 'modern');
    await page.reload();
    await centered(page, bNode);
    await openSideBNode(page, 'B6-10', 'challenge', 0);
    const bRight = root.locator('.sideb-debug-bar').getByRole('button', { name: 'Answer correctly', exact: true });
    for (let i = 0; i < 10 && await bRight.count(); i++) {
      await bRight.click();
      await root.locator('.sideb-footer button.primary').click();
    }
    await root.locator('.sideb-results.is-clear').getByRole('button', { name: 'Back to the map', exact: true }).click();
    await centered(page, bNode);
    assert.equal(await root.locator('.sideb-top-resume').count(), 0);
    await root.locator('.sideb-to-a').click();
    await centered(page, aNode);

    // A passed Side-B level has a progress entry but no resumable attempt.
    await page.evaluate(() => {
      const progress = JSON.parse(localStorage.getItem('jc-learn-progress'));
      progress.units['bx:B6-10'] = { done: true, best: 1, grade: 'A+' };
      localStorage.setItem('jc-learn-progress', JSON.stringify(progress));
      localStorage.removeItem('jc-sideb-resume');
      localStorage.removeItem('jc-sideb-map-level');
      localStorage.setItem('jc-sideb-page', '"basics"');
      localStorage.setItem('jc-learn-side', '"b"');
    });
    await page.reload();
    await centered(page, bNode);
    assert.equal(await root.locator('.sideb-top-resume').count(), 0);
  } finally { await browser.close(); }
});

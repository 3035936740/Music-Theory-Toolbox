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

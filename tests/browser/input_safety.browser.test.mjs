import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { JAZZ_COMPASS_PLAYWRIGHT: pw, JAZZ_COMPASS_BROWSER: chrome, JAZZ_COMPASS_URL: base = 'http://127.0.0.1:5501/' } = process.env;
const markup = `<em data-audit-mark onclick="">& " ' </em><script type="text/plain" data-audit-mark></script>`;

test('chord, classical and Neo input errors render literal text in all three languages', { skip: !pw || !chrome, timeout: 60000 }, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    for (const lang of ['zh', 'ja', 'en']) {
      const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await page.addInitScript(({ lang, markup }) => {
          localStorage.setItem('jc-lang', lang);
          localStorage.setItem('jc-inputs', JSON.stringify({ 'chord-input': markup }));
        }, { lang, markup });
        await page.goto(`${base}#chord`);
        await page.waitForFunction(() => document.querySelector('#panel-chord-body')?.childElementCount);
        assert.equal(await page.locator('#chord-input').inputValue(), markup);
        await page.goto(`${base}#chord?q=${encodeURIComponent(markup)}`);
        await page.waitForFunction((markup) => document.querySelector('#chord-input').value === markup, markup);
        assert.equal(await page.locator('#chord-input').inputValue(), markup);
        assert.equal(await page.locator('[data-audit-mark]').count(), 0);

        const rendered = await page.evaluate(async (markup) => {
          const { renderChordConversion } = await import('./src/chord_convert_panel.js');
          const target = document.createElement('div');
          const conv = { _ensureNotesAndRoot: () => ({ notes: [] }) };
          conv.parseAndGetNotes = () => ({ chord: markup, notes: [] });
          renderChordConversion(conv, target, markup);
          const heading = target.querySelector('h3').textContent;
          const data = JSON.parse(target.querySelector('pre').textContent);
          conv.parseAndGetNotes = () => { throw new Error(markup); };
          renderChordConversion(conv, target, markup);
          return { heading, data, error: target.querySelector('pre').textContent, elements: target.querySelectorAll('[data-audit-mark]').length };
        }, markup);
        assert.ok(rendered.heading.includes(markup));
        assert.equal(rendered.data.chord, markup);
        assert.equal(rendered.error, markup);
        assert.equal(rendered.elements, 0);

        await page.goto(`${base}#classical`);
        await page.locator('#classical-input').fill(markup);
        await page.locator('#classical-run').click();
        const classicalError = page.locator('#panel-classical-body .result-card.classical-error');
        await classicalError.waitFor();
        assert.ok((await classicalError.textContent()).includes(markup));
        assert.equal(await page.locator('[data-audit-mark]').count(), 0);

        await page.goto(`${base}#neo`);
        await page.locator('#panel-neo-body .neo-view-switch:not(.neo-subview)').waitFor();
        await page.locator('#neo-input').fill(markup);
        await page.locator('#neo-run').click();
        const neoError = page.locator('#panel-neo-body > .result-card');
        await neoError.waitFor();
        assert.ok((await neoError.textContent()).includes(markup));
        assert.equal(await page.locator('[data-audit-mark]').count(), 0);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test('staff opens a legacy theoretical key and round-trips an imported standard signature', { skip: !pw || !chrome, timeout: 35000 }, async () => {
  const browser = await require(pw).chromium.launch({ executablePath: chrome });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('jc-lang', 'en');
      localStorage.setItem('jc-staff-score', JSON.stringify({ key: -8, voices: [[], []] }));
    });
    await page.goto(`${base}#staff`);
    const key = page.locator('.staff-fields select').nth(1);
    assert.equal(await key.inputValue(), '4');

    const title = markup.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const xml = `<score-partwise version="4.0"><work><work-title>${title}</work-title></work>
      <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
      <part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>6</fifths><mode>minor</mode></key>
      <time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>D</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
      </measure></part></score-partwise>`;
    await page.locator('.staff-whole input[type=file]').setInputFiles({ name: 'score.musicxml', mimeType: 'application/xml', buffer: Buffer.from(xml) });
    await page.waitForFunction(() => document.querySelectorAll('.staff-fields select')[1]?.value === '6');
    assert.equal(await page.locator('[data-audit-mark]').count(), 0);

    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export MusicXML' }).click();
    const output = await readFile(await (await downloaded).path(), 'utf8');
    assert.match(output, /<key><fifths>6<\/fifths><\/key>/);
    assert.match(output, /<pitch><step>D<\/step><alter>1<\/alter><octave>4<\/octave><\/pitch>/);
  } finally {
    await browser.close();
  }
});

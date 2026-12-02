import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

function audioContext() {
  const noop = () => {};
  const param = () => ({ value: 0, setValueAtTime: noop, setTargetAtTime: noop, cancelScheduledValues: noop,
    linearRampToValueAtTime: noop, exponentialRampToValueAtTime: noop });
  const node = () => ({ connect: noop, disconnect: noop, start: noop, stop: noop, gain: param(),
    frequency: param(), detune: param(), playbackRate: param(), Q: param() });
  const ctx = {
    currentTime: 1, sampleRate: 1000, oscillators: 0, sampledVoices: 0,
    decoded: [], failNextDecode: true,
    createGain: node, createBiquadFilter: node,
    createOscillator() { this.oscillators++; return node(); },
    createBufferSource() {
      const source = node();
      source.start = () => { if (source.buffer.isSample) this.sampledVoices++; };
      return source;
    },
    createBuffer(numberOfChannels, length, sampleRate) {
      const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return { numberOfChannels, length, sampleRate, isSample: length === 100, getChannelData: (i) => channels[i] };
    },
    async decodeAudioData(bytes) {
      this.decoded.push(structuredClone(bytes, { transfer: [bytes] }).byteLength);
      if (this.failNextDecode) { this.failNextDecode = false; throw new Error('temporary decoder failure'); }
      return this.createBuffer(1, 100, this.sampleRate);
    },
  };
  return ctx;
}

test('piano and drums retry network and decode failures while sharing in-flight loads', async (t) => {
  const originalRAF = globalThis.requestAnimationFrame;
  const warmFrames = [];
  globalThis.requestAnimationFrame = (callback) => warmFrames.push(callback);
  t.after(() => {
    if (originalRAF) globalThis.requestAnimationFrame = originalRAF;
    else delete globalThis.requestAnimationFrame;
  });
  let now = 10000;
  let online = false;
  const requests = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, { cache }) => {
    requests.push([String(url), cache]);
    if (!online) throw new Error('offline');
    return new Response(new Uint8Array(8));
  });
  const { createPianoTone, createPercussionTone } = await import('../../src/audio_engine.js');
  // Exercise the page's two-frame prefetch slot as well as the playback path.
  while (warmFrames.length) warmFrames.shift()();
  await setImmediate();
  const prefetch = requests.length;
  assert.ok(prefetch > 0);

  for (const [name, play, prefetched] of [
    ['piano', (ctx) => createPianoTone(ctx, 440, ctx.currentTime, 0.1), true],
    ['kick', (ctx) => createPercussionTone(ctx, 'kick', ctx.currentTime), false],
  ]) {
    online = false;
    const ctx = audioContext();
    const start = requests.length;
    play(ctx);
    play(ctx);
    await setImmediate();
    assert.equal(requests.length - start, prefetched ? 0 : 1, name);
    assert.ok(ctx.oscillators > 0, `${name} plays synthesized audio immediately`);

    now += 2999;
    play(ctx);
    assert.equal(requests.length - start, prefetched ? 0 : 1, 'cooldown prevents repeated requests');
    now += 1;
    online = true;
    play(ctx);
    play(ctx);
    await setImmediate();
    assert.deepEqual(ctx.decoded, [8], 'one decode, then a temporary failure');
    assert.equal(ctx.sampledVoices, 0);
    assert.equal(requests.at(-1)[1], 'reload');

    now += 1;
    play(ctx);
    assert.equal(requests.length - start, prefetched ? 1 : 2, 'decode failure also backs off');
    now += 3000;
    play(ctx);
    play(ctx);
    await setImmediate();
    assert.deepEqual(ctx.decoded, [8, 8], 'retry decodes fresh and attached bytes');
    play(ctx);
    play(ctx);
    assert.equal(ctx.sampledVoices, 2, `${name} switches back to decoded audio`);
    assert.equal(requests.length - start, prefetched ? 2 : 3, 'successful sample is reused');
  }
});

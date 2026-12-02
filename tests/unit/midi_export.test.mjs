import test from 'node:test';
import assert from 'node:assert/strict';
import { variableLength, buildMidiFile } from '../../src/midi_export.js';

test('variable-length quantities', () => {
  assert.deepEqual(variableLength(0), [0x00]);
  assert.deepEqual(variableLength(0x7f), [0x7f]);
  assert.deepEqual(variableLength(0x80), [0x81, 0x00]);
  assert.deepEqual(variableLength(0x3fff), [0xff, 0x7f]);
  assert.deepEqual(variableLength(0x200000), [0x81, 0x80, 0x80, 0x00]);
});

/** 极简解析：读出所有块与音符事件，用来检查写出的文件 */
function parse(bytes) {
  const text = (i) => String.fromCharCode(...bytes.slice(i, i + 4));
  const u32 = (i) => (bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3];
  const chunks = [];
  for (let i = 0; i < bytes.length;) {
    const length = u32(i + 4);
    chunks.push({ type: text(i), data: bytes.slice(i + 8, i + 8 + length) });
    i += 8 + length;
  }
  const readTrack = (data) => {
    const notes = [];
    let tick = 0;
    for (let i = 0; i < data.length;) {
      let delta = 0;
      let b;
      do { b = data[i++]; delta = (delta << 7) | (b & 0x7f); } while (b & 0x80);
      tick += delta;
      const status = data[i++];
      if (status === 0xff) { const type = data[i++]; const len = data[i++]; if (type === 0x2f) break; i += len; }
      else if ((status & 0xf0) === 0xc0) i += 1;
      else { notes.push({ tick, on: (status & 0xf0) === 0x90, note: data[i], velocity: data[i + 1] }); i += 2; }
    }
    return notes;
  };
  return { chunks, readTrack };
}

test('a two-track file has the expected header, tempo and notes', () => {
  const bytes = buildMidiFile([
    { name: 'Soprano', notes: [{ beat: 0, duration: 1, midi: 72 }, { beat: 1, duration: 1, midi: 72 }] },
    { name: 'Bass', notes: [{ beat: 0, duration: 2, midi: 48, velocity: 100 }] },
  ], { bpm: 120, ppq: 480 });
  const { chunks, readTrack } = parse(bytes);
  assert.deepEqual(chunks.map((c) => c.type), ['MThd', 'MTrk', 'MTrk', 'MTrk']);
  assert.deepEqual([...chunks[0].data], [0, 1, 0, 3, 0x01, 0xe0]); // 格式 1、3 条音轨、480 tick
  // 速度：120 BPM = 500000 µs = 0x07A120
  assert.deepEqual([...chunks[1].data.slice(0, 7)], [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20]);
  const soprano = readTrack(chunks[2].data);
  // 同音反复：第一个音的关音排在第二个音的开音之前
  assert.deepEqual(soprano.map((e) => [e.tick, e.on, e.note]), [[0, true, 72], [480, false, 72], [480, true, 72], [960, false, 72]]);
  assert.equal(readTrack(chunks[3].data)[0].velocity, 100);
});

const note = { beat: 0, duration: 1, midi: 60 };
const track = { notes: [note] };

test('automatic channels skip percussion and cannot wrap', () => {
  for (const count of [1, 9, 10, 15]) {
    const tracks = Array.from({ length: count }, (_, program) => ({ ...track, program }));
    const { chunks } = parse(buildMidiFile(tracks));
    chunks.slice(2).forEach(({ data }, i) => {
      const channel = i < 9 ? i : i + 1;
      assert.deepEqual([...data.slice(0, 7)], [0, 0xc0 | channel, i, 0, 0x90 | channel, 60, 102]);
    });
  }
  assert.throws(() => buildMidiFile(Array(16).fill(track)), /No free MIDI melodic channel/);
});

test('explicit channels are reserved before defaults are assigned', () => {
  const tracks = [{ ...track, program: 1 }, { ...track, channel: 9 }, { ...track, channel: 0, program: 2 }];
  const { chunks } = parse(buildMidiFile(tracks));
  assert.deepEqual(chunks.slice(2).map(({ data }) => data[1]), [0xc1, 0x99, 0xc0]);
  assert.doesNotThrow(() => buildMidiFile([...Array(15).fill(track), { ...track, channel: 9 }]));
  assert.throws(() => buildMidiFile([{ ...track, channel: 1 }, { ...track, channel: 1 }]), /assigned to multiple tracks/);
  for (const channel of [-1, 16, 1.5, NaN, Infinity, '9', null]) {
    assert.throws(() => buildMidiFile([{ ...track, channel }]), /MIDI channel/);
  }
});

test('VLQ bounds apply to deltas, independently of absolute ticks', () => {
  const max = 0x0fffffff;
  assert.deepEqual(variableLength(max), [0xff, 0xff, 0xff, 0x7f]);
  for (const value of [max + 1, -1, NaN, Infinity, 0.5]) assert.throws(() => variableLength(value), RangeError);
  const { chunks, readTrack } = parse(buildMidiFile([{ notes: [{ ...note, beat: max, duration: max }] }], { ppq: 1 }));
  assert.deepEqual(readTrack(chunks[2].data).map(({ tick }) => tick), [max, max * 2]);
  for (const invalid of [{ beat: max + 1 }, { duration: max + 1 }]) {
    assert.throws(() => buildMidiFile([{ notes: [{ ...note, ...invalid }] }], { ppq: 1 }), /delta-time/);
  }
});

test('invalid note, timing, meter and file metadata raise consistent errors', () => {
  const invalidNotes = {
    midi: [-1, 128, 60.5, NaN, Infinity, '60'],
    velocity: [-1, 128, NaN, Infinity, '0.5'],
    beat: [-1, NaN, Infinity, Number.MAX_VALUE],
    duration: [0, -1, NaN, Infinity, Number.MAX_VALUE],
  };
  for (const [property, values] of Object.entries(invalidNotes)) {
    for (const value of values) assert.throws(() => buildMidiFile([{ notes: [{ ...note, [property]: value }] }]), RangeError);
  }
  for (const program of [-1, 128, 2.5, NaN, Infinity]) assert.throws(() => buildMidiFile([{ ...track, program }]), /MIDI program/);
  for (const bpm of [-1, 0, 1, 1e9, NaN, Infinity]) assert.throws(() => buildMidiFile([track], { bpm }), RangeError);
  for (const ppq of [0, -1, 32768, 480.5, NaN, Infinity]) assert.throws(() => buildMidiFile([track], { ppq }), /MIDI PPQ/);
  for (const meter of [[], [4, 3], [4, 0], [4, 0.5], [4, '4'], [4, Infinity], [4, 2 ** 256], [256, 4], [-1, 4], [2.5, 4]]) {
    assert.throws(() => buildMidiFile([track], { meter }), /MIDI meter/);
  }
  assert.throws(() => buildMidiFile(Array(0xffff)), /MIDI track count/);
  const { chunks } = parse(buildMidiFile([track], { meter: [12, 16], ppq: 32767 }));
  assert.deepEqual([...chunks[1].data.slice(7, 15)], [0, 0xff, 0x58, 4, 12, 4, 24, 8]);
});

test('overlapping same-pitch notes retain their timestamps and valid data bytes', () => {
  const { chunks, readTrack } = parse(buildMidiFile([{ notes: [
    { ...note, duration: 2, velocity: 0 }, { ...note, beat: 1, duration: 2, velocity: 1 },
  ] }], { ppq: 10 }));
  assert.deepEqual(readTrack(chunks[2].data), [
    { tick: 0, on: true, note: 60, velocity: 1 }, { tick: 10, on: true, note: 60, velocity: 127 },
    { tick: 20, on: false, note: 60, velocity: 0 }, { tick: 30, on: false, note: 60, velocity: 0 },
  ]);
});

test('long UTF-8 track names are encoded without spreading bytes into call arguments', () => {
  const name = '譜'.repeat(50000);
  const encoded = new TextEncoder().encode(name);
  const { chunks } = parse(buildMidiFile([{ ...track, name }]));
  const prefix = [0, 0xff, 0x03, ...variableLength(encoded.length)];
  assert.deepEqual([...chunks[2].data.slice(0, prefix.length)], prefix);
  assert.deepEqual(chunks[2].data.slice(prefix.length, prefix.length + encoded.length), encoded);
});

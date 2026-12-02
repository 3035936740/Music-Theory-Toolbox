// 导出：标准 MIDI 文件（SMF，格式 1）与五线谱 PNG / SVG
// MIDI 文件结构按 MIDI Manufacturers Association《Standard MIDI Files 1.0》：
//   头块 "MThd"（长度 6：格式、音轨数、每四分音符 tick 数），每条音轨为 "MTrk" 块；
//   事件前为可变长度的 delta-time（每字节 7 位，除最后一字节外最高位为 1）；
//   速度用元事件 FF 51 03（每四分音符微秒数），音轨结束为 FF 2F 00。

const encoder = new TextEncoder();
const MAX_VLQ = 0x0fffffff;

function integerInRange(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/** 可变长度数量（VLQ） */
export function variableLength(value) {
  let v = integerInRange(value, 0, MAX_VLQ, 'MIDI delta-time or length');
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

const u32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u16 = (n) => [(n >>> 8) & 0xff, n & 0xff];

/**
 * @param {Array<{ name?: string, channel?: number, program?: number, notes: Array<{ beat: number, duration: number, midi: number, velocity?: number }> }>} tracks
 *        beat / duration 以四分音符为单位；velocity 为 0–1 或 1–127
 * @param {{ bpm?: number, ppq?: number, meter?: [number, number] }} options
 * @returns {Uint8Array}
 */
export function buildMidiFile(tracks, { bpm = 96, ppq = 480, meter = [4, 4] } = {}) {
  integerInRange(tracks.length + 1, 1, 0xffff, 'MIDI track count including conductor');
  integerInRange(ppq, 1, 0x7fff, 'MIDI PPQ');
  if (!Number.isFinite(bpm) || bpm <= 0) throw new RangeError('MIDI BPM must be positive and finite');
  const tempo = integerInRange(Math.round(60000000 / bpm), 1, 0xffffff, 'MIDI tempo in microseconds');
  if (!Array.isArray(meter) || meter.length !== 2) throw new RangeError('MIDI meter must contain a numerator and denominator');
  const numerator = integerInRange(meter[0], 1, 255, 'MIDI meter numerator');
  const exponent = Number.isFinite(meter[1]) ? Math.log2(meter[1]) : NaN;
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 255 || 2 ** exponent !== meter[1]) {
    throw new RangeError('MIDI meter denominator must be a power of two with an exponent from 0 to 255');
  }

  // Reserve explicit channels before assigning the remaining melodic channels.
  const used = new Set();
  for (const { channel } of tracks) {
    if (channel === undefined) continue;
    integerInRange(channel, 0, 15, 'MIDI channel');
    if (used.has(channel)) throw new RangeError(`MIDI channel ${channel} is assigned to multiple tracks`);
    used.add(channel);
  }
  const available = Array.from({ length: 16 }, (_, channel) => channel)
    .filter((channel) => channel !== 9 && !used.has(channel));
  if (tracks.length - used.size > available.length) throw new RangeError('No free MIDI melodic channel (maximum 15)');

  const chunk = (type, data) => {
    integerInRange(data.length, 0, 0xffffffff, 'MIDI chunk length');
    const bytes = new Uint8Array(8 + data.length);
    bytes.set(encoder.encode(type));
    bytes.set(u32(data.length), 4);
    bytes.set(data, 8);
    return bytes;
  };
  const conductor = [
    0, 0xff, 0x51, 0x03, ...u32(tempo).slice(1),
    0, 0xff, 0x58, 0x04, numerator, exponent, 24, 8,
    0, 0xff, 0x2f, 0x00,
  ];
  const trackChunks = tracks.map((track) => {
    const channel = track.channel ?? available.shift();
    const program = track.program === undefined ? undefined : integerInRange(track.program, 0, 127, 'MIDI program');
    const events = [];
    track.notes.forEach((note) => {
      integerInRange(note.midi, 0, 127, 'MIDI note');
      const raw = note.velocity === undefined ? 0.8 : note.velocity;
      if (!Number.isFinite(raw) || raw < 0 || raw > 127) throw new RangeError('MIDI velocity must be finite and from 0 to 127');
      if (!Number.isFinite(note.beat) || note.beat < 0) throw new RangeError('MIDI beat must be nonnegative and finite');
      if (!Number.isFinite(note.duration) || note.duration <= 0) throw new RangeError('MIDI duration must be positive and finite');
      const velocity = Math.max(1, Math.round(raw <= 1 ? raw * 127 : raw));
      const start = Math.round(note.beat * ppq);
      const end = Math.max(start + 1, Math.round((note.beat + note.duration) * ppq));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new RangeError('MIDI note tick exceeds the safe integer range');
      events.push({ tick: start, order: 1, bytes: [0x90 | channel, note.midi, velocity] });
      events.push({ tick: end, order: 0, bytes: [0x80 | channel, note.midi, 0] });
    });
    // 同一时刻先关音再开音，避免同音反复时被提前截断
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const data = [];
    if (track.name) {
      const name = encoder.encode(track.name);
      data.push(0, 0xff, 0x03, ...variableLength(name.length));
      for (const byte of name) data.push(byte);
    }
    if (program !== undefined) data.push(0, 0xc0 | channel, program);
    let last = 0;
    events.forEach((event) => {
      data.push(...variableLength(event.tick - last), ...event.bytes);
      last = event.tick;
    });
    data.push(0, 0xff, 0x2f, 0x00);
    return chunk('MTrk', data);
  });
  const header = chunk('MThd', [...u16(1), ...u16(tracks.length + 1), ...u16(ppq)]);
  const chunks = [header, chunk('MTrk', conductor), ...trackChunks];
  const file = new Uint8Array(chunks.reduce((length, bytes) => length + bytes.length, 0));
  let offset = 0;
  for (const bytes of chunks) {
    file.set(bytes, offset);
    offset += bytes.length;
  }
  return file;
}

/** 浏览器下载文件 */
export function downloadBlob(name, data, type) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadMidi(name, tracks, options) {
  downloadBlob(name.endsWith('.mid') ? name : `${name}.mid`, buildMidiFile(tracks, options), 'audio/midi');
}

// ---------- 五线谱导出 ----------
// 独立的 SVG 文件读不到页面 CSS，这里内嵌一份打印用的样式（白底黑字）
const PRINT_STYLE = `
  .score-staff { stroke: #555; stroke-width: .65; }
  .score-barline, .score-ledger, .score-stem { stroke: #111; stroke-width: 1; fill: none; }
  .score-note { fill: #111; stroke: #111; stroke-width: 1; }
  .score-note.hollow { fill: #fff; stroke-width: 1.4; }
  .score-clef { fill: #111; font: 34px serif; }
  .score-meter { fill: #111; font: 700 15px serif; }
  .score-accidental { fill: #111; font: 15px serif; }
  .score-rest { fill: #111; font: 22px serif; }
  .score-chord { fill: #111; font: 600 14px sans-serif; }
  .score-part, .score-bar-number { fill: #666; font: 11px sans-serif; }
  .staff-mark { fill: #444; font: 11px sans-serif; }
  .staff-mark.is-error { fill: #b3363a; } .staff-mark.is-dissonant { fill: #9c650d; } .staff-mark.is-perfect { fill: #2b45c4; }
`;

export function standaloneSvg(svg) {
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('style');
  clone.querySelectorAll('.is-playing').forEach((node) => node.classList.remove('is-playing'));
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = PRINT_STYLE;
  const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  ['x', 'y'].forEach((k) => background.setAttribute(k, '0'));
  background.setAttribute('width', '100%');
  background.setAttribute('height', '100%');
  background.setAttribute('fill', '#fff');
  clone.insertBefore(background, clone.firstChild);
  clone.insertBefore(style, clone.firstChild);
  return new XMLSerializer().serializeToString(clone);
}

export function downloadSvg(name, svg) {
  downloadBlob(`${name}.svg`, standaloneSvg(svg), 'image/svg+xml');
}

/** SVG → PNG（2 倍分辨率）；在 file:// 等受限环境失败时返回 false */
export function downloadPng(name, svg, scale = 2) {
  return new Promise((resolve) => {
    const width = Number(svg.getAttribute('width')) || svg.viewBox?.baseVal?.width || 600;
    const height = Number(svg.getAttribute('height')) || svg.viewBox?.baseVal?.height || 200;
    const image = new Image();
    const url = URL.createObjectURL(new Blob([standaloneSvg(svg)], { type: 'image/svg+xml' }));
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (!blob) { resolve(false); return; }
          downloadBlob(`${name}.png`, blob, 'image/png');
          resolve(true);
        }, 'image/png');
      } catch (_) {
        URL.revokeObjectURL(url);
        resolve(false);
      }
    };
    image.onerror = () => { URL.revokeObjectURL(url); resolve(false); };
    image.src = url;
  });
}

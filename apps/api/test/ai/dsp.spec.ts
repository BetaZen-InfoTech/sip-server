import { DspError, applyGainDb, encodeWav, fromBigEndian, fromLittleEndian, goertzelPower, mixInto, parseWav, resample, rmsDbfs, StreamResampler, toBigEndian, toLittleEndian } from '../../src/ai/media/dsp';

const tone = (freq: number, rate: number, ms: number, amp = 12000): Int16Array => {
  const n = Math.round((rate * ms) / 1000);
  const s = new Int16Array(n);
  for (let i = 0; i < n; i++) s[i] = Math.round(amp * Math.sin((2 * Math.PI * freq * i) / rate));
  return s;
};
const ratio = (x: Int16Array, rate: number, f: number) => {
  const ms = x.reduce((a, v) => a + (v / 32768) ** 2, 0) / x.length;
  return (2 * goertzelPower(x, rate, f)) / ms;
};

function wav(opts: { rate: number; channels: number; bits: 8 | 16 | 24 | 32; float?: boolean; frames: number; extensible?: boolean; value?: (i: number, c: number) => number }): Buffer {
  const bytes = opts.bits / 8;
  const data = Buffer.alloc(opts.frames * opts.channels * bytes);
  for (let i = 0; i < opts.frames; i++)
    for (let c = 0; c < opts.channels; c++) {
      const v = opts.value ? opts.value(i, c) : Math.sin((2 * Math.PI * 440 * i) / opts.rate) * 0.5;
      const o = (i * opts.channels + c) * bytes;
      if (opts.float) data.writeFloatLE(v, o);
      else if (opts.bits === 8) data[o] = Math.round(v * 127) + 128;
      else if (opts.bits === 16) data.writeInt16LE(Math.round(v * 32767), o);
      else data.writeIntLE(Math.round(v * 8388607), o, 3);
    }
  const fmtSize = opts.extensible ? 40 : 16;
  const h = Buffer.alloc(12 + 8 + fmtSize + 8);
  h.write('RIFF', 0);
  h.writeUInt32LE(h.length - 8 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(fmtSize, 16);
  h.writeUInt16LE(opts.extensible ? 0xfffe : opts.float ? 3 : 1, 20);
  h.writeUInt16LE(opts.channels, 22);
  h.writeUInt32LE(opts.rate, 24);
  h.writeUInt32LE(opts.rate * opts.channels * bytes, 28);
  h.writeUInt16LE(opts.channels * bytes, 32);
  h.writeUInt16LE(opts.bits, 34);
  let p = 36;
  if (opts.extensible) {
    h.writeUInt16LE(22, 36);
    h.writeUInt16LE(opts.bits, 38);
    h.writeUInt32LE(3, 40);
    h.writeUInt16LE(opts.float ? 3 : 1, 44);
    p = 36 + 24;
  }
  h.write('data', p);
  h.writeUInt32LE(data.length, p + 4);
  return Buffer.concat([h, data]);
}

describe('resampling', () => {
  it('keeps the frequency of a tone when converting 8k to 16k and 16k to 8k', () => {
    const up = resample(tone(1000, 8000, 500), 8000, 16000);
    expect(up.length).toBeGreaterThan(7900);
    expect(up.length).toBeLessThan(8100);
    expect(ratio(up.subarray(400, 7600), 16000, 1000)).toBeGreaterThan(0.95);
    const down = resample(tone(1000, 16000, 500), 16000, 8000);
    expect(ratio(down.subarray(200, 3800), 8000, 1000)).toBeGreaterThan(0.95);
  });

  it('converts 24k to 16k and back without losing the tone', () => {
    const a = resample(tone(800, 24000, 400), 24000, 16000);
    expect(ratio(a.subarray(300, 6000), 16000, 800)).toBeGreaterThan(0.95);
    const b = resample(a, 16000, 24000);
    expect(ratio(b.subarray(400, 9000), 24000, 800)).toBeGreaterThan(0.93);
  });

  it('attenuates content above the output Nyquist frequency (anti-aliasing bound)', () => {
    // 6 kHz at 16 kHz would alias to 2 kHz when decimated to 8 kHz without a filter.
    const down = resample(tone(6000, 16000, 500), 16000, 8000);
    const body = down.subarray(200, 3800);
    const rms = Math.sqrt(body.reduce((a, v) => a + v * v, 0) / body.length);
    expect(rms).toBeLessThan(12000 / Math.SQRT2 / 20); // at least 26 dB down
  });

  it('is seamless across chunk boundaries', () => {
    const sig = tone(1000, 16000, 600);
    const whole = resample(sig, 16000, 24000);
    const r = new StreamResampler(16000, 24000);
    const parts: Int16Array[] = [];
    for (let i = 0; i < sig.length; i += 333) parts.push(r.push(sig.subarray(i, i + 333)));
    parts.push(r.flush());
    const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    expect(Math.abs(out.length - whole.length)).toBeLessThanOrEqual(2);
    for (let i = 100; i < 8000; i += 97) expect(Math.abs(out[i]! - whole[i]!)).toBeLessThanOrEqual(2);
  });

  it('returns a copy when the rates are equal', () => {
    const s = tone(500, 16000, 20);
    const o = resample(s, 16000, 16000);
    expect(o).not.toBe(s);
    expect(Array.from(o)).toEqual(Array.from(s));
  });
});

describe('WAV', () => {
  it.each([
    ['8 kHz 16-bit mono', { rate: 8000, channels: 1, bits: 16 as const, frames: 800 }],
    ['16 kHz 16-bit mono', { rate: 16000, channels: 1, bits: 16 as const, frames: 1600 }],
    ['44.1 kHz stereo', { rate: 44100, channels: 2, bits: 16 as const, frames: 4410 }],
    ['8-bit', { rate: 8000, channels: 1, bits: 8 as const, frames: 800 }],
    ['24-bit', { rate: 16000, channels: 1, bits: 24 as const, frames: 1600 }],
    ['32-bit float', { rate: 16000, channels: 1, bits: 32 as const, float: true, frames: 1600 }],
    ['extensible PCM', { rate: 16000, channels: 1, bits: 16 as const, frames: 1600, extensible: true }],
  ])('parses %s', (_n, o) => {
    const w = parseWav(wav(o));
    expect(w.sampleRate).toBe(o.rate);
    expect(w.samples.length).toBe(o.frames);
    expect(w.durationMs).toBe(Math.round((o.frames * 1000) / o.rate));
    expect(Math.max(...Array.from(w.samples.subarray(0, 200)).map(Math.abs))).toBeGreaterThan(8000);
  });

  it('downmixes stereo by averaging', () => {
    const w = parseWav(wav({ rate: 16000, channels: 2, bits: 16, frames: 100, value: (_i, c) => (c === 0 ? 0.5 : -0.5) }));
    expect(Math.max(...Array.from(w.samples).map(Math.abs))).toBeLessThan(5);
  });

  it('round-trips through encodeWav', () => {
    const s = tone(700, 16000, 100);
    const w = parseWav(encodeWav(s, 16000));
    expect(Array.from(w.samples)).toEqual(Array.from(s));
  });

  it('rejects bad input with typed errors', () => {
    expect(() => parseWav(Buffer.from('not a wav file at all, definitely not riff'))).toThrow(DspError);
    const bad = wav({ rate: 16000, channels: 1, bits: 16, frames: 100 });
    bad.write('XXXX', 8);
    expect(() => parseWav(bad)).toThrow(/RIFF/);
    const mp3ish = wav({ rate: 16000, channels: 1, bits: 16, frames: 100 });
    mp3ish.writeUInt16LE(85, 20);
    expect(() => parseWav(mp3ish)).toThrow(expect.objectContaining({ code: 'wav_unsupported' }));
    expect(() => parseWav(wav({ rate: 96000, channels: 1, bits: 16, frames: 100 }))).toThrow(expect.objectContaining({ code: 'wav_unsupported' }));
    expect(() => parseWav(wav({ rate: 16000, channels: 3, bits: 16, frames: 100 }))).toThrow(expect.objectContaining({ code: 'wav_unsupported' }));
  });
});

describe('helpers', () => {
  it('converts byte orders both ways', () => {
    const s = Int16Array.from([0, 1, -1, 32767, -32768, 12345]);
    expect(Array.from(fromBigEndian(toBigEndian(s)))).toEqual(Array.from(s));
    expect(Array.from(fromLittleEndian(toLittleEndian(s)))).toEqual(Array.from(s));
    expect(toBigEndian(Int16Array.of(0x0102)).equals(Buffer.from([1, 2]))).toBe(true);
    expect(toLittleEndian(Int16Array.of(0x0102)).equals(Buffer.from([2, 1]))).toBe(true);
    expect(fromLittleEndian(toBigEndian(Int16Array.of(0x0102)))[0]).toBe(0x0201);
  });

  it('measures level in dBFS', () => {
    expect(rmsDbfs(new Int16Array(100))).toBe(-120);
    expect(rmsDbfs(tone(1000, 16000, 100, 32767))).toBeCloseTo(-3.01, 0);
    expect(rmsDbfs(applyGainDb(tone(1000, 16000, 100, 20000), -20))).toBeCloseTo(rmsDbfs(tone(1000, 16000, 100, 20000)) - 20, 0);
  });

  it('mixes with saturation', () => {
    const a = Int16Array.of(30000, -30000, 100);
    mixInto(a, Int16Array.of(30000, -30000, 50));
    expect(Array.from(a)).toEqual([32767, -32768, 150]);
  });

  it('Goertzel finds the tone and rejects other frequencies', () => {
    const s = tone(1000, 16000, 200, 16000);
    expect(ratio(s, 16000, 1000)).toBeGreaterThan(0.98);
    expect(ratio(s, 16000, 2300)).toBeLessThan(0.02);
    expect(goertzelPower(new Int16Array(0), 16000, 1000)).toBe(0);
  });
});

/** Pure audio helpers (no I/O). Used by the media worker, the prompt store and the post-call jobs. */

export class DspError extends Error {
  override readonly name = 'DspError';
  constructor(
    readonly code: 'wav_invalid' | 'wav_unsupported' | 'too_long',
    message: string,
  ) {
    super(message);
  }
}

const MAX_WAV_SECONDS = 4 * 3600;

export interface ParsedWav {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  samples: Int16Array;
  durationMs: number;
}

/** RIFF/WAVE PCM 8/16/24-bit int or 32-bit float, 1-2 channels (downmixed), 8-48 kHz; also WAVE_FORMAT_EXTENSIBLE PCM. */
export function parseWav(buf: Buffer): ParsedWav {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new DspError('wav_invalid', 'not a RIFF/WAVE file');
  let pos = 12;
  let fmt: { tag: number; channels: number; rate: number; bits: number } | null = null;
  let data: Buffer | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    let size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (body + size > buf.length) {
      if (id !== 'data') throw new DspError('wav_invalid', 'truncated chunk');
      size = buf.length - body; // streamed files may carry a wrong size; accept what is there
    }
    if (id === 'fmt ') {
      if (size < 16) throw new DspError('wav_invalid', 'fmt chunk too short');
      let tag = buf.readUInt16LE(body);
      const channels = buf.readUInt16LE(body + 2);
      const rate = buf.readUInt32LE(body + 4);
      const bits = buf.readUInt16LE(body + 14);
      if (tag === 0xfffe) {
        if (size < 26) throw new DspError('wav_invalid', 'extensible fmt chunk too short');
        tag = buf.readUInt16LE(body + 24); // sub-format GUID starts with the format tag
      }
      fmt = { tag, channels, rate, bits };
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
      break;
    }
    pos = body + size + (size & 1);
  }
  if (!fmt) throw new DspError('wav_invalid', 'missing fmt chunk');
  if (!data) throw new DspError('wav_invalid', 'missing data chunk');
  if (fmt.channels < 1 || fmt.channels > 2) throw new DspError('wav_unsupported', 'only mono or stereo is supported');
  if (fmt.rate < 8000 || fmt.rate > 48000) throw new DspError('wav_unsupported', 'sample rate must be 8-48 kHz');
  const isFloat = fmt.tag === 3;
  if (!(fmt.tag === 1 || isFloat)) throw new DspError('wav_unsupported', 'only PCM or float WAV is supported');
  if (isFloat ? fmt.bits !== 32 : ![8, 16, 24].includes(fmt.bits)) throw new DspError('wav_unsupported', `${fmt.bits}-bit ${isFloat ? 'float' : 'PCM'} is not supported`);
  const bytes = fmt.bits / 8;
  const frames = Math.floor(data.length / (bytes * fmt.channels));
  if (frames / fmt.rate > MAX_WAV_SECONDS) throw new DspError('too_long', 'audio is too long');
  const out = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    let acc = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const o = (i * fmt.channels + c) * bytes;
      let v: number; // normalised to -1..1
      if (isFloat) v = data.readFloatLE(o);
      else if (fmt.bits === 8) v = (data[o]! - 128) / 128;
      else if (fmt.bits === 16) v = data.readInt16LE(o) / 32768;
      else v = data.readIntLE(o, 3) / 8388608;
      acc += v;
    }
    const m = Math.max(-1, Math.min(1, acc / fmt.channels));
    out[i] = Math.round(m < 0 ? m * 32768 : m * 32767);
  }
  return { sampleRate: fmt.rate, channels: fmt.channels, bitsPerSample: fmt.bits, samples: out, durationMs: Math.round((frames * 1000) / fmt.rate) };
}

/** 16-bit mono PCM WAV. */
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataLen = samples.length * 2;
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + dataLen, 4);
  b.write('WAVEfmt ', 8, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(samples[i]!, 44 + i * 2);
  return b;
}

// ---------------------------------------------------------------------------- resampling (windowed sinc)

const TAPS = 16; // half-width in input samples at the cutoff scale

function sinc(x: number): number {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}
/** Blackman window over [-1, 1]. */
function blackman(t: number): number {
  if (t <= -1 || t >= 1) return 0;
  const a = (t + 1) / 2; // 0..1
  return 0.42 - 0.5 * Math.cos(2 * Math.PI * a) + 0.08 * Math.cos(4 * Math.PI * a);
}

function clip16(v: number): number {
  return v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
}

/** Resamples a whole buffer. The cutoff is the lower of the two Nyquist frequencies, so down-sampling is anti-aliased. */
export function resample(input: Int16Array, inRate: number, outRate: number): Int16Array {
  if (inRate === outRate) return input.slice();
  const r = new StreamResampler(inRate, outRate);
  const a = r.push(input);
  const b = r.flush();
  const out = new Int16Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Streaming windowed-sinc resampler. Output sample k sits at input time k*inRate/outRate. A tail of
 * input is kept between chunks so chunk boundaries are seamless; `flush` pads with zeros.
 */
export class StreamResampler {
  private readonly step: number; // input samples per output sample
  private readonly fc: number; // cutoff relative to the input rate (cycles per input sample)
  private readonly half: number; // kernel half-width in input samples
  private buf: Float32Array = new Float32Array(0);
  private base = 0; // input index of buf[0]
  private pos = 0; // input time of the next output sample
  private started = false;

  constructor(
    private readonly inRate: number,
    private readonly outRate: number,
  ) {
    this.step = inRate / outRate;
    this.fc = 0.5 * Math.min(1, outRate / inRate) * 0.95;
    this.half = Math.ceil(TAPS / Math.min(1, outRate / inRate));
  }

  private produce(final: boolean): Int16Array {
    const out: number[] = [];
    const end = this.base + this.buf.length;
    const limit = final ? end + this.half : end;
    for (;;) {
      const t = this.pos;
      if (!final && t + this.half >= end) break;
      if (final && t >= end) break;
      if (t >= limit) break;
      const lo = Math.ceil(t - this.half);
      const hi = Math.floor(t + this.half);
      let acc = 0;
      let norm = 0;
      for (let n = lo; n <= hi; n++) {
        const w = 2 * this.fc * sinc(2 * this.fc * (n - t)) * blackman((n - t) / this.half);
        norm += w;
        const idx = n - this.base;
        if (idx >= 0 && idx < this.buf.length) acc += w * this.buf[idx]!;
      }
      out.push(clip16(norm !== 0 ? acc / norm : 0));
      this.pos += this.step;
    }
    // drop input that can no longer be reached
    const keepFrom = Math.floor(this.pos - this.half) - 1;
    const drop = keepFrom - this.base;
    if (drop > 0 && drop <= this.buf.length) {
      this.buf = this.buf.slice(drop);
      this.base += drop;
    }
    return Int16Array.from(out);
  }

  push(chunk: Int16Array): Int16Array {
    if (this.inRate === this.outRate) return chunk.slice();
    if (!this.started) this.started = true;
    const next = new Float32Array(this.buf.length + chunk.length);
    next.set(this.buf, 0);
    for (let i = 0; i < chunk.length; i++) next[this.buf.length + i] = chunk[i]!;
    this.buf = next;
    return this.produce(false);
  }

  flush(): Int16Array {
    if (this.inRate === this.outRate) return new Int16Array(0);
    // Only emit samples that fall inside the real signal; zero padding supplies the kernel tail.
    const res = this.produce(true);
    this.buf = new Float32Array(0);
    return res;
  }
}

// ---------------------------------------------------------------------------- byte order

export function fromBigEndian(b: Buffer): Int16Array {
  const n = b.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16BE(i * 2);
  return out;
}
export function toBigEndian(s: Int16Array): Buffer {
  const b = Buffer.alloc(s.length * 2);
  for (let i = 0; i < s.length; i++) b.writeInt16BE(s[i]!, i * 2);
  return b;
}
export function fromLittleEndian(b: Buffer): Int16Array {
  const n = b.length >> 1;
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = b.readInt16LE(i * 2);
  return out;
}
export function toLittleEndian(s: Int16Array): Buffer {
  const b = Buffer.alloc(s.length * 2);
  for (let i = 0; i < s.length; i++) b.writeInt16LE(s[i]!, i * 2);
  return b;
}

// ---------------------------------------------------------------------------- measurement and mixing

/** RMS level in dBFS (full-scale sine = -3.01). Silence returns -120. */
export function rmsDbfs(frame: Int16Array): number {
  if (frame.length === 0) return -120;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i]! / 32768;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / frame.length);
  return rms < 1e-6 ? -120 : 20 * Math.log10(rms);
}

export function applyGainDb(s: Int16Array, db: number): Int16Array {
  const g = Math.pow(10, db / 20);
  const out = new Int16Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = clip16(s[i]! * g);
  return out;
}

/** Adds `add` into `target` with saturation (over the shorter length). */
export function mixInto(target: Int16Array, add: Int16Array): void {
  const n = Math.min(target.length, add.length);
  for (let i = 0; i < n; i++) target[i] = clip16(target[i]! + add[i]!);
}

/** Squared magnitude of one frequency, normalised by length (a pure full-scale tone gives about 0.25 * amplitude^2). */
export function goertzelPower(samples: Int16Array, sampleRate: number, freq: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  const w = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i]! / 32768 + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return power / (n * n);
}

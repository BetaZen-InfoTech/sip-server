import { FRAME_SAMPLES, Pacer } from '../../src/ai/media/pacer';
import { Vad } from '../../src/ai/media/vad';

const frame = (amp: number): Int16Array => {
  const f = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < f.length; i++) f[i] = Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / 16000)) + Math.round((Math.sin(i * 12.9898) * 43758.5453 % 1) * amp * 0.01);
  return f;
};

describe('Vad', () => {
  const run = (v: Vad, amp: number, frames: number) => Array.from({ length: frames }, () => v.push(frame(amp)));

  it('detects speech start after three loud frames and ends after the configured silence', () => {
    const v = new Vad({ endSilenceMs: 400 });
    expect(run(v, 5, 60).every((e) => e === null)).toBe(true); // learn a low floor
    const loud = run(v, 8000, 5);
    expect(loud.indexOf('speech_start')).toBe(2);
    expect(v.speaking).toBe(true);
    const quiet = run(v, 5, 30);
    expect(quiet.filter((e) => e === 'speech_end')).toHaveLength(1);
    expect(quiet.indexOf('speech_end')).toBe(19); // 20 frames x 20 ms = 400 ms
  });

  it('ignores short bursts', () => {
    const v = new Vad({ endSilenceMs: 400 });
    run(v, 5, 60);
    expect(run(v, 8000, 2).every((e) => e === null)).toBe(true);
    run(v, 5, 10);
    expect(v.speaking).toBe(false);
  });

  it('raises both thresholds while the far side speaks (echo guard)', () => {
    let raise = 0;
    const v = new Vad({ endSilenceMs: 400, raiseDb: () => raise });
    run(v, 5, 60);
    raise = 30;
    expect(run(v, 600, 10).every((e) => e === null)).toBe(true); // about -32 dBFS: below floor + 12 + 30
    raise = 0;
    expect(run(v, 600, 5)).toContain('speech_start');
  });
});

describe('Pacer', () => {
  const mk = (lead = 60) => {
    const sent: number[] = [];
    let t = 0;
    const p = new Pacer({ send: () => sent.push(t), leadMs: lead });
    return { p, sent, at: (now: number) => ((t = now), p.tick(now)) };
  };
  const pcm = (frames: number) => new Int16Array(FRAME_SAMPLES * frames).fill(1000);

  it('sends frames on a 20 ms grid, up to the lead ahead of time', () => {
    const { p, sent, at } = mk(60);
    p.enqueue(pcm(10));
    at(1000);
    expect(sent).toHaveLength(4); // due at 1000, 1020, 1040, 1060 (<= now + lead)
    at(1100);
    expect(sent).toHaveLength(9); // due up to 1160
    at(1300);
    expect(sent).toHaveLength(10);
  });

  it('catches up after a late tick instead of drifting', () => {
    const { p, sent, at } = mk(0);
    p.enqueue(pcm(10));
    at(0);
    expect(sent).toHaveLength(1);
    at(100); // 5 frames were due
    expect(sent).toHaveLength(6);
  });

  it('flush drops the queue and reports the played milliseconds', () => {
    const { p, sent, at } = mk(0);
    p.enqueue(pcm(10));
    at(0);
    at(40);
    expect(sent).toHaveLength(3);
    expect(p.flush()).toBe(60);
    at(500);
    expect(sent).toHaveLength(3);
    expect(p.busy()).toBe(false);
  });

  it('emits silence only while a stream is open and counts underruns', () => {
    const { p, sent, at } = mk(0);
    at(0);
    expect(sent).toHaveLength(0);
    p.openStream();
    at(100);
    at(160);
    expect(sent.length).toBeGreaterThanOrEqual(3);
    expect(p.underruns).toBeGreaterThan(0);
    p.closeStream();
    const n = sent.length;
    at(300);
    expect(sent).toHaveLength(n);
  });

  it('idle silence is not an underrun', () => {
    const { p, at } = mk(0);
    p.openStream(true);
    at(0);
    at(200);
    expect(p.underruns).toBe(0);
  });

  it('mixes the second signal into every frame', () => {
    const out: Int16Array[] = [];
    const p = new Pacer({ send: (f) => out.push(f), leadMs: 0 });
    p.setMixer(() => new Int16Array(FRAME_SAMPLES).fill(50));
    p.enqueue(pcm(1));
    p.tick(0);
    expect(out[0]![0]).toBe(1050);
  });

  it('caps the queue', () => {
    const p = new Pacer({ send: () => undefined, maxQueueMs: 100 });
    p.enqueue(pcm(20));
    expect(p.queuedMs()).toBe(100);
    expect(p.dropped).toBe(15);
  });
});

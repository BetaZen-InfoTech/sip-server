import { createSocket } from 'node:dgram';
import { MediaEngine, type EngineSession } from '../../src/ai/media/media-engine';
import type { WorkerToMain } from '../../src/ai/media/protocol';
import { buildRtp, parseRtp } from '../../src/ai/media/rtp';
import { toBigEndian } from '../../src/ai/media/dsp';

const PORTS = { portMin: 41000, portMax: 41019 };

describe('MediaEngine over loopback UDP', () => {
  const msgs: WorkerToMain[] = [];
  let engine: MediaEngine;
  let sessions: { legs: unknown[]; stopped: string[] }[] = [];
  const sessionFor = (legs: unknown[]): EngineSession => {
    const rec = { legs, stopped: [] as string[] };
    sessions.push(rec);
    return { stop: (r) => void rec.stopped.push(r ?? ''), stats: () => ({ turns: 2 }) };
  };
  const waitFor = async <T>(fn: () => T | undefined, ms = 3000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  beforeEach(() => {
    msgs.length = 0;
    sessions = [];
    engine = new MediaEngine({ emit: (m) => void msgs.push(m), createAgent: (_k, legs) => sessionFor(legs), createTranslation: (_k, legs) => sessionFor(legs), tickMs: 5 });
    engine.start();
  });
  afterEach(() => engine.stop());

  it('opens a socket on loopback inside the configured range and releases it on close', async () => {
    await engine.handle({ t: 'open', key: 'k1', sockets: 1, ...PORTS, byteOrder: 'be', leadMs: 0 });
    const opened = msgs.find((m) => m.t === 'opened') as Extract<WorkerToMain, { t: 'opened' }>;
    expect(opened.ports).toHaveLength(1);
    expect(opened.ports[0]).toBeGreaterThanOrEqual(PORTS.portMin);
    expect(opened.ports[0]).toBeLessThanOrEqual(PORTS.portMax);
    expect(engine.openKeys).toBe(1);
    await engine.handle({ t: 'close', key: 'k1' });
    const closed = msgs.find((m) => m.t === 'closed') as Extract<WorkerToMain, { t: 'closed' }>;
    expect(closed.key).toBe('k1');
    expect(engine.openKeys).toBe(0);
  });

  it('answers ai_capacity when the range is exhausted and a duplicate key is refused', async () => {
    await engine.handle({ t: 'open', key: 'a', sockets: 2, portMin: 41030, portMax: 41031, byteOrder: 'be', leadMs: 0 });
    await engine.handle({ t: 'open', key: 'b', sockets: 1, portMin: 41030, portMax: 41031, byteOrder: 'be', leadMs: 0 });
    const err = msgs.find((m) => m.t === 'error') as Extract<WorkerToMain, { t: 'error' }>;
    expect(err).toMatchObject({ key: 'b', code: 'ai_capacity', fatal: true });
    await engine.handle({ t: 'open', key: 'a', sockets: 1, ...PORTS, byteOrder: 'be', leadMs: 0 });
    expect(msgs.filter((m) => m.t === 'error').pop()).toMatchObject({ key: 'a', code: 'duplicate' });
  });

  it('delivers a frame sent by the fake Asterisk to the session and sends paced audio back', async () => {
    await engine.handle({ t: 'open', key: 'k2', sockets: 1, ...PORTS, byteOrder: 'be', leadMs: 0 });
    const port = (msgs.find((m) => m.t === 'opened') as Extract<WorkerToMain, { t: 'opened' }>).ports[0]!;
    const ast = createSocket('udp4');
    await new Promise<void>((r) => ast.bind(0, '127.0.0.1', r));
    const astPort = ast.address().port;
    const back: Buffer[] = [];
    ast.on('message', (m) => back.push(m));
    await engine.handle({ t: 'bind', key: 'k2', asterisk: [{ addr: '127.0.0.1', port: astPort }] });
    await engine.handle({ t: 'startAgent', key: 'k2', config: {} as never });
    const leg = sessions[0]!.legs[0] as import('../../src/ai/media/media-engine').Leg;
    const got: Int16Array[] = [];
    leg.onFrame((f) => got.push(f));
    const pcm = new Int16Array(320).fill(1234);
    ast.send(buildRtp({ payloadType: 118, marker: false, seq: 1, timestamp: 0, ssrc: 99, payload: toBigEndian(pcm) }), port, '127.0.0.1');
    await waitFor(() => (got.length ? got : undefined));
    expect(got[0]![0]).toBe(1234);
    leg.pacer.enqueue(new Int16Array(640).fill(-500));
    await waitFor(() => (back.length >= 2 ? back : undefined));
    const p = parseRtp(back[0]!)!;
    expect(p.payloadType).toBe(118);
    expect(p.payload.readInt16BE(0)).toBe(-500);
    ast.close();
  });

  it('never transmits before the first inbound packet', async () => {
    await engine.handle({ t: 'open', key: 'k3', sockets: 1, ...PORTS, byteOrder: 'be', leadMs: 0 });
    const ast = createSocket('udp4');
    await new Promise<void>((r) => ast.bind(0, '127.0.0.1', r));
    let any = 0;
    ast.on('message', () => void any++);
    await engine.handle({ t: 'bind', key: 'k3', asterisk: [{ addr: '127.0.0.1', port: ast.address().port }] });
    await engine.handle({ t: 'startAgent', key: 'k3', config: {} as never });
    (sessions[0]!.legs[0] as import('../../src/ai/media/media-engine').Leg).pacer.enqueue(new Int16Array(640));
    await new Promise((r) => setTimeout(r, 150));
    expect(any).toBe(0);
    ast.close();
  });

  it('close stops the session and reports its statistics', async () => {
    await engine.handle({ t: 'open', key: 'k4', sockets: 2, ...PORTS, byteOrder: 'be', leadMs: 0 });
    await engine.handle({ t: 'startTranslation', key: 'k4', config: {} as never });
    await engine.handle({ t: 'close', key: 'k4' });
    expect(sessions[0]!.stopped).toEqual(['close']);
    const closed = msgs.find((m) => m.t === 'closed') as Extract<WorkerToMain, { t: 'closed' }>;
    expect(closed.stats.turns).toBe(2);
  });
});

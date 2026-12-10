import { createSocket, type Socket } from 'node:dgram';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fromBigEndian, fromLittleEndian, goertzelPower, toBigEndian, toLittleEndian } from './dsp';
import { FRAME_SAMPLES, Pacer } from './pacer';
import type { MainToWorker, SessionStats, WorkerToMain } from './protocol';
import { RtpReceiver, RtpSender } from './rtp';

/** One loopback RTP socket towards an Asterisk External Media channel. */
export class Leg {
  readonly rx: RtpReceiver;
  readonly tx = new RtpSender(FRAME_SAMPLES);
  readonly pacer: Pacer;
  private ast: { addr: string; port: number } | null = null;
  private carry: Int16Array = new Int16Array(0);
  private listeners: ((frame: Int16Array) => void)[] = [];
  txFrames = 0;
  rxFrames = 0;

  constructor(
    readonly sock: Socket,
    readonly port: number,
    private byteOrder: 'be' | 'le',
    leadMs: number,
  ) {
    this.rx = new RtpReceiver({ expectedAddress: '127.0.0.1', expectedPort: null });
    this.pacer = new Pacer({ leadMs, send: (f) => this.sendFrame(f) });
    sock.on('message', (msg, rinfo) => this.onDatagram(msg, rinfo.address, rinfo.port));
    sock.on('error', () => undefined);
  }

  bind(addr: string, port: number): void {
    this.ast = { addr, port };
    this.rx.setExpected(port);
  }
  setByteOrder(o: 'be' | 'le'): void {
    this.byteOrder = o;
  }
  onFrame(fn: (frame: Int16Array) => void): void {
    this.listeners.push(fn);
  }
  clearListeners(): void {
    this.listeners = [];
  }

  private onDatagram(msg: Buffer, addr: string, port: number): void {
    for (const payload of this.rx.push(msg, addr, port)) {
      const s = this.byteOrder === 'be' ? fromBigEndian(payload) : fromLittleEndian(payload);
      let data = s;
      if (this.carry.length) {
        data = new Int16Array(this.carry.length + s.length);
        data.set(this.carry, 0);
        data.set(s, this.carry.length);
      }
      let i = 0;
      for (; i + FRAME_SAMPLES <= data.length; i += FRAME_SAMPLES) {
        const f = data.slice(i, i + FRAME_SAMPLES);
        this.rxFrames++;
        for (const l of this.listeners) l(f);
      }
      this.carry = data.slice(i);
    }
  }

  private sendFrame(frame: Int16Array): void {
    const pt = this.rx.payloadType;
    if (!this.ast || pt === null) return; // never transmit before the first inbound packet (mirror its payload type)
    const payload = this.byteOrder === 'be' ? toBigEndian(frame) : toLittleEndian(frame);
    this.sock.send(this.tx.frame(payload, pt), this.ast.port, this.ast.addr);
    this.txFrames++;
  }

  close(): void {
    try {
      this.sock.close();
    } catch {
      /* closed */
    }
  }
}

export interface EngineSession {
  start?(): void;
  stop(reason?: string): void;
  stats(): Partial<SessionStats>;
}

interface Slot {
  legs: Leg[];
  session: EngineSession | null;
  openedAt: number;
}

export interface EngineOptions {
  emit: (m: WorkerToMain) => void;
  /** Builds the running session for a key (agent or translation); injected so the engine stays provider-free. */
  createAgent: (key: string, legs: Leg[], cfg: Extract<MainToWorker, { t: 'startAgent' }>['config']) => EngineSession;
  createTranslation: (key: string, legs: Leg[], cfg: Extract<MainToWorker, { t: 'startTranslation' }>['config']) => EngineSession;
  tickMs?: number;
}

export class MediaEngine {
  private readonly slots = new Map<string, Slot>();
  private timer: NodeJS.Timeout | null = null;
  private metricsTimer: NodeJS.Timeout | null = null;
  private readonly loop = monitorEventLoopDelay({ resolution: 10 });
  private readonly used = new Set<number>();

  constructor(private readonly o: EngineOptions) {}

  start(): void {
    if (this.timer) return;
    this.loop.enable();
    this.timer = setInterval(() => {
      const now = performance.now();
      for (const s of this.slots.values()) for (const l of s.legs) l.pacer.tick(now);
    }, this.o.tickMs ?? 10);
    this.metricsTimer = setInterval(() => {
      const lagMax = this.loop.max / 1e6;
      const lagP99 = this.loop.percentile(99) / 1e6;
      this.loop.reset();
      for (const [key, s] of this.slots) this.o.emit({ t: 'metrics', key, lagMaxMs: Math.round(lagMax), lagP99Ms: Math.round(lagP99), underruns: s.legs.reduce((n, l) => n + l.pacer.underruns, 0) });
    }, 5000);
    this.timer.unref();
    this.metricsTimer.unref();
  }

  stop(): void {
    for (const k of [...this.slots.keys()]) this.closeKey(k);
    if (this.timer) clearInterval(this.timer);
    if (this.metricsTimer) clearInterval(this.metricsTimer);
    this.timer = this.metricsTimer = null;
    this.loop.disable();
  }

  get openKeys(): number {
    return this.slots.size;
  }

  private bindSocket(min: number, max: number): Promise<{ sock: Socket; port: number }> {
    const size = max - min + 1;
    const startAt = Math.floor(Math.random() * size);
    const attempt = (i: number): Promise<{ sock: Socket; port: number }> => {
      if (i >= size) return Promise.reject(Object.assign(new Error('no free media port'), { code: 'EXHAUSTED' }));
      const port = min + ((startAt + i) % size);
      if (this.used.has(port)) return attempt(i + 1);
      return new Promise((resolve, reject) => {
        const sock = createSocket({ type: 'udp4', reuseAddr: false });
        const onErr = (e: NodeJS.ErrnoException) => {
          sock.close();
          if (e.code === 'EADDRINUSE' || e.code === 'EACCES') attempt(i + 1).then(resolve, reject);
          else reject(e);
        };
        sock.once('error', onErr);
        sock.bind(port, '127.0.0.1', () => {
          sock.removeListener('error', onErr);
          this.used.add(port);
          resolve({ sock, port });
        });
      });
    };
    return attempt(0);
  }

  async handle(m: MainToWorker): Promise<void> {
    switch (m.t) {
      case 'open': {
        if (this.slots.has(m.key)) return this.o.emit({ t: 'error', key: m.key, code: 'duplicate', fatal: true, message: 'key already open' });
        const legs: Leg[] = [];
        try {
          for (let i = 0; i < m.sockets; i++) {
            const { sock, port } = await this.bindSocket(m.portMin, m.portMax);
            legs.push(new Leg(sock, port, m.byteOrder, m.leadMs));
          }
        } catch (e) {
          for (const l of legs) {
            this.used.delete(l.port);
            l.close();
          }
          return this.o.emit({ t: 'error', key: m.key, code: (e as { code?: string }).code === 'EXHAUSTED' ? 'ai_capacity' : 'media_unavailable', fatal: true, message: 'cannot open media sockets' });
        }
        this.slots.set(m.key, { legs, session: null, openedAt: Date.now() });
        return this.o.emit({ t: 'opened', key: m.key, ports: legs.map((l) => l.port) });
      }
      case 'bind': {
        const s = this.slots.get(m.key);
        if (!s) return;
        m.asterisk.forEach((a, i) => s.legs[i]?.bind(a.addr, a.port));
        return;
      }
      case 'startAgent': {
        const s = this.slots.get(m.key);
        if (!s || s.session) return;
        s.session = this.o.createAgent(m.key, s.legs, m.config);
        s.session.start?.();
        return;
      }
      case 'startTranslation': {
        const s = this.slots.get(m.key);
        if (!s || s.session) return;
        s.session = this.o.createTranslation(m.key, s.legs, m.config);
        s.session.start?.();
        return;
      }
      case 'control': {
        const s = this.slots.get(m.key);
        if (!s) return;
        if (m.cmd === 'flush') for (const l of s.legs) l.pacer.flush();
        else s.session?.stop('control');
        return;
      }
      case 'close':
        return this.closeKey(m.key);
      case 'selftest':
        return this.selfTest(m.key, m.byteOrder);
    }
  }

  private closeKey(key: string): void {
    const s = this.slots.get(key);
    if (!s) return;
    this.slots.delete(key);
    s.session?.stop('close');
    const ss = s.session?.stats() ?? {};
    const stats: SessionStats = {
      rxPackets: s.legs.reduce((n, l) => n + l.rx.stats.received, 0),
      rxLost: s.legs.reduce((n, l) => n + l.rx.stats.lost, 0),
      rxDropped: s.legs.reduce((n, l) => n + Object.values(l.rx.stats.dropped).reduce((a, b) => a + b, 0), 0),
      txFrames: s.legs.reduce((n, l) => n + l.txFrames, 0),
      underruns: s.legs.reduce((n, l) => n + l.pacer.underruns, 0),
      lagMaxMs: Math.round(this.loop.max / 1e6),
      lagP99Ms: Math.round(this.loop.percentile(99) / 1e6),
      turns: 0,
      latenciesMs: [],
      fallbackUsed: false,
      bargeIns: 0,
      ...ss,
    };
    for (const l of s.legs) {
      this.used.delete(l.port);
      l.close();
    }
    this.o.emit({ t: 'closed', key, stats });
  }

  /** Sends a 1 kHz tone out of leg 0 and measures what arrives on leg 1 (two External Media channels in one bridge). */
  private selfTest(key: string, order: 'be' | 'le'): void {
    const s = this.slots.get(key);
    if (!s || s.legs.length < 2) return this.o.emit({ t: 'selftest', key, ok: false, byteOrder: null, toneRatio: 0, latencyMs: null, error: 'two sockets are needed' });
    const [a, b] = s.legs as [Leg, Leg];
    a.setByteOrder(order);
    // Asterisk may not send anything first in a quiet bridge, so no payload type has been learned yet: assume the usual dynamic slin16 type.
    a.rx.payloadType ??= 118;
    b.rx.payloadType ??= 118;
    const started = performance.now();
    let onset: number | null = null;
    const raw: Buffer[] = [];
    // Capture raw payloads on leg b regardless of byte order.
    b.sock.on('message', (msg) => {
      if (msg.length > 12) raw.push(Buffer.from(msg.subarray(12)));
    });
    const tone = new Int16Array(16000);
    for (let i = 0; i < tone.length; i++) tone[i] = Math.round(12000 * Math.sin((2 * Math.PI * 1000 * i) / 16000));
    a.pacer.openStream();
    a.pacer.enqueue(tone);
    a.pacer.finishPartial();
    b.onFrame(() => {
      if (onset === null) onset = performance.now() - started;
    });
    setTimeout(() => {
      a.pacer.closeStream();
      const all = Buffer.concat(raw);
      const n = all.length - (all.length % 2);
      const buf = all.subarray(0, n);
      const be = fromBigEndian(buf);
      const le = fromLittleEndian(buf);
      const ratio = (x: Int16Array) => {
        const tot = x.reduce((acc, v) => acc + (v / 32768) * (v / 32768), 0) / Math.max(1, x.length);
        return tot > 0 ? Math.min(1, (4 * goertzelPower(x, 16000, 1000)) / (2 * tot)) : 0;
      };
      const rBe = ratio(be);
      const rLe = ratio(le);
      const best = rBe >= rLe ? 'be' : 'le';
      const r = Math.max(rBe, rLe);
      this.o.emit({ t: 'selftest', key, ok: r > 0.5, byteOrder: r > 0.5 ? best : null, toneRatio: Math.round(r * 1000) / 1000, latencyMs: onset === null ? null : Math.round(onset), error: r > 0.5 ? undefined : all.length === 0 ? 'no audio arrived on the second channel' : 'the tone was not recognised' });
    }, 1800);
  }
}

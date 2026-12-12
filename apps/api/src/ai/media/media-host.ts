import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { MediaEngine } from './media-engine';
import type { MainToWorker, SessionStats, WorkerToMain } from './protocol';
import { createEngine } from './worker';

export type KeyHandler = (m: WorkerToMain) => void;

export interface MediaHostOptions {
  inline?: boolean;
  log?: (level: 'warn' | 'error', msg: string) => void;
}

const MAX_RESTARTS_PER_MIN = 5;

/**
 * Main-thread owner of the media engine. In production the engine runs in a worker_threads worker
 * (ADR-35); tests and the fallback run the same classes inline. A dead worker reports `media_lost` to
 * every open key and is restarted at most 5 times a minute, then the host is `degraded`.
 */
export class MediaHost {
  private worker: Worker | null = null;
  private inline: MediaEngine | null = null;
  private readonly handlers = new Map<string, KeyHandler>();
  private readonly opening = new Map<string, { resolve: (ports: number[]) => void; reject: (e: Error & { code?: string }) => void }>();
  private readonly closing = new Map<string, (s: SessionStats) => void>();
  private restarts: number[] = [];
  private _ready = false;
  private stopping = false;
  degraded = false;
  private started = false;
  private providerHandler: ((m: Extract<WorkerToMain, { t: 'provider' }>) => void) | null = null;
  lagMaxMs = 0;

  constructor(private readonly o: MediaHostOptions = {}) {}

  private useInline(): boolean {
    return this.o.inline === true || !__filename.endsWith('.js');
  }

  start(): void {
    this.stopping = false;
    this.started = true;
    if (this.useInline()) {
      this.inline = createEngine((m) => queueMicrotask(() => this.onMessage(m)));
      this.inline.start();
      this._ready = true;
      return;
    }
    this.spawn();
  }

  private spawn(): void {
    const w = new Worker(join(__dirname, 'worker.js'));
    this.worker = w;
    w.on('message', (m: WorkerToMain) => this.onMessage(m));
    w.on('error', (e) => this.o.log?.('error', `media worker error: ${String(e).slice(0, 200)}`));
    w.on('exit', (code) => {
      if (this.worker !== w) return;
      this.worker = null;
      this._ready = false;
      if (this.stopping) return;
      this.o.log?.('warn', `media worker exited (${code})`);
      this.lostAll();
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < 60_000);
      if (this.restarts.length >= MAX_RESTARTS_PER_MIN) {
        this.degraded = true;
        return;
      }
      this.restarts.push(now);
      this.spawn();
    });
  }

  private lostAll(): void {
    for (const [key, p] of this.opening) p.reject(Object.assign(new Error('media worker lost'), { code: 'media_unavailable' }));
    this.opening.clear();
    for (const [key, h] of this.handlers) h({ t: 'error', key, code: 'media_lost', fatal: true, message: 'the media worker stopped' });
    this.handlers.clear();
    this.closing.clear();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.inline?.stop();
    this.inline = null;
    const w = this.worker;
    this.worker = null;
    this._ready = false;
    this.handlers.clear();
    if (w) await w.terminate().catch(() => undefined);
  }

  get mode(): 'worker' | 'inline' {
    return this.useInline() ? 'inline' : 'worker';
  }
  get state(): 'stopped' | 'starting' | 'ready' | 'degraded' | 'unavailable' {
    if (!this.started || this.stopping) return 'stopped';
    if (this.degraded) return 'degraded';
    return this._ready ? 'ready' : this.worker ? 'starting' : 'unavailable';
  }
  get activeKeys(): number {
    return this.handlers.size;
  }

  ready(): boolean {
    return this._ready && !this.degraded;
  }

  /** Receives provider outcomes from the worker (feeds ProviderService's shared circuit breaker). */
  setProviderHandler(h: ((m: Extract<WorkerToMain, { t: 'provider' }>) => void) | null): void {
    this.providerHandler = h;
  }

  private onMessage(m: WorkerToMain): void {
    if (m.t === 'provider') {
      try {
        this.providerHandler?.(m);
      } catch {
        /* a reporting failure never disturbs a call */
      }
      return;
    }
    if (m.t === 'ready') {
      this._ready = true;
      return;
    }
    if (m.t === 'opened') {
      this.opening.get(m.key)?.resolve(m.ports);
      this.opening.delete(m.key);
      return;
    }
    if (m.t === 'error' && this.opening.has(m.key)) {
      const p = this.opening.get(m.key)!;
      this.opening.delete(m.key);
      p.reject(Object.assign(new Error(m.message), { code: m.code }));
      return;
    }
    if (m.t === 'closed') {
      this.closing.get(m.key)?.(m.stats);
      this.closing.delete(m.key);
      return;
    }
    if (m.t === 'metrics') this.lagMaxMs = Math.max(this.lagMaxMs, m.lagMaxMs);
    if ('key' in m) this.handlers.get(m.key)?.(m);
  }

  private post(m: MainToWorker): void {
    if (this.inline) void this.inline.handle(m);
    else this.worker?.postMessage(m);
  }

  /** Opens sockets for one session key; resolves with the loopback ports. Rejects with code `media_unavailable` or `ai_capacity`. */
  open(key: string, sockets: 1 | 2, s: { portMin: number; portMax: number; byteOrder: 'be' | 'le'; leadMs: number }, handler: KeyHandler): Promise<number[]> {
    if (!this.ready()) return Promise.reject(Object.assign(new Error('the media engine is not available'), { code: 'media_unavailable' }));
    this.handlers.set(key, handler);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.opening.delete(key);
        this.handlers.delete(key);
        reject(Object.assign(new Error('media engine timeout'), { code: 'media_unavailable' }));
      }, 5000);
      this.opening.set(key, {
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p);
        },
        reject: (e) => {
          clearTimeout(timer);
          this.handlers.delete(key);
          reject(e);
        },
      });
      this.post({ t: 'open', key, sockets, ...s });
    });
  }

  bind(key: string, asterisk: { addr: string; port: number }[]): void {
    this.post({ t: 'bind', key, asterisk });
  }
  startAgent(key: string, config: Extract<MainToWorker, { t: 'startAgent' }>['config']): void {
    this.post({ t: 'startAgent', key, config });
  }
  startTranslation(key: string, config: Extract<MainToWorker, { t: 'startTranslation' }>['config']): void {
    this.post({ t: 'startTranslation', key, config });
  }
  control(key: string, cmd: 'stop' | 'flush'): void {
    this.post({ t: 'control', key, cmd });
  }
  selfTest(key: string, byteOrder: 'be' | 'le'): void {
    this.post({ t: 'selftest', key, byteOrder });
  }

  /** Closes the key and resolves with its stats (or null when the worker is gone). */
  close(key: string): Promise<SessionStats | null> {
    this.handlers.delete(key);
    if (!this.inline && !this.worker) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.closing.delete(key);
        resolve(null);
      }, 3000);
      this.closing.set(key, (s) => {
        clearTimeout(timer);
        resolve(s);
      });
      this.post({ t: 'close', key });
    });
  }

  /** Re-registers a handler (self-test keeps its own). */
  setHandler(key: string, h: KeyHandler): void {
    this.handlers.set(key, h);
  }
}

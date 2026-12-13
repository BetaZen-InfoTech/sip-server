import type { AppConfig } from '../config';
import { callRuntimeEnabled } from '../config';
import type { Store } from '../database/mongo';
import { ariStatus, managedServices, serviceStates, tlsCertInfo } from '../system/system-info';
import { seg, AriError } from '../telephony/ari-client';
import type { CallRuntime } from '../telephony/call-runtime';
import type { CdrIngestor } from '../telephony/cdr-ingest';
import { FINAL_STATES } from '../telephony/call-model';
import { HostMetricsReader, readDisks, DISK_MOUNTS } from './host-metrics';
import { hardeningGauges } from './hardening-gauges';
import { DISK_MOUNT_BY_SLUG } from './prometheus';
import { MAX_SERIES_POINTS, METRIC_RANGES, sampleId, type MetricRange } from './model';
import { probeCertExpiry } from './tls-probe';
import { TLS_PORT_BY_ROLE } from '../domains/domain-roles';

/**
 * Metrics collector (ADR-43). Every 15 s each source is sampled independently with its own 3 s
 * deadline; a source that fails leaves its keys absent and adds a short note to `errors`. Once a
 * minute the snapshot is upserted into `metric_samples` (idempotent per minute bucket).
 */

export interface Snapshot {
  at: Date;
  g: Record<string, number>;
  errors: string[];
}

export interface CollectorDeps {
  store: Store;
  config: AppConfig;
  calls: CallRuntime;
  cdr: CdrIngestor;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  procRoot?: string;
  /** Tests: certificate probe and service states. */
  probeTls?: (host: string, port?: number, requireNameMatch?: boolean) => Promise<number | null>;
  services?: () => Promise<Record<string, string>>;
  mounts?: readonly string[];
  /** Phase 13: sources that live in other modules (late bound; see hardening-gauges.ts). */
  hardening?: { aiCircuits?: () => number; wsAuth?: () => { denied401: number; denied403: number } };
}

interface SettingDoc {
  _id: string;
  value: unknown;
}

const SOURCE_TIMEOUT_MS = 3000;
const DISK_SLUG = new Map<string, string>(Object.entries(DISK_MOUNT_BY_SLUG).map(([slug, mount]) => [mount, slug]));
export const slugOfMount = (mount: string): string => DISK_SLUG.get(mount) ?? mount.replace(/[^a-z0-9]+/gi, '_').toLowerCase();

/** Interface and host names become key segments: lower case letters, digits, `_` and `-` only. */
const keySeg = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').slice(0, 32);

function withTimeout<T>(p: Promise<T>, ms = SOURCE_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

type Source = [name: string, run: (g: Record<string, number>) => Promise<void>];

const ROLE_TLS_TTL_MS = 10 * 60_000;

export class MetricsCollector {
  private readonly host: HostMetricsReader;
  private snapshot: Snapshot | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastPersistMinute = -1;
  private readonly errorCounts = new Map<string, number>();
  private collectIntervalS = 15;
  /** Role-host certificate probes (Asterisk, coturn, nginx) open a TLS connection each: at most one per host and port per ROLE_TLS_TTL_MS. Holds the absolute expiry (ms), or null = no certificate for that name. */
  private readonly roleTlsCache = new Map<string, { at: number; expiresAtMs: number | null }>();

  constructor(private readonly d: CollectorDeps) {
    this.host = new HostMetricsReader(d.procRoot);
  }

  latest(): Snapshot | null {
    return this.snapshot;
  }

  async start(): Promise<void> {
    const s = await this.d.store.col<SettingDoc>('server_settings').findOne({ _id: 'monitoring.settings' as never });
    const v = (s?.value ?? {}) as { collectIntervalS?: number };
    if (typeof v.collectIntervalS === 'number' && v.collectIntervalS >= 5 && v.collectIntervalS <= 300) this.collectIntervalS = v.collectIntervalS;
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.collectIntervalS * 1000);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One collection pass. Overlapping passes are skipped. */
  async tick(): Promise<Snapshot | null> {
    if (this.running) return this.snapshot;
    this.running = true;
    const started = Date.now();
    try {
      const g: Record<string, number> = {};
      const errors: string[] = [];
      await Promise.all(
        this.sources().map(async ([name, run]) => {
          const local: Record<string, number> = {};
          try {
            await withTimeout(run(local));
            Object.assign(g, local);
          } catch (err) {
            if (errors.length < 20) errors.push(`${name}: ${(err instanceof Error ? err.message : String(err)).slice(0, 120)}`);
            this.errorCounts.set(name, (this.errorCounts.get(name) ?? 0) + 1);
          }
        }),
      );
      for (const [name, n] of this.errorCounts) g[`collector.errors.${name}`] = n;
      g['collector.duration_ms'] = Date.now() - started;
      this.snapshot = { at: this.d.now(), g, errors };
      await this.persistIfDue(this.snapshot);
      return this.snapshot;
    } finally {
      this.running = false;
    }
  }

  private async persistIfDue(s: Snapshot): Promise<void> {
    const minute = Math.floor(s.at.getTime() / 60_000);
    if (minute === this.lastPersistMinute) return;
    try {
      await this.d.store.col('metric_samples').updateOne({ _id: sampleId(s.at) as never }, { $set: { at: s.at, g: s.g, errors: s.errors } }, { upsert: true });
      this.lastPersistMinute = minute;
    } catch (err) {
      this.d.log('warn', `metric sample not persisted: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Downsampled series: null where nothing was measured. */
  async series(keys: string[], range: MetricRange): Promise<{ range: MetricRange; stepSeconds: number; points: { t: string; values: Record<string, number | null> }[] }> {
    const spanS = METRIC_RANGES[range];
    const step = Math.max(60, Math.ceil(spanS / MAX_SERIES_POINTS / 60) * 60);
    const to = this.d.now().getTime();
    const from = to - spanS * 1000;
    const rows = await this.d.store.col<{ at: Date; g: Record<string, number> }>('metric_samples').find({ at: { $gte: new Date(from) } }, { sort: { at: 1 }, limit: 20_000 }).toArray();
    const first = Math.floor(from / (step * 1000));
    const last = Math.floor(to / (step * 1000));
    const sums = new Map<number, Record<string, { s: number; n: number }>>();
    for (const r of rows) {
      const b = Math.floor(r.at.getTime() / (step * 1000));
      const acc = sums.get(b) ?? {};
      for (const k of keys) {
        const v = r.g[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const e = (acc[k] ??= { s: 0, n: 0 });
        e.s += v;
        e.n += 1;
      }
      sums.set(b, acc);
    }
    const points: { t: string; values: Record<string, number | null> }[] = [];
    for (let b = first; b <= last; b++) {
      const acc = sums.get(b);
      const values: Record<string, number | null> = {};
      for (const k of keys) values[k] = acc?.[k] ? acc[k]!.s / acc[k]!.n : null;
      points.push({ t: new Date(b * step * 1000).toISOString(), values });
    }
    return { range, stepSeconds: step, points };
  }

  // ------------------------------------------------------------------ sources

  private sources(): Source[] {
    const d = this.d;
    const now = () => d.now();
    const col = <T extends object>(n: Parameters<Store['col']>[0]) => d.store.col<T & Record<string, unknown>>(n);
    const setting = async <T>(id: string): Promise<T | null> => ((await d.store.col<SettingDoc>('server_settings').findOne({ _id: id as never }))?.value as T | undefined) ?? null;
    const ago = (ms: number) => new Date(now().getTime() - ms);

    return [
      [
        'host',
        async (g) => {
          const [cpu, mem] = await Promise.all([this.host.cpu(), this.host.memory()]);
          if (cpu !== null) g['host.cpu_ratio'] = cpu;
          const load = this.host.load();
          if (load) {
            g['host.load1'] = load.l1;
            g['host.load5'] = load.l5;
            g['host.load15'] = load.l15;
          }
          if (mem) {
            g['host.mem_total'] = mem.total;
            g['host.mem_available'] = mem.available;
            if (mem.swapUsed !== null) g['host.swap_used'] = mem.swapUsed;
          }
          g['host.uptime_s'] = this.host.uptime();
        },
      ],
      [
        'disk',
        async (g) => {
          for (const s of await readDisks(d.mounts ?? DISK_MOUNTS)) {
            const slug = slugOfMount(s.mount);
            g[`disk.${slug}.total`] = s.total;
            g[`disk.${slug}.free`] = s.free;
          }
        },
      ],
      [
        'network',
        async (g) => {
          for (const n of await this.host.network()) {
            g[`net.${keySeg(n.iface)}.rx`] = n.rx;
            g[`net.${keySeg(n.iface)}.tx`] = n.tx;
          }
        },
      ],
      [
        'services',
        async (g) => {
          const states = d.services ? await d.services() : await serviceStates(managedServices(d.config));
          for (const [name, st] of Object.entries(states)) {
            // `unknown` means systemd could not be asked: not a measurement.
            if (st === 'unknown') continue;
            g[`service.${keySeg(name)}`] = st === 'active' ? 1 : 0;
          }
        },
      ],
      [
        'asterisk',
        async (g) => {
          const ari = d.calls.ari();
          if (ari) {
            await ari.info();
            g['asterisk.up'] = 1;
            const [ch, br] = await Promise.all([ari.channels(), ari.bridges()]);
            g['asterisk.channels'] = ch.length;
            g['asterisk.bridges'] = br.length;
            return;
          }
          const st = await ariStatus(d.config.BETAZEN_RUNTIME_ENV_FILE, SOURCE_TIMEOUT_MS - 500);
          // ARI credentials absent: Asterisk is not installed or not set up here, nothing to measure.
          if (!st.reachable && st.error === 'ARI is not configured') return;
          g['asterisk.up'] = st.reachable ? 1 : 0;
          if (st.reachable && typeof st.activeChannels === 'number') g['asterisk.channels'] = st.activeChannels;
        },
      ],
      [
        'runtime',
        async (g) => {
          if (callRuntimeEnabled(d.config)) g['runtime.connected'] = d.calls.isConnected() ? 1 : 0;
        },
      ],
      [
        'calls',
        async (g) => {
          const sessions = col('call_sessions');
          const t = now().getTime();
          const active = await sessions.aggregate<{ _id: string; n: number }>([{ $match: { state: { $nin: [...FINAL_STATES] } } }, { $group: { _id: '$direction', n: { $sum: 1 } } }]).toArray();
          for (const dir of ['inbound', 'outbound', 'internal']) g[`calls.active.${dir}`] = active.find((a) => a._id === dir)?.n ?? 0;
          const since5 = new Date(t - 300_000);
          const recent = { created_at: { $gte: since5 } };
          const [started, failed, answered] = await Promise.all([
            sessions.countDocuments(recent),
            sessions.countDocuments({ ...recent, state: 'failed' }),
            sessions.countDocuments({ ...recent, answered_at: { $type: 'date' } }),
          ]);
          g['calls.started_5m'] = started;
          g['calls.failed_5m'] = failed;
          g['calls.answered_5m'] = answered;
          const perSecond = await sessions
            .aggregate<{ n: number }>([
              { $match: { created_at: { $gte: new Date(t - 60_000) } } },
              { $group: { _id: { $dateTrunc: { date: '$created_at', unit: 'second' } }, n: { $sum: 1 } } },
              { $group: { _id: null, n: { $max: '$n' } } },
            ])
            .toArray();
          g['calls.cps_max_1m'] = perSecond[0]?.n ?? 0;
          const setup = await sessions
            .aggregate<{ avg: number }>([
              { $match: { ...recent, $or: [{ ringing_at: { $type: 'date' } }, { answered_at: { $type: 'date' } }] } },
              { $group: { _id: null, avg: { $avg: { $divide: [{ $subtract: [{ $ifNull: ['$ringing_at', '$answered_at'] }, '$created_at'] }, 1000] } } } },
            ])
            .toArray();
          if (setup[0] && Number.isFinite(setup[0].avg)) g['calls.setup_avg_s_5m'] = Math.max(0, setup[0].avg);
          const causes = await sessions
            .aggregate<{ _id: number; n: number }>([
              { $match: { ended_at: { $gte: new Date(t - 3_600_000) }, hangup_cause: { $type: 'number' } } },
              { $group: { _id: '$hangup_cause', n: { $sum: 1 } } },
              { $limit: 60 },
            ])
            .toArray();
          for (const c of causes) if (Number.isInteger(c._id) && c._id >= 0 && c._id <= 127) g[`calls.end_cause_1h.${c._id}`] = c.n;
        },
      ],
      [
        'trunks',
        async (g) => {
          const status = await d.calls.status();
          const ari = d.calls.ari();
          await Promise.all(
            status.trunks.map(async (t) => {
              g[`trunk.${t.name}.active`] = t.active;
              g[`trunk.${t.name}.max`] = t.maxChannels;
              if (!ari) return;
              try {
                const ep = await ari.request<{ state?: string }>('GET', `/endpoints/PJSIP/${seg(t.name)}`);
                g[`trunk.${t.name}.up`] = ep?.state === 'online' ? 1 : 0;
              } catch (err) {
                // 404: the endpoint is not known to Asterisk (not applied yet), so nothing is measured.
                if (!(err instanceof AriError && err.status === 404)) throw err;
              }
            }),
          );
        },
      ],
      [
        'rtp',
        async (g) => {
          if (!d.calls.ari()) return;
          const rows = await col<{ last?: { jitter_ms: number | null; loss_pct: number | null; rtt_ms: number | null }; poor: boolean }>('call_quality')
            .find({ updated_at: { $gte: ago(60_000) } }, { limit: 500 })
            .toArray();
          const stats = (pick: 'jitter_ms' | 'loss_pct' | 'rtt_ms', key: string) => {
            const v = rows.map((r) => r.last?.[pick]).filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
            if (!v.length) return;
            g[`${key}.avg`] = v.reduce((a, b) => a + b, 0) / v.length;
            g[`${key}.max`] = Math.max(...v);
          };
          stats('jitter_ms', 'rtp.jitter_ms');
          stats('loss_pct', 'rtp.loss_pct');
          stats('rtt_ms', 'rtp.rtt_ms');
          g['rtp.sampled_legs'] = rows.length;
          g['rtp.poor_legs'] = rows.filter((r) => r.poor).length;
        },
      ],
      [
        'recordings',
        async (g) => {
          g['recording.failed_24h'] = await col('recordings').countDocuments({ state: 'failed', started_at: { $gte: ago(86_400_000) } });
        },
      ],
      [
        'webhooks',
        async (g) => {
          const w = col('webhook_dispatches');
          const [pending, retrying, inFlight, dead, oldest] = await Promise.all([
            w.countDocuments({ state: 'pending' }),
            w.countDocuments({ state: 'retrying' }),
            w.countDocuments({ state: 'in_flight' }),
            w.countDocuments({ state: 'dead', updated_at: { $gte: ago(86_400_000) } }),
            w.find({ state: { $in: ['pending', 'retrying'] } }, { sort: { created_at: 1 }, limit: 1, projection: { created_at: 1 } }).toArray(),
          ]);
          g['webhook.pending'] = pending;
          g['webhook.retrying'] = retrying;
          g['webhook.in_flight'] = inFlight;
          g['webhook.dead_24h'] = dead;
          const oc = oldest[0]?.created_at as Date | undefined;
          g['webhook.oldest_pending_s'] = oc ? Math.max(0, (now().getTime() - oc.getTime()) / 1000) : 0;
          g['outbox.events_5m'] = await col('event_outbox').countDocuments({ created_at: { $gte: ago(300_000) } });
        },
      ],
      [
        'cdr',
        async (g) => {
          if (!callRuntimeEnabled(d.config)) return;
          if (!(await d.cdr.status()).configured) return;
          // Lag = age of the oldest recently ended session that has no CDR yet (0 when all are matched):
          // an idle server has no lag, a stalled tailer does.
          const t = now().getTime();
          const ended = await col<{ _id: string; ended_at: Date }>('call_sessions')
            .find({ ended_at: { $gte: new Date(t - 3_600_000), $lte: new Date(t - 120_000) } }, { sort: { ended_at: 1 }, limit: 200, projection: { ended_at: 1 } })
            .toArray();
          if (!ended.length) {
            g['cdr.lag_s'] = 0;
            return;
          }
          const have = new Set((await col<{ session_id: string }>('cdr_records').find({ session_id: { $in: ended.map((e) => e._id) } }, { projection: { session_id: 1 } }).toArray()).map((r) => r.session_id));
          const missing = ended.find((e) => !have.has(e._id));
          g['cdr.lag_s'] = missing ? Math.max(0, (t - missing.ended_at.getTime()) / 1000) : 0;
        },
      ],
      [
        'auth',
        async (g) => {
          g['auth.failures_1h'] = await col('audit_logs').countDocuments({ occurred_at: { $gte: ago(3_600_000) }, result: { $in: ['failure', 'denied'] }, action: /^auth\./ }, { limit: 10_000 });
        },
      ],
      [
        'tls',
        async (g) => {
          const probe = d.probeTls ?? ((h: string, port = 443, match = false) => probeCertExpiry(h, port, 3000, match));
          const active = await setting<{ adminHost?: string; apiHost?: string | null }>('domains.active');
          const hosts = [...new Set([active?.adminHost, active?.apiHost].filter((h): h is string => typeof h === 'string' && /^[a-z0-9.-]{3,253}$/.test(h)))];
          await Promise.all(
            hosts.map(async (h) => {
              const s = await probe(h);
              if (s !== null) g[`tls.${h}.expiry_s`] = s;
            }),
          );
          // Every other enabled role host on its own service port (443, 5061, 5349). A host counts only when
          // the listener serves a certificate that covers its name; a service that is not set up serves
          // nothing (connection refused) or its default certificate, and then no key is reported.
          const covered = new Set(hosts);
          const roleHosts = await d.store.col<{ _id: string; fqdn: string; enabled: boolean }>('domain_hosts').find({ enabled: true }).toArray();
          const turnInstalled = managedServices(d.config).includes('coturn');
          await Promise.all(
            roleHosts
              .filter((r) => r._id !== 'sip-admin' && r._id !== 'sip-api' && !covered.has(r.fqdn) && /^[a-z0-9.-]{3,253}$/.test(r.fqdn))
              .filter((r) => TLS_PORT_BY_ROLE[r._id] !== undefined && (r._id !== 'turn' || turnInstalled))
              .map(async (r) => {
                covered.add(r.fqdn);
                const port = TLS_PORT_BY_ROLE[r._id]!;
                const key = `${r.fqdn}:${port}`;
                const nowMs = now().getTime();
                let hit = this.roleTlsCache.get(key);
                if (!hit || nowMs - hit.at >= ROLE_TLS_TTL_MS || nowMs < hit.at) {
                  const s = await probe(r.fqdn, port, true);
                  hit = { at: nowMs, expiresAtMs: s === null ? null : nowMs + s * 1000 };
                  this.roleTlsCache.set(key, hit);
                }
                // The cached value is an absolute expiry, so the reported seconds keep counting down between probes.
                if (hit.expiresAtMs !== null) g[`tls.${r.fqdn}.expiry_s`] = Math.floor((hit.expiresAtMs - nowMs) / 1000);
              }),
          );
          for (const k of this.roleTlsCache.keys()) if (!roleHosts.some((r) => k.startsWith(`${r.fqdn}:`))) this.roleTlsCache.delete(k);
          const info = tlsCertInfo(d.config.BETAZEN_TLS_CERT_FILE, now());
          if (info.present && info.validTo) {
            const to = Date.parse(info.validTo);
            if (Number.isFinite(to)) g['tls.ip.expiry_s'] = Math.floor((to - now().getTime()) / 1000);
          }
        },
      ],
      [
        'backups',
        async (g) => {
          const jobs = col<{ finished_at?: Date | null; verify?: { at?: Date | null }; offsite?: { at?: Date | null } }>('backup_jobs');
          const age = (d0: Date | null | undefined) => (d0 ? Math.max(0, (now().getTime() - d0.getTime()) / 1000) : null);
          const [ok, ver, off] = await Promise.all([
            jobs.find({ state: 'local_ok' }, { sort: { finished_at: -1 }, limit: 1 }).toArray(),
            jobs.find({ 'verify.state': 'ok' }, { sort: { 'verify.at': -1 }, limit: 1 }).toArray(),
            jobs.find({ 'offsite.state': 'uploaded' }, { sort: { 'offsite.at': -1 }, limit: 1 }).toArray(),
          ]);
          const a = age(ok[0]?.finished_at);
          if (a !== null) g['backup.last_ok_age_s'] = a;
          const v = age(ver[0]?.verify?.at);
          if (v !== null) g['backup.last_verify_age_s'] = v;
          const o = age(off[0]?.offsite?.at);
          if (o !== null) g['backup.offsite_age_s'] = o;
        },
      ],
      [
        'billing',
        async (g) => {
          g['billing.unrated'] = await col('usage_records').countDocuments({ status: 'unrated' });
          const cur = await setting<{ sessions?: { t?: string | Date | null } }>('billing.cursor');
          const t = cur?.sessions?.t ? new Date(cur.sessions.t) : null;
          if (t && Number.isFinite(t.getTime())) g['billing.lag_s'] = Math.max(0, (now().getTime() - t.getTime()) / 1000);
        },
      ],
      [
        'hardening',
        async (g) => {
          Object.assign(g, await hardeningGauges({ store: d.store, now, aiCircuits: d.hardening?.aiCircuits, wsAuth: d.hardening?.wsAuth }));
        },
      ],
      [
        'process',
        async (g) => {
          g['proc.rss'] = process.memoryUsage().rss;
          const m = await setting<{ active?: boolean }>('ops.maintenance');
          g['maintenance.active'] = m?.active ? 1 : 0;
        },
      ],
    ];
  }
}

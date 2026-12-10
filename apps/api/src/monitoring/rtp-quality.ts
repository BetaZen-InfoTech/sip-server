import type { Store } from '../database/mongo';
import { AriError, seg, type AriClient } from '../telephony/ari-client';
import { FINAL_STATES, type CallSessionDoc } from '../telephony/call-model';
import type { CallRuntime } from '../telephony/call-runtime';
import { POOR_JITTER_MS, POOR_LOSS_PCT, POOR_RTT_MS } from './model';

/**
 * RTP quality per live call leg (ADR-40, section 4.2). Asterisk exposes RTCP statistics through the
 * CHANNEL(rtcp,...) dialplan function, which ARI reads with GET /channels/{id}/variable. The text
 * format below follows the Asterisk documentation (semicolon separated, `key=value` pairs or the
 * documented positional order); it must be verified live on the target Asterisk (section 12).
 */

export interface QualityStats {
  jitter_ms: number | null;
  loss_pct: number | null;
  rtt_ms: number | null;
}

export type RtcpKind = 'jitter' | 'loss' | 'rtt';

/** Documented positional order of the `all_*` fields when the value has no keys. */
const POSITIONAL: Record<RtcpKind, string[]> = {
  jitter: ['minrxjitter', 'maxrxjitter', 'avgrxjitter', 'stdevrxjitter', 'reported_minjitter', 'reported_maxjitter', 'reported_avgjitter', 'reported_stdevjitter'],
  loss: ['minrxlost', 'maxrxlost', 'avgrxlost', 'stdevrxlost', 'reported_minlost', 'reported_maxlost', 'reported_avglost', 'reported_stdevlost'],
  rtt: ['minrtt', 'maxrtt', 'avgrtt', 'stdevrtt'],
};

/** Parses one `CHANNEL(rtcp,all_*)` value into a field map. Unknown keys are kept and ignored later. */
export function parseRtcpFields(kind: RtcpKind, value: string): Record<string, number> {
  const out: Record<string, number> = {};
  const tokens = value
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);
  tokens.forEach((tok, i) => {
    const eq = tok.indexOf('=');
    const key = eq >= 0 ? tok.slice(0, eq).trim() : POSITIONAL[kind][i];
    const raw = eq >= 0 ? tok.slice(eq + 1).trim() : tok;
    const n = Number(raw);
    if (key && raw !== '' && Number.isFinite(n)) out[key] = n;
  });
  return out;
}

/** Jitter and RTT: Asterisk reports seconds; values below 5 are seconds (a 5 s jitter is not a real reading). */
const toMs = (v: number) => (v < 5 ? v * 1000 : v);

/**
 * jitter: the larger of the received and the reported average, in ms.
 * rtt: average round-trip time in ms.
 * loss: average lost packets (a count); the percentage needs `received` (CHANNEL(rtcp,rxcount)).
 */
export function parseRtcpStats(kind: RtcpKind, value: string, received?: number | null): number | null {
  const f = parseRtcpFields(kind, value);
  if (kind === 'jitter') {
    const v = [f.avgrxjitter, f.reported_avgjitter].filter((x): x is number => typeof x === 'number');
    return v.length ? toMs(Math.max(...v)) : null;
  }
  if (kind === 'rtt') return typeof f.avgrtt === 'number' ? toMs(f.avgrtt) : null;
  const lost = [f.avgrxlost, f.reported_avglost].filter((x): x is number => typeof x === 'number');
  if (!lost.length || typeof received !== 'number' || received < 0) return null;
  const l = Math.max(...lost);
  return l + received > 0 ? (l / (l + received)) * 100 : 0;
}

export const isPoor = (s: QualityStats): boolean =>
  (s.jitter_ms ?? 0) > POOR_JITTER_MS || (s.loss_pct ?? 0) > POOR_LOSS_PCT || (s.rtt_ms ?? 0) > POOR_RTT_MS;

const maxOf = (a: number | null | undefined, b: number | null): number | null => (a === null || a === undefined ? b : b === null ? a : Math.max(a, b));

interface QualityDoc {
  _id: string;
  session_id: string;
  channel_id: string;
  trunk: string | null;
  endpoint: string | null;
  samples: number;
  last: (QualityStats & { at: Date }) | null;
  worst: QualityStats | null;
  poor: boolean;
  updated_at: Date;
}

export interface RtpSamplerOptions {
  intervalMs?: number;
  maxLegs?: number;
  concurrency?: number;
  requestTimeoutMs?: number;
}

export class RtpQualitySampler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly o: Required<RtpSamplerOptions>;

  constructor(
    private readonly store: Store,
    private readonly calls: Pick<CallRuntime, 'ari'>,
    private readonly now: () => Date,
    private readonly log: (level: 'warn' | 'error', msg: string) => void,
    opts: RtpSamplerOptions = {},
  ) {
    this.o = { intervalMs: 30_000, maxLegs: 100, concurrency: 4, requestTimeoutMs: 2000, ...opts };
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sample().catch((e) => this.log('warn', `rtp sampler: ${e instanceof Error ? e.message : String(e)}`)), this.o.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async readVar(ari: AriClient, channel: string, variable: string): Promise<string | null> {
    try {
      const r = await Promise.race([
        ari.request<{ value?: string }>('GET', `/channels/${seg(channel)}/variable`, { variable }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new AriError(0, 'timeout')), this.o.requestTimeoutMs).unref()),
      ]);
      return typeof r?.value === 'string' ? r.value : null;
    } catch (err) {
      if (err instanceof AriError && err.status === 404) throw err;
      return null;
    }
  }

  /** One pass over the live legs. Returns how many legs were sampled. Idles while ARI is disconnected. */
  async sample(): Promise<number> {
    const ari = this.calls.ari();
    if (!ari || this.running) return 0;
    this.running = true;
    try {
      const sessions = await this.store
        .col<CallSessionDoc>('call_sessions')
        .find({ state: { $nin: [...FINAL_STATES] } }, { limit: this.o.maxLegs, sort: { created_at: -1 } })
        .toArray();
      const legs: { sid: string; channel: string; trunk: string | null; endpoint: string | null }[] = [];
      for (const s of sessions) {
        for (const l of s.legs) {
          if ((l.state === 'up' || l.state === 'held') && l.channel_id && legs.length < this.o.maxLegs) legs.push({ sid: s._id, channel: l.channel_id, trunk: l.trunk, endpoint: l.endpoint });
        }
      }
      let done = 0;
      let next = 0;
      const worker = async () => {
        while (next < legs.length) {
          const leg = legs[next++]!;
          try {
            const [jit, loss, rtt, rx] = await Promise.all([
              this.readVar(ari, leg.channel, 'CHANNEL(rtcp,all_jitter,audio)'),
              this.readVar(ari, leg.channel, 'CHANNEL(rtcp,all_loss,audio)'),
              this.readVar(ari, leg.channel, 'CHANNEL(rtcp,all_rtt,audio)'),
              this.readVar(ari, leg.channel, 'CHANNEL(rtcp,rxcount)'),
            ]);
            const received = rx !== null && Number.isFinite(Number(rx)) ? Number(rx) : null;
            const stats: QualityStats = {
              jitter_ms: jit === null ? null : parseRtcpStats('jitter', jit),
              loss_pct: loss === null ? null : parseRtcpStats('loss', loss, received),
              rtt_ms: rtt === null ? null : parseRtcpStats('rtt', rtt),
            };
            if (stats.jitter_ms === null && stats.loss_pct === null && stats.rtt_ms === null) continue;
            await this.record(leg, stats);
            done++;
          } catch (err) {
            // 404: the leg is gone between listing and reading. Anything else is reported once per pass below.
            if (!(err instanceof AriError && err.status === 404)) this.log('warn', `rtp sample failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(this.o.concurrency, legs.length) }, worker));
      return done;
    } finally {
      this.running = false;
    }
  }

  private async record(leg: { sid: string; channel: string; trunk: string | null; endpoint: string | null }, s: QualityStats): Promise<void> {
    const id = `${leg.sid}:${leg.channel}`;
    const col = this.store.col<QualityDoc>('call_quality');
    const prev = await col.findOne({ _id: id });
    const at = this.now();
    const worst: QualityStats = {
      jitter_ms: maxOf(prev?.worst?.jitter_ms, s.jitter_ms),
      loss_pct: maxOf(prev?.worst?.loss_pct, s.loss_pct),
      rtt_ms: maxOf(prev?.worst?.rtt_ms, s.rtt_ms),
    };
    await col.updateOne(
      { _id: id },
      {
        $inc: { samples: 1 },
        $set: { session_id: leg.sid, channel_id: leg.channel, trunk: leg.trunk, endpoint: leg.endpoint, last: { at, ...s }, worst, poor: isPoor(s), updated_at: at },
      },
      { upsert: true },
    );
  }
}

import type { Store } from '../database/mongo';

/**
 * Phase 13 gauges (ADR-62..65): fraud refusals and cuts, SIP bans, orphan endpoints, backups held for the off-site
 * upload, open AI circuits and refused WebSocket connections. Reads only; every source is optional so a module that
 * is not wired yet (or a collection that does not exist) simply produces no gauge.
 */

export interface HardeningGaugeDeps {
  store: Store;
  now: () => Date;
  /** Number of open AI provider circuits. */
  aiCircuits?: () => number;
  /** Totals since the API started (WsTicketService.counters). */
  wsAuth?: () => { denied401: number; denied403: number };
}

const HOUR_MS = 3_600_000;

/** Turns "totals since start" into "events in the last hour" (or since start when younger than an hour). */
const wsHistory = new WeakMap<object, { t: number; total: number }[]>();

function hourlyDelta(key: object, now: number, total: number): number {
  const h = wsHistory.get(key) ?? [{ t: 0, total: 0 }]; // the counters start at zero when the API starts
  h.push({ t: now, total });
  while (h.length > 1 && now - h[1]!.t >= HOUR_MS) h.shift();
  wsHistory.set(key, h);
  return Math.max(0, total - h[0]!.total);
}

export async function hardeningGauges(d: HardeningGaugeDeps): Promise<Record<string, number>> {
  const g: Record<string, number> = {};
  const now = d.now();
  const col = (name: string) => d.store.col(name as never);
  const tasks: Promise<void>[] = [];
  const run = (fn: () => Promise<void>) => tasks.push(fn().catch(() => undefined));

  run(async () => {
    g['fraud.refusals_1h'] = await col('fraud_events').countDocuments({ kind: 'refused', at: { $gte: new Date(now.getTime() - HOUR_MS) } } as never);
  });
  run(async () => {
    g['fraud.cuts_24h'] = await col('fraud_events').countDocuments({ kind: 'cut', at: { $gte: new Date(now.getTime() - 24 * HOUR_MS) } } as never);
  });
  run(async () => {
    g['sip.bans_active'] = await col('security_bans').countDocuments({ state: 'active', $or: [{ source: { $ne: 'ws_auth' } }, { until: { $gt: now } }] } as never); // WebSocket lockouts count only while they last
  });
  run(async () => {
    g['sip.orphans'] = await col('sip_endpoints').countDocuments({ orphan: { $exists: true, $ne: null } } as never);
  });
  run(async () => {
    const off = await col('server_settings').findOne({ _id: 'backup.offsite' } as never, { projection: { _id: 1 } });
    if (!off) return;
    const oldest = await col('backup_jobs')
      .find({ state: 'local_ok', 'offsite.hold': true } as never, { sort: { started_at: 1 }, limit: 1 })
      .next();
    const at = (oldest as { finished_at?: Date | null; started_at?: Date } | null)?.finished_at ?? (oldest as { started_at?: Date } | null)?.started_at;
    g['backup.offsite_pending_age'] = at ? Math.max(0, (now.getTime() - at.getTime()) / 1000) : 0;
  });
  await Promise.all(tasks);

  if (d.aiCircuits) g['ai.circuits_open'] = d.aiCircuits();
  if (d.wsAuth) {
    const c = d.wsAuth();
    g['rtc.ws_auth_denied_1h'] = hourlyDelta(d.wsAuth, now.getTime(), c.denied401 + c.denied403);
  }
  return g;
}

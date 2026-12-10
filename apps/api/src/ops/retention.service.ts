import { randomUUID } from 'node:crypto';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import type { ComplianceService } from './compliance.service';
import { SETTING_COMPLIANCE } from './compliance.service';
import { DEFAULT_COMPLIANCE, OpsError, getSetting, iso, ocol, shortError, type ComplianceSettings, type OpsDeps, type RequestMeta } from './model';

const DAY = 86_400_000;
const BATCH = 1000;
const MAX_PER_CLASS = 50_000;
const LEDGER_RETENTION_YEARS = 8;

interface RetentionRow {
  _id: string;
  trigger: 'schedule' | 'owner';
  policy: Record<string, unknown>;
  counts: Record<string, number>;
  errors: string[];
  started_at: Date;
  finished_at: Date | null;
  state: 'running' | 'completed' | 'failed';
}

export interface RetentionRunView {
  id: string;
  trigger: string;
  state: string;
  counts: Record<string, number>;
  errors: string[];
  startedAt: string;
  finishedAt: string | null;
}
const view = (r: RetentionRow): RetentionRunView => ({
  id: r._id,
  trigger: r.trigger,
  state: r.state,
  counts: r.counts,
  errors: r.errors,
  startedAt: r.started_at.toISOString(),
  finishedAt: iso(r.finished_at),
});

/** Next 03:30 UTC strictly after `from`. */
export function nextRunAt(from: Date): Date {
  const t = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), 3, 30, 0, 0));
  return t.getTime() > from.getTime() ? t : new Date(t.getTime() + DAY);
}

export class RetentionService {
  private running: Promise<RetentionRunView> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly d: OpsDeps,
    private readonly compliance: ComplianceService,
  ) {}

  private runs() {
    return ocol<RetentionRow>(this.d.store, 'retention_runs');
  }

  start(): void {
    this.arm();
  }
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private arm(): void {
    if (this.stopped) return;
    const delay = Math.min(nextRunAt(this.d.now()).getTime() - this.d.now().getTime(), 2 ** 31 - 1);
    this.timer = setTimeout(() => {
      void this.run('schedule', 'system', {}).catch((e) => this.d.log('warn', `retention run failed: ${shortError(e)}`)).finally(() => this.arm());
    }, delay);
    this.timer.unref();
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: RetentionRunView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (cursor) {
      const c = decodeCursor(cursor);
      if (!c) throw new OpsError(422, 'validation_failed', 'invalid cursor');
      filter.$or = [{ started_at: { $lt: c.t } }, { started_at: c.t, _id: { $lt: c.id } }];
    }
    const rows = await this.runs()
      .find(filter, { sort: { started_at: -1, _id: -1 }, limit: limit + 1 })
      .toArray();
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return { items: page.map(view), nextCursor: rows.length > limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  /** Single flight: a second call while one runs returns the running one. */
  run(trigger: 'schedule' | 'owner', actorId: string, meta: RequestMeta): Promise<RetentionRunView> {
    if (this.running) return this.running;
    this.running = this.doRun(trigger, actorId, meta).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doRun(trigger: 'schedule' | 'owner', actorId: string, meta: RequestMeta): Promise<RetentionRunView> {
    const settings = await getSetting<ComplianceSettings>(this.d.store, SETTING_COMPLIANCE, DEFAULT_COMPLIANCE);
    const now = this.d.now();
    const row: RetentionRow = { _id: randomUUID(), trigger, policy: { ...settings.retention }, counts: {}, errors: [], started_at: now, finished_at: null, state: 'running' };
    await this.runs().insertOne(row);
    const errors: string[] = [];
    const counts: Record<string, number> = {};
    const r = settings.retention;
    if (!r.paused) {
      const classes: { key: string; days: number | null; fn: (cutoff: Date) => Promise<number> }[] = [
        { key: 'callSessions', days: r.callSessionsDays, fn: (c) => this.sweep('call_sessions', { ended_at: { $type: 'date', $lt: c } }) },
        { key: 'cdr', days: r.cdrDays, fn: (c) => this.sweep('cdr_records', { start: { $lt: c } }) },
        { key: 'usageRecords', days: r.usageRecordsDays, fn: (c) => this.sweepUsage(c) },
      ];
      for (const c of classes) {
        if (c.days === null) continue;
        try {
          counts[c.key] = await c.fn(new Date(now.getTime() - c.days * DAY));
        } catch (err) {
          errors.push(`${c.key}: ${shortError(err, 150)}`);
        }
      }
      try {
        counts.exportsPurged = await this.compliance.purgeExpiredExports();
      } catch (err) {
        errors.push(`exports: ${shortError(err, 150)}`);
      }
      try {
        counts.recordingsRetried = await this.compliance.retryPendingRecordings();
      } catch (err) {
        errors.push(`recordings: ${shortError(err, 150)}`);
      }
    }
    const done = this.d.now();
    const state = errors.length && Object.keys(counts).length === 0 ? 'failed' : 'completed';
    await this.runs().updateOne({ _id: row._id }, { $set: { counts, errors: errors.slice(0, 20), finished_at: done, state } });
    await this.d.audit
      .append({
        actorType: trigger === 'owner' ? 'owner' : 'system',
        actorId,
        action: 'compliance.retention.run',
        targetType: 'compliance',
        targetId: row._id,
        result: errors.length ? 'failure' : 'success',
        ip: meta.ip,
        requestId: meta.requestId,
        details: { trigger, counts, paused: r.paused, errors: errors.length },
      })
      .catch((e) => this.d.log('warn', `audit retention failed: ${shortError(e)}`));
    return view({ ...row, counts, errors, finished_at: done, state });
  }

  /** Deletes in batches of 1000, at most 50 000 per class and run. */
  private async sweep(collection: string, filter: Record<string, unknown>): Promise<number> {
    const col = ocol<{ _id: string }>(this.d.store, collection);
    let total = 0;
    while (total < MAX_PER_CLASS) {
      const ids = (await col.find(filter, { projection: { _id: 1 }, limit: BATCH }).toArray()).map((x) => x._id);
      if (ids.length === 0) break;
      const res = await col.deleteMany({ _id: { $in: ids } });
      total += res.deletedCount;
      if (ids.length < BATCH) break;
    }
    return total;
  }

  /** Usage records are removed only when their period has an issued usage statement, or after 8 years. The ledger is never touched. */
  private async sweepUsage(cutoff: Date): Promise<number> {
    const hardCutoff = new Date(this.d.now().getTime() - LEDGER_RETENTION_YEARS * 365 * DAY);
    const issued = await ocol<{ app_id: string; period: string }>(this.d.store, 'invoices').find({ state: 'issued' as never }, { projection: { app_id: 1, period: 1 }, limit: 5000 }).toArray();
    const pairs = issued.map((i) => ({ app_id: i.app_id, period: i.period }));
    const filter: Record<string, unknown> = { occurred_at: { $lt: cutoff }, $or: [{ occurred_at: { $lt: hardCutoff } }, ...pairs] };
    return this.sweep('usage_records', filter);
  }
}

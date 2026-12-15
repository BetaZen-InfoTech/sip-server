import { createHmac } from 'node:crypto';
import type { AnyBulkWriteOperation } from 'mongodb';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { deriveKey, type MasterKeyring } from '../security/secret-vault';
import { FINAL_STATES, type CallLegDoc, type CallSessionDoc, type CdrDoc } from '../telephony/call-model';
import {
  BillingError,
  DEFAULT_BILLING_SETTINGS,
  PERIOD_RE,
  periodOf,
  type BillingSettings,
  type Direction,
  type LedgerDoc,
  type Rated,
  type UsageFlag,
  type UsageRecordDoc,
} from './model';
import { mulDivHalfUp, type Currency } from './money';
import type { RateCardService } from './rate-card.service';
import { matchRule, rateAmount, type RateInput } from './rating';

/**
 * Usage producers and the rater (ADR-46). Usage is metered from the call runtime (one record per
 * call leg) and confirmed by the CDR; ledger entries are written only for `final` records, in the
 * same transaction that advances the record's `rating_rev`, with deterministic ids so a retry or a
 * concurrent run can never charge twice.
 */

export interface RatingRunView {
  at: string;
  sessions: number;
  legsCreated: number;
  cdrMerged: number;
  cdrOnly: number;
  snapshots: number;
  rated: number;
  unrated: number;
  durationMs: number;
  error: string | null;
}

const ITEM_LIMIT = 2000;
const SESSION_SETTLE_MS = 120_000;
const E164 = /^\+[1-9][0-9]{6,14}$/;
const PJSIP_CH = /^PJSIP\/([a-z0-9][a-z0-9_-]{0,39})-[0-9a-f]+$/;

type Side = 'cost' | 'price';

interface Cursor {
  sessions: { t: string | null; id: string | null };
  cdr: { t: string | null; id: string | null };
  snapshotsDay: string | null;
}

class Abort extends Error {}

export interface RaterDeps {
  store: Store;
  cards: RateCardService;
  audit: AuditLog;
  keyring: MasterKeyring;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

const e164Prefix = (n: string | null | undefined): string | null => (n && E164.test(n) ? n.slice(0, 6) : null);

export class RatingService {
  private readonly hmacKey: Buffer;
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<RatingRunView> | null = null;
  private last: RatingRunView | null = null;

  constructor(private readonly d: RaterDeps) {
    this.hmacKey = deriveKey(d.keyring, 'billing-number-hmac');
  }

  lastRun(): RatingRunView | null {
    return this.last;
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.run().catch((e) => this.d.log('warn', `rating run failed: ${e instanceof Error ? e.message : String(e)}`)), intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inflight?.catch(() => undefined);
  }

  private usage() {
    return this.d.store.col<UsageRecordDoc>('usage_records');
  }
  private ledger() {
    return this.d.store.col<LedgerDoc>('usage_ledger');
  }
  private numberHmac(n: string): string {
    return createHmac('sha256', this.hmacKey).update(n).digest('hex');
  }

  async settings(): Promise<BillingSettings> {
    const d = await this.d.store.col<{ value: Partial<BillingSettings> }>('server_settings').findOne({ _id: 'billing.settings' as never });
    return { ...DEFAULT_BILLING_SETTINGS, ...(d?.value ?? {}) };
  }

  private async cursor(): Promise<Cursor> {
    const d = await this.d.store.col<{ value: Partial<Cursor> }>('server_settings').findOne({ _id: 'billing.cursor' as never });
    const v = d?.value ?? {};
    return { sessions: { t: v.sessions?.t ?? null, id: v.sessions?.id ?? null }, cdr: { t: v.cdr?.t ?? null, id: v.cdr?.id ?? null }, snapshotsDay: v.snapshotsDay ?? null };
  }

  private async saveCursor(part: Partial<Cursor>): Promise<void> {
    const set: Record<string, unknown> = { updated_at: this.d.now() };
    for (const [k, v] of Object.entries(part)) set[`value.${k}`] = v;
    await this.d.store.col('server_settings').updateOne({ _id: 'billing.cursor' as never }, { $set: set });
  }

  /** One rating pass. Concurrent callers share the run that is already in progress. */
  run(): Promise<RatingRunView> {
    if (this.inflight) return this.inflight;
    const p = this.runOnce().finally(() => {
      this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  private async runOnce(): Promise<RatingRunView> {
    const started = Date.now();
    const out: RatingRunView = { at: this.d.now().toISOString(), sessions: 0, legsCreated: 0, cdrMerged: 0, cdrOnly: 0, snapshots: 0, rated: 0, unrated: 0, durationMs: 0, error: null };
    try {
      const settings = await this.settings();
      const s1 = await this.produceFromSessions();
      out.sessions = s1.sessions;
      out.legsCreated = s1.created;
      out.cdrMerged = await this.mergeCdr(settings);
      out.cdrOnly = await this.produceFromCdr(settings);
      out.snapshots = await this.dailySnapshots();
      const r = await this.rateFinal();
      out.rated = r.rated;
      out.unrated = r.unrated;
    } catch (err) {
      out.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      this.d.log('warn', `rating run: ${out.error}`);
    }
    out.durationMs = Date.now() - started;
    this.last = out;
    return out;
  }

  // ------------------------------------------------------------------ 1. sessions -> leg records

  private legRecord(s: CallSessionDoc, leg: CallLegDoc): UsageRecordDoc | null {
    if (!leg.channel_id || leg.channel_id.includes(':') || leg.channel_id.length > 80 || s._id.includes(':')) return null;
    const end = leg.left_at ?? s.ended_at;
    const runtime = leg.joined_at && end ? Math.max(0, Math.round((end.getTime() - leg.joined_at.getTime()) / 1000)) : 0;
    const occurred = leg.joined_at ?? s.answered_at ?? s.created_at;
    const now = this.d.now();
    const number = E164.test(leg.number ?? '') ? leg.number! : null;
    return {
      _id: `leg:${s._id}:${leg.channel_id}`,
      kind: 'call_leg',
      source: 'runtime',
      occurred_at: occurred,
      ended_at: end ?? null,
      period: periodOf(occurred),
      app_id: s.app_id ?? null,
      tenant_id: s.tenant_id ?? null,
      session_id: s._id,
      channel_id: leg.channel_id,
      trunk: leg.trunk ?? (leg.kind === 'trunk' ? s.trunk_name : null),
      endpoint: leg.endpoint,
      direction: s.direction,
      leg_kind: leg.kind,
      number_prefix: e164Prefix(number),
      number_hmac: number ? this.numberHmac(number) : null,
      quantity: runtime,
      quantity_unit: 'second',
      runtime_seconds: runtime,
      cdr_billsec: null,
      status: 'provisional',
      flags: [],
      rating: { cost: null, price: null },
      rating_rev: 0,
      rated_at: null,
      created_at: now,
      updated_at: now,
    };
  }

  private async produceFromSessions(): Promise<{ sessions: number; created: number }> {
    const cur = await this.cursor();
    const settleBefore = new Date(this.d.now().getTime() - SESSION_SETTLE_MS);
    const after = cur.sessions.t ? new Date(cur.sessions.t) : null;
    const filter: Record<string, unknown> = after
      ? { $and: [{ ended_at: { $type: 'date', $lte: settleBefore } }, { $or: [{ ended_at: { $gt: after } }, { ended_at: after, _id: { $gt: cur.sessions.id ?? '' } }] }] }
      : { ended_at: { $type: 'date', $lte: settleBefore } };
    const rows = await this.d.store.col<CallSessionDoc>('call_sessions').find(filter, { sort: { ended_at: 1, _id: 1 }, limit: ITEM_LIMIT }).toArray();
    let created = 0;
    let lastDoc: CallSessionDoc | null = null;
    for (const s of rows) {
      if (!FINAL_STATES.includes(s.state)) {
        lastDoc = s; // not billable: the cursor still moves past it so a full batch of such rows cannot stall the run
        continue;
      }
      const ops: AnyBulkWriteOperation<UsageRecordDoc>[] = [];
      for (const leg of s.legs) {
        const rec = this.legRecord(s, leg);
        if (rec) ops.push({ updateOne: { filter: { _id: rec._id }, update: { $setOnInsert: rec }, upsert: true } });
      }
      if (ops.length) {
        const r = await this.usage().bulkWrite(ops, { ordered: false });
        created += r.upsertedCount;
      }
      lastDoc = s;
    }
    if (lastDoc?.ended_at) await this.saveCursor({ sessions: { t: lastDoc.ended_at.toISOString(), id: lastDoc._id } });
    return { sessions: rows.length, created };
  }

  // ------------------------------------------------------------------ 2. CDR confirms the legs

  private async mergeCdr(settings: BillingSettings): Promise<number> {
    const now = this.d.now();
    const grace = settings.provisionalGraceMin * 60_000;
    const late = await this.mergeLateCdr(settings);
    const provisional = await this.usage().find({ status: 'provisional', kind: 'call_leg', source: 'runtime', channel_id: { $type: 'string' } }, { sort: { occurred_at: 1 }, limit: ITEM_LIMIT }).toArray();
    if (!provisional.length) return late;
    const cdrs = await this.d.store.col<CdrDoc>('cdr_records').find({ uniqueid: { $in: provisional.map((p) => p.channel_id!) } }).toArray();
    const bySeq = new Map<string, CdrDoc>();
    for (const c of cdrs) {
      const prev = bySeq.get(c.uniqueid);
      if (!prev || c.sequence > prev.sequence) bySeq.set(c.uniqueid, c);
    }
    let merged = 0;
    for (const p of provisional) {
      const c = bySeq.get(p.channel_id!);
      const base = { updated_at: now };
      if (c) {
        const runtime = p.runtime_seconds ?? 0;
        const flags = new Set<UsageFlag>(p.flags);
        if (Math.abs(runtime - c.billsec) > settings.billsecToleranceS) flags.add('billsec_mismatch');
        // The trunk operator bills by the CDR; endpoint legs have no operator statement, the runtime is the record.
        const quantity = p.leg_kind === 'trunk' ? c.billsec : runtime;
        const r = await this.usage().updateOne({ _id: p._id, status: 'provisional' }, { $set: { ...base, status: 'final', source: 'runtime+cdr', cdr_billsec: c.billsec, quantity, flags: [...flags] } });
        merged += r.modifiedCount;
      } else if (now.getTime() - (p.ended_at ?? p.occurred_at).getTime() >= grace) {
        const flags = new Set<UsageFlag>(p.flags);
        if (p.leg_kind === 'trunk') flags.add('no_cdr');
        const r = await this.usage().updateOne({ _id: p._id, status: 'provisional' }, { $set: { ...base, status: 'final', flags: [...flags] } });
        merged += r.modifiedCount;
      }
    }
    return merged + late;
  }

  /** A CDR that arrives after the grace period finalized a trunk leg: the CDR is authoritative, so the record is corrected and re-rated. */
  private async mergeLateCdr(settings: BillingSettings): Promise<number> {
    const rows = await this.usage().find({ status: 'final', kind: 'call_leg', leg_kind: 'trunk', source: 'runtime', flags: 'no_cdr', channel_id: { $type: 'string' } }, { sort: { occurred_at: 1 }, limit: ITEM_LIMIT }).toArray();
    if (!rows.length) return 0;
    const cdrs = await this.d.store.col<CdrDoc>('cdr_records').find({ uniqueid: { $in: rows.map((p) => p.channel_id!) } }).toArray();
    const bySeq = new Map<string, CdrDoc>();
    for (const c of cdrs) {
      const prev = bySeq.get(c.uniqueid);
      if (!prev || c.sequence > prev.sequence) bySeq.set(c.uniqueid, c);
    }
    const invoicedPeriods = new Set((await this.d.store.col<{ period: string }>('invoices').find({ state: 'issued' }).toArray()).map((i) => i.period));
    let merged = 0;
    for (const p of rows) {
      const c = bySeq.get(p.channel_id!);
      if (!c || invoicedPeriods.has(p.period)) continue;
      const flags = new Set<UsageFlag>(p.flags);
      flags.delete('no_cdr');
      if (Math.abs((p.runtime_seconds ?? 0) - c.billsec) > settings.billsecToleranceS) flags.add('billsec_mismatch');
      const now = this.d.now();
      const r = await this.usage().updateOne({ _id: p._id, status: 'final', source: 'runtime' }, { $set: { source: 'runtime+cdr', cdr_billsec: c.billsec, quantity: c.billsec, flags: [...flags], updated_at: now } });
      if (!r.modifiedCount) continue;
      merged++;
      if (p.rating_rev > 0) {
        const fresh = await this.usage().findOne({ _id: p._id });
        if (fresh) await this.commit(fresh, await this.rateRecord(fresh));
      }
    }
    return merged;
  }

  // ------------------------------------------------------------------ 3. CDR rows without a session

  private async produceFromCdr(settings: BillingSettings): Promise<number> {
    const cur = await this.cursor();
    const before = new Date(this.d.now().getTime() - settings.provisionalGraceMin * 60_000);
    const after = cur.cdr.t ? new Date(cur.cdr.t) : null;
    const filter: Record<string, unknown> = after
      ? { $and: [{ session_id: null, ingested_at: { $lte: before } }, { $or: [{ ingested_at: { $gt: after } }, { ingested_at: after, _id: { $gt: cur.cdr.id ?? '' } }] }] }
      : { session_id: null, ingested_at: { $lte: before } };
    const rows = await this.d.store.col<CdrDoc>('cdr_records').find(filter, { sort: { ingested_at: 1, _id: 1 }, limit: ITEM_LIMIT }).toArray();
    if (!rows.length) return 0;
    const trunkNames = new Set((await this.d.store.col<{ name: string }>('sip_trunks').find({}, { projection: { name: 1 } }).toArray()).map((t) => t.name));
    const endpointApp = new Map((await this.d.store.col<{ username: string; app_id?: string | null }>('sip_endpoints').find({}, { projection: { username: 1, app_id: 1 } }).toArray()).map((e) => [e.username, e.app_id ?? null]));
    const covered = new Set((await this.usage().find({ channel_id: { $in: rows.map((r) => r.uniqueid) } }, { projection: { channel_id: 1 } }).toArray()).map((u) => u.channel_id));
    const now = this.d.now();
    const ops: AnyBulkWriteOperation<UsageRecordDoc>[] = [];
    for (const c of rows) {
      if (covered.has(c.uniqueid) || c.billsec <= 0) continue;
      const trunkName = [PJSIP_CH.exec(c.channel)?.[1], PJSIP_CH.exec(c.dstchannel)?.[1]].find((n) => n && trunkNames.has(n)) ?? null;
      const epName = [PJSIP_CH.exec(c.channel)?.[1], PJSIP_CH.exec(c.dstchannel)?.[1]].find((n) => n && endpointApp.has(n)) ?? null;
      if (!trunkName && !epName) continue;
      const direction: Direction = c.dcontext.startsWith('bz-in-') ? 'inbound' : c.dcontext.startsWith('bz-ep-') ? 'outbound' : 'internal';
      const number = direction === 'outbound' ? c.dst : direction === 'inbound' ? c.src : null;
      const e164 = number && E164.test(number) ? number : null;
      const occurred = c.answer ?? c.start;
      ops.push({
        updateOne: {
          filter: { _id: `cdr:${c._id}` },
          update: {
            $setOnInsert: {
              _id: `cdr:${c._id}`,
              kind: 'call_leg',
              source: 'cdr',
              occurred_at: occurred,
              ended_at: c.end,
              period: periodOf(occurred),
              app_id: epName ? (endpointApp.get(epName) ?? null) : null,
              tenant_id: null,
              session_id: null,
              channel_id: c.uniqueid,
              trunk: trunkName,
              endpoint: epName,
              direction,
              leg_kind: trunkName ? 'trunk' : 'endpoint',
              number_prefix: e164Prefix(e164),
              number_hmac: e164 ? this.numberHmac(e164) : null,
              quantity: c.billsec,
              quantity_unit: 'second',
              runtime_seconds: null,
              cdr_billsec: c.billsec,
              status: 'final',
              flags: ['cdr_only'],
              rating: { cost: null, price: null },
              rating_rev: 0,
              rated_at: null,
              created_at: now,
              updated_at: now,
            } satisfies UsageRecordDoc,
          },
          upsert: true,
        },
      });
    }
    let created = 0;
    if (ops.length) created = (await this.usage().bulkWrite(ops, { ordered: false })).upsertedCount;
    const last = rows[rows.length - 1]!;
    await this.saveCursor({ cdr: { t: last.ingested_at.toISOString(), id: last._id } });
    return created;
  }

  // ------------------------------------------------------------------ 4. daily snapshots (DID rental, recording storage)

  private async dailySnapshots(): Promise<number> {
    const now = this.d.now();
    const cur = await this.cursor();
    const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    const days: Date[] = [];
    let d0 = cur.snapshotsDay ? new Date(`${cur.snapshotsDay}T00:00:00.000Z`) : new Date(yesterday.getTime() - 86_400_000);
    for (let i = 0; i < 31; i++) {
      d0 = new Date(d0.getTime() + 86_400_000);
      if (d0.getTime() > yesterday.getTime()) break;
      days.push(d0);
    }
    let count = 0;
    for (const day of days) {
      const dayEnd = new Date(day.getTime() + 86_400_000);
      const key = ymd(day);
      const ops: AnyBulkWriteOperation<UsageRecordDoc>[] = [];
      const mk = (id: string, kind: UsageRecordDoc['kind'], app: string | null, tenant: string | null, quantity: number, unit: UsageRecordDoc['quantity_unit'], number: string | null): AnyBulkWriteOperation<UsageRecordDoc> => ({
        updateOne: {
          filter: { _id: id },
          update: {
            $setOnInsert: {
              _id: id,
              kind,
              source: 'snapshot',
              occurred_at: day,
              ended_at: dayEnd,
              period: periodOf(day),
              app_id: app,
              tenant_id: tenant,
              session_id: null,
              channel_id: null,
              trunk: null,
              endpoint: null,
              direction: null,
              leg_kind: null,
              number_prefix: e164Prefix(number),
              number_hmac: number ? this.numberHmac(number) : null,
              quantity,
              quantity_unit: unit,
              runtime_seconds: null,
              cdr_billsec: null,
              status: 'final',
              flags: [],
              rating: { cost: null, price: null },
              rating_rev: 0,
              rated_at: null,
              created_at: now,
              updated_at: now,
            } satisfies UsageRecordDoc,
          },
          upsert: true,
        },
      });
      for (const r of await this.didRentalsForDay(day, dayEnd, key)) ops.push(mk(r.id, 'did_rental', r.appId, r.tenantId, r.quantity, 'day', r.number));
      const recs = await this.d.store
        .col('recordings')
        .aggregate<{ _id: string | null; bytes: number }>([
          { $match: { state: 'completed', deleted_at: null, started_at: { $lte: dayEnd }, size_bytes: { $type: 'number' } } },
          { $lookup: { from: 'call_sessions', localField: 'session_id', foreignField: '_id', as: 's', pipeline: [{ $project: { app_id: 1 } }] } },
          { $group: { _id: { $ifNull: [{ $arrayElemAt: ['$s.app_id', 0] }, null] }, bytes: { $sum: '$size_bytes' } } },
          { $limit: 1000 },
        ])
        .toArray();
      for (const r of recs) if (r.bytes > 0) ops.push(mk(`rec:${r._id ?? 'owner'}:${key}`, 'recording_storage', r._id, null, r.bytes, 'byte_day', null));
      if (ops.length) count += (await this.usage().bulkWrite(ops, { ordered: false })).upsertedCount;
      await this.saveCursor({ snapshotsDay: key });
    }
    return count;
  }

  /**
   * 0.9.0: DID rental of one day follows `did_assignment_history` (one row per assignment period), so a DID that was
   * released (quarantined, reserved, never assigned) stops being charged and a mid-day release prorates the closing day.
   * - A DID with one period touching the day: `did:<number>:<day>`; quantity 1 (still held at the end of the day, the
   *   behaviour of 0.8.x) or the held fraction of the day (released inside the day).
   * - Two or more periods touching the day (hand-over): each holder is charged its overlap, key
   *   `ext:didrent:<digits>:<day>:<historyId>` (the usage-id validator only allows one `did:` key per number and day), so the
   *   total never exceeds one day.
   * Numbers with an allocation but no history row at all (data older than migration 0018) fall back to the allocation.
   * Keys are deterministic and written with $setOnInsert: re-running a day never creates or changes a record.
   */
  private async didRentalsForDay(day: Date, dayEnd: Date, key: string): Promise<{ id: string; number: string; appId: string; tenantId: string | null; quantity: number }[]> {
    const DAY = 86_400_000;
    const rows = await this.d.store
      .col<{ _id: string; did: string; app_id: string; tenant_id: string | null; started_at: Date; ended_at: Date | null }>('did_assignment_history')
      .find({ started_at: { $lt: dayEnd }, $or: [{ ended_at: null }, { ended_at: { $gt: day } }] } as never, { limit: ITEM_LIMIT * 2 })
      .toArray();
    const byDid = new Map<string, typeof rows>();
    for (const h of rows) byDid.set(h.did, [...(byDid.get(h.did) ?? []), h]);
    const out: { id: string; number: string; appId: string; tenantId: string | null; quantity: number }[] = [];
    const frac = (h: (typeof rows)[number]): number => {
      const s = Math.max(h.started_at.getTime(), day.getTime());
      const e = Math.min(h.ended_at ? h.ended_at.getTime() : dayEnd.getTime(), dayEnd.getTime());
      return Math.max(0, Math.round(((e - s) / DAY) * 1_000_000) / 1_000_000);
    };
    for (const [number, list] of byDid) {
      if (list.length === 1) {
        const h = list[0]!;
        const closedInDay = h.ended_at !== null && h.ended_at.getTime() < dayEnd.getTime();
        const q = closedInDay ? frac(h) : 1;
        if (q > 0) out.push({ id: `did:${number}:${key}`, number, appId: h.app_id, tenantId: h.tenant_id ?? null, quantity: q });
      } else {
        for (const h of list) {
          const q = frac(h);
          if (q > 0) out.push({ id: `ext:didrent:${number.replace('+', '')}:${key}:${h._id}`, number, appId: h.app_id, tenantId: h.tenant_id ?? null, quantity: q });
        }
      }
    }
    // Legacy allocations without any history row.
    const allocs = await this.d.store.col<{ _id: string; app_id: string; tenant_id?: string | null }>('did_allocations').find({ allocated_at: { $lte: dayEnd } } as never, { limit: ITEM_LIMIT }).toArray();
    const open = allocs.filter((a) => !byDid.has(a._id));
    if (open.length) {
      const known = new Set((await this.d.store.col<{ did: string }>('did_assignment_history').find({ did: { $in: open.map((a) => a._id) } } as never, { projection: { did: 1 } }).toArray()).map((h) => h.did));
      for (const a of open) if (!known.has(a._id)) out.push({ id: `did:${a._id}:${key}`, number: a._id, appId: a.app_id, tenantId: a.tenant_id ?? null, quantity: 1 });
    }
    return out;
  }

  // ------------------------------------------------------------------ 5. rating

  /** The rating of one record on both sides (no writes). */
  private async rateRecord(r: UsageRecordDoc): Promise<{ cost: Rated | null; price: Rated | null; flags: UsageFlag[]; status: 'final' | 'unrated' }> {
    const flags = new Set<UsageFlag>(r.flags.filter((f) => f !== 'no_cost_rule' && f !== 'no_price_rule' && f !== 'currency_mismatch'));
    // A leg that carried no audio needs no rate.
    if (r.kind === 'call_leg' && r.quantity === 0) return { cost: null, price: null, flags: [...flags], status: 'final' };
    const input: RateInput = { usageKind: r.kind, direction: r.direction, leg: r.leg_kind, number: r.number_prefix, quantity: r.quantity, quantityUnit: r.quantity_unit, at: r.occurred_at };
    const side = async (kind: Side, keys: string[]): Promise<Rated | null> => {
      const card = await this.d.cards.cardAt(kind, keys, r.occurred_at);
      if (!card) return null;
      const rule = matchRule(card, input);
      if (!rule) return null;
      const rated = rateAmount(card, rule, input);
      const billableUnits = rated.billableUnits;
      // 0.9.0: a DID held for part of a day (released mid-day, or shared by two holders) carries a fractional day quantity.
      const amountMicros = r.kind === 'did_rental' && r.quantity > 0 && r.quantity < 1 ? mulDivHalfUp(rated.amountMicros, Math.round(r.quantity * 1_000_000), 1_000_000) : rated.amountMicros;
      return { card_id: card._id, card_version: card.version, rule_id: rule.id, currency: card.currency as Currency, billable_units: billableUnits, amount_micros: amountMicros };
    };
    const cost = r.kind === 'call_leg' && r.trunk ? await side('cost', [`trunk:${r.trunk}`, 'trunk:*']) : null;
    const price = r.app_id ? await side('price', [`app:${r.app_id}`, 'app:*']) : null;
    if (r.kind === 'call_leg' && r.trunk && !cost) flags.add('no_cost_rule');
    if (r.app_id && !price) flags.add('no_price_rule');
    if (cost && price && cost.currency !== price.currency) flags.add('currency_mismatch');
    return { cost, price, flags: [...flags], status: r.app_id && !price ? 'unrated' : 'final' };
  }

  private entry(r: UsageRecordDoc, side: Side, rated: Rated, rev: number): LedgerDoc {
    return {
      _id: `${r._id}#${side}#r${rev}`,
      usage_id: r._id,
      side,
      entry_type: 'charge',
      reverses: null,
      app_id: r.app_id,
      tenant_id: r.tenant_id,
      trunk: r.trunk,
      kind: r.kind,
      period: r.period,
      currency: rated.currency,
      amount_micros: rated.amount_micros,
      units: rated.billable_units,
      card: { id: rated.card_id, version: rated.card_version, rule_id: rated.rule_id },
      reason: null,
      created_at: this.d.now(),
      created_by: 'system',
    };
  }

  private static wroteCharge(x: Rated | null): x is Rated {
    return !!x && (x.amount_micros !== 0 || x.billable_units > 0);
  }

  /** Writes a new rating revision for one record (and the matching ledger entries) atomically. */
  private async commit(r: UsageRecordDoc, next: { cost: Rated | null; price: Rated | null; flags: UsageFlag[]; status: 'final' | 'unrated' }): Promise<boolean> {
    const rev = r.rating_rev + 1;
    const at = this.d.now();
    try {
      await this.d.store.transaction(async (tx) => {
        const res = await this.usage().updateOne({ _id: r._id, rating_rev: r.rating_rev }, { $set: { rating: { cost: next.cost, price: next.price }, flags: next.flags, status: next.status, rated_at: at, updated_at: at }, $inc: { rating_rev: 1 } }, { session: tx });
        if (!res.matchedCount) throw new Abort('another run rated this record');
        const entries: LedgerDoc[] = [];
        for (const side of ['cost', 'price'] as const) {
          const old = r.rating[side];
          // Only final ratings wrote ledger entries; an unrated record keeps its rating on the record but no charge.
          if (r.rating_rev > 0 && r.status === 'final' && RatingService.wroteCharge(old)) {
            entries.push({ ...this.entry(r, side, old, r.rating_rev), _id: `${r._id}#${side}#r${r.rating_rev}#x`, entry_type: 'reversal', reverses: `${r._id}#${side}#r${r.rating_rev}`, amount_micros: -old.amount_micros, units: -old.billable_units });
          }
          const nw = next[side];
          if (next.status === 'final' && RatingService.wroteCharge(nw)) entries.push(this.entry(r, side, nw, rev));
        }
        if (entries.length) await this.ledger().insertMany(entries, { session: tx, ordered: true });
      });
      return true;
    } catch (err) {
      // A concurrent run won: nothing was written by this attempt.
      if (err instanceof Abort || isDuplicateKey(err)) return false;
      throw err;
    }
  }

  private async rateFinal(): Promise<{ rated: number; unrated: number }> {
    const rows = await this.usage().find({ status: 'final', rating_rev: 0 }, { sort: { occurred_at: 1 }, limit: ITEM_LIMIT }).toArray();
    let rated = 0;
    let unrated = 0;
    for (const r of rows) {
      const next = await this.rateRecord(r);
      if (await this.commit(r, next)) {
        if (next.status === 'unrated') unrated++;
        else rated++;
      }
    }
    return { rated, unrated };
  }

  // ------------------------------------------------------------------ 6. owner rerate

  /** Recomputes final and unrated records of closed (not invoiced) months; differences become reversal + new charge. */
  async rerate(input: { from: string; to: string; side?: Side }, actorId: string, meta: RequestMeta = {}): Promise<{ examined: number; changed: number }> {
    if (!PERIOD_RE.test(input.from) || !PERIOD_RE.test(input.to) || input.from > input.to) throw new BillingError('validation_failed', 'from and to must be months (YYYY-MM) with from <= to');
    const invoiced = await this.d.store.col<{ period: string }>('invoices').findOne({ state: 'issued', period: { $gte: input.from, $lte: input.to } });
    if (invoiced) throw new BillingError('period_invoiced', `${invoiced.period} already has an issued usage statement; void it before re-rating`);
    const rows = await this.usage().find({ status: { $in: ['final', 'unrated'] }, rating_rev: { $gt: 0 }, period: { $gte: input.from, $lte: input.to } }, { sort: { occurred_at: 1 }, limit: ITEM_LIMIT }).toArray();
    let changed = 0;
    for (const r of rows) {
      const next = await this.rateRecord(r);
      // Only the selected side may change.
      if (input.side === 'cost') next.price = r.rating.price;
      if (input.side === 'price') next.cost = r.rating.cost;
      const same = (a: Rated | null, b: Rated | null) => (a === null && b === null) || (!!a && !!b && a.amount_micros === b.amount_micros && a.card_id === b.card_id && a.rule_id === b.rule_id && a.billable_units === b.billable_units);
      if (same(next.cost, r.rating.cost) && same(next.price, r.rating.price) && next.status === r.status) continue;
      if (await this.commit(r, next)) changed++;
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'billing.rerate', targetType: 'usage', result: 'success', ip: meta.ip, requestId: meta.requestId, details: { from: input.from, to: input.to, side: input.side ?? 'both', examined: rows.length, changed } });
    return { examined: rows.length, changed };
  }
}


import { randomUUID } from 'node:crypto';
import type { Tx } from '../database/mongo';
import { FINAL_STATES, isFinal, type CallSessionDoc, type CallState } from '../telephony/call-model';
import { E164_RE } from '../telephony/sip-model';
import type { BizenlyDeps } from './deps';
import type { BzDidDoc, ChannelAllocationDoc, ChannelReservationDoc, ChannelReservationKind } from './model';
import type { AdmitInput, AdmitResult, CapacityGate } from './ports';
import { allocationCounters, capOf, committedOf, poolUseOf, type CounterFields } from './capacity-model';

/**
 * D7 live admission (controlled runtime mode). One reservation row per admitted call (`channel_reservations._id` = call
 * session id) or AI / translation session (`ai:<sessionId>` / `translation:<sessionId>`), written in ONE transaction with a
 * guarded `$inc` of the tenant's `channel_allocations` counters, so the invariant
 *   in_use == number of call reservations of the tenant (in_use_inbound / in_use_outbound per direction, ai_in_use,
 *   translation_in_use per kind)
 * holds after every commit, and a limit can never be passed: the transaction re-reads the allocation under snapshot
 * isolation, a concurrent writer of the same document makes one of the two retry, and the update itself carries the
 * guard. Admissions of one application are additionally serialised in this process (single-server design), which makes
 * the cross-workstation checks (shared pool, per-DID count) exact as well.
 *
 * Tenants WITHOUT an allocation row are not limited (`reserved: false`), except by an owner-set per-DID `max_concurrent`.
 * Internal calls (voice account to voice account) use no trunk channel and are never counted.
 * The reconciler `tick()` (30 s) frees reservations whose call is final or absent for more than 90 s, ends calls that passed
 * their workstation's maximum duration, repairs counter drift and publishes throttled `channel.usage.updated` events.
 */

const NOT_LIMITED: AdmitResult = { ok: true, reserved: false };
/** A reservation whose call session is absent (or final) for this long is freed by the reconciler. */
export const RESERVATION_GRACE_MS = 90_000;
/** Talk-minute aggregates are cached this long per tenant and period. */
const MINUTES_CACHE_MS = 30_000;
/** At most one `channel.usage.updated` per workstation in this window (the tick publishes what is left over). */
export const USAGE_EVENT_MIN_MS = 15_000;
const SCAN_PAGE = 500;
const SCAN_MAX = 20_000;
/** Most merged_into hops the reconciler follows (a conference merged into another, and so on). */
const MERGE_DEPTH = 8;

type AiKind = 'ai' | 'translation';
type Refusal = Extract<AdmitResult, { ok: false }>;
/** One step of an application's admission chain; `notice` (the refusal event) runs after the step has left the chain. */
type Step = { result: AdmitResult; notice?: () => Promise<void> };

export class CapacityGateImpl implements CapacityGate {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly cpsWindow = new Map<string, number[]>();
  private readonly minutes = new Map<string, { at: number; seconds: number }>();
  /** tenant -> application of workstations whose counters changed since the last usage event. */
  private readonly dirty = new Map<string, string>();
  private readonly lastUsage = new Map<string, number>();
  private ticking = false;

  constructor(private readonly d: BizenlyDeps) {}

  private allocs() {
    return this.d.store.col<ChannelAllocationDoc>('channel_allocations');
  }
  private resv() {
    return this.d.store.col<ChannelReservationDoc>('channel_reservations');
  }

  /** Runs admissions of one application one after the other (in this process). */
  private serial<T>(appId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(appId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.chains.set(appId, next);
    const cleanup = () => {
      if (this.chains.get(appId) === next) this.chains.delete(appId);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  // ------------------------------------------------------------------------ calls

  /**
   * Runs allocation writes (create, change, delete by CapacityService) on the same per-application chain as the
   * admissions and releases, so a new allocation's counters are seeded from a reservation set no admission or release
   * of this application is changing at that moment.
   */
  serialFor<T>(appId: string, fn: () => Promise<T>): Promise<T> {
    return this.serial(appId, fn);
  }

  /** Ends one step of the chain: the refusal event is published after the step, so it never holds up other admissions. */
  private async settle(step: Step): Promise<AdmitResult> {
    if (step.notice) await step.notice();
    return step.result;
  }

  async admit(input: AdmitInput): Promise<AdmitResult> {
    const { sessionId, appId, tenantId } = input;
    if (typeof sessionId !== 'string' || !sessionId || !appId || !tenantId) return NOT_LIMITED;
    if (input.direction !== 'inbound' && input.direction !== 'outbound') return NOT_LIMITED;
    const did = typeof input.did === 'string' && E164_RE.test(input.did) ? input.did : null;
    const direction = input.direction;
    return this.settle(await this.serial(appId, () => this.admitCall(sessionId, appId, tenantId, did, direction)));
  }

  private async admitCall(sessionId: string, appId: string, tenantId: string, did: string | null, direction: 'inbound' | 'outbound'): Promise<Step> {
    // Idempotent per session: an API-originated call was admitted when its request was accepted.
    if (await this.resv().findOne({ _id: sessionId }, { projection: { _id: 1 } })) return { result: { ok: true, reserved: true } };
    const [alloc, didDoc] = await Promise.all([
      this.allocs().findOne({ _id: tenantId, app_id: appId }),
      did ? this.d.store.col<BzDidDoc>('did_numbers').findOne({ _id: did }, { projection: { max_concurrent: 1 } }) : Promise.resolve(null),
    ]);
    const didMax = typeof didDoc?.max_concurrent === 'number' ? didDoc.max_concurrent : null;
    if (!alloc && didMax === null) return { result: NOT_LIMITED };

    if (alloc) {
      const pre = await this.preChecks(alloc);
      if (pre) return this.refused(appId, tenantId, alloc, pre, { direction, did, sessionId });
    }

    const now = this.d.now();
    const outcome = await this.d.store.transaction(async (tx): Promise<{ refusal: Refusal; alloc: ChannelAllocationDoc | null } | { refusal: null; counted: boolean }> => {
      if (didMax !== null) {
        const n = await this.resv().countDocuments({ did, kind: 'call' }, { session: tx });
        if (n >= didMax) return { refusal: { ok: false, limit: 'did_concurrency', reason: `the number ${did} carries at most ${didMax} concurrent calls` }, alloc };
      }
      const cur = await this.allocs().findOne({ _id: tenantId, app_id: appId }, { session: tx });
      if (cur) {
        const cap = capOf(cur);
        if (cur.in_use >= cap) return { refusal: { ok: false, limit: 'workstation_channels', reason: `the workstation uses all of its ${cap} channels` }, alloc: cur };
        const dirMax = direction === 'inbound' ? cur.inbound_max : cur.outbound_max;
        const dirUse = direction === 'inbound' ? (cur.in_use_inbound ?? 0) : (cur.in_use_outbound ?? 0);
        if (typeof dirMax === 'number' && dirUse >= dirMax) return { refusal: { ok: false, limit: 'direction', reason: `the workstation allows at most ${dirMax} ${direction} calls at a time` }, alloc: cur };
        if (cur.in_use >= committedOf(cur)) {
          // Above its dedicated channels the workstation draws from the application's shared remainder.
          const ent = await this.d.entitlements.get(appId, tx);
          const pool = Math.max(0, ent.channels_total - ent.channels_committed);
          const all = await this.allocs()
            .find({ app_id: appId }, { session: tx, projection: { mode: 1, channels: 1, in_use: 1 } })
            .toArray();
          const used = all.reduce((s, a) => s + poolUseOf(a), 0);
          if (used >= pool) return { refusal: { ok: false, limit: 'workstation_channels', reason: 'the shared channel pool of the application is in use' }, alloc: cur };
        }
        const guard: Record<string, unknown> = { _id: tenantId, app_id: appId, in_use: { $lt: cap } };
        if (typeof dirMax === 'number') guard[direction === 'inbound' ? 'in_use_inbound' : 'in_use_outbound'] = { $not: { $gte: dirMax } };
        const r = await this.allocs().updateOne(guard, { $inc: { in_use: 1, [direction === 'inbound' ? 'in_use_inbound' : 'in_use_outbound']: 1 } }, { session: tx });
        if (r.matchedCount !== 1) return { refusal: { ok: false, limit: 'workstation_channels', reason: 'the workstation channels changed meanwhile' }, alloc: cur };
      }
      await this.resv().insertOne(
        { _id: sessionId, kind: 'call', app_id: appId, tenant_id: tenantId, did, direction, session_id: sessionId, max_call_duration_sec: cur?.max_call_duration_sec ?? null, created_at: now },
        { session: tx },
      );
      return { refusal: null, counted: cur !== null };
    });
    if (outcome.refusal) return this.refused(appId, tenantId, outcome.alloc, outcome.refusal, { direction, did, sessionId });
    if (alloc?.cps) this.noteCps(tenantId);
    if (outcome.counted) this.touch(appId, tenantId);
    return { result: { ok: true, reserved: true } };
  }

  /** cps (1 s window, this process) and daily / monthly talk minutes; null = fine. */
  private async preChecks(alloc: ChannelAllocationDoc): Promise<Refusal | null> {
    if (typeof alloc.cps === 'number') {
      const t = this.d.now().getTime();
      const list = (this.cpsWindow.get(alloc.tenant_id) ?? []).filter((x) => t - x < 1000);
      this.cpsWindow.set(alloc.tenant_id, list);
      if (list.length >= alloc.cps) return { ok: false, limit: 'cps', reason: `the workstation starts at most ${alloc.cps} calls per second` };
    }
    for (const period of ['day', 'month'] as const) {
      const max = period === 'day' ? alloc.daily_minutes : alloc.monthly_minutes;
      if (typeof max !== 'number') continue;
      const seconds = await this.talkSeconds(alloc.app_id, alloc.tenant_id, period);
      if (seconds >= max * 60) return { ok: false, limit: 'minutes', reason: `the workstation used its ${max} ${period === 'day' ? 'daily' : 'monthly'} call minutes` };
    }
    return null;
  }

  private noteCps(tenantId: string): void {
    const t = this.d.now().getTime();
    const list = (this.cpsWindow.get(tenantId) ?? []).filter((x) => t - x < 1000);
    list.push(t);
    this.cpsWindow.set(tenantId, list);
    if (this.cpsWindow.size > 5000) for (const [k, v] of this.cpsWindow) if (!v.some((x) => t - x < 1000)) this.cpsWindow.delete(k);
  }

  /** Talk seconds of the tenant's calls since the start of the UTC day / month (finished calls; cached 30 s). */
  async talkSeconds(appId: string, tenantId: string, period: 'day' | 'month'): Promise<number> {
    const now = this.d.now();
    const start = period === 'day' ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const key = `${tenantId}|${period}|${start.getTime()}`;
    const hit = this.minutes.get(key);
    const t = now.getTime();
    if (hit && t - hit.at < MINUTES_CACHE_MS) return hit.seconds;
    const rows = await this.d.store
      .col<CallSessionDoc & { app_id?: string; tenant_id?: string }>('call_sessions')
      .aggregate<{ s: number }>([{ $match: { app_id: appId, tenant_id: tenantId, created_at: { $gte: start }, talk_seconds: { $gt: 0 } } }, { $group: { _id: null, s: { $sum: '$talk_seconds' } } }])
      .toArray();
    const seconds = rows[0]?.s ?? 0;
    this.minutes.set(key, { at: t, seconds });
    if (this.minutes.size > 5000) for (const [k, v] of this.minutes) if (t - v.at >= MINUTES_CACHE_MS) this.minutes.delete(k);
    return seconds;
  }

  /**
   * The call is over (or never came to exist): its channel reservation and the AI / translation slots held for it
   * (`ai:<id>`, `translation:<id>`, e.g. taken before an AI call was dialled) are given back. Idempotent.
   */
  async release(sessionId: string): Promise<void> {
    if (typeof sessionId !== 'string' || !sessionId) return;
    const ids = [sessionId, `ai:${sessionId}`, `translation:${sessionId}`];
    const held = await this.resv().find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray(); // most calls hold none
    for (const r of held) await this.releaseRow(r._id);
  }

  // ------------------------------------------------------------------------ AI and translation sessions

  /**
   * One slot per call and kind (`<kind>:<callSessionId>`). Each admission hands out a new `token`; asking again for a slot
   * the call already holds (taken before dialling, or by an earlier session whose release is still on its way) moves the
   * slot to the new holder, so a late release with the earlier token frees nothing (releaseAi with the token).
   */
  async admitAi(input: { id: string; kind: AiKind; appId: string | null; tenantId: string | null }): Promise<AdmitResult> {
    const { id, kind, appId, tenantId } = input;
    if (typeof id !== 'string' || !id || !appId || !tenantId || (kind !== 'ai' && kind !== 'translation')) return NOT_LIMITED;
    return this.settle(await this.serial(appId, async (): Promise<Step> => {
      const rid = `${kind}:${id}`;
      const token = randomUUID();
      if (await this.resv().findOneAndUpdate({ _id: rid }, { $set: { token } }, { projection: { _id: 1 } })) return { result: { ok: true, reserved: true, token } };
      if (!(await this.allocs().findOne({ _id: tenantId, app_id: appId }, { projection: { _id: 1 } }))) return { result: NOT_LIMITED };
      const now = this.d.now();
      const field = kind === 'ai' ? 'ai_in_use' : 'translation_in_use';
      const outcome = await this.d.store.transaction(async (tx): Promise<{ refusal: Refusal | null; alloc: ChannelAllocationDoc | null }> => {
        const cur = await this.allocs().findOne({ _id: tenantId, app_id: appId }, { session: tx });
        if (!cur) return { refusal: null, alloc: null };
        const max = kind === 'ai' ? cur.ai_sessions : cur.translation_sessions;
        const used = (kind === 'ai' ? cur.ai_in_use : cur.translation_in_use) ?? 0;
        const limit = kind === 'ai' ? 'ai_sessions' : 'translation_sessions';
        const what = kind === 'ai' ? 'AI agent' : 'translation';
        // null: the workstation sets no limit of its own; the session is still counted, so usage and release stay symmetric
        const open = max === null || max === undefined;
        if (!open && used >= max) return { refusal: { ok: false, limit, reason: `the workstation allows at most ${max} ${what} sessions at a time` }, alloc: cur };
        const r = await this.allocs().updateOne({ _id: tenantId, app_id: appId, ...(open ? {} : { [field]: { $not: { $gte: max } } }) }, { $inc: { [field]: 1 } }, { session: tx });
        if (r.matchedCount !== 1) return { refusal: { ok: false, limit, reason: `the workstation ${what} sessions changed meanwhile` }, alloc: cur };
        await this.resv().insertOne({ _id: rid, kind, app_id: appId, tenant_id: tenantId, did: null, direction: null, session_id: id, max_call_duration_sec: null, created_at: now, token }, { session: tx });
        return { refusal: null, alloc: cur };
      });
      if (outcome.refusal) return this.refused(appId, tenantId, outcome.alloc, outcome.refusal, { sessionId: id });
      if (!outcome.alloc) return { result: NOT_LIMITED };
      this.touch(appId, tenantId);
      return { result: { ok: true, reserved: true, token } };
    }));
  }

  // ------------------------------------------------------------------------ conference legs

  /**
   * One reservation row per conference leg (`conf:<callSessionId>:<token>`), counted against the workstation's
   * `conference_legs`. The count is taken from the rows inside the transaction, on the application's admission chain.
   * No allocation row: not limited.
   */
  async admitConference(input: { sessionId: string; appId: string | null; tenantId: string | null }): Promise<AdmitResult> {
    const { sessionId, appId, tenantId } = input;
    if (typeof sessionId !== 'string' || !sessionId || !appId || !tenantId) return NOT_LIMITED;
    return this.settle(await this.serial(appId, async (): Promise<Step> => {
      if (!(await this.allocs().findOne({ _id: tenantId, app_id: appId }, { projection: { _id: 1 } }))) return { result: NOT_LIMITED };
      const token = randomUUID();
      const now = this.d.now();
      const outcome = await this.d.store.transaction(async (tx): Promise<{ refusal: Refusal | null; alloc: ChannelAllocationDoc | null }> => {
        const cur = await this.allocs().findOne({ _id: tenantId, app_id: appId }, { session: tx });
        if (!cur) return { refusal: null, alloc: null };
        const max = cur.conference_legs ?? null; // null: no limit of the workstation's own
        const used = await this.resv().countDocuments({ tenant_id: tenantId, kind: 'conference_leg' }, { session: tx });
        if (max !== null && used >= max) return { refusal: { ok: false, limit: 'conference_legs', reason: `the workstation allows at most ${max} conference legs at a time` }, alloc: cur };
        await this.resv().insertOne({ _id: `conf:${sessionId}:${token}`, kind: 'conference_leg', app_id: appId, tenant_id: tenantId, did: null, direction: null, session_id: sessionId, max_call_duration_sec: null, created_at: now, token, leg_id: null }, { session: tx });
        return { refusal: null, alloc: cur };
      });
      if (outcome.refusal) return this.refused(appId, tenantId, outcome.alloc, outcome.refusal, { sessionId });
      if (!outcome.alloc) return { result: NOT_LIMITED };
      return { result: { ok: true, reserved: true, token } };
    }));
  }

  async attachConferenceLeg(sessionId: string, token: string, legId: string): Promise<void> {
    if (!sessionId || !token || !legId) return;
    await this.resv().updateOne({ _id: `conf:${sessionId}:${token}`, kind: 'conference_leg' }, { $set: { leg_id: legId } });
  }

  /** The leg left the call: its slot is free at once. */
  async releaseConferenceLegOf(sessionId: string, legId: string): Promise<void> {
    if (!sessionId || !legId) return;
    const rows = await this.resv().find({ session_id: sessionId, kind: 'conference_leg', leg_id: legId }, { projection: { _id: 1 } }).toArray();
    for (const r of rows) await this.releaseRow(r._id);
  }

  async releaseConferenceLeg(sessionId: string, token: string): Promise<void> {
    if (!sessionId || !token) return;
    await this.releaseRow(`conf:${sessionId}:${token}`);
  }

  /** Gives the slot back; with `token` only while that admission still holds it (a newer admission of the same call keeps it). */
  async releaseAi(id: string, kind: AiKind, token?: string): Promise<void> {
    if (typeof id !== 'string' || !id || (kind !== 'ai' && kind !== 'translation')) return;
    await this.releaseRow(`${kind}:${id}`, typeof token === 'string' && token ? token : undefined);
  }

  /** Spec 13: the workstation's monthly AI budget in minor units (null: no allocation or no budget; the AI modes enforce it). */
  async aiBudgetMinor(appId: string, tenantId: string): Promise<number | null> {
    if (!appId || !tenantId) return null;
    const a = await this.allocs().findOne({ _id: tenantId, app_id: appId }, { projection: { ai_budget_minor: 1 } });
    return typeof a?.ai_budget_minor === 'number' ? a.ai_budget_minor : null;
  }

  // ------------------------------------------------------------------------ shared

  /**
   * Deletes one reservation and gives its unit back, in one transaction (idempotent: a second call finds nothing). Runs on
   * the application's chain, so it never overlaps an admission or an allocation write of the same application.
   */
  private async releaseRow(rid: string, token?: string): Promise<boolean> {
    const seen = await this.resv().findOne({ _id: rid }, { projection: { app_id: 1, token: 1 } });
    if (!seen || (token !== undefined && seen.token !== token)) return false; // most calls hold none
    const row = await this.serial(seen.app_id, () =>
      this.d.store.transaction(async (tx) => {
        const doc = await this.resv().findOneAndDelete(token !== undefined ? { _id: rid, token } : { _id: rid }, { session: tx });
        if (!doc) return null;
        const field = counterField(doc);
        if (field) {
          const dec: Record<string, unknown> = { [field]: { $max: [0, { $add: [{ $ifNull: [`$${field}`, 0] }, -1] }] } };
          if (doc.kind === 'call') dec.in_use = { $max: [0, { $add: [{ $ifNull: ['$in_use', 0] }, -1] }] };
          await this.allocs().updateOne({ _id: doc.tenant_id, app_id: doc.app_id }, [{ $set: dec }], { session: tx });
        }
        return doc;
      }),
    );
    if (row) this.touch(row.app_id, row.tenant_id);
    return row !== null;
  }

  /**
   * Answers the refusal; `channel.limit.reached` (at most once per workstation, limit kind and minute) is published by
   * settle() after the chain step, so a slow event write never delays other admissions of the application.
   */
  private refused(appId: string, tenantId: string, alloc: ChannelAllocationDoc | null, r: Refusal, ctx: { direction?: string; did?: string | null; sessionId?: string }): Step {
    return { result: r, notice: () => this.publishRefusal(appId, tenantId, alloc, r, ctx) };
  }

  private async publishRefusal(appId: string, tenantId: string, alloc: ChannelAllocationDoc | null, r: Refusal, ctx: { direction?: string; did?: string | null; sessionId?: string }): Promise<void> {
    const minute = Math.floor(this.d.now().getTime() / 60_000);
    const max =
      r.limit === 'workstation_channels' ? (alloc ? capOf(alloc) : null)
      : r.limit === 'direction' ? (ctx.direction === 'inbound' ? alloc?.inbound_max : alloc?.outbound_max) ?? null
      : r.limit === 'cps' ? alloc?.cps ?? null
      : r.limit === 'ai_sessions' ? alloc?.ai_sessions ?? null
      : r.limit === 'translation_sessions' ? alloc?.translation_sessions ?? null
      : r.limit === 'conference_legs' ? alloc?.conference_legs ?? null
      : null;
    await this.d.bus
      .publish({
        appId,
        tenantId,
        type: 'channel.limit.reached',
        data: {
          limit: r.limit,
          max,
          workstationId: alloc?.workstation_id ?? null,
          tenantId,
          direction: ctx.direction ?? null,
          did: ctx.did ?? null,
          reason: r.reason,
          ...(alloc ? { inUse: alloc.in_use, channels: alloc.channels, burst: alloc.burst } : {}),
        },
        dedupeKey: `channel.limit:${tenantId}:${r.limit}:${minute}`,
        workstationId: alloc?.workstation_id ?? null,
        agencyId: alloc?.agency_id ?? null,
      })
      .catch((e) => this.d.log('warn', `could not publish channel.limit.reached: ${String(e)}`));
  }

  /** Marks the workstation's counters changed; publishes `channel.usage.updated` now unless one went out within 15 s. */
  private touch(appId: string, tenantId: string): void {
    this.dirty.set(tenantId, appId);
    const last = this.lastUsage.get(tenantId) ?? 0;
    if (this.d.now().getTime() - last < USAGE_EVENT_MIN_MS) return;
    void this.publishUsage(tenantId).catch((e) => this.d.log('warn', `could not publish channel.usage.updated: ${String(e)}`));
  }

  private async publishUsage(tenantId: string): Promise<void> {
    const appId = this.dirty.get(tenantId);
    if (!appId) return;
    const t = this.d.now().getTime();
    this.dirty.delete(tenantId);
    this.lastUsage.set(tenantId, t);
    if (this.lastUsage.size > 10_000) for (const [k, v] of this.lastUsage) if (t - v > USAGE_EVENT_MIN_MS) this.lastUsage.delete(k);
    const a = await this.allocs().findOne({ _id: tenantId, app_id: appId });
    if (!a) return;
    const cap = capOf(a);
    await this.d.bus.publish({
      appId,
      tenantId,
      type: 'channel.usage.updated',
      data: {
        workstationId: a.workstation_id,
        tenantId,
        channels: a.channels,
        burst: a.burst,
        inUse: a.in_use,
        inUseInbound: a.in_use_inbound ?? 0,
        inUseOutbound: a.in_use_outbound ?? 0,
        aiInUse: a.ai_in_use ?? 0,
        translationInUse: a.translation_in_use ?? 0,
        utilisationPct: cap > 0 ? Math.round((a.in_use / cap) * 100) : null,
      },
      dedupeKey: `channel.usage:${tenantId}:${t}`,
      workstationId: a.workstation_id,
      agencyId: a.agency_id,
    });
  }

  // ------------------------------------------------------------------------ reconciler

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.reapStale().catch((e) => this.d.log('warn', `capacity reconciler (stale reservations): ${String(e)}`));
      await this.enforceMaxDuration().catch((e) => this.d.log('warn', `capacity reconciler (max call duration): ${String(e)}`));
      await this.repairDrift().catch((e) => this.d.log('warn', `capacity reconciler (counter drift): ${String(e)}`));
      for (const tenantId of [...this.dirty.keys()]) {
        if (this.d.now().getTime() - (this.lastUsage.get(tenantId) ?? 0) < USAGE_EVENT_MIN_MS) continue;
        await this.publishUsage(tenantId).catch((e) => this.d.log('warn', `could not publish channel.usage.updated: ${String(e)}`));
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Frees reservations whose call session is final, or absent (and no API request is still originating) for > 90 s. */
  private async reapStale(): Promise<number> {
    const cutoff = new Date(this.d.now().getTime() - RESERVATION_GRACE_MS);
    let freed = 0;
    let after: { at: Date; id: string } | null = null;
    for (let scanned = 0; scanned < SCAN_MAX; ) {
      const filter: Record<string, unknown> = after
        ? { created_at: { $lte: cutoff }, $or: [{ created_at: { $gt: after.at } }, { created_at: after.at, _id: { $gt: after.id } }] }
        : { created_at: { $lte: cutoff } };
      const rows = await this.resv().find(filter, { sort: { created_at: 1, _id: 1 }, limit: SCAN_PAGE }).toArray();
      if (!rows.length) break;
      scanned += rows.length;
      const last = rows[rows.length - 1]!;
      after = { at: last.created_at, id: last._id };
      const ids = [...new Set(rows.map((r) => r.session_id))];
      const sessions = await this.d.store
        .col<CallSessionDoc>('call_sessions')
        .find({ _id: { $in: ids } }, { projection: { state: 1, merged_into: 1, legs: 1 } })
        .toArray();
      const byId = new Map(sessions.map((s) => [s._id, s]));
      // A merged call's parties live on in the call it was merged into: its reservation stays while that call is live.
      const live = await this.liveMergeTargets(sessions);
      const missing = ids.filter((id) => !byId.has(id));
      const originating = new Set(
        (missing.length
          ? await this.d.store
              .col<{ _id: string; state: string }>('call_requests')
              .find({ _id: { $in: missing }, state: 'originating' }, { projection: { _id: 1 } })
              .toArray()
          : []
        ).map((r) => r._id),
      );
      for (const r of rows) {
        const s = byId.get(r.session_id);
        const keep = s ? !isFinal(s.state) || (s.merged_into !== null && s.merged_into !== undefined && live.has(s._id)) : originating.has(r.session_id);
        // A conference leg slot is also free once its leg has left the call (a leg of a merged call is looked up on the call it joined).
        if (keep && r.kind === 'conference_leg' && r.leg_id && s && !isFinal(s.state) && s.legs?.some((l) => l.channel_id === r.leg_id) && s.legs.find((l) => l.channel_id === r.leg_id)?.state === 'gone') {
          if (await this.releaseRow(r._id)) freed++;
          continue;
        }
        if (keep) continue;
        if (await this.releaseRow(r._id)) freed++;
      }
      if (rows.length < SCAN_PAGE) break;
    }
    return freed;
  }

  /**
   * Ids of merged (final) sessions whose parties are still on a live call: the merged_into chain is followed (B merged
   * into A, A later merged into C: B's parties are in C) until a session that is not final. A chain that ends in a final
   * or missing session, or runs longer than MERGE_DEPTH, frees the reservation.
   */
  private async liveMergeTargets(sessions: Pick<CallSessionDoc, '_id' | 'state' | 'merged_into'>[]): Promise<Set<string>> {
    const out = new Set<string>();
    // current hop of each merged session still being followed
    let hop = new Map<string, string>();
    for (const s of sessions) if (isFinal(s.state) && s.merged_into) hop.set(s._id, s.merged_into);
    for (let depth = 0; depth < MERGE_DEPTH && hop.size; depth++) {
      const targets = await this.d.store
        .col<CallSessionDoc>('call_sessions')
        .find({ _id: { $in: [...new Set(hop.values())] } }, { projection: { state: 1, merged_into: 1 } })
        .toArray();
      const t = new Map(targets.map((x) => [x._id, x]));
      const next = new Map<string, string>();
      for (const [origin, at] of hop) {
        const x = t.get(at);
        if (!x) continue; // missing: nothing holds the parties
        if (!isFinal(x.state)) out.add(origin);
        else if (x.merged_into && x.merged_into !== origin) next.set(origin, x.merged_into);
      }
      hop = next;
    }
    return out;
  }

  /** Hangs up answered calls that passed the maximum duration their workstation had when they were admitted. */
  private async enforceMaxDuration(): Promise<number> {
    const rows = await this.resv()
      .find({ kind: 'call', max_call_duration_sec: { $gt: 0 } }, { projection: { _id: 1, session_id: 1, app_id: 1, tenant_id: 1, max_call_duration_sec: 1 }, limit: SCAN_MAX })
      .toArray();
    if (!rows.length) return 0;
    const t = this.d.now().getTime();
    const sessions = await this.d.store
      .col<CallSessionDoc>('call_sessions')
      .find({ _id: { $in: rows.map((r) => r.session_id) }, state: { $nin: [...FINAL_STATES] as CallState[] }, answered_at: { $ne: null } }, { projection: { _id: 1, answered_at: 1 } })
      .toArray();
    const answered = new Map(sessions.map((s) => [s._id, s.answered_at!]));
    let ended = 0;
    for (const r of rows) {
      const at = answered.get(r.session_id);
      if (!at || !r.max_call_duration_sec || t - at.getTime() < r.max_call_duration_sec * 1000) continue;
      try {
        await this.d.runtime().hangup(r.session_id, { reason: 'normal' }, 'system', {}, 'application');
        ended++;
      } catch (e) {
        // Already ending (or ARI away): the next tick tries again while the call is live.
        this.d.log('warn', `max call duration: hangup of ${r.session_id} failed: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      await this.d.audit
        .append({ actorType: 'system', actorId: 'capacity', action: 'bizenly.capacity.max_duration_ended', targetType: 'call', targetId: r.session_id, result: 'success', details: { tenantId: r.tenant_id, maxCallDurationSec: r.max_call_duration_sec } })
        .catch(() => undefined);
      const alloc = await this.allocs().findOne({ _id: r.tenant_id, app_id: r.app_id });
      await this.d.bus
        .publish({
          appId: r.app_id,
          tenantId: r.tenant_id,
          type: 'channel.limit.reached',
          data: { limit: 'max_call_duration', max: r.max_call_duration_sec, workstationId: alloc?.workstation_id ?? null, tenantId: r.tenant_id, callId: r.session_id },
          dedupeKey: `channel.limit:max_duration:${r.session_id}`,
          sessionId: r.session_id,
          workstationId: alloc?.workstation_id ?? null,
          agencyId: alloc?.agency_id ?? null,
        })
        .catch((e) => this.d.log('warn', `could not publish channel.limit.reached: ${String(e)}`));
    }
    return ended;
  }

  /** Recomputes the counters of every allocation from its reservations; repairs (in a transaction) where they differ. */
  private async repairDrift(): Promise<number> {
    const counts = await this.countsByTenant(null);
    let repaired = 0;
    const cursor = this.allocs().find({}, { projection: { _id: 1, app_id: 1, in_use: 1, in_use_inbound: 1, in_use_outbound: 1, ai_in_use: 1, translation_in_use: 1 } });
    for await (const a of cursor) {
      const want = counts.get(a._id) ?? allocationCounters([]);
      if (sameCounters(a, want)) continue;
      await this.d.store.transaction(async (tx) => {
        const fresh = await this.countsByTenant(a._id, tx);
        await this.allocs().updateOne({ _id: a._id }, { $set: fresh.get(a._id) ?? allocationCounters([]) }, { session: tx });
      });
      repaired++;
      this.touch(a.app_id, a._id);
    }
    return repaired;
  }

  private async countsByTenant(tenantId: string | null, tx?: Tx): Promise<Map<string, CounterFields>> {
    const rows = await this.resv()
      .aggregate<{ _id: { t: string; k: ChannelReservationKind; d: string | null }; n: number }>(
        [...(tenantId ? [{ $match: { tenant_id: tenantId } }] : []), { $group: { _id: { t: '$tenant_id', k: '$kind', d: '$direction' }, n: { $sum: 1 } } }],
        tx ? { session: tx } : {},
      )
      .toArray();
    const by = new Map<string, { kind: ChannelReservationKind; direction: string | null; n: number }[]>();
    for (const r of rows) {
      const list = by.get(r._id.t) ?? [];
      list.push({ kind: r._id.k, direction: r._id.d ?? null, n: r.n });
      by.set(r._id.t, list);
    }
    return new Map([...by].map(([t, list]) => [t, allocationCounters(list)]));
  }
}

function counterField(r: Pick<ChannelReservationDoc, 'kind' | 'direction'>): string | null {
  if (r.kind === 'ai') return 'ai_in_use';
  if (r.kind === 'translation') return 'translation_in_use';
  if (r.direction === 'inbound') return 'in_use_inbound';
  if (r.direction === 'outbound') return 'in_use_outbound';
  return null;
}

function sameCounters(a: Partial<CounterFields>, b: CounterFields): boolean {
  return (a.in_use ?? 0) === b.in_use && (a.in_use_inbound ?? 0) === b.in_use_inbound && (a.in_use_outbound ?? 0) === b.in_use_outbound && (a.ai_in_use ?? 0) === b.ai_in_use && (a.translation_in_use ?? 0) === b.translation_in_use;
}

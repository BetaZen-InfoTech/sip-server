import { createHmac, randomUUID } from 'node:crypto';
import type { Store } from '../../database/mongo';
import type { RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../audit-log';
import { FRAUD_LIMIT_KEY_RE, FRAUD_POLICY_SETTING, FraudLimitInput, FraudPolicyInput, fraudPolicyOf, kindOfLimitKey, type FraudEventDoc, type FraudLimitDoc, type FraudPolicy } from '../security-model';
import type { FraudDecision, FraudGuard, FraudReason, OutboundAdmission } from './contracts';
import { classifyDestination } from './destination';
import { SpendTracker, type SimulateFn } from './spend';
import { parseMoney } from '../../billing/money';

/**
 * The fraud guard of the call runtime (ADR-62): destination classes, per-endpoint call rate, per-trunk inbound call rate and daily
 * spend caps. Concurrency limits are returned as numbers and enforced by the runtime itself, together with its capacity checks, so
 * a burst of simultaneous calls cannot overshoot them. Everything fails closed.
 */
const CACHE_MS = 10_000;
const EVENT_FLUSH_MS = 2_000;
const EVENT_BUFFER_MAX = 50;

const MESSAGES: Record<FraudReason, string> = {
  destination_blocked: 'this destination is blocked by the fraud policy',
  international_blocked: 'international calls to this destination are not allowed',
  endpoint_cps: 'too many calls per second from this endpoint',
  endpoint_concurrency: 'the endpoint reached its concurrent call limit',
  app_concurrency: 'the application reached its concurrent call limit',
  trunk_inbound_cps: 'too many new inbound calls per second on this trunk',
  spend_cap_endpoint: 'the daily spend cap of this endpoint is reached',
  spend_cap_app: 'the daily spend cap of this application is reached',
  spend_cap_global: 'the daily spend cap of the server is reached',
  spend_unrated: 'a spend cap is set but this destination has no cost rate: the call is refused',
  guard_error: 'the fraud guard could not decide: the call is refused',
};
const CAUSE: Record<FraudReason, 21 | 34> = {
  destination_blocked: 21,
  international_blocked: 21,
  endpoint_cps: 34,
  endpoint_concurrency: 34,
  app_concurrency: 34,
  trunk_inbound_cps: 34,
  spend_cap_endpoint: 21,
  spend_cap_app: 21,
  spend_cap_global: 21,
  spend_unrated: 21,
  guard_error: 21,
};
const refuse = (reason: FraudReason): FraudDecision => ({ ok: false, reason, cause: CAUSE[reason], message: MESSAGES[reason] });

export class FraudError extends Error {
  override readonly name = 'FraudError';
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface FraudGuardDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  hmacKey: Buffer;
  simulate: SimulateFn;
  /** The currency of the caps (billing.settings.defaultCurrency). */
  currency: () => Promise<string>;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export class FraudGuardService implements FraudGuard {
  readonly spend: SpendTracker;
  private policyCache: { at: number; value: FraudPolicy } | null = null;
  private limitCache: { at: number; value: Map<string, FraudLimitDoc> } | null = null;
  private readonly epWindow = new Map<string, number[]>();
  private readonly trunkWindow = new Map<string, number[]>();
  private buffer: FraudEventDoc[] = [];
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly d: FraudGuardDeps) {
    this.spend = new SpendTracker({ store: d.store, now: d.now, currency: d.currency });
  }

  private col() {
    return this.d.store.col<FraudLimitDoc>('fraud_limits');
  }
  private settingsCol() {
    return this.d.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  }

  // ------------------------------------------------------------------------ policy and overrides (owner)

  async policy(): Promise<FraudPolicy> {
    const t = this.d.now().getTime();
    if (this.policyCache && t - this.policyCache.at < CACHE_MS) return this.policyCache.value;
    const row = await this.settingsCol().findOne({ _id: FRAUD_POLICY_SETTING });
    const value = fraudPolicyOf(row?.value);
    this.policyCache = { at: t, value };
    return value;
  }

  async overrides(): Promise<Map<string, FraudLimitDoc>> {
    const t = this.d.now().getTime();
    if (this.limitCache && t - this.limitCache.at < CACHE_MS) return this.limitCache.value;
    const rows = await this.col().find({}, { limit: 5000 }).toArray();
    const value = new Map(rows.map((r) => [r._id, r]));
    this.limitCache = { at: t, value };
    return value;
  }

  /** Marks both caches stale (the old values stay readable by admitInbound) and loads the new ones now, so an owner change applies at once. */
  private async invalidate(): Promise<void> {
    if (this.policyCache) this.policyCache.at = -Infinity;
    if (this.limitCache) this.limitCache.at = -Infinity;
    await this.warm();
  }

  async updatePolicy(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<FraudPolicy> {
    const input = FraudPolicyInput.parse(raw);
    const before = await this.policy();
    // Spend caps only make sense with a cost rate card for the trunks calls go through.
    const capsSet = [input.spend.globalDailyMicros, input.spend.appDailyMicros, input.spend.endpointDailyMicros].some((x) => x !== null);
    if (capsSet) await this.assertCostCards(input.spend.refuseUnrated);
    const next: FraudPolicy = { ...input, blockedPrefixes: [...new Set(input.blockedPrefixes)], internationalAllow: [...new Set(input.internationalAllow)] };
    await this.settingsCol().updateOne({ _id: FRAUD_POLICY_SETTING }, { $set: { value: next, updated_at: this.d.now(), updated_by: actorId } }, { upsert: true });
    await this.invalidate();
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'security.fraud_policy.updated',
      targetType: 'fraud_policy',
      targetId: FRAUD_POLICY_SETTING,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: {
        before: summarize(before),
        after: summarize(next),
      },
    });
    return next;
  }

  /** Refuses to enable a cap while an enabled trunk has no active cost rate card (the guard could not price its calls). */
  async unratedTrunks(): Promise<string[]> {
    const trunks = await this.d.store.col<{ name: string; enabled: boolean }>('sip_trunks').find({ enabled: true }).toArray();
    const out: string[] = [];
    // Probe the national destination and every international prefix the policy allows: a card that prices only +91 is not enough.
    const intl = (await this.policy().catch(() => null))?.internationalAllow ?? [];
    const numbers = ['+919876543210', ...intl.filter((p) => /^\+\d{1,6}$/.test(p)).slice(0, 20).map((p) => `${p}${'9876543210'.slice(0, Math.max(4, 12 - p.length))}`)];
    for (const t of trunks) {
      let unrated = false;
      for (const number of numbers) {
        const r = await this.d.simulate({ kind: 'cost', scopeKey: `trunk:${t.name}`, usageKind: 'call_leg', direction: 'outbound', leg: 'trunk', number, quantity: 60 }).catch(() => null);
        if (!r || 'unrated' in r) {
          unrated = true;
          break;
        }
      }
      if (unrated) out.push(t.name);
    }
    return out;
  }

  private async assertCostCards(refuseUnrated = true): Promise<void> {
    const missing = await this.unratedTrunks();
    const trunks = await this.d.store.col('sip_trunks').countDocuments({ enabled: true });
    if (trunks > 0 && (refuseUnrated ? missing.length > 0 : missing.length === trunks)) {
      throw new FraudError(422, 'spend_needs_cost_card', `enter a cost rate card for trunk ${missing.join(', ')} before setting spend caps (Billing > Rate cards)`, { trunks: missing });
    }
  }

  async listLimits(q: { kind?: 'endpoint' | 'app' | 'trunk'; cursor?: string; limit: number }) {
    const rows = await this.col()
      .find({ ...(q.kind ? { kind: q.kind } : {}), ...(q.cursor ? { _id: { $gt: q.cursor } } : {}) }, { sort: { _id: 1 }, limit: q.limit + 1 })
      .toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    return { items: slice.map(limitView), nextCursor: more ? slice[slice.length - 1]!._id : null };
  }

  async putLimit(key: string, raw: unknown, actorId: string, meta: RequestMeta = {}) {
    if (!FRAUD_LIMIT_KEY_RE.test(key)) throw new FraudError(404, 'not_found', 'unknown limit key');
    const input = FraudLimitInput.parse(raw);
    const kind = kindOfLimitKey(key);
    const name = key.slice(kind.length + 1);
    // The subject must exist.
    const exists =
      kind === 'endpoint' ? await this.d.store.col('sip_endpoints').countDocuments({ username: name }) : kind === 'app' ? await this.d.store.col('applications').countDocuments({ _id: name as never }) : await this.d.store.col('sip_trunks').countDocuments({ name });
    if (!exists) throw new FraudError(404, 'not_found', `${kind} ${name} not found`);
    if (kind !== 'endpoint' && input.cps !== undefined && input.cps !== null) throw new FraudError(422, 'validation_failed', 'cps applies to endpoints only', { path: 'cps' });
    if (kind !== 'trunk' && input.inboundCps !== undefined && input.inboundCps !== null) throw new FraudError(422, 'validation_failed', 'inboundCps applies to trunks only', { path: 'inboundCps' });
    let spend: number | null | undefined;
    if (input.dailySpend !== undefined) {
      if (input.dailySpend === null) spend = null;
      else {
        try {
          spend = parseMoney(input.dailySpend);
        } catch {
          throw new FraudError(422, 'validation_failed', 'invalid amount', { path: 'dailySpend' });
        }
        if (kind === 'trunk') throw new FraudError(422, 'validation_failed', 'spend caps are per application, endpoint or server', { path: 'dailySpend' });
        await this.assertCostCards();
      }
    }
    const cur = await this.col().findOne({ _id: key });
    const now = this.d.now();
    const doc: FraudLimitDoc = {
      _id: key,
      kind,
      cps: input.cps === undefined ? (cur?.cps ?? null) : input.cps,
      max_concurrent: input.maxConcurrent === undefined ? (cur?.max_concurrent ?? null) : input.maxConcurrent,
      daily_spend_micros: spend === undefined ? (cur?.daily_spend_micros ?? null) : spend,
      inbound_cps: input.inboundCps === undefined ? (cur?.inbound_cps ?? null) : input.inboundCps,
      updated_at: now,
      updated_by: actorId,
    };
    await this.col().replaceOne({ _id: key }, doc, { upsert: true });
    await this.invalidate();
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.fraud_limit.updated', targetType: 'fraud_limit', targetId: key, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { cps: doc.cps, maxConcurrent: doc.max_concurrent, dailySpendMicros: doc.daily_spend_micros, inboundCps: doc.inbound_cps } });
    return limitView(doc);
  }

  async deleteLimit(key: string, actorId: string, meta: RequestMeta = {}): Promise<void> {
    if (!FRAUD_LIMIT_KEY_RE.test(key)) throw new FraudError(404, 'not_found', 'unknown limit key');
    const r = await this.col().deleteOne({ _id: key });
    if (!r.deletedCount) throw new FraudError(404, 'not_found', 'no override for this key');
    await this.invalidate();
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.fraud_limit.deleted', targetType: 'fraud_limit', targetId: key, result: 'success', ip: meta.ip, requestId: meta.requestId });
  }

  // ------------------------------------------------------------------------ admission (call runtime)

  private window(map: Map<string, number[]>, key: string, limit: number): boolean {
    const t = this.d.now().getTime();
    const list = (map.get(key) ?? []).filter((x) => t - x < 1000);
    if (list.length >= limit) {
      map.set(key, list);
      return false;
    }
    list.push(t);
    map.set(key, list);
    if (map.size > 20_000) map.delete(map.keys().next().value as string);
    return true;
  }

  async admitOutbound(a: OutboundAdmission): Promise<FraudDecision> {
    try {
      const [policy, over] = await Promise.all([this.policy(), this.overrides()]);
      const verdict = classifyDestination(a.destination, policy);
      if (!verdict.ok) return refuse(verdict.reason);
      const epo = a.endpointUsername ? over.get(`endpoint:${a.endpointUsername}`) : undefined;
      const appo = a.appId ? over.get(`app:${a.appId}`) : undefined;
      if (a.endpointUsername && !this.window(this.epWindow, a.endpointUsername, epo?.cps ?? policy.endpointDefaults.cps)) return refuse('endpoint_cps');

      // Spend caps: only when one applies to this call.
      const capGlobal = policy.spend.globalDailyMicros;
      const capApp = a.appId ? (appo?.daily_spend_micros ?? policy.spend.appDailyMicros) : null;
      const capEp = a.endpointUsername ? (epo?.daily_spend_micros ?? policy.spend.endpointDailyMicros) : null;
      if (capGlobal !== null || capApp !== null || capEp !== null) {
        await this.spend.ensureFresh();
        const currency = await this.d.currency();
        // The estimate is computed first; the cap check and the reservation below have no await between them, so parallel admissions cannot all pass.
        const r = await this.d.simulate({ kind: 'cost', scopeKey: `trunk:${a.trunkName}`, usageKind: 'call_leg', direction: 'outbound', leg: 'trunk', number: a.destination, quantity: 60 });
        // A cap that is already reached applies to every destination, rated or not.
        if (capGlobal !== null && this.spend.spentGlobal() >= capGlobal) return refuse('spend_cap_global');
        if (capApp !== null && a.appId && this.spend.spentApp(a.appId) >= capApp) return refuse('spend_cap_app');
        if (capEp !== null && a.endpointUsername && this.spend.spentEndpoint(a.endpointUsername) >= capEp) return refuse('spend_cap_endpoint');
        if ('unrated' in r || r.rated.currency !== currency) {
          if (policy.spend.refuseUnrated) return refuse('spend_unrated');
        } else {
          this.spend.addPending(a.appId, a.endpointUsername, r.rated.amountMicros, a.sessionId);
        }
      }
      return { ok: true, limits: { endpointMaxConcurrent: epo?.max_concurrent ?? policy.endpointDefaults.maxConcurrent, appMaxConcurrent: appo?.max_concurrent ?? policy.appDefaults.maxConcurrent } };
    } catch (err) {
      this.d.log('warn', `fraud guard failed, refusing the call: ${err instanceof Error ? err.message : String(err)}`);
      return refuse('guard_error');
    }
  }

  release(sessionId: string): void {
    this.spend.removePending(sessionId);
  }

  /** Destination class only: no rate window, no spend, nothing recorded. */
  async checkDestination(destination: string): Promise<FraudDecision> {
    try {
      const v = classifyDestination(destination, await this.policy());
      return v.ok ? { ok: true, limits: { endpointMaxConcurrent: null, appMaxConcurrent: null } } : refuse(v.reason);
    } catch {
      return refuse('guard_error');
    }
  }

  admitInbound(trunkName: string): FraudDecision {
    // Memory only: uses the cached policy (the cache is warmed by outbound admissions, every 10 s) or the default rate.
    const limit = this.limitCache?.value.get(`trunk:${trunkName}`)?.inbound_cps ?? this.policyCache?.value.trunkInboundCps ?? 20;
    if (!this.window(this.trunkWindow, trunkName, limit)) return refuse('trunk_inbound_cps');
    return { ok: true, limits: { endpointMaxConcurrent: null, appMaxConcurrent: null } };
  }

  /** Loads the caches (the runtime calls it at start and the guard refreshes them on use). */
  async warm(): Promise<void> {
    await Promise.all([this.policy(), this.overrides()]).catch(() => undefined);
  }

  recordRefusal(a: OutboundAdmission | { path: 'sip_inbound'; trunkName: string; sessionId: string }, reason: FraudReason): void {
    const out = 'destination' in a ? a : null;
    this.buffer.push({
      _id: randomUUID(),
      at: this.d.now(),
      kind: 'refused',
      reason,
      path: a.path,
      app_id: out?.appId ?? null,
      endpoint: out?.endpointUsername ?? null,
      trunk: a.trunkName,
      session_id: a.sessionId,
      number_prefix: out ? out.destination.slice(0, 6) : null,
      number_hmac: out ? createHmac('sha256', this.d.hmacKey).update(out.destination).digest('hex') : null,
      details: null,
    });
    if (this.buffer.length >= EVENT_BUFFER_MAX) void this.flush();
    else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => void this.flush(), EVENT_FLUSH_MS);
      this.flushTimer.unref();
    }
  }

  async flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const rows = this.buffer;
    this.buffer = [];
    if (!rows.length) return;
    await this.d.store
      .col<FraudEventDoc>('fraud_events')
      .insertMany(rows, { ordered: false })
      .catch((err) => this.d.log('warn', `fraud events could not be written: ${err instanceof Error ? err.message : String(err)}`));
  }

  // ------------------------------------------------------------------------ views

  async events(q: { reason?: string; appId?: string; from?: string; to?: string; cursor?: string; limit: number }) {
    await this.flush();
    const filter: Record<string, unknown> = {};
    if (q.reason) filter.reason = q.reason;
    if (q.appId) filter.app_id = q.appId;
    if (q.from || q.to) filter.at = { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lte: new Date(q.to) } : {}) };
    if (q.cursor) {
      const [t, id] = q.cursor.split('_');
      const at = new Date(Number(t));
      if (Number.isFinite(at.getTime()) && id) filter.$or = [{ at: { $lt: at } }, { at, _id: { $lt: id } }];
    }
    const rows = await this.d.store.col<FraudEventDoc>('fraud_events').find(filter, { sort: { at: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const more = rows.length > q.limit;
    const slice = more ? rows.slice(0, q.limit) : rows;
    const last = slice[slice.length - 1];
    return {
      items: slice.map((e) => ({ id: e._id, at: e.at.toISOString(), kind: e.kind, reason: e.reason, path: e.path, appId: e.app_id, endpoint: e.endpoint, trunk: e.trunk, sessionId: e.session_id, numberPrefix: e.number_prefix, numberHmac: e.number_hmac, details: e.details })),
      nextCursor: more && last ? `${last.at.getTime()}_${last._id}` : null,
    };
  }

  /** Today's refusals by reason (UTC day). */
  async refusalsToday(): Promise<Record<string, number>> {
    await this.flush();
    const start = new Date(`${this.d.now().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const rows = await this.d.store
      .col<FraudEventDoc>('fraud_events')
      .aggregate<{ _id: string; n: number }>([{ $match: { at: { $gte: start }, kind: { $in: ['refused', 'cut'] } } }, { $group: { _id: '$reason', n: { $sum: 1 } } }])
      .toArray();
    return Object.fromEntries(rows.map((r) => [r._id, r.n]));
  }
}

const limitView = (r: FraudLimitDoc) => ({ key: r._id, kind: r.kind, cps: r.cps, maxConcurrent: r.max_concurrent, dailySpendMicros: r.daily_spend_micros, inboundCps: r.inbound_cps, updatedAt: r.updated_at.toISOString(), updatedBy: r.updated_by });

function summarize(p: FraudPolicy) {
  return {
    homeCountryCode: p.homeCountryCode,
    international: p.international,
    internationalAllow: p.internationalAllow.length,
    blockedPrefixes: p.blockedPrefixes.length,
    endpointDefaults: p.endpointDefaults,
    appDefaults: p.appDefaults,
    trunkInboundCps: p.trunkInboundCps,
    spend: { global: p.spend.globalDailyMicros, app: p.spend.appDailyMicros, endpoint: p.spend.endpointDailyMicros, refuseUnrated: p.spend.refuseUnrated, cutActiveCalls: p.spend.cutActiveCalls },
  };
}

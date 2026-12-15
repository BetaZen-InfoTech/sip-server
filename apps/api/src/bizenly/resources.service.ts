import { createHash } from 'node:crypto';
import type { BzResourceCountsView, BzResourcesView, BzWorkstationResourcesView, BzWorkstationUsageView } from '../public-api/bizenly-int-contract';
import { ApiError } from '../http/http-support';
import { tenantFilter } from './access';
import type { BizenlyDeps } from './deps';
import type { BzDidDoc, ExternalWorkstationDoc, ResourcesQuery, UsageRangeQuery } from './model';
import type { BzScope, ResourceService } from './ports';
import { UsageReportQuery, buildUsageReport, resolveRange, type TenantRef, type UsageReportView } from './resources-usage';

const DAY = 86_400_000;
const LIVE_TTL_MS = 5_000;
const LIVE_AI_STATES = ['starting', 'active', 'handing_over'];
/** Minimum time between two `usage.updated` events of one application (the event is a nudge, not a stream). */
export const USAGE_EVENT_MIN_INTERVAL_MS = 10 * 60_000;
/** A closed day is reconciled once this long after its end (the rater settles sessions after 120 s). */
const RECONCILE_DELAY_MS = 30 * 60_000;
/** A day that still shows drift keeps being re-checked for this long, then it is closed with its last result. */
const RECONCILE_GRACE_MS = 3 * DAY;
const RECONCILE_DAYS_PER_TICK = 7;

interface LiveSip {
  at: number;
  reachable: boolean;
  online: Set<string>;
}

/** Spec 14 / 32: resource dashboards and usage views. Derived and read-only except for the throttled usage/billing events. */
export class Resources implements ResourceService {
  private live: LiveSip | null = null;

  constructor(private readonly d: BizenlyDeps) {}

  private col<T extends object = Record<string, unknown>>(name: Parameters<BizenlyDeps['store']['col']>[0]) {
    return this.d.store.col<T & { _id: string }>(name);
  }

  // ---------------------------------------------------------------------------------------------- dashboards

  async application(scope: BzScope, query: ResourcesQuery): Promise<BzResourcesView> {
    const filter: Record<string, unknown> = { app_id: scope.appId, ...tenantFilter(scope) };
    if (query.agencyId) filter.agency_id = query.agencyId;
    const wss = await this.col<ExternalWorkstationDoc>('external_workstations').find(filter, { projection: { status: 1, tenant_id: 1 }, limit: 5000 }).toArray();
    if (query.agencyId && wss.length === 0) throw new ApiError(404, 'not_found', 'agency not found');
    const by = { total: wss.length, active: 0, suspended: 0, archived: 0, decommissioned: 0 };
    for (const w of wss) {
      if (w.status === 'active') by.active++;
      else if (w.status === 'suspended') by.suspended++;
      else if (w.status === 'archived') by.archived++;
      else if (w.status === 'decommissioned' || w.status === 'decommissioning') by.decommissioned++;
    }
    // Unbound and no agency filter: the whole application (also tenants that have no workstation row yet).
    const tenantIds = query.agencyId || scope.tenantIds !== null ? wss.map((w) => w.tenant_id).filter((t): t is string => !!t) : null;
    const resources = await this.counts(scope.appId, tenantIds);
    const ent = await this.d.entitlements.get(scope.appId);
    return {
      applicationId: scope.appId,
      agencyId: query.agencyId ?? null,
      at: this.d.now().toISOString(),
      workstations: by,
      capacity: { channelsTotal: ent.channels_total, channelsCommitted: ent.channels_committed, maxDids: ent.max_dids, didsAssigned: resources.did.assigned },
      resources,
    };
  }

  async workstation(scope: BzScope, workstationId: string): Promise<BzWorkstationResourcesView> {
    const ws = await this.d.access.workstationInScope(scope, workstationId);
    const resources = await this.counts(scope.appId, ws.tenant_id ? [ws.tenant_id] : []);
    return {
      workstationId: ws.workstation_id,
      voiceAccountId: ws.voice_account_id,
      tenantId: ws.tenant_id,
      status: ws.status,
      at: this.d.now().toISOString(),
      resources,
    };
  }

  async counts(appId: string, tenantIds: readonly string[] | null): Promise<BzResourceCountsView> {
    const tf = tenantIds === null ? {} : { tenant_id: { $in: [...tenantIds] } };
    const empty = tenantIds !== null && tenantIds.length === 0;
    const out: BzResourceCountsView = {
      did: { assigned: 0, active: 0, invalid: 0, degraded: 0, releasePending: 0 },
      channels: { allocated: 0, inUse: 0, available: 0 },
      sipEndpoints: { allocated: 0, online: 0 },
      whatsappCalling: { accounts: 0, active: 0 },
      ai: { sessionLimit: 0, activeSessions: 0 },
      translation: { sessionLimit: 0, activeSessions: 0 },
    };
    if (empty) return out;

    // DIDs
    const allocs = await this.col<{ app_id: string }>('did_allocations').find({ app_id: appId, ...tf }, { projection: { _id: 1 }, limit: 20_000 }).toArray();
    out.did.assigned = allocs.length;
    if (allocs.length > 0) {
      const dids = (await this.col<BzDidDoc>('did_numbers')
        .find({ _id: { $in: allocs.map((a) => a._id) } } as never, { projection: { enabled: 1, provider_status: 1, allocation_status: 1, health: 1 }, limit: 20_000 })
        .toArray()) as unknown as Pick<BzDidDoc, 'enabled' | 'provider_status' | 'allocation_status' | 'health'>[];
      for (const n of dids) {
        const ps = n.provider_status ?? 'active';
        const invalid = n.health?.state === 'invalid' || ps === 'suspended' || ps === 'invalid' || ps === 'disconnected';
        const pending = n.allocation_status === 'release_pending';
        if (pending) out.did.releasePending++;
        if (invalid) out.did.invalid++;
        else if (n.health?.state === 'degraded') out.did.degraded++;
        if (!invalid && !pending && n.enabled !== false && ps === 'active') out.did.active++;
      }
    }

    // Channels
    const chans = await this.col<{ channels: number; burst: number; in_use: number; ai_sessions: number; translation_sessions: number }>('channel_allocations')
      .find({ app_id: appId, ...(tenantIds === null ? {} : { _id: { $in: [...tenantIds] } }) } as never, { limit: 20_000 })
      .toArray();
    for (const c of chans) {
      out.channels.allocated += c.channels ?? 0;
      out.channels.inUse += c.in_use ?? 0;
      out.channels.available += Math.max(0, (c.channels ?? 0) - (c.in_use ?? 0));
      out.ai.sessionLimit += c.ai_sessions ?? 0;
      out.translation.sessionLimit += c.translation_sessions ?? 0;
    }

    // SIP endpoints (voice accounts) and their live registration state
    const accounts = await this.col<{ endpoint_id: string; desired_enabled: boolean }>('voice_accounts').find({ app_id: appId, ...tf }, { projection: { endpoint_id: 1, desired_enabled: 1, state: 1 }, limit: 20_000 }).toArray();
    const usable = accounts.filter((a) => a.desired_enabled !== false);
    out.sipEndpoints.allocated = usable.length;
    if (usable.length > 0) {
      const live = await this.liveSip();
      if (!live.reachable) out.sipEndpoints.online = null;
      else {
        const eps = await this.col<{ username: string }>('sip_endpoints').find({ _id: { $in: usable.map((a) => a.endpoint_id) } } as never, { projection: { username: 1 }, limit: 20_000 }).toArray();
        out.sipEndpoints.online = eps.filter((e) => live.online.has(e.username)).length;
      }
    } else {
      out.sipEndpoints.online = 0;
    }

    // WhatsApp calling (official Meta connections)
    const metas = await this.col<{ state: string }>('meta_connections').find({ app_id: appId, ...tf }, { projection: { state: 1 }, limit: 5000 }).toArray();
    out.whatsappCalling.accounts = metas.filter((m) => m.state !== 'disabled').length;
    out.whatsappCalling.active = metas.filter((m) => m.state === 'active').length;

    // Live AI / translation sessions
    out.ai.activeSessions = await this.col('ai_sessions').countDocuments({ app_id: appId, ...tf, state: { $in: LIVE_AI_STATES } });
    out.translation.activeSessions = await this.col('translation_sessions').countDocuments({ app_id: appId, ...tf, state: { $in: LIVE_AI_STATES } });
    return out;
  }

  /** Asterisk's endpoint states over ARI, cached for a few seconds. Unreachable is reported as such (never guessed). */
  private async liveSip(): Promise<LiveSip> {
    const t = this.d.now().getTime();
    if (this.live && t - this.live.at < LIVE_TTL_MS) return this.live;
    let live: LiveSip = { at: t, reachable: false, online: new Set() };
    try {
      const r = await this.d.sip.liveStatus();
      if (r.reachable) live = { at: t, reachable: true, online: new Set(r.endpoints.filter((e) => e.state.toLowerCase() === 'online').map((e) => e.resource)) };
    } catch {
      /* unreachable */
    }
    this.live = live;
    return live;
  }

  // ---------------------------------------------------------------------------------------------- usage (contract view)

  async usage(scope: BzScope, workstationId: string, query: UsageRangeQuery): Promise<BzWorkstationUsageView> {
    const ws = await this.d.access.workstationInScope(scope, workstationId);
    const now = this.d.now();
    const to = query.to ?? query.from ?? now.toISOString().slice(0, 10);
    const from = query.from ?? new Date(new Date(`${to}T00:00:00.000Z`).getTime() - 29 * DAY).toISOString().slice(0, 10);
    const range = resolveRange({ from, to }, now, 92);
    const zero = () => ({ callsInbound: 0, callsOutbound: 0, callsInternal: 0, callsAnswered: 0, callsMissed: 0, callsFailed: 0, talkSeconds: 0 });
    const days = new Map<string, ReturnType<typeof zero>>();
    for (let t = range.start.getTime(); t < range.endExcl.getTime(); t += DAY) days.set(new Date(t).toISOString().slice(0, 10), zero());
    if (ws.tenant_id) {
      const rows = await this.col('call_sessions')
        .aggregate<{ _id: { day: string; dir: string; answered: boolean; failed: boolean }; n: number; talk: number }>([
          { $match: { app_id: scope.appId, tenant_id: ws.tenant_id, state: { $in: ['completed', 'failed', 'canceled'] }, ended_at: { $gte: range.start, $lt: range.endExcl } } },
          {
            $group: {
              _id: {
                day: { $dateToString: { format: '%Y-%m-%d', date: '$ended_at', timezone: 'UTC' } },
                dir: '$direction',
                answered: { $ne: [{ $ifNull: ['$answered_at', null] }, null] },
                failed: { $eq: ['$state', 'failed'] },
              },
              n: { $sum: 1 },
              talk: { $sum: { $ifNull: ['$talk_seconds', 0] } },
            },
          },
        ] as never[])
        .toArray();
      for (const r of rows) {
        const d = days.get(r._id.day);
        if (!d) continue;
        if (r._id.dir === 'inbound') d.callsInbound += r.n;
        else if (r._id.dir === 'outbound') d.callsOutbound += r.n;
        else if (r._id.dir === 'internal') d.callsInternal += r.n;
        if (r._id.answered) d.callsAnswered += r.n;
        else if (r._id.dir === 'inbound' && !r._id.failed) d.callsMissed += r.n;
        if (r._id.failed) d.callsFailed += r.n;
        d.talkSeconds += r.talk;
      }
    }
    const list = [...days.entries()].map(([day, c]) => ({ day, ...c }));
    const totals = zero();
    for (const d of list) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += d[k];
    return { workstationId: ws.workstation_id, tenantId: ws.tenant_id, from: range.from, to: range.to, days: list, totals };
  }

  // ---------------------------------------------------------------------------------------------- usage reports (additive)

  /**
   * Usage of a period for the application, its agencies or its workstations, optionally per day or per month.
   * Binding respected: a bound token only ever sees its own tenants; a filter naming a workstation outside the binding is 403.
   */
  async usageReport(scope: BzScope, raw: UsageReportQuery): Promise<UsageReportView> {
    const q = UsageReportQuery.parse(raw);
    const now = this.d.now();
    const range = resolveRange(q, now, q.bucket === 'day' ? 92 : 366);
    if (q.workstationId) await this.d.access.workstationInScope(scope, q.workstationId);
    const refs = await this.refs(scope.appId, scope, { agencyId: q.agencyId, workstationId: q.workstationId });
    if ((q.agencyId || q.workstationId) && refs.length === 0) throw new ApiError(404, 'not_found', q.workstationId ? 'workstation not found' : 'agency not found');
    const r = await buildUsageReport(this.d, scope.appId, refs, range, { groupBy: q.groupBy, bucket: q.bucket, now });
    return { ...r, generatedAt: now.toISOString() };
  }

  private async refs(appId: string, scope: BzScope | null, f: { agencyId?: string | undefined; workstationId?: string | undefined } = {}): Promise<TenantRef[]> {
    const filter: Record<string, unknown> = { app_id: appId, tenant_id: { $ne: null }, ...(scope ? tenantFilter(scope) : {}) };
    // `tenantFilter` also sets tenant_id; merge so that the binding and the non-null check both hold.
    if (scope && scope.tenantIds !== null) filter.tenant_id = { $in: [...scope.tenantIds] };
    if (f.agencyId) filter.agency_id = f.agencyId;
    if (f.workstationId) filter.workstation_id = f.workstationId;
    const rows = await this.col<ExternalWorkstationDoc>('external_workstations').find(filter, { projection: { tenant_id: 1, workstation_id: 1, agency_id: 1 }, limit: 5000 }).toArray();
    return rows.filter((w) => !!w.tenant_id).map((w) => ({ tenantId: w.tenant_id!, workstationId: w.workstation_id, agencyId: w.agency_id ?? null }));
  }

  // ---------------------------------------------------------------------------------------------- tick: usage.updated + billing.reconciled

  /**
   * Idempotent. For every application that has workstations: (1) `usage.updated` when the usage of the current month changed
   * (digest differs from the last event) and the throttle interval has passed; (2) `billing.reconciled` for each closed day
   * (see `reconcileDay`). Both events carry dedupe keys, so a retry, a crash between steps or two ticks never publish twice.
   */
  async tick(): Promise<void> {
    const apps = (await this.col('external_workstations').distinct('app_id', { status: { $ne: 'decommissioned' } })) as string[];
    for (const appId of apps) {
      try {
        await this.tickApp(appId);
      } catch (err) {
        this.d.log('warn', `resource usage tick failed for application ${appId}: ${err instanceof Error ? err.message.slice(0, 160) : 'error'}`);
      }
    }
  }

  private state() {
    return this.col<{ usage_event?: UsageEventState }>('integration_state');
  }

  private async tickApp(appId: string): Promise<void> {
    const now = this.d.now();
    const st = ((await this.state().findOne({ _id: appId } as never)) as { usage_event?: UsageEventState } | null)?.usage_event ?? {};

    // (1) usage.updated
    const period = now.toISOString().slice(0, 7);
    const refs = await this.refs(appId, null);
    if (refs.length > 0) {
      const range = resolveRange({ period }, now, 366);
      const rep = await buildUsageReport(this.d, appId, refs, range, { groupBy: 'application', bucket: 'none', now });
      const t = rep.totals;
      const summary = {
        callsInbound: t.calls.inbound.calls,
        callsOutbound: t.calls.outbound.calls,
        inboundBillableSeconds: t.calls.inbound.billableSeconds,
        outboundBillableSeconds: t.calls.outbound.billableSeconds,
        talkSeconds: t.calls.inbound.talkSeconds + t.calls.outbound.talkSeconds + t.calls.internal.talkSeconds,
        didRentalDays: t.did.rentalDays,
        aiSessions: t.ai.sessions,
        translationSessions: t.translation.sessions,
        whatsappCalls: t.whatsappCalling.calls,
        recordingNewBytes: t.recording.newBytes,
      };
      const digest = createHash('sha256').update(JSON.stringify(summary)).digest('hex').slice(0, 16);
      const last = st.period === period ? st : null;
      const due = !last || last.digest !== digest;
      const throttled = !!last?.at && now.getTime() - new Date(last.at).getTime() < USAGE_EVENT_MIN_INTERVAL_MS;
      if (due && !throttled) {
        await this.publish(appId, { type: 'usage.updated', data: { period, from: range.from, to: range.to, digest, usage: summary }, dedupeKey: `usage.updated:${period}:${digest}` }, { 'usage_event.period': period, 'usage_event.digest': digest, 'usage_event.at': now.toISOString() });
      }
    }

    // (2) billing.reconciled for closed days
    const upto = await this.reconcileDays(appId, st.reconciledThrough ?? null);
    if (upto && upto !== st.reconciledThrough) {
      await this.state().updateOne({ _id: appId } as never, { $set: { 'usage_event.reconciledThrough': upto } as never, $setOnInsert: { updated_at: now } as never }, { upsert: true });
    }
  }

  /** Writes the state and the event in one transaction (the event's dedupe key makes a repeat harmless). */
  private async publish(appId: string, ev: { type: 'usage.updated' | 'billing.reconciled'; data: Record<string, unknown>; dedupeKey: string }, set: Record<string, unknown>): Promise<void> {
    const now = this.d.now();
    await this.d.store.transaction(async (tx) => {
      await this.d.emitter.event(tx, { appId, tenantId: null, workstationId: null, type: ev.type, data: ev.data, dedupeKey: ev.dedupeKey });
      if (Object.keys(set).length) await this.state().updateOne({ _id: appId } as never, { $set: set as never, $setOnInsert: { updated_at: now } as never }, { upsert: true, session: tx });
    });
    this.d.emitter.nudge(appId);
  }

  /**
   * Reconciles every closed day after `through` (at most a week per tick; the first run starts with yesterday). A day
   * is checked against what billing produced: every ended session with legs has usage records, and every DID held during
   * the day has its rental record. The result is published as `billing.reconciled` (ok | drift) with the counts. A day that
   * shows drift is re-checked (a changed result publishes again) until the grace period ends. Returns the last closed day.
   */
  private async reconcileDays(appId: string, through: string | null): Promise<string | null> {
    const now = this.d.now();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const lastClosable = new Date(todayStart.getTime() - DAY); // yesterday
    let cursor = through ? new Date(new Date(`${through}T00:00:00.000Z`).getTime() + DAY) : lastClosable;
    let done = through;
    for (let i = 0; i < RECONCILE_DAYS_PER_TICK && cursor.getTime() <= lastClosable.getTime(); i++, cursor = new Date(cursor.getTime() + DAY)) {
      const dayEnd = new Date(cursor.getTime() + DAY);
      if (now.getTime() < dayEnd.getTime() + RECONCILE_DELAY_MS) break;
      const r = await this.reconcileDay(appId, cursor);
      const key = cursor.toISOString().slice(0, 10);
      await this.publish(
        appId,
        { type: 'billing.reconciled', data: { day: key, period: key.slice(0, 7), status: r.status, ...r.counts }, dedupeKey: `billing.reconciled:${key}:${r.status}:${r.counts.sessionsWithoutUsage}:${r.counts.didRentalMissing}` },
        {},
      );
      if (r.status === 'ok' || now.getTime() > dayEnd.getTime() + RECONCILE_GRACE_MS) done = key;
      else break; // keep re-checking this day on the next tick; later days wait for it
    }
    return done;
  }

  /** The reconciliation of one UTC day (read-only). Exposed for tests and the owner reconcile action. */
  async reconcileDay(appId: string, day: Date): Promise<{ status: 'ok' | 'drift'; counts: { sessionsChecked: number; sessionsWithoutUsage: number; usageRecords: number; didRentalExpected: number; didRentalRecorded: number; didRentalMissing: number } }> {
    const dayEnd = new Date(day.getTime() + DAY);
    const sessions = await this.col<{ legs?: unknown[] }>('call_sessions')
      .find({ app_id: appId, state: { $in: ['completed', 'failed', 'canceled'] }, ended_at: { $gte: day, $lt: dayEnd }, 'legs.0': { $exists: true } } as never, { projection: { _id: 1 }, limit: 5000 })
      .toArray();
    const ids = sessions.map((s) => s._id);
    const covered = ids.length ? new Set(((await this.col('usage_records').distinct('session_id', { session_id: { $in: ids } })) as string[]).filter(Boolean)) : new Set<string>();
    const without = ids.filter((id) => !covered.has(id)).length;
    const usageRecords = await this.col('usage_records').countDocuments({ app_id: appId, kind: 'call_leg', ended_at: { $gte: day, $lt: dayEnd } });
    const held = (await this.col('did_assignment_history').distinct('did', { app_id: appId, started_at: { $lt: dayEnd }, $or: [{ ended_at: null }, { ended_at: { $gt: day } }] })) as string[];
    const key = day.toISOString().slice(0, 10);
    const recs = held.length ? await this.col('usage_records').find({ app_id: appId, kind: 'did_rental', occurred_at: day }, { projection: { _id: 1 }, limit: 20_000 }).toArray() : [];
    // ids: `did:+<n>:<day>` or `ext:didrent:<digits>:<day>:<historyId>` (several holders on one day)
    const recorded = new Set(
      recs.map((r) => {
        if (r._id.startsWith('did:')) return r._id.slice(4, r._id.indexOf(`:${key}`)).replace('+', '');
        if (r._id.startsWith('ext:didrent:')) return r._id.split(':')[2] ?? '';
        return '';
      }),
    );
    const missing = held.filter((n) => !recorded.has(n.replace('+', ''))).length;
    const counts = { sessionsChecked: ids.length, sessionsWithoutUsage: without, usageRecords, didRentalExpected: held.length, didRentalRecorded: held.length - missing, didRentalMissing: missing };
    return { status: without === 0 && missing === 0 ? 'ok' : 'drift', counts };
  }
}

interface UsageEventState {
  period?: string;
  digest?: string;
  at?: string;
  reconciledThrough?: string;
}

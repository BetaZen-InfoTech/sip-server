import { randomUUID } from 'node:crypto';
import { isDuplicateKey, type Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzChannelsUsageView, BzWorkstationChannelsView } from '../public-api/bizenly-int-contract';
import { tenantFilter } from './access';
import { allocationCounters, allocationView, capOf, committedOf } from './capacity-model';
import type { BizenlyDeps } from './deps';
import {
  AllocateChannelsInput,
  ReleaseChannelsInput,
  SetChannelAllocationInput,
  type BzDidDoc,
  type ChannelAllocationDoc,
  type ChannelReservationDoc,
  type ChannelReservationKind,
  type ExternalWorkstationDoc,
} from './model';
import type { BzScope, CapacityService, CapacityUtilisationBy, CapacityUtilisationView } from './ports';

export { CapacityGateImpl } from './capacity-gate';

/**
 * D7 channel allocations per workstation (`channel_allocations`, `_id` = tenant id). The whole allocation is written in
 * ONE transaction together with the guarded `$inc` of `app_entitlements.channels_committed`
 * (EntitlementsService.commitChannels), so the dedicated channels of all workstations can never pass `channels_total`,
 * whatever runs concurrently. Session limits (AI, translation, conference legs) are checked against the application
 * totals inside the same transaction; allocation writes of one application are also serialised in this process.
 * Controller-owned counters (`in_use*`) are never taken from a request: a new allocation starts from the live
 * reservations of the tenant, an update leaves them alone.
 * Every change is audited and goes to the change feed (`channel_allocation`, id = tenant id) with `channel.allocated` /
 * `channel.released`.
 */

function invalid(issues: { path: PropertyKey[]; message: string }[]): ApiError {
  return new ApiError(
    422,
    'validation_failed',
    issues.map((i) => `${i.path.map(String).join('.') || 'body'}: ${i.message}`).join('; '),
    { fields: issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })) },
  );
}

interface ResolvedSessions {
  aiSessions: number | null;
  translationSessions: number | null;
  conferenceLegs: number | null;
}

export class Capacity implements CapacityService {
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly d: BizenlyDeps) {}

  private allocs() {
    return this.d.store.col<ChannelAllocationDoc>('channel_allocations');
  }

  /**
   * Append-only record of how many channels a workstation held, and when (spec 32 recurring channel charges). Written in the same
   * transaction as the allocation: a change of the channel count closes the open period and opens a new one; a release closes it.
   */
  private async recordPeriod(tx: Tx, p: { appId: string; tenantId: string; workstationId: string | null; agencyId: string | null; channels: number | null; at: Date }): Promise<void> {
    const col = this.d.store.col<{ _id: string; app_id: string; tenant_id: string; workstation_id: string | null; agency_id: string | null; channels: number; started_at: Date; ended_at: Date | null }>('channel_allocation_history');
    await col.updateMany({ app_id: p.appId, tenant_id: p.tenantId, ended_at: null } as never, { $set: { ended_at: p.at } }, { session: tx });
    if (p.channels !== null && p.channels > 0) {
      await col.insertOne({ _id: randomUUID(), app_id: p.appId, tenant_id: p.tenantId, workstation_id: p.workstationId, agency_id: p.agencyId, channels: p.channels, started_at: p.at, ended_at: null }, { session: tx });
    }
  }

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

  /**
   * Allocation writes run on the live gate's per-application chain (admissions and releases of the same application):
   * a new allocation seeds its counters from the live reservations, which must not change meanwhile (write skew: a
   * DID-only admission or a release does not touch the allocation document, so the transactions would not conflict).
   */
  private chain<T>(appId: string, fn: () => Promise<T>): Promise<T> {
    type Chained = { serialFor?: <U>(appId: string, fn: () => Promise<U>) => Promise<U> };
    let gate: Chained | null = null;
    try {
      gate = this.d.services().capacityGate as unknown as Chained;
    } catch {
      gate = null; // services still being built (never at request time)
    }
    return gate?.serialFor ? gate.serialFor(appId, fn) : this.serial(appId, fn);
  }

  /** `enforced` in controlled runtime mode; direct mode cannot see inbound calls (only trunk limits apply there). */
  private async enforcement(): Promise<BzWorkstationChannelsView['enforcement']> {
    try {
      return (await this.d.runtime().settings()).runtimeMode === 'controlled' ? 'enforced' : 'controlled_mode_only';
    } catch {
      return 'controlled_mode_only';
    }
  }

  private async assertSelfService(scope: BzScope): Promise<void> {
    if (scope.actor.type !== 'application') return; // owner screen and system jobs
    const ent = await this.d.entitlements.get(scope.appId);
    if (!ent.channel_self_service) throw new ApiError(403, 'self_service_disabled', 'the owner has not enabled channel self-service for this application');
  }

  private assertWritable(ws: ExternalWorkstationDoc): string {
    if (ws.status === 'decommissioned') throw new ApiError(409, 'workstation_decommissioned', 'the workstation was decommissioned');
    if (ws.status !== 'active' || !ws.tenant_id) throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.tenant_id ? ws.status : 'not provisioned yet'}`);
    return ws.tenant_id;
  }

  // ------------------------------------------------------------------------ read

  async get(scope: BzScope, workstationId: string): Promise<BzWorkstationChannelsView> {
    const ws = await this.d.access.workstationInScope(scope, workstationId);
    const alloc = ws.tenant_id ? await this.allocs().findOne({ _id: ws.tenant_id, app_id: scope.appId }) : null;
    return { workstationId: ws.workstation_id, allocation: alloc ? allocationView(alloc) : null, enforcement: await this.enforcement() };
  }

  async usage(scope: BzScope): Promise<BzChannelsUsageView> {
    const [ent, rows] = await Promise.all([
      this.d.entitlements.get(scope.appId),
      this.allocs()
        .find({ app_id: scope.appId, ...tenantFilter(scope) }, { sort: { workstation_id: 1, _id: 1 }, limit: 5000 })
        .toArray(),
    ]);
    return {
      applicationId: scope.appId,
      at: this.d.now().toISOString(),
      channelsTotal: ent.channels_total,
      channelsCommitted: ent.channels_committed,
      inUse: rows.reduce((s, a) => s + (a.in_use ?? 0), 0),
      workstations: rows.map((a) => ({
        workstationId: a.workstation_id ?? null,
        tenantId: a.tenant_id,
        mode: a.mode,
        channels: a.channels,
        burst: a.burst ?? 0,
        inUse: a.in_use ?? 0,
        inUseInbound: a.in_use_inbound ?? 0,
        inUseOutbound: a.in_use_outbound ?? 0,
      })),
    };
  }

  async utilisation(scope: BzScope, by: CapacityUtilisationBy): Promise<CapacityUtilisationView> {
    const at = this.d.now().toISOString();
    const pct = (inUse: number, limit: number | null) => (limit && limit > 0 ? Math.round((inUse / limit) * 100) : null);
    if (by === 'did') {
      // Live calls per DID of this application (reservations carry the number), with the owner-set per-DID limit.
      const rows = await this.d.store
        .col<ChannelReservationDoc>('channel_reservations')
        .aggregate<{ _id: string; n: number; inb: number; out: number }>([
          { $match: { app_id: scope.appId, kind: 'call', did: { $type: 'string' }, ...tenantFilter(scope) } },
          { $group: { _id: '$did', n: { $sum: 1 }, inb: { $sum: { $cond: [{ $eq: ['$direction', 'inbound'] }, 1, 0] } }, out: { $sum: { $cond: [{ $eq: ['$direction', 'outbound'] }, 1, 0] } } } },
          { $sort: { _id: 1 } },
          { $limit: 5000 },
        ])
        .toArray();
      const dids = await this.d.store
        .col<BzDidDoc>('did_numbers')
        .find({ _id: { $in: rows.map((r) => r._id) } }, { projection: { max_concurrent: 1 } })
        .toArray();
      const max = new Map(dids.map((x) => [x._id, typeof x.max_concurrent === 'number' ? x.max_concurrent : null]));
      return {
        by,
        at,
        items: rows.map((r) => {
          const limit = max.get(r._id) ?? null;
          return { key: r._id, workstations: 0, channels: 0, burst: 0, limit, inUse: r.n, inUseInbound: r.inb, inUseOutbound: r.out, aiInUse: 0, translationInUse: 0, utilisationPct: pct(r.n, limit) };
        }),
      };
    }
    const rows = await this.allocs()
      .find({ app_id: scope.appId, ...tenantFilter(scope) }, { sort: { workstation_id: 1, _id: 1 }, limit: 5000 })
      .toArray();
    const groups = new Map<string, CapacityUtilisationView['items'][number]>();
    for (const a of rows) {
      const key = by === 'application' ? scope.appId : by === 'agency' ? (a.agency_id ?? '') : (a.workstation_id ?? a.tenant_id);
      const g = groups.get(key) ?? { key, workstations: 0, channels: 0, burst: 0, limit: 0, inUse: 0, inUseInbound: 0, inUseOutbound: 0, aiInUse: 0, translationInUse: 0, utilisationPct: null };
      g.workstations++;
      g.channels += a.channels;
      g.burst += a.burst ?? 0;
      g.limit = (g.limit ?? 0) + capOf(a);
      g.inUse += a.in_use ?? 0;
      g.inUseInbound += a.in_use_inbound ?? 0;
      g.inUseOutbound += a.in_use_outbound ?? 0;
      g.aiInUse += a.ai_in_use ?? 0;
      g.translationInUse += a.translation_in_use ?? 0;
      groups.set(key, g);
    }
    const items = [...groups.values()].map((g) => ({ ...g, utilisationPct: pct(g.inUse, g.limit) }));
    return { by, at, items };
  }

  // ------------------------------------------------------------------------ write

  async allocate(scope: BzScope, raw: AllocateChannelsInput): Promise<BzWorkstationChannelsView> {
    const parsed = AllocateChannelsInput.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues);
    const { workstationId, ...rest } = parsed.data;
    return this.put(scope, workstationId, rest);
  }

  async put(scope: BzScope, workstationId: string, raw: SetChannelAllocationInput): Promise<BzWorkstationChannelsView> {
    const parsed = SetChannelAllocationInput.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues);
    const input = parsed.data;
    const ws = await this.d.access.workstationInScope(scope, workstationId);
    await this.assertSelfService(scope);
    const tenantId = this.assertWritable(ws);
    for (const [k, v] of [['inboundMax', input.inboundMax], ['outboundMax', input.outboundMax]] as const) {
      if (typeof v === 'number' && v > input.channels + input.burst) throw invalid([{ path: [k], message: `cannot be more than channels + burst (${input.channels + input.burst})` }]);
    }
    const appId = scope.appId;
    const view = await this.chain(appId, () =>
      this.d.store.transaction(async (tx) => {
        const now = this.d.now();
        const ent = await this.d.entitlements.get(appId, tx);
        const cur = await this.allocs().findOne({ _id: tenantId }, { session: tx });
        if (cur && cur.app_id !== appId) throw new ApiError(404, 'not_found', 'workstation not found');
        const curVersion = cur?.version ?? 0;
        if (input.expectedVersion !== undefined && input.expectedVersion !== curVersion) {
          throw new ApiError(409, 'version_conflict', `the channel allocation changed (version ${curVersion})`, { currentVersion: curVersion });
        }
        const next = { mode: input.mode, channels: input.channels };
        const delta = committedOf(next) - (cur ? committedOf(cur) : 0);
        if (delta !== 0) await this.d.entitlements.commitChannels(appId, delta, tx);
        // Shared channels and burst are drawn from the application's shared remainder (channels_total - channels_committed).
        // Without one, such an allocation could never admit a call: every call of the workstation would be refused busy.
        const fromPool = input.burst > 0 || (input.mode === 'shared' && input.channels > 0);
        const remainder = ent.channels_total - ((ent.channels_committed ?? 0) + delta);
        if (fromPool && remainder <= 0) {
          throw new ApiError(
            409,
            'capacity_exceeded',
            `${input.mode === 'shared' ? 'shared channels' : 'burst'} need a shared remainder, but all ${ent.channels_total} channels of the application are committed to dedicated workstations`,
            { field: input.mode === 'shared' ? 'channels' : 'burst', total: ent.channels_total, allocated: (ent.channels_committed ?? 0) + delta, requested: input.mode === 'shared' ? input.channels : input.burst },
          );
        }
        const sessions = this.resolveSessions(cur, input);
        await this.checkSessionTotals(appId, tenantId, cur, sessions, ent, tx);
        const version = curVersion + 1;
        const fields = {
          workstation_id: ws.workstation_id,
          agency_id: ws.agency_id,
          mode: input.mode,
          channels: input.channels,
          burst: input.burst,
          inbound_max: input.inboundMax ?? null,
          outbound_max: input.outboundMax ?? null,
          cps: input.cps ?? null,
          max_call_duration_sec: input.maxCallDurationSec ?? null,
          daily_minutes: input.dailyMinutes ?? null,
          monthly_minutes: input.monthlyMinutes ?? null,
          ai_sessions: sessions.aiSessions,
          translation_sessions: sessions.translationSessions,
          conference_legs: sessions.conferenceLegs,
          ai_budget_minor: input.aiBudgetMinor ?? null,
          version,
          updated_at: now,
          updated_by: { type: scope.actor.type, id: scope.actor.id },
        };
        if (cur) {
          const r = await this.allocs().updateOne({ _id: tenantId, app_id: appId, version: curVersion }, { $set: fields }, { session: tx });
          if (r.matchedCount !== 1) throw new ApiError(409, 'version_conflict', 'the channel allocation changed meanwhile', { currentVersion: curVersion });
        } else {
          // Calls already admitted for this tenant (e.g. under a per-DID limit) are counted from the start.
          const counters = await this.liveCounters(tenantId, tx);
          try {
            await this.allocs().insertOne({ _id: tenantId, app_id: appId, tenant_id: tenantId, ...fields, ...counters }, { session: tx });
          } catch (err) {
            if (isDuplicateKey(err)) throw new ApiError(409, 'version_conflict', 'the channel allocation changed meanwhile', { currentVersion: curVersion });
            throw err;
          }
        }
        if (!cur || cur.channels !== input.channels) await this.recordPeriod(tx, { appId, tenantId, workstationId: ws.workstation_id, agencyId: ws.agency_id, channels: input.channels, at: now });
        const doc = (await this.allocs().findOne({ _id: tenantId }, { session: tx }))!;
        const v = allocationView(doc);
        await this.d.audit.append(
          {
            actorType: scope.actor.type,
            actorId: scope.actor.id,
            action: cur ? 'bizenly.channels.update' : 'bizenly.channels.allocate',
            targetType: 'workstation',
            targetId: ws.workstation_id,
            result: 'success',
            ip: scope.meta.ip ?? null,
            requestId: scope.meta.requestId ?? null,
            details: { appId, tenantId, version, mode: input.mode, channels: input.channels, burst: input.burst, committedDelta: delta },
          },
          tx,
        );
        await this.d.emitter.emit(tx, {
          appId,
          tenantId,
          workstationId: ws.workstation_id,
          agencyId: ws.agency_id,
          resource: { type: 'channel_allocation', id: tenantId, version },
          op: 'upsert',
          view: v as unknown as Record<string, unknown>,
          event: { type: 'channel.allocated', data: v as unknown as Record<string, unknown>, dedupeKey: `channel.allocated:${tenantId}:${version}` },
        });
        return v;
      }),
    );
    this.d.emitter.nudge(appId);
    return { workstationId: ws.workstation_id, allocation: view, enforcement: await this.enforcement() };
  }

  /**
   * The session limits this write stores. An omitted field keeps the current value; on a new allocation it is null, which means the
   * workstation sets no limit of its own (exactly as before it had an allocation). So allocating channels never silently turns AI,
   * translation or conferencing off, and no workstation takes the application's whole total by default. A stored 0 refuses.
   */
  private resolveSessions(cur: ChannelAllocationDoc | null, input: SetChannelAllocationInput): ResolvedSessions {
    const pick = (given: number | null | undefined, current: number | null | undefined): number | null => (given !== undefined ? given : cur ? (current ?? null) : null);
    return {
      aiSessions: pick(input.aiSessions, cur?.ai_sessions),
      translationSessions: pick(input.translationSessions, cur?.translation_sessions),
      conferenceLegs: pick(input.conferenceLegs, cur?.conference_legs),
    };
  }

  /** AI / translation / conference sessions of all workstations stay within the application totals (only increases are checked). */
  private async checkSessionTotals(
    appId: string,
    tenantId: string,
    cur: ChannelAllocationDoc | null,
    input: ResolvedSessions,
    ent: { ai_sessions_total: number; translation_sessions_total: number; conference_legs_total: number },
    tx: Tx,
  ): Promise<void> {
    const checks = [
      { key: 'aiSessions', field: 'ai_sessions', total: ent.ai_sessions_total, want: input.aiSessions },
      { key: 'translationSessions', field: 'translation_sessions', total: ent.translation_sessions_total, want: input.translationSessions },
      { key: 'conferenceLegs', field: 'conference_legs', total: ent.conference_legs_total, want: input.conferenceLegs },
    ] as const;
    // null (no workstation limit) reserves nothing of the application total: the totals bound the explicit limits only
    const grows = checks.filter((c): c is typeof c & { want: number } => c.want !== null && c.want > ((cur?.[c.field] as number | null | undefined) ?? 0));
    if (!grows.length) return;
    const others = await this.allocs()
      .find({ app_id: appId, _id: { $ne: tenantId } }, { session: tx, projection: { ai_sessions: 1, translation_sessions: 1, conference_legs: 1 } })
      .toArray();
    for (const c of grows) {
      const used = others.reduce((s, a) => s + ((a[c.field] as number | null | undefined) ?? 0), 0);
      if (used + c.want > c.total) {
        throw new ApiError(409, 'capacity_exceeded', `${c.key} ${c.want} would pass the application total of ${c.total} (${used} allocated to other workstations)`, { field: c.key, total: c.total, allocated: used, requested: c.want });
      }
    }
  }

  private async liveCounters(tenantId: string, tx: Tx) {
    const rows = await this.d.store
      .col<ChannelReservationDoc>('channel_reservations')
      .aggregate<{ _id: { k: ChannelReservationKind; d: string | null }; n: number }>([{ $match: { tenant_id: tenantId } }, { $group: { _id: { k: '$kind', d: '$direction' }, n: { $sum: 1 } } }], { session: tx })
      .toArray();
    return allocationCounters(rows.map((r) => ({ kind: r._id.k, direction: r._id.d ?? null, n: r.n })));
  }

  async release(scope: BzScope, raw: ReleaseChannelsInput): Promise<BzWorkstationChannelsView> {
    const parsed = ReleaseChannelsInput.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues);
    const input = parsed.data;
    const ws = await this.d.access.workstationInScope(scope, input.workstationId);
    await this.assertSelfService(scope);
    const appId = scope.appId;
    const tenantId = ws.tenant_id;
    // Any workstation status: decommissioning releases the channels of a workstation that is no longer active.
    if (tenantId) {
      await this.chain(appId, () =>
        this.d.store.transaction(async (tx) => {
          const cur = await this.allocs().findOne({ _id: tenantId, app_id: appId }, { session: tx });
          if (!cur) {
            if (input.expectedVersion !== undefined) throw new ApiError(409, 'version_conflict', 'the workstation has no channel allocation (version 0)', { currentVersion: 0 });
            return; // nothing allocated: releasing again is a no-op
          }
          if (input.expectedVersion !== undefined && input.expectedVersion !== cur.version) {
            throw new ApiError(409, 'version_conflict', `the channel allocation changed (version ${cur.version})`, { currentVersion: cur.version });
          }
          const committed = committedOf(cur);
          if (committed > 0) await this.d.entitlements.commitChannels(appId, -committed, tx);
          const r = await this.allocs().deleteOne({ _id: tenantId, app_id: appId, version: cur.version }, { session: tx });
          if (r.deletedCount !== 1) throw new ApiError(409, 'version_conflict', 'the channel allocation changed meanwhile', { currentVersion: cur.version });
          await this.recordPeriod(tx, { appId, tenantId, workstationId: ws.workstation_id, agencyId: ws.agency_id, channels: null, at: this.d.now() });
          const version = cur.version + 1;
          await this.d.audit.append(
            {
              actorType: scope.actor.type,
              actorId: scope.actor.id,
              action: 'bizenly.channels.release',
              targetType: 'workstation',
              targetId: ws.workstation_id,
              result: 'success',
              ip: scope.meta.ip ?? null,
              requestId: scope.meta.requestId ?? null,
              details: { appId, tenantId, channels: cur.channels, mode: cur.mode, committedReturned: committed, inUse: cur.in_use },
            },
            tx,
          );
          await this.d.emitter.emit(tx, {
            appId,
            tenantId,
            workstationId: ws.workstation_id,
            agencyId: ws.agency_id,
            resource: { type: 'channel_allocation', id: tenantId, version },
            op: 'delete',
            view: null,
            event: {
              type: 'channel.released',
              data: { workstationId: ws.workstation_id, tenantId, mode: cur.mode, channels: cur.channels, burst: cur.burst ?? 0, inUse: cur.in_use ?? 0 },
              dedupeKey: `channel.released:${tenantId}:${version}`,
            },
          });
        }),
      );
      this.d.emitter.nudge(appId);
    }
    return { workstationId: ws.workstation_id, allocation: null, enforcement: await this.enforcement() };
  }
}

import type { RequestMeta } from '../apps/application.service';
import { isDuplicateKey, type Store, type Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzEntitlementsView } from '../public-api/bizenly-int-contract';
import type { AuditLog } from '../security/audit-log';
import type { IntegrationEmitter } from './emitter';
import { DEFAULT_ENTITLEMENTS, EntitlementsInput, entitlementsFromDoc, type AppEntitlementsDoc } from './model';
import type { Actor, EntitlementsPort } from './ports';

/**
 * D6: owner-set limits per application (`app_entitlements`, `_id` = application id). A missing row means the defaults,
 * which deny everything. `channels_committed` is maintained only by `commitChannels` (guarded `$inc` inside the caller's
 * transaction), so the sum of dedicated channels can never pass `channels_total`.
 */

const CACHE_MS = 10_000;

/** camelCase input key -> stored field. */
const FIELD: Record<Exclude<keyof EntitlementsInput, 'expectedVersion'>, keyof AppEntitlementsDoc> = {
  workstationManagement: 'workstation_management',
  maxWorkstations: 'max_workstations',
  maxAgencies: 'max_agencies',
  didSelfService: 'did_self_service',
  didPool: 'did_pool',
  maxDids: 'max_dids',
  allowedOperators: 'allowed_operators',
  allowedRegions: 'allowed_regions',
  channelSelfService: 'channel_self_service',
  channelsTotal: 'channels_total',
  aiSessionsTotal: 'ai_sessions_total',
  translationSessionsTotal: 'translation_sessions_total',
  conferenceLegsTotal: 'conference_legs_total',
  reservationTtlSeconds: 'reservation_ttl_seconds',
  quarantineDays: 'quarantine_days',
  releaseActiveCalls: 'release_active_calls',
  allowCrossWorkstationInternalCalls: 'allow_cross_workstation_internal_calls',
  webhookAllowedHosts: 'webhook_allowed_hosts',
  webhookSelfService: 'webhook_self_service',
  docsAccess: 'docs_access',
};

export interface EntitlementsDeps {
  store: Store;
  audit: AuditLog;
  emitter: IntegrationEmitter;
  now: () => Date;
}

export class EntitlementsService implements EntitlementsPort {
  private readonly cache = new Map<string, { at: number; doc: AppEntitlementsDoc }>();

  constructor(private readonly d: EntitlementsDeps) {}

  private col() {
    return this.d.store.col<AppEntitlementsDoc>('app_entitlements');
  }

  private defaults(appId: string): AppEntitlementsDoc {
    return { _id: appId, ...DEFAULT_ENTITLEMENTS, allowed_operators: [], allowed_regions: [], webhook_allowed_hosts: [], updated_at: new Date(0), updated_by: 'default' };
  }

  async get(appId: string, tx?: Tx): Promise<AppEntitlementsDoc> {
    const doc = await this.col().findOne({ _id: appId }, tx ? { session: tx } : {});
    return doc ?? this.defaults(appId);
  }

  async cached(appId: string): Promise<AppEntitlementsDoc> {
    const t = Date.now();
    const hit = this.cache.get(appId);
    if (hit && t - hit.at < CACHE_MS) return hit.doc;
    const doc = await this.get(appId);
    this.cache.set(appId, { at: t, doc });
    if (this.cache.size > 1000) for (const [k, v] of this.cache) if (t - v.at >= CACHE_MS) this.cache.delete(k);
    return doc;
  }

  invalidate(appId: string): void {
    this.cache.delete(appId);
  }

  async view(appId: string): Promise<BzEntitlementsView> {
    const doc = await this.col().findOne({ _id: appId });
    return entitlementsFromDoc(appId, doc);
  }

  async put(appId: string, raw: EntitlementsInput, actor: Actor, meta: RequestMeta): Promise<BzEntitlementsView> {
    const parsed = EntitlementsInput.safeParse(raw);
    if (!parsed.success) throw new ApiError(400, 'validation_failed', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    const input = parsed.data;
    const now = this.d.now();
    const set: Partial<AppEntitlementsDoc> = {};
    const changed: string[] = [];
    for (const [k, field] of Object.entries(FIELD) as [Exclude<keyof EntitlementsInput, 'expectedVersion'>, keyof AppEntitlementsDoc][]) {
      const v = input[k];
      if (v === undefined) continue;
      (set as Record<string, unknown>)[field] = Array.isArray(v) ? [...new Set(v)] : v;
      changed.push(k);
    }
    const view = await this.d.store.transaction(async (tx) => {
      const app = await this.d.store.col<{ _id: string; kind: string }>('applications').findOne({ _id: appId }, { session: tx, projection: { _id: 1, kind: 1 } });
      if (!app) throw new ApiError(404, 'not_found', 'application not found');
      const cur = await this.col().findOne({ _id: appId }, { session: tx });
      const curVersion = cur?.version ?? 0;
      if (input.expectedVersion !== undefined && input.expectedVersion !== curVersion) {
        throw new ApiError(409, 'version_conflict', `the entitlements changed (version ${curVersion})`, { currentVersion: curVersion });
      }
      const committed = cur?.channels_committed ?? 0;
      if (set.channels_total !== undefined && set.channels_total < committed) {
        throw new ApiError(409, 'capacity_exceeded', `channelsTotal ${set.channels_total} is below the ${committed} channels already allocated to workstations`, { channelsCommitted: committed });
      }
      const version = curVersion + 1;
      if (cur) {
        const r = await this.col().updateOne({ _id: appId, version: curVersion }, { $set: { ...set, version, updated_at: now, updated_by: actor.id } }, { session: tx });
        if (r.matchedCount !== 1) throw new ApiError(409, 'version_conflict', 'the entitlements changed meanwhile', { currentVersion: curVersion });
      } else {
        try {
          await this.col().insertOne({ ...this.defaults(appId), ...set, channels_committed: 0, version, updated_at: now, updated_by: actor.id }, { session: tx });
        } catch (err) {
          if (isDuplicateKey(err)) throw new ApiError(409, 'version_conflict', 'the entitlements changed meanwhile', { currentVersion: curVersion });
          throw err;
        }
      }
      const doc = (await this.col().findOne({ _id: appId }, { session: tx }))!;
      const v = entitlementsFromDoc(appId, doc);
      await this.d.audit.append(
        {
          actorType: actor.type,
          actorId: actor.id,
          action: 'bizenly.entitlements.update',
          targetType: 'application',
          targetId: appId,
          result: 'success',
          ip: meta.ip ?? null,
          requestId: meta.requestId ?? null,
          details: { changed, version },
        },
        tx,
      );
      await this.d.emitter.emit(tx, {
        appId,
        tenantId: null,
        workstationId: null,
        resource: { type: 'entitlements', id: appId, version },
        op: 'upsert',
        view: v,
      });
      return v;
    });
    this.invalidate(appId);
    this.d.emitter.nudge(appId);
    return view;
  }

  async commitChannels(appId: string, delta: number, tx: Tx): Promise<number> {
    if (!Number.isInteger(delta)) throw new ApiError(400, 'validation_failed', 'channel delta must be an integer');
    const col = this.col();
    if (delta === 0) return (await this.get(appId, tx)).channels_committed;
    if (delta > 0) {
      const after = await col.findOneAndUpdate(
        { _id: appId, $expr: { $lte: [{ $add: [{ $ifNull: ['$channels_committed', 0] }, delta] }, '$channels_total'] } },
        { $inc: { channels_committed: delta } },
        { session: tx, returnDocument: 'after' },
      );
      if (!after) {
        const cur = await this.get(appId, tx);
        throw new ApiError(409, 'capacity_exceeded', `${delta} more dedicated channels would pass the application total of ${cur.channels_total} (${cur.channels_committed} committed)`, {
          channelsTotal: cur.channels_total,
          channelsCommitted: cur.channels_committed,
          requested: delta,
        });
      }
      this.invalidate(appId);
      return after.channels_committed;
    }
    const after = await col.findOneAndUpdate(
      { _id: appId },
      [{ $set: { channels_committed: { $max: [0, { $add: [{ $ifNull: ['$channels_committed', 0] }, delta] }] } } }],
      { session: tx, returnDocument: 'after' },
    );
    this.invalidate(appId);
    return after?.channels_committed ?? 0;
  }
}

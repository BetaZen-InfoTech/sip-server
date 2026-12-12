import { randomUUID } from 'node:crypto';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { EndpointDoc } from '../telephony/sip.service';
import type { AuditLog } from './audit-log';
import type { FraudEventDoc } from './security-model';

/**
 * Orphaned application endpoints (ADR-63): an endpoint that belongs to an application that no longer exists, or that no voice
 * account references, would stay registered and callable with nobody to answer for it. The sweeper finds them hourly, switches them
 * off and flags them. It never deletes: the owner decides (typed confirmation) in the panel.
 */
export type OrphanReason = 'app_missing' | 'account_missing';

export interface OrphanView {
  endpointId: string;
  username: string;
  extension: string;
  appId: string | null;
  reason: OrphanReason;
  detectedAt: string;
  enabled: boolean;
}

/** Endpoints younger than this are skipped: a voice account is created in two steps (endpoint, then account). */
const MIN_AGE_MS = 10 * 60_000;
const HOUR_MS = 3_600_000;

export interface OrphanDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  sip: {
    setEndpointsSuspended(ids: string[], suspended: boolean, actor: { id: string; type: 'owner' | 'system' }, meta?: RequestMeta, by?: 'app_disabled' | 'orphan'): Promise<number>;
    deleteEndpoint(id: string, actorId: string, meta?: RequestMeta, opts?: { allowAppOwned?: boolean }): Promise<void>;
  };
  provisioning: { touch(): void };
  log: (level: 'warn' | 'error', msg: string) => void;
  intervalMs?: number;
  firstRunMs?: number;
}

export class OrphanSweeper {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private last: { at: Date; found: number } | null = null;

  constructor(private readonly d: OrphanDeps) {}

  start(): void {
    if (this.timer) return;
    const run = () => void this.sweep().catch((e) => this.d.log('warn', `orphan sweep failed: ${e instanceof Error ? e.message : String(e)}`));
    this.first = setTimeout(run, this.d.firstRunMs ?? 2 * 60_000);
    this.first.unref();
    this.timer = setInterval(run, this.d.intervalMs ?? HOUR_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
  }

  private eps() {
    return this.d.store.col<EndpointDoc>('sip_endpoints');
  }

  /** One pass. Writes only to endpoints it flags or un-flags. */
  async sweep(): Promise<{ flagged: number; cleared: number; accountsWithoutEndpoint: number }> {
    const now = this.d.now();
    const [appIds, accounts, endpoints] = await Promise.all([
      this.d.store.col<{ _id: string }>('applications').find({}, { projection: { _id: 1 } }).toArray(),
      this.d.store.col<{ _id: string; endpoint_id: string; desired_enabled: boolean }>('voice_accounts').find({}, { projection: { endpoint_id: 1, desired_enabled: 1 } }).toArray(),
      this.eps().find({ app_id: { $type: 'string' } }).toArray(),
    ]);
    const apps = new Set(appIds.map((a) => a._id));
    const accountByEp = new Map(accounts.map((a) => [a.endpoint_id, a]));
    let flagged = 0;
    let cleared = 0;
    let touched = false;
    for (const ep of endpoints) {
      const reason: OrphanReason | null = !apps.has(ep.app_id!) ? 'app_missing' : !accountByEp.has(ep._id) ? 'account_missing' : null;
      if (reason && now.getTime() - ep.created_at.getTime() < MIN_AGE_MS) continue;
      if (reason) {
        if (ep.orphan?.reason === reason) continue; // already flagged
        await this.eps().updateOne({ _id: ep._id }, { $set: { orphan: { detected_at: now, reason } } });
        let disabled = false;
        if (ep.enabled) {
          disabled = (await this.d.sip.setEndpointsSuspended([ep._id], true, { id: 'system', type: 'system' }, {}, 'orphan')) > 0;
          touched ||= disabled;
        }
        flagged++;
        await this.d.audit.append({ actorType: 'system', action: 'sip.endpoint.orphan_disabled', targetType: 'sip_endpoint', targetId: ep._id, result: 'success', details: { username: ep.username, reason, disabled } });
        const ev: FraudEventDoc = { _id: randomUUID(), at: now, kind: 'alert', reason: 'orphan_endpoint', path: null, app_id: ep.app_id ?? null, endpoint: ep.username, trunk: null, session_id: null, number_prefix: null, number_hmac: null, details: { why: reason } };
        await this.d.store.col<FraudEventDoc>('fraud_events').insertOne(ev).catch(() => undefined);
      } else if (ep.orphan) {
        // The reference is back (for example the voice account was re-created): the flag goes, a switch-off by the sweeper is undone.
        await this.eps().updateOne({ _id: ep._id }, { $unset: { orphan: '' } });
        if (ep.suspended_by === 'orphan' && accountByEp.get(ep._id)?.desired_enabled) touched = (await this.d.sip.setEndpointsSuspended([ep._id], false, { id: 'system', type: 'system' }, {}, 'orphan')) > 0 || touched;
        cleared++;
        await this.d.audit.append({ actorType: 'system', action: 'sip.endpoint.orphan_cleared', targetType: 'sip_endpoint', targetId: ep._id, result: 'success', details: { username: ep.username } });
      }
    }
    if (touched) this.d.provisioning.touch();
    const epIds = new Set((await this.eps().find({}, { projection: { _id: 1 } }).toArray()).map((e) => e._id));
    const accountsWithoutEndpoint = accounts.filter((a) => !epIds.has(a.endpoint_id)).length;
    this.last = { at: now, found: flagged };
    return { flagged, cleared, accountsWithoutEndpoint };
  }

  async list(): Promise<{ endpoints: OrphanView[]; accountsWithoutEndpoint: { voiceAccountId: string; appId: string; endpointId: string; reason: 'endpoint_missing' }[]; lastRunAt: string | null }> {
    const rows = await this.eps().find({ orphan: { $ne: null } } as never, { sort: { username: 1 }, limit: 500 }).toArray();
    const accounts = await this.d.store.col<{ _id: string; app_id: string; endpoint_id: string }>('voice_accounts').find({}, { projection: { app_id: 1, endpoint_id: 1 } }).toArray();
    const epIds = new Set((await this.eps().find({}, { projection: { _id: 1 } }).toArray()).map((e) => e._id));
    return {
      endpoints: rows.filter((e) => e.orphan).map((e) => ({ endpointId: e._id, username: e.username, extension: e.extension, appId: e.app_id ?? null, reason: e.orphan!.reason, detectedAt: e.orphan!.detected_at.toISOString(), enabled: e.enabled })),
      accountsWithoutEndpoint: accounts.filter((a) => !epIds.has(a.endpoint_id)).map((a) => ({ voiceAccountId: a._id, appId: a.app_id, endpointId: a.endpoint_id, reason: 'endpoint_missing' as const })),
      lastRunAt: this.last?.at.toISOString() ?? null,
    };
  }

  async count(): Promise<number> {
    return this.eps().countDocuments({ orphan: { $ne: null } } as never);
  }

  /** Owner action (step-up and a typed phrase are required by the route). Only an endpoint that is flagged can be deleted this way. */
  async deleteOrphan(endpointId: string, actorId: string, meta: RequestMeta = {}): Promise<void> {
    const ep = await this.eps().findOne({ _id: endpointId });
    if (!ep) throw new OrphanError(404, 'not_found', 'endpoint not found');
    if (!ep.orphan) throw new OrphanError(409, 'conflict', 'this endpoint is not flagged as an orphan');
    await this.d.sip.deleteEndpoint(endpointId, actorId, meta, { allowAppOwned: true });
    this.d.provisioning.touch();
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'security.orphan.deleted', targetType: 'sip_endpoint', targetId: endpointId, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { username: ep.username, reason: ep.orphan.reason } });
  }
}

export class OrphanError extends Error {
  override readonly name = 'OrphanError';
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

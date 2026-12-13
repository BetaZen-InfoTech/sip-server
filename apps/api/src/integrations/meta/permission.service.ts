import { randomUUID } from 'node:crypto';
import type { EventBus, PublicEventType } from '../../apps/contracts';
import type { Store } from '../../database/mongo';
import type { RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import { MetaGraphError } from './graph-client';
import {
  META_PERMISSION_LIMITS,
  MetaError,
  PermissionRequestInput,
  digitsOf,
  maskWa,
  permissionView,
  scrub,
  type MetaConnectionDoc,
  type MetaPermissionDoc,
  type MetaPermissionRequestDoc,
  type MetaPermissionStatus,
  type PermissionView,
} from './model';
import type { MetaConnectionService, MetaActor } from './connection.service';

/**
 * WhatsApp call permissions (ADR-53). Business-initiated calls need the user's consent: it arrives as
 * a `call_permission_reply` webhook and is stored here, newest event wins. Meta enforces the request
 * and call limits (1 per day, 2 per week for a request; 4 consecutive unanswered calls revoke a
 * permission): the numbers kept here are only a cheap pre-check, the live read is authoritative.
 */

const EV_PERMISSION = 'whatsapp.call_permission.updated' as unknown as PublicEventType;
const DAY = 86_400_000;

export interface PermissionReply {
  waId: string; // digits
  response: 'accept' | 'reject';
  permanent: boolean;
  expiresAt: Date | null;
  responseSource: 'user_action' | 'automatic' | null;
  eventAt: Date;
  source: 'webhook' | 'relay';
}

export interface MetaPermissionServiceDeps {
  store: Store;
  audit: AuditLog;
  bus: EventBus;
  connections: MetaConnectionService;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export class MetaPermissionService {
  constructor(private readonly d: MetaPermissionServiceDeps) {}

  private perms() {
    return this.d.store.col<MetaPermissionDoc>('meta_call_permissions');
  }
  private reqs() {
    return this.d.store.col<MetaPermissionRequestDoc>('meta_permission_requests');
  }

  private id(connectionId: string, waDigits: string): string {
    return `${connectionId}:${waDigits}`;
  }

  /** The stored status with expiry applied. */
  effective(p: MetaPermissionDoc | null): MetaPermissionStatus {
    if (!p) return 'no_permission';
    if (p.status === 'temporary' && (!p.expires_at || p.expires_at.getTime() <= this.d.now().getTime())) return 'expired';
    return p.status;
  }

  async get(c: MetaConnectionDoc, waDigits: string): Promise<PermissionView | null> {
    const p = await this.perms().findOne({ _id: this.id(c._id, waDigits) });
    if (!p) return null;
    return permissionView({ ...p, status: this.effective(p) });
  }

  async list(connectionId: string, q: { cursor?: string; limit: number; status?: string }): Promise<{ items: PermissionView[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = { connection_id: connectionId };
    if (q.status) filter.status = q.status;
    if (q.cursor) filter._id = { $gt: q.cursor };
    const rows = await this.perms().find(filter, { sort: { _id: 1 }, limit: q.limit + 1 }).toArray();
    const page = rows.slice(0, q.limit);
    return { items: page.map((p) => permissionView({ ...p, status: this.effective(p) })), nextCursor: rows.length > q.limit ? page[page.length - 1]!._id : null };
  }

  /** Privacy deletion of one user's stored permission and request history. */
  async remove(c: MetaConnectionDoc, waDigits: string, actor: MetaActor, meta: RequestMeta = {}): Promise<void> {
    const r = await this.perms().deleteOne({ _id: this.id(c._id, waDigits) });
    await this.reqs().deleteMany({ connection_id: c._id, wa_id: `+${waDigits}` });
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.permission.removed', targetType: 'meta_connection', targetId: c._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { wa: maskWa(`+${waDigits}`), existed: r.deletedCount > 0 } });
  }

  /**
   * Gate for a business-initiated call: stored consent first, then (when a token exists) the live read,
   * which is authoritative for consent and for the start_call limits.
   */
  async gate(c: MetaConnectionDoc, waDigits: string): Promise<void> {
    const stored = await this.perms().findOne({ _id: this.id(c._id, waDigits) });
    const eff = this.effective(stored);
    let live: Awaited<ReturnType<Awaited<ReturnType<MetaConnectionService['client']>>['getCallPermission']>> | null = null;
    if (c.secrets.token_id) {
      try {
        live = await (await this.d.connections.client(c)).getCallPermission(c.phone_number_id, waDigits);
      } catch (err) {
        if (!(err instanceof MetaGraphError)) throw err;
        // Live read unavailable: fall through to the stored consent (never to "allowed" without any).
      }
    }
    if (live && live.status) {
      if (live.status === 'no_permission') throw new MetaError(403, 'whatsapp_permission_required', 'this WhatsApp user has not given call permission (or it expired)');
      if (live.startCall.allowed === false) {
        const exhausted = live.startCall.limits.find((l) => l.used >= l.max);
        throw new MetaError(429, 'call_rate_limited', `Meta's call limit for this user is reached${exhausted ? ` (${exhausted.period})` : ''}`, { resetsAt: exhausted?.resetsAt?.toISOString() ?? null });
      }
      if (live.status === 'temporary' && (!live.expiresAt || live.expiresAt.getTime() <= this.d.now().getTime())) throw new MetaError(403, 'whatsapp_permission_required', 'this WhatsApp user has not given call permission (or it expired)');
      return;
    }
    if (eff !== 'temporary' && eff !== 'permanent') throw new MetaError(403, 'whatsapp_permission_required', 'this WhatsApp user has not given call permission (or it expired)');
  }

  /** Sends a permission request (interactive message or approved template), within Meta's request limits. */
  async request(c: MetaConnectionDoc, raw: unknown, actor: MetaActor, meta: RequestMeta = {}): Promise<{ requestId: string; state: 'sent'; metaMessageId: string | null }> {
    const input = PermissionRequestInput.parse(raw);
    const digits = digitsOf(input.to);
    const to = `+${digits}`;
    const stored = await this.perms().findOne({ _id: this.id(c._id, digits) });
    const eff = this.effective(stored);
    if (eff === 'permanent' || (eff === 'temporary' && (stored?.expires_at?.getTime() ?? 0) - this.d.now().getTime() > 0)) {
      throw new MetaError(409, 'conflict', 'this user already gave call permission');
    }
    const since = (ms: number) => new Date(this.d.now().getTime() - ms);
    const [day, week] = await Promise.all([
      this.reqs().countDocuments({ connection_id: c._id, wa_id: to, state: 'sent', created_at: { $gt: since(DAY) } }),
      this.reqs().countDocuments({ connection_id: c._id, wa_id: to, state: 'sent', created_at: { $gt: since(7 * DAY) } }),
    ]);
    if (day >= META_PERMISSION_LIMITS.perDay || week >= META_PERMISSION_LIMITS.perWeek) {
      throw new MetaError(429, 'permission_request_limited', 'Meta allows one permission request per user per day and two per week', { perDay: META_PERMISSION_LIMITS.perDay, perWeek: META_PERMISSION_LIMITS.perWeek });
    }
    const client = await this.d.connections.client(c);
    const body: Record<string, unknown> =
      input.kind === 'template'
        ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: digits, type: 'template', template: { name: input.template!.name, language: { code: input.template!.language } } }
        : {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: digits,
            type: 'interactive',
            interactive: { type: 'call_permission_request', action: { name: 'call_permission_request' }, body: { text: input.bodyText ?? 'We would like to call you on WhatsApp. May we?' } },
          };
    const id = randomUUID();
    const base: MetaPermissionRequestDoc = { _id: id, connection_id: c._id, app_id: c.app_id, wa_id: to, kind: input.kind, state: 'sent', meta_message_id: null, error: null, requested_by: actor.type, created_at: this.d.now() };
    try {
      const r = await client.sendMessage(c.phone_number_id, body);
      base.meta_message_id = r.messageId;
    } catch (err) {
      const g = err instanceof MetaGraphError ? err : null;
      await this.reqs().insertOne({ ...base, state: 'failed', error: { code: g?.code ?? null, message: scrub(g?.message ?? 'send failed') } });
      throw this.d.connections.graphError(err);
    }
    await this.reqs().insertOne(base);
    await this.d.audit.append({ actorType: actor.type, actorId: actor.id, action: 'meta.permission.requested', targetType: 'meta_connection', targetId: c._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { wa: maskWa(to), kind: input.kind } });
    return { requestId: id, state: 'sent', metaMessageId: base.meta_message_id };
  }

  /** A `call_permission_reply` from Meta. The newest event wins; an older one never overwrites a newer one. */
  async applyReply(c: MetaConnectionDoc, r: PermissionReply): Promise<void> {
    const _id = this.id(c._id, r.waId);
    const status: MetaPermissionStatus = r.response === 'reject' ? 'rejected' : r.permanent ? 'permanent' : 'temporary';
    const doc: Omit<MetaPermissionDoc, '_id'> = {
      connection_id: c._id,
      app_id: c.app_id,
      wa_id: `+${r.waId}`,
      status,
      expires_at: status === 'temporary' ? r.expiresAt : null,
      source: r.source,
      response_source: r.responseSource,
      event_at: r.eventAt,
      consecutive_unanswered: 0,
      last_connected_call_at: null,
      updated_at: this.d.now(),
    };
    const prev = await this.perms().findOne({ _id });
    if (prev && prev.event_at.getTime() >= r.eventAt.getTime() && (prev.status === 'revoked' || prev.event_at.getTime() > r.eventAt.getTime())) return;
    await this.perms().updateOne({ _id }, { $set: { ...doc, last_connected_call_at: prev?.last_connected_call_at ?? null } }, { upsert: true });
    try {
      await this.d.bus.publish({
        appId: c.app_id,
        tenantId: c.tenant_id,
        type: EV_PERMISSION,
        data: { connectionId: c._id, waId: `+${r.waId}`, status, expiresAt: doc.expires_at ? doc.expires_at.toISOString() : null, responseSource: r.responseSource },
        dedupeKey: `perm:${_id}:${r.eventAt.getTime()}`,
      });
    } catch (err) {
      this.d.log('warn', `whatsapp.call_permission.updated could not be published: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Outcome of a business-initiated call: an answered call resets the unanswered counter; the
   * fourth consecutive unanswered call marks the permission revoked (Meta revokes it on its side).
   */
  async recordOutcome(connectionId: string, waDigits: string, answered: boolean): Promise<void> {
    const _id = this.id(connectionId, waDigits);
    const p = await this.perms().findOne({ _id });
    if (!p) return;
    if (answered) {
      await this.perms().updateOne({ _id }, { $set: { consecutive_unanswered: 0, last_connected_call_at: this.d.now(), updated_at: this.d.now() } });
      return;
    }
    const n = p.consecutive_unanswered + 1;
    const revoke = n >= META_PERMISSION_LIMITS.revokeAfterUnanswered;
    await this.perms().updateOne({ _id }, { $set: { consecutive_unanswered: n, updated_at: this.d.now(), ...(revoke ? { status: 'revoked' as const } : {}) } });
    if (revoke) {
      const c = await this.d.connections.byIdOrNull(connectionId);
      if (c) {
        await this.d.bus
          .publish({ appId: c.app_id, tenantId: c.tenant_id, type: EV_PERMISSION, data: { connectionId, waId: `+${waDigits}`, status: 'revoked', expiresAt: null, responseSource: null }, dedupeKey: `perm:${_id}:revoked:${n}` })
          .catch(() => undefined);
      }
    }
  }
}

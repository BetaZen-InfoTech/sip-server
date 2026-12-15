import type { ApplicationDoc } from '../apps/application.service';
import { afterCursor, decodeCursor, toPage, type Page } from '../apps/paging';
import type { TenancyService, VoiceAccountDoc } from '../apps/tenancy.service';
import type { DeviceService } from '../rtc/device.service';
import { ApiError } from '../http/http-support';
import type { BzSipEndpointCredentialsView, BzSipEndpointView } from '../public-api/bizenly-int-contract';
import { SipError, type EndpointDoc } from '../telephony/sip.service';
import type { BizenlyDeps } from './deps';
import type { CreateSipEndpointInput, ExternalWorkstationDoc, ListSipEndpointsQuery, RevokeSipEndpointInput } from './model';
import type { BzScope } from './ports';
import { sipEndpointView } from './sync-views';

/**
 * Spec 15: SIP/WebRTC endpoints of a workstation, as a FACADE over the existing voice accounts (TenancyService). It owns no
 * data: a SIP endpoint is a `voice_accounts` row (+ its `sip_endpoints` row and vault secret). Nothing here can reach a trunk,
 * an operator credential or another application's data.
 *
 * What the facade adds on top of TenancyService:
 *   - the workstation is resolved through BizenlyAccess (404 other application, 403 outside the token binding) and must be `active`;
 *   - the caller ID (`outboundDidId`) must be a DID assigned to THAT workstation's tenant with caller-ID capability (stricter
 *     than the tenancy check, which also accepts application-wide DIDs);
 *   - change feed + events (`sip.endpoint.created|revoked`) through IntegrationEmitter;
 *   - live registration status (`registered`) read from Asterisk's own endpoint state (ARI), `null` when it cannot be read;
 *   - revoke = disable + the SIP password replaced by one nobody receives + the account's devices revoked.
 *
 * Secrets appear only in the create/rotate response (`sip.password`, redacted from idempotent replays by the interceptor).
 * Per-endpoint DTMF mode (`dtmfMode`: rfc4733 | inband | info | auto; WebRTC endpoints are always rfc4733) is stored on the endpoint.
 * (`sip.endpoint.registered|unregistered` ARE emitted, by bizenly/sip-presence.ts, from polled live state.)
 */

const NOTICE_ROTATE = 'Store the new password now: it is not shown again. The previous password keeps working until the SIP configuration is applied (credentialsPending).';

function version(va: VoiceAccountDoc): number {
  // Voice accounts have no counter: the update time in ms is monotonic per account and fits the feed's integer field.
  return Math.max(1, va.updated_at.getTime());
}

function sipToApi(err: unknown): never {
  if (err instanceof SipError) throw new ApiError(err.code === 'not_found' ? 404 : 409, err.code === 'not_found' ? 'not_found' : 'conflict', err.message);
  throw err;
}

export interface SipEndpointsFacadeExtras {
  /** Revokes the devices of a voice account on revoke (rtc/device.service). Optional: without it no device exists to revoke. */
  devices?: Pick<DeviceService, 'revokeForVoiceAccount'> | null;
}

export class SipEndpointsFacade {
  constructor(
    private readonly d: BizenlyDeps,
    private readonly x: SipEndpointsFacadeExtras = {},
  ) {}

  private get accounts() {
    return this.d.store.col<VoiceAccountDoc>('voice_accounts');
  }
  private get tenancy(): TenancyService {
    return this.d.tenancy;
  }
  private actor(scope: BzScope): { type: 'owner' | 'application'; id: string } {
    return { type: scope.actor.type === 'owner' ? 'owner' : 'application', id: scope.actor.id };
  }
  private async app(scope: BzScope): Promise<ApplicationDoc> {
    return this.d.apps.get(scope.appId);
  }

  // ------------------------------------------------------------------------ views

  /** Registered contacts per endpoint username from Asterisk (ARI). `null` = not readable now (never a guess). */
  private async live(): Promise<Map<string, string> | null> {
    try {
      const st = await this.d.sip.liveStatus(1500);
      if (!st.reachable) return null;
      return new Map(st.endpoints.map((e) => [e.resource, e.state]));
    } catch {
      return null;
    }
  }

  private registered(live: Map<string, string> | null, va: VoiceAccountDoc, ep: EndpointDoc | null): boolean | null {
    if (!live || !ep) return null;
    if (!va.desired_enabled || va.state === 'disabled') return false;
    const state = live.get(ep.username);
    if (state === undefined) return false; // Asterisk does not know the endpoint yet (configuration not applied): nothing can be registered
    if (state === 'online') return true;
    if (state === 'offline') return false;
    return null;
  }

  private async views(rows: VoiceAccountDoc[], withLive: boolean): Promise<BzSipEndpointView[]> {
    if (!rows.length) return [];
    const eps = new Map((await this.d.store.col<EndpointDoc>('sip_endpoints').find({ _id: { $in: rows.map((r) => r.endpoint_id) } }).toArray()).map((e) => [e._id, e]));
    const numbers = [...new Set([...eps.values()].map((e) => e.outbound_did).filter((n): n is string => !!n))];
    const idOf = new Map((await this.d.store.col<{ _id: string; did_id?: string }>('did_numbers').find({ _id: { $in: numbers } }).toArray()).map((n) => [n._id, n.did_id ?? null]));
    const live = withLive ? await this.live() : null;
    return rows.map((va) => {
      const ep = eps.get(va.endpoint_id) ?? null;
      const v = sipEndpointView(va, ep, ep?.outbound_did ? (idOf.get(ep.outbound_did) ?? null) : null);
      return { ...v, registered: this.registered(live, va, ep) };
    });
  }

  private async viewOf(va: VoiceAccountDoc): Promise<BzSipEndpointView> {
    return (await this.views([va], true))[0]!;
  }

  // ------------------------------------------------------------------------ guards

  /** The voice account of this application and inside the token binding (404 other application; 403 binding_mismatch). */
  private async load(scope: BzScope, id: string): Promise<VoiceAccountDoc> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ApiError(404, 'not_found', 'SIP endpoint not found');
    const va = await this.accounts.findOne({ _id: id, app_id: scope.appId });
    if (!va) throw new ApiError(404, 'not_found', 'SIP endpoint not found');
    await this.d.access.assertTenantInScope(scope, va.tenant_id);
    return va;
  }

  private async workstationOf(scope: BzScope, va: VoiceAccountDoc): Promise<ExternalWorkstationDoc | null> {
    return this.d.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: scope.appId, tenant_id: va.tenant_id });
  }

  private async requireActive(scope: BzScope, va: VoiceAccountDoc): Promise<void> {
    const ws = await this.workstationOf(scope, va);
    if (ws && ws.status !== 'active') throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);
  }

  private async emit(scope: BzScope, va: VoiceAccountDoc, view: BzSipEndpointView, event?: { type: 'sip.endpoint.created' | 'sip.endpoint.revoked'; data: Record<string, unknown> }): Promise<void> {
    const v = version(va);
    try {
      await this.d.store.transaction(async (tx) => {
        await this.d.emitter.emit(tx, {
          appId: scope.appId,
          tenantId: va.tenant_id,
          workstationId: va.workstation_id ?? null,
          agencyId: va.agency_id ?? null,
          resource: { type: 'sip_endpoint', id: va._id, version: v },
          op: 'upsert',
          view: view as unknown as Record<string, unknown>,
          ...(event ? { event: { type: event.type, data: event.data, dedupeKey: `${event.type}:${va._id}:${v}` } } : {}),
        });
      });
      this.d.emitter.nudge(scope.appId);
    } catch (err) {
      // The change is already committed in the voice account; the hourly reconciliation and sync/snapshot expose it anyway.
      this.d.log('warn', `sip endpoint change feed write failed for ${va._id}: ${err instanceof Error ? err.name : 'error'}`);
    }
  }

  // ------------------------------------------------------------------------ operations

  async create(scope: BzScope, input: CreateSipEndpointInput): Promise<BzSipEndpointCredentialsView> {
    const ws = await this.d.access.workstationInScope(scope, input.workstationId);
    if (ws.status !== 'active' || !ws.tenant_id) throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);

    let outboundDid: string | undefined;
    if (input.outboundDidId) {
      const { did, allocation } = await this.d.access.didInScope(scope, input.outboundDidId);
      const status = did.allocation_status;
      const assignedHere = !!allocation && allocation.tenant_id === ws.tenant_id && (status === undefined || status === 'assigned');
      if (!assignedHere) throw new ApiError(409, 'did_not_assigned', 'the caller-ID DID must be assigned to this workstation');
      if (did.capabilities && did.capabilities.caller_id === false) throw new ApiError(409, 'did_not_assigned', 'this DID cannot be used as a caller ID');
      outboundDid = did._id;
    }

    const app = await this.app(scope);
    const created = await this.tenancy.createVoiceAccount(
      app,
      {
        tenantId: ws.tenant_id,
        displayName: input.displayName,
        ...(input.externalRef !== undefined ? { externalRef: input.externalRef } : {}),
        ...(outboundDid ? { outboundDid } : {}),
        ...(input.allowedPrefixes ? { allowedPrefixes: input.allowedPrefixes } : {}),
        ...(input.codecs ? { codecs: input.codecs } : {}),
        ...(input.maxContacts !== undefined ? { maxContacts: input.maxContacts } : {}),
        ...(input.webrtc !== undefined ? { webrtc: input.webrtc } : {}),
        ...(input.dtmfMode !== undefined ? { dtmfMode: input.dtmfMode } : {}),
        ...(input.incomingMode ? { incomingMode: input.incomingMode } : {}),
      },
      this.actor(scope),
      scope.meta,
    );
    const va = await this.tenancy.getAccountDoc(scope.appId, created.voiceAccount.id);
    const endpoint = await this.viewOf(va);
    await this.emit(scope, va, endpoint, {
      type: 'sip.endpoint.created',
      data: { endpointId: va._id, workstationId: va.workstation_id ?? null, extension: endpoint.sip.extension, webrtc: endpoint.webrtc, incomingMode: endpoint.incomingMode },
    });
    return { endpoint, sip: created.sip, notice: created.notice };
  }

  async list(scope: BzScope, q: ListSipEndpointsQuery): Promise<Page<BzSipEndpointView>> {
    const cur = decodeCursor(q.cursor);
    if (q.cursor && !cur) throw new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
    let tenantFilter: Record<string, unknown> = this.d.access.tenantFilter(scope);
    if (q.workstationId !== undefined) {
      const ws = await this.d.access.workstationInScope(scope, q.workstationId);
      tenantFilter = ws.tenant_id ? { tenant_id: ws.tenant_id } : { tenant_id: { $in: [] } };
    }
    const rows = await this.accounts
      .find({ app_id: scope.appId, ...tenantFilter, ...(q.state ? { state: q.state } : {}), ...afterCursor('created_at', cur, 1) }, { sort: { created_at: 1, _id: 1 }, limit: q.limit + 1 })
      .toArray();
    const page = toPage(rows, q.limit, (r) => r.created_at, (r) => r);
    return { items: await this.views(page.items, true), nextCursor: page.nextCursor };
  }

  async rotate(scope: BzScope, id: string): Promise<BzSipEndpointCredentialsView> {
    const va = await this.load(scope, id);
    await this.requireActive(scope, va);
    if (!va.desired_enabled) throw new ApiError(409, 'conflict', 'the endpoint is disabled or revoked; its credentials cannot be rotated');
    const app = await this.app(scope);
    const r = await this.tenancy.rotateVoiceAccount(app, id, this.actor(scope), scope.meta);
    const next = await this.tenancy.getAccountDoc(scope.appId, id);
    const endpoint = await this.viewOf(next);
    await this.emit(scope, next, endpoint);
    return { endpoint, sip: r.sip, notice: NOTICE_ROTATE };
  }

  async revoke(scope: BzScope, id: string, input: RevokeSipEndpointInput): Promise<BzSipEndpointView> {
    const va = await this.load(scope, id);
    const app = await this.app(scope);
    const actor = this.actor(scope);
    // 1. switch off (an owner/workstation disable is never overwritten by the application)
    if (va.desired_enabled || va.disabled_by === 'application' || va.disabled_by == null) await this.tenancy.setVoiceAccountEnabled(app, id, false, actor, scope.meta);
    // 2. the SIP password is replaced by one nobody receives, so the old one stops working after the next apply
    try {
      await this.d.sip.rotateEndpointFor(va.endpoint_id, actor, scope.meta);
    } catch (err) {
      if (!(err instanceof SipError && err.code === 'not_found')) sipToApi(err);
    }
    const now = this.d.now();
    await this.accounts.updateOne({ _id: id, app_id: scope.appId }, { $set: { credentials_pending: true, state: 'pending_apply', changed_at: now, updated_at: now } });
    // 3. devices bound to the endpoint
    await this.x.devices?.revokeForVoiceAccount(scope.appId, id);
    await this.d.audit
      .append({
        actorType: scope.actor.type,
        actorId: scope.actor.id,
        action: 'bizenly.sip_endpoint.revoked',
        targetType: 'voice_account',
        targetId: id,
        result: 'success',
        ip: scope.meta.ip ?? null,
        requestId: scope.meta.requestId ?? null,
        details: { appId: scope.appId, ...(input.reason ? { reason: input.reason } : {}) },
      })
      .catch(() => undefined);
    const next = await this.tenancy.getAccountDoc(scope.appId, id);
    const endpoint = await this.viewOf(next);
    await this.emit(scope, next, endpoint, { type: 'sip.endpoint.revoked', data: { endpointId: id, workstationId: next.workstation_id ?? null, ...(input.reason ? { reason: input.reason } : {}) } });
    return endpoint;
  }
}

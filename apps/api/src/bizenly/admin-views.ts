import { randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError, TOKEN_TTL_SECONDS, type ApplicationDoc, type RequestMeta } from '../apps/application.service';
import type { DidAllocationDoc, TenantDoc } from '../apps/tenancy.service';
import type { Store } from '../database/mongo';
import { ApiError } from '../http/http-support';
import { apiVersion } from '../public-api/openapi';
import { ownerScope } from './access';
import {
  ALLOCATION_STATUSES,
  DID_SHARING,
  HEALTH_STATES,
  INTEGRATION_VERSION,
  NUMBER_TYPES,
  OPERATIONAL_STATUSES,
  PROVIDER_STATUSES,
  SUPPORTED_INTEGRATION_VERSIONS,
  SYNC_LOG_KINDS,
  SYNC_LOG_RESULTS,
  type AppEntitlementsDoc,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type ChannelAllocationDoc,
  type DidAssignmentHistoryDoc,
  type DidHealthCheckDoc,
  type DidQuarantineRecordDoc,
  type DidReleaseJobDoc,
  type ExternalWorkstationDoc,
  type IntegrationStateDoc,
  type IntegrationSyncLogDoc,
} from './model';
import type { Actor, BzScope } from './ports';

/**
 * Owner admin API of the Bizenly integration (design D16, spec 4/5/30): the data layer behind
 * `/admin/v1/bizenly/:appId/...`. Controllers stay thin; every query here filters by the application id.
 * Workstation, DID lifecycle, channel, sync and operation changes go through the same services as the public namespace
 * (actor type `owner`). The owner sees the whole DID inventory, but never another application's resources through
 * an application-scoped route.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DOCS_BASIC_USER = 'bizenly-docs';
export const PACKAGE_ZIP_NAME = 'bizenly-integration-package.zip';
export const PROMPT_FILE_NAME = 'BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md';
const E164_RE = /^\+[1-9][0-9]{6,14}$/;
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

// ---------------------------------------------------------------------------- docs Basic-auth password hashing

/** `scrypt$<N>$<r>$<p>$<salt b64>$<hash b64>`. The public docs portal verifies the Basic-auth password with `verifyDocsPassword`. */
export function hashDocsPassword(password: string): string {
  const salt = randomBytes(16);
  const N = 16384;
  const hash = scryptSync(password, salt, 32, { N, r: 8, p: 1 });
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyDocsPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  try {
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4]!, 'base64');
    const want = Buffer.from(parts[5]!, 'base64');
    const got = scryptSync(password, salt, want.length, { N, r, p });
    return got.length === want.length && timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/** Non-blocking variant for the public portal: scrypt runs on the libuv pool, not on the event loop. */
export async function verifyDocsPasswordAsync(password: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  try {
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4]!, 'base64');
    const want = Buffer.from(parts[5]!, 'base64');
    const got = await new Promise<Buffer>((resolve, reject) => scrypt(password, salt, want.length, { N, r, p }, (e, k) => (e ? reject(e) : resolve(k))));
    return got.length === want.length && timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------- query schemas

const limitQ = z.coerce.number().int().min(1).max(200).default(50);
const offsetCursor = z.string().regex(/^o\d{1,7}$/, 'invalid cursor').optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const wsId = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);

export const OwnerDidQuery = z
  .object({
    scope: z.enum(['all', 'mine', 'available', 'offered']).default('all'),
    operator: z.string().regex(/^[a-z]{2,20}$/).optional(),
    region: z.string().trim().min(1).max(60).optional(),
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
    numberType: z.enum(NUMBER_TYPES).optional(),
    allocationStatus: z.enum(ALLOCATION_STATUSES).optional(),
    providerStatus: z.enum(PROVIDER_STATUSES).optional(),
    operationalStatus: z.enum(OPERATIONAL_STATUSES).optional(),
    health: z.enum(HEALTH_STATES).optional(),
    sharing: z.enum(DID_SHARING).optional(),
    workstationId: wsId.optional(),
    search: z.string().regex(/^\+?[0-9]{2,15}$/, 'digits, optionally with a leading +').optional(),
    sort: z.enum(['number', '-number', 'updated', '-updated']).default('number'),
    cursor: offsetCursor,
    limit: limitQ,
  })
  .strict();
export type OwnerDidQuery = z.infer<typeof OwnerDidQuery>;

export const AssignmentsQuery = z.object({ workstationId: wsId.optional(), search: z.string().regex(/^\+?[0-9]{2,15}$/).optional(), cursor: offsetCursor, limit: limitQ }).strict();
export const DidHistoryQuery = z.object({ number: z.string().regex(E164_RE).optional(), workstationId: wsId.optional(), cursor: offsetCursor, limit: limitQ }).strict();
export const InvalidDidQuery = z.object({ cursor: offsetCursor, limit: limitQ }).strict();
export const ReleasedDidQuery = z
  .object({ state: z.enum(['all', 'release_pending', 'quarantined', 'released', 'retired']).default('all'), cursor: offsetCursor, limit: limitQ })
  .strict();
export const VoiceAccountsQuery = z
  .object({ workstationId: wsId.optional(), state: z.enum(['pending_apply', 'active', 'disabled']).optional(), cursor: z.string().max(400).optional(), limit: limitQ })
  .strict();
export const UsageQuery = z
  .object({
    level: z.enum(['application', 'agency', 'workstation']).default('workstation'),
    granularity: z.enum(['daily', 'monthly']).default('daily'),
    from: day.optional(),
    to: day.optional(),
    period: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    agencyId: wsId.optional(),
    workstationId: wsId.optional(),
  })
  .strict();
export const SyncLogsQuery = z
  .object({ kind: z.enum(SYNC_LOG_KINDS).optional(), result: z.enum(SYNC_LOG_RESULTS).optional(), cursor: z.string().regex(/^\d{1,15}\.[0-9a-f-]{36}$/).optional(), limit: limitQ })
  .strict();
export const WebhookLogsQuery = z
  .object({
    endpointId: z.string().uuid().optional(),
    status: z.enum(['delivered', 'failed', 'blocked']).optional(),
    event: z.string().regex(/^[a-z0-9_.]{1,60}$/).optional(),
    cursor: z.string().regex(/^\d{1,15}\.[0-9a-zA-Z-]{1,64}$/).optional(),
    limit: limitQ,
  })
  .strict();
export const SipEndpointsQuery = z
  .object({ workstationId: wsId.optional(), state: z.enum(['pending_apply', 'active', 'disabled']).optional(), cursor: z.string().max(400).optional(), limit: limitQ })
  .strict();

// ---------------------------------------------------------------------------- body schemas of admin-only actions

export const AssignOwnerDidInput = z
  .object({ didId: z.string().uuid().optional(), number: z.string().regex(E164_RE).optional(), workstationId: wsId.nullable().optional(), note: z.string().trim().max(200).optional() })
  .strict()
  .refine((v) => (v.didId === undefined) !== (v.number === undefined), { message: 'give exactly one of didId and number', path: ['didId'] });
export const OwnerReleaseInput = z.object({ activeCalls: z.enum(['wait', 'terminate']).optional(), reason: z.string().trim().max(200).optional() }).strict();
export const ForceAvailableInput = z.object({ reason: z.string().trim().max(200).optional(), confirm: z.literal(true) }).strict();
export const RetireInput = z.object({ reason: z.string().trim().max(200).optional(), confirm: z.literal(true) }).strict();
export const VerifyWebhookInput = z.object({ webhookId: z.string().uuid().optional() }).strict();
export const ActivateInput = z.object({ acknowledgeIncomplete: z.boolean().optional() }).strict();
export const DocsAccessInput = z.object({ mode: z.enum(['public', 'basic']), regeneratePassword: z.boolean().optional() }).strict();

// ---------------------------------------------------------------------------- shared helpers

export function offsetOf(cursor: string | undefined): number {
  return cursor ? Number(cursor.slice(1)) : 0;
}
export function nextOffset(offset: number, limit: number, returned: number, total: number): string | null {
  return returned === limit && offset + returned < total ? `o${offset + returned}` : null;
}
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function csvCell(v: unknown, plain = false): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Spreadsheet formula injection: a cell that starts with a formula character is stored as text.
  if (!plain && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(header: string[], rows: unknown[][], plainColumns: ReadonlySet<number> = new Set()): string {
  const lines = [header.map((h) => csvCell(h, true)).join(',')];
  for (const r of rows) lines.push(r.map((c, i) => csvCell(c, plainColumns.has(i))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

export async function settle<T>(fn: () => Promise<T>): Promise<{ value: T | null; error: { code: string; message: string } | null }> {
  try {
    return { value: await fn(), error: null };
  } catch (err) {
    if (err instanceof ApiError) return { value: null, error: { code: err.code, message: err.message } };
    return { value: null, error: { code: 'internal_error', message: err instanceof Error ? err.message.slice(0, 200) : 'failed' } };
  }
}

// ---------------------------------------------------------------------------- views

export interface OwnerDidRow {
  id: string | null;
  number: string;
  label: string;
  enabled: boolean;
  operator: string | null;
  trunkId: string | null;
  trunkName: string | null;
  trunkEnabled: boolean | null;
  routeEndpointId: string | null;
  providerStatus: string;
  providerStatusSource: string | null;
  providerStatusAt: string | null;
  allocationStatus: string;
  operationalStatus: string;
  operationalStatusAt: string | null;
  /** The owner's maintenance flag (not the derived operational status). */
  ownerMaintenance: boolean;
  health: { state: string; failureClass: string | null; failureReason: string | null; since: string | null };
  country: string | null;
  region: string | null;
  numberType: string;
  capabilities: { inbound: boolean; outbound: boolean; callerId: boolean };
  sharing: string;
  maxConcurrent: number | null;
  monthlyCost: { amountMinor: number; currency: string } | null;
  offeredAppIds: string[];
  offeredToThisApplication: boolean;
  allocation: {
    applicationId: string;
    applicationName: string | null;
    thisApplication: boolean;
    tenantId: string | null;
    workstationId: string | null;
    agencyId: string | null;
    workstationName: string | null;
    allocatedAt: string;
    allocatedBy: string;
    note: string;
  } | null;
  reservationId: string | null;
  quarantineUntil: string | null;
  lastVerifiedAt: string | null;
  lastSuccessAt: string | null;
  channelPoolId: string | null;
  meta: Record<string, string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

interface TrunkLite {
  _id: string;
  name: string;
  operator: string;
  enabled: boolean;
  max_channels: number;
}
interface TenantLite {
  _id: string;
  name: string;
  external_ref: string;
  workstation_id?: string | null;
  agency_id: string | null;
}

const DEFAULT_HEALTH = { state: 'ok', failureClass: null, failureReason: null, since: null } as const;

export class BizenlyAdmin {
  constructor(private readonly ctx: AppContext) {}

  private get store(): Store {
    return this.ctx.store;
  }

  // ------------------------------------------------------------------ application / scope

  /** The application of the path: 404 unknown, 422 app_not_eligible when it is not a Bizenly application. */
  async app(appId: string): Promise<ApplicationDoc> {
    if (!UUID_RE.test(appId)) throw new ApiError(404, 'not_found', 'application not found');
    let app: ApplicationDoc;
    try {
      app = await this.ctx.apps.get(appId);
    } catch (err) {
      if (err instanceof AppError) throw new ApiError(404, 'not_found', 'application not found');
      throw err;
    }
    if (app.kind !== 'bizenly') throw new ApiError(422, 'app_not_eligible', 'the Bizenly integration routes are for applications of kind bizenly');
    return app;
  }

  private static readonly synced = new Map<string, number>();

  /**
   * `app()` plus a throttled (10 s) refresh of `external_workstations` from the owner's mapping, so a workstation that was
   * mapped but not yet read by the integration is addressable by every route (the service lists do the same lazily).
   */
  async prepare(appId: string, ownerId: string, meta: RequestMeta): Promise<ApplicationDoc> {
    const app = await this.app(appId);
    const t = Date.now();
    const last = BizenlyAdmin.synced.get(app._id);
    if (last === undefined || t - last > 10_000) {
      BizenlyAdmin.synced.set(app._id, t);
      await this.ctx.bz.workstations.syncFromMapping(app._id, { type: 'system', id: 'admin-api' }, meta).catch((err) => {
        BizenlyAdmin.synced.delete(app._id);
        if (!(err instanceof ApiError && err.status === 501)) throw err;
      });
    }
    void ownerId;
    return app;
  }

  scope(app: ApplicationDoc, ownerId: string, meta: RequestMeta): BzScope {
    return ownerScope(app._id, ownerId, meta);
  }

  actor(ownerId: string): Actor {
    return { type: 'owner', id: ownerId };
  }

  async audit(ownerId: string, meta: RequestMeta, action: string, appId: string, details: Record<string, unknown> = {}, targetType = 'application', targetId = appId): Promise<void> {
    await this.ctx.audit.append({ actorType: 'owner', actorId: ownerId, action, targetType, targetId, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details: { appId, ...details } });
  }

  /** Active API host from the domain activation, or null. */
  async apiHost(): Promise<string | null> {
    const row = await this.store.col<{ _id: string; value: { apiHost?: string | null } }>('server_settings').findOne({ _id: 'domains.active' } as never);
    const h = row?.value?.apiHost;
    return typeof h === 'string' && h ? h : null;
  }

  async urls() {
    const host = await this.apiHost();
    return {
      apiHost: host,
      apiBaseUrl: host ? `https://${host}/v1` : null,
      namespaceUrl: host ? `https://${host}/v1/integrations/bizenly` : null,
      tokenUrl: host ? `https://${host}/v1/auth/token` : null,
      docsUrl: host ? `https://${host}/docs/bizenly` : null,
      openApiUrl: host ? `https://${host}/v1/openapi.json` : null,
    };
  }

  // ------------------------------------------------------------------ overview + setup wizard

  async tenantIndex(appId: string): Promise<Map<string, TenantLite>> {
    const rows = await this.store.col<TenantLite>('tenants').find({ app_id: appId } as never, { limit: 6000 }).toArray();
    return new Map(rows.map((t) => [t._id, t]));
  }

  async counts(appId: string) {
    const [wsRows, agencies, voiceAccounts, creds, hooks, openOps, allocNumbers, ent] = await Promise.all([
      this.store.col<{ _id: string; n: number }>('external_workstations').aggregate<{ _id: string; n: number }>([{ $match: { app_id: appId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
      this.store.col('external_agencies').countDocuments({ app_id: appId, status: 'active' } as never),
      this.store.col('voice_accounts').countDocuments({ app_id: appId } as never),
      this.ctx.apps.credentials(appId),
      this.ctx.webhooks.list(appId),
      this.store.col('resource_operations').countDocuments({ app_id: appId, state: { $in: ['pending', 'running', 'waiting'] } } as never),
      this.appDidNumbers(appId),
      this.ctx.bz.entitlements.get(appId),
    ]);
    const ws: Record<string, number> = { total: 0, active: 0, suspended: 0, archived: 0, decommissioning: 0, decommissioned: 0 };
    for (const r of wsRows) {
      ws[r._id] = r.n;
      ws.total! += r.n;
    }
    const nums = allocNumbers;
    const [invalid, degraded, releasePending] = nums.length
      ? await Promise.all([
          this.store.col('did_numbers').countDocuments({ _id: { $in: nums }, 'health.state': 'invalid' } as never),
          this.store.col('did_numbers').countDocuments({ _id: { $in: nums }, 'health.state': 'degraded' } as never),
          this.store.col('did_numbers').countDocuments({ _id: { $in: nums }, allocation_status: 'release_pending' } as never),
        ])
      : [0, 0, 0];
    const released = await this.releasedNumbers(appId);
    return {
      workstations: { total: ws.total!, active: ws.active ?? 0, suspended: ws.suspended ?? 0, archived: ws.archived ?? 0, decommissioning: ws.decommissioning ?? 0, decommissioned: ws.decommissioned ?? 0 },
      agencies,
      voiceAccounts,
      dids: { assigned: nums.length, invalid, degraded, releasePending, releasedOrQuarantined: released.length },
      channels: { total: ent.channels_total, committed: ent.channels_committed },
      credentials: { active: creds.filter((c) => !c.revoked_at).length, revoked: creds.filter((c) => c.revoked_at).length },
      webhooks: { endpoints: hooks.length, enabled: hooks.filter((h) => h.enabled).length, failing: hooks.filter((h) => (h.consecutive_failures ?? 0) > 0).length },
      openOperations: openOps,
    };
  }

  async overview(app: ApplicationDoc, scope: BzScope) {
    const [urls, counts, entitlements, health, state, checks] = await Promise.all([
      this.urls(),
      this.counts(app._id),
      this.ctx.bz.entitlements.view(app._id),
      settle(() => this.ctx.bz.integration.health(scope)),
      this.ctx.bz.integration.bootstrapState(app._id),
      settle(() => this.ctx.bz.integration.activationChecks(app._id)),
    ]);
    const steps = await this.setupSteps(app, state, urls);
    return {
      application: {
        id: app._id,
        name: app.name,
        kind: app.kind,
        status: app.status,
        scopes: app.scopes,
        allowedCidrs: app.allowed_cidrs ?? [],
        tokenTtlSeconds: app.token_ttl_seconds ?? TOKEN_TTL_SECONDS,
        createdAt: app.created_at.toISOString(),
        lastTokenAt: iso(app.last_token_at ?? null),
      },
      urls,
      versions: { apiVersion: apiVersion(), integrationVersion: INTEGRATION_VERSION, supportedIntegrationVersions: [...SUPPORTED_INTEGRATION_VERSIONS] },
      setup: { completed: steps.filter((s) => s.state === 'done').length, total: steps.length, ready: steps.every((s) => s.state === 'done') },
      steps,
      health: health.value,
      healthError: health.error,
      activationChecks: checks.value,
      activationChecksError: checks.error,
      counts,
      entitlements,
    };
  }

  /** The 14 bootstrap steps of spec section 5. State is derived from stored evidence only, never assumed. */
  async setupSteps(app: ApplicationDoc, state: IntegrationStateDoc | null, urls: { apiHost: string | null; apiBaseUrl: string | null; docsUrl: string | null }) {
    const [creds, hooks] = await Promise.all([this.ctx.apps.credentials(app._id), this.ctx.webhooks.list(app._id)]);
    const activeCreds = creds.filter((c) => !c.revoked_at).length;
    const firstToken = state?.first_token_at ?? app.last_token_at ?? null;
    const step = (
      n: number,
      key: string,
      title: string,
      kind: 'owner' | 'external' | 'automatic',
      done: boolean,
      evidenceAt: Date | null | undefined,
      detail: string,
      opts: { blocked?: string | null; action?: string | null } = {},
    ) => ({
      n,
      key,
      title,
      kind,
      state: done ? ('done' as const) : opts.blocked ? ('blocked' as const) : ('pending' as const),
      evidenceAt: done ? iso(evidenceAt ?? null) : null,
      detail: done ? detail : (opts.blocked ?? detail),
      action: opts.action ?? null,
    });
    const hostBlock = urls.apiHost ? null : 'Activate the API host first (Domains and SSL) so the API base URL and documentation URL exist.';
    return [
      step(1, 'register_application', 'Register Bizenly as an authorized application', 'owner', true, app.created_at, 'The application exists.'),
      step(2, 'credentials', 'Generate secure application credentials', 'owner', activeCreds > 0, creds[0]?.created_at ?? null, `${activeCreds} active credential(s).`, { action: 'POST /admin/v1/applications/:id/credentials' }),
      step(3, 'docs_url', 'Bizenly-specific documentation URL', 'automatic', !!urls.docsUrl, null, urls.docsUrl ?? '', { blocked: hostBlock }),
      step(4, 'api_base_url', 'API base URL and supported capabilities', 'automatic', !!urls.apiBaseUrl, null, urls.apiBaseUrl ?? '', { blocked: hostBlock }),
      step(5, 'configure_bizenly', 'Configure the API base URL and credentials in Bizenly Admin App Settings', 'external', !!firstToken, firstToken, 'Bizenly authenticated with these credentials.', { action: 'Done in Bizenly. The controller can only see that Bizenly connected.' }),
      step(6, 'authenticate', 'Bizenly authenticates server-to-server', 'external', !!firstToken, firstToken, 'First access token issued.'),
      step(7, 'version_compat', 'Verify API version compatibility', 'external', !!state?.first_capabilities_at, state?.first_capabilities_at ?? null, 'Bizenly called the capabilities route.', { action: 'Bizenly calls GET /v1/integrations/bizenly/capabilities.' }),
      step(8, 'capabilities', 'Retrieve available service capabilities', 'external', !!state?.first_capabilities_at, state?.first_capabilities_at ?? null, 'Capabilities were retrieved.'),
      step(9, 'webhook_config', 'Generate the Bizenly webhook endpoint and signing configuration', 'owner', hooks.length > 0, hooks[0]?.created_at ?? null, `${hooks.length} webhook endpoint(s) registered.`, { action: 'POST /admin/v1/applications/:id/webhooks' }),
      step(10, 'webhook_registered', 'Register the webhook in the SIP Controller', 'owner', hooks.length > 0, hooks[0]?.created_at ?? null, 'A webhook endpoint is registered.'),
      step(11, 'verification_event', 'Send a signed webhook verification event', 'automatic', !!state?.webhook_verified_at, state?.webhook_verified_at ?? null, 'A signed test event was delivered.', { blocked: hooks.length ? null : 'Register a webhook endpoint first.', action: 'POST setup/verify-webhook' }),
      step(12, 'delivery_ack', 'Verify successful delivery and acknowledgment', 'automatic', !!state?.webhook_verified_at, state?.webhook_verified_at ?? null, 'Bizenly acknowledged the signed event with a 2xx answer.'),
      step(13, 'sync_resources', 'Synchronize available resources', 'external', !!state?.first_snapshot_at, state?.first_snapshot_at ?? null, 'Bizenly took its first snapshot.', { action: 'Bizenly calls GET sync/snapshot.' }),
      step(14, 'activate', 'Activate the integration', 'owner', app.status === 'active', state?.activated_at ?? null, 'The application is active.', { action: 'POST setup/activate' }),
    ];
  }

  async setup(app: ApplicationDoc) {
    const [urls, state] = await Promise.all([this.urls(), this.ctx.bz.integration.bootstrapState(app._id)]);
    const steps = await this.setupSteps(app, state, urls);
    const checks = await settle(() => this.ctx.bz.integration.activationChecks(app._id));
    return {
      applicationId: app._id,
      status: app.status,
      urls,
      steps,
      activationChecks: checks.value,
      activationChecksError: checks.error,
      template: {
        description: 'Values to enter in Bizenly Admin App Settings. The client secret is shown once when the credential is created and is never part of this response.',
        values: {
          apiBaseUrl: urls.apiBaseUrl,
          tokenUrl: urls.tokenUrl,
          namespaceUrl: urls.namespaceUrl,
          docsUrl: urls.docsUrl,
          integrationVersion: INTEGRATION_VERSION,
          clientId: '<CLIENT_ID>',
          clientSecret: '<CLIENT_SECRET>',
          webhookSigningSecret: '<WEBHOOK_SIGNING_SECRET>',
        },
      },
    };
  }

  async verifyWebhook(app: ApplicationDoc, ownerId: string, meta: RequestMeta, webhookId?: string) {
    const hooks = await this.ctx.webhooks.list(app._id);
    const target = webhookId ? hooks.find((h) => h._id === webhookId) : hooks.find((h) => h.enabled) ?? hooks[0];
    if (!target) throw new ApiError(webhookId ? 404 : 409, webhookId ? 'not_found' : 'invalid_state', webhookId ? 'webhook not found' : 'register a webhook endpoint first');
    const delivery = await this.ctx.webhooks.sendTest(app._id, target._id, ownerId, meta);
    const verified = delivery.status === 'delivered';
    if (verified) await this.ctx.bz.integration.recordEvidence(app._id, 'webhook_verified', { endpointId: target._id });
    const state = await this.ctx.bz.integration.bootstrapState(app._id);
    return {
      verified,
      webhookId: target._id,
      delivery: {
        id: delivery._id,
        event: delivery.event,
        eventId: delivery.event_id,
        status: delivery.status,
        httpStatus: delivery.http_status,
        error: delivery.error,
        durationMs: delivery.duration_ms,
        createdAt: delivery.created_at.toISOString(),
      },
      webhookVerifiedAt: iso(state?.webhook_verified_at ?? null),
      message: verified ? 'The receiver acknowledged the signed verification event.' : 'Delivery did not succeed. Nothing was recorded as verified; fix the receiver and send the event again.',
    };
  }

  async activate(app: ApplicationDoc, ownerId: string, meta: RequestMeta, acknowledgeIncomplete: boolean) {
    const checks = await this.ctx.bz.integration.activationChecks(app._id);
    const failing = checks.filter((c) => !c.ok);
    if (failing.length && !acknowledgeIncomplete) {
      throw new ApiError(409, 'activation_blocked', 'the integration is not ready to activate; fix the failed checks or acknowledge them', { checks });
    }
    await this.ctx.apps.setStatus(app._id, 'active', ownerId, meta).catch((err) => {
      if (err instanceof AppError) throw new ApiError(err.code === 'not_found' ? 404 : 409, err.code, err.message);
      throw err;
    });
    await this.ctx.bz.integration.recordEvidence(app._id, 'activated');
    if (failing.length) await this.audit(ownerId, meta, 'bizenly.activated_with_open_checks', app._id, { failing: failing.map((c) => c.code) });
    return { status: 'active' as const, checks };
  }

  async suspend(app: ApplicationDoc, ownerId: string, meta: RequestMeta) {
    await this.ctx.apps.setStatus(app._id, 'disabled', ownerId, meta).catch((err) => {
      if (err instanceof AppError) throw new ApiError(err.code === 'not_found' ? 404 : 409, err.code, err.message);
      throw err;
    });
    return { status: 'disabled' as const };
  }

  // ------------------------------------------------------------------ workstations (composite)

  async workstationDetail(app: ApplicationDoc, scope: BzScope, workstationId: string) {
    const workstation = await this.ctx.bz.workstations.get(scope, workstationId);
    const [resources, channels, voice, dids, ops] = await Promise.all([
      settle(() => this.ctx.bz.resources.workstation(scope, workstationId)),
      settle(() => this.ctx.bz.capacity.get(scope, workstationId)),
      workstation.tenantId ? this.ctx.tenancy.pageVoiceAccounts(app._id, { tenantId: workstation.tenantId, limit: 100 }) : Promise.resolve({ items: [], nextCursor: null }),
      workstation.tenantId ? this.store.col<DidAllocationDoc>('did_allocations').find({ app_id: app._id, tenant_id: workstation.tenantId } as never, { limit: 500 }).toArray() : Promise.resolve([] as DidAllocationDoc[]),
      this.store.col('resource_operations').find({ app_id: app._id, workstation_id: workstationId } as never, { sort: { created_at: -1 }, limit: 10 }).toArray(),
    ]);
    return {
      workstation,
      resources: resources.value,
      channels: channels.value,
      voiceAccounts: voice.items,
      dids: dids.map((d) => ({ number: d._id, allocatedAt: d.allocated_at.toISOString(), note: d.note })),
      operations: (ops as unknown as Parameters<AppContext['bz']['operations']['view']>[0][]).map((o) => this.ctx.bz.operations.view(o)),
      errors: { resources: resources.error, channels: channels.error },
    };
  }

  // ------------------------------------------------------------------ DID inventory

  private async trunkMap(): Promise<Map<string, TrunkLite>> {
    const rows = await this.store.col<TrunkLite>('sip_trunks').find({}, { limit: 2000 }).toArray();
    return new Map(rows.map((t) => [t._id, t]));
  }

  async appDidNumbers(appId: string): Promise<string[]> {
    const rows = await this.store.col<DidAllocationDoc>('did_allocations').find({ app_id: appId } as never, { projection: { _id: 1 }, limit: 50_000 }).toArray();
    return rows.map((r) => r._id);
  }

  /** Numbers this application released at some point (history rows that ended). */
  async releasedNumbers(appId: string): Promise<string[]> {
    const rows = await this.store.col<{ did: string }>('did_assignment_history').find({ app_id: appId, ended_at: { $ne: null } } as never, { projection: { did: 1 }, limit: 50_000 }).toArray();
    const quarantine = await this.store.col<{ did: string }>('did_quarantine_records').find({ app_id: appId } as never, { projection: { did: 1 }, limit: 50_000 }).toArray();
    return [...new Set([...rows.map((r) => r.did), ...quarantine.map((r) => r.did)])];
  }

  async didRows(appId: string, docs: BzDidDoc[]): Promise<OwnerDidRow[]> {
    if (!docs.length) return [];
    const numbers = docs.map((d) => d._id);
    const [trunks, allocs] = await Promise.all([this.trunkMap(), this.store.col<BzDidAllocationDoc>('did_allocations').find({ _id: { $in: numbers } } as never).toArray()]);
    const allocBy = new Map(allocs.map((a) => [a._id, a]));
    const appIds = [...new Set(allocs.map((a) => a.app_id))];
    const tenantIds = [...new Set(allocs.map((a) => a.tenant_id).filter((t): t is string => !!t))];
    const [apps, tenants] = await Promise.all([
      appIds.length ? this.store.col<{ _id: string; name: string }>('applications').find({ _id: { $in: appIds } } as never, { projection: { name: 1 } }).toArray() : Promise.resolve([]),
      tenantIds.length ? this.store.col<TenantLite>('tenants').find({ _id: { $in: tenantIds } } as never).toArray() : Promise.resolve([] as TenantLite[]),
    ]);
    const appName = new Map(apps.map((a) => [a._id, a.name]));
    const tenantBy = new Map(tenants.map((t) => [t._id, t]));
    return docs.map((d) => {
      const trunk = trunks.get(d.trunk_id) ?? null;
      const a = allocBy.get(d._id) ?? null;
      const t = a?.tenant_id ? tenantBy.get(a.tenant_id) ?? null : null;
      const h = d.health;
      return {
        id: d.did_id ?? null,
        number: d._id,
        label: d.label,
        enabled: d.enabled,
        operator: trunk?.operator ?? null,
        trunkId: d.trunk_id,
        trunkName: trunk?.name ?? null,
        trunkEnabled: trunk ? trunk.enabled : null,
        routeEndpointId: d.route_endpoint_id,
        providerStatus: d.provider_status ?? 'unknown',
        providerStatusSource: d.provider_status_source ?? null,
        providerStatusAt: iso(d.provider_status_at),
        allocationStatus: d.allocation_status ?? (a ? 'assigned' : 'available'),
        operationalStatus: d.operational_status ?? 'unknown',
        operationalStatusAt: iso(d.operational_status_at),
        ownerMaintenance: d.owner_maintenance === true,
        health: h ? { state: h.state, failureClass: h.failure_class ?? null, failureReason: h.failure_reason ?? null, since: iso(h.since) } : { ...DEFAULT_HEALTH },
        country: d.country ?? null,
        region: d.region ?? null,
        numberType: d.number_type ?? 'unknown',
        capabilities: { inbound: d.capabilities?.inbound ?? true, outbound: d.capabilities?.outbound ?? true, callerId: d.capabilities?.caller_id ?? true },
        sharing: d.sharing ?? 'dedicated',
        maxConcurrent: d.max_concurrent ?? null,
        monthlyCost: d.monthly_cost ? { amountMinor: d.monthly_cost.amount_minor, currency: d.monthly_cost.currency } : null,
        offeredAppIds: d.offered_app_ids ?? [],
        offeredToThisApplication: (d.offered_app_ids ?? []).includes(appId),
        allocation: a
          ? {
              applicationId: a.app_id,
              applicationName: appName.get(a.app_id) ?? null,
              thisApplication: a.app_id === appId,
              tenantId: a.tenant_id,
              workstationId: t ? (t.workstation_id ?? t.external_ref ?? null) : null,
              agencyId: t?.agency_id ?? null,
              workstationName: t?.name ?? null,
              allocatedAt: a.allocated_at.toISOString(),
              allocatedBy: a.allocated_by,
              note: a.note ?? '',
            }
          : null,
        reservationId: d.reservation_id ?? null,
        quarantineUntil: iso(d.quarantine_until),
        lastVerifiedAt: iso(d.last_verified_at),
        lastSuccessAt: iso(d.last_success_at),
        channelPoolId: d.channel_pool_id ?? null,
        meta: d.meta ?? {},
        version: d.version ?? 1,
        createdAt: d.created_at.toISOString(),
        updatedAt: d.updated_at.toISOString(),
      };
    });
  }

  private async didFilter(appId: string, q: Pick<OwnerDidQuery, 'scope' | 'operator' | 'region' | 'country' | 'numberType' | 'allocationStatus' | 'providerStatus' | 'operationalStatus' | 'health' | 'sharing' | 'workstationId' | 'search'>): Promise<Record<string, unknown> | null> {
    const and: Record<string, unknown>[] = [];
    if (q.scope === 'mine') and.push({ _id: { $in: await this.appDidNumbers(appId) } });
    if (q.scope === 'available') and.push({ allocation_status: 'available', enabled: true });
    if (q.scope === 'offered') and.push({ offered_app_ids: appId });
    if (q.operator) {
      const ids = (await this.store.col<TrunkLite>('sip_trunks').find({ operator: q.operator } as never, { projection: { _id: 1 } }).toArray()).map((t) => t._id);
      and.push({ trunk_id: { $in: ids } });
    }
    if (q.region) and.push({ region: q.region });
    if (q.country) and.push({ country: q.country });
    if (q.numberType) and.push({ number_type: q.numberType });
    if (q.allocationStatus) and.push({ allocation_status: q.allocationStatus });
    if (q.providerStatus) and.push({ provider_status: q.providerStatus });
    if (q.operationalStatus) and.push({ operational_status: q.operationalStatus });
    if (q.health) and.push(q.health === 'ok' ? { 'health.state': { $ne: 'invalid' }, $nor: [{ 'health.state': 'degraded' }] } : { 'health.state': q.health });
    if (q.sharing) and.push(q.sharing === 'dedicated' ? { sharing: { $ne: 'shared' } } : { sharing: 'shared' });
    if (q.workstationId) {
      const ws = await this.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: appId, workstation_id: q.workstationId } as never);
      if (!ws?.tenant_id) return null;
      const rows = await this.store.col<DidAllocationDoc>('did_allocations').find({ app_id: appId, tenant_id: ws.tenant_id } as never, { projection: { _id: 1 }, limit: 50_000 }).toArray();
      and.push({ _id: { $in: rows.map((r) => r._id) } });
    }
    if (q.search) and.push({ _id: { $regex: escapeRegex(q.search.replace(/^\+/, '')) } });
    return and.length ? { $and: and } : {};
  }

  private didSort(sort: OwnerDidQuery['sort']): Record<string, 1 | -1> {
    switch (sort) {
      case '-number':
        return { _id: -1 };
      case 'updated':
        return { updated_at: 1, _id: 1 };
      case '-updated':
        return { updated_at: -1, _id: -1 };
      default:
        return { _id: 1 };
    }
  }

  async inventory(appId: string, q: OwnerDidQuery) {
    const filter = await this.didFilter(appId, q);
    if (!filter) return { items: [] as OwnerDidRow[], total: 0, nextCursor: null as string | null };
    const offset = offsetOf(q.cursor);
    const col = this.store.col<BzDidDoc>('did_numbers');
    const [docs, total] = await Promise.all([col.find(filter as never, { sort: this.didSort(q.sort), skip: offset, limit: q.limit }).toArray(), col.countDocuments(filter as never)]);
    const items = await this.didRows(appId, docs as BzDidDoc[]);
    return { items, total, nextCursor: nextOffset(offset, q.limit, items.length, total) };
  }

  async inventoryCsv(appId: string, q: OwnerDidQuery): Promise<{ csv: string; rows: number }> {
    const filter = await this.didFilter(appId, q);
    const docs = filter ? await this.store.col<BzDidDoc>('did_numbers').find(filter as never, { sort: this.didSort(q.sort), limit: 20_000 }).toArray() : [];
    const rows: OwnerDidRow[] = [];
    for (let i = 0; i < docs.length; i += 500) rows.push(...(await this.didRows(appId, docs.slice(i, i + 500) as BzDidDoc[])));
    const header = ['number', 'did_id', 'label', 'operator', 'trunk', 'country', 'region', 'number_type', 'provider_status', 'allocation_status', 'operational_status', 'health', 'failure_class', 'sharing', 'max_concurrent', 'monthly_cost_minor', 'currency', 'application', 'workstation', 'agency', 'allocated_at', 'quarantine_until', 'enabled', 'version', 'updated_at'];
    const out = rows.map((r) => [
      r.number,
      r.id,
      r.label,
      r.operator,
      r.trunkName,
      r.country,
      r.region,
      r.numberType,
      r.providerStatus,
      r.allocationStatus,
      r.operationalStatus,
      r.health.state,
      r.health.failureClass,
      r.sharing,
      r.maxConcurrent,
      r.monthlyCost?.amountMinor ?? null,
      r.monthlyCost?.currency ?? null,
      r.allocation?.applicationName ?? null,
      r.allocation?.workstationId ?? null,
      r.allocation?.agencyId ?? null,
      r.allocation?.allocatedAt ?? null,
      r.quarantineUntil,
      r.enabled,
      r.version,
      r.updatedAt,
    ]);
    return { csv: toCsv(header, out, new Set([0, 1])), rows: out.length };
  }

  async inventorySummary(appId: string) {
    const group = async (field: string, fallback: string) => {
      const rows = await this.store.col('did_numbers').aggregate<{ _id: string | null; n: number }>([{ $group: { _id: `$${field}`, n: { $sum: 1 } } }]).toArray();
      const out: Record<string, number> = {};
      for (const r of rows) out[r._id ?? fallback] = (out[r._id ?? fallback] ?? 0) + r.n;
      return out;
    };
    const [total, byAllocationStatus, byProviderStatus, byOperationalStatus, byHealth, mine, offered] = await Promise.all([
      this.store.col('did_numbers').countDocuments({}),
      group('allocation_status', 'unknown'),
      group('provider_status', 'unknown'),
      group('operational_status', 'unknown'),
      group('health.state', 'ok'),
      this.store.col('did_allocations').countDocuments({ app_id: appId } as never),
      this.store.col('did_numbers').countDocuments({ offered_app_ids: appId } as never),
    ]);
    return { total, byAllocationStatus, byProviderStatus, byOperationalStatus, byHealth, thisApplication: { assigned: mine, offered } };
  }

  /** A DID by its internal id (uuid) or its number (E.164, with or without the leading +). */
  async didByRef(ref: string): Promise<BzDidDoc> {
    let doc: BzDidDoc | null = null;
    if (UUID_RE.test(ref)) doc = (await this.store.col<BzDidDoc>('did_numbers').findOne({ did_id: ref.toLowerCase() } as never)) as BzDidDoc | null;
    else if (/^\+?[1-9][0-9]{6,14}$/.test(ref)) doc = (await this.store.col<BzDidDoc>('did_numbers').findOne({ _id: ref.startsWith('+') ? ref : `+${ref}` } as never)) as BzDidDoc | null;
    if (!doc) throw new ApiError(404, 'not_found', 'DID not found');
    return doc;
  }

  /** A DID that is allocated to this application, or one it may act on as the owner (unallocated). Another application's DID is 404. */
  async didForApp(appId: string, ref: string): Promise<BzDidDoc> {
    const doc = await this.didByRef(ref);
    const a = await this.store.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: doc._id } as never);
    if (a && a.app_id !== appId) throw new ApiError(404, 'not_found', 'DID not found');
    return doc;
  }

  async didDetail(appId: string, ref: string) {
    const doc = await this.didForApp(appId, ref);
    const [row] = await this.didRows(appId, [doc]);
    const [history, checks, jobs, quarantine] = await Promise.all([
      this.store.col<DidAssignmentHistoryDoc>('did_assignment_history').find({ did: doc._id } as never, { sort: { started_at: -1 }, limit: 50 }).toArray(),
      this.store.col<DidHealthCheckDoc>('did_health_checks').find({ did: doc._id } as never, { sort: { at: -1 }, limit: 10 }).toArray(),
      this.store.col<DidReleaseJobDoc>('did_release_jobs').find({ did: doc._id, app_id: appId } as never, { sort: { created_at: -1 }, limit: 10 }).toArray(),
      this.store.col<DidQuarantineRecordDoc>('did_quarantine_records').find({ did: doc._id } as never, { sort: { started_at: -1 }, limit: 10 }).toArray(),
    ]);
    const names = await this.appNames([...new Set(history.map((h) => h.app_id))]);
    return {
      did: row!,
      history: history.map((h) => this.historyRow(h, names)),
      healthChecks: checks.map((c) => ({ id: c._id, at: c.at.toISOString(), source: c.source, health: { state: c.result.state, failureClass: c.result.failure_class ?? null, failureReason: c.result.failure_reason ?? null }, operationalStatus: c.operational_status, checks: c.checks })),
      releaseJobs: jobs.map((j) => this.jobView(j)),
      quarantine: quarantine.map((q) => ({ id: q._id, applicationId: q.app_id, startedAt: q.started_at.toISOString(), until: q.until.toISOString(), endedAt: iso(q.ended_at), outcome: q.outcome, reason: q.reason })),
    };
  }

  async appNames(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.store.col<{ _id: string; name: string }>('applications').find({ _id: { $in: ids } } as never, { projection: { name: 1 } }).toArray();
    return new Map(rows.map((r) => [r._id, r.name]));
  }

  historyRow(h: DidAssignmentHistoryDoc, names: Map<string, string> = new Map()) {
    return {
      id: h._id,
      number: h.did,
      didId: h.did_id,
      applicationId: h.app_id,
      applicationName: names.get(h.app_id) ?? null,
      tenantId: h.tenant_id,
      workstationId: h.workstation_id,
      agencyId: h.agency_id,
      startedAt: h.started_at.toISOString(),
      startedBy: h.started_by,
      endedAt: iso(h.ended_at),
      endedBy: h.ended_by,
      endReason: h.end_reason,
      releaseJobId: h.release_job_id,
      replaces: h.replaces,
      replacedBy: h.replaced_by,
      billingReconciledAt: iso(h.billing_reconciled_at),
      source: h.source,
    };
  }

  jobView(j: DidReleaseJobDoc) {
    return {
      id: j._id,
      number: j.did,
      didId: j.did_id,
      workstationId: j.workstation_id,
      state: j.state,
      reason: j.reason,
      activeCalls: j.active_calls,
      operationId: j.operation_id,
      stepsDone: j.steps_done,
      waitDeadline: iso(j.wait_deadline),
      quarantineUntil: iso(j.quarantine_until),
      error: j.error,
      attempts: j.attempts,
      createdAt: j.created_at.toISOString(),
      updatedAt: j.updated_at.toISOString(),
    };
  }

  async assignments(appId: string, q: z.infer<typeof AssignmentsQuery>) {
    const filter: Record<string, unknown> = { app_id: appId };
    if (q.workstationId) {
      const ws = await this.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: appId, workstation_id: q.workstationId } as never);
      filter.tenant_id = ws?.tenant_id ?? '__none__';
    }
    if (q.search) filter._id = { $regex: escapeRegex(q.search.replace(/^\+/, '')) };
    const offset = offsetOf(q.cursor);
    const col = this.store.col<BzDidAllocationDoc>('did_allocations');
    const [allocs, total] = await Promise.all([col.find(filter as never, { sort: { allocated_at: -1, _id: 1 }, skip: offset, limit: q.limit }).toArray(), col.countDocuments(filter as never)]);
    const docs = allocs.length ? ((await this.store.col<BzDidDoc>('did_numbers').find({ _id: { $in: allocs.map((a) => a._id) } } as never).toArray()) as BzDidDoc[]) : [];
    const rows = await this.didRows(appId, docs);
    const byNum = new Map(rows.map((r) => [r.number, r]));
    const items = allocs.map((a) => {
      const r = byNum.get(a._id);
      return {
        number: a._id,
        didId: r?.id ?? null,
        label: r?.label ?? '',
        operator: r?.operator ?? null,
        tenantId: a.tenant_id,
        workstationId: r?.allocation?.workstationId ?? null,
        workstationName: r?.allocation?.workstationName ?? null,
        agencyId: r?.allocation?.agencyId ?? null,
        allocatedAt: a.allocated_at.toISOString(),
        allocatedBy: a.allocated_by,
        note: a.note ?? '',
        allocationStatus: r?.allocationStatus ?? 'assigned',
        providerStatus: r?.providerStatus ?? 'unknown',
        health: r?.health ?? { ...DEFAULT_HEALTH },
        operationalStatus: r?.operationalStatus ?? 'unknown',
        version: r?.version ?? 1,
      };
    });
    return { items, total, nextCursor: nextOffset(offset, q.limit, items.length, total) };
  }

  async history(appId: string, q: z.infer<typeof DidHistoryQuery>) {
    const filter: Record<string, unknown> = { app_id: appId };
    if (q.number) filter.did = q.number;
    if (q.workstationId) filter.workstation_id = q.workstationId;
    const offset = offsetOf(q.cursor);
    const col = this.store.col<DidAssignmentHistoryDoc>('did_assignment_history');
    const [rows, total] = await Promise.all([col.find(filter as never, { sort: { started_at: -1, _id: -1 }, skip: offset, limit: q.limit }).toArray(), col.countDocuments(filter as never)]);
    const names = await this.appNames([appId]);
    const items = rows.map((h) => this.historyRow(h, names));
    return { items, total, nextCursor: nextOffset(offset, q.limit, items.length, total) };
  }

  /** DIDs of this application whose health or provider status is not good, with the workstations they affect. */
  async invalidDids(appId: string, q: z.infer<typeof InvalidDidQuery>) {
    const nums = await this.appDidNumbers(appId);
    const filter = { _id: { $in: nums }, $or: [{ 'health.state': { $in: ['invalid', 'degraded'] } }, { provider_status: { $in: ['suspended', 'invalid', 'disconnected'] } }, { operational_status: 'unreachable' }] };
    const offset = offsetOf(q.cursor);
    const col = this.store.col<BzDidDoc>('did_numbers');
    const [docs, total] = await Promise.all([col.find(filter as never, { sort: { updated_at: -1, _id: 1 }, skip: offset, limit: q.limit }).toArray(), nums.length ? col.countDocuments(filter as never) : Promise.resolve(0)]);
    const rows = await this.didRows(appId, nums.length ? (docs as BzDidDoc[]) : []);
    const wsRows = await this.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: appId } as never, { limit: 6000 }).toArray();
    const items = rows.map((r) => {
      const affected = new Map<string, { workstationId: string; agencyId: string | null; tenantId: string | null; displayName: string | null; status: string; reason: 'assigned' | 'default_incoming' | 'default_outgoing' }>();
      const add = (ws: ExternalWorkstationDoc, reason: 'assigned' | 'default_incoming' | 'default_outgoing') => {
        if (!affected.has(`${ws.workstation_id}:${reason}`)) affected.set(`${ws.workstation_id}:${reason}`, { workstationId: ws.workstation_id, agencyId: ws.agency_id, tenantId: ws.tenant_id, displayName: ws.display_name, status: ws.status, reason });
      };
      for (const ws of wsRows) {
        if (r.allocation?.tenantId && ws.tenant_id === r.allocation.tenantId) add(ws, 'assigned');
        if (r.id && ws.default_incoming_did_id === r.id) add(ws, 'default_incoming');
        if (r.id && ws.default_outgoing_did_id === r.id) add(ws, 'default_outgoing');
      }
      return { ...r, affectedWorkstations: [...affected.values()] };
    });
    return { items, total, nextCursor: nextOffset(offset, q.limit, items.length, total) };
  }

  async releasedDids(appId: string, q: z.infer<typeof ReleasedDidQuery>) {
    const nums = await this.releasedNumbers(appId);
    const states = q.state === 'all' ? ['release_pending', 'quarantined', 'released', 'retired'] : [q.state];
    const filter = { _id: { $in: nums }, allocation_status: { $in: states } };
    const offset = offsetOf(q.cursor);
    const col = this.store.col<BzDidDoc>('did_numbers');
    const [docs, total] = await Promise.all([col.find(filter as never, { sort: { updated_at: -1, _id: 1 }, skip: offset, limit: q.limit }).toArray(), nums.length ? col.countDocuments(filter as never) : Promise.resolve(0)]);
    const rows = await this.didRows(appId, nums.length ? (docs as BzDidDoc[]) : []);
    const numbers = rows.map((r) => r.number);
    const [quarantine, jobs, hist] = numbers.length
      ? await Promise.all([
          this.store.col<DidQuarantineRecordDoc>('did_quarantine_records').find({ did: { $in: numbers }, app_id: appId } as never, { sort: { started_at: -1 } }).toArray(),
          this.store.col<DidReleaseJobDoc>('did_release_jobs').find({ did: { $in: numbers }, app_id: appId } as never, { sort: { created_at: -1 } }).toArray(),
          this.store.col<DidAssignmentHistoryDoc>('did_assignment_history').find({ did: { $in: numbers }, app_id: appId, ended_at: { $ne: null } } as never, { sort: { ended_at: -1 } }).toArray(),
        ])
      : [[], [], []];
    const items = rows.map((r) => {
      const qr = quarantine.find((x) => x.did === r.number);
      const job = jobs.find((x) => x.did === r.number);
      const h = hist.find((x) => x.did === r.number);
      return {
        ...r,
        quarantine: qr ? { until: qr.until.toISOString(), startedAt: qr.started_at.toISOString(), endedAt: iso(qr.ended_at), outcome: qr.outcome, reason: qr.reason } : null,
        releaseJob: job ? this.jobView(job) : null,
        lastAssignment: h ? { workstationId: h.workstation_id, agencyId: h.agency_id, startedAt: h.started_at.toISOString(), endedAt: iso(h.ended_at), endReason: h.end_reason } : null,
      };
    });
    return { items, total, nextCursor: nextOffset(offset, q.limit, items.length, total) };
  }

  /**
   * Owner force-available / retire of a released or quarantined DID (allocation_status moves; D8 steps 14-15 and `retire`).
   * Conditional update inside one transaction with the change-feed entry for the application that last held the number.
   */
  async moveAllocation(appId: string, ref: string, to: 'available' | 'retired', ownerId: string, meta: RequestMeta, reason: string | undefined) {
    const doc = await this.didForApp(appId, ref);
    const from = doc.allocation_status ?? 'available';
    const allowedFrom = to === 'available' ? ['quarantined', 'released', 'retired'] : ['available', 'quarantined', 'released'];
    if (!allowedFrom.includes(from)) {
      throw new ApiError(409, to === 'available' ? 'did_not_available' : 'did_busy', `the DID is ${from}; ${to === 'available' ? 'only quarantined, released or retired numbers can be forced available' : 'release it first, only available, quarantined or released numbers can be retired'}`);
    }
    const now = this.ctx.now();
    const version = (doc.version ?? 1) + 1;
    const next: BzDidDoc = {
      ...doc,
      allocation_status: to,
      quarantine_until: null,
      reservation_id: null,
      version,
      updated_at: now,
      ...(to === 'retired' ? { provider_status: 'disconnected' as const, provider_status_source: 'owner' as const, provider_status_at: now } : {}),
    };
    const view = (await this.ctx.bz.didInventory.view(next, { appId })) as unknown as Record<string, unknown>;
    const set: Record<string, unknown> = { allocation_status: to, quarantine_until: null, reservation_id: null, version, updated_at: now };
    if (to === 'retired') Object.assign(set, { provider_status: 'disconnected', provider_status_source: 'owner', provider_status_at: now });
    await this.store.transaction(async (tx) => {
      const res = await this.store
        .col('did_numbers')
        .updateOne({ _id: doc._id, allocation_status: { $in: allowedFrom }, ...(doc.version !== undefined ? { version: doc.version } : {}) } as never, { $set: set } as never, { session: tx });
      if (res.matchedCount !== 1) throw new ApiError(409, 'version_conflict', 'the DID changed meanwhile; reload and try again');
      await this.store
        .col('did_quarantine_records')
        .updateMany({ did: doc._id, ended_at: null } as never, { $set: { ended_at: now, outcome: to === 'available' ? 'available' : 'retired', reason: reason ?? (to === 'available' ? 'forced available by the owner' : 'retired by the owner') } } as never, { session: tx });
      await this.ctx.bz.emitter.emit(tx, {
        appId,
        tenantId: null,
        workstationId: null,
        resource: { type: 'did', id: doc.did_id ?? doc._id, version },
        op: 'upsert',
        view,
        event: to === 'available' ? { type: 'did.available', data: { didId: doc.did_id ?? null, number: doc._id }, dedupeKey: `did.available:${doc._id}:${version}` } : { type: 'did.updated', data: { didId: doc.did_id ?? null, number: doc._id, allocationStatus: 'retired' }, dedupeKey: `did.updated:${doc._id}:${version}` },
      });
      await this.ctx.audit.append(
        { actorType: 'owner', actorId: ownerId, action: to === 'available' ? 'bizenly.did.forced_available' : 'bizenly.did.retired', targetType: 'did', targetId: doc._id, result: 'success', ip: meta.ip ?? null, requestId: meta.requestId ?? null, details: { appId, from, to, reason: reason ?? null, version } },
        tx,
      );
    });
    this.ctx.bz.emitter.nudge(appId);
    this.ctx.voice.didRoutes.invalidate();
    const updated = await this.didByRef(doc._id);
    const [row] = await this.didRows(appId, [updated]);
    return row!;
  }

  async assignOwner(app: ApplicationDoc, input: z.infer<typeof AssignOwnerDidInput>, ownerId: string, meta: RequestMeta) {
    const doc = await this.didByRef(input.didId ?? input.number!);
    let tenantId: string | null = null;
    if (input.workstationId) {
      const ws = await this.ctx.bz.access.workstationInScope(this.scope(app, ownerId, meta), input.workstationId);
      if (ws.status !== 'active') throw new ApiError(409, 'workstation_not_active', `the workstation is ${ws.status}`);
      if (!ws.tenant_id) throw new ApiError(409, 'workstation_not_active', 'the workstation has no tenant yet');
      tenantId = ws.tenant_id;
    }
    await this.ctx.bz.didLifecycle.ownerAssign(app._id, doc._id, { tenantId, ...(input.note ? { note: input.note } : {}) }, this.actor(ownerId), meta);
    const updated = await this.didByRef(doc._id);
    const [row] = await this.didRows(app._id, [updated]);
    return row!;
  }

  // ------------------------------------------------------------------ channels

  allocationView(a: ChannelAllocationDoc) {
    return {
      workstationId: a.workstation_id,
      tenantId: a.tenant_id,
      agencyId: a.agency_id,
      mode: a.mode,
      channels: a.channels,
      burst: a.burst,
      inboundMax: a.inbound_max,
      outboundMax: a.outbound_max,
      cps: a.cps,
      maxCallDurationSec: a.max_call_duration_sec,
      dailyMinutes: a.daily_minutes,
      monthlyMinutes: a.monthly_minutes,
      aiSessions: a.ai_sessions,
      translationSessions: a.translation_sessions,
      conferenceLegs: a.conference_legs,
      aiBudgetMinor: a.ai_budget_minor,
      inUse: a.in_use,
      inUseInbound: a.in_use_inbound,
      inUseOutbound: a.in_use_outbound,
      aiInUse: a.ai_in_use ?? 0,
      translationInUse: a.translation_in_use ?? 0,
      version: a.version,
      updatedAt: a.updated_at.toISOString(),
    };
  }

  async trunkCapacity(appId: string) {
    const [trunks, ents] = await Promise.all([this.store.col<TrunkLite>('sip_trunks').find({}, { sort: { name: 1 }, limit: 2000 }).toArray(), this.store.col<AppEntitlementsDoc>('app_entitlements').find({}).toArray()]);
    const real = trunks.filter((t) => t.operator !== 'meta');
    const trunkChannels = real.filter((t) => t.enabled).reduce((s, t) => s + t.max_channels, 0);
    const all = ents.reduce((s, e) => s + (e.channels_total ?? 0), 0);
    const mine = ents.find((e) => e._id === appId);
    const over = all > trunkChannels;
    return {
      enabledTrunks: real.filter((t) => t.enabled).length,
      trunkChannels,
      allApplicationsChannelsTotal: all,
      thisApplicationChannelsTotal: mine?.channels_total ?? 0,
      thisApplicationChannelsCommitted: mine?.channels_committed ?? 0,
      headroom: trunkChannels - all,
      overcommitted: over,
      warning: over
        ? `Channels granted to all applications (${all}) exceed the capacity of the enabled operator trunks (${trunkChannels}). Live calls are still limited by the trunk limits, so some calls would be refused at peak.`
        : null,
      trunks: real.map((t) => ({ id: t._id, name: t.name, operator: t.operator, enabled: t.enabled, maxChannels: t.max_channels })),
    };
  }

  async channelsOverview(app: ApplicationDoc, scope: BzScope) {
    const [ent, usage, allocs, trunkCapacity, tenants, wsRows] = await Promise.all([
      this.ctx.bz.entitlements.view(app._id),
      settle(() => this.ctx.bz.capacity.usage(scope)),
      this.store.col<ChannelAllocationDoc>('channel_allocations').find({ app_id: app._id } as never, { sort: { updated_at: -1 }, limit: 6000 }).toArray(),
      this.trunkCapacity(app._id),
      this.tenantIndex(app._id),
      this.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: app._id } as never, { projection: { workstation_id: 1, display_name: 1, status: 1, tenant_id: 1 }, limit: 6000 }).toArray(),
    ]);
    const wsBy = new Map(wsRows.map((w) => [w.tenant_id ?? '', w]));
    void tenants;
    const committed = allocs.reduce((s, a) => s + a.channels, 0);
    return {
      applicationId: app._id,
      entitlements: { channelsTotal: ent.channelsTotal, channelsCommitted: ent.channelsCommitted, channelSelfService: ent.channelSelfService, aiSessionsTotal: ent.aiSessionsTotal, translationSessionsTotal: ent.translationSessionsTotal, conferenceLegsTotal: ent.conferenceLegsTotal },
      usage: usage.value,
      usageError: usage.error,
      allocations: allocs.map((a) => ({ ...this.allocationView(a), displayName: wsBy.get(a.tenant_id)?.display_name ?? null, workstationStatus: wsBy.get(a.tenant_id)?.status ?? null })),
      allocatedSum: committed,
      driftWarning: committed !== ent.channelsCommitted ? `Dedicated channels of the allocations (${committed}) differ from the committed counter (${ent.channelsCommitted}); run a reconcile on the Synchronization page.` : null,
      trunkCapacity,
    };
  }

  // ------------------------------------------------------------------ SIP endpoints, WhatsApp, live calls

  async sipEndpoints(app: ApplicationDoc, q: z.infer<typeof SipEndpointsQuery>) {
    const page = await this.ctx.tenancy.pageVoiceAccounts(app._id, { limit: q.limit, ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.workstationId ? { workstationId: q.workstationId } : {}), ...(q.state ? { state: q.state } : {}) });
    const live = await this.ctx.sip.liveStatus(2500);
    const byUser = new Map(live.endpoints.map((e) => [e.resource, e]));
    const conn = await this.ctx.tenancy.connectionDetails(false).catch(() => null);
    const items = page.items.map((v) => {
      const e = byUser.get(v.sip.username);
      return {
        ...v,
        registered: live.reachable ? (e ? e.state !== 'unavailable' && e.state !== 'offline' && e.state !== 'unknown' : false) : null,
        liveState: live.reachable ? (e?.state ?? 'not_loaded') : null,
        activeChannels: e?.channelCount ?? 0,
      };
    });
    return { items, nextCursor: page.nextCursor, registrationAvailable: live.reachable, registrationError: live.reachable ? null : (live.error ?? 'runtime unreachable'), connection: conn };
  }

  async whatsappAccounts(app: ApplicationDoc) {
    const [conns, tenants, wsRows] = await Promise.all([
      this.ctx.meta.connections.listForApp(app._id),
      this.tenantIndex(app._id),
      this.store.col<ExternalWorkstationDoc>('external_workstations').find({ app_id: app._id } as never, { projection: { workstation_id: 1, status: 1, tenant_id: 1, display_name: 1 }, limit: 6000 }).toArray(),
    ]);
    const wsByTenant = new Map(wsRows.map((w) => [w.tenant_id ?? '', w]));
    return {
      note: 'Official WhatsApp Business Calling (Meta Cloud API) connections only. Sessions linked by QR code cannot make or receive calls and are not listed here.',
      items: conns.map((c) => {
        const t = c.tenant_id ? tenants.get(c.tenant_id) : null;
        const ws = c.tenant_id ? wsByTenant.get(c.tenant_id) : null;
        return {
          id: c._id,
          label: c.label,
          workstationId: t ? (t.workstation_id ?? t.external_ref) : null,
          workstationName: ws?.display_name ?? null,
          workstationStatus: ws?.status ?? null,
          tenantId: c.tenant_id,
          phoneNumberId: c.phone_number_id,
          wabaId: c.waba_id,
          businessNumber: c.business_number,
          state: c.state,
          blockers: c.blockers,
          callingDirection: c.calling_direction,
          outboundEnabled: c.outbound_enabled,
          routingActive: c.state !== 'disabled' && (ws ? ws.status === 'active' : true),
          requestedBy: c.requested_by,
          evidence: { webhookVerifiedAt: iso(c.evidence.webhook_verified_at), lastInboundAnsweredAt: iso(c.evidence.last_inbound_answered_at), lastOutboundAnsweredAt: iso(c.evidence.last_outbound_answered_at) },
          version: c.version,
          createdAt: c.created_at.toISOString(),
          updatedAt: c.updated_at.toISOString(),
        };
      }),
    };
  }

  async liveCalls(app: ApplicationDoc) {
    const active = await this.ctx.calls.active();
    const tenants = await this.tenantIndex(app._id);
    const items = active.sessions
      .filter((s) => s.applicationId === app._id)
      .map((s) => {
        const t = s.tenantId ? tenants.get(s.tenantId) : null;
        return { ...s, workstationId: t ? (t.workstation_id ?? t.external_ref) : null, agencyId: t?.agency_id ?? null };
      });
    return { items, runtime: active.runtime, controlNote: 'Use the call control routes of the owner Calls page (POST /admin/v1/calls/:id/hangup, hold, mute, transfer) with the call id.' };
  }

  // ------------------------------------------------------------------ usage and billing

  async usageAndBilling(app: ApplicationDoc, q: z.infer<typeof UsageQuery>) {
    const now = this.ctx.now();
    const to = q.to ?? now.toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.parse(to) - 29 * 86_400_000).toISOString().slice(0, 10);
    if (from > to) throw new ApiError(422, 'validation_failed', 'from must not be after to');
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) throw new ApiError(422, 'validation_failed', 'at most 400 days per request');
    const period = q.period ?? to.slice(0, 7);
    await this.ctx.usage.flush();
    const tenants = await this.tenantIndex(app._id);
    const fmt = q.granularity === 'monthly' ? '%Y-%m' : '%Y-%m-%d';
    const agg = await this.store
      .col('call_sessions')
      .aggregate<{ _id: { t: string | null; b: string }; calls: number; inbound: number; outbound: number; internal: number; answered: number; talk: number }>([
        { $match: { app_id: app._id, created_at: { $gte: new Date(`${from}T00:00:00.000Z`), $lt: new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000) } } },
        {
          $group: {
            _id: { t: '$tenant_id', b: { $dateToString: { format: fmt, date: '$created_at', timezone: 'UTC' } } },
            calls: { $sum: 1 },
            inbound: { $sum: { $cond: [{ $eq: ['$direction', 'inbound'] }, 1, 0] } },
            outbound: { $sum: { $cond: [{ $eq: ['$direction', 'outbound'] }, 1, 0] } },
            internal: { $sum: { $cond: [{ $eq: ['$direction', 'internal'] }, 1, 0] } },
            answered: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$answered_at', null] }, null] }, 1, 0] } },
            talk: { $sum: { $ifNull: ['$talk_seconds', 0] } },
          },
        },
        { $limit: 200_000 },
      ] as never)
      .toArray();
    const keyOf = (tenantId: string | null): { key: string | null; label: string | null } => {
      const t = tenantId ? tenants.get(tenantId) : null;
      if (q.level === 'application') return { key: app._id, label: app.name };
      if (q.level === 'agency') return { key: t?.agency_id ?? null, label: t?.agency_id ?? null };
      return { key: t ? (t.workstation_id ?? t.external_ref) : null, label: t?.name ?? null };
    };
    const acc = new Map<string, { key: string | null; label: string | null; bucket: string; calls: number; inbound: number; outbound: number; internal: number; answered: number; talkSeconds: number }>();
    for (const r of agg) {
      const k = keyOf(r._id.t);
      if (q.workstationId && (k.key !== q.workstationId || q.level !== 'workstation')) {
        const t = r._id.t ? tenants.get(r._id.t) : null;
        if ((t?.workstation_id ?? t?.external_ref) !== q.workstationId) continue;
      }
      if (q.agencyId) {
        const t = r._id.t ? tenants.get(r._id.t) : null;
        if (t?.agency_id !== q.agencyId) continue;
      }
      const id = `${k.key ?? ''}|${r._id.b}`;
      const e = acc.get(id) ?? { key: k.key, label: k.label, bucket: r._id.b, calls: 0, inbound: 0, outbound: 0, internal: 0, answered: 0, talkSeconds: 0 };
      e.calls += r.calls;
      e.inbound += r.inbound;
      e.outbound += r.outbound;
      e.internal += r.internal;
      e.answered += r.answered;
      e.talkSeconds += r.talk;
      acc.set(id, e);
    }
    const series = [...acc.values()].sort((a, b) => (a.bucket === b.bucket ? String(a.key).localeCompare(String(b.key)) : a.bucket.localeCompare(b.bucket)));
    const totals = series.reduce((t, r) => ({ calls: t.calls + r.calls, inbound: t.inbound + r.inbound, outbound: t.outbound + r.outbound, internal: t.internal + r.internal, answered: t.answered + r.answered, talkSeconds: t.talkSeconds + r.talkSeconds }), { calls: 0, inbound: 0, outbound: 0, internal: 0, answered: 0, talkSeconds: 0 });

    const ledger = await this.store
      .col('usage_ledger')
      .aggregate<{ _id: { t: string | null; s: string; c: string }; m: number; u: number }>([
        { $match: { app_id: app._id, period } },
        { $group: { _id: { t: '$tenant_id', s: '$side', c: '$currency' }, m: { $sum: '$amount_micros' }, u: { $sum: '$units' } } },
        { $limit: 20_000 },
      ] as never)
      .toArray();
    const bill = new Map<string, { key: string | null; label: string | null; currency: string; priceMicros: number; costMicros: number; units: number }>();
    for (const r of ledger) {
      const k = keyOf(r._id.t);
      const id = `${k.key ?? ''}|${r._id.c}`;
      const e = bill.get(id) ?? { key: k.key, label: k.label, currency: r._id.c, priceMicros: 0, costMicros: 0, units: 0 };
      if (r._id.s === 'price') {
        e.priceMicros += r.m;
        e.units += r.u;
      } else e.costMicros += r.m;
      bill.set(id, e);
    }
    const daily = await settle(() => this.ctx.usage.daily(app._id, from, to));
    const statements = await settle(() => this.ctx.billing.invoices.listForApp(app._id, {}));
    return {
      level: q.level,
      granularity: q.granularity,
      from,
      to,
      calls: { series, totals },
      billing: { period, rows: [...bill.values()], note: 'Amounts are in micro-units of the currency (1,000,000 = 1.00). Price is what the application is billed, cost is what the operator charges the owner.' },
      applicationDaily: daily.value ? { items: daily.value.items, totals: daily.value.totals } : null,
      statements: statements.value?.items ?? [],
    };
  }

  // ------------------------------------------------------------------ sync logs, webhooks

  async syncLogs(appId: string, q: z.infer<typeof SyncLogsQuery>) {
    const filter: Record<string, unknown> = { app_id: appId };
    if (q.kind) filter.kind = q.kind;
    if (q.result) filter.result = q.result;
    const and: Record<string, unknown>[] = [];
    if (q.cursor) {
      const [ms, id] = [Number(q.cursor.split('.')[0]), q.cursor.slice(q.cursor.indexOf('.') + 1)];
      const t = new Date(ms);
      and.push({ $or: [{ at: { $lt: t } }, { at: t, _id: { $lt: id } }] });
    }
    const rows = await this.store
      .col<IntegrationSyncLogDoc>('integration_sync_logs')
      .find((and.length ? { ...filter, $and: and } : filter) as never, { sort: { at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ id: r._id, at: r.at.toISOString(), kind: r.kind, result: r.result, resource: r.resource, detail: r.detail, counts: r.counts, operationId: r.operation_id, actor: r.actor })),
      nextCursor: rows.length > q.limit && last ? `${last.at.getTime()}.${last._id}` : null,
    };
  }

  async webhooks(appId: string) {
    const [hooks, state] = await Promise.all([this.ctx.webhooks.list(appId), this.ctx.bz.integration.bootstrapState(appId)]);
    return {
      items: hooks.map((e) => ({
        id: e._id,
        url: e.url,
        events: e.events,
        enabled: e.enabled,
        description: e.description ?? null,
        createdAt: e.created_at.toISOString(),
        lastDeliveryAt: iso(e.last_delivery_at ?? null),
        lastStatus: e.last_status ?? null,
        consecutiveFailures: e.consecutive_failures ?? 0,
        verified: state?.webhook_verified_endpoint_id === e._id,
      })),
      verifiedAt: iso(state?.webhook_verified_at ?? null),
    };
  }

  async webhookLogs(appId: string, q: z.infer<typeof WebhookLogsQuery>) {
    const filter: Record<string, unknown> = { app_id: appId };
    if (q.endpointId) filter.endpoint_id = q.endpointId;
    if (q.status) filter.status = q.status;
    if (q.event) filter.event = q.event;
    const and: Record<string, unknown>[] = [];
    if (q.cursor) {
      const dot = q.cursor.indexOf('.');
      const t = new Date(Number(q.cursor.slice(0, dot)));
      const id = q.cursor.slice(dot + 1);
      and.push({ $or: [{ created_at: { $lt: t } }, { created_at: t, _id: { $lt: id } }] });
    }
    const rows = await this.store
      .col<{ _id: string; endpoint_id: string; event: string; event_id: string; status: string; http_status: number | null; error: string | null; duration_ms: number; response_snippet: string; created_at: Date; dispatch_id?: string | null; attempt?: number | null; signed_with?: string }>('webhook_deliveries')
      .find((and.length ? { ...filter, $and: and } : filter) as never, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const hooks = await this.ctx.webhooks.list(appId);
    const urlOf = new Map(hooks.map((h) => [h._id, h.url]));
    const last = page[page.length - 1];
    return {
      items: page.map((d) => ({
        id: d._id,
        endpointId: d.endpoint_id,
        endpointUrl: urlOf.get(d.endpoint_id) ?? null,
        event: d.event,
        eventId: d.event_id,
        status: d.status,
        httpStatus: d.http_status,
        error: d.error,
        durationMs: d.duration_ms,
        attempt: d.attempt ?? null,
        dispatchId: d.dispatch_id ?? null,
        signedWith: d.signed_with ?? 'current',
        responseSnippet: d.response_snippet,
        createdAt: d.created_at.toISOString(),
      })),
      nextCursor: rows.length > q.limit && last ? `${last.created_at.getTime()}.${last._id}` : null,
    };
  }

  // ------------------------------------------------------------------ documentation, package, prompt

  async docsAccess(appId: string) {
    const [ent, state] = await Promise.all([this.ctx.bz.entitlements.get(appId), this.ctx.bz.integration.bootstrapState(appId)]);
    return { mode: ent.docs_access, basicUsername: ent.docs_access === 'basic' ? DOCS_BASIC_USER : null, basicPasswordSetAt: iso(state?.docs_basic_set_at ?? null), basicPasswordSet: !!state?.docs_basic_hash };
  }

  async docsOverview(appId: string) {
    const [access, urls] = await Promise.all([this.docsAccess(appId), this.urls()]);
    return { pages: this.ctx.bz.docs.pages().map((p) => ({ name: p.name, title: p.title })), access, publicUrl: urls.docsUrl };
  }

  async docsPage(name: string) {
    const page = this.ctx.bz.docs.page(name);
    if (!page) throw new ApiError(404, 'not_found', 'documentation page not found');
    const { renderMarkdown } = await import('./docs/md-html');
    const r = renderMarkdown(page.markdown);
    return { name: page.name, title: page.title, markdown: page.markdown, html: r.html, headings: r.headings };
  }

  async docsSearch() {
    return { entries: this.ctx.bz.docs.searchIndex() };
  }

  /** `https://<active api host>` when a domain is activated, else undefined (documented default host). */
  async docsBaseUrl(): Promise<string | undefined> {
    const host = await this.apiHost();
    return host ? `https://${host}` : undefined;
  }

  async packageList() {
    const files = this.ctx.bz.docs.packageFiles(await this.docsBaseUrl());
    return {
      zipName: PACKAGE_ZIP_NAME,
      files: files.map((f) => ({ name: f.name, sizeBytes: Buffer.byteLength(f.content, 'utf8'), sha256: createHash('sha256').update(f.content).digest('hex'), contentType: contentTypeOf(f.name) })),
      notice: 'Placeholders only: <CLIENT_ID> and <CLIENT_SECRET>. Real credentials are never part of the package.',
    };
  }

  async packageFile(name: string) {
    const f = this.ctx.bz.docs.packageFiles(await this.docsBaseUrl()).find((x) => x.name === name);
    if (!f) throw new ApiError(404, 'not_found', 'package file not found');
    return { name: f.name, content: f.content, contentType: contentTypeOf(f.name) };
  }

  async setDocsAccess(appId: string, input: z.infer<typeof DocsAccessInput>, ownerId: string, meta: RequestMeta) {
    const col = this.store.col<IntegrationStateDoc>('integration_state');
    const state = await col.findOne({ _id: appId } as never);
    const now = this.ctx.now();
    let password: string | null = null;
    let hash: string | null | undefined;
    if (input.mode === 'basic') {
      if (!state?.docs_basic_hash || input.regeneratePassword) {
        password = randomBytes(18).toString('base64url');
        hash = hashDocsPassword(password);
      }
    } else hash = null;
    await this.ctx.bz.entitlements.put(appId, { docsAccess: input.mode }, this.actor(ownerId), meta);
    if (hash !== undefined) {
      await col.updateOne({ _id: appId } as never, { $set: { docs_basic_hash: hash, docs_basic_set_at: hash ? now : null, updated_at: now }, $setOnInsert: { first_token_at: null, first_capabilities_at: null, webhook_verified_at: null, webhook_verified_endpoint_id: null, first_snapshot_at: null, activated_at: null } } as never, { upsert: true });
    }
    await this.audit(ownerId, meta, 'bizenly.docs_access.updated', appId, { mode: input.mode, passwordGenerated: password !== null });
    return {
      mode: input.mode,
      basicUsername: input.mode === 'basic' ? DOCS_BASIC_USER : null,
      basicPassword: password,
      notice: password ? 'Copy the documentation password now. It is not stored and cannot be shown again; generate a new one if it is lost.' : null,
    };
  }

  // ------------------------------------------------------------------ misc

  newRequestId(): string {
    return randomUUID();
  }

  /** Tenants of the application (for tests and views). */
  async tenants(appId: string): Promise<TenantDoc[]> {
    return this.store.col<TenantDoc>('tenants').find({ app_id: appId } as never).toArray();
  }
}

function contentTypeOf(name: string): string {
  if (name.endsWith('.json')) return 'application/json; charset=utf-8';
  if (name.endsWith('.yaml') || name.endsWith('.yml')) return 'application/yaml; charset=utf-8';
  if (name.endsWith('.md')) return 'text/markdown; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

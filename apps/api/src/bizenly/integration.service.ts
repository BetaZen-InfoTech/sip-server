import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApplicationDoc } from '../apps/application.service';
import type { DeliveryDoc, WebhookEndpointDoc } from '../apps/webhook.service';
import { ApiError } from '../http/http-support';
import { BIZENLY_INT_ROUTES, type BzCapabilitiesView, type BzHealthView } from '../public-api/bizenly-int-contract';
import { ROUTES } from '../public-api/contract';
import type { BizenlyDeps } from './deps';
import { HealthEvaluator } from './integration-health';
import { INTEGRATION_VERSION, SUPPORTED_INTEGRATION_VERSIONS, type IntegrationStateDoc } from './model';
import { systemScope } from './access';
import type { ActivationCheck, BootstrapEvidence, BzScope, IntegrationService } from './ports';

const API_VERSION: string = (() => {
  try {
    return (JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
})();

type Flag = 'available' | 'not_configured' | 'not_granted';
const EVIDENCE_FIELD: Record<BootstrapEvidence, keyof IntegrationStateDoc> = {
  first_token: 'first_token_at',
  first_capabilities: 'first_capabilities_at',
  webhook_verified: 'webhook_verified_at',
  first_snapshot: 'first_snapshot_at',
  activated: 'activated_at',
};
const NEW_STATE = { first_token_at: null, first_capabilities_at: null, webhook_verified_at: null, webhook_verified_endpoint_id: null, first_snapshot_at: null, activated_at: null, docs_basic_hash: null, docs_basic_set_at: null };

/**
 * Spec 5 / D13 / D15: what this server can do for the application NOW (capabilities), whether the integration is healthy
 * (health), and which bootstrap steps really happened (evidence). Nothing here is declared by a caller: every flag and every
 * evidence row is derived from the stored state, and `recordEvidence` verifies its claim against that state before writing.
 */
export class Integration implements IntegrationService {
  private readonly health_: HealthEvaluator;

  constructor(private readonly d: BizenlyDeps) {
    this.health_ = new HealthEvaluator(d);
  }

  private state() {
    return this.d.store.col<IntegrationStateDoc>('integration_state');
  }

  // ------------------------------------------------------------------------ capabilities

  async capabilities(scope: BzScope, tokenScopes: readonly string[]): Promise<BzCapabilitiesView> {
    const has = (s: string) => tokenScopes.includes(s);
    const ent = await this.d.entitlements.cached(scope.appId);
    let runtimeMode: 'controlled' | 'direct' = 'direct';
    try {
      runtimeMode = (await this.d.runtime().settings()).runtimeMode;
    } catch {
      runtimeMode = 'direct';
    }
    const facts = await this.d.metaConnections.platformFacts().catch(() => null);
    const providers = await this.d.store.col<{ enabled?: boolean; secret_id?: string | null }>('ai_providers' as never).find({ enabled: true, secret_id: { $ne: null } } as never).limit(1).toArray().catch(() => []);
    const flag = (scopes: string[], configured: boolean): Flag => (!scopes.some(has) ? 'not_granted' : configured ? 'available' : 'not_configured');
    const metaReady = !!facts && facts.sipMetaHostEnabled && facts.ipRangesConfirmed;
    const aiReady = providers.length > 0;
    const own = new Set(BIZENLY_INT_ROUTES.map((r) => r.operationId));
    const view: BzCapabilitiesView = {
      applicationId: scope.appId,
      apiVersion: API_VERSION,
      integrationVersion: INTEGRATION_VERSION,
      supportedIntegrationVersions: [...SUPPORTED_INTEGRATION_VERSIONS],
      runtimeMode,
      features: {
        workstationManagement: ent.workstation_management,
        didSelfService: ent.did_self_service,
        channelSelfService: ent.channel_self_service,
        webhookSelfService: ent.webhook_self_service,
        capacityEnforcement: runtimeMode === 'controlled' ? 'enforced' : 'controlled_mode_only',
        whatsappCalling: flag(['meta:provision'], metaReady),
        ivr: flag(['ivr:manage'], true),
        aiCalling: flag(['ai:manage', 'ai:control'], aiReady),
        translation: flag(['ai:control'], aiReady),
        recordings: flag(['recordings:read'], true),
        webrtc: flag(['webrtc:session'], !!facts?.apiHost),
        mobilePush: flag(['devices:write'], true),
      },
      scopes: [...tokenScopes],
      operations: BIZENLY_INT_ROUTES.map((r) => r.operationId),
      commonOperations: ROUTES.filter((r) => !own.has(r.operationId) && r.scope !== null && r.tag !== 'Bizenly').map((r) => ({
        operationId: r.operationId,
        method: r.method,
        path: `/v1/${r.path}`,
        scope: r.scope,
        available: has(r.scope as string),
      })),
    };
    // fetching the capabilities IS the evidence of bootstrap step 8 (and 7: the version header was checked by the access layer)
    if (scope.actor.type === 'application') await this.recordEvidence(scope.appId, 'first_capabilities');
    return view;
  }

  // ------------------------------------------------------------------------ health

  health(scope: BzScope): Promise<BzHealthView> {
    return this.health_.evaluate(scope);
  }

  /** Sweeper: evaluates every enabled Bizenly application so connection transitions are announced without anyone polling. */
  async tick(): Promise<void> {
    const apps = await this.d.store.col<ApplicationDoc>('applications').find({ kind: 'bizenly' }, { projection: { _id: 1 } }).limit(500).toArray();
    for (const a of apps) {
      try {
        await this.health_.evaluate(systemScope(a._id, 'integration-health'));
      } catch (err) {
        this.d.log('warn', `integration health of ${a._id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // ------------------------------------------------------------------------ bootstrap evidence

  async bootstrapState(appId: string): Promise<IntegrationStateDoc | null> {
    return this.state().findOne({ _id: appId });
  }

  /**
   * Records bootstrap evidence once. The claim is checked against stored facts first, so a caller cannot make a step "done"
   * that did not happen: first_token needs an issued token (application.last_token_at), webhook_verified needs a delivered
   * (2xx-acknowledged) `webhook.test` delivery of an endpoint of the application, first_snapshot needs every resource type to
   * have been snapshotted, activated needs the application status `active`. Unproven claims are silently not recorded.
   */
  async recordEvidence(appId: string, kind: BootstrapEvidence, detail?: { endpointId?: string }): Promise<void> {
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: appId });
    if (!app || app.kind !== 'bizenly') return;
    const now = this.d.now();
    const set: Record<string, unknown> = {};
    switch (kind) {
      case 'first_token':
        if (!app.last_token_at) return;
        set.first_token_at = app.last_token_at;
        break;
      case 'first_capabilities':
        set.first_capabilities_at = now;
        break;
      case 'webhook_verified': {
        const eps = await this.d.store.col<WebhookEndpointDoc>('webhook_endpoints').find({ app_id: appId, ...(detail?.endpointId ? { _id: detail.endpointId } : {}) }, { projection: { _id: 1 } }).toArray();
        if (!eps.length) return;
        const hit = await this.d.store.col<DeliveryDoc>('webhook_deliveries').findOne({ app_id: appId, endpoint_id: { $in: eps.map((e) => e._id) }, event: 'webhook.test', status: 'delivered' }, { sort: { created_at: -1 } });
        if (!hit) return;
        set.webhook_verified_at = hit.created_at;
        set.webhook_verified_endpoint_id = hit.endpoint_id;
        break;
      }
      case 'first_snapshot': {
        const cur = (await this.d.store.col('integration_sync_cursors').findOne({ _id: appId } as never)) as { last_snapshot_at?: Date | null } | null;
        if (!cur?.last_snapshot_at) return;
        set.first_snapshot_at = cur.last_snapshot_at;
        break;
      }
      case 'activated':
        if (app.status !== 'active') return;
        set.activated_at = now;
        break;
    }
    const field = EVIDENCE_FIELD[kind];
    await this.state().updateOne({ _id: appId }, { $setOnInsert: { ...NEW_STATE, updated_at: now } }, { upsert: true }).catch((err: { code?: number }) => {
      if (err?.code !== 11000) throw err;
    });
    const r = await this.state().updateOne({ _id: appId, [field]: null } as never, { $set: { ...set, updated_at: now } as never });
    if (r.modifiedCount !== 1) return; // already recorded: first evidence wins
    await this.d.audit.append({ actorType: 'system', actorId: 'integration-bootstrap', action: `bizenly.bootstrap.${kind}`, targetType: 'application', targetId: appId, result: 'success', details: { evidence: kind } }).catch(() => undefined);
  }

  // ------------------------------------------------------------------------ activation readiness

  async activationChecks(appId: string): Promise<ActivationCheck[]> {
    const app = await this.d.store.col<ApplicationDoc>('applications').findOne({ _id: appId });
    if (!app) throw new ApiError(404, 'not_found', 'application not found');
    const st = await this.bootstrapState(appId);
    const hooks = await this.d.store.col<WebhookEndpointDoc>('webhook_endpoints').find({ app_id: appId }).limit(200).toArray();
    const enabled = hooks.filter((h) => h.enabled);
    const cur = (await this.d.store.col('integration_sync_cursors').findOne({ _id: appId } as never)) as { last_snapshot_at?: Date | null } | null;
    let runtimeUp = false;
    try {
      runtimeUp = this.d.runtime().isConnected();
    } catch {
      runtimeUp = false;
    }
    const check = (code: string, ok: boolean, good: string, bad: string): ActivationCheck => ({ code, ok, message: ok ? good : bad });
    return [
      check('integration_scope', app.scopes.includes('integration:read' as never), 'The application holds the integration:read scope.', 'Grant the integration:read scope (Permissions page) so the application can read capabilities, health and sync.'),
      check('token_issued', !!st?.first_token_at, 'The application authenticated with its credentials.', 'The application has not requested an access token yet; enter the credentials in Bizenly Admin App Settings.'),
      check('capabilities_fetched', !!st?.first_capabilities_at, 'Capabilities were retrieved (API version compatible).', 'The application has not read GET capabilities yet.'),
      check('webhook_registered', enabled.length > 0, `${enabled.length} enabled webhook endpoint(s) registered.`, 'Register and enable a webhook endpoint for the application.'),
      check('webhook_verified', !!st?.webhook_verified_at, 'A signed verification event was delivered and acknowledged with a 2xx answer.', 'Send the signed verification event and make sure the receiver answers 2xx.'),
      check('snapshot_completed', !!st?.first_snapshot_at && !!cur?.last_snapshot_at, 'The application completed a full snapshot of every resource.', 'The application has not completed a full snapshot (GET sync/snapshot for every resource) yet.'),
      check('runtime_connected', runtimeUp, 'The call runtime is connected.', 'The call runtime (Asterisk ARI) is not connected; calls cannot be controlled until it is.'),
    ];
  }
}

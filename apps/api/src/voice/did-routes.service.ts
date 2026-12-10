import type { Store } from '../database/mongo';
import type { AuditLog, ActorType } from '../security/audit-log';
import { inboundForms } from '../telephony/sip-model';
import type { DidDoc, TrunkDoc } from '../telephony/sip.service';
import type { Actor, RouteDecision } from './contracts';
import { E164_STRICT } from './contracts';
import { VoiceError } from './errors';
import type { FlowScope } from './ivr.service';

/**
 * DID routes (design §5.6): a number can be routed to an IVR flow or an AI agent instead of an endpoint.
 * The owner may route any enabled number; an application only the numbers allocated to it, to its own
 * flows and agents (or agents its AI policy allows).
 */

export interface DidRouteDoc {
  _id: string; // E.164
  target: { kind: 'ivr'; flow_id: string } | { kind: 'ai_agent'; agent_id: string };
  app_id: string | null;
  updated_at: Date;
  updated_by: string;
}

export interface DidRouteView {
  did: string;
  label: string;
  trunk: string;
  endpoint: string | null;
  appId: string | null;
  target:
    | { kind: 'ivr'; flowId: string; flowName: string; publishedVersion: number | null }
    | { kind: 'ai_agent'; agentId: string; agentName: string; publishedVersion: number | null }
    | null;
  effective: 'endpoint' | 'managed' | 'apply_required' | 'inactive_direct_mode' | 'unrouted';
}

export type RouteTargetInput = { kind: 'ivr'; flowId: string } | { kind: 'ai_agent'; agentId: string };

interface Meta {
  ip?: string | null;
  requestId?: string | null;
}
const auditType = (a: Actor): ActorType => (a.type === 'application' ? 'application' : a.type === 'system' ? 'system' : 'owner');
const CACHE_MS = 10_000;

export class DidRoutesService {
  private routeCache: { at: number; map: Map<string, DidRouteDoc> } | null = null;
  private trunkCache = new Map<string, { at: number; forms: Map<string, string> }>();
  private readonly warned = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    /** True while SIP configuration changes are waiting to be applied (used for the `apply_required` state). */
    private readonly pendingChanges: () => Promise<boolean> = async () => false,
    private readonly log: (level: 'warn', msg: string) => void = () => undefined,
  ) {}

  private routes() {
    return this.store.col<DidRouteDoc>('did_routes');
  }
  invalidate(): void {
    this.routeCache = null;
    this.trunkCache.clear();
  }

  private async routeMap(): Promise<Map<string, DidRouteDoc>> {
    const t = Date.now();
    if (this.routeCache && t - this.routeCache.at < CACHE_MS) return this.routeCache.map;
    const map = new Map((await this.routes().find({}).toArray()).map((r) => [r._id, r]));
    this.routeCache = { at: t, map };
    return map;
  }

  // ------------------------------------------------------------------------ run-time routing

  /** The E.164 number behind a dialed form on a trunk (cached 10 s), or null when the trunk has no such enabled number. */
  async resolveDid(trunkName: string, exten: string): Promise<string | null> {
    const t = Date.now();
    let c = this.trunkCache.get(trunkName);
    if (!c || t - c.at > CACHE_MS) {
      const trunk = await this.store.col<TrunkDoc>('sip_trunks').findOne({ name: trunkName });
      const forms = new Map<string, string>();
      if (trunk) for (const d of await this.store.col<DidDoc>('did_numbers').find({ trunk_id: trunk._id, enabled: true }).toArray()) for (const f of inboundForms(d._id)) if (!forms.has(f)) forms.set(f, d._id);
      c = { at: t, forms };
      this.trunkCache.set(trunkName, c);
    }
    return c.forms.get(exten) ?? (E164_STRICT.test(exten) ? (c.forms.get(exten) ?? null) : null);
  }

  /** Phase 7 routing is used (null) unless the number routes to a published, unarchived flow or agent. */
  async decide(trunk: string | null, exten: string | null, isRunnable: (r: DidRouteDoc['target']) => Promise<boolean>): Promise<{ decision: RouteDecision | null; did: string | null }> {
    if (!trunk || !exten) return { decision: null, did: null };
    const did = await this.resolveDid(trunk, exten);
    if (!did) return { decision: null, did: null };
    const r = (await this.routeMap()).get(did);
    if (!r) return { decision: null, did };
    if (r.app_id) {
      // A route belongs to the application that set it; once the number is released or given to someone else, it stops applying.
      const alloc = await this.store.col<{ _id: string; app_id: string }>('did_allocations').findOne({ _id: did });
      if (alloc?.app_id !== r.app_id) {
        this.log('warn', `route of ${did} belongs to an application that no longer holds the number: using the normal route`);
        return { decision: null, did };
      }
    }
    if (!(await isRunnable(r.target))) {
      if (!this.warned.has(did)) {
        this.warned.add(did);
        this.log('warn', `route of ${did} points to something that is not published or is archived: using the normal route`);
      }
      return { decision: null, did };
    }
    return { decision: r.target.kind === 'ivr' ? { kind: 'ivr', flowId: r.target.flow_id } : { kind: 'ai_agent', agentId: r.target.agent_id }, did };
  }

  // ------------------------------------------------------------------------ owner and application views

  private async appliedMode(): Promise<'controlled' | 'direct'> {
    const col = this.store.col<{ _id: string; value: unknown }>('server_settings');
    // The installed dialplan decides; before the first apply, the configured mode (default controlled) is what an apply will install.
    const v = (await col.findOne({ _id: 'calls.applied_runtime_mode' }))?.value ?? (await col.findOne({ _id: 'calls.runtime_mode' }))?.value;
    return v === 'direct' ? 'direct' : 'controlled';
  }

  async list(scope: FlowScope): Promise<DidRouteView[]> {
    let dids = await this.store.col<DidDoc>('did_numbers').find({ enabled: true }, { sort: { _id: 1 } }).toArray();
    const alloc = new Map((await this.store.col<{ _id: string; app_id: string }>('did_allocations').find({}).toArray()).map((a) => [a._id, a.app_id]));
    if (scope.kind === 'app') dids = dids.filter((d) => alloc.get(d._id) === scope.appId);
    const [trunks, eps, routes, mode, pending] = await Promise.all([
      this.store.col<TrunkDoc>('sip_trunks').find({}).toArray(),
      this.store.col<{ _id: string; username: string }>('sip_endpoints').find({}, { projection: { username: 1 } }).toArray(),
      this.routeMap(),
      this.appliedMode(),
      this.pendingChanges().catch(() => false),
    ]);
    const trunkName = new Map(trunks.map((t) => [t._id, t.name]));
    const epName = new Map(eps.map((e) => [e._id, e.username]));
    const flowIds = [...new Set([...routes.values()].flatMap((r) => (r.target.kind === 'ivr' ? [r.target.flow_id] : [])))];
    const agentIds = [...new Set([...routes.values()].flatMap((r) => (r.target.kind === 'ai_agent' ? [r.target.agent_id] : [])))];
    const [flows, agents] = await Promise.all([
      flowIds.length ? this.store.col<{ _id: string; name: string; published_version: number | null }>('ivr_flows').find({ _id: { $in: flowIds } }).toArray() : [],
      agentIds.length ? this.store.col<{ _id: string; name: string; published_version: number | null }>('ai_agents').find({ _id: { $in: agentIds } }).toArray() : [],
    ]);
    const flowBy = new Map(flows.map((f) => [f._id, f]));
    const agentBy = new Map(agents.map((a) => [a._id, a]));
    return dids.map((d) => {
      const r = routes.get(d._id);
      const endpoint = d.route_endpoint_id ? (epName.get(d.route_endpoint_id) ?? null) : null;
      let target: DidRouteView['target'] = null;
      if (r?.target.kind === 'ivr') {
        const f = flowBy.get(r.target.flow_id);
        target = { kind: 'ivr', flowId: r.target.flow_id, flowName: f?.name ?? '(deleted)', publishedVersion: f?.published_version ?? null };
      } else if (r?.target.kind === 'ai_agent') {
        const a = agentBy.get(r.target.agent_id);
        target = { kind: 'ai_agent', agentId: r.target.agent_id, agentName: a?.name ?? '(deleted)', publishedVersion: a?.published_version ?? null };
      }
      let effective: DidRouteView['effective'];
      if (!r) effective = endpoint ? 'endpoint' : 'unrouted';
      else if (mode === 'direct') effective = 'inactive_direct_mode';
      else if (endpoint) effective = 'managed';
      else effective = pending ? 'apply_required' : 'managed';
      return { did: d._id, label: d.label, trunk: trunkName.get(d.trunk_id) ?? '', endpoint, appId: alloc.get(d._id) ?? null, target, effective };
    });
  }

  // ------------------------------------------------------------------------ changes

  private async checkTarget(scope: FlowScope, did: DidDoc, allocApp: string | null, allocTenant: string | null, target: RouteTargetInput): Promise<void> {
    if (target.kind === 'ivr') {
      const f = await this.store.col<{ _id: string; app_id: string | null; tenant_id: string | null; published_version: number | null; archived_at: Date | null }>('ivr_flows').findOne({ _id: target.flowId });
      if (!f || (scope.kind === 'app' && f.app_id !== scope.appId)) throw new VoiceError('not_found', 'flow not found');
      if (f.archived_at || f.published_version === null) throw new VoiceError('flow_not_published', 'publish the flow before routing a number to it');
      if (scope.kind === 'app' && allocTenant && f.tenant_id && f.tenant_id !== allocTenant) throw new VoiceError('target_not_allowed', 'the flow belongs to another tenant than this number');
      void did;
      void allocApp;
      return;
    }
    const a = await this.store.col<{ _id: string; kind: string; app_id: string | null; published_version: number | null; archived_at: Date | null; tenant_id: string | null }>('ai_agents').findOne({ _id: target.agentId });
    if (!a || a.kind !== 'voice_agent') throw new VoiceError('not_found', 'agent not found');
    if (scope.kind === 'app') {
      const pol = await this.store.col<{ _id: string; enabled: boolean; allowed_agent_ids: string[] }>('app_ai_policies').findOne({ _id: scope.appId });
      const own = a.app_id === scope.appId;
      if (!own && !(pol?.enabled && pol.allowed_agent_ids.includes(a._id))) throw new VoiceError('not_found', 'agent not found');
      if (allocTenant && a.tenant_id && a.tenant_id !== allocTenant) throw new VoiceError('target_not_allowed', 'the agent belongs to another tenant than this number');
    }
    if (a.archived_at || a.published_version === null) throw new VoiceError('flow_not_published', 'publish the AI agent before routing a number to it');
  }

  async set(did: string, scope: FlowScope, target: RouteTargetInput, actor: Actor, meta: Meta = {}): Promise<DidRouteView> {
    if (!E164_STRICT.test(did)) throw new VoiceError('validation_failed', 'the number must be in E.164 format');
    const d = await this.store.col<DidDoc>('did_numbers').findOne({ _id: did, enabled: true });
    const alloc = await this.store.col<{ _id: string; app_id: string; tenant_id: string | null }>('did_allocations').findOne({ _id: did });
    if (!d || (scope.kind === 'app' && alloc?.app_id !== scope.appId)) throw new VoiceError('not_found', 'number not found');
    await this.checkTarget(scope, d, alloc?.app_id ?? null, alloc?.tenant_id ?? null, target);
    await this.routes().updateOne(
      { _id: did },
      {
        $set: {
          target: target.kind === 'ivr' ? { kind: 'ivr', flow_id: target.flowId } : { kind: 'ai_agent', agent_id: target.agentId },
          app_id: scope.kind === 'app' ? scope.appId : (alloc?.app_id ?? null),
          updated_at: this.now(),
          updated_by: actor.id,
        },
      },
      { upsert: true },
    );
    this.invalidate();
    await this.audit.append({
      actorType: auditType(actor),
      actorId: actor.id,
      action: 'ivr.did_route.set',
      targetType: 'did',
      targetId: did,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { targetKind: target.kind, target: target.kind === 'ivr' ? target.flowId : target.agentId },
    });
    return (await this.list(scope)).find((v) => v.did === did)!;
  }

  async clear(did: string, scope: FlowScope, actor: Actor, meta: Meta = {}): Promise<void> {
    const alloc = await this.store.col<{ _id: string; app_id: string }>('did_allocations').findOne({ _id: did });
    const r = await this.routes().findOne({ _id: did });
    if (!r || (scope.kind === 'app' && (alloc?.app_id !== scope.appId || r.app_id !== scope.appId))) throw new VoiceError('not_found', 'route not found');
    await this.routes().deleteOne({ _id: did });
    this.invalidate();
    await this.audit.append({ actorType: auditType(actor), actorId: actor.id, action: 'ivr.did_route.cleared', targetType: 'did', targetId: did, result: 'success', ip: meta.ip, requestId: meta.requestId, details: {} });
  }
}

import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { ActorType, AuditLog } from '../security/audit-log';
import type { Actor } from './contracts';
import { VoiceError } from './errors';
import { initialState, step, type EngineEnv, type EngineInput, type EngineState } from './ivr-engine';
import { IvrGraphSchema, MAX_GRAPH_BYTES, graphPromptKeys, hasExternalTransfer, templateGraph, type IvrGraph } from './ivr-model';
import { emptyContext, errorsOf, validateGraph, warningsOf, type ValidationContext, type ValidationIssue } from './ivr-validator';
import type { PromptService } from './prompt.service';

/**
 * IVR flows: drafts, immutable published versions, rollback, archive, export/import, simulation, runs
 * and settings (design §5.3). A flow belongs to the owner (appId null) or to one application; every
 * method that takes a scope answers 404 for a flow of another scope.
 */

export type FlowScope = { kind: 'owner' } | { kind: 'app'; appId: string };
export const OWNER_SCOPE: FlowScope = { kind: 'owner' };
type Meta = { ip?: string | null; requestId?: string | null };

export const SETTING_IVR_LIMITS = 'ivr.limits';
export interface IvrSettings {
  maxStepsPerCall: number;
  maxVisitsPerNode: number;
  maxCallMinutes: number;
  externalPrefixes: string[];
  ringbackTonezone: string;
}
export const DEFAULT_IVR_SETTINGS: IvrSettings = { maxStepsPerCall: 300, maxVisitsPerNode: 10, maxCallMinutes: 30, externalPrefixes: ['+91'], ringbackTonezone: 'in' };
export const IvrSettingsInput = z
  .object({
    maxStepsPerCall: z.number().int().min(10).max(1000),
    maxVisitsPerNode: z.number().int().min(1).max(50),
    maxCallMinutes: z.number().int().min(1).max(120),
    externalPrefixes: z.array(z.string().regex(/^\+[1-9][0-9]{0,5}$/)).max(20),
    ringbackTonezone: z.string().regex(/^[a-z]{2}$/),
  })
  .strict();

const MAX_FLOWS = 500;

export interface IvrFlowDoc {
  _id: string;
  name: string;
  description?: string;
  app_id: string | null;
  tenant_id: string | null;
  languages: string[];
  default_language: string;
  draft: IvrGraph | Record<string, unknown>;
  draft_rev: number;
  draft_updated_at: Date;
  draft_errors?: number;
  draft_warnings?: number;
  published_version: number | null;
  published_at?: Date | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
export interface IvrVersionDoc {
  _id: string;
  flow_id: string;
  version: number;
  graph: IvrGraph;
  prompts: Record<string, Record<string, string>>;
  graph_sha256: string;
  has_external_transfer: boolean;
  node_count: number;
  created_at: Date;
  created_by: string;
  note: string;
}
export interface IvrRunDoc {
  _id: string;
  flow_id: string;
  version: number;
  started_at: Date;
  ended_at?: Date | null;
  outcome: 'transferred' | 'ai' | 'hangup' | 'caller_hangup' | 'error' | 'limit' | 'translation' | null;
  path: { node: string; type: string; at: Date }[];
  steps?: number;
  lang?: string;
  error?: string | null;
}
interface DidRouteDoc {
  _id: string;
  target: { kind: 'ivr'; flow_id: string } | { kind: 'ai_agent'; agent_id: string };
  app_id: string | null;
}

export interface IvrFlowView {
  id: string;
  name: string;
  description: string;
  appId: string | null;
  tenantId: string | null;
  languages: string[];
  defaultLanguage: string;
  draftRev: number;
  draftUpdatedAt: string;
  publishedVersion: number | null;
  publishedAt: string | null;
  archived: boolean;
  routedDids: string[];
  hasExternalTransfer: boolean;
  errorCount: number;
  warningCount: number;
  createdAt: string;
  updatedAt: string;
}
export interface IvrVersionView {
  version: number;
  createdAt: string;
  createdBy: string;
  note: string;
  nodeCount: number;
  languages: string[];
  hasExternalTransfer: boolean;
  published: boolean;
}
export interface IvrFlowDetail extends IvrFlowView {
  graph: unknown;
  issues: ValidationIssue[];
  versions: IvrVersionView[];
}
export interface IvrRunView {
  sessionId: string;
  flowId: string;
  flowName: string;
  version: number;
  startedAt: string;
  endedAt: string | null;
  outcome: IvrRunDoc['outcome'];
  lang: string;
  steps: number;
  path: { node: string; type: string; at: string }[];
  error: string | null;
}
export interface SimulationResult {
  steps: { node: string; type: string; action: string; lang: string; prompt: string | null; detail: string | null }[];
  end: { reason: 'transfer' | 'ai_agent' | 'hangup' | 'awaiting_input' | 'limit' | 'error'; detail: string | null };
}
export type SimInput = { digit: string } | { timeout: true } | { dial: 'answered' | 'failed' } | { mode: 'handover' | 'failed' | 'completed' } | { task: 'ok' | 'failed' };

/** What a running call needs from a flow: pinned for its whole life. */
export interface PinnedFlow {
  flowId: string;
  name: string;
  appId: string | null;
  version: number; // 0 = draft test
  graph: IvrGraph;
  manifest: Record<string, Record<string, string>>;
}

const auditType = (a: Actor): ActorType => (a.type === 'application' ? 'application' : a.type === 'system' ? 'system' : 'owner');
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Keys that Mongo cannot store (or that would be dangerous in an update) are refused in any saved graph. */
function checkKeys(v: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (Array.isArray(v)) return v.length <= 1000 && v.every((x) => checkKeys(x, depth + 1));
  if (v && typeof v === 'object') return Object.entries(v).every(([k, x]) => k.length <= 64 && !k.startsWith('$') && !k.includes('.') && !k.includes('\0') && checkKeys(x, depth + 1));
  return true;
}

export class IvrService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly prompts: PromptService,
  ) {}

  private flows() {
    return this.store.col<IvrFlowDoc>('ivr_flows');
  }
  private versions() {
    return this.store.col<IvrVersionDoc>('ivr_versions');
  }
  private runs() {
    return this.store.col<IvrRunDoc>('ivr_runs');
  }

  private async log(actor: Actor, action: string, flowId: string, details: Record<string, unknown>, meta: Meta = {}) {
    await this.audit.append({ actorType: auditType(actor), actorId: actor.id, action, targetType: 'ivr_flow', targetId: flowId, result: 'success', ip: meta.ip, requestId: meta.requestId, details });
  }

  // ------------------------------------------------------------------------ settings

  async settings(): Promise<IvrSettings> {
    const doc = await this.store.col<{ _id: string; value: Partial<IvrSettings> }>('server_settings').findOne({ _id: SETTING_IVR_LIMITS });
    return { ...DEFAULT_IVR_SETTINGS, ...(doc?.value ?? {}) };
  }

  async putSettings(raw: unknown, actor: Actor, meta: Meta = {}): Promise<IvrSettings> {
    const input = IvrSettingsInput.parse(raw);
    const before = await this.settings();
    await this.store
      .col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings')
      .updateOne({ _id: SETTING_IVR_LIMITS }, { $set: { value: input, updated_at: this.now(), updated_by: actor.id } }, { upsert: true });
    await this.audit.append({ actorType: auditType(actor), actorId: actor.id, action: 'ivr.settings.updated', targetType: 'setting', targetId: SETTING_IVR_LIMITS, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { before, after: input } });
    return input;
  }

  // ------------------------------------------------------------------------ access

  private inScope(f: IvrFlowDoc, scope: FlowScope): boolean {
    return scope.kind === 'owner' || f.app_id === scope.appId;
  }

  async getDoc(id: string, scope: FlowScope = OWNER_SCOPE): Promise<IvrFlowDoc> {
    const f = await this.flows().findOne({ _id: id });
    if (!f || !this.inScope(f, scope)) throw new VoiceError('not_found', 'flow not found');
    return f;
  }

  // ------------------------------------------------------------------------ validation context

  private collectRefs(g: unknown): { endpoints: Set<string>; accounts: Set<string>; trunks: Set<string>; agents: Set<string>; hooks: Set<string> } {
    const r = { endpoints: new Set<string>(), accounts: new Set<string>(), trunks: new Set<string>(), agents: new Set<string>(), hooks: new Set<string>() };
    const nodes = (g as { nodes?: Record<string, unknown> } | null)?.nodes;
    if (!nodes || typeof nodes !== 'object') return r;
    for (const n of Object.values(nodes)) {
      const x = n as { type?: string; target?: unknown; targets?: unknown; agentId?: string; translatorId?: string; endpointId?: string; translation?: { translatorId?: string } | null };
      if (x?.type === 'transfer' || x?.type === 'translation' || x?.type === 'conference' || x?.type === 'queue') {
        const list = Array.isArray(x.targets) ? x.targets : x.target ? [x.target] : [];
        for (const t of list.slice(0, 20) as { kind?: string; endpointId?: string; voiceAccountId?: string; trunkId?: string }[]) {
          if (t?.kind === 'endpoint' && typeof t.endpointId === 'string') r.endpoints.add(t.endpointId);
          if (t?.kind === 'voice_account' && typeof t.voiceAccountId === 'string') r.accounts.add(t.voiceAccountId);
          if (t?.kind === 'external' && typeof t.trunkId === 'string') r.trunks.add(t.trunkId);
        }
        if (x.translation && typeof x.translation.translatorId === 'string') r.agents.add(x.translation.translatorId);
        if (typeof x.translatorId === 'string') r.agents.add(x.translatorId);
      }
      if (x?.type === 'api_tool' && typeof x.endpointId === 'string') r.hooks.add(x.endpointId);
      if (x?.type === 'ai_agent' && typeof x.agentId === 'string') r.agents.add(x.agentId);
    }
    return r;
  }

  async buildContext(flow: Pick<IvrFlowDoc, '_id' | 'app_id'> & { tenant_id?: string | null }, graph: unknown): Promise<ValidationContext> {
    const refs = this.collectRefs(graph);
    const ctx = emptyContext({ appId: flow.app_id, tenantId: flow.tenant_id ?? null });
    const settings = await this.settings();
    ctx.limits = { externalPrefixes: settings.externalPrefixes };
    const ids = (s: Set<string>) => [...s].slice(0, 400);
    const [eps, accts, trunks, agents, prompts, hooks] = await Promise.all([
      refs.endpoints.size ? this.store.col<{ _id: string; enabled: boolean; app_id?: string | null }>('sip_endpoints').find({ _id: { $in: ids(refs.endpoints) } }).toArray() : [],
      refs.accounts.size ? this.store.col<{ _id: string; state: string; app_id: string; tenant_id?: string | null }>('voice_accounts').find({ _id: { $in: ids(refs.accounts) } }).toArray() : [],
      refs.trunks.size ? this.store.col<{ _id: string; enabled: boolean }>('sip_trunks').find({ _id: { $in: ids(refs.trunks) } }).toArray() : [],
      refs.agents.size
        ? this.store.col<{ _id: string; kind: 'voice_agent' | 'translator'; app_id: string | null; published_version: number | null; archived_at: Date | null }>('ai_agents').find({ _id: { $in: ids(refs.agents) } }).toArray()
        : [],
      this.store.col<{ key: string; lang: string; sha256: string | null }>('voice_prompts').find({ owner_kind: 'ivr_flow', owner_id: flow._id, sha256: { $ne: null } }).toArray(),
      refs.hooks.size && flow.app_id ? this.store.col<{ _id: string; enabled: boolean; app_id: string }>('webhook_endpoints').find({ _id: { $in: ids(refs.hooks) }, app_id: flow.app_id }).toArray() : [],
    ]);
    for (const h of hooks) ctx.webhookEndpoints.set(h._id, { enabled: h.enabled, appId: h.app_id });
    for (const e of eps) ctx.endpoints.set(e._id, { enabled: e.enabled, appId: e.app_id ?? null });
    for (const a of accts) ctx.voiceAccounts.set(a._id, { active: a.state === 'active', appId: a.app_id, tenantId: a.tenant_id ?? null });
    for (const t of trunks) ctx.trunks.set(t._id, { enabled: t.enabled });
    if (refs.trunks.size) {
      for (const d of await this.store.col<{ _id: string; trunk_id: string; enabled: boolean }>('did_numbers').find({ trunk_id: { $in: ids(refs.trunks) }, enabled: true }).toArray()) {
        (ctx.dids.get(d.trunk_id) ?? ctx.dids.set(d.trunk_id, new Set()).get(d.trunk_id)!).add(d._id);
      }
    }
    let policy: { enabled: boolean; allowed_agent_ids: string[] } | null = null;
    if (flow.app_id) policy = await this.store.col<{ _id: string; enabled: boolean; allowed_agent_ids: string[] }>('app_ai_policies').findOne({ _id: flow.app_id });
    for (const a of agents) {
      const allowed = flow.app_id === null ? a.app_id === null : a.app_id === flow.app_id || (!!policy?.enabled && policy.allowed_agent_ids.includes(a._id));
      ctx.agents.set(a._id, { kind: a.kind, published: a.published_version !== null, archived: a.archived_at !== null, ownerAppId: a.app_id, allowed });
    }
    ctx.promptCoverage = new Map();
    for (const p of prompts) (ctx.promptCoverage.get(p.key) ?? ctx.promptCoverage.set(p.key, new Set()).get(p.key)!).add(p.lang);
    return ctx;
  }

  async validate(flow: IvrFlowDoc, graph: unknown): Promise<ValidationIssue[]> {
    return validateGraph(graph, await this.buildContext(flow, graph));
  }

  // ------------------------------------------------------------------------ views

  private async routedDids(flowIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!flowIds.length) return out;
    for (const r of await this.store.col<DidRouteDoc>('did_routes').find({ 'target.flow_id': { $in: flowIds } }).toArray()) {
      const id = (r.target as { flow_id: string }).flow_id;
      out.set(id, [...(out.get(id) ?? []), r._id]);
    }
    return out;
  }

  private view(f: IvrFlowDoc, routed: string[]): IvrFlowView {
    return {
      id: f._id,
      name: f.name,
      description: f.description ?? '',
      appId: f.app_id,
      tenantId: f.tenant_id,
      languages: f.languages,
      defaultLanguage: f.default_language,
      draftRev: f.draft_rev,
      draftUpdatedAt: f.draft_updated_at.toISOString(),
      publishedVersion: f.published_version,
      publishedAt: iso(f.published_at),
      archived: f.archived_at !== null,
      routedDids: routed,
      hasExternalTransfer: IvrGraphSchema.safeParse(f.draft).success ? hasExternalTransfer(f.draft as IvrGraph) : false,
      errorCount: f.draft_errors ?? 0,
      warningCount: f.draft_warnings ?? 0,
      createdAt: f.created_at.toISOString(),
      updatedAt: f.updated_at.toISOString(),
    };
  }

  async list(scope: FlowScope, q: { q?: string; archived?: boolean; appId?: string; cursor?: string; limit: number }): Promise<{ flows: IvrFlowView[]; nextCursor: string | null }> {
    const and: Record<string, unknown>[] = [];
    if (scope.kind === 'app') and.push({ app_id: scope.appId });
    else if (q.appId) and.push({ app_id: q.appId === 'owner' ? null : q.appId });
    and.push({ archived_at: q.archived ? { $ne: null } : null });
    if (q.q) and.push({ name: { $regex: `^${q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, $options: 'i' } });
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new VoiceError('validation_failed', 'invalid cursor');
      and.push({ $or: [{ updated_at: { $lt: c.t } }, { updated_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.flows().find({ $and: and }, { sort: { updated_at: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const page = rows.slice(0, q.limit);
    const routed = await this.routedDids(page.map((f) => f._id));
    const last = page[page.length - 1];
    return { flows: page.map((f) => this.view(f, routed.get(f._id) ?? [])), nextCursor: rows.length > q.limit && last ? encodeCursor(last.updated_at, last._id) : null };
  }

  private async versionList(flow: IvrFlowDoc): Promise<IvrVersionView[]> {
    const vs = await this.versions().find({ flow_id: flow._id }, { sort: { version: -1 }, limit: 200, projection: { graph: 0, prompts: 0 } }).toArray();
    const langs = (flow.draft as { languages?: string[] }).languages ?? flow.languages;
    return vs.map((v) => ({
      version: v.version,
      createdAt: v.created_at.toISOString(),
      createdBy: v.created_by,
      note: v.note,
      nodeCount: v.node_count,
      languages: langs,
      hasExternalTransfer: v.has_external_transfer,
      published: flow.published_version === v.version,
    }));
  }

  async detail(id: string, scope: FlowScope = OWNER_SCOPE): Promise<IvrFlowDetail> {
    const f = await this.getDoc(id, scope);
    const [routed, issues, versions] = await Promise.all([this.routedDids([id]), this.validate(f, f.draft), this.versionList(f)]);
    return { ...this.view(f, routed.get(id) ?? []), errorCount: errorsOf(issues).length, warningCount: warningsOf(issues).length, graph: f.draft, issues, versions };
  }

  // ------------------------------------------------------------------------ create, update, draft

  async create(
    scope: FlowScope,
    i: { name: string; description?: string; appId?: string | null; tenantId?: string | null; languages: string[]; defaultLanguage: string },
    actor: Actor,
    meta: Meta = {},
  ): Promise<IvrFlowDetail> {
    const name = i.name.trim();
    if (name.length < 2 || name.length > 80) throw new VoiceError('validation_failed', 'the name needs 2 to 80 characters');
    const graph = templateGraph(i.languages, i.defaultLanguage);
    if (!IvrGraphSchema.safeParse(graph).success || !i.languages.includes(i.defaultLanguage) || new Set(i.languages).size !== i.languages.length) {
      throw new VoiceError('validation_failed', 'languages must be unique, valid codes (en, hi, en-IN) and include the default language');
    }
    const appId = scope.kind === 'app' ? scope.appId : (i.appId ?? null);
    let tenantId = i.tenantId ?? null;
    if (appId) {
      if (!(await this.store.col('applications').findOne({ _id: appId as never }))) throw new VoiceError('not_found', 'application not found');
      if (tenantId && !(await this.store.col('tenants').findOne({ _id: tenantId as never, app_id: appId }))) throw new VoiceError('not_found', 'tenant not found');
    } else tenantId = null;
    if ((await this.flows().countDocuments({})) >= MAX_FLOWS) throw new VoiceError('limit_exceeded', `at most ${MAX_FLOWS} flows`);
    const t = this.now();
    const doc: IvrFlowDoc = {
      _id: randomUUID(),
      name,
      description: (i.description ?? '').slice(0, 300),
      app_id: appId,
      tenant_id: tenantId,
      languages: i.languages,
      default_language: i.defaultLanguage,
      draft: graph,
      draft_rev: 1,
      draft_updated_at: t,
      published_version: null,
      published_at: null,
      archived_at: null,
      created_at: t,
      updated_at: t,
    };
    try {
      await this.flows().insertOne(doc);
    } catch (e) {
      if (isDuplicateKey(e)) throw new VoiceError('conflict', 'a flow with this name already exists');
      throw e;
    }
    await this.log(actor, 'ivr.flow.created', doc._id, { name, appId }, meta);
    return this.detail(doc._id, scope);
  }

  async update(id: string, scope: FlowScope, i: { name?: string; description?: string }, actor: Actor, meta: Meta = {}): Promise<IvrFlowView> {
    const f = await this.getDoc(id, scope);
    const set: Record<string, unknown> = { updated_at: this.now() };
    if (i.name !== undefined) {
      const n = i.name.trim();
      if (n.length < 2 || n.length > 80) throw new VoiceError('validation_failed', 'the name needs 2 to 80 characters');
      set.name = n;
    }
    if (i.description !== undefined) set.description = i.description.slice(0, 300);
    try {
      await this.flows().updateOne({ _id: id }, { $set: set });
    } catch (e) {
      if (isDuplicateKey(e)) throw new VoiceError('conflict', 'a flow with this name already exists');
      throw e;
    }
    await this.log(actor, 'ivr.flow.updated', id, { name: set.name ?? f.name }, meta);
    return this.view(await this.getDoc(id, scope), (await this.routedDids([id])).get(id) ?? []);
  }

  async saveDraft(id: string, scope: FlowScope, graph: unknown, draftRev: number, actor: Actor, meta: Meta = {}): Promise<{ draftRev: number; issues: ValidationIssue[] }> {
    const f = await this.getDoc(id, scope);
    if (f.archived_at) throw new VoiceError('conflict', 'this flow is archived');
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) throw new VoiceError('validation_failed', 'the graph must be an object');
    if (Buffer.byteLength(JSON.stringify(graph), 'utf8') > MAX_GRAPH_BYTES) throw new VoiceError('validation_failed', `the graph is larger than ${MAX_GRAPH_BYTES / 1024} KB`);
    if (!checkKeys(graph)) throw new VoiceError('validation_failed', 'the graph contains a key that cannot be stored');
    const issues = await this.validate(f, graph);
    const parsed = IvrGraphSchema.safeParse(graph);
    const set: Record<string, unknown> = { draft: graph, draft_updated_at: this.now(), updated_at: this.now(), draft_errors: errorsOf(issues).length, draft_warnings: warningsOf(issues).length };
    if (parsed.success) {
      set.languages = parsed.data.languages;
      set.default_language = parsed.data.defaultLanguage;
    }
    const r = await this.flows().updateOne({ _id: id, draft_rev: draftRev }, { $set: set, $inc: { draft_rev: 1 } });
    if (r.matchedCount === 0) {
      const cur = await this.getDoc(id, scope);
      throw new VoiceError('draft_conflict', 'the draft was changed elsewhere; reload it', { draftRev: cur.draft_rev });
    }
    await this.log(actor, 'ivr.flow.draft_saved', id, { errors: errorsOf(issues).length, warnings: warningsOf(issues).length }, meta);
    return { draftRev: draftRev + 1, issues };
  }

  async validateOnly(id: string, scope: FlowScope, graph?: unknown): Promise<ValidationIssue[]> {
    const f = await this.getDoc(id, scope);
    return this.validate(f, graph === undefined ? f.draft : graph);
  }

  // ------------------------------------------------------------------------ publish, rollback, archive

  async publish(id: string, scope: FlowScope, i: { draftRev: number; note?: string; stepUpFresh: boolean }, actor: Actor, meta: Meta = {}): Promise<IvrVersionView> {
    const f = await this.getDoc(id, scope);
    if (f.archived_at) throw new VoiceError('conflict', 'this flow is archived');
    if (f.draft_rev !== i.draftRev) throw new VoiceError('draft_conflict', 'the draft was changed elsewhere; reload it', { draftRev: f.draft_rev });
    const issues = await this.validate(f, f.draft);
    if (errorsOf(issues).length) throw new VoiceError('graph_invalid', 'fix the errors before publishing', { issues });
    const graph = IvrGraphSchema.parse(f.draft);
    const external = hasExternalTransfer(graph);
    if (external && !i.stepUpFresh) throw new VoiceError('step_up_required', 'confirm your identity again to publish a flow that dials external numbers');
    // Every prompt must exist as a file whose content still hashes to its name.
    const { manifest, missing } = await this.prompts.manifest({ kind: 'ivr_flow', id }, graphPromptKeys(graph), graph.languages);
    const bad: { key: string; lang: string }[] = missing.filter((m) => m.lang === graph.defaultLanguage);
    for (const [key, byLang] of Object.entries(manifest)) {
      for (const [lang, sha] of Object.entries(byLang)) {
        if (!(await this.prompts.verifyAsset(sha))) {
          if (lang === graph.defaultLanguage) bad.push({ key, lang });
          delete byLang[lang]; // another language falls back to the default language at run time
        }
      }
    }
    if (bad.length) throw new VoiceError('prompt_missing', 'some prompts have no audio file', { missing: bad });
    const sha = createHash('sha256').update(JSON.stringify(graph)).digest('hex');
    let created: IvrVersionDoc | null = null;
    for (let attempt = 0; attempt < 4 && !created; attempt++) {
      try {
        created = await this.store.transaction(async (tx) => {
          const cur = await this.flows().findOne({ _id: id }, { session: tx });
          if (!cur || cur.archived_at || cur.draft_rev !== i.draftRev) throw new VoiceError('draft_conflict', 'the draft was changed elsewhere; reload it', { draftRev: cur?.draft_rev ?? 0 });
          const last = await this.versions().findOne({ flow_id: id }, { sort: { version: -1 }, session: tx });
          const doc: IvrVersionDoc = {
            _id: randomUUID(),
            flow_id: id,
            version: (last?.version ?? 0) + 1,
            graph,
            prompts: manifest,
            graph_sha256: sha,
            has_external_transfer: external,
            node_count: Object.keys(graph.nodes).length,
            created_at: this.now(),
            created_by: actor.id,
            note: (i.note ?? '').slice(0, 300),
          };
          await this.versions().insertOne(doc, { session: tx });
          await this.flows().updateOne({ _id: id }, { $set: { published_version: doc.version, published_at: doc.created_at, updated_at: doc.created_at } }, { session: tx });
          await this.audit.append(
            { actorType: auditType(actor), actorId: actor.id, action: 'ivr.flow.published', targetType: 'ivr_flow', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { flowId: id, version: doc.version, hasExternalTransfer: external } },
            tx,
          );
          return doc;
        });
      } catch (e) {
        if (!isDuplicateKey(e)) throw e; // a concurrent publish took this version number: try the next one
      }
    }
    if (!created) throw new VoiceError('conflict', 'could not publish; try again');
    return { version: created.version, createdAt: created.created_at.toISOString(), createdBy: created.created_by, note: created.note, nodeCount: created.node_count, languages: graph.languages, hasExternalTransfer: external, published: true };
  }

  async rollback(id: string, scope: FlowScope, version: number, stepUpFresh: boolean, actor: Actor, meta: Meta = {}): Promise<IvrFlowView> {
    const f = await this.getDoc(id, scope);
    if (f.archived_at) throw new VoiceError('conflict', 'this flow is archived');
    const v = await this.versions().findOne({ flow_id: id, version });
    if (!v) throw new VoiceError('not_found', 'version not found');
    if (v.has_external_transfer && !stepUpFresh) throw new VoiceError('step_up_required', 'confirm your identity again to publish a flow that dials external numbers');
    const t = this.now();
    await this.flows().updateOne({ _id: id }, { $set: { published_version: version, published_at: t, updated_at: t } });
    await this.log(actor, 'ivr.flow.rolled_back', id, { flowId: id, from: f.published_version, to: version, hasExternalTransfer: v.has_external_transfer }, meta);
    return this.view(await this.getDoc(id, scope), (await this.routedDids([id])).get(id) ?? []);
  }

  async archive(id: string, scope: FlowScope, archive: boolean, actor: Actor, meta: Meta = {}): Promise<IvrFlowView> {
    const f = await this.getDoc(id, scope);
    if (archive) {
      const routes = await this.store.col<DidRouteDoc>('did_routes').countDocuments({ 'target.flow_id': id });
      if (routes) throw new VoiceError('in_use', `${routes} number(s) are routed to this flow; remove the routes first`);
      // A published AI agent that hands over to this flow keeps it in use.
      const agents = await this.store.col<{ _id: string; published_version: number | null }>('ai_agents').find({ archived_at: null, published_version: { $ne: null } }, { projection: { published_version: 1 } }).toArray();
      if (agents.length) {
        const used = await this.store.col<{ agent_id: string; version: number }>('ai_agent_versions').findOne({
          $or: agents.map((a) => ({ agent_id: a._id, version: a.published_version })),
          'config.handover.target.flowId': id,
        } as never);
        if (used) throw new VoiceError('in_use', 'a published AI agent hands calls over to this flow');
      }
    }
    await this.flows().updateOne({ _id: id }, { $set: { archived_at: archive ? this.now() : null, updated_at: this.now() } });
    await this.log(actor, archive ? 'ivr.flow.archived' : 'ivr.flow.unarchived', id, { name: f.name }, meta);
    return this.view(await this.getDoc(id, scope), (await this.routedDids([id])).get(id) ?? []);
  }

  async versionDetail(id: string, scope: FlowScope, version: number) {
    const f = await this.getDoc(id, scope);
    const v = await this.versions().findOne({ flow_id: id, version });
    if (!v) throw new VoiceError('not_found', 'version not found');
    return {
      version: v.version,
      createdAt: v.created_at.toISOString(),
      createdBy: v.created_by,
      note: v.note,
      nodeCount: v.node_count,
      languages: v.graph.languages,
      hasExternalTransfer: v.has_external_transfer,
      published: f.published_version === v.version,
      graph: v.graph,
      prompts: v.prompts,
    };
  }

  async versionViews(id: string, scope: FlowScope): Promise<IvrVersionView[]> {
    return this.versionList(await this.getDoc(id, scope));
  }

  // ------------------------------------------------------------------------ export, import

  async exportFlow(id: string, scope: FlowScope, which: 'draft' | number) {
    const f = await this.getDoc(id, scope);
    let graph: unknown = f.draft;
    if (which !== 'draft') {
      const v = await this.versions().findOne({ flow_id: id, version: which });
      if (!v) throw new VoiceError('not_found', 'version not found');
      graph = v.graph;
    }
    const prompts = (await this.store.col<{ key: string; lang: string; text: string | null; source: string | null }>('voice_prompts').find({ owner_kind: 'ivr_flow', owner_id: id }).toArray()).map((p) => ({ key: p.key, lang: p.lang, text: p.text, source: p.source }));
    return { format: 'betazen-ivr' as const, schemaVersion: 1 as const, name: f.name, graph, prompts };
  }

  async importFlow(scope: FlowScope, doc: unknown, name: string | undefined, actor: Actor, meta: Meta = {}): Promise<IvrFlowDetail> {
    const Doc = z.object({
      format: z.literal('betazen-ivr'),
      schemaVersion: z.literal(1),
      name: z.string().min(2).max(80),
      graph: z.record(z.string(), z.unknown()),
      prompts: z.array(z.object({ key: z.string(), lang: z.string(), text: z.string().max(1000).nullable().optional(), source: z.string().nullable().optional() }).passthrough()).max(2000).optional(),
    });
    const d = Doc.safeParse(doc);
    if (!d.success) throw new VoiceError('validation_failed', 'this is not a BetaZen IVR export');
    if (!checkKeys(d.data.graph)) throw new VoiceError('validation_failed', 'the graph contains a key that cannot be stored');
    const g = IvrGraphSchema.safeParse(d.data.graph);
    const created = await this.create(scope, { name: name ?? d.data.name, languages: g.success ? g.data.languages : ['en'], defaultLanguage: g.success ? g.data.defaultLanguage : 'en' }, actor, meta);
    await this.saveDraft(created.id, scope, d.data.graph, created.draftRev, actor, meta);
    // Prompts that carry text become text-only rows (they still need an upload or a TTS run).
    let n = 0;
    for (const p of d.data.prompts ?? []) {
      if (!p.text || n >= 300) continue;
      try {
        await this.prompts.create({ ownerKind: 'ivr_flow', ownerId: created.id, key: p.key, lang: p.lang, text: p.text }, actor, meta);
        n++;
      } catch {
        /* an invalid key or language in the file is skipped */
      }
    }
    return this.detail(created.id, scope);
  }

  // ------------------------------------------------------------------------ run-time loading (pinned versions)

  /** Published version of a flow for a call, or the validated draft with a manifest (version 0) for a test call. Null when it cannot run. */
  async loadForRun(flowId: string, o: { draft?: boolean; version?: number } = {}): Promise<PinnedFlow | null> {
    const f = await this.flows().findOne({ _id: flowId });
    if (!f || f.archived_at) return null;
    if (o.draft) {
      const issues = await this.validate(f, f.draft);
      if (errorsOf(issues).length) return null;
      const graph = IvrGraphSchema.parse(f.draft);
      const { manifest } = await this.prompts.manifest({ kind: 'ivr_flow', id: flowId }, graphPromptKeys(graph), graph.languages);
      return { flowId, name: f.name, appId: f.app_id, version: 0, graph, manifest };
    }
    const want = o.version ?? f.published_version;
    if (want === null || want === undefined || (o.version === undefined && f.published_version === null)) return null;
    const v = await this.versions().findOne({ flow_id: flowId, version: want });
    return v ? { flowId, name: f.name, appId: f.app_id, version: v.version, graph: v.graph, manifest: v.prompts } : null;
  }

  async isRunnable(flowId: string): Promise<boolean> {
    const f = await this.flows().findOne({ _id: flowId }, { projection: { archived_at: 1, published_version: 1 } });
    return !!f && !f.archived_at && f.published_version !== null;
  }

  // ------------------------------------------------------------------------ simulation

  async simulate(id: string, scope: FlowScope, i: { source: 'draft' | number; caller?: string; did?: string | null; at?: string; inputs: SimInput[] }): Promise<SimulationResult> {
    const f = await this.getDoc(id, scope);
    if (i.inputs.length > 100) throw new VoiceError('validation_failed', 'at most 100 scripted inputs');
    let graph: unknown = f.draft;
    if (i.source !== 'draft') {
      const v = await this.versions().findOne({ flow_id: id, version: i.source });
      if (!v) throw new VoiceError('not_found', 'version not found');
      graph = v.graph;
    }
    const parsed = IvrGraphSchema.safeParse(graph);
    if (!parsed.success) throw new VoiceError('graph_invalid', 'fix the graph before simulating it', { issues: await this.validate(f, graph) });
    const at = i.at ? new Date(i.at) : this.now();
    if (Number.isNaN(at.getTime())) throw new VoiceError('validation_failed', 'invalid time');
    return simulateGraph(parsed.data, await this.settings(), { caller: i.caller ?? '+910000000000', did: i.did ?? null, at, inputs: i.inputs });
  }

  // ------------------------------------------------------------------------ runs

  private runView(r: IvrRunDoc, names: Map<string, string>): IvrRunView {
    return {
      sessionId: r._id,
      flowId: r.flow_id,
      flowName: names.get(r.flow_id) ?? '',
      version: r.version,
      startedAt: r.started_at.toISOString(),
      endedAt: iso(r.ended_at),
      outcome: r.outcome,
      lang: r.lang ?? '',
      steps: r.steps ?? r.path.length,
      path: r.path.map((p) => ({ node: p.node, type: p.type, at: p.at.toISOString() })),
      error: r.error ?? null,
    };
  }

  async listRuns(scope: FlowScope, q: { flowId?: string; outcome?: string; cursor?: string; limit: number }): Promise<{ runs: IvrRunView[]; nextCursor: string | null }> {
    const and: Record<string, unknown>[] = [];
    if (scope.kind === 'app') {
      const own = (await this.flows().find({ app_id: scope.appId }, { projection: { _id: 1 } }).toArray()).map((f) => f._id);
      and.push({ flow_id: { $in: own } });
    }
    if (q.flowId) and.push({ flow_id: q.flowId });
    if (q.outcome) and.push({ outcome: q.outcome === 'running' ? null : q.outcome });
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new VoiceError('validation_failed', 'invalid cursor');
      and.push({ $or: [{ started_at: { $lt: c.t } }, { started_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.runs().find(and.length ? { $and: and } : {}, { sort: { started_at: -1, _id: -1 }, limit: q.limit + 1 }).toArray();
    const page = rows.slice(0, q.limit);
    const names = new Map((await this.flows().find({ _id: { $in: [...new Set(page.map((r) => r.flow_id))] } }, { projection: { name: 1 } }).toArray()).map((f) => [f._id, f.name]));
    const last = page[page.length - 1];
    return { runs: page.map((r) => this.runView(r, names)), nextCursor: rows.length > q.limit && last ? encodeCursor(last.started_at, last._id) : null };
  }

  async getRun(sessionId: string): Promise<IvrRunView> {
    const r = await this.runs().findOne({ _id: sessionId });
    if (!r) throw new VoiceError('not_found', 'run not found');
    const f = await this.flows().findOne({ _id: r.flow_id }, { projection: { name: 1 } });
    return this.runView(r, new Map(f ? [[f._id, f.name]] : []));
  }
}

function encodeCursor(t: Date, id: string): string {
  return Buffer.from(`${t.getTime()}|${id}`).toString('base64url');
}
function decodeCursor(c: string): { t: Date; id: string } | null {
  try {
    const [ms, id] = Buffer.from(c, 'base64url').toString().split('|');
    const n = Number(ms);
    return Number.isFinite(n) && id ? { t: new Date(n), id } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------- simulator

export function engineLimits(graph: IvrGraph, settings: IvrSettings): EngineEnv['limits'] {
  const l = graph.limits ?? {};
  return {
    maxSteps: Math.min(l.maxSteps ?? settings.maxStepsPerCall, settings.maxStepsPerCall),
    maxVisits: Math.min(l.maxVisitsPerNode ?? settings.maxVisitsPerNode, settings.maxVisitsPerNode),
    maxMs: Math.min(l.maxMinutes ?? settings.maxCallMinutes, settings.maxCallMinutes) * 60_000,
  };
}

/** The values an API tool node declares as outputs, filled with a fixed text so conditions after it can be tried. */
function simVars(graph: IvrGraph, node: string | null): Record<string, string> {
  const n = node ? graph.nodes[node] : undefined;
  return n?.type === 'api_tool' ? Object.fromEntries((n.outputs ?? []).map((o) => [o, 'simulated'])) : {};
}

/** Runs the pure engine against scripted inputs. No Asterisk, no files, no database; digit values are never echoed. */
export function simulateGraph(graph: IvrGraph, settings: IvrSettings, o: { caller: string; did: string | null; at: Date; inputs: SimInput[] }): SimulationResult {
  const env: EngineEnv = { graph, caller: o.caller, did: o.did, nowMs: o.at.getTime(), limits: engineLimits(graph, settings), media: (key, lang) => `sim:${key}:${lang}` };
  const steps: SimulationResult['steps'] = [];
  const queue = [...o.inputs];
  let state: EngineState = initialState(env);
  let nodeCur = '';
  let typeCur = '';
  let end: SimulationResult['end'] | null = null;
  const pending: EngineInput[] = [{ t: 'start' }];
  /** A task node continues with the scripted result, or succeeds when none is scripted. */
  const scripted = (id: number): void => {
    const nx = queue[0];
    const ok = nx && 'task' in nx ? (queue.shift() as { task: 'ok' | 'failed' }).task === 'ok' : true;
    pending.push({ t: 'task', id, ok, ...(ok ? { vars: simVars(graph, state.node) } : {}) });
  };
  let guard = 0;
  const push = (action: string, prompt: string | null = null, detail: string | null = null) => steps.push({ node: nodeCur, type: typeCur, action, lang: state.lang, prompt, detail });

  while (!end && guard++ < 2000) {
    const input = pending.shift();
    if (!input) {
      // Idle: the engine waits for the caller (timer or digit) or for a dial result.
      const next = queue.shift();
      if (!next) {
        end = { reason: 'awaiting_input', detail: state.node ? `waiting at "${state.node}"` : null };
        break;
      }
      if ('digit' in next) pending.push({ t: 'digit', d: next.digit });
      else if ('timeout' in next) {
        if (state.timer) pending.push({ t: 'timer', token: state.timer });
        else push('ignored', null, 'timeout: no timer was running');
      } else if ('dial' in next) pending.push({ t: 'dial', result: next.dial });
      else if ('task' in next) pending.push({ t: 'task', id: state.task ?? 0, ok: next.task === 'ok', ...(next.task === 'ok' ? { vars: simVars(graph, state.node) } : {}) });
      else pending.push({ t: 'mode', outcome: next.mode });
      continue;
    }
    const r = step(state, input, env);
    state = r.state;
    for (const a of r.actions) {
      switch (a.a) {
        case 'log':
          nodeCur = a.node;
          typeCur = a.type;
          push('enter');
          break;
        case 'play': {
          push('play', a.keys.join(', '));
          // A scripted digit during an interruptible prompt interrupts it (barge-in); otherwise the prompt plays to the end.
          const nx = queue[0];
          if (state.interruptible && nx && 'digit' in nx) pending.unshift({ t: 'digit', d: (queue.shift() as { digit: string }).digit });
          else pending.push({ t: 'playback', id: a.id, ok: true });
          break;
        }
        case 'stopPlayback':
          push('stop_prompt');
          break;
        case 'setTimer':
          push('wait', null, `${Math.round(a.ms / 1000)} s`);
          break;
        case 'ringback':
          push(a.on ? 'ringback_on' : 'ringback_off', null, a.kind);
          break;
        case 'dial':
          push('dial', null, `${a.target.kind}, ring ${a.timeoutSec} s`);
          break;
        case 'dialGroup':
          push('dial_group', null, `${a.mode === 'all' ? 'conference' : 'queue'} of ${a.targets.length}, ring ${a.timeoutSec} s`);
          break;
        case 'apiTool':
          push('api_tool', null, `${a.tool} (${Object.keys(a.params).length} parameters, no call is made)`);
          scripted(a.id);
          break;
        case 'callback':
          push('callback', null, `in ${a.delayMinutes} min (no request is stored)`);
          scripted(a.id);
          break;
        case 'voicemailStart':
          push('voicemail_record', null, `up to ${a.maxSec} s (nothing is recorded)`);
          break;
        case 'voicemailStop':
          push('voicemail_stop');
          scripted(a.id);
          break;
        case 'startAi':
          push('start_ai', null, a.agentId);
          // A scripted `mode` input continues after the agent; otherwise the simulation ends here.
          if (!(queue[0] && 'mode' in queue[0])) end = { reason: 'ai_agent', detail: 'the AI agent takes over (not simulated)' };
          break;
        case 'startTranslation':
          push('start_translation', null, a.translatorId);
          break;
        case 'setMode':
          push('human');
          break;
        case 'hangup':
          push('hangup', null, a.reason);
          break;
        case 'end': {
          const m: Record<string, SimulationResult['end']['reason']> = { transferred: 'transfer', translation: 'transfer', ai: 'ai_agent', hangup: 'hangup', caller_hangup: 'hangup', limit: 'limit', error: 'error' };
          end = { reason: m[a.outcome] ?? 'hangup', detail: a.outcome };
          break;
        }
        default:
          break;
      }
    }
  }
  return { steps, end: end ?? { reason: 'limit', detail: 'simulation stopped' } };
}

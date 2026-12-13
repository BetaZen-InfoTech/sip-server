import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { Actor, PromptStore } from '../voice/contracts';
import { MAX_CONFIG_BYTES, TranslatorConfigSchema, VoiceAgentConfigSchema, languagesOf, promptTexts, providerIdsOf, type AgentConfig, type TranslatorConfig, type VoiceAgentConfig } from './agent-model';
import type { ResolvedAgent } from './contracts';
import { aiCol, isDup } from './db';
import type { DisclosureService } from './disclosure.service';
import { AiError } from './errors';
import type { ProviderService } from './provider.service';

export interface AiAgentDoc {
  _id: string;
  kind: 'voice_agent' | 'translator';
  name: string;
  description?: string;
  app_id: string | null;
  tenant_id: string | null;
  draft: Record<string, unknown>;
  draft_rev: number;
  draft_updated_at?: Date;
  published_version: number | null;
  published_at?: Date | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
export interface AiAgentVersionDoc {
  _id: string;
  agent_id: string;
  version: number;
  kind: 'voice_agent' | 'translator';
  config: AgentConfig;
  prompts: Record<string, Record<string, string>>;
  provider_ids: string[];
  created_at: Date;
  created_by: string;
  note: string;
  has_external_handover?: boolean;
  /** Phase 13: the owner-approved disclosure template this version's texts came from (null: owner free text). */
  disclosure_template?: { id: string; version: number } | null;
}

export interface Issue { severity: 'error' | 'warning'; code: string; nodeId: null; path: string; message: string }

export interface AiAgentView {
  id: string;
  kind: 'voice_agent' | 'translator';
  name: string;
  appId: string | null;
  tenantId: string | null;
  draftRev: number;
  publishedVersion: number | null;
  archived: boolean;
  errorCount: number;
  warningCount: number;
  languages: string[];
  providerIds: string[];
  createdAt: string;
  updatedAt: string;
}
export interface AiAgentVersionView {
  version: number;
  createdAt: string;
  createdBy: string;
  note: string;
  published: boolean;
  providerIds: string[];
  hasExternalHandover: boolean;
}
export interface AiAgentDetail extends AiAgentView {
  config: Record<string, unknown>;
  issues: Issue[];
  versions: AiAgentVersionView[];
  hasExternalHandover: boolean;
}

export const CreateAgentInput = z.object({ kind: z.enum(['voice_agent', 'translator']), name: z.string().trim().min(2).max(80), appId: z.string().max(64).nullable().optional(), tenantId: z.string().max(64).nullable().optional() }).strict();
const MAX_AGENTS = 200;

export function hasExternalHandover(c: Record<string, unknown>): boolean {
  const t = (c as { handover?: { target?: { kind?: string } | null } }).handover?.target;
  return t?.kind === 'external';
}

export interface LoadedAgent {
  doc: AiAgentDoc;
  version: number | 'draft';
  config: AgentConfig;
  prompts: Record<string, Record<string, string>>;
  /** The approved disclosure template behind the texts (null: owner free text). */
  disclosureTemplate: { id: string; version: number } | null;
}

export class AgentService {
  private disclosure: DisclosureService | null = null;
  useDisclosure(d: DisclosureService): void {
    this.disclosure = d;
  }

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly providers: ProviderService,
    private readonly prompts: PromptStore,
    private readonly now: () => Date,
  ) {}

  private agents() {
    return aiCol<AiAgentDoc>(this.store, 'ai_agents');
  }
  private versions() {
    return aiCol<AiAgentVersionDoc>(this.store, 'ai_agent_versions');
  }

  /** The panel's list shape. Counts come from validating the draft. */
  async view(d: AiAgentDoc, issues?: Issue[]): Promise<AiAgentView> {
    const list = issues ?? (await this.validate(d.draft, { appId: d.app_id, tenantId: d.tenant_id, kind: d.kind, forPublish: false }));
    const parsed = (d.kind === 'voice_agent' ? VoiceAgentConfigSchema : TranslatorConfigSchema).safeParse(d.draft);
    return {
      id: d._id, kind: d.kind, name: d.name, appId: d.app_id, tenantId: d.tenant_id, draftRev: d.draft_rev, publishedVersion: d.published_version, archived: d.archived_at !== null,
      errorCount: list.filter((i) => i.severity === 'error').length, warningCount: list.filter((i) => i.severity === 'warning').length,
      languages: parsed.success ? languagesOf(parsed.data as AgentConfig) : [], providerIds: parsed.success ? providerIdsOf(parsed.data as AgentConfig) : [],
      createdAt: d.created_at.toISOString(), updatedAt: d.updated_at.toISOString(),
    };
  }

  async getDoc(id: string, scope?: { appId: string | null }): Promise<AiAgentDoc> {
    const d = await this.agents().findOne({ _id: id });
    if (!d || (scope && d.app_id !== scope.appId)) throw new AiError('not_found', 'agent not found');
    return d;
  }

  async list(f: { kind?: 'voice_agent' | 'translator'; appId?: string | null; includeArchived?: boolean }): Promise<AiAgentView[]> {
    const q: Record<string, unknown> = {};
    if (f.kind) q.kind = f.kind;
    if (f.appId !== undefined) q.app_id = f.appId;
    if (!f.includeArchived) q.archived_at = null;
    const docs = await this.agents().find(q, { sort: { name: 1 }, limit: 500 }).toArray();
    return Promise.all(docs.map((d) => this.view(d)));
  }

  private template(kind: 'voice_agent' | 'translator'): Record<string, unknown> {
    return kind === 'voice_agent'
      ? { kind, instructions: '', knowledge: '', greeting: '', languages: { default: 'en', supported: ['en'], respondInCallerLanguage: false }, disclosure: { en: 'This call is handled by an AI assistant.' } }
      : { kind, agentLanguage: 'en', partyLanguage: { mode: 'fixed', lang: 'hi' }, glossary: [], disclosure: { en: 'This call is being translated by an AI interpreter.', hi: 'यह कॉल AI दुभाषिए द्वारा अनुवादित की जा रही है।' } };
  }

  async create(raw: unknown, actor: Actor, meta: RequestMeta = {}): Promise<AiAgentDetail> {
    const p = CreateAgentInput.safeParse(raw);
    if (!p.success) throw new AiError('validation_failed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const i = p.data;
    if ((await this.agents().countDocuments({})) >= MAX_AGENTS) throw new AiError('conflict', 'the limit of 200 agents and translators is reached');
    const now = this.now();
    const doc: AiAgentDoc = { _id: randomUUID(), kind: i.kind, name: i.name, app_id: i.appId ?? null, tenant_id: i.tenantId ?? null, draft: this.template(i.kind), draft_rev: 1, draft_updated_at: now, published_version: null, archived_at: null, created_at: now, updated_at: now };
    try {
      await this.agents().insertOne(doc);
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'an agent with this name exists');
      throw e;
    }
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: 'ai.agent.created', targetType: 'ai_agent', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { kind: doc.kind, name: doc.name, appId: doc.app_id } });
    return this.detail(doc, doc.app_id);
  }

  async detail(doc: AiAgentDoc, appScope: string | null): Promise<AiAgentDetail> {
    const issues = await this.validate(doc.draft, { appId: appScope ?? doc.app_id, tenantId: doc.tenant_id, kind: doc.kind, forPublish: false });
    const versions = (await this.versions().find({ agent_id: doc._id }, { sort: { version: -1 }, limit: 200 }).toArray()).map((v) => AgentService.versionView(v, doc.published_version));
    return { ...(await this.view(doc, issues)), config: doc.draft, issues, versions, hasExternalHandover: hasExternalHandover(doc.draft) };
  }

  async rename(id: string, name: string, scope?: { appId: string | null }): Promise<AiAgentView> {
    await this.getDoc(id, scope);
    if (typeof name !== 'string' || name.trim().length < 2 || name.length > 80) throw new AiError('validation_failed', 'name must be 2-80 characters');
    try {
      await this.agents().updateOne({ _id: id }, { $set: { name: name.trim(), updated_at: this.now() } });
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'an agent with this name exists');
      throw e;
    }
    return this.view(await this.getDoc(id));
  }

  async saveDraft(id: string, config: unknown, draftRev: number, actor: Actor, scope?: { appId: string | null }, meta: RequestMeta = {}): Promise<{ draftRev: number; issues: Issue[] }> {
    const doc = await this.getDoc(id, scope);
    if (doc.archived_at) throw new AiError('conflict', 'the agent is archived');
    if (!config || typeof config !== 'object' || Array.isArray(config) || (config as { kind?: unknown }).kind !== doc.kind) throw new AiError('validation_failed', `config must be an object with kind "${doc.kind}"`);
    if (Buffer.byteLength(JSON.stringify(config)) > MAX_CONFIG_BYTES) throw new AiError('validation_failed', 'the configuration is larger than 96 KB');
    const r = await this.agents().findOneAndUpdate({ _id: id, draft_rev: draftRev }, { $set: { draft: config as Record<string, unknown>, draft_updated_at: this.now(), updated_at: this.now() }, $inc: { draft_rev: 1 } }, { returnDocument: 'after' });
    if (!r) throw new AiError('draft_conflict', 'the draft was changed elsewhere', { draftRev: doc.draft_rev });
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: 'ai.agent.draft_saved', targetType: 'ai_agent', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { draftRev: r.draft_rev } });
    return { draftRev: r.draft_rev, issues: await this.validate(r.draft, { appId: r.app_id, tenantId: r.tenant_id, kind: r.kind, forPublish: false }) };
  }

  // ------------------------------------------------------------------ validation

  async validate(config: unknown, ctx: { appId: string | null; tenantId?: string | null; kind: 'voice_agent' | 'translator'; forPublish: boolean }): Promise<Issue[]> {
    const issues: Issue[] = [];
    const schema = ctx.kind === 'voice_agent' ? VoiceAgentConfigSchema : TranslatorConfigSchema;
    const parsed = schema.safeParse(config);
    if (!parsed.success) {
      return parsed.error.issues.map((i) => ({ severity: 'error' as const, code: 'schema', nodeId: null, path: i.path.join('.'), message: i.message }));
    }
    const c = await this.effectiveConfig(parsed.data as AgentConfig, issues);
    // providers and capabilities
    const need: { path: string; id: string; cap: 'realtime' | 'stt' | 'tts' | 'llm' | 'translate' }[] = [];
    if (c.kind === 'translator') {
      need.push({ path: 'stt', id: c.stt.providerId, cap: 'stt' }, { path: 'translate', id: c.translate.providerId, cap: 'translate' }, { path: 'tts', id: c.tts.providerId, cap: 'tts' });
      for (const [p, s] of [['stt', c.stt], ['translate', c.translate], ['tts', c.tts]] as const) if (s.fallback) need.push({ path: `${p}.fallback`, id: s.fallback.providerId, cap: p === 'translate' ? 'translate' : p });
    } else if (c.pipeline.type === 'realtime') {
      need.push({ path: 'pipeline', id: c.pipeline.providerId, cap: 'realtime' });
      const f = c.pipeline.cascadeFallback;
      if (f) need.push({ path: 'pipeline.cascadeFallback.stt', id: f.stt.providerId, cap: 'stt' }, { path: 'pipeline.cascadeFallback.llm', id: f.llm.providerId, cap: 'llm' }, { path: 'pipeline.cascadeFallback.tts', id: f.tts.providerId, cap: 'tts' });
    } else {
      need.push({ path: 'pipeline.stt', id: c.pipeline.stt.providerId, cap: 'stt' }, { path: 'pipeline.llm', id: c.pipeline.llm.providerId, cap: 'llm' }, { path: 'pipeline.tts', id: c.pipeline.tts.providerId, cap: 'tts' });
    }
    for (const n of need) {
      try {
        await this.providers.resolve(n.cap, n.id, ctx.appId);
      } catch (e) {
        if (!(e instanceof AiError)) throw e;
        const code = e.code === 'not_found' ? 'provider_not_found' : e.code;
        const sev = e.code === 'provider_key_missing' && !ctx.forPublish ? 'warning' : 'error';
        issues.push({ nodeId: null, severity: sev, code, path: n.path, message: e.message });
      }
    }
    // languages
    const langs = c.kind === 'voice_agent' ? c.languages.supported : languagesOf(c);
    if (c.kind === 'voice_agent') {
      if (!c.languages.supported.includes(c.languages.default)) issues.push({ nodeId: null, severity: 'error', code: 'language_invalid', path: 'languages.default', message: 'the default language must be one of the supported languages' });
      if (!c.disclosure[c.languages.default]) issues.push({ nodeId: null, severity: 'error', code: 'disclosure_missing', path: 'disclosure', message: `a disclosure text for the default language (${c.languages.default}) is required` });
      for (const l of c.languages.supported) if (!c.disclosure[l]) issues.push({ nodeId: null, severity: 'warning', code: 'disclosure_missing', path: `disclosure.${l}`, message: `no disclosure text for ${l}; the default language is spoken instead` });
      if (!c.instructions.trim()) issues.push({ nodeId: null, severity: ctx.forPublish ? 'error' : 'warning', code: 'schema', path: 'instructions', message: 'instructions are empty' });
      if (c.handover.target) issues.push(...(await this.checkTarget(c.handover.target, ctx.appId, ctx.tenantId ?? null)));
      else if ((c.tools.handover || c.handover.onBudget === 'handover' || c.handover.onProviderFailure === 'handover') && ctx.forPublish) issues.push({ nodeId: null, severity: 'warning', code: 'handover_target_invalid', path: 'handover.target', message: 'no handover target is set; a handover will end the call after the unavailable message' });
    } else {
      const need2 = [c.agentLanguage, c.partyLanguage.mode === 'fixed' ? c.partyLanguage.lang : c.partyLanguage.default];
      for (const l of need2) if (!c.disclosure[l]) issues.push({ nodeId: null, severity: 'error', code: 'disclosure_missing', path: `disclosure.${l}`, message: `a disclosure text for ${l} is required` });
      if (c.partyLanguage.mode === 'auto' && !c.partyLanguage.candidates.includes(c.partyLanguage.default)) issues.push({ nodeId: null, severity: 'error', code: 'language_invalid', path: 'partyLanguage.default', message: 'the default must be one of the candidates' });
      if (c.glossary.length > 0) {
        try {
          const d = await this.providers.resolve('translate', c.translate.providerId, ctx.appId);
          if (d.kind === 'google_translate') issues.push({ nodeId: null, severity: 'warning', code: 'glossary_ignored', path: 'glossary', message: 'Google Cloud Translation ignores the glossary; use an OpenAI or Gemini translation stage' });
        } catch {
          /* reported above */
        }
      }
    }
    void langs;
    return issues;
  }

  /** With a disclosure template the template's texts are the disclosure (ADR-65); a missing, unapproved or too narrow template is an error. */
  private async effectiveConfig(c: AgentConfig, issues: Issue[]): Promise<AgentConfig> {
    if (!c.disclosureTemplateId) return c;
    const t = this.disclosure ? await this.disclosure.findApproved(c.disclosureTemplateId) : null;
    if (!t) {
      issues.push({ nodeId: null, severity: 'error', code: 'disclosure_template_invalid', path: 'disclosureTemplateId', message: 'the disclosure template does not exist or is not approved' });
      return c;
    }
    const need = c.kind === 'voice_agent' ? c.languages.supported : [c.agentLanguage, c.partyLanguage.mode === 'fixed' ? c.partyLanguage.lang : c.partyLanguage.default];
    const missing = need.filter((l) => !t.texts[l]);
    if (missing.length) issues.push({ nodeId: null, severity: 'error', code: 'disclosure_template_languages', path: 'disclosureTemplateId', message: `the template has no text for: ${missing.join(', ')}` });
    return { ...c, disclosure: t.texts } as AgentConfig;
  }

  private async checkTarget(t: NonNullable<VoiceAgentConfig['handover']['target']>, appId: string | null, tenantId: string | null = null): Promise<Issue[]> {
    const bad = (code: string, message: string): Issue[] => [{ nodeId: null, severity: 'error', code, path: 'handover.target', message }];
    if (t.kind === 'external') {
      if (appId) return bad('target_not_allowed', 'an application agent cannot hand over to an external number');
      const trunk = await aiCol(this.store, 'sip_trunks').findOne({ _id: t.trunkId as never }, { projection: { _id: 1 } });
      if (!trunk) return bad('handover_target_invalid', 'the trunk does not exist');
      const pre = await aiCol<{ _id: string; value?: { externalPrefixes?: string[] } }>(this.store, 'server_settings').findOne({ _id: 'ivr.limits' });
      const prefixes = pre?.value?.externalPrefixes ?? ['+91'];
      if (!prefixes.some((p) => t.number.startsWith(p))) return bad('handover_target_invalid', `the number must start with one of: ${prefixes.join(', ')}`);
      return [];
    }
    if (t.kind === 'endpoint') {
      const ep = await aiCol<{ _id: string; app_id?: string | null }>(this.store, 'sip_endpoints').findOne({ _id: t.endpointId });
      if (!ep) return bad('handover_target_invalid', 'the endpoint does not exist');
      if (appId === null ? ep.app_id : ep.app_id !== appId) return bad('target_not_allowed', 'the endpoint belongs to an application');
      return [];
    }
    if (t.kind === 'voice_account') {
      const va = await aiCol<{ _id: string; app_id: string; tenant_id?: string | null }>(this.store, 'voice_accounts').findOne({ _id: t.voiceAccountId });
      if (!va) return bad('handover_target_invalid', 'the voice account does not exist');
      if (appId && va.app_id !== appId) return bad('target_not_allowed', 'the voice account belongs to another application');
      if (tenantId && va.tenant_id !== tenantId) return bad('target_not_allowed', 'the voice account belongs to another tenant');
      return [];
    }
    const flow = await aiCol<{ _id: string; app_id: string | null; published_version: number | null; archived_at: Date | null }>(this.store, 'ivr_flows').findOne({ _id: t.flowId });
    if (!flow || flow.archived_at) return bad('handover_target_invalid', 'the IVR flow does not exist');
    if (flow.published_version === null) return bad('handover_target_invalid', 'the IVR flow is not published');
    if (appId && flow.app_id !== appId) return bad('target_not_allowed', 'the IVR flow belongs to another owner');
    return [];
  }

  // ------------------------------------------------------------------ versions

  /** Publishes the draft: validates, synthesizes the prompts, inserts the immutable version. */
  async publish(id: string, draftRev: number, note: string | undefined, actor: Actor, scope?: { appId: string | null }, meta: RequestMeta = {}): Promise<AiAgentVersionView> {
    const doc = await this.getDoc(id, scope);
    if (doc.archived_at) throw new AiError('conflict', 'the agent is archived');
    if (doc.draft_rev !== draftRev) throw new AiError('draft_conflict', 'the draft was changed elsewhere', { draftRev: doc.draft_rev });
    const issues = await this.validate(doc.draft, { appId: doc.app_id, tenantId: doc.tenant_id, kind: doc.kind, forPublish: true });
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length) {
      const tplIssue = errors.find((i) => i.code.startsWith('disclosure_template'));
      if (tplIssue) throw new AiError('validation_failed', tplIssue.message, { path: 'disclosureTemplateId', issues });
      const key = errors.find((i) => i.code === 'provider_key_missing');
      throw new AiError(key ? 'provider_key_missing' : 'graph_invalid', key ? key.message : 'the configuration has errors', { issues });
    }
    let config = (doc.kind === 'voice_agent' ? VoiceAgentConfigSchema : TranslatorConfigSchema).parse(doc.draft) as AgentConfig;
    // Disclosure (ADR-65): a template's texts are copied into the version; an application agent may only speak approved wording.
    let tpl: { id: string; version: number } | null = null;
    if (config.disclosureTemplateId) {
      const t = this.disclosure ? await this.disclosure.findApproved(config.disclosureTemplateId) : null;
      if (!t) throw new AiError('validation_failed', 'the disclosure template does not exist or is not approved', { path: 'disclosureTemplateId' });
      config = { ...config, disclosure: t.texts } as AgentConfig;
      tpl = { id: t._id, version: t.version };
    } else if (doc.app_id !== null && this.disclosure && (await this.disclosure.settings()).requireTemplateForApps) {
      const m = await this.disclosure.approvedMatching(config.disclosure);
      if (!m) throw new AiError('disclosure_not_approved', 'an application agent may only use an owner-approved disclosure template (or its exact text)', { path: 'disclosureTemplateId' });
      tpl = { id: m._id, version: m.version };
    }
    // Text-to-speech provider for the spoken notices.
    const tts = this.noticeVoice(config);
    const texts = promptTexts(config);
    const owner = { kind: 'ai_agent' as const, id };
    const langsByKey: Record<string, string[]> = {};
    for (const [key, byLang] of Object.entries(texts)) {
      langsByKey[key] = Object.keys(byLang);
      for (const [lang, text] of Object.entries(byLang)) {
        try {
          await this.prompts.synthesizeText(owner, key, lang, text, tts, actor);
        } catch (e) {
          if (e instanceof AiError) throw e;
          const code = (e as { code?: string }).code;
          if (code === 'provider_key_missing') throw new AiError('provider_key_missing', (e as Error).message);
          throw e;
        }
      }
    }
    const langs = [...new Set(Object.values(langsByKey).flat())];
    const { manifest, missing } = await this.prompts.manifest(owner, Object.keys(texts), langs);
    const need = missing.filter((m) => texts[m.key]?.[m.lang] !== undefined);
    if (need.length) throw new AiError('prompt_missing', 'some notices could not be generated', { missing: need });
    const last = await this.versions().find({ agent_id: id }, { sort: { version: -1 }, limit: 1 }).next();
    const version = (last?.version ?? 0) + 1;
    const external = hasExternalHandover(config as unknown as Record<string, unknown>);
    const vdoc: AiAgentVersionDoc = { _id: randomUUID(), agent_id: id, version, kind: doc.kind, config, prompts: manifest, provider_ids: providerIdsOf(config), created_at: this.now(), created_by: actor.id, note: (note ?? '').slice(0, 300), has_external_handover: external, disclosure_template: tpl };
    try {
      await this.versions().insertOne(vdoc);
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'another publish was faster; retry');
      throw e;
    }
    await this.agents().updateOne({ _id: id }, { $set: { published_version: version, published_at: this.now(), updated_at: this.now() } });
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: 'ai.agent.published', targetType: 'ai_agent', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { version, hasExternalHandover: external, disclosureTemplate: tpl, sha: createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16) } });
    return AgentService.versionView(vdoc, version);
  }

  private noticeVoice(c: AgentConfig): { providerId: string; voice?: string; model?: string } {
    if (c.kind === 'translator') return { providerId: c.tts.providerId, voice: c.tts.voice, model: c.tts.model };
    if (c.pipeline.type === 'cascade') return { providerId: c.pipeline.tts.providerId, voice: c.pipeline.tts.voice, model: c.pipeline.tts.model };
    const f = c.pipeline.cascadeFallback;
    return f ? { providerId: f.tts.providerId, voice: f.tts.voice, model: f.tts.model } : { providerId: c.pipeline.providerId, voice: c.pipeline.voice };
  }

  static versionView(v: AiAgentVersionDoc, published: number | null = null): AiAgentVersionView {
    return { version: v.version, note: v.note, createdAt: v.created_at.toISOString(), createdBy: v.created_by, published: published === v.version, providerIds: v.provider_ids, hasExternalHandover: v.has_external_handover === true };
  }

  async listVersions(id: string, scope?: { appId: string | null }): Promise<AiAgentVersionView[]> {
    const doc = await this.getDoc(id, scope);
    return (await this.versions().find({ agent_id: id }, { sort: { version: -1 }, limit: 200 }).toArray()).map((v) => AgentService.versionView(v, doc.published_version));
  }
  async getVersion(id: string, version: number, scope?: { appId: string | null }): Promise<AiAgentVersionView & { config: AgentConfig; prompts: Record<string, Record<string, string>> }> {
    const doc = await this.getDoc(id, scope);
    const v = await this.versions().findOne({ agent_id: id, version });
    if (!v) throw new AiError('not_found', 'version not found');
    return { ...AgentService.versionView(v, doc.published_version), config: v.config, prompts: v.prompts };
  }

  async rollback(id: string, version: number, actor: Actor, scope?: { appId: string | null }, meta: RequestMeta = {}): Promise<AiAgentView> {
    const doc = await this.getDoc(id, scope);
    if (doc.archived_at) throw new AiError('conflict', 'the agent is archived');
    const v = await this.versions().findOne({ agent_id: id, version });
    if (!v) throw new AiError('not_found', 'version not found');
    await this.agents().updateOne({ _id: id }, { $set: { published_version: version, published_at: this.now(), updated_at: this.now() } });
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: 'ai.agent.rolled_back', targetType: 'ai_agent', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { version, hasExternalHandover: v.has_external_handover === true } });
    return this.view(await this.getDoc(id));
  }

  async setArchived(id: string, archived: boolean, actor: Actor, scope?: { appId: string | null }, meta: RequestMeta = {}): Promise<AiAgentView> {
    await this.getDoc(id, scope);
    if (archived) {
      const routed = await aiCol(this.store, 'did_routes').countDocuments({ 'target.agent_id': id });
      if (routed > 0) throw new AiError('in_use', 'a number is routed to this agent');
    }
    await this.agents().updateOne({ _id: id }, { $set: { archived_at: archived ? this.now() : null, updated_at: this.now() } });
    await this.audit.append({ actorType: actor.type, actorId: actor.id, action: archived ? 'ai.agent.archived' : 'ai.agent.unarchived', targetType: 'ai_agent', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return this.view(await this.getDoc(id));
  }

  /** Loads the version a session will run (pinned for its whole life). `draft` is for owner test calls only. */
  async load(id: string, o: { appId: string | null; kind: 'voice_agent' | 'translator'; version?: number | 'draft' }): Promise<LoadedAgent | null> {
    const doc = await this.agents().findOne({ _id: id });
    if (!doc || doc.kind !== o.kind || doc.archived_at) return null;
    if (o.appId && doc.app_id && doc.app_id !== o.appId) return null;
    if (o.version === 'draft') {
      const parsed = (doc.kind === 'voice_agent' ? VoiceAgentConfigSchema : TranslatorConfigSchema).safeParse(doc.draft);
      if (!parsed.success) return null;
      let cfg = parsed.data as AgentConfig;
      let dt: { id: string; version: number } | null = null;
      if (cfg.disclosureTemplateId && this.disclosure) {
        const t = await this.disclosure.findApproved(cfg.disclosureTemplateId);
        if (t) {
          cfg = { ...cfg, disclosure: t.texts } as AgentConfig;
          dt = { id: t._id, version: t.version };
        }
      }
      const texts = promptTexts(cfg);
      const langs = [...new Set(Object.values(texts).flatMap((m) => Object.keys(m)))];
      const { manifest } = await this.prompts.manifest({ kind: 'ai_agent', id }, Object.keys(texts), langs);
      return { doc, version: 'draft', config: cfg, prompts: manifest, disclosureTemplate: dt };
    }
    const n = o.version ?? doc.published_version;
    if (n === null || n === undefined) return null;
    const v = await this.versions().findOne({ agent_id: id, version: n });
    return v ? { doc, version: v.version, config: v.config, prompts: v.prompts, disclosureTemplate: v.disclosure_template ?? null } : null;
  }

  async resolve(id: string, o: { appId: string | null; kind: 'voice_agent' | 'translator'; useDraft?: boolean }): Promise<ResolvedAgent | null> {
    const l = await this.load(id, { appId: o.appId, kind: o.kind, version: o.useDraft ? 'draft' : undefined });
    return l ? { id, kind: o.kind, version: l.version, appId: l.doc.app_id, name: l.doc.name } : null;
  }
}

export type { TranslatorConfig, VoiceAgentConfig };

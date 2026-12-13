import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import type { AiCapability, AiModuleOptions, ProviderKind } from './contracts';
import { aiCol, isDup } from './db';
import { AiError } from './errors';
import { buildStages, type ProviderStages } from './providers/adapters';
import { CAPABILITIES, MODEL_RE, PROVIDER_CATALOG, PROVIDER_KINDS, kindInfo } from './providers/catalog';
import { ProviderHttp, scrub } from './providers/http';
import { ProviderError, type ProviderModels } from './providers/types';
import type { Rates } from './usage.service';

export type ProviderStatus = 'blocked_no_key' | 'untested' | 'ok' | 'error' | 'disabled';

export interface AiProviderDoc {
  _id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  secret_id: string | null;
  capabilities: AiCapability[];
  models: ProviderModels;
  status: ProviderStatus;
  allowed_app_ids: string[];
  default_voice?: string | null;
  /** Azure OpenAI only: the resource host (name.openai.azure.com), checked against the catalog pattern (ADR-115). */
  endpoint_host?: string | null;
  rates?: Rates | null;
  last_test?: StoredTest | null;
  key_updated_at?: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number | null;
  errorCode: 'auth_failed' | 'rate_limited' | 'unreachable' | 'timeout' | 'bad_response' | 'model_not_found' | 'bad_request' | 'unavailable' | null;
  message: string | null;
  warnings: string[];
  deep: boolean;
}
export type StoredTest = Omit<ProviderTestResult, 'warnings'> & { at: string };

const decimal = z.string().regex(/^\d{1,9}(\.\d{1,6})?$/, 'a decimal number');
const RatesInput = z
  .object({ currency: z.string().regex(/^[A-Z]{3}$/).default('USD'), audioInPerMinute: decimal.optional(), audioOutPerMinute: decimal.optional(), inputTokensPerMillion: decimal.optional(), outputTokensPerMillion: decimal.optional(), ttsPerMillionChars: decimal.optional(), sttPerMinute: decimal.optional(), translatePerMillionChars: decimal.optional() })
  .strict();
const model = z.string().regex(MODEL_RE, 'letters, digits and . _ : - only');
const Models = z.object({ realtime: model.optional(), stt: model.optional(), tts: model.optional(), llm: model.optional(), translate: model.optional() }).strict();
const voice = z.string().trim().max(80).regex(/^[A-Za-z0-9._:-]+$/);
const endpointHost = z.string().trim().toLowerCase().max(120).regex(/^[a-z0-9.-]+$/, 'a host name only (no scheme, path or port)');

/** The owner-entered host exists for the kinds that declare a host pattern, and must match it. */
function checkHost(kind: ProviderKind, host: string | null | undefined): string | null {
  const e = PROVIDER_CATALOG[kind];
  if (!e.hostPattern) {
    if (host) throw new AiError('validation_failed', 'this provider kind has a fixed host; endpointHost is not accepted');
    return null;
  }
  if (!host || !e.hostPattern.test(host)) throw new AiError('validation_failed', `endpointHost must look like ${e.hostExample}`);
  return host;
}

export const CreateProviderInput = z
  .object({ name: z.string().trim().min(2).max(60), kind: z.enum(PROVIDER_KINDS as [ProviderKind, ...ProviderKind[]]), models: Models.default({}), defaultVoice: voice.optional(), endpointHost: endpointHost.optional(), rates: RatesInput.optional(), allowedAppIds: z.array(z.string().max(64)).max(100).default([]) })
  .strict();
export const UpdateProviderInput = z
  .object({ name: z.string().trim().min(2).max(60), enabled: z.boolean(), models: Models, defaultVoice: voice.nullable(), endpointHost: endpointHost.nullable(), rates: RatesInput.nullable(), allowedAppIds: z.array(z.string().max(64)).max(100) })
  .partial()
  .strict();
export const ApiKeyInput = z.object({ apiKey: z.string().min(8).max(400).regex(/^\S+$/, 'must not contain whitespace') }).strict();

const TEST_LIMIT = 6;
const TEST_WINDOW_MS = 60_000;
const BREAKER_FAILS = 3;
const BREAKER_WINDOW_MS = 60_000;

function zerr(e: z.ZodError): AiError {
  return new AiError('validation_failed', e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}

export class ProviderService {
  private readonly tests = new Map<string, number[]>();
  private readonly breaker = new Map<string, { fails: number[]; openUntil: number }>();
  private policyAllows: (appId: string, providerId: string) => Promise<boolean> = async () => false;

  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    private readonly options: AiModuleOptions['testing'] | undefined,
  ) {}

  /** Wired by the module: whether an application's AI policy lists the provider. */
  setPolicyCheck(fn: (appId: string, providerId: string) => Promise<boolean>): void {
    this.policyAllows = fn;
  }

  private col() {
    return aiCol<AiProviderDoc>(this.store, 'ai_providers');
  }
  private secretName(id: string): string {
    return `ai-provider:${id}`;
  }

  /** The panel's provider shape (api-voice.ts AiProviderView). `usedBy` counts agent versions that reference the provider. */
  static view(d: AiProviderDoc, usedBy = 0) {
    return {
      id: d._id,
      name: d.name,
      kind: d.kind,
      enabled: d.enabled,
      capabilities: d.capabilities,
      models: d.models ?? {},
      defaultVoice: d.default_voice ?? null,
      endpointHost: d.endpoint_host ?? null,
      keySet: d.secret_id !== null,
      keyUpdatedAt: d.key_updated_at ? d.key_updated_at.toISOString() : null,
      status: d.enabled ? d.status : ('disabled' as const),
      lastTest: d.last_test ?? null,
      rates: d.rates ?? null,
      allowedAppIds: d.allowed_app_ids ?? [],
      usedBy: { agents: usedBy },
      createdAt: d.created_at.toISOString(),
      updatedAt: d.updated_at.toISOString(),
    };
  }

  kinds() {
    return PROVIDER_KINDS.map(kindInfo);
  }

  private async usedBy(id: string): Promise<number> {
    return (await aiCol(this.store, 'ai_agent_versions').distinct('agent_id', { provider_ids: id })).length;
  }

  async list() {
    const docs = await this.col().find({}, { sort: { name: 1 }, limit: 200 }).toArray();
    return Promise.all(docs.map(async (d) => ProviderService.view(d, await this.usedBy(d._id))));
  }

  async getDoc(id: string): Promise<AiProviderDoc> {
    const d = await this.col().findOne({ _id: id });
    if (!d) throw new AiError('not_found', 'provider not found');
    return d;
  }
  async get(id: string) {
    const d = await this.getDoc(id);
    return ProviderService.view(d, await this.usedBy(id));
  }

  async create(raw: unknown, actor: string, meta: RequestMeta = {}){
    const p = CreateProviderInput.safeParse(raw);
    if (!p.success) throw zerr(p.error);
    const i = p.data;
    const host = checkHost(i.kind, i.endpointHost);
    const now = this.now();
    const doc: AiProviderDoc = {
      _id: randomUUID(), name: i.name, kind: i.kind, enabled: true, secret_id: null, capabilities: [...PROVIDER_CATALOG[i.kind].capabilities],
      models: i.models, status: 'blocked_no_key', allowed_app_ids: [...new Set(i.allowedAppIds)], default_voice: i.defaultVoice ?? null, ...(host ? { endpoint_host: host } : {}), rates: i.rates ?? null, last_test: null, key_updated_at: null, created_at: now, updated_at: now,
    };
    try {
      await this.col().insertOne(doc);
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'a provider with this name exists');
      throw e;
    }
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.created', targetType: 'ai_provider', targetId: doc._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { name: doc.name, kind: doc.kind } });
    return ProviderService.view(doc);
  }

  async update(id: string, raw: unknown, actor: string, meta: RequestMeta = {}){
    const p = UpdateProviderInput.safeParse(raw);
    if (!p.success) throw zerr(p.error);
    const i = p.data;
    const cur = await this.getDoc(id);
    const set: Partial<AiProviderDoc> = { updated_at: this.now() };
    if (i.name !== undefined) set.name = i.name;
    if (i.enabled !== undefined) set.enabled = i.enabled;
    if (i.models !== undefined) set.models = i.models;
    if (i.defaultVoice !== undefined) set.default_voice = i.defaultVoice;
    if (i.endpointHost !== undefined) set.endpoint_host = checkHost(cur.kind, i.endpointHost);
    if (i.rates !== undefined) set.rates = i.rates;
    if (i.allowedAppIds !== undefined) set.allowed_app_ids = [...new Set(i.allowedAppIds)];
    try {
      await this.col().updateOne({ _id: id }, { $set: set });
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'a provider with this name exists');
      throw e;
    }
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.updated', targetType: 'ai_provider', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { name: set.name ?? cur.name, fields: Object.keys(i) } });
    return this.get(id);
  }

  /** Refused while any version of any agent (archived too) references the provider. */
  async remove(id: string, actor: string, meta: RequestMeta = {}): Promise<void> {
    const cur = await this.getDoc(id);
    const used = await aiCol(this.store, 'ai_agent_versions').countDocuments({ provider_ids: id });
    const draft = await aiCol(this.store, 'ai_agents').countDocuments({ 'draft.providerIds': id });
    if (used > 0 || draft > 0) throw new AiError('in_use', 'an agent or translator still uses this provider; archive or re-point it first');
    await this.col().deleteOne({ _id: id });
    await this.vault.delete(this.secretName(id)).catch(() => undefined);
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.deleted', targetType: 'ai_provider', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { name: cur.name, kind: cur.kind } });
  }

  async setKey(id: string, raw: unknown, actor: string, meta: RequestMeta = {}){
    const p = ApiKeyInput.safeParse(raw);
    if (!p.success) throw new AiError('validation_failed', 'apiKey must be 8-400 characters with no whitespace');
    await this.getDoc(id);
    const put = await this.vault.put(this.secretName(id), 'ai_provider_key', p.data.apiKey);
    await this.col().updateOne({ _id: id }, { $set: { secret_id: put.id, status: 'untested', key_updated_at: this.now(), updated_at: this.now() } });
    this.breaker.forEach((_v, k) => k.startsWith(`${id}:`) && this.breaker.delete(k));
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.key_set', targetType: 'ai_provider', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return this.get(id);
  }

  async clearKey(id: string, actor: string, meta: RequestMeta = {}){
    await this.getDoc(id);
    await this.vault.delete(this.secretName(id)).catch(() => undefined);
    await this.col().updateOne({ _id: id }, { $set: { secret_id: null, status: 'blocked_no_key', key_updated_at: null, updated_at: this.now() } });
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.key_cleared', targetType: 'ai_provider', targetId: id, result: 'success', ip: meta.ip, requestId: meta.requestId });
    return this.get(id);
  }

  // ------------------------------------------------------------------ resolve and stages

  /** Checks that the provider can serve the capability for the application. Throws the typed errors in the documented order. */
  async resolve(capability: AiCapability, providerId: string, appId: string | null): Promise<AiProviderDoc> {
    const d = await this.col().findOne({ _id: providerId });
    if (!d) throw new AiError('not_found', 'provider not found');
    if (!d.enabled) throw new AiError('provider_disabled', `provider "${d.name}" is disabled`);
    if (!d.secret_id) throw new AiError('provider_key_missing', `provider "${d.name}" has no API key (BLOCKED until the owner enters one)`);
    if (!d.capabilities.includes(capability)) throw new AiError('capability_not_supported', `provider "${d.name}" does not offer ${capability}`);
    if (appId && !d.allowed_app_ids.includes(appId) && !(await this.policyAllows(appId, providerId))) throw new AiError('provider_not_allowed', `provider "${d.name}" is not allowed for this application`);
    return d;
  }

  /** Decrypted key in memory only. */
  private async key(d: AiProviderDoc): Promise<string> {
    const k = await this.vault.getByName(this.secretName(d._id));
    if (!k) throw new AiError('provider_key_missing', `provider "${d.name}" has no API key`);
    return k;
  }

  async keyFor(providerId: string): Promise<string> {
    return this.key(await this.getDoc(providerId));
  }

  async stages(capability: AiCapability, providerId: string, appId: string | null): Promise<{ doc: AiProviderDoc; stages: ProviderStages }> {
    const doc = await this.resolve(capability, providerId, appId);
    const http = new ProviderHttp(doc.kind, await this.key(doc), { testOrigin: this.options?.origins?.[doc.kind], ca: this.options?.ca, host: doc.endpoint_host ?? undefined });
    return { doc, stages: buildStages(doc.kind, http) };
  }

  /** Raw key and http for the realtime adapter (it opens its own WebSocket). */
  async httpFor(capability: AiCapability, providerId: string, appId: string | null): Promise<{ doc: AiProviderDoc; http: ProviderHttp; key: string }> {
    const doc = await this.resolve(capability, providerId, appId);
    const key = await this.key(doc);
    return { doc, http: new ProviderHttp(doc.kind, key, { testOrigin: this.options?.origins?.[doc.kind], ca: this.options?.ca, host: doc.endpoint_host ?? undefined }), key };
  }

  rates(doc: AiProviderDoc | null): Rates | null {
    return doc?.rates ?? null;
  }

  // ------------------------------------------------------------------ circuit breaker

  isOpen(providerId: string, capability: AiCapability): boolean {
    const b = this.breaker.get(`${providerId}:${capability}`);
    return !!b && b.openUntil > Date.now();
  }
  noteFailure(providerId: string, capability: AiCapability): void {
    const k = `${providerId}:${capability}`;
    const t = Date.now();
    const b = this.breaker.get(k) ?? { fails: [], openUntil: 0 };
    b.fails = b.fails.filter((x) => t - x < BREAKER_WINDOW_MS);
    b.fails.push(t);
    // Half-open: the first call after the open period is the single trial; its failure re-opens the circuit at once.
    const trial = b.openUntil > 0 && b.openUntil <= t && t - b.openUntil < BREAKER_WINDOW_MS;
    if (b.fails.length >= BREAKER_FAILS || trial) b.openUntil = t + BREAKER_WINDOW_MS;
    this.breaker.set(k, b);
  }
  noteSuccess(providerId: string, capability: AiCapability): void {
    this.breaker.delete(`${providerId}:${capability}`);
  }
  /** Circuits that are open right now (Phase 13): shown in the panel and counted by monitoring. */
  openCircuits(): { providerId: string; capability: AiCapability; openUntil: string }[] {
    const t = Date.now();
    const out: { providerId: string; capability: AiCapability; openUntil: string }[] = [];
    for (const [k, b] of this.breaker) {
      if (b.openUntil <= t) continue;
      const i = k.lastIndexOf(':');
      out.push({ providerId: k.slice(0, i), capability: k.slice(i + 1) as AiCapability, openUntil: new Date(b.openUntil).toISOString() });
    }
    return out.sort((a, b) => a.openUntil.localeCompare(b.openUntil));
  }

  // ------------------------------------------------------------------ test

  async test(id: string, deep: boolean, actor: string, meta: RequestMeta = {}): Promise<ProviderTestResult> {
    const doc = await this.getDoc(id);
    const t = Date.now();
    const hits = (this.tests.get(id) ?? []).filter((x) => t - x < TEST_WINDOW_MS);
    if (hits.length >= TEST_LIMIT) throw new AiError('rate_limited', 'at most 6 provider tests per minute');
    hits.push(t);
    this.tests.set(id, hits);
    if (!doc.secret_id) throw new AiError('provider_key_missing', 'the provider has no API key (BLOCKED until the owner enters one)');
    const started = performance.now();
    let result: ProviderTestResult;
    try {
      const key = await this.key(doc);
      const stages = buildStages(doc.kind, new ProviderHttp(doc.kind, key, { testOrigin: this.options?.origins?.[doc.kind], ca: this.options?.ca, host: doc.endpoint_host ?? undefined }));
      const warnings = (await stages.test([doc.models.llm, ...Object.values(doc.models)].filter((m): m is string => typeof m === 'string'))).warnings;
      if (deep) await this.deepTest(doc, stages);
      result = { ok: true, latencyMs: Math.round(performance.now() - started), errorCode: null, message: null, warnings, deep };
    } catch (e) {
      const pe = e instanceof ProviderError ? e : null;
      result = { ok: false, latencyMs: Math.round(performance.now() - started), errorCode: pe?.code ?? 'bad_response', message: scrub(e instanceof Error ? e.message : 'test failed'), warnings: [], deep };
    }
    const { warnings: _w, ...stored } = result;
    void _w;
    await this.col().updateOne({ _id: id }, { $set: { last_test: { ...stored, at: this.now().toISOString() }, status: result.ok ? 'ok' : 'error', updated_at: this.now() } });
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.provider.tested', targetType: 'ai_provider', targetId: id, result: result.ok ? 'success' : 'failure', ip: meta.ip, requestId: meta.requestId, details: { deep, code: result.errorCode, latencyMs: result.latencyMs } });
    return result;
  }

  /** Explicit test that may cost a few cents: one short real call per capability the kind offers. */
  private async deepTest(doc: AiProviderDoc, s: ProviderStages): Promise<void> {
    const pcm: Int16Array[] = [];
    if (s.tts) {
      const lang = doc.kind === 'google_translate' ? 'en' : 'en';
      for await (const c of s.tts.synthesize('This is a test.', { voice: doc.default_voice ?? undefined, model: doc.models.tts, lang })) pcm.push(c);
      if (pcm.length === 0) throw new ProviderError('bad_response', 'text-to-speech returned no audio');
    }
    if (s.sttBatch && pcm.length) {
      const { encodeWav } = await import('./media/dsp');
      const all = new Int16Array(pcm.reduce((n, c) => n + c.length, 0));
      let o = 0;
      for (const c of pcm) {
        all.set(c, o);
        o += c.length;
      }
      await s.sttBatch.transcribe(encodeWav(all, 16000), { model: doc.models.stt });
    }
    if (s.llm) {
      for await (const c of s.llm.chat([{ role: 'user', content: 'Reply with one word.' }], { model: doc.models.llm ?? (doc.kind === 'openai' ? 'gpt-4o-mini' : doc.kind === 'azure_openai' ? '' : 'gemini-2.5-flash'), maxTokens: 8 })) void c;
    }
    if (s.translate && !s.llm) await s.translate.translate('hello', { target: 'bn' });
  }
}

export { CAPABILITIES };

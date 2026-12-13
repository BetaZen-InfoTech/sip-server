import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { HandoverTargetSchema } from '../voice/ivr-model';
import type { AppContext } from '../app-context';
import { AI_ERROR_STATUS, AiError } from '../ai/errors';
import type { AiModuleImpl } from '../ai/ai.module';
import { MODEL_RE } from '../ai/providers/catalog';
import { getSession, listSessions } from '../ai/views';
import { CALL_ERROR_STATUS, CallError } from '../telephony/call-model';
import type { Actor, VoiceOrchestratorApi } from '../voice/contracts';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uid = (v: string, what = 'resource'): string => {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
};

/** Maps AiError, CallError and the voice layer's error (same shape) to the API envelope. */
export async function aiGuard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapAiError(err);
  }
}
export function mapAiError(err: unknown): unknown {
  if (err instanceof AiError) return new ApiError(err.status, err.code, err.message, err.details ?? {});
  if (err instanceof CallError) return new ApiError(CALL_ERROR_STATUS[err.code], err.code, err.message);
  const e = err as { name?: string; code?: string; status?: number; details?: Record<string, unknown> };
  if (e && e.name === 'VoiceError' && typeof e.code === 'string' && typeof e.status === 'number') return new ApiError(e.status, e.code, (err as Error).message, e.details ?? {});
  if (e && (e.name === 'ZodError' || (err as { issues?: unknown }).issues)) return err;
  return err;
}

export function ownerActor(req: AppRequest): Actor {
  return { type: 'owner', id: req.ownerSession!.ownerId, appId: null };
}

export abstract class AiBase {
  constructor(@Inject(APP_CONTEXT) protected readonly ctx: AppContext) {}
  protected get ai(): AiModuleImpl {
    return (this.ctx as unknown as { ai: AiModuleImpl }).ai;
  }
  protected get orchestrator(): VoiceOrchestratorApi {
    return (this.ctx as unknown as { voice: { orchestrator: VoiceOrchestratorApi } }).voice.orchestrator;
  }
  protected stepUp(req: AppRequest): void {
    if (!this.ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
  }
  protected get runtime() {
    return this.ctx.calls as unknown as { originateManaged(spec: unknown): Promise<{ sessionId?: string } | void> };
  }
}

const KeyBody = z.object({ apiKey: z.string() }).passthrough();
const TestBody = z.object({ deep: z.boolean().optional() }).strict();
const AckBody = z.object({ version: z.string().max(40) }).strict();
const DraftBody = z.object({ config: z.record(z.string(), z.unknown()), draftRev: z.number().int().min(1) }).strict();
const ValidateBody = z.object({ config: z.record(z.string(), z.unknown()).optional() }).strict();
const PublishBody = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional() }).strict();
const RollbackBody = z.object({ version: z.number().int().min(1) }).strict();
const PatchAgent = z.object({ name: z.string().trim().min(2).max(80) }).strict();
const TestCallBody = z.object({ endpointId: z.string().uuid(), source: z.enum(['draft', 'published']) }).strict();
const AgentListQuery = z.object({ kind: z.enum(['voice_agent', 'translator']).optional(), archived: z.enum(['true', 'false']).optional(), appId: z.string().max(64).optional() });
const SessionsQuery = z.object({ agentId: z.string().uuid().optional(), appId: z.string().max(64).optional(), state: z.enum(['starting', 'active', 'handing_over', 'ended', 'failed']).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const UsageQuery = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), groupBy: z.enum(['owner', 'app', 'agent', 'provider', 'detail']).default('owner') });
const JobsQuery = z.object({ state: z.enum(['pending', 'running', 'done', 'failed', 'dead']).optional() });

/** AI module admin API (CLAUDE.md §10, blueprint §21): settings, providers, agents, sessions, usage, transcripts. */
@Controller('ai')
@UseGuards(OwnerSessionGuard)
export class AiController extends AiBase {
  @Get('overview')
  overview() {
    return aiGuard(this.ai.overview(this.ctx.calls.isConnected()));
  }

  @Get('settings')
  settings() {
    return aiGuard(this.ai.settingsView());
  }

  @Put('settings')
  async putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    const before = await this.ai.settings.get();
    // Step-up when enabling AI, raising limits or changing transcription; validation errors come first.
    const parsed = (await import('../ai/settings.service')).AiSettingsInput.safeParse(body);
    if (parsed.success && this.ai.settings.needsStepUp(before, parsed.data)) this.stepUp(req);
    await aiGuard(this.ai.settings.update(body, req.ownerSession!.ownerId, metaOf(req)));
    return this.ai.settingsView();
  }

  @Post('compliance/acknowledge')
  @HttpCode(200)
  @RequireStepUp()
  async acknowledge(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(AckBody, body);
    await aiGuard(this.ai.settings.acknowledge(b.version, req.ownerSession!.ownerId, metaOf(req)));
    return (await this.ai.overview(this.ctx.calls.isConnected())).compliance;
  }

  @Post('media/self-test')
  @HttpCode(200)
  async selfTest(@Req() req: AppRequest) {
    if (!this.ctx.calls.isConnected()) throw new ApiError(503, 'runtime_unavailable', 'Asterisk is not connected');
    return aiGuard(this.ai.selfTest(req.ownerSession!.ownerId));
  }

  // ------------------------------------------------------------------ providers

  @Get('provider-kinds')
  kinds() {
    return this.ai.providers.kinds();
  }

  @Get('providers')
  providers() {
    return aiGuard(this.ai.providers.list());
  }

  @Post('providers')
  create(@Body() body: unknown, @Req() req: AppRequest) {
    return aiGuard(this.ai.providers.create(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('providers/:id')
  provider(@Param('id') id: string) {
    return aiGuard(this.ai.providers.get(uid(id, 'provider')));
  }

  @Patch('providers/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    // Granting an application the use of a provider key is as sensitive as the step-up protected AI policy.
    if (body && typeof body === 'object' && ('allowedAppIds' in body || 'endpointHost' in body)) this.stepUp(req);
    return aiGuard(this.ai.providers.update(uid(id, 'provider'), body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete('providers/:id')
  @RequireStepUp()
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await aiGuard(this.ai.providers.remove(uid(id, 'provider'), req.ownerSession!.ownerId, metaOf(req)));
    return { ok: true };
  }

  @Put('providers/:id/key')
  @RequireStepUp()
  setKey(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    parseBody(KeyBody, body);
    return aiGuard(this.ai.providers.setKey(uid(id, 'provider'), body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete('providers/:id/key')
  @RequireStepUp()
  clearKey(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.providers.clearKey(uid(id, 'provider'), req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post('providers/:id/test')
  @HttpCode(200)
  test(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TestBody, body);
    return aiGuard(this.ai.providers.test(uid(id, 'provider'), b.deep === true, req.ownerSession!.ownerId, metaOf(req)));
  }

  // ------------------------------------------------------------------ agents and translators

  @Get('agents')
  agents(@Query() query: unknown) {
    const q = parseBody(AgentListQuery, query);
    return aiGuard(this.ai.agents.list({ kind: q.kind, appId: q.appId === undefined ? undefined : q.appId === 'null' ? null : q.appId, includeArchived: q.archived === 'true' }));
  }

  @Post('agents')
  async createAgent(@Body() body: unknown, @Req() req: AppRequest) {
    return aiGuard(this.ai.agents.create(body, ownerActor(req), metaOf(req)));
  }

  @Get('agents/:id')
  async agent(@Param('id') id: string) {
    return aiGuard(this.detail(uid(id, 'agent')));
  }

  private async detail(id: string) {
    const d = await this.ai.agents.getDoc(id);
    return this.ai.agents.detail(d, d.app_id);
  }

  @Patch('agents/:id')
  async patchAgent(@Param('id') id: string, @Body() body: unknown) {
    const b = parseBody(PatchAgent, body);
    return aiGuard(this.ai.agents.rename(uid(id, 'agent'), b.name));
  }

  @Put('agents/:id/draft')
  saveDraft(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(DraftBody, body);
    return aiGuard(this.ai.agents.saveDraft(uid(id, 'agent'), b.config, b.draftRev, ownerActor(req), undefined, metaOf(req)));
  }

  @Post('agents/:id/validate')
  @HttpCode(200)
  async validate(@Param('id') id: string, @Body() body: unknown) {
    const b = parseBody(ValidateBody, body);
    return aiGuard(
      (async () => {
        const d = await this.ai.agents.getDoc(uid(id, 'agent'));
        return { issues: await this.ai.agents.validate(b.config ?? d.draft, { appId: d.app_id, kind: d.kind, forPublish: false }) };
      })(),
    );
  }

  @Post('agents/:id/publish')
  @HttpCode(200)
  async publish(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(PublishBody, body);
    const d = await aiGuard(this.ai.agents.getDoc(uid(id, 'agent')));
    if ((d.draft as { handover?: { target?: { kind?: string } | null } }).handover?.target?.kind === 'external') this.stepUp(req);
    return aiGuard(this.ai.agents.publish(d._id, b.draftRev, b.note, ownerActor(req), undefined, metaOf(req)));
  }

  @Post('agents/:id/rollback')
  @HttpCode(200)
  async rollback(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(RollbackBody, body);
    const v = await aiGuard(this.ai.agents.getVersion(uid(id, 'agent'), b.version));
    if (v.hasExternalHandover) this.stepUp(req);
    return aiGuard(this.ai.agents.rollback(id, b.version, ownerActor(req), undefined, metaOf(req)));
  }

  @Post('agents/:id/archive')
  @HttpCode(200)
  archive(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.agents.setArchived(uid(id, 'agent'), true, ownerActor(req), undefined, metaOf(req)));
  }

  @Post('agents/:id/unarchive')
  @HttpCode(200)
  unarchive(@Param('id') id: string, @Req() req: AppRequest) {
    return aiGuard(this.ai.agents.setArchived(uid(id, 'agent'), false, ownerActor(req), undefined, metaOf(req)));
  }

  @Get('agents/:id/versions')
  versions(@Param('id') id: string) {
    return aiGuard(this.ai.agents.listVersions(uid(id, 'agent')));
  }

  @Get('agents/:id/versions/:v')
  version(@Param('id') id: string, @Param('v') v: string) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new ApiError(404, 'not_found', 'version not found');
    return aiGuard(this.ai.agents.getVersion(uid(id, 'agent'), n));
  }

  /** Places a call to one of the owner's endpoints that runs the agent. Blocked without provider keys. */
  @Post('agents/:id/test-call')
  @HttpCode(202)
  async testCall(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TestCallBody, body);
    return aiGuard(
      (async () => {
        await this.ai.settings.requireReady();
        const doc = await this.ai.agents.getDoc(uid(id, 'agent'));
        if (doc.kind !== 'voice_agent') throw new AiError('validation_failed', 'only voice agents can be test-called');
        const issues = await this.ai.agents.validate(doc.draft, { appId: doc.app_id, kind: doc.kind, forPublish: true });
        const key = issues.find((i) => i.code === 'provider_key_missing');
        if (key) throw new AiError('provider_key_missing', key.message);
        if (b.source === 'published' && doc.published_version === null) throw new AiError('conflict', 'the agent is not published');
        const r = await this.runtime.originateManaged({ target: { kind: 'endpoint', endpointId: b.endpointId }, controller: { kind: 'ai_agent', agentId: doc._id, useDraft: b.source === 'draft' }, actor: ownerActor(req), meta: metaOf(req) });
        return { sessionId: (r as { sessionId?: string } | undefined)?.sessionId ?? null };
      })(),
    );
  }

  // ------------------------------------------------------------------ sessions, usage, jobs, transcripts

  @Get('sessions')
  sessions(@Query() query: unknown) {
    const q = parseBody(SessionsQuery, query);
    return aiGuard(listSessions(this.ctx.store, { kind: 'voice_agent', agentId: q.agentId, appId: q.appId === undefined ? undefined : q.appId === 'null' ? null : q.appId, state: q.state, cursor: q.cursor, limit: q.limit }));
  }
  @Get('sessions/:id')
  session(@Param('id') id: string) {
    return aiGuard(getSession(this.ctx.store, 'voice_agent', uid(id, 'session')));
  }
  @Get('translation-sessions')
  trSessions(@Query() query: unknown) {
    const q = parseBody(SessionsQuery, query);
    return aiGuard(listSessions(this.ctx.store, { kind: 'translator', agentId: q.agentId, appId: q.appId === undefined ? undefined : q.appId === 'null' ? null : q.appId, state: q.state, cursor: q.cursor, limit: q.limit }));
  }
  @Get('translation-sessions/:id')
  trSession(@Param('id') id: string) {
    return aiGuard(getSession(this.ctx.store, 'translator', uid(id, 'session')));
  }

  @Get('usage')
  async usage(@Query() query: unknown) {
    const q = parseBody(UsageQuery, query);
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from = q.from ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const provs = await this.ai.providers.list();
    const rates = new Map(provs.map((p) => [p.id, p.rates]));
    return aiGuard(this.ai.usage.report({ from, to, groupBy: q.groupBy }, (id) => rates.get(id) ?? null));
  }

  @Get('jobs')
  async jobs(@Query() query: unknown) {
    const q = parseBody(JobsQuery, query);
    return { jobs: (await this.ai.jobs.list(q.state)).map((j) => ({ id: j._id, kind: j.kind, callId: j.call_session_id, state: j.state, attempts: j.attempts, maxAttempts: j.max_attempts, nextAttemptAt: j.next_attempt_at.toISOString(), lastError: j.last_error ?? null, createdAt: j.created_at.toISOString() })) };
  }

  @Get('transcripts/:id')
  @RequireStepUp()
  async transcript(@Param('id') id: string, @Req() req: AppRequest) {
    const t = await aiGuard(this.ai.transcripts.get(uid(id, 'transcript')));
    await this.ai.transcripts.audited(t.id, { type: 'owner', id: req.ownerSession!.ownerId }, metaOf(req));
    return t;
  }

  @Delete('transcripts/:id')
  @RequireStepUp()
  async deleteTranscript(@Param('id') id: string, @Req() req: AppRequest) {
    await aiGuard(this.ai.transcripts.delete(uid(id, 'transcript'), req.ownerSession!.ownerId, metaOf(req)));
    return { ok: true };
  }
}

const StartAi = z.object({ agentId: z.string().uuid(), agentLeg: z.enum(['leave', 'stay']).optional(), language: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).optional() }).strict();
const StopAi = z.object({ handoverTo: HandoverTargetSchema.nullable().optional() }).strict();
const StartTr = z.object({ translatorId: z.string().uuid(), agentLegId: z.string().min(1).max(128), partyLegId: z.string().min(1).max(128).optional() }).strict();
const TranscribeBody = z.object({ providerId: z.string().uuid().optional() }).strict();

/** Mode commands on a live call, and the call's transcripts. Owner only here; applications use /v1. */
@Controller('calls')
@UseGuards(OwnerSessionGuard)
export class CallAiController extends AiBase {
  @Post(':id/ai/start')
  @HttpCode(200)
  async start(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(StartAi, body);
    await aiGuard(this.orchestrator.startAi(uid(sid, 'call'), { agentId: b.agentId, agentLeg: b.agentLeg ?? 'leave', language: b.language }, ownerActor(req), metaOf(req)));
    return { ok: true };
  }

  @Post(':id/ai/stop')
  @HttpCode(200)
  async stop(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(StopAi, body);
    await aiGuard(this.orchestrator.stopAi(uid(sid, 'call'), { handoverTo: (b.handoverTo as never) ?? null }, ownerActor(req), metaOf(req)));
    return { ok: true };
  }

  @Post(':id/translation/start')
  @HttpCode(200)
  async startTr(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(StartTr, body);
    await aiGuard(this.orchestrator.startTranslation(uid(sid, 'call'), b, ownerActor(req), metaOf(req)));
    return { ok: true };
  }

  @Post(':id/translation/stop')
  @HttpCode(200)
  async stopTr(@Param('id') sid: string, @Req() req: AppRequest) {
    await aiGuard(this.orchestrator.stopTranslation(uid(sid, 'call'), ownerActor(req), metaOf(req)));
    return { ok: true };
  }

  @Get(':id/transcripts')
  @RequireStepUp()
  async transcripts(@Param('id') sid: string, @Req() req: AppRequest) {
    const list = await aiGuard(this.ai.transcripts.listForCall(uid(sid, 'call')));
    for (const t of list) await this.ai.transcripts.audited(t.id, { type: 'owner', id: req.ownerSession!.ownerId }, metaOf(req));
    return list;
  }

  @Post(':id/transcribe')
  @HttpCode(202)
  async transcribe(@Param('id') sid: string, @Body() body: unknown) {
    const b = parseBody(TranscribeBody, body);
    return aiGuard(
      (async () => {
        const call = uid(sid, 'call');
        const rec = await this.ctx.store.col('recordings').findOne({ session_id: call, state: 'completed', kind: { $ne: 'track' } } as never, { sort: { started_at: -1 } });
        if (!rec) throw new AiError('not_found', 'the call has no finished recording');
        const jobId = await this.ai.jobs.enqueueTranscribe(call, String((rec as { _id: unknown })._id), b.providerId ?? null);
        return { jobId };
      })(),
    );
  }
}

const PolicyView = z.unknown();

@Controller('applications')
@UseGuards(OwnerSessionGuard)
export class AppAiPolicyController extends AiBase {
  @Get(':id/ai-policy')
  async get(@Param('id') id: string) {
    return aiGuard(this.ai.policies.get(uid(id, 'application')));
  }

  @Put(':id/ai-policy')
  @RequireStepUp()
  put(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    parseBody(PolicyView, body);
    return aiGuard(this.ai.policies.put(uid(id, 'application'), body, req.ownerSession!.ownerId, metaOf(req)));
  }
}

export { AI_ERROR_STATUS, MODEL_RE };

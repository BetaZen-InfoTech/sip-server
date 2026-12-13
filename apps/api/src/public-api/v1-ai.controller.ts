import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { z } from 'zod';
import { HandoverTargetSchema } from '../voice/ivr-model';
import type { AppContext } from '../app-context';
import type { AiModuleImpl } from '../ai/ai.module';
import { AiError } from '../ai/errors';
import { mapAiError } from '../http/ai.controller';
import { ApiError, metaOf } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import type { Actor, VoiceOrchestratorApi } from '../voice/contracts';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { parseWith, uuidParam } from './views';

const Create = z.object({ kind: z.enum(['voice_agent', 'translator']), name: z.string().trim().min(2).max(80), tenantId: z.string().uuid().optional() }).strict();
const Draft = z.object({ config: z.record(z.string(), z.unknown()), draftRev: z.number().int().min(1) }).strict();
const Publish = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional() }).strict();
const ListQ = z.object({ kind: z.enum(['voice_agent', 'translator']).optional() });
const StartAi = z.object({ agentId: z.string().uuid(), agentLeg: z.enum(['leave', 'stay']).optional(), language: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/).optional() }).strict();
const StopAi = z.object({ handoverTo: HandoverTargetSchema.nullable().optional() }).strict();
const StartTr = z.object({ translatorId: z.string().uuid(), agentLegId: z.string().min(1).max(128), partyLegId: z.string().min(1).max(128).optional() }).strict();

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw mapAiError(e);
  }
}

/**
 * Application API of the AI module. Everything is scoped to the token's application: an agent, call or
 * transcript of another application is a 404, and no endpoint here reveals provider names or keys.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1AiController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ai(): AiModuleImpl {
    return (this.ctx as unknown as { ai: AiModuleImpl }).ai;
  }
  private get orch(): VoiceOrchestratorApi {
    return (this.ctx as unknown as { voice: { orchestrator: VoiceOrchestratorApi } }).voice.orchestrator;
  }
  private actor(req: PublicRequest): Actor {
    const id = req.application!.app._id;
    return { type: 'application', id, appId: id };
  }
  private appId(req: PublicRequest): string {
    return req.application!.app._id;
  }

  /** The call must belong to the token's application; otherwise it does not exist for it. */
  private async ownCall(req: PublicRequest, id: string): Promise<string> {
    const sid = uuidParam(id);
    const row = await this.ctx.store.col('call_sessions').findOne({ _id: sid, app_id: this.appId(req) } as never, { projection: { _id: 1 } });
    if (!row) throw new ApiError(404, 'not_found', 'call not found');
    return sid;
  }

  private async requireAiEnabled(req: PublicRequest): Promise<void> {
    const p = await this.ai.policies.get(this.appId(req));
    if (!p.enabled) throw new ApiError(409, 'ai_disabled', 'AI is not enabled for this application');
  }

  // ------------------------------------------------------------------ agents

  @Get('ai/agents')
  @Route('listAiAgents')
  async list(@Req() req: PublicRequest, @Query() query: unknown) {
    const q = parseWith(ListQ, query);
    return guard(async () => ({ items: (await this.ai.agents.list({ kind: q.kind, appId: this.appId(req) })).map(({ providerIds: _p, appId: _a, ...v }) => v) }));
  }

  @Get('ai/disclosure-templates')
  @Route('listAiDisclosureTemplates')
  async disclosureTemplates() {
    return guard(async () => ({ items: await this.ai.disclosure.listApproved() }));
  }

  @Post('ai/agents')
  @Route('createAiAgent')
  @HttpCode(200)
  async create(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(Create, body);
    return guard(async () => {
      await this.requireAiEnabled(req);
      return this.appView(await this.ai.agents.create({ kind: b.kind, name: b.name, appId: this.appId(req), tenantId: b.tenantId ?? null }, this.actor(req), metaOf(req)));
    });
  }

  private appView<T extends { providerIds: string[]; appId: string | null; hasExternalHandover?: boolean }>(d: T): Omit<T, 'providerIds' | 'appId' | 'hasExternalHandover'> {
    const { providerIds: _p, appId: _a, hasExternalHandover: _h, ...rest } = d;
    return rest;
  }

  @Get('ai/agents/:id')
  @Route('getAiAgent')
  async get(@Req() req: PublicRequest, @Param('id') id: string) {
    return guard(async () => {
      const d = await this.ai.agents.getDoc(uuidParam(id), { appId: this.appId(req) });
      return this.appView(await this.ai.agents.detail(d, d.app_id));
    });
  }

  @Patch('ai/agents/:id/draft')
  @Route('updateAiAgentDraft')
  async draft(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(Draft, body);
    return guard(() => this.ai.agents.saveDraft(uuidParam(id), b.config, b.draftRev, this.actor(req), { appId: this.appId(req) }, metaOf(req)));
  }

  @Post('ai/agents/:id/publish')
  @Route('publishAiAgent')
  @HttpCode(200)
  async publish(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(Publish, body);
    return guard(async () => {
      await this.requireAiEnabled(req);
      const { providerIds: _p, hasExternalHandover: _h, ...v } = await this.ai.agents.publish(uuidParam(id), b.draftRev, b.note, this.actor(req), { appId: this.appId(req) }, metaOf(req));
      return v;
    });
  }

  // ------------------------------------------------------------------ call modes

  @Post('calls/:id/ai/start')
  @Route('startCallAi')
  @HttpCode(200)
  async startAi(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(StartAi, body);
    return guard(async () => {
      const sid = await this.ownCall(req, id);
      await this.orch.startAi(sid, { agentId: b.agentId, agentLeg: b.agentLeg ?? 'leave', language: b.language }, this.actor(req), metaOf(req));
      return { ok: true as const };
    });
  }

  @Post('calls/:id/ai/stop')
  @Route('stopCallAi')
  @HttpCode(200)
  async stopAi(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(StopAi, body);
    return guard(async () => {
      const sid = await this.ownCall(req, id);
      // Applications may hand over only to targets the orchestrator allows for their scope (never an external number).
      const target = b.handoverTo as { kind?: string } | null | undefined;
      if (target && target.kind === 'external') throw new AiError('target_not_allowed', 'an application cannot hand over to an external number');
      const tenants = req.bindingScope?.tenantIds ?? null;
      if (tenants && target && target.kind === 'voice_account') {
        const vaId = (b.handoverTo as { voiceAccountId?: string }).voiceAccountId;
        const va = await this.ctx.store.col('voice_accounts').findOne({ _id: vaId, app_id: this.appId(req) } as never, { projection: { tenant_id: 1 } }) as { tenant_id?: string | null } | null;
        if (!va || !va.tenant_id || !tenants.includes(va.tenant_id)) throw new AiError('target_not_allowed', 'the voice account belongs to another tenant');
      }
      await this.orch.stopAi(sid, { handoverTo: b.handoverTo ?? null }, this.actor(req), metaOf(req));
      return { ok: true as const };
    });
  }

  @Post('calls/:id/translation/start')
  @Route('startCallTranslation')
  @HttpCode(200)
  async startTr(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(StartTr, body);
    return guard(async () => {
      const sid = await this.ownCall(req, id);
      await this.orch.startTranslation(sid, b, this.actor(req), metaOf(req));
      return { ok: true as const };
    });
  }

  @Post('calls/:id/translation/stop')
  @Route('stopCallTranslation')
  @HttpCode(200)
  async stopTr(@Req() req: PublicRequest, @Param('id') id: string) {
    return guard(async () => {
      const sid = await this.ownCall(req, id);
      await this.orch.stopTranslation(sid, this.actor(req), metaOf(req));
      return { ok: true as const };
    });
  }

  @Get('calls/:id/transcript')
  @Route('getCallTranscript')
  async transcript(@Req() req: PublicRequest, @Param('id') id: string) {
    return guard(async () => {
      const sid = await this.ownCall(req, id);
      const pol = await this.ai.policies.get(this.appId(req));
      if (!pol.transcriptsAccess) throw new ApiError(403, 'insufficient_scope', 'the owner has not enabled transcript access for this application');
      const list = await this.ai.transcripts.listForCall(sid, { appId: this.appId(req) });
      const t = [...list].reverse().find((x) => x.state === 'complete') ?? list[list.length - 1];
      if (!t) throw new AiError('transcript_not_available', 'the call has no transcript');
      const full = await this.ai.transcripts.get(t.id, { appId: this.appId(req) });
      await this.ai.transcripts.audited(full.id, { type: 'application', id: this.appId(req) }, metaOf(req));
      const { providerName: _p, model: _m, retentionUntil: _r, ...rest } = full;
      return { ...rest, segments: full.segments.map(({ confidence: _c, latencyMs: _l, ...s }) => s), summary: full.summary ? (({ providerName: _pn, model: _mm, ...x }) => x)(full.summary) : null };
    });
  }
}

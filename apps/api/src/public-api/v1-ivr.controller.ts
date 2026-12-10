import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { ApiError, metaOf } from '../http/http-support';
import { mapVoiceError } from '../http/ivr.controller';
import { APP_CONTEXT } from '../http/tokens';
import type { Actor } from '../voice/contracts';
import type { FlowScope } from '../voice/ivr.service';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { parseWith, uuidParam } from './views';

const lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);
const TextPrompt = z.object({ key: z.string().min(1).max(40), lang, text: z.string().trim().min(1).max(1000) }).strict();
const Create = z.object({ name: z.string().trim().min(2).max(80), description: z.string().max(300).optional(), tenantId: z.string().uuid().optional(), languages: z.array(lang).min(1).max(10), defaultLanguage: lang, prompts: z.array(TextPrompt).max(200).optional() }).strict();
const Draft = z.object({ graph: z.unknown().optional(), draftRev: z.number().int().min(1), prompts: z.array(TextPrompt).max(200).optional() }).strict();
const Publish = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional(), ttsProviderId: z.string().min(1).max(64).optional() }).strict();
const Rollback = z.object({ version: z.number().int().min(1) }).strict();
const ListQ = z.object({ cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(100).default(50), q: z.string().max(80).optional(), archived: z.enum(['true', 'false']).optional() });
const SetRoute = z
  .object({ did: z.string().regex(/^\+[1-9][0-9]{6,14}$/), target: z.discriminatedUnion('kind', [z.object({ kind: z.literal('ivr'), flowId: z.string().uuid() }).strict(), z.object({ kind: z.literal('ai_agent'), agentId: z.string().uuid() }).strict()]) })
  .strict();

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw mapVoiceError(e);
  }
}

/** Application API of the IVR module: everything is scoped to the token's application; foreign ids are 404. */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1IvrController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get ivr() {
    return this.ctx.voice.ivr;
  }
  private actor(req: PublicRequest): Actor {
    const id = req.application!.app._id;
    return { type: 'application', id, appId: id };
  }
  private scope(req: PublicRequest): FlowScope {
    return { kind: 'app', appId: req.application!.app._id };
  }
  private view<T extends { appId?: string | null; hasExternalTransfer?: boolean }>(v: T): Omit<T, 'appId' | 'hasExternalTransfer'> {
    const { appId: _a, hasExternalTransfer: _h, ...rest } = v;
    return rest;
  }

  /** Text prompts are upserted by (key, language); the audio comes from text-to-speech at publish. */
  private async upsertPrompts(flowId: string, prompts: z.infer<typeof TextPrompt>[] | undefined, actor: Actor, req: PublicRequest): Promise<void> {
    if (!prompts?.length) return;
    const existing = await this.ctx.voice.prompts.list({ ownerKind: 'ivr_flow', ownerId: flowId });
    for (const p of prompts) {
      const row = existing.find((x) => x.key === p.key && x.lang === p.lang);
      if (row) await this.ctx.voice.prompts.setText(row.id, p.text, actor);
      else await this.ctx.voice.prompts.create({ ownerKind: 'ivr_flow', ownerId: flowId, key: p.key, lang: p.lang, text: p.text }, actor, metaOf(req));
    }
  }

  @Get('ivr/flows')
  @Route('listIvrFlows')
  async list(@Req() req: PublicRequest, @Query() query: unknown) {
    const q = parseWith(ListQ, query);
    return guard(async () => {
      const r = await this.ivr.list(this.scope(req), { q: q.q, archived: q.archived === 'true', cursor: q.cursor, limit: q.limit });
      return { items: r.flows.map((f) => this.view(f)), nextCursor: r.nextCursor };
    });
  }

  @Post('ivr/flows')
  @Route('createIvrFlow')
  @HttpCode(200)
  async create(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(Create, body);
    return guard(async () => {
      const actor = this.actor(req);
      const { prompts, ...rest } = b;
      const d = await this.ivr.create(this.scope(req), { ...rest, appId: actor.appId }, actor, metaOf(req));
      await this.upsertPrompts(d.id, prompts, actor, req);
      return this.view(await this.ivr.detail(d.id, this.scope(req)));
    });
  }

  @Get('ivr/flows/:id')
  @Route('getIvrFlow')
  async get(@Req() req: PublicRequest, @Param('id') id: string) {
    return guard(async () => this.view(await this.ivr.detail(uuidParam(id), this.scope(req))));
  }

  @Patch('ivr/flows/:id/draft')
  @Route('updateIvrFlowDraft')
  async draft(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(Draft, body);
    return guard(async () => {
      const flowId = uuidParam(id);
      const actor = this.actor(req);
      await this.ivr.getDoc(flowId, this.scope(req));
      await this.upsertPrompts(flowId, b.prompts, actor, req);
      if (b.graph === undefined) return { draftRev: b.draftRev, issues: await this.ivr.validateOnly(flowId, this.scope(req)) };
      return this.ivr.saveDraft(flowId, this.scope(req), b.graph, b.draftRev, actor, metaOf(req));
    });
  }

  @Post('ivr/flows/:id/publish')
  @Route('publishIvrFlow')
  @HttpCode(200)
  async publish(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(Publish, body);
    return guard(async () => {
      const flowId = uuidParam(id);
      const actor = this.actor(req);
      const scope = this.scope(req);
      await this.ivr.getDoc(flowId, scope);
      const pending = (await this.ctx.voice.prompts.list({ ownerKind: 'ivr_flow', ownerId: flowId })).filter((p) => !p.hasAudio && p.text);
      if (pending.length) {
        const providerId = b.ttsProviderId ?? (await this.ctx.ai.policies.get(actor.appId!)).allowedProviderIds[0];
        if (!providerId) throw new ApiError(409, 'provider_key_missing', 'no text-to-speech provider is allowed for this application');
        for (const p of pending) await this.ctx.voice.prompts.synthesize(p.id, { providerId }, actor, metaOf(req));
      }
      return this.ivr.publish(flowId, scope, { draftRev: b.draftRev, note: b.note, stepUpFresh: false }, actor, metaOf(req));
    });
  }

  @Post('ivr/flows/:id/rollback')
  @Route('rollbackIvrFlow')
  @HttpCode(200)
  async rollback(@Req() req: PublicRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parseWith(Rollback, body);
    return guard(async () => this.view(await this.ivr.rollback(uuidParam(id), this.scope(req), b.version, false, this.actor(req), metaOf(req))));
  }

  @Get('did-routes')
  @Route('listDidRoutes')
  async routes(@Req() req: PublicRequest) {
    return guard(async () => ({ items: (await this.ctx.voice.didRoutes.list(this.scope(req))).map(({ endpoint: _e, appId: _a, ...v }) => v) }));
  }

  @Post('did-routes')
  @Route('setDidRoute')
  @HttpCode(200)
  async setRoute(@Req() req: PublicRequest, @Body() body: unknown) {
    const b = parseWith(SetRoute, body);
    return guard(async () => {
      const { endpoint: _e, appId: _a, ...v } = await this.ctx.voice.didRoutes.set(b.did, this.scope(req), b.target, this.actor(req), metaOf(req));
      return v;
    });
  }
}

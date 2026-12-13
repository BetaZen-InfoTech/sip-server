import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { CALL_ERROR_STATUS, CallError } from '../telephony/call-model';
import type { Actor } from '../voice/contracts';
import { VoiceError } from '../voice/errors';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uid = (v: string, what = 'resource'): string => {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
};

/** Maps the voice layer's and the runtime's errors to the API envelope. */
export async function voiceGuard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapVoiceError(err);
  }
}
export function mapVoiceError(err: unknown): unknown {
  if (err instanceof VoiceError) return new ApiError(err.status, err.code, err.message, err.details ?? {});
  if (err instanceof CallError) return new ApiError(CALL_ERROR_STATUS[err.code], err.code, err.message);
  return err;
}

const owner = (req: AppRequest): Actor => ({ type: 'owner', id: req.ownerSession!.ownerId, appId: null });

const OWNER_SCOPE = { kind: 'owner' } as const;
const Lang = z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/);
const CreateBody = z
  .object({
    name: z.string().min(2).max(80),
    description: z.string().max(300).optional(),
    appId: z.string().regex(UUID).nullish(),
    tenantId: z.string().regex(UUID).nullish(),
    languages: z.array(Lang).min(1).max(10),
    defaultLanguage: Lang,
  })
  .strict();
const PatchBody = z.object({ name: z.string().min(2).max(80).optional(), description: z.string().max(300).optional() }).strict();
const DraftBody = z.object({ graph: z.unknown(), draftRev: z.number().int().min(1) }).strict();
const ValidateBody = z.object({ graph: z.unknown().optional() }).strict();
const PublishBody = z.object({ draftRev: z.number().int().min(1), note: z.string().max(300).optional() }).strict();
const RollbackBody = z.object({ version: z.number().int().min(1) }).strict();
const ImportBody = z.object({ document: z.unknown(), name: z.string().min(2).max(80).optional() }).strict();
const SimBody = z
  .object({
    source: z.union([z.literal('draft'), z.number().int().min(1)]),
    caller: z.string().max(32).optional(),
    did: z.string().max(32).nullish(),
    at: z.string().max(40).optional(),
    inputs: z.array(z.union([z.object({ digit: z.string().regex(/^[0-9*#]$/) }).strict(), z.object({ timeout: z.literal(true) }).strict(), z.object({ dial: z.enum(['answered', 'failed']) }).strict(), z.object({ mode: z.enum(['handover', 'failed', 'completed']) }).strict(), z.object({ task: z.enum(['ok', 'failed']) }).strict()])).max(100),
  })
  .strict();
const TestCallBody = z.object({ endpointId: z.string().regex(UUID), source: z.enum(['draft', 'published']) }).strict();
const ListQuery = z.object({ q: z.string().max(80).optional(), archived: z.enum(['true', 'false']).optional(), appId: z.string().max(40).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const CallbacksQuery = z.object({ flowId: z.string().regex(UUID).optional(), state: z.enum(['pending', 'done', 'cancelled']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const RunsQuery = z.object({ flowId: z.string().regex(UUID).optional(), outcome: z.string().max(20).optional(), cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

@Controller('ivr')
@UseGuards(OwnerSessionGuard)
export class IvrController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get ivr() {
    return this.ctx.voice.ivr;
  }
  private fresh(req: AppRequest): boolean {
    return this.ctx.auth.isStepUpFresh(req.ownerSession!);
  }

  @Get('settings')
  settings() {
    return voiceGuard(this.ivr.settings());
  }
  @Put('settings')
  @RequireStepUp()
  putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.putSettings(body, owner(req), metaOf(req)));
  }

  @Get('flows')
  flows(@Query() query: unknown) {
    const q = parseBody(ListQuery, query);
    return voiceGuard(this.ivr.list(OWNER_SCOPE, { q: q.q, archived: q.archived === 'true', appId: q.appId, cursor: q.cursor, limit: q.limit }));
  }
  @Post('flows')
  create(@Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.create(OWNER_SCOPE, parseBody(CreateBody, body), owner(req), metaOf(req)));
  }
  @Post('flows/import')
  @HttpCode(201)
  importFlow(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ImportBody, body);
    return voiceGuard(this.ivr.importFlow(OWNER_SCOPE, b.document, b.name, owner(req), metaOf(req)));
  }
  @Get('flows/:id')
  detail(@Param('id') id: string) {
    return voiceGuard(this.ivr.detail(uid(id, 'flow')));
  }
  @Patch('flows/:id')
  patch(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.update(uid(id, 'flow'), OWNER_SCOPE, parseBody(PatchBody, body), owner(req), metaOf(req)));
  }
  @Put('flows/:id/draft')
  draft(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(DraftBody, body);
    return voiceGuard(this.ivr.saveDraft(uid(id, 'flow'), OWNER_SCOPE, b.graph, b.draftRev, owner(req), metaOf(req)));
  }
  @Post('flows/:id/validate')
  @HttpCode(200)
  async validate(@Param('id') id: string, @Body() body: unknown) {
    return { issues: await voiceGuard(this.ivr.validateOnly(uid(id, 'flow'), OWNER_SCOPE, parseBody(ValidateBody, body).graph)) };
  }
  @Post('flows/:id/publish')
  @HttpCode(200)
  publish(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(PublishBody, body);
    return voiceGuard(this.ivr.publish(uid(id, 'flow'), OWNER_SCOPE, { draftRev: b.draftRev, note: b.note, stepUpFresh: this.fresh(req) }, owner(req), metaOf(req)));
  }
  @Post('flows/:id/rollback')
  @HttpCode(200)
  rollback(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.rollback(uid(id, 'flow'), OWNER_SCOPE, parseBody(RollbackBody, body).version, this.fresh(req), owner(req), metaOf(req)));
  }
  @Post('flows/:id/archive')
  @HttpCode(200)
  archive(@Param('id') id: string, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.archive(uid(id, 'flow'), OWNER_SCOPE, true, owner(req), metaOf(req)));
  }
  @Post('flows/:id/unarchive')
  @HttpCode(200)
  unarchive(@Param('id') id: string, @Req() req: AppRequest) {
    return voiceGuard(this.ivr.archive(uid(id, 'flow'), OWNER_SCOPE, false, owner(req), metaOf(req)));
  }
  @Get('flows/:id/versions')
  versions(@Param('id') id: string) {
    return voiceGuard(this.ivr.versionViews(uid(id, 'flow'), OWNER_SCOPE));
  }
  @Get('flows/:id/versions/:v')
  version(@Param('id') id: string, @Param('v') v: string) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new ApiError(404, 'not_found', 'version not found');
    return voiceGuard(this.ivr.versionDetail(uid(id, 'flow'), OWNER_SCOPE, n));
  }
  @Get('flows/:id/export')
  async exportFlow(@Param('id') id: string, @Query('version') version: string | undefined, @Res({ passthrough: true }) res: Response) {
    const which = !version || version === 'draft' ? 'draft' : Number(version);
    if (which !== 'draft' && (!Number.isInteger(which) || which < 1)) throw new ApiError(422, 'validation_failed', 'version must be draft or a number');
    const doc = await voiceGuard(this.ivr.exportFlow(uid(id, 'flow'), OWNER_SCOPE, which));
    res.setHeader('Content-Disposition', `attachment; filename="ivr-${doc.name.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'flow'}.json"`);
    return doc;
  }
  @Post('flows/:id/simulate')
  @HttpCode(200)
  simulate(@Param('id') id: string, @Body() body: unknown) {
    return voiceGuard(this.ivr.simulate(uid(id, 'flow'), OWNER_SCOPE, parseBody(SimBody, body)));
  }
  @Post('flows/:id/test-call')
  @HttpCode(200)
  async testCall(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TestCallBody, body);
    const flowId = uid(id, 'flow');
    await voiceGuard(this.ivr.getDoc(flowId, OWNER_SCOPE));
    if (b.source === 'published' && !(await this.ivr.isRunnable(flowId))) throw new ApiError(409, 'flow_not_published', 'publish the flow first');
    const r = await voiceGuard(this.ctx.calls.originateManaged({ target: { kind: 'endpoint', endpointId: b.endpointId }, controller: { kind: 'ivr', flowId, useDraft: b.source === 'draft' }, actor: owner(req), meta: metaOf(req) }));
    return { sessionId: r.sessionId };
  }
  /** Call-back requests stored by `callback` nodes (AI-01). */
  @Get('callbacks')
  async callbacks(@Query() query: unknown) {
    const q = parseBody(CallbacksQuery, query);
    const tasks = this.ctx.voice.tasks;
    if (!tasks) throw new ApiError(503, 'unavailable', 'the call-back service is not running');
    return { callbacks: await tasks.view({ ...(q.flowId ? { flowId: q.flowId } : {}), ...(q.state ? { state: q.state } : {}), limit: q.limit }) };
  }
  @Get('runs')
  runs(@Query() query: unknown) {
    return voiceGuard(this.ivr.listRuns(OWNER_SCOPE, parseBody(RunsQuery, query)));
  }
  @Get('runs/:sessionId')
  run(@Param('sessionId') sid: string) {
    return voiceGuard(this.ivr.getRun(uid(sid, 'run')));
  }
}

// ---------------------------------------------------------------------------------------------- prompts

const PromptCreate = z.object({ ownerKind: z.enum(['ivr_flow', 'ai_agent']), ownerId: z.string().regex(UUID), key: z.string().min(1).max(40), lang: Lang, text: z.string().max(1000).optional() }).strict();
const PromptText = z.object({ text: z.string().max(1000) }).strict();
const PromptSynth = z.object({ providerId: z.string().min(1).max(64), voice: z.string().max(64).optional(), model: z.string().max(64).optional() }).strict();
const PromptList = z.object({ ownerKind: z.enum(['ivr_flow', 'ai_agent']).optional(), ownerId: z.string().regex(UUID).optional() });
const WAV_TYPES = new Set(['audio/wav', 'audio/x-wav', 'audio/wave']);

@Controller('voice-prompts')
@UseGuards(OwnerSessionGuard)
export class VoicePromptsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}
  private get prompts() {
    return this.ctx.voice.prompts;
  }

  @Get()
  list(@Query() query: unknown) {
    return voiceGuard(this.prompts.list(parseBody(PromptList, query)));
  }
  @Post()
  create(@Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.prompts.create(parseBody(PromptCreate, body), owner(req), metaOf(req)));
  }
  @Patch(':id')
  setText(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.prompts.setText(uid(id, 'prompt'), parseBody(PromptText, body).text, owner(req)));
  }
  @Put(':id/audio')
  upload(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!WAV_TYPES.has(type)) throw new ApiError(415, 'unsupported_media_type', 'send the audio as audio/wav');
    if (!Buffer.isBuffer(body) || body.length === 0) throw new ApiError(422, 'audio_invalid', 'the audio body is empty');
    return voiceGuard(this.prompts.uploadAudio(uid(id, 'prompt'), body, owner(req), metaOf(req)));
  }
  @Post(':id/synthesize')
  @HttpCode(200)
  synthesize(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.prompts.synthesize(uid(id, 'prompt'), parseBody(PromptSynth, body), owner(req), metaOf(req)));
  }
  @Get(':id/audio')
  @Header('Content-Type', 'audio/wav')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async audio(@Param('id') id: string, @Res() res: Response) {
    const wav = await voiceGuard(this.prompts.previewWav(uid(id, 'prompt')));
    res.setHeader('Content-Length', String(wav.length));
    res.end(wav);
  }
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await voiceGuard(this.prompts.remove(uid(id, 'prompt'), owner(req)));
    return { ok: true };
  }
}

// ---------------------------------------------------------------------------------------------- DID routes

const RouteBody = z
  .object({ target: z.discriminatedUnion('kind', [z.object({ kind: z.literal('ivr'), flowId: z.string().regex(UUID) }).strict(), z.object({ kind: z.literal('ai_agent'), agentId: z.string().regex(UUID) }).strict()]) })
  .strict();

@Controller('did-routes')
@UseGuards(OwnerSessionGuard)
export class DidRoutesController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get()
  list() {
    return voiceGuard(this.ctx.voice.didRoutes.list(OWNER_SCOPE));
  }
  @Put(':did')
  set(@Param('did') did: string, @Body() body: unknown, @Req() req: AppRequest) {
    return voiceGuard(this.ctx.voice.didRoutes.set(did, OWNER_SCOPE, parseBody(RouteBody, body).target, owner(req), metaOf(req)));
  }
  @Delete(':did')
  async clear(@Param('did') did: string, @Req() req: AppRequest) {
    await voiceGuard(this.ctx.voice.didRoutes.clear(did, OWNER_SCOPE, owner(req), metaOf(req)));
    return { ok: true };
  }
}

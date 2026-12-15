import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import type { z } from 'zod';
import type { AppContext } from '../app-context';
import { CallControlService, type CallControlContext } from '../apps/call-control.service';
import { ApiError, metaOf, type AppRequest } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { parseRange } from '../telephony/recording.service';
import { routeSpec } from './contract';
import { AppTokenGuard, Route, type PublicRequest } from './guard';
import { IdempotencyInterceptor } from './idempotency';
import { uuidParam } from './views';

/** Builds the service once per context from lazy accessors (the context's parts are plain fields, tests replace some of them). */
const services = new WeakMap<AppContext, CallControlService>();
function serviceOf(ctx: AppContext): CallControlService {
  let s = services.get(ctx);
  if (!s) {
    s = new CallControlService({
      store: ctx.store,
      audit: ctx.audit,
      now: ctx.now,
      runtime: () => ctx.calls,
      recordings: () => ctx.recordings,
      tenancy: () => ctx.tenancy,
      cdr: () => ctx.cdr,
      ai: () => ctx.ai,
      capacityGate: () => ctx.bz.capacityGate,
      application: async (id) => {
        try {
          return await ctx.apps.get(id);
        } catch {
          return null;
        }
      },
    });
    services.set(ctx, s);
  }
  return s;
}

/** The body schema of a route, from the registry (the documented schema is the parsed one). */
function bodyOf<T = Record<string, unknown>>(operationId: string, body: unknown): T {
  const schema = routeSpec(operationId).body as z.ZodType<T>;
  return schema.parse(body ?? {});
}
function queryOf<T>(operationId: string, query: unknown): T {
  return (routeSpec(operationId).query as z.ZodType<T>).parse(query ?? {});
}

/**
 * Common call control, call data and recordings (spec section 22), for every application kind. Each handler only
 * parses the request and hands over to CallControlService, which does the ownership, binding and state checks.
 */
@Controller()
@UseGuards(AppTokenGuard)
@UseInterceptors(IdempotencyInterceptor)
export class V1CallControlController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get svc(): CallControlService {
    return serviceOf(this.ctx);
  }

  private c(req: PublicRequest): CallControlContext {
    const s = req.bindingScope;
    return { app: req.application!.app, scope: { tenantIds: s?.tenantIds ?? null, voiceAccountId: s?.voiceAccountId ?? null }, meta: metaOf(req) };
  }

  // ------------------------------------------------------------------ commands

  @Post('calls/:id/hold')
  @Route('holdCall')
  hold(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.hold(this.c(req), uuidParam(id), bodyOf('holdCall', body), true);
  }

  @Post('calls/:id/resume')
  @Route('resumeCall')
  resume(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.hold(this.c(req), uuidParam(id), bodyOf('resumeCall', body), false);
  }

  @Post('calls/:id/mute')
  @Route('muteCall')
  mute(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.mute(this.c(req), uuidParam(id), bodyOf('muteCall', body), true);
  }

  @Post('calls/:id/unmute')
  @Route('unmuteCall')
  unmute(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.mute(this.c(req), uuidParam(id), bodyOf('unmuteCall', body), false);
  }

  @Post('calls/:id/dtmf')
  @Route('sendCallDtmf')
  dtmf(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    const b = bodyOf<{ digits: string; legId?: string; voiceAccountId?: string }>('sendCallDtmf', body);
    return this.svc.dtmf(this.c(req), uuidParam(id), b, b.digits);
  }

  @Post('calls/:id/play')
  @Route('playCallAudio')
  play(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('playCallAudio', body);
    return this.svc.play(this.c(req), uuidParam(id));
  }

  @Post('calls/:id/transfer')
  @Route('transferCall')
  transfer(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    const b = bodyOf<{ targetVoiceAccountId: string; legId?: string; voiceAccountId?: string }>('transferCall', body);
    return this.svc.transfer(this.c(req), uuidParam(id), b, b.targetVoiceAccountId);
  }

  // `transfer/attended|complete|cancel` have more segments than `transfer`: no clash.
  @Post('calls/:id/transfer/attended')
  @Route('startAttendedTransfer')
  attended(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    const b = bodyOf<{ targetVoiceAccountId: string; legId?: string; voiceAccountId?: string }>('startAttendedTransfer', body);
    return this.svc.transferAttended(this.c(req), uuidParam(id), b, b.targetVoiceAccountId);
  }

  @Post('calls/:id/transfer/complete')
  @Route('completeAttendedTransfer')
  complete(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('completeAttendedTransfer', body);
    return this.svc.transferComplete(this.c(req), uuidParam(id));
  }

  @Post('calls/:id/transfer/cancel')
  @Route('cancelAttendedTransfer')
  cancel(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('cancelAttendedTransfer', body);
    return this.svc.transferCancel(this.c(req), uuidParam(id));
  }

  @Post('calls/:id/forward')
  @Route('forwardCall')
  forward(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.forward(this.c(req), uuidParam(id), bodyOf<{ targetVoiceAccountId: string }>('forwardCall', body).targetVoiceAccountId);
  }

  @Post('calls/:id/park')
  @Route('parkCall')
  park(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    const b = bodyOf<{ timeoutSeconds?: number; legId?: string; voiceAccountId?: string }>('parkCall', body);
    return this.svc.park(this.c(req), uuidParam(id), b, b.timeoutSeconds);
  }

  @Post('calls/:id/retrieve')
  @Route('retrieveCall')
  retrieve(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.retrieve(this.c(req), uuidParam(id), bodyOf<{ targetVoiceAccountId: string }>('retrieveCall', body).targetVoiceAccountId);
  }

  @Post('calls/:id/merge')
  @Route('mergeCalls')
  merge(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.merge(this.c(req), uuidParam(id), bodyOf<{ otherCallId: string }>('mergeCalls', body).otherCallId);
  }

  @Post('calls/:id/conference')
  @Route('createCallConference')
  conference(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.createConference(this.c(req), uuidParam(id), bodyOf<{ targetVoiceAccountIds: string[] }>('createCallConference', body).targetVoiceAccountIds);
  }

  @Post('calls/:id/participants')
  @Route('addCallParticipant')
  addParticipant(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    return this.svc.addParticipant(this.c(req), uuidParam(id), bodyOf<{ targetVoiceAccountId: string }>('addCallParticipant', body).targetVoiceAccountId);
  }

  @Post('calls/:id/participants/:legId/remove')
  @Route('removeCallParticipant')
  removeParticipant(@Param('id') id: string, @Param('legId') legId: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('removeCallParticipant', body);
    const params = routeSpec('removeCallParticipant').params!.safeParse({ id, legId });
    if (!params.success) throw new ApiError(404, 'not_found', 'not found');
    return this.svc.removeParticipant(this.c(req), uuidParam(id), legId);
  }

  // ------------------------------------------------------------------ call data

  @Get('calls/:id/participants')
  @Route('listCallParticipants')
  participants(@Param('id') id: string, @Req() req: PublicRequest) {
    return this.svc.participants(this.c(req), uuidParam(id));
  }

  @Get('calls/:id/events')
  @Route('getCallEvents')
  events(@Param('id') id: string, @Query() query: unknown, @Req() req: PublicRequest) {
    return this.svc.events(this.c(req), uuidParam(id), queryOf('getCallEvents', query));
  }

  @Get('calls/:id/cdr')
  @Route('getCallCdr')
  cdr(@Param('id') id: string, @Req() req: PublicRequest) {
    return this.svc.cdr(this.c(req), uuidParam(id));
  }

  @Get('calls/:id/quality')
  @Route('getCallQuality')
  quality(@Param('id') id: string, @Req() req: PublicRequest) {
    return this.svc.quality(this.c(req), uuidParam(id));
  }

  @Get('calls/:id/summary')
  @Route('getCallSummary')
  summary(@Param('id') id: string, @Req() req: PublicRequest) {
    return this.svc.summary(this.c(req), uuidParam(id));
  }

  // ------------------------------------------------------------------ recordings

  @Post('calls/:id/recording/start')
  @Route('startCallRecording')
  recStart(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('startCallRecording', body);
    return this.svc.recording(this.c(req), uuidParam(id), 'start');
  }

  @Post('calls/:id/recording/pause')
  @Route('pauseCallRecording')
  recPause(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('pauseCallRecording', body);
    return this.svc.recording(this.c(req), uuidParam(id), 'pause');
  }

  @Post('calls/:id/recording/resume')
  @Route('resumeCallRecording')
  recResume(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('resumeCallRecording', body);
    return this.svc.recording(this.c(req), uuidParam(id), 'resume');
  }

  @Post('calls/:id/recording/stop')
  @Route('stopCallRecording')
  recStop(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('stopCallRecording', body);
    return this.svc.recording(this.c(req), uuidParam(id), 'stop');
  }

  @Get('recordings')
  @Route('listRecordings')
  listRecordings(@Query() query: unknown, @Req() req: PublicRequest) {
    return this.svc.listRecordings(this.c(req), queryOf('listRecordings', query));
  }

  @Get('recordings/:id')
  @Route('getRecording')
  getRecording(@Param('id') id: string, @Req() req: PublicRequest) {
    return this.svc.getRecording(this.c(req), uuidParam(id));
  }

  @Post('recordings/:id/access')
  @Route('createRecordingAccess')
  access(@Param('id') id: string, @Body() body: unknown, @Req() req: PublicRequest) {
    bodyOf('createRecordingAccess', body);
    return this.svc.access(this.c(req), uuidParam(id));
  }
}

/**
 * The audio behind a recording access URL. No bearer token: the signed, short-lived token of the URL is the credential and
 * it is bound to the application and workstation of the recording's call (a different recording or application cannot use it).
 */
@Controller()
export class V1RecordingAudioController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('recordings/:id/audio')
  @Route('getRecordingAudio')
  async audio(@Param('id') id: string, @Query() query: unknown, @Req() req: AppRequest, @Res() res: Response) {
    const q = queryOf<{ t: string; download?: '1' | '0' }>('getRecordingAudio', query);
    const dl = q.download === '1';
    const { res: up, rec, release } = await serviceOf(this.ctx).openAudio(uuidParam(id), q.t, dl, metaOf(req), req.headers['if-range'] ? null : parseRange(req.headers.range));
    res.status(up.status);
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${dl ? 'attachment' : 'inline'}; filename="${rec.name}.wav"`);
    for (const [h, name] of [['content-length', 'Content-Length'], ['accept-ranges', 'Accept-Ranges'], ['content-range', 'Content-Range']] as const) {
      const v = up.headers.get(h);
      if (v) res.setHeader(name, v);
    }
    if (!up.body) {
      release();
      res.end();
      return;
    }
    const stream = Readable.fromWeb(up.body as never);
    res.on('close', () => {
      release();
      stream.destroy();
    });
    stream.on('error', () => {
      release();
      res.destroy();
    });
    stream.pipe(res);
  }
}

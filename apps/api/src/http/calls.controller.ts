import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import type { AppContext } from '../app-context';
import {
  CALL_ERROR_STATUS,
  CallError,
  CdrQuery,
  DtmfInput,
  FINAL_STATES,
  HangupInput,
  HistoryQuery,
  LEG_ID_RE,
  MergeInput,
  OriginateInput,
  ParticipantInput,
  RecordingsQuery,
  TransferInput,
  eventView,
  isInternalDestination,
  sessionView,
  type CallDetailResponse,
  type CallHistoryResponse,
  type CallSessionDoc,
  type CallEventDoc,
} from '../telephony/call-model';
import { decodeCursor, encodeCursor } from '../telephony/recording.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function id(v: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', 'not found');
  return v;
}
function legId(v: string): string {
  if (!LEG_ID_RE.test(v)) throw new ApiError(404, 'not_found', 'not found');
  return v;
}

/** Runtime and recording errors to the API envelope. Unknown errors pass through (500, logged). */
export async function callsGuard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof CallError) throw new ApiError(CALL_ERROR_STATUS[err.code], err.code, err.message);
    throw err;
  }
}

function stepUp(ctx: AppContext, req: AppRequest): void {
  if (!ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Call control: live calls, history, settings and the owner's commands (blueprint §13, §24). */
@Controller('calls')
@UseGuards(OwnerSessionGuard)
export class CallsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get calls() {
    return this.ctx.calls;
  }

  @Get('active')
  active() {
    return this.calls.active();
  }

  @Get('history')
  async history(@Query() query: unknown): Promise<CallHistoryResponse> {
    const q = parseBody(HistoryQuery, query);
    const and: Record<string, unknown>[] = [{ state: q.state ? q.state : { $in: [...FINAL_STATES] } }];
    if (q.direction) and.push({ direction: q.direction });
    if (q.q) {
      const re = new RegExp(`^${escapeRe(q.q)}`);
      and.push({ $or: [{ from: re }, { to: re }, { did: re }, { trunk_name: re }, { _id: re }] });
    }
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      and.push({ $or: [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.ctx.store
      .col<CallSessionDoc>('call_sessions')
      .find({ $and: and }, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { sessions: page.map((s) => sessionView(s)), nextCursor: rows.length > q.limit && last ? encodeCursor(last.created_at, last._id) : null };
  }

  @Get('settings')
  async settings() {
    return { ...(await this.calls.settings()), status: await this.calls.status() };
  }

  @Put('settings')
  @RequireStepUp()
  async putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    const s = await this.calls.updateSettings(body, req.ownerSession!.ownerId, metaOf(req));
    return { ...s, status: await this.calls.status() };
  }

  /** Emergency stop: deliberately needs no step-up, so it works at any moment. Unblocking does need it. */
  @Post('outbound/block')
  @HttpCode(200)
  async block(@Req() req: AppRequest) {
    return this.calls.setOutboundBlocked(true, req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('outbound/unblock')
  @HttpCode(200)
  @RequireStepUp()
  async unblock(@Req() req: AppRequest) {
    return this.calls.setOutboundBlocked(false, req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('originate')
  @HttpCode(202)
  async originate(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(OriginateInput, body);
    if (!isInternalDestination(b.destination)) stepUp(this.ctx, req);
    return callsGuard(this.calls.originate(b.endpointId, b.destination, req.ownerSession!.ownerId, metaOf(req)));
  }

  /** Hang up a channel that no controlled call owns (shown under "uncontrolled"). */
  @Post('channels/:channelId/hangup')
  @HttpCode(204)
  async hangupChannel(@Param('channelId') channelId: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.hangupChannel(legId(channelId), req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get(':id')
  async detail(@Param('id') sid: string): Promise<CallDetailResponse> {
    const doc = await this.ctx.store.col<CallSessionDoc>('call_sessions').findOne({ _id: id(sid) });
    if (!doc) throw new ApiError(404, 'not_found', 'call not found');
    const [events, recordings, cdr] = await Promise.all([
      this.ctx.store.col<CallEventDoc>('call_events').find({ session_id: doc._id }, { sort: { seq: 1 }, limit: 1000 }).toArray(),
      this.ctx.recordings.forSession(doc._id),
      this.ctx.cdr.forSession(doc._id),
    ]);
    const live = recordings.find((r) => r.state === 'recording' || r.state === 'paused');
    return {
      session: sessionView(doc, live ? { id: live.id, state: live.state as 'recording' | 'paused' } : null),
      events: events.map(eventView),
      recordings,
      cdr,
    };
  }

  @Post(':id/hangup')
  @HttpCode(204)
  async hangup(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(HangupInput, body);
    await callsGuard(this.calls.hangup(id(sid), b, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/legs/:legId/hold')
  @HttpCode(204)
  async hold(@Param('id') sid: string, @Param('legId') leg: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.hold(id(sid), legId(leg), true, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/legs/:legId/unhold')
  @HttpCode(204)
  async unhold(@Param('id') sid: string, @Param('legId') leg: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.hold(id(sid), legId(leg), false, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/legs/:legId/mute')
  @HttpCode(204)
  async mute(@Param('id') sid: string, @Param('legId') leg: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.mute(id(sid), legId(leg), true, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/legs/:legId/unmute')
  @HttpCode(204)
  async unmute(@Param('id') sid: string, @Param('legId') leg: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.mute(id(sid), legId(leg), false, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/legs/:legId/dtmf')
  @HttpCode(204)
  async dtmf(@Param('id') sid: string, @Param('legId') leg: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(DtmfInput, body);
    await callsGuard(this.calls.dtmf(id(sid), legId(leg), b.digits, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/transfer')
  @HttpCode(204)
  async transfer(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TransferInput, body);
    await callsGuard(this.calls.transfer(id(sid), b, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/merge')
  @HttpCode(204)
  async merge(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(MergeInput, body);
    await callsGuard(this.calls.merge(id(sid), id(b.otherSessionId), req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/participants')
  @HttpCode(204)
  async addParticipant(@Param('id') sid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ParticipantInput, body);
    await callsGuard(this.calls.addParticipant(id(sid), b.endpointId, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete(':id/participants/:legId')
  @HttpCode(204)
  async removeParticipant(@Param('id') sid: string, @Param('legId') leg: string, @Req() req: AppRequest) {
    await callsGuard(this.calls.removeParticipant(id(sid), legId(leg), req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/recording/:action')
  @HttpCode(200)
  async recording(@Param('id') sid: string, @Param('action') action: string, @Req() req: AppRequest) {
    if (action !== 'start' && action !== 'pause' && action !== 'resume' && action !== 'stop') throw new ApiError(404, 'not_found', 'not found');
    const rec = await callsGuard(this.calls.recordingCommand(id(sid), action, req.ownerSession!.ownerId, metaOf(req)));
    return { recording: rec ? { id: rec._id, state: rec.state } : null };
  }
}

/** Recordings: list, policy, playback grants and the audio stream (SEC-17). */
@Controller('recordings')
@UseGuards(OwnerSessionGuard)
export class RecordingsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get()
  list(@Query() query: unknown) {
    return callsGuard(this.ctx.recordings.list(parseBody(RecordingsQuery, query)));
  }

  @Get('policy')
  policy() {
    return this.ctx.recordings.policy();
  }

  @Put('policy')
  @RequireStepUp()
  putPolicy(@Body() body: unknown, @Req() req: AppRequest) {
    return this.ctx.recordings.setPolicy(body, req.ownerSession!.ownerId, metaOf(req));
  }

  @Post('retention/run')
  @HttpCode(200)
  run(@Req() req: AppRequest) {
    return callsGuard(this.ctx.recordings.sweep(req.ownerSession!.ownerId, metaOf(req)));
  }

  @Post(':id/playback')
  @HttpCode(200)
  @RequireStepUp()
  playback(@Param('id') rid: string, @Req() req: AppRequest) {
    return callsGuard(this.ctx.recordings.grantPlayback(id(rid), req.ownerSession!.sessionId, req.ownerSession!.ownerId, metaOf(req)));
  }

  /** The token only works for this session and this recording, for five minutes. The audio comes straight from Asterisk. */
  @Get(':id/audio')
  async audio(@Param('id') rid: string, @Query('t') token: string | undefined, @Query('download') download: string | undefined, @Req() req: AppRequest, @Res() res: Response) {
    if (typeof token !== 'string' || token.length > 100) throw new ApiError(404, 'not_found', 'not found');
    const dl = download === '1';
    const { res: up, rec, release } = await callsGuard(
      this.ctx.recordings.openAudio(id(rid), token, req.ownerSession!.sessionId, req.ownerSession!.ownerId, dl, metaOf(req)),
    );
    res.status(200);
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `${dl ? 'attachment' : 'inline'}; filename="${rec.name}.wav"`);
    const len = up.headers.get('content-length');
    if (len && /^[0-9]+$/.test(len)) res.setHeader('Content-Length', len);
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

  @Delete(':id')
  @HttpCode(204)
  @RequireStepUp()
  async remove(@Param('id') rid: string, @Req() req: AppRequest) {
    await callsGuard(this.ctx.recordings.delete(id(rid), req.ownerSession!.ownerId, metaOf(req)));
  }
}

@Controller('cdr')
@UseGuards(OwnerSessionGuard)
export class CdrController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('status')
  status() {
    return this.ctx.cdr.status();
  }

  @Get()
  list(@Query() query: unknown) {
    return callsGuard(this.ctx.cdr.list(parseBody(CdrQuery, query)));
  }
}

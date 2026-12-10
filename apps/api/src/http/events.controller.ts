import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError } from '../apps/application.service';
import { WebhookError } from '../apps/webhook.service';
import { DISPATCH_STATES, EventsAdminError } from '../events/events-admin.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limit = z.coerce.number().int().min(1).max(200).default(50);

const EventsQuery = z.object({ cursor: z.string().max(20).optional(), limit, type: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/).optional() }).strict();
const DispatchesQuery = z
  .object({ state: z.enum(DISPATCH_STATES as unknown as [string, ...string[]]).optional(), endpointId: z.string().regex(UUID).optional(), cursor: z.string().max(100).optional(), limit })
  .strict();
const ReplayDead = z.object({ since: z.iso.datetime({ offset: true }).optional() }).strict();

function id(v: string, what: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
}

function mapErrors(err: unknown): never {
  if (err instanceof AppError && err.code === 'not_found') throw new ApiError(404, 'not_found', err.message);
  if (err instanceof WebhookError) throw new ApiError({ not_found: 404, unsafe_url: 422, limit: 409 }[err.code], err.code, err.message);
  if (err instanceof EventsAdminError) throw new ApiError({ not_found: 404, invalid_state: 409, validation_failed: 422 }[err.code], err.code, err.message);
  throw err;
}

/**
 * Owner views of the event outbox and the webhook delivery queue (HOOK-01..03): what was published,
 * what was delivered, what is retrying or dead, and manual replay. Secret rotation lives with the
 * other webhook routes in ApplicationsController.
 */
@Controller()
@UseGuards(OwnerSessionGuard)
export class EventsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('events/status')
  async status() {
    return { worker: await this.ctx.events.worker.status(), streams: this.ctx.events.stream.status() };
  }

  @Get('applications/:id/events')
  async events(@Param('id') appId: string, @Query() query: unknown) {
    const q = parseBody(EventsQuery, query);
    await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    return this.ctx.events.admin.listEvents(appId, q).catch(mapErrors);
  }

  @Get('applications/:id/dispatches')
  async dispatches(@Param('id') appId: string, @Query() query: unknown) {
    const q = parseBody(DispatchesQuery, query);
    await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    return this.ctx.events.admin.listDispatches(appId, q as Parameters<typeof this.ctx.events.admin.listDispatches>[1]).catch(mapErrors);
  }

  @Get('applications/:id/dispatches/:did')
  async dispatch(@Param('id') appId: string, @Param('did') did: string) {
    return this.ctx.events.admin.getDispatch(id(appId, 'application'), id(did, 'dispatch')).catch(mapErrors);
  }

  /** Replaying re-sends an already published event: audited, no step-up (the receiver sees the same event id). */
  @Post('applications/:id/dispatches/:did/replay')
  @HttpCode(200)
  async replay(@Param('id') appId: string, @Param('did') did: string, @Req() req: AppRequest) {
    return this.ctx.events.admin.replay(id(appId, 'application'), id(did, 'dispatch'), req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
  }

  @Post('applications/:id/webhooks/:wid/replay-dead')
  @HttpCode(200)
  async replayDead(@Param('id') appId: string, @Param('wid') wid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(ReplayDead, body);
    return this.ctx.events.admin.replayDead(id(appId, 'application'), id(wid, 'webhook'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
  }
}

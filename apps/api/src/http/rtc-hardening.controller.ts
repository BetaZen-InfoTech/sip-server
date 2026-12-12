import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { JobError } from '../jobs/job.service';
import { RtcError } from '../rtc/contracts';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const TicketBody = z.object({ endpointId: z.string().uuid() }).strict();

function mapErrors(err: unknown): never {
  if (err instanceof RtcError) throw new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
  throw err;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    return mapErrors(err);
  }
}

/** Phase 13 (ADR-59, ADR-61): WebSocket tickets for the owner softphone, the ticket policy and the TURN quotas. */
@Controller('rtc')
@UseGuards(OwnerSessionGuard)
export class RtcHardeningController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  /** A new single-use WebSocket ticket for an owner endpoint (the panel softphone reconnect). */
  @Post('ws-ticket')
  @HttpCode(200)
  async ticket(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(TicketBody, body);
    const take = this.limiter.take('ws-ticket', 30);
    if (!take.ok) throw new ApiError(429, 'rate_limited', 'too many requests; wait a moment', { retryAfter: take.retryAfterSec });
    return guarded(() => this.ctx.wsTickets.issue({ kind: 'owner_endpoint', endpointId: input.endpointId }, { boundIp: req.ip ?? null }));
  }

  @Get('ws-ticket/settings')
  async ticketSettings() {
    return this.ctx.wsTickets.view();
  }

  @Put('ws-ticket/settings')
  @RequireStepUp()
  async putTicketSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => {
      await this.ctx.wsTickets.updateSettings(body, req.ownerSession!.ownerId, metaOf(req));
      return this.ctx.wsTickets.view();
    });
  }

  @Get('quotas')
  async quotas() {
    const apps = await this.ctx.store.col<{ _id: string; name: string }>('applications').find({}, { projection: { name: 1 } }).limit(500).toArray();
    const names = new Map(apps.map((a) => [a._id, a.name]));
    const [settings, usage] = await Promise.all([this.ctx.rtc.quotas.get(), this.ctx.rtc.quotas.usage(names)]);
    return { settings, usage };
  }

  /** Saves the quotas; when TURN is installed and enabled the coturn limits are applied through the agent (job). */
  @Put('quotas')
  @RequireStepUp()
  async putQuotas(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => {
      const ownerId = req.ownerSession!.ownerId;
      const settings = await this.ctx.rtc.quotas.update(body, ownerId, metaOf(req));
      const status = await this.ctx.rtc.status();
      let jobId: string | null = null;
      let applyPending: { reason: string } | null = null;
      if (status.installed && status.enabled && status.turn.relayRange) {
        try {
          jobId = (await this.ctx.rtc.apply({ enabled: true, relayMin: status.turn.relayRange.min, relayMax: status.turn.relayRange.max }, ownerId, metaOf(req)))._id;
        } catch (err) {
          // The quotas ARE saved; only the coturn apply could not start (for example another job is running). Say so instead of failing the save.
          applyPending = { reason: err instanceof Error ? err.message : String(err) };
        }
      }
      return { settings, jobId, applyPending };
    });
  }
}

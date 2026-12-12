import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { JobError } from '../jobs/job.service';
import { RtcError } from '../rtc/contracts';
import { FraudError } from '../security/fraud/fraud-guard.service';
import { OrphanError } from '../security/orphan-sweeper';
import { BanInput, BansQuery, FraudEventsQuery, FraudLimitsQuery, OrphanDeleteInput } from '../security/security-model';
import { SipGuardError } from '../security/sip-guard.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

/** Domain errors of the SIP security module -> the standard admin error envelope. */
function mapErrors(err: unknown): never {
  if (err instanceof FraudError || err instanceof SipGuardError || err instanceof OrphanError || err instanceof RtcError) {
    throw new ApiError(err.status, err.code, err.message, 'extra' in err ? (err.extra as Record<string, unknown>) : undefined);
  }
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

/** Owner panel: SIP fraud protection, SIP address bans (fail2ban), spend caps and orphan endpoints (ADR-62, ADR-63). */
@Controller('security')
@UseGuards(OwnerSessionGuard)
export class SecurityController {
  private readonly limiter = new TokenBucketLimiter();

  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('sip')
  async overview() {
    return guarded(async () => {
      const [policy, refusals, bans, orphans, suspended, ban] = await Promise.all([
        this.ctx.fraud.policy(),
        this.ctx.fraud.refusalsToday(),
        this.ctx.sipGuard.activeCount(),
        this.ctx.orphans.count(),
        this.ctx.suspension.suspendedCount(),
        this.ctx.sipGuard.refresh().catch(() => null),
      ]);
      return {
        fraud: { international: policy.international, homeCountryCode: policy.homeCountryCode, blockedPrefixes: policy.blockedPrefixes.length, refusalsToday: refusals },
        bans: { active: bans, jail: ban ?? this.ctx.sipGuard.jailSnapshot() },
        orphans,
        suspendedEndpoints: suspended,
        wsAuth: this.ctx.wsTickets.counters(),
      };
    });
  }

  // ------------------------------------------------------------ fraud policy and limits

  @Get('fraud-policy')
  async policy() {
    return guarded(() => this.ctx.fraud.policy());
  }

  @Put('fraud-policy')
  @RequireStepUp()
  async putPolicy(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(() => this.ctx.fraud.updatePolicy(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('fraud-limits')
  async limits(@Query() query: unknown) {
    const q = parseBody(FraudLimitsQuery, query);
    return guarded(() => this.ctx.fraud.listLimits(q));
  }

  @Put('fraud-limits/:key')
  @RequireStepUp()
  async putLimit(@Param('key') key: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guarded(() => this.ctx.fraud.putLimit(key, body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete('fraud-limits/:key')
  @RequireStepUp()
  async deleteLimit(@Param('key') key: string, @Req() req: AppRequest) {
    return guarded(async () => {
      await this.ctx.fraud.deleteLimit(key, req.ownerSession!.ownerId, metaOf(req));
      return { deleted: true };
    });
  }

  @Get('fraud-events')
  async events(@Query() query: unknown) {
    const q = parseBody(FraudEventsQuery, query);
    return guarded(() => this.ctx.fraud.events(q));
  }

  /** Today's spend against the caps, and the trunks that have no cost rate card (caps cannot be enforced for them). */
  @Get('spend')
  async spend() {
    return guarded(async () => {
      await this.ctx.fraud.spend.ensureFresh();
      const [policy, overrides, unrated] = await Promise.all([this.ctx.fraud.policy(), this.ctx.fraud.overrides(), this.ctx.fraud.unratedTrunks()]);
      const snap = this.ctx.fraud.spend.snapshot();
      return {
        day: snap.day,
        at: snap.at?.toISOString() ?? null,
        currency: snap.currency,
        globalMicros: this.ctx.fraud.spend.spentGlobal(),
        apps: [...snap.apps.keys()].map((id) => ({ appId: id, micros: this.ctx.fraud.spend.spentApp(id), capMicros: overrides.get(`app:${id}`)?.daily_spend_micros ?? policy.spend.appDailyMicros })),
        endpoints: [...snap.endpoints.keys()].map((n) => ({ endpoint: n, micros: this.ctx.fraud.spend.spentEndpoint(n), capMicros: overrides.get(`endpoint:${n}`)?.daily_spend_micros ?? policy.spend.endpointDailyMicros })),
        caps: { globalMicros: policy.spend.globalDailyMicros, appMicros: policy.spend.appDailyMicros, endpointMicros: policy.spend.endpointDailyMicros },
        currencyMismatch: snap.currencyMismatch,
        unratedTrunks: unrated,
      };
    });
  }

  // ------------------------------------------------------------ bans (fail2ban)

  @Get('bans')
  async bans(@Query() query: unknown) {
    const q = parseBody(BansQuery, query);
    return guarded(async () => {
      await this.ctx.sipGuard.refresh().catch(() => null);
      return this.ctx.sipGuard.page(q);
    });
  }

  @Post('bans')
  @HttpCode(202)
  @RequireStepUp()
  async ban(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(BanInput, body);
    return guarded(() => this.ctx.sipGuard.ban(input.ip, input.reason, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Delete('bans/:ip')
  @HttpCode(202)
  @RequireStepUp()
  async unban(@Param('ip') ip: string, @Req() req: AppRequest) {
    return guarded(() => this.ctx.sipGuard.unban(ip, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Get('ban-settings')
  async banSettings() {
    return guarded(() => this.ctx.sipGuard.settingsView());
  }

  @Put('ban-settings')
  @HttpCode(202)
  @RequireStepUp()
  async putBanSettings(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(() => this.ctx.sipGuard.updateSettings(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  // ------------------------------------------------------------ orphan endpoints

  @Get('orphans')
  async orphans() {
    return guarded(() => this.ctx.orphans.list());
  }

  @Post('orphans/sweep')
  @HttpCode(200)
  async sweep() {
    const take = this.limiter.take('orphan-sweep', 6);
    if (!take.ok) throw new ApiError(429, 'rate_limited', 'too many requests; wait a moment', { retryAfter: take.retryAfterSec });
    return guarded(() => this.ctx.orphans.sweep());
  }

  @Delete('orphans/:endpointId')
  @RequireStepUp()
  async deleteOrphan(@Param('endpointId') endpointId: string, @Body() body: unknown, @Req() req: AppRequest) {
    parseBody(OrphanDeleteInput, body);
    return guarded(async () => {
      await this.ctx.orphans.deleteOrphan(endpointId, req.ownerSession!.ownerId, metaOf(req));
      return { deleted: true };
    });
  }
}

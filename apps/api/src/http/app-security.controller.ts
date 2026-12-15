import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError, MAX_TOKEN_TTL_SECONDS, MIN_TOKEN_TTL_SECONDS, TOKEN_TTL_SECONDS } from '../apps/application.service';
import { MAX_ALLOWED_CIDRS } from '../apps/ip-allow';
import { ApiLogQuery, queryApiLogs } from '../public-api/api-log';
import { registerAdminSchema } from './admin-openapi';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UpdateSecurity = z
  .object({
    allowedCidrs: z.array(z.string().trim().min(1).max(80)).max(MAX_ALLOWED_CIDRS).optional(),
    tokenTtlSeconds: z.number().int().min(MIN_TOKEN_TTL_SECONDS).max(MAX_TOKEN_TTL_SECONDS).optional(),
  })
  .strict();
const RotateCredential = z.object({ overlapHours: z.number().int().min(0).max(168).default(24), label: z.string().trim().max(80).optional() }).strict();

registerAdminSchema('PATCH', '/applications/:id/security', { body: UpdateSecurity, summary: 'Set the application IP allow-list and access-token lifetime (step-up)' });
registerAdminSchema('POST', '/applications/:id/credentials/:cid/rotate', { body: RotateCredential, summary: 'Create a new credential and revoke the old one after an overlap (step-up; the new secret is shown once)' });
registerAdminSchema('GET', '/applications/:id/api-logs', { query: ApiLogQuery, summary: 'API request log of one application (metadata only, cursor pagination)' });

function id(v: string, what: string): string {
  if (!UUID.test(v)) throw new ApiError(404, 'not_found', `${what} not found`);
  return v;
}

function mapErrors(err: unknown): never {
  if (err instanceof AppError) {
    const status = err.code === 'not_found' ? 404 : err.code === 'invalid_state' ? 409 : 400;
    // a rejected CIDR or lifetime is a validation problem, not a state conflict
    if (err.code === 'invalid_state' && /network|CIDR|prefix|lifetime|overlapHours|IP address/i.test(err.message)) throw new ApiError(422, 'validation_failed', err.message);
    throw new ApiError(status, err.code, err.message);
  }
  throw err;
}

/** Per-application security: allowed networks, token lifetime, credential rotation and the API request log (design D13). */
@Controller('applications')
@UseGuards(OwnerSessionGuard)
export class AppSecurityController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get(':id/security')
  async security(@Param('id') appId: string) {
    const a = await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    return { allowedCidrs: a.allowed_cidrs ?? [], tokenTtlSeconds: a.token_ttl_seconds ?? TOKEN_TTL_SECONDS, limits: { maxCidrs: MAX_ALLOWED_CIDRS, minTokenTtlSeconds: MIN_TOKEN_TTL_SECONDS, maxTokenTtlSeconds: MAX_TOKEN_TTL_SECONDS, maxOverlapHours: 168 } };
  }

  /** The owner's own panel access is not subject to the list. A wrong list only locks out the application's API clients. */
  @Patch(':id/security')
  @RequireStepUp()
  async update(@Param('id') appId: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(UpdateSecurity, body);
    const a = await this.ctx.apps.updateSecurity(id(appId, 'application'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return { allowedCidrs: a.allowed_cidrs ?? [], tokenTtlSeconds: a.token_ttl_seconds ?? TOKEN_TTL_SECONDS };
  }

  @Post(':id/credentials/:cid/rotate')
  @RequireStepUp()
  async rotate(@Param('id') appId: string, @Param('cid') cid: string, @Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(RotateCredential, body);
    const r = await this.ctx.apps.rotateCredential(id(appId, 'application'), id(cid, 'credential'), input, req.ownerSession!.ownerId, metaOf(req)).catch(mapErrors);
    return {
      id: r.id,
      clientId: r.clientId,
      clientSecret: r.clientSecret,
      createdAt: r.createdAt.toISOString(),
      oldCredentialId: r.oldCredentialId,
      oldCredentialRevokesAt: r.oldCredentialRevokesAt.toISOString(),
      notice:
        input.overlapHours === 0
          ? 'Copy the new client secret now. It is not stored and cannot be shown again. The old credential was revoked immediately.'
          : `Copy the new client secret now. It is not stored and cannot be shown again. The old credential stops working at ${r.oldCredentialRevokesAt.toISOString()}; switch your client before then.`,
    };
  }

  @Get(':id/api-logs')
  @HttpCode(200)
  async apiLogs(@Param('id') appId: string, @Query() query: unknown) {
    const a = await this.ctx.apps.get(id(appId, 'application')).catch(mapErrors);
    const q = parseBody(ApiLogQuery, query ?? {});
    try {
      return await queryApiLogs(this.ctx.store, a._id, q);
    } catch (err) {
      if (err instanceof RangeError) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      throw err;
    }
  }
}

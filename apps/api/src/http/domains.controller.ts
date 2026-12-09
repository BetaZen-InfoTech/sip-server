import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { DomainError } from '../domains/domain.service';
import { DOMAIN_ROLES } from '../domains/domain-roles';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const roleNames = DOMAIN_ROLES.map((r) => r.role) as [string, ...string[]];

const UpdateDomains = z.object({
  baseDomain: z.string().trim().min(4).max(253),
  publicIpv4: z.string().trim().max(15).nullable().optional(),
  hosts: z
    .record(
      z.enum(roleNames),
      z.object({ fqdn: z.string().trim().min(4).max(253).optional(), enabled: z.boolean().optional() }).strict(),
    )
    .optional(),
});

const DOMAIN_ERROR_STATUS: Record<DomainError['code'], number> = {
  invalid_domain: 422,
  invalid_ip: 422,
  duplicate_fqdn: 422,
  not_configured: 409,
  no_public_ip: 409,
  busy: 409,
};

export function domainErrorToApi(err: unknown): never {
  if (err instanceof DomainError) throw new ApiError(DOMAIN_ERROR_STATUS[err.code], err.code, err.message);
  throw err;
}

/** Domains & DNS (blueprint §6): hostnames, public IP, real DNS verification, zone export. */
@Controller('domains')
@UseGuards(OwnerSessionGuard)
export class DomainsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get()
  async get() {
    return this.ctx.domains.overview();
  }

  /** Changing hostnames changes where the server answers and which certificates are requested. */
  @Put()
  @RequireStepUp()
  async put(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(UpdateDomains, body);
    return this.ctx.domains.update(input, req.ownerSession!.ownerId, metaOf(req)).catch(domainErrorToApi);
  }

  @Post('verify')
  @HttpCode(200)
  async verify(@Req() req: AppRequest) {
    return this.ctx.domains.verify(req.ownerSession!.ownerId, metaOf(req)).catch(domainErrorToApi);
  }

  @Get('zone')
  async zone(@Query('format') format: string | undefined, @Res() res: Response) {
    const f = z.enum(['bind', 'csv', 'json']).parse(format ?? 'bind');
    const out = await this.ctx.domains.zoneExport(f).catch(domainErrorToApi);
    const ext = f === 'bind' ? 'zone' : f;
    res.setHeader('Content-Type', `${out.contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="betazen-dns.${ext}"`);
    res.send(out.body);
  }
}

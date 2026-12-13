import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { JobError } from '../jobs/job.service';
import { DomainError } from '../domains/domain.service';
import { DOMAIN_ROLES } from '../domains/domain-roles';
import { DnsProviderService } from '../domains/provider.service';
import { ProviderError } from '../domains/providers/types';
import { runTlsTest } from '../domains/tls-test';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const roleNames = DOMAIN_ROLES.map((r) => r.role) as [string, ...string[]];

const UpdateDomains = z.object({
  baseDomain: z.string().trim().min(4).max(253),
  publicIpv4: z.string().trim().max(15).nullable().optional(),
  hosts: z
    .partialRecord(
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

const PROVIDER_ERROR_STATUS: Record<ProviderError['code'], number> = {
  not_configured: 409,
  invalid_config: 422,
  stale_plan: 409,
  provider_error: 502,
  busy: 409,
  no_base_domain: 409,
  no_public_ip: 409,
  unsafe_url: 422,
};

function providerErrorToApi(err: unknown): never {
  if (err instanceof ProviderError) throw new ApiError(PROVIDER_ERROR_STATUS[err.code], err.code, err.message);
  return domainErrorToApi(err);
}

const UpdateProvider = z
  .object({
    provider: z.enum(['manual', 'cloudflare', 'powerdns']),
    zone: z.string().trim().max(253).nullable().optional(),
    baseUrl: z.string().trim().max(300).nullable().optional(),
    serverId: z.string().trim().max(64).optional(),
    token: z.string().max(512).optional(),
    clearToken: z.boolean().optional(),
  })
  .strict();
const ApplyProvider = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const RenewNow = z.object({ confirm: z.literal(true), email: z.string().trim().max(254).email().nullable().default(null) }).strict();
const TlsTest = z.object({ host: z.string().trim().toLowerCase().min(4).max(253) }).strict();

const providerServices = new WeakMap<AppContext, DnsProviderService>();
function providerOf(ctx: AppContext): DnsProviderService {
  let s = providerServices.get(ctx);
  if (!s) {
    s = new DnsProviderService(ctx.store, ctx.vault, ctx.audit, ctx.domains, ctx.now);
    providerServices.set(ctx, s);
  }
  return s;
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

  /** Optional DNS provider (Cloudflare / PowerDNS). The token is write-only and never returned. */
  @Get('provider')
  async provider() {
    return providerOf(this.ctx).view();
  }

  @Put('provider')
  @RequireStepUp()
  async putProvider(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(UpdateProvider, body);
    return providerOf(this.ctx).update(input, req.ownerSession!.ownerId, metaOf(req)).catch(providerErrorToApi);
  }

  @Post('provider/test')
  @HttpCode(200)
  async providerTest(@Req() req: AppRequest) {
    return providerOf(this.ctx).test(req.ownerSession!.ownerId, metaOf(req)).catch(providerErrorToApi);
  }

  @Post('provider/plan')
  @HttpCode(200)
  async providerPlan() {
    return providerOf(this.ctx).plan().catch(providerErrorToApi);
  }

  @Post('provider/apply')
  @HttpCode(200)
  @RequireStepUp()
  async providerApply(@Body() body: unknown, @Req() req: AppRequest) {
    const { hash } = parseBody(ApplyProvider, body);
    return providerOf(this.ctx).apply(hash, req.ownerSession!.ownerId, metaOf(req)).catch(providerErrorToApi);
  }

  /** Real TLS handshake with one of this product's own hostnames on its service port. */
  @Post('tls-test')
  @HttpCode(200)
  async tlsTest(@Body() body: unknown) {
    const { host } = parseBody(TlsTest, body);
    const doc = (await this.ctx.domains.allHosts()).find((h) => h.fqdn === host);
    if (!doc) throw new ApiError(404, 'unknown_host', 'this is not one of the configured hostnames of this server');
    return runTlsTest(doc.fqdn, doc.role, { now: this.ctx.now });
  }

  /**
   * "Renew now": re-issues the certificate of the hostnames that are served right now (same lineage, staging or
   * production as activated), even when it is not due. Uses the privileged job queue (one job at a time). A forced
   * production renewal counts against the Let's Encrypt duplicate-certificate limit, hence the explicit confirmation.
   */
  @Post('tls/renew')
  @HttpCode(202)
  @RequireStepUp()
  async renewNow(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(RenewNow, body);
    const active = (await this.ctx.store.col<{ _id: string; value: { adminHost?: string; apiHost?: string | null; staging?: boolean } }>('server_settings').findOne({ _id: 'domains.active' }))?.value;
    if (!active?.adminHost) throw new ApiError(409, 'not_active', 'no certificate is active yet; issue one first in the certificate section');
    const params = { adminHost: active.adminHost, apiHost: active.apiHost ?? null, staging: active.staging === true, email: input.email, forceRenewal: true };
    const job = await this.ctx.jobs.start('domains.activate', params, req.ownerSession!.ownerId, metaOf(req)).catch((err: unknown) => {
      if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
      throw err;
    });
    await this.ctx.audit.append({
      actorType: 'owner',
      actorId: req.ownerSession!.ownerId,
      action: 'domains.tls_renew_requested',
      result: 'success',
      ip: metaOf(req).ip,
      requestId: metaOf(req).requestId,
      targetType: 'privileged_job',
      targetId: job._id,
      details: { adminHost: params.adminHost, apiHost: params.apiHost, staging: params.staging },
    });
    return { job: { id: job._id, op: job.op, status: job.status } };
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

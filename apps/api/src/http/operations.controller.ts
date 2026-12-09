import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { certReady } from '../domains/domain.service';
import { JobError, type JobDoc } from '../jobs/job.service';
import { tlsCertInfo } from '../system/system-info';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Activate = z
  .object({
    staging: z.boolean().default(false),
    email: z.string().trim().max(254).email().nullable().default(null),
  })
  .strict();

export const SETTING_ACTIVE_DOMAINS = 'domains.active';

export interface ActiveDomains {
  adminHost: string;
  apiHost: string | null;
  staging: boolean;
  activatedAt: string;
  jobId: string;
}

function jobView(j: Omit<JobDoc, 'output'> & { output?: JobDoc['output'] }) {
  return {
    id: j._id,
    op: j.op,
    params: j.params,
    status: j.status,
    requestedBy: j.requested_by,
    createdAt: j.created_at.toISOString(),
    startedAt: j.started_at ? j.started_at.toISOString() : null,
    finishedAt: j.finished_at ? j.finished_at.toISOString() : null,
    exitCode: j.exit_code ?? null,
    error: j.error ?? null,
    ...(j.output ? { output: j.output.map((o) => ({ t: o.t.toISOString(), s: o.s, l: o.l })) } : {}),
  };
}

function jobErrorToApi(err: unknown): never {
  if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
  throw err;
}

/** Privileged jobs (ADR-12) and certificate/hostname activation (blueprint §7). */
@Controller()
@UseGuards(OwnerSessionGuard)
export class OperationsController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('jobs')
  async jobs(@Query('limit') limit?: string) {
    const n = z.coerce.number().int().min(1).max(100).default(30).parse(limit ?? undefined);
    return { jobs: (await this.ctx.jobs.list(n)).map(jobView) };
  }

  @Get('jobs/:id')
  async job(@Param('id') id: string) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'job not found');
    const j = await this.ctx.jobs.get(id);
    if (!j) throw new ApiError(404, 'not_found', 'job not found');
    return jobView(j);
  }

  @Get('tls')
  async tls() {
    const [active, lastActivate] = await Promise.all([
      this.ctx.store.col<{ _id: string; value: ActiveDomains }>('server_settings').findOne({ _id: SETTING_ACTIVE_DOMAINS }),
      this.ctx.jobs.lastSucceeded('domains.activate'),
    ]);
    return {
      ipCertificate: tlsCertInfo(this.ctx.config.BETAZEN_TLS_CERT_FILE, this.ctx.now()),
      activeDomains: active?.value ?? null,
      lastActivation: lastActivate ? jobView(lastActivate) : null,
    };
  }

  /**
   * Requests a Let's Encrypt certificate for the admin (and API) hostname and serves them on it.
   * Only hostnames whose DNS was verified to point here are used.
   */
  @Post('tls/activate')
  @HttpCode(202)
  @RequireStepUp()
  async activate(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(Activate, body);
    const hosts = await this.ctx.domains.allHosts();
    const admin = hosts.find((h) => h.role === 'sip-admin');
    const api = hosts.find((h) => h.role === 'sip-api');
    if (!admin) throw new ApiError(409, 'not_configured', 'save the domain settings first');
    if (!certReady(admin)) {
      throw new ApiError(409, 'dns_not_verified', `DNS for ${admin.fqdn} is not verified yet (status: ${admin.dns_status}); run the DNS check first`);
    }
    const apiHost = api && api.enabled && certReady(api) ? api.fqdn : null;
    const job = await this.ctx.jobs
      .start('domains.activate', { adminHost: admin.fqdn, apiHost, staging: input.staging, email: input.email }, req.ownerSession!.ownerId, metaOf(req))
      .catch(jobErrorToApi);
    return { job: jobView(job), skippedApiHost: api && api.enabled && !apiHost ? api.fqdn : null };
  }

  @Post('tls/deactivate')
  @HttpCode(202)
  @RequireStepUp()
  async deactivate(@Req() req: AppRequest) {
    const job = await this.ctx.jobs.start('domains.deactivate', {}, req.ownerSession!.ownerId, metaOf(req)).catch(jobErrorToApi);
    return { job: jobView(job) };
  }

  @Post('tls/inspect')
  @HttpCode(202)
  async inspect(@Req() req: AppRequest) {
    const job = await this.ctx.jobs.start('tls.status', {}, req.ownerSession!.ownerId, metaOf(req)).catch(jobErrorToApi);
    return { job: jobView(job) };
  }
}

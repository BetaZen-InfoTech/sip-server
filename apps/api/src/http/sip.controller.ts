import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AppContext } from '../app-context';
import { JobError, type JobDoc } from '../jobs/job.service';
import { SipError, type SipErrorCode } from '../telephony/sip.service';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SIP_ERROR_STATUS: Record<SipErrorCode, [number, string]> = {
  not_found: [404, 'not_found'],
  conflict: [409, 'conflict'],
  in_use: [409, 'in_use'],
  invalid: [422, 'validation_failed'],
  secret_missing: [409, 'secret_missing'],
  too_many_networks: [422, 'validation_failed'],
};

function sipErrorToApi(err: unknown): never {
  if (err instanceof SipError) {
    const [status, code] = SIP_ERROR_STATUS[err.code];
    throw new ApiError(status, code, err.message, err.fields.length ? { fields: err.fields } : {});
  }
  if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
  throw err;
}

/** Job as shown to the owner (never includes the payload; it is not stored). */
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
  };
}

function uuid(id: string): string {
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
  return id;
}

/** SIP infrastructure (blueprint §10-§12, §37): endpoints, trunks, DIDs and the generated Asterisk configuration. */
@Controller('sip')
@UseGuards(OwnerSessionGuard)
export class SipController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get sip() {
    return this.ctx.sip;
  }

  @Get('overview')
  async overview() {
    return this.sip.overview().catch(sipErrorToApi);
  }

  // ------------------------------------------------------------------ endpoints

  @Post('endpoints')
  @RequireStepUp()
  async createEndpoint(@Body() body: unknown, @Req() req: AppRequest) {
    return this.created(this.sip.createEndpoint(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Patch('endpoints/:id')
  async updateEndpoint(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = (body ?? {}) as Record<string, unknown>;
    if (('outboundTrunkId' in b || 'allowedPrefixes' in b || b.enabled === true) && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) {
      throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    return this.sip.updateEndpoint(uuid(id), body, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Post('endpoints/:id/rotate')
  @HttpCode(200)
  @RequireStepUp()
  async rotateEndpoint(@Param('id') id: string, @Req() req: AppRequest) {
    return this.sip.rotateEndpoint(uuid(id), req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Delete('endpoints/:id')
  @HttpCode(204)
  async deleteEndpoint(@Param('id') id: string, @Req() req: AppRequest) {
    await this.sip.deleteEndpoint(uuid(id), req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  // ------------------------------------------------------------------ trunks

  @Post('trunks')
  @RequireStepUp()
  async createTrunk(@Body() body: unknown, @Req() req: AppRequest) {
    return this.created(this.sip.createTrunk(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  /** WP2: what a trunk created from this carrier handoff would contain, and what the handoff still lacks. Read-only. */
  @Get('trunks/from-handoff/:id')
  async handoffPreview(@Param('id') id: string) {
    return this.sip.handoffTrunkPreview(uuid(id)).catch(sipErrorToApi);
  }

  @Post('trunks/from-handoff/:id')
  @RequireStepUp()
  async createTrunkFromHandoff(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.created(this.sip.createTrunkFromHandoff(uuid(id), body, req.ownerSession!.ownerId, metaOf(req)));
  }

  @Patch('trunks/:id')
  @RequireStepUp()
  async updateTrunk(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.sip.updateTrunk(uuid(id), body, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Delete('trunks/:id')
  @HttpCode(204)
  @RequireStepUp()
  async deleteTrunk(@Param('id') id: string, @Req() req: AppRequest) {
    await this.sip.deleteTrunk(uuid(id), req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  // ------------------------------------------------------------------ DIDs

  @Post('dids')
  @RequireStepUp()
  async createDid(@Body() body: unknown, @Req() req: AppRequest) {
    return this.created(this.sip.createDid(body, req.ownerSession!.ownerId, metaOf(req)));
  }

  /** WP2: bulk import. A dry run changes nothing and needs no fresh step-up; writing does. */
  @Post('dids/import')
  @HttpCode(200)
  async importDids(@Body() body: unknown, @Req() req: AppRequest) {
    const dry = (body as { dryRun?: unknown } | null)?.dryRun === true;
    if (!dry && !this.ctx.auth.isStepUpFresh(req.ownerSession!)) throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    return this.sip.importDids(body, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Get('dids/export')
  async exportDids(@Query('trunkId') trunkId?: string) {
    return this.sip.exportDidsCsv(trunkId ? uuid(trunkId) : undefined).catch(sipErrorToApi);
  }

  @Patch('dids/:number')
  @RequireStepUp()
  async updateDid(@Param('number') number: string, @Body() body: unknown, @Req() req: AppRequest) {
    return this.sip.updateDid(number, body, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Delete('dids/:number')
  @RequireStepUp()
  @HttpCode(204)
  async deleteDid(@Param('number') number: string, @Req() req: AppRequest) {
    await this.sip.deleteDid(number, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  // ------------------------------------------------------------------ networks, config, status

  /** Opens SIP/RTP in the firewall to these networks on the next apply, so it is a critical change. */
  @Put('client-networks')
  @RequireStepUp()
  async clientNetworks(@Body() body: unknown, @Req() req: AppRequest) {
    const cidrs = (body as { cidrs?: unknown } | null)?.cidrs;
    return this.sip.setClientNetworks(cidrs, req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
  }

  @Get('config/preview')
  async preview() {
    return this.sip.preview().catch(sipErrorToApi);
  }

  @Post('config/apply')
  @HttpCode(202)
  @RequireStepUp()
  async apply(@Req() req: AppRequest) {
    const { job, revision } = await this.sip.apply(req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
    return { job: jobView(job), revision };
  }

  @Get('config/versions')
  async versions() {
    return this.sip.listVersions().catch(sipErrorToApi);
  }

  @Get('status')
  async status() {
    return this.sip.liveStatus();
  }

  @Post('status/inspect')
  @HttpCode(202)
  async inspect(@Req() req: AppRequest) {
    const job = await this.sip.startStatusJob(req.ownerSession!.ownerId, metaOf(req)).catch(sipErrorToApi);
    return { job: jobView(job) };
  }

  private async created<T>(p: Promise<T>): Promise<T> {
    // 201 for creations: Nest defaults POST to 201, so only errors need mapping.
    return p.catch(sipErrorToApi);
  }
}

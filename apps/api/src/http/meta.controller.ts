import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { JobError, type JobDoc } from '../jobs/job.service';
import { TenancyError } from '../apps/tenancy.service';
import { AppError } from '../apps/application.service';
import {
  ConfigureSipInput,
  DisableInput,
  EnableCallingInput,
  META_DOC_SOURCES,
  MetaError,
  ResetSipPasswordInput,
  WaIdParam,
  digitsOf,
  type MetaCallLinkDoc,
  type MetaConnectionDoc,
  type MetaOverviewView,
  type MetaPermissionRequestDoc,
  type MetaWebhookEventDoc,
} from '../integrations/meta/model';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (id: string): string => {
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'WhatsApp connection not found');
  return id;
};

/** Domain errors of the Meta module -> the standard admin error envelope. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MetaError) throw new ApiError(err.status, err.code, err.message, err.extra);
    if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
    if (err instanceof TenancyError) throw new ApiError(err.status, err.code, err.message, err.extra);
    if (err instanceof AppError && err.code === 'not_found') throw new ApiError(404, 'not_found', err.message);
    throw err;
  }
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

const PermQuery = z.object({
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  status: z.enum(['no_permission', 'temporary', 'permanent', 'rejected', 'revoked', 'expired']).optional(),
});
const TlsInput = z.object({ email: z.string().trim().max(254).email().nullable().default(null) }).strict();

/** Owner panel: WhatsApp Business Calling (official Meta SIP integration). Secrets are write-only; sensitive steps need step-up. */
@Controller('meta')
@UseGuards(OwnerSessionGuard)
export class MetaController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get m() {
    return this.ctx.meta;
  }
  private actor(req: AppRequest) {
    return { type: 'owner' as const, id: req.ownerSession!.ownerId };
  }

  // ------------------------------------------------------------------------ overview and ranges

  @Get('overview')
  async overview(): Promise<MetaOverviewView> {
    return guarded(async () => {
      const [rows, f, ranges] = await Promise.all([this.m.connections.list(), this.m.connections.platformFacts(), this.m.ipRanges.confirmed()]);
      return {
        connections: await this.m.connections.views(rows),
        ipRanges: { count: ranges?.cidrs.length ?? 0, source: ranges?.source ?? null, fetchedAt: ranges?.fetched_at ?? null, confirmedAt: ranges?.confirmed_at ?? null, sha256: ranges?.sha256 ?? null },
        tls: { host: f.tlsHost, ready: !!f.tlsHost && f.tlsHost === f.sipMetaFqdn },
        sipMetaHost: { fqdn: f.sipMetaFqdn, enabled: f.sipMetaHostEnabled },
        apiHost: f.apiHost,
        runtimeMode: f.runtimeMode,
        docSources: META_DOC_SOURCES,
      };
    });
  }

  @Get('ip-ranges')
  async ipRanges() {
    return guarded(async () => {
      const [c, p] = await Promise.all([this.m.ipRanges.confirmed(), this.m.ipRanges.proposal()]);
      return {
        confirmed: c ? { cidrs: c.cidrs, source: c.source, fetchedAt: c.fetched_at, sha256: c.sha256, confirmedAt: c.confirmed_at, confirmedBy: c.confirmed_by } : null,
        proposal: p ? { cidrs: p.cidrs, sha256: p.sha256, fetchedAt: p.fetched_at, rawRouteCount: p.raw_route_count } : null,
      };
    });
  }

  @Post('ip-ranges/fetch')
  @HttpCode(200)
  async fetchRanges(@Req() req: AppRequest) {
    return guarded(() => this.m.ipRanges.fetchProposal(req.ownerSession!.ownerId, metaOf(req)));
  }

  @Put('ip-ranges')
  @RequireStepUp()
  async confirmRanges(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => {
      const c = await this.m.ipRanges.confirm(body, req.ownerSession!.ownerId, metaOf(req));
      return { confirmed: { cidrs: c.cidrs, source: c.source, fetchedAt: c.fetched_at, sha256: c.sha256, confirmedAt: c.confirmed_at, confirmedBy: c.confirmed_by } };
    });
  }

  @Post('tls/sync')
  @HttpCode(202)
  @RequireStepUp()
  async syncTls(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(TlsInput, body);
    return guarded(async () => ({ job: jobView(await this.m.connections.startTlsSync(req.ownerSession!.ownerId, b, metaOf(req))) }));
  }

  // ------------------------------------------------------------------------ connections

  @Get('connections')
  async list() {
    return guarded(async () => ({ items: await this.m.connections.views(await this.m.connections.list()) }));
  }

  @Post('connections')
  @RequireStepUp()
  async create(@Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => this.m.connections.view(await this.m.connections.create(body, this.actor(req), metaOf(req))));
  }

  @Get('connections/:id')
  async get(@Param('id') id: string) {
    return guarded(async () => this.m.connections.view(await this.m.connections.getDoc(idOf(id))));
  }

  @Patch('connections/:id')
  @RequireStepUp()
  async update(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => this.m.connections.view(await this.m.connections.update(idOf(id), body, this.actor(req), metaOf(req))));
  }

  @Put('connections/:id/credentials')
  @RequireStepUp()
  async credentials(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => {
      await this.m.connections.setCredentials(idOf(id), body, this.actor(req), metaOf(req));
      return { credentials: (await this.m.connections.view(await this.m.connections.getDoc(id))).credentials };
    });
  }

  @Post('connections/:id/verify-token/reveal')
  @HttpCode(200)
  @RequireStepUp()
  async reveal(@Param('id') id: string, @Req() req: AppRequest) {
    return guarded(() => this.m.connections.revealVerifyToken(idOf(id), this.actor(req), metaOf(req)));
  }

  @Post('connections/:id/verify-token/rotate')
  @HttpCode(200)
  @RequireStepUp()
  async rotate(@Param('id') id: string, @Req() req: AppRequest) {
    return guarded(() => this.m.connections.rotateVerifyToken(idOf(id), this.actor(req), metaOf(req)));
  }

  @Post('connections/:id/check')
  @HttpCode(200)
  async check(@Param('id') id: string, @Req() req: AppRequest) {
    return guarded(() => this.m.connections.runChecks(idOf(id), this.actor(req), metaOf(req)));
  }

  @Post('connections/:id/configure-sip')
  @HttpCode(200)
  @RequireStepUp()
  async configure(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ConfigureSipInput, body);
    return guarded(async () => {
      const r = await this.m.connections.configureSip(idOf(id), b, this.actor(req), metaOf(req));
      return { connection: await this.m.connections.view(r.connection), applyRequired: r.applyRequired };
    });
  }

  @Post('connections/:id/enable-calling')
  @HttpCode(200)
  @RequireStepUp()
  async enable(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(EnableCallingInput, body);
    return guarded(async () => this.m.connections.view(await this.m.connections.enableCalling(idOf(id), b, this.actor(req), metaOf(req))));
  }

  @Post('connections/:id/reset-sip-password')
  @HttpCode(200)
  @RequireStepUp()
  async reset(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(ResetSipPasswordInput, body);
    return guarded(async () => {
      const r = await this.m.connections.resetSipPassword(idOf(id), b, this.actor(req), metaOf(req));
      return { connection: await this.m.connections.view(r.connection), applyRequired: r.applyRequired };
    });
  }

  @Post('connections/:id/disable')
  @HttpCode(200)
  @RequireStepUp()
  async disable(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(DisableInput, body);
    return guarded(async () => {
      const r = await this.m.connections.disable(idOf(id), b, this.actor(req), metaOf(req));
      return { ...(await this.m.connections.view(r.connection)), metaDisabled: r.metaDisabled, metaError: r.metaError };
    });
  }

  @Post('connections/:id/activate')
  @HttpCode(200)
  @RequireStepUp()
  async activate(@Param('id') id: string, @Req() req: AppRequest) {
    return guarded(async () => this.m.connections.view(await this.m.connections.activate(idOf(id), this.actor(req), metaOf(req))));
  }

  @Put('connections/:id/route')
  async route(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => this.m.connections.view(await this.m.connections.setRoute(idOf(id), body, this.actor(req), metaOf(req))));
  }

  @Delete('connections/:id')
  @HttpCode(204)
  @RequireStepUp()
  async remove(@Param('id') id: string, @Req() req: AppRequest) {
    await guarded(() => this.m.connections.remove(idOf(id), this.actor(req), metaOf(req)));
  }

  // ------------------------------------------------------------------------ permissions and activity

  @Get('connections/:id/permissions')
  async permissions(@Param('id') id: string, @Query() query: unknown) {
    const q = parseBody(PermQuery, query);
    return guarded(async () => {
      const c = await this.m.connections.getDoc(idOf(id));
      return this.m.permissions.list(c._id, q);
    });
  }

  @Delete('connections/:id/permissions/:waId')
  @RequireStepUp()
  @HttpCode(204)
  async removePermission(@Param('id') id: string, @Param('waId') waId: string, @Req() req: AppRequest) {
    const d = WaIdParam.safeParse(digitsOf(waId));
    if (!d.success) throw new ApiError(404, 'not_found', 'not found');
    await guarded(async () => this.m.permissions.remove(await this.m.connections.getDoc(idOf(id)), d.data, this.actor(req), metaOf(req)));
  }

  @Post('connections/:id/permission-requests')
  @HttpCode(200)
  async requestPermission(@Param('id') id: string, @Body() body: unknown, @Req() req: AppRequest) {
    return guarded(async () => this.m.permissions.request(await this.m.connections.getDoc(idOf(id)), body, this.actor(req), metaOf(req)));
  }

  @Get('connections/:id/activity')
  async activity(@Param('id') id: string) {
    return guarded(async () => {
      const c: MetaConnectionDoc = await this.m.connections.getDoc(idOf(id));
      const [ev, links, reqs] = await Promise.all([
        this.ctx.store.col<MetaWebhookEventDoc>('meta_webhook_events').find({ connection_id: c._id }, { sort: { received_at: -1 }, limit: 30 }).toArray(),
        this.ctx.store.col<MetaCallLinkDoc>('meta_call_links').find({ connection_id: c._id }, { sort: { created_at: -1 }, limit: 30 }).toArray(),
        this.ctx.store.col<MetaPermissionRequestDoc>('meta_permission_requests').find({ connection_id: c._id }, { sort: { created_at: -1 }, limit: 30 }).toArray(),
      ]);
      return {
        webhookEvents: ev.map((e) => ({ field: e.field, kind: e.kind, source: e.source, receivedAt: e.received_at.toISOString() })),
        callLinks: links.map((l) => ({ id: l._id.startsWith('sid:') ? l._id : `${l._id.slice(0, 8)}...`, sessionId: l.session_id, direction: l.direction, metaEvent: l.meta_event, metaStatus: l.meta_status, durationS: l.duration_s, errorCode: l.error_code, createdAt: l.created_at.toISOString() })),
        permissionRequests: reqs.map((r) => ({ id: r._id, kind: r.kind, state: r.state, errorCode: r.error?.code ?? null, createdAt: r.created_at.toISOString(), requestedBy: r.requested_by })),
      };
    });
  }
}

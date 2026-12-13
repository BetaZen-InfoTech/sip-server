import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import type { AllocationPurpose } from '../network/contracts';
import { isPrivate, parseCidr, specialRange } from '../network/core/cidr';
import { AdminAccessApplyInput, AdminAccessInput } from '../network/core/admin-access.service';
import { ApiError, parseBody, type AppRequest } from './http-support';
import { netActor, netGuard, requireFreshStepUp, uuidParam } from './net-support';
import { OwnerSessionGuard, RequireStepUp } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const PURPOSES = ['mgmt_vpn', 'office_vpn', 'vps_private', 'office_lan', 'mgmt_lan', 'reserved'] as const;
const AllocationBody = z
  .object({ purpose: z.enum(PURPOSES), cidr: z.string().trim().max(20).optional(), prefixLength: z.number().int().min(8).max(30).optional(), label: z.string().trim().min(1).max(80) })
  .strict();
const CheckBody = z.object({ cidrs: z.array(z.string().trim().max(40)).min(1).max(32) }).strict();
const RouteBody = z.object({ ip: z.string().trim().max(20) }).strict();
const PingBody = z.object({ ip: z.string().trim().max(20), count: z.number().int().min(1).max(5).optional() }).strict();
const SettingsBody = z.object({ rollbackSeconds: z.number().int().min(60).max(1800), poolCidr: z.string().trim().max(20) }).strict();
const ListQuery = z.object({
  purpose: z.enum([...PURPOSES, 'carrier', 'observed']).optional(),
  state: z.enum(['active', 'released']).optional(),
}).strict();
const LimitQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(30) });

/** Owner-only network planning, discovery and staged changes (Phase 5). Not part of /v1. */
@Controller('network')
@UseGuards(OwnerSessionGuard)
export class NetworkController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private get n() {
    return this.ctx.network;
  }

  private async settings() {
    const row = await this.ctx.store.col<{ _id: string; value: { rollbackSeconds?: number; poolCidr?: string } }>('server_settings').findOne({ _id: 'network.settings' });
    return { rollbackSeconds: row?.value?.rollbackSeconds ?? 300, poolCidr: row?.value?.poolCidr ?? '10.240.0.0/16' };
  }

  @Get('overview')
  async overview(@Req() req: AppRequest) {
    const [latest, addresses, pending, conflicts, adminAccess, settings] = await Promise.all([
      this.n.discovery.latest(),
      netGuard(this.n.discovery.classify()),
      this.n.changes.pending(),
      this.n.planner.conflictCount(),
      this.n.adminAccess.view(netActor(req), null),
      this.settings(),
    ]);
    return { discovery: latest ? { id: latest.id, at: latest.at } : null, addresses, pendingChange: pending, conflicts, adminAccess: { ...adminAccess, pending }, settings };
  }

  @Post('discovery')
  @HttpCode(202)
  discover(@Req() req: AppRequest) {
    return netGuard(this.n.discovery.start(netActor(req)));
  }

  @Get('discovery/latest')
  async latest() {
    const l = await this.n.discovery.latest();
    if (!l) throw new ApiError(404, 'discovery_missing', 'no discovery has run yet');
    return l;
  }

  @Get('allocations')
  async allocations(@Query() query: unknown) {
    const q = ListQuery.parse(query);
    return { items: await this.n.planner.list({ purpose: q.purpose as AllocationPurpose | undefined, state: q.state }) };
  }

  @Post('allocations')
  @HttpCode(201)
  create(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(AllocationBody, body);
    return netGuard(this.n.planner.allocate({ purpose: b.purpose, cidr: b.cidr, prefixLength: b.prefixLength, label: b.label, ownerRef: { kind: 'owner', id: 'panel' } }, netActor(req)));
  }

  @Delete('allocations/:id')
  @HttpCode(204)
  async release(@Param('id') id: string, @Req() req: AppRequest) {
    const a = await this.n.planner.get(uuidParam(id));
    if (a && (a.purpose === 'mgmt_vpn' || a.purpose === 'office_vpn')) requireFreshStepUp(this.ctx, req);
    await netGuard(this.n.planner.release(uuidParam(id), netActor(req)));
  }

  @Post('check')
  @HttpCode(200)
  async check(@Body() body: unknown) {
    const b = parseBody(CheckBody, body);
    const results = [];
    for (const cidr of b.cidrs) {
      const parsed = parseCidr(cidr);
      if (!parsed) {
        results.push({ cidr, parsed: null, error: 'not a valid IPv4 network (a.b.c.d/nn with the host bits zero)', findings: [] });
        continue;
      }
      const sp = specialRange(parsed);
      if (sp) {
        results.push({ cidr, parsed, error: `${sp} range`, findings: [] });
        continue;
      }
      results.push({ cidr, parsed, findings: await this.n.planner.check([parsed.cidr], { asPlanned: true }) });
    }
    return { results };
  }

  @Get('conflicts')
  async conflicts() {
    return { groups: await this.n.planner.conflicts() };
  }

  @Get('changes')
  async changes(@Query() query: unknown) {
    const q = LimitQuery.parse(query);
    return { items: await this.n.changes.list(q.limit) };
  }

  @Get('changes/:id')
  async change(@Param('id') id: string) {
    const c = await this.n.changes.get(uuidParam(id));
    if (!c) throw new ApiError(404, 'not_found', 'change not found');
    return c;
  }

  @Post('changes/:id/confirm')
  @HttpCode(200)
  confirm(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.n.changes.confirm(uuidParam(id), netActor(req)));
  }

  @Post('changes/:id/rollback')
  @HttpCode(200)
  rollback(@Param('id') id: string, @Req() req: AppRequest) {
    return netGuard(this.n.changes.rollback(uuidParam(id), netActor(req)));
  }

  @Post('route-lookup')
  @HttpCode(200)
  route(@Body() body: unknown, @Req() req: AppRequest) {
    return netGuard(this.n.discovery.routeLookup(parseBody(RouteBody, body).ip, netActor(req)));
  }

  @Post('ping')
  @HttpCode(200)
  ping(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(PingBody, body);
    return netGuard(this.n.discovery.ping(b.ip, b.count ?? 3, netActor(req)));
  }

  @Get('settings')
  getSettings() {
    return this.settings();
  }

  @Put('settings')
  @RequireStepUp()
  async putSettings(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(SettingsBody, body);
    const actor = netActor(req);
    const pool = parseCidr(b.poolCidr);
    if (!pool || !isPrivate(pool) || pool.prefix < 8 || pool.prefix > 24) throw new ApiError(422, 'cidr_invalid', 'the planning pool must be a private network between /8 and /24 (for example 10.240.0.0/16)');
    const findings = (await this.n.planner.check([pool.cidr])).filter((f) => f.other.source === 'observed' || f.other.source === 'carrier_supplied');
    if (findings.length) throw new ApiError(409, 'cidr_overlap', `the pool overlaps ${findings.map((f) => f.other.cidr).join(', ')}`, { findings });
    await this.ctx.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings').updateOne(
      { _id: 'network.settings' },
      { $set: { value: { rollbackSeconds: b.rollbackSeconds, poolCidr: pool.cidr }, updated_at: this.ctx.now(), updated_by: actor.id } },
      { upsert: true },
    );
    await this.ctx.audit.append({ actorType: 'owner', actorId: actor.id, action: 'network.settings.updated', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, details: { rollbackSeconds: b.rollbackSeconds, poolCidr: pool.cidr } });
    return { rollbackSeconds: b.rollbackSeconds, poolCidr: pool.cidr };
  }

  @Get('admin-access')
  async adminAccess(@Req() req: AppRequest) {
    return this.n.adminAccess.view(netActor(req), await this.n.changes.pending());
  }

  @Post('admin-access/preview')
  @HttpCode(200)
  async adminPreview(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(AdminAccessInput, body);
    const { preview } = await netGuard(this.n.adminAccess.preview(b, netActor(req)));
    return { preview };
  }

  @Post('admin-access/apply')
  @HttpCode(202)
  @RequireStepUp()
  async adminApply(@Body() body: unknown, @Req() req: AppRequest) {
    const b = parseBody(AdminAccessApplyInput, body);
    const change = await netGuard(this.n.adminAccess.apply(b, netActor(req)));
    await this.ctx.audit.append({ actorType: 'owner', actorId: req.ownerSession!.ownerId, action: 'network.admin_access.staged', result: 'success', ip: req.ip, requestId: req.requestId, targetType: 'net_change', targetId: change.id, details: { mode: b.mode, allow: b.allow } });
    return change;
  }
}


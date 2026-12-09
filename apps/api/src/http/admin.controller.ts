import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Filter } from 'mongodb';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import type { AuditDoc } from '../security/audit-log';
import { setupStatus } from '../system/setup-status';
import { ariStatus, diskUsage, hostFacts, managedServices, serviceStates, tlsCertInfo } from '../system/system-info';
import { ApiError, metaOf, type AppRequest } from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

/** Version of the deployed API package (apps/api/package.json, two levels above dist/http). */
export const APP_VERSION: string = (() => {
  try {
    return (JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
})();

const AuditQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  beforeId: z.coerce.number().int().positive().optional(),
  action: z
    .string()
    .regex(/^[a-z0-9_.]{1,100}$/)
    .optional(),
  result: z.enum(['success', 'failure', 'denied']).optional(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller()
export class HealthController {
  /** Liveness only: no versions, no dependency detail for anonymous callers. */
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}

@Controller()
@UseGuards(OwnerSessionGuard)
export class AdminController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('system/overview')
  async overview() {
    const [services, ari, disk, db] = await Promise.all([
      serviceStates(managedServices(this.ctx.config)),
      ariStatus(this.ctx.config.BETAZEN_RUNTIME_ENV_FILE),
      diskUsage('/'),
      this.ctx.store.info().catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
    ]);
    return {
      controller: { version: APP_VERSION, nodeId: this.ctx.config.BETAZEN_NODE_ID },
      host: hostFacts(),
      disk,
      services,
      asterisk: ari,
      database:
        'error' in db
          ? { engine: 'MongoDB', mode: this.ctx.config.BETAZEN_MONGODB_MODE, reachable: false, error: db.error }
          : {
              engine: 'MongoDB',
              version: `MongoDB ${db.version}`,
              mode: this.ctx.config.BETAZEN_MONGODB_MODE,
              reachable: true,
              replicaSet: db.replicaSet,
              transactions: db.transactions,
              host: db.host,
              tls: db.tls,
            },
      tls: tlsCertInfo(this.ctx.config.BETAZEN_TLS_CERT_FILE, this.ctx.now()),
      generatedAt: this.ctx.now().toISOString(),
    };
  }

  @Get('setup/status')
  async setup(@Req() req: AppRequest) {
    return { items: await setupStatus(this.ctx, req.ownerSession!.ownerId) };
  }

  @Get('audit')
  async audit(@Query() query: Record<string, unknown>) {
    const q = AuditQuery.parse(query);
    const filter: Filter<AuditDoc> = {};
    if (q.beforeId) filter._id = { $lt: q.beforeId };
    // The pattern is validated above ([a-z0-9_.]), so only '.' needs escaping for a prefix match.
    if (q.action) filter.action = { $regex: `^${q.action.replace(/\./g, '\\.')}` };
    if (q.result) filter.result = q.result;
    const rows = await this.ctx.store
      .col<AuditDoc>('audit_logs')
      .find(filter, { sort: { _id: -1 }, limit: q.limit, projection: { prev_hash: 0, hash: 0 } })
      .toArray();
    const entries = rows.map((row) => ({
      id: Number(row._id),
      occurredAt: new Date(row.occurred_at).toISOString(),
      actorType: row.actor_type,
      actorId: row.actor_id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      result: row.result,
      ip: row.ip,
      requestId: row.request_id,
      details: row.details,
    }));
    const last = entries[entries.length - 1];
    return { entries, nextBeforeId: entries.length === q.limit && last ? last.id : null };
  }

  @Get('audit/verify')
  async auditVerify() {
    return this.ctx.audit.verifyChain();
  }

  @Get('sessions')
  async sessions(@Req() req: AppRequest) {
    const rows = await this.ctx.auth.listSessions(req.ownerSession!.ownerId);
    return {
      sessions: rows.map((s) => ({
        id: s._id,
        current: s._id === req.ownerSession!.sessionId,
        createdAt: new Date(s.created_at).toISOString(),
        lastSeenAt: new Date(s.last_seen_at).toISOString(),
        absoluteExpiresAt: new Date(s.absolute_expires_at).toISOString(),
        ip: s.ip,
        userAgent: s.user_agent,
      })),
    };
  }

  /** Revoking sessions is protective, so it does not require step-up. */
  @Post('sessions/:id/revoke')
  @HttpCode(200)
  async revoke(@Param('id') id: string, @Req() req: AppRequest) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'session not found');
    if (!(await this.ctx.auth.sessionBelongsTo(id, req.ownerSession!.ownerId))) throw new ApiError(404, 'not_found', 'session not found');
    await this.ctx.auth.revokeSession(id, id === req.ownerSession!.sessionId ? 'logout' : 'revoked_by_owner', metaOf(req));
    return { ok: true };
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@Req() req: AppRequest) {
    const count = await this.ctx.auth.revokeAllSessions('revoked_by_owner', req.ownerSession!.sessionId);
    return { revoked: count };
  }
}

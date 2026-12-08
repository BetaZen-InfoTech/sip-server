import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { setupStatus } from '../system/setup-status';
import { ariStatus, diskUsage, hostFacts, serviceStates, tlsCertInfo } from '../system/system-info';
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
    const [services, ari, disk, dbNow] = await Promise.all([
      serviceStates(),
      ariStatus(this.ctx.config.BETAZEN_RUNTIME_ENV_FILE),
      diskUsage('/'),
      this.ctx.db.query<{ version: string }>('SELECT version() AS version'),
    ]);
    return {
      controller: { version: APP_VERSION, nodeId: this.ctx.config.BETAZEN_NODE_ID },
      host: hostFacts(),
      disk,
      services,
      asterisk: ari,
      database: { version: dbNow.rows[0]?.version.split(' ').slice(0, 2).join(' ') ?? null },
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
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.beforeId) {
      params.push(q.beforeId);
      where.push(`id < $${params.length}`);
    }
    if (q.action) {
      params.push(`${q.action}%`);
      where.push(`action LIKE $${params.length}`);
    }
    if (q.result) {
      params.push(q.result);
      where.push(`result = $${params.length}`);
    }
    params.push(q.limit);
    const r = await this.ctx.db.query<{
      id: string;
      occurred_at: Date;
      actor_type: string;
      actor_id: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      result: string;
      ip: string | null;
      request_id: string | null;
      details: unknown;
    }>(
      `SELECT id, occurred_at, actor_type, actor_id, action, target_type, target_id, result, ip, request_id, details
         FROM audit_logs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT $${params.length}`,
      params,
    );
    const entries = r.rows.map((row) => ({
      id: Number(row.id),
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
    const r = await this.ctx.db.query<{
      id: string;
      created_at: Date;
      last_seen_at: Date;
      idle_timeout_sec: number;
      absolute_expires_at: Date;
      ip: string | null;
      user_agent: string | null;
    }>(
      `SELECT id, created_at, last_seen_at, idle_timeout_sec, absolute_expires_at, ip, user_agent
         FROM admin_sessions
        WHERE revoked_at IS NULL AND owner_id = $1 AND absolute_expires_at > $2
          AND last_seen_at + make_interval(secs => idle_timeout_sec) > $2
        ORDER BY last_seen_at DESC`,
      [req.ownerSession!.ownerId, this.ctx.now()],
    );
    return {
      sessions: r.rows.map((s) => ({
        id: s.id,
        current: s.id === req.ownerSession!.sessionId,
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
    const own = await this.ctx.db.query('SELECT id FROM admin_sessions WHERE id = $1 AND owner_id = $2 AND revoked_at IS NULL', [
      id,
      req.ownerSession!.ownerId,
    ]);
    if (own.rows.length === 0) throw new ApiError(404, 'not_found', 'session not found');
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

import { Body, Controller, Get, HttpCode, Inject, Logger, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { certReady } from '../domains/domain.service';
import { EventsQuery, JobsQuery, RunsQuery, TlsActivateBody } from '../jobs/job-contract';
import { JobError, type JobDoc } from '../jobs/job.service';
import { COMMAND_PLACES, MANUAL_COMMANDS } from '../jobs/manual-commands';
import { opCatalog, opLabel } from '../jobs/op-labels';
import { OP_SCHEMAS } from '../agent/ops';
import { combinedRuns } from '../jobs/runs-view';
import { tlsCertInfo } from '../system/system-info';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { NoSessionTouch, OwnerSessionGuard, RequireStepUp, sessionCookieName } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const Activate = TlsActivateBody;

/** Open event streams in this process (each polls the job every 400 ms). */
let openStreams = 0;
const MAX_STREAMS = 8;
/** A stream ends after this long; the panel reconnects with Last-Event-ID. */
const MAX_STREAM_MS = 30 * 60_000;
const HEARTBEAT_MS = 15_000;
/** How often an open stream checks that the owner session behind it is still valid. */
const SESSION_CHECK_MS = 2_000;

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
    label: opLabel(j.op).label,
    category: opLabel(j.op).category,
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

  /** Filters (op, status, from, to) and a cursor; `limit` alone behaves as before. */
  @Get('jobs')
  async jobs(@Query() query: Record<string, unknown>) {
    const q = JobsQuery.parse(query);
    const page = await this.ctx.jobs.page(q).catch(jobErrorToApi);
    return { jobs: page.jobs.map(jobView), nextCursor: page.nextCursor };
  }

  /** The agent's operation registry with human labels (so the panel never shows a raw operation name). */
  @Get('operations/catalog')
  catalog() {
    return { operations: opCatalog(Object.keys(OP_SCHEMAS)) };
  }

  /** Read-only combined view of upgrade, restore, SSH, network-change and backup runs. */
  @Get('operations/runs')
  async runs(@Query() query: Record<string, unknown>) {
    const q = RunsQuery.parse(query);
    return { runs: await combinedRuns(this.ctx.store, { limit: q.limit, kinds: q.kind ? [q.kind] : undefined }) };
  }

  /** Copyable commands for the owner's own shell. They are data: nothing here runs them. */
  @Get('operations/manual-commands')
  manualCommands() {
    return { places: COMMAND_PLACES, commands: MANUAL_COMMANDS };
  }

  /** The audit entries written for one job (requested, finished). */
  @Get('jobs/:id/audit')
  async jobAudit(@Param('id') id: string) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'job not found');
    const rows = await this.ctx.store
      .col<{ _id: number; occurred_at: Date; actor_type: string; actor_id: string | null; action: string; result: string; ip: string | null; request_id: string | null; details: unknown }>('audit_logs')
      .find({ target_type: 'privileged_job', target_id: id } as never, { sort: { _id: 1 }, limit: 20, projection: { prev_hash: 0, hash: 0 } })
      .toArray();
    return {
      entries: rows.map((r) => ({
        id: Number(r._id),
        occurredAt: new Date(r.occurred_at).toISOString(),
        actorType: r.actor_type,
        actorId: r.actor_id,
        action: r.action,
        result: r.result,
        requestId: r.request_id,
        details: r.details,
      })),
    };
  }

  /**
   * Server-sent events for one job: `line` (id = absolute line number, so Last-Event-ID resumes),
   * `status`, then `end`. When the session is revoked, logged out, rotated or expired meanwhile, the stream stops with an `end`
   * event carrying `reason: "session_ended"`; the stream itself never extends the session. The panel falls back to polling GET /jobs/:id when a stream cannot be held.
   */
  @Get('jobs/:id/events')
  @NoSessionTouch()
  async events(@Param('id') id: string, @Query() query: Record<string, unknown>, @Req() req: AppRequest, @Res() res: Response) {
    if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'job not found');
    const q = EventsQuery.parse(query);
    const lastEventId = Number(req.get('last-event-id'));
    let next = Number.isInteger(lastEventId) && lastEventId >= 0 ? Math.max(q.after, lastEventId + 1) : q.after;
    const first = await this.ctx.jobs.linesAfter(id, next);
    if (!first) throw new ApiError(404, 'not_found', 'job not found');
    if (openStreams >= MAX_STREAMS) throw new ApiError(429, 'too_many_streams', 'too many open event streams; use polling', { retryAfter: 5 });
    // Count this stream and open the try in one step: every path out of here, including a throw from
    // setHeader/flushHeaders on an already-aborted client, must reach the finally that decrements.
    openStreams++;
    try {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      let closed = false;
      req.on('close', () => {
        closed = true;
      });
      const send = (event: string, data: unknown, eventId?: number) => {
        res.write(`${eventId !== undefined ? `id: ${eventId}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      let lastStatus = '';
      let lastBeat = Date.now();
      let lastCheck = Date.now(); // the guard has just validated the session
      const token = String(req.cookies?.[sessionCookieName(this.ctx.config.COOKIE_SECURE)] ?? '');
      const startedAt = Date.now();
      for (let snap: typeof first | null = first; !closed && Date.now() - startedAt < MAX_STREAM_MS; snap = await this.ctx.jobs.linesAfter(id, next)) {
        if (!snap) break;
        if (Date.now() - lastCheck >= SESSION_CHECK_MS) {
          if (!(await this.ctx.auth.validateSession(token, { touch: false }))) {
            send('end', { status: snap.status, reason: 'session_ended', exitCode: null, error: null });
            break;
          }
          lastCheck = Date.now();
        }
        for (const l of snap.lines) {
          send('line', { seq: l.seq, t: l.line.t.toISOString(), s: l.line.s, l: l.line.l }, l.seq);
          next = l.seq + 1;
        }
        if (snap.status !== lastStatus) {
          lastStatus = snap.status;
          send('status', { status: snap.status, exitCode: snap.exitCode, error: snap.error });
        }
        if (snap.status === 'succeeded' || snap.status === 'failed') {
          // Lines written after the status flipped cannot exist (the final write comes last), so this is the end.
          send('end', { status: snap.status, exitCode: snap.exitCode, error: snap.error });
          break;
        }
        if (Date.now() - lastBeat >= HEARTBEAT_MS) {
          res.write(': ping\n\n');
          lastBeat = Date.now();
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    } catch (err) {
      // The headers are out, so this cannot become a JSON error. Close without `end` (also when the session could not be checked):
      // the browser reconnects and passes the guard again.
      new Logger('api').error(`[${req.requestId}] job event stream closed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      openStreams--;
      res.end();
    }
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

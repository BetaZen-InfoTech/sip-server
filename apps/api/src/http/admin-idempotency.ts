import { createHash } from 'node:crypto';
import { type CallHandler, type ExecutionContext, HttpException, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AuthError } from '../auth/owner-auth.service';
import { isDuplicateKey } from '../database/mongo';
import type { JobDoc } from '../jobs/job.service';
import { canonicalJson } from '../security/audit-log';
import { ApiError, type AppRequest } from './http-support';
import { jobOut } from './ops-support';
import { APP_CONTEXT } from './tokens';

/**
 * Admin API contract (API-03): `Idempotency-Key` on the mutations that start a privileged job and
 * `If-Match` on configuration apply. Both are opt-in per request: a call without the header behaves
 * exactly as before, so every existing client keeps working.
 *
 * Keys live in the `idempotency_keys` collection (24 h TTL) under the namespace `admin:<ownerId>`,
 * which can never collide with an application's key (those hash `<appId>:<key>`).
 */

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_STORED_BYTES = 64 * 1024;
const ABANDONED_MS = 120_000;
const ADMIN_PREFIX_RE = /^\/admin\/v1/;

/** Method + path patterns (below /admin/v1) of the mutations that start a job. */
export const IDEMPOTENT_ROUTES: readonly { method: string; path: RegExp; label: string }[] = [
  { method: 'POST', path: /^\/tls\/(activate|deactivate|inspect)$/, label: 'tls' },
  { method: 'POST', path: /^\/backups$/, label: 'backup.start' },
  { method: 'POST', path: /^\/backups\/[^/]+\/(verify|restore|offsite)$/, label: 'backup' },
  { method: 'POST', path: /^\/backups\/offsite\/[^/]+\/fetch$/, label: 'backup.fetch' },
  { method: 'DELETE', path: /^\/backups\/[^/]+$/, label: 'backup.delete' },
  { method: 'POST', path: /^\/updates\/(check|runs|rollback)$/, label: 'update' },
  { method: 'POST', path: /^\/config\/sets\/[^/]+\/(apply|rollback)$/, label: 'config' },
  { method: 'POST', path: /^\/config\/drift\/(scan|[^/]+\/reconcile)$/, label: 'config.drift' },
  { method: 'POST', path: /^\/config\/(secrets\/rotate|vault\/(key|reencrypt))$/, label: 'config.secrets' },
  { method: 'POST', path: /^\/sip\/config\/apply$/, label: 'sip.apply' },
  { method: 'POST', path: /^\/sip\/status\/inspect$/, label: 'sip.inspect' },
  { method: 'POST', path: /^\/rtc\/apply$/, label: 'rtc.apply' },
  { method: 'POST', path: /^\/recovery\/(sip-revisions\/[^/]+\/rollback|firewall\/inspect)$/, label: 'recovery' },
];

/** Paths whose apply honours If-Match. */
const CONFIG_APPLY = /^\/config\/sets\/([^/]+)\/apply$/;
const CONFIG_SET_GET = /^\/config\/sets\/([^/]+)$/;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function isIdempotentRoute(method: string, path: string): boolean {
  const p = path.replace(ADMIN_PREFIX_RE, '');
  return IDEMPOTENT_ROUTES.some((r) => r.method === method && r.path.test(p));
}

/**
 * The entity tag of the configuration set `setId`: changes whenever a new revision is recorded.
 * Only the generated Asterisk set carries revisions (the other sets are drift-managed files).
 */
export async function configEtag(ctx: Pick<AppContext, 'store'>, setId: string): Promise<string | null> {
  if (setId !== 'asterisk.generated') return null;
  const latest = await ctx.store
    .col<{ _id: unknown; kind?: string; revision?: number }>('config_versions')
    .find({ kind: 'asterisk' } as never, { projection: { revision: 1 } })
    .sort({ revision: -1 })
    .limit(1)
    .toArray();
  return `"cfg-asterisk-${latest[0]?.revision ?? 0}"`;
}

/**
 * Reusable If-Match check for any handler: absent header passes (old behaviour); `*` passes when the
 * resource exists; otherwise one of the listed tags must equal the current tag, else 412.
 */
export function assertIfMatch(header: string | undefined, currentEtag: string | null): void {
  if (header === undefined) return;
  const tags = header.split(',').map((t) => t.trim().replace(/^W\//, '')).filter(Boolean);
  if (tags.length === 0) throw new ApiError(400, 'invalid_if_match', 'If-Match is empty');
  if (currentEtag === null) throw new ApiError(412, 'precondition_failed', 'this resource has no revision to match against');
  if (tags.includes('*') || tags.includes(currentEtag)) return;
  throw new ApiError(412, 'precondition_failed', 'the configuration changed since you read it; reload and review it before applying', { currentEtag });
}

/** Defence in depth: a response never stores a value under a secret-looking key. */
function scrub(v: unknown, depth = 0): unknown {
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, /secret|password|passphrase|token|identity|private/i.test(k) ? null : scrub(x, depth + 1)]));
}

interface AdminIdemDoc {
  _id: string;
  app_id: string;
  method: string;
  path: string;
  request_hash: string;
  state: 'in_progress' | 'completed';
  response?: unknown;
  response_omitted?: boolean;
  /** The request failed after it had started this job: a retry gets the job, never a second one. */
  job_id?: string;
  created_at: Date;
}

/** Errors a handler raises on purpose: the request was refused or its outcome is known. Anything else is an internal failure. */
const isDeliberate = (err: unknown) => err instanceof ApiError || err instanceof AuthError || err instanceof HttpException || err instanceof z.ZodError;

/** Registered once as a global interceptor of the admin app (guards have already run: the owner session exists). */
@Injectable()
export class AdminContractInterceptor implements NestInterceptor {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const path = req.path.replace(ADMIN_PREFIX_RE, '');
    if (req.method === 'GET') {
      const m = CONFIG_SET_GET.exec(path);
      if (!m) return next.handle();
      return defer(async () => {
        const res = context.switchToHttp().getResponse<Response>();
        const tag = await configEtag(this.ctx, m[1]!).catch(() => null);
        if (tag) res.setHeader('ETag', tag);
        return lastValueFrom(next.handle(), { defaultValue: undefined });
      });
    }
    const key = req.get(IDEMPOTENCY_HEADER);
    const ifMatch = CONFIG_APPLY.exec(path);
    const guarded = async () => {
      if (ifMatch && req.method === 'POST') assertIfMatch(req.get('if-match'), await configEtag(this.ctx, ifMatch[1]!));
      return lastValueFrom(next.handle(), { defaultValue: undefined });
    };
    if (key === undefined || !req.ownerSession || !isIdempotentRoute(req.method, req.path)) return ifMatch ? defer(guarded) : next.handle();
    return defer(() => this.run(context, key, guarded));
  }

  private async run(context: ExecutionContext, key: string, work: () => Promise<unknown>): Promise<unknown> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    if (!KEY_RE.test(key)) {
      throw new ApiError(422, 'validation_failed', 'Idempotency-Key must be 8-128 characters of letters, digits, - and _', { fields: [{ path: 'Idempotency-Key', message: 'invalid' }] });
    }
    const ns = `admin:${req.ownerSession!.ownerId}`;
    const col = this.ctx.store.col<AdminIdemDoc>('idempotency_keys');
    const id = sha256(`${ns}:${key}`);
    const path = req.path.replace(ADMIN_PREFIX_RE, '');
    const requestHash = sha256(`${req.method} ${path} ${canonicalJson(req.body ?? {})}`);
    const createdAt = this.ctx.now();
    try {
      await col.insertOne({ _id: id, app_id: ns, method: req.method, path, request_hash: requestHash, state: 'in_progress', created_at: createdAt });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      const row = await col.findOne({ _id: id, app_id: ns });
      if (!row) throw new ApiError(409, 'idempotency_in_progress', 'a request with this Idempotency-Key is in progress');
      if (row.request_hash !== requestHash) throw new ApiError(422, 'idempotency_key_reused', 'this Idempotency-Key was used with a different request');
      if (row.state === 'in_progress') {
        // A crashed process leaves its marker behind: after two minutes it counts as abandoned.
        if (this.ctx.now().getTime() - row.created_at.getTime() > ABANDONED_MS) {
          const abandoned = { _id: id, state: 'in_progress' as const, created_at: row.created_at };
          const job = await this.ctx.jobs.startedFor(id, row.created_at);
          if (job) {
            await col.updateOne(abandoned, { $set: { state: 'completed', response: null, job_id: job._id } });
            return this.startedJob(res, job);
          }
          const gone = await col.deleteOne(abandoned);
          if (gone.deletedCount === 1) return this.run(context, key, work);
        }
        res.setHeader('Retry-After', '1');
        throw new ApiError(409, 'idempotency_in_progress', 'a request with this Idempotency-Key is still being processed');
      }
      if (row.job_id) return this.startedJob(res, await this.ctx.jobs.get(row.job_id));
      res.setHeader('Idempotent-Replayed', 'true');
      if (row.response_omitted) throw new ApiError(409, 'idempotent_response_unavailable', 'the original request completed, but its response was too large to store; read the resource instead of retrying');
      return row.response;
    }
    let result: unknown;
    req.idempotencyRef = id; // metaOf() hands it to JobService.start, which stores it on the job
    try {
      result = await work();
    } catch (err) {
      const marker = { _id: id, app_id: ns, state: 'in_progress' as const, created_at: createdAt };
      let job: { _id: string } | null = null;
      if (!isDeliberate(err)) {
        try {
          job = await this.ctx.jobs.startedFor(id, createdAt);
        } catch {
          // Unknown whether a job runs: keep the marker. The abandoned-marker path above looks again before anything is started.
          throw err;
        }
      }
      // A failed request is forgotten so the same key can be retried, unless it failed (e.g. its audit entry) after it had started a job.
      await (job ? col.updateOne(marker, { $set: { state: 'completed', response: null, job_id: job._id } }) : col.deleteOne(marker)).catch(() => undefined);
      throw err;
    }
    // The status code is not stored: Nest applies the handler's @HttpCode again on replay.
    const body = scrub(result ?? null);
    const fence = { _id: id, app_id: ns, state: 'in_progress' as const, created_at: createdAt };
    // The work already ran and may have started a job: a failed completion write must never let the key run it again.
    // Retry the write, then fall back to a completed marker without a stored response.
    const oversized = Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_STORED_BYTES;
    const attempts = [
      oversized ? { state: 'completed' as const, response: null, response_omitted: true } : { state: 'completed' as const, response: body },
      { state: 'completed' as const, response: null, response_omitted: true },
    ];
    for (const set of attempts) {
      try {
        await col.updateOne(fence, { $set: set });
        break;
      } catch {
        /* try the smaller write; the response itself is still returned to this client */
      }
    }
    return result;
  }

  /** Answers a retry whose first request failed after starting a job. The warning keeps that failure visible: it is not a clean replay. */
  private startedJob(res: Response, job: Omit<JobDoc, 'output'> | null): unknown {
    res.setHeader('Idempotent-Replayed', 'true');
    if (!job) throw new ApiError(409, 'idempotent_response_unavailable', 'the original request started a job that is no longer recorded; check the job list instead of retrying');
    return {
      job: jobOut(job),
      jobId: job._id,
      warning: { code: 'request_incomplete', message: 'the original request started this job but failed before it was fully recorded, so its audit entry may be missing; check the audit log and the server log' },
    };
  }
}

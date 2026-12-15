import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import { normalizeIp } from '../apps/ip-allow';
import type { PublicRequest } from './guard';

/**
 * API request log (design D13): one row per authenticated /v1 request of a known application, including the ones refused
 * with 403 or 429. Only metadata is stored: never a body, a query string, a header or a raw URL. Writing is fire-and-forget:
 * a bounded in-memory queue is flushed in batches and a database failure only drops rows, it never fails a request.
 */

export interface ApiLogDoc {
  _id: string;
  app_id: string;
  at: Date;
  method: string;
  route: string | null;
  path_template: string | null;
  status: number;
  duration_ms: number;
  tenant_id: string | null;
  workstation_id: string | null;
  ip: string | null;
  request_id: string | null;
  error_code: string | null;
  token_id: string | null;
}

export const API_LOG_QUEUE_MAX = 5000;
const BATCH = 500;

export class ApiRequestLog {
  private queue: ApiLogDoc[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  dropped = 0;

  constructor(
    private readonly store: Store,
    private readonly flushMs = 1000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.flushMs);
    this.timer.unref();
  }

  /** Never throws. Rows beyond the queue bound are dropped (counted), never blocking the request. */
  push(row: ApiLogDoc): void {
    if (this.queue.length >= API_LOG_QUEUE_MAX) {
      this.dropped++;
      return;
    }
    this.queue.push(row);
  }

  pending(): number {
    return this.queue.length;
  }

  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.queue.length === 0) return Promise.resolve();
    this.flushing = (async () => {
      try {
        while (this.queue.length > 0) {
          const batch = this.queue.splice(0, BATCH);
          try {
            await this.store.col<ApiLogDoc>('integration_api_logs').insertMany(batch, { ordered: false });
          } catch {
            // dropped on purpose: logging must not turn into a failure or a retry storm
            this.dropped += batch.length;
          }
        }
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush().catch(() => undefined);
  }

  /** Express middleware for the /v1 prefix. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const started = process.hrtime.bigint();
      let errorCode: string | null = null;
      const json = res.json.bind(res);
      res.json = ((body: unknown) => {
        try {
          const b = body as { error?: unknown } | null;
          const e = b?.error;
          if (typeof e === 'string') errorCode = e.slice(0, 64);
          else if (e && typeof (e as { code?: unknown }).code === 'string') errorCode = String((e as { code: string }).code).slice(0, 64);
        } catch {
          /* ignore */
        }
        return json(body);
      }) as Response['json'];
      res.once('finish', () => {
        try {
          const r = req as PublicRequest;
          const auth = r.application;
          if (!auth) return; // unauthenticated or unknown application: nothing to attribute
          const tenantIds = r.bindingScope?.tenantIds;
          const route = (req as Request & { route?: { path?: unknown } }).route?.path;
          this.push({
            _id: randomUUID(),
            app_id: auth.app._id,
            at: new Date(),
            method: req.method.slice(0, 10),
            route: r.routeId ?? null,
            path_template: typeof route === 'string' ? route.slice(0, 200) : null,
            status: res.statusCode,
            duration_ms: Math.round(Number(process.hrtime.bigint() - started) / 1e6),
            tenant_id: tenantIds && tenantIds.length === 1 ? tenantIds[0]! : (auth.binding?.tenantId ?? null),
            workstation_id: auth.binding?.workstationId ?? null,
            ip: req.ip ? normalizeIp(req.ip) : null,
            request_id: r.requestId ?? null,
            error_code: errorCode,
            token_id: auth.tokenId,
          });
        } catch {
          /* never fail a request because of the log */
        }
      });
      next();
    };
  }
}

// ---------------------------------------------------------------------------- owner read

export const ApiLogQuery = z
  .object({
    statusClass: z.enum(['2xx', '3xx', '4xx', '5xx']).optional(),
    route: z.string().trim().max(80).optional(),
    workstationId: z.string().trim().max(200).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type ApiLogQueryInput = z.infer<typeof ApiLogQuery>;

export function apiLogView(d: ApiLogDoc) {
  return {
    id: d._id,
    at: d.at.toISOString(),
    method: d.method,
    route: d.route,
    pathTemplate: d.path_template,
    status: d.status,
    durationMs: d.duration_ms,
    tenantId: d.tenant_id,
    workstationId: d.workstation_id,
    ip: d.ip,
    requestId: d.request_id,
    errorCode: d.error_code,
    tokenId: d.token_id,
  };
}

/** Rows of ONE application, newest first, cursor = `<epoch ms>.<id>` of the last row returned. */
export async function queryApiLogs(store: Store, appId: string, q: ApiLogQueryInput): Promise<{ items: ReturnType<typeof apiLogView>[]; nextCursor: string | null }> {
  const filter: Record<string, unknown> = { app_id: appId };
  if (q.statusClass) {
    const lo = Number(q.statusClass[0]) * 100;
    filter.status = { $gte: lo, $lt: lo + 100 };
  }
  if (q.route) filter.route = q.route;
  if (q.workstationId) filter.workstation_id = q.workstationId;
  const at: Record<string, Date> = {};
  if (q.from) at.$gte = q.from;
  if (q.to) at.$lte = q.to;
  if (q.cursor) {
    const m = /^(\d{1,15})\.([0-9a-f-]{36})$/.exec(q.cursor);
    if (!m) throw new RangeError('invalid cursor');
    const t = new Date(Number(m[1]));
    const keyset = { $or: [{ at: { $lt: t } }, { at: t, _id: { $lt: m[2]! } }] };
    filter.$and = [keyset];
  }
  if (Object.keys(at).length) filter.at = at;
  const rows = await store
    .col<ApiLogDoc>('integration_api_logs')
    .find(filter as never, { sort: { at: -1, _id: -1 }, limit: q.limit + 1 })
    .toArray();
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return { items: page.map(apiLogView), nextCursor: rows.length > q.limit && last ? `${last.at.getTime()}.${last._id}` : null };
}

import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { clientKey } from '../security/login-throttle';
import { AuthError, type AuthErrorCode, type RequestMeta } from '../auth/owner-auth.service';
import type { SessionInfo } from '../auth/owner-auth.service';

/** Express request with the fields our middleware adds. */
export interface AppRequest extends Request {
  requestId?: string;
  ownerSession?: SessionInfo;
  /** Set by the admin interceptor when the request carries an Idempotency-Key (API-03). */
  idempotencyRef?: string;
}

/** Error with an HTTP status and a stable machine-readable code (API-03). */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string = code,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const AUTH_STATUS: Record<AuthErrorCode, number> = {
  invalid_credentials: 401,
  locked: 429,
  invalid_token: 401,
  owner_exists: 409,
  no_owner: 409,
  weak_password: 422,
  invalid_email: 422,
  invalid_challenge: 401,
  invalid_code: 401,
  too_many_attempts: 429,
  resend_cooldown: 429,
  delivery_failed: 503,
  wrong_factor: 409,
};

/** One error envelope for every failure: { error: { code, message, ... }, requestId }. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('api');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<AppRequest>();
    let status = 500;
    let body: Record<string, unknown> = { code: 'internal_error', message: 'internal error' };

    if (exception instanceof ApiError) {
      status = exception.status;
      body = { code: exception.code, message: exception.message, ...exception.extra };
      // Throttling refusals tell the client when to come back.
      const wait = exception.extra.retryAfter;
      if (status === 429 && typeof wait === 'number' && !res.getHeader('Retry-After')) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(wait))));
    } else if (exception instanceof AuthError) {
      status = AUTH_STATUS[exception.code] ?? 400;
      body = { code: exception.code, message: exception.message };
      if (exception.retryAfter) {
        body.retryAfter = exception.retryAfter.toISOString();
        const seconds = Math.max(1, Math.ceil((exception.retryAfter.getTime() - Date.now()) / 1000));
        res.setHeader('Retry-After', String(seconds));
      }
      if (exception.problems) body.problems = exception.problems;
    } else if (exception instanceof z.ZodError) {
      status = 422;
      body = {
        code: 'validation_failed',
        message: 'request body is invalid',
        fields: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      // Generic text: do not echo framework messages ("Cannot GET /path") back to clients.
      body = status === 404 ? { code: 'not_found', message: 'not found' } : { code: `http_${status}`, message: exception.message };
    } else if ((exception as { type?: string })?.type === 'entity.too.large') {
      status = 413;
      body = { code: 'payload_too_large', message: 'request body too large' };
    } else if ((exception as { type?: string })?.type === 'entity.parse.failed') {
      status = 400;
      body = { code: 'invalid_json', message: 'request body is not valid JSON' };
    } else {
      // Unexpected: log the detail server-side only, never send it to the client.
      this.logger.error(`[${req.requestId}] ${exception instanceof Error ? exception.stack : String(exception)}`);
    }
    res.status(status).json({ error: body, requestId: req.requestId });
  }
}

export function requestIdMiddleware(req: AppRequest, res: Response, next: NextFunction): void {
  const incoming = req.get('x-request-id');
  req.requestId = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/** Baseline headers; Nginx adds the same set in production. */
export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  next();
}

/**
 * Mutations must be JSON. A cross-site HTML form can only send form encodings without a CORS
 * preflight, so this blocks classic form-based CSRF in addition to SameSite cookies + CSRF token.
 */
export function jsonOnlyMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const type = (req.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const hasBody = Number(req.get('content-length') ?? '0') > 0 || req.get('transfer-encoding');
    if (hasBody && type !== 'application/json') {
      next(new ApiError(415, 'unsupported_media_type', 'requests must use application/json'));
      return;
    }
  }
  next();
}

const MAX_LIMITER_KEYS = 50_000;

/** Fixed-window per-IP rate limiter (single process, in memory). */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = 0;
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Returns seconds to wait, or 0 when the request is allowed. */
  check(key: string): number {
    const t = this.now();
    // Sweep at most once per window, and never let the map grow past the cap.
    if (this.hits.size > 10_000 && t - this.lastSweep >= Math.min(this.windowMs, 1000)) {
      this.lastSweep = t;
      for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    }
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      if (!entry && this.hits.size >= MAX_LIMITER_KEYS) return Math.ceil(this.windowMs / 1000);
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return 0;
    }
    entry.count++;
    return entry.count > this.limit ? Math.ceil((entry.resetAt - t) / 1000) : 0;
  }

  middleware(prefix: string) {
    return (req: Request, res: Response, next: NextFunction) => {
      const wait = this.check(`${prefix}:${clientKey(req.ip)}`);
      if (wait > 0) {
        res.setHeader('Retry-After', String(wait));
        next(new ApiError(429, 'rate_limited', 'too many requests'));
        return;
      }
      next();
    };
  }
}

export function metaOf(req: AppRequest): RequestMeta & { idempotencyRef?: string } {
  return {
    ip: req.ip ?? null,
    userAgent: (req.get('user-agent') ?? '').slice(0, 300) || null,
    requestId: req.requestId ?? null,
    ...(req.idempotencyRef ? { idempotencyRef: req.idempotencyRef } : {}),
  };
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  return schema.parse(body ?? {});
}

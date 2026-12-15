import { applyDecorators, type CanActivate, type ExecutionContext, HttpCode, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import type { AppContext } from '../app-context';
import { AppError, type ApplicationDoc } from '../apps/application.service';
import type { BindingScope, TokenBinding } from '../apps/binding'; // Phase 11 (types)
import type { Scope } from '../apps/catalog';
import type { TokenBucketLimiter } from '../apps/rate-limit';
import { normalizeIp } from '../apps/ip-allow';
import { ApiError, type AppRequest } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { routeSpec } from './contract';

export interface PublicRequest extends AppRequest {
  application?: { app: ApplicationDoc; scopes: Scope[]; tokenId: string; binding: TokenBinding | null };
  /** Phase 11: the tenants (and voice account) this request may touch; tenantIds null = the whole application. Set by the guard. */
  bindingScope?: BindingScope;
  /** D13: operationId of the matched route (set by the guard; read by the API request log). */
  routeId?: string;
}

export const REQUIRED_SCOPE = 'betazen:required-scope';
export const ROUTE_ID = 'betazen:route-id';
export const IDEMPOTENT = 'betazen:idempotent';
export const RequireScope = (scope: Scope) => SetMetadata(REQUIRED_SCOPE, scope);

/** DI tokens for the per-application limiter and the options of createPublicApp. */
export const APP_LIMITER = Symbol('APP_LIMITER');
export const PUBLIC_OPTIONS = Symbol('PUBLIC_OPTIONS');
export interface PublicOptions {
  /** Tests: requests per minute per application, instead of the policy value. */
  appRateOverride?: number;
}

/**
 * Binds a handler to its entry in the route registry: the scope it requires, whether it is
 * idempotent and its success status come from `contract.ts`, so documentation and enforcement
 * are the same data.
 */
export function Route(operationId: string): MethodDecorator {
  const spec = routeSpec(operationId);
  return applyDecorators(
    SetMetadata(ROUTE_ID, operationId),
    ...(spec.scope ? [SetMetadata(REQUIRED_SCOPE, spec.scope)] : []),
    ...(spec.idempotent ? [SetMetadata(IDEMPOTENT, true)] : []),
    HttpCode(spec.response.status),
  );
}

@Injectable()
export class AppTokenGuard implements CanActivate {
  constructor(
    @Inject(APP_CONTEXT) private readonly ctx: AppContext,
    private readonly reflector: Reflector,
    @Inject(APP_LIMITER) private readonly limiter: TokenBucketLimiter,
    @Inject(PUBLIC_OPTIONS) private readonly options: PublicOptions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PublicRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    const m = /^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(req.get('authorization') ?? '');
    if (!m) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="betazen"');
      throw new ApiError(401, 'unauthenticated', 'bearer token required');
    }
    try {
      req.application = await this.ctx.apps.authenticate(m[1]!);
    } catch (err) {
      if (err instanceof AppError) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="betazen", error="invalid_token"');
        throw new ApiError(401, 'invalid_token', 'invalid or expired token');
      }
      throw err;
    }

    // D13: operationId for the API request log, and the per-application IP allow-list (before the rate limiter: a refused address must not burn the application budget).
    req.routeId = this.reflector.getAllAndOverride<string | undefined>(ROUTE_ID, [context.getHandler(), context.getClass()]);
    const clientIp = req.ip ? normalizeIp(req.ip) : null;
    if (!(await this.ctx.apps.checkIp(req.application.app, clientIp, { surface: 'request', key: `req:${req.application.tokenId}`, requestId: req.requestId }))) {
      throw new ApiError(403, 'ip_not_allowed', 'requests from this address are not allowed for this application');
    }

    // Per-application request budget (owner policy). Applies to every authenticated request.
    const appId = req.application.app._id;
    const rpm = this.options.appRateOverride ?? (await this.ctx.policies.cached(appId)).requestsPerMinute;
    const take = this.limiter.take(`req:${appId}`, rpm);
    res.setHeader('RateLimit-Limit', String(take.limit));
    res.setHeader('RateLimit-Remaining', String(take.remaining));
    res.setHeader('RateLimit-Reset', String(take.resetSec));
    this.ctx.usage.recordApiRequest(appId, !take.ok);
    if (!take.ok) {
      res.setHeader('Retry-After', String(take.retryAfterSec));
      throw new ApiError(429, 'rate_limited', 'too many requests for this application', { retryAfter: take.retryAfterSec });
    }

    const scope = this.reflector.getAllAndOverride<Scope | undefined>(REQUIRED_SCOPE, [context.getHandler(), context.getClass()]);
    if (scope && !req.application.scopes.includes(scope)) {
      res.setHeader('WWW-Authenticate', `Bearer realm="betazen", error="insufficient_scope", scope="${scope}"`);
      throw new ApiError(403, 'insufficient_scope', `this token lacks the ${scope} scope`);
    }
    // Phase 11 (ADR-55): token binding and the Bizenly profile, re-validated on every request. A handler without a route id is refused for bound tokens.
    const routeId = this.reflector.getAllAndOverride<string | undefined>(ROUTE_ID, [context.getHandler(), context.getClass()]);
    if (routeId) await this.ctx.binding.enforce(req, routeId);
    else if (req.application.binding) throw new ApiError(403, 'binding_not_allowed', 'a bound token cannot use this route');
    return true;
  }
}

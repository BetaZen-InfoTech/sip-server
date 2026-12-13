import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppContext } from '../app-context';
import { APP_CONTEXT } from './tokens';
import { ApiError, type AppRequest } from './http-support';

export const REQUIRE_STEP_UP = 'betazen:require-step-up';
/** Marks a handler as critical: the session must have completed MFA within the step-up window (SEC-09). */
export const RequireStepUp = () => SetMetadata(REQUIRE_STEP_UP, true);

export const NO_SESSION_TOUCH = 'betazen:no-session-touch';
/** Marks a handler the browser calls by itself (EventSource reconnects, which cannot send X-BZ-Background): it never counts as owner activity. */
export const NoSessionTouch = () => SetMetadata(NO_SESSION_TOUCH, true);

export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-bz_session' : 'bz_session';
}
export function csrfCookieName(secure: boolean): string {
  return secure ? '__Host-bz_csrf' : 'bz_csrf';
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Owner authentication for every protected admin route:
 * valid session cookie → CSRF header on mutations → fresh MFA for @RequireStepUp handlers.
 */
@Injectable()
export class OwnerSessionGuard implements CanActivate {
  constructor(
    @Inject(APP_CONTEXT) private readonly ctx: AppContext,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const token = req.cookies?.[sessionCookieName(this.ctx.config.COOKIE_SECURE)];
    // Background polling (X-BZ-Background: 1) must not keep an unattended session alive.
    const touch = req.get('x-bz-background') !== '1' && !this.reflector.getAllAndOverride<boolean>(NO_SESSION_TOUCH, [context.getHandler(), context.getClass()]);
    const session = typeof token === 'string' ? await this.ctx.auth.validateSession(token, { touch }) : null;
    if (!session) throw new ApiError(401, 'unauthenticated', 'sign in required');

    if (MUTATING.has(req.method) && !this.ctx.auth.verifyCsrf(session, req.get('x-csrf-token'))) {
      await this.ctx.audit.append({
        actorType: 'owner',
        actorId: session.ownerId,
        action: 'security.csrf.rejected',
        result: 'denied',
        ip: req.ip,
        requestId: req.requestId,
        details: { method: req.method, path: req.path },
      });
      throw new ApiError(403, 'csrf_failed', 'missing or invalid CSRF token');
    }

    const needsStepUp = this.reflector.getAllAndOverride<boolean>(REQUIRE_STEP_UP, [context.getHandler(), context.getClass()]);
    if (needsStepUp && !this.ctx.auth.isStepUpFresh(session)) {
      throw new ApiError(403, 'step_up_required', 'confirm your identity again to continue');
    }
    req.ownerSession = session;
    return true;
  }
}

import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AUTH_POLICY, type ChallengeState, type IssuedSession } from '../auth/owner-auth.service';
import { ApiError, metaOf, parseBody, type AppRequest } from './http-support';
import { OwnerSessionGuard, RequireStepUp, csrfCookieName, sessionCookieName } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

const token = z.string().trim().min(10).max(200);
const code = z.string().trim().min(1).max(200);

const EnrollBegin = z.object({ token });
const EnrollComplete = z.object({
  token,
  email: z.string().trim().max(254),
  password: z.string().max(256),
  totpCode: z.string().trim().regex(/^\d{6}$/, 'must be 6 digits'),
});
const Login = z.object({ email: z.string().trim().max(254), password: z.string().max(256) });
const Possession = z.object({ challengeToken: token, code });
const Resend = z.object({ challengeToken: token });
const SecondFactor = z.discriminatedUnion('method', [
  z.object({ challengeToken: token, method: z.literal('totp'), code }),
  z.object({ challengeToken: token, method: z.literal('recovery_code'), code }),
  // Phase 15: security key assertion (WebAuthn Level 3 toJSON form); the service validates the shape.
  z.object({ challengeToken: token, method: z.literal('webauthn'), credential: z.record(z.string(), z.unknown()) }),
]);
const WebAuthnOptions = z.object({ challengeToken: token });

@Controller()
export class AuthController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  private setSessionCookies(res: Response, s: IssuedSession) {
    const secure = this.ctx.config.COOKIE_SECURE;
    const base = { secure, sameSite: 'strict' as const, path: '/', expires: s.absoluteExpiresAt };
    res.cookie(sessionCookieName(secure), s.sessionToken, { ...base, httpOnly: true });
    // Readable by the admin SPA so it can echo it in X-CSRF-Token (double submit + server-side hash).
    res.cookie(csrfCookieName(secure), s.csrfToken, { ...base, httpOnly: false });
  }

  private clearSessionCookies(res: Response) {
    const secure = this.ctx.config.COOKIE_SECURE;
    res.clearCookie(sessionCookieName(secure), { secure, sameSite: 'strict', path: '/', httpOnly: true });
    res.clearCookie(csrfCookieName(secure), { secure, sameSite: 'strict', path: '/' });
  }

  /** Public bootstrap info for the SPA: which screen to show. Never reveals the owner's email. */
  @Get('auth/state')
  async state(@Req() req: AppRequest) {
    const ownerExists = await this.ctx.auth.ownerExists();
    const cookie = req.cookies?.[sessionCookieName(this.ctx.config.COOKIE_SECURE)];
    const session = typeof cookie === 'string' ? await this.ctx.auth.validateSession(cookie, { touch: false }) : null;
    return {
      ownerExists,
      possessionMethod: (await this.ctx.auth.isEmailOtpActive()) ? 'email_otp' : 'console_token',
      webauthnAvailable: (await this.ctx.auth.webauthn()?.availableFor(req.hostname ?? null)) ?? false,
      authenticated: !!session,
      session: session ? this.sessionView(session) : null,
    };
  }

  private sessionView(s: NonNullable<AppRequest['ownerSession']>) {
    return {
      email: s.email,
      idleExpiresAt: s.idleExpiresAt.toISOString(),
      absoluteExpiresAt: s.absoluteExpiresAt.toISOString(),
      stepUpFreshUntil: new Date(s.mfaVerifiedAt.getTime() + AUTH_POLICY.stepUpMaxAgeMs).toISOString(),
    };
  }

  @Post('enrollment/begin')
  @HttpCode(200)
  async enrollBegin(@Body() body: unknown) {
    const input = parseBody(EnrollBegin, body);
    return this.ctx.auth.beginEnrollment(input.token);
  }

  @Post('enrollment/complete')
  @HttpCode(200)
  async enrollComplete(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const input = parseBody(EnrollComplete, body);
    const result = await this.ctx.auth.completeEnrollment(input, metaOf(req));
    this.setSessionCookies(res, result.session);
    return { recoveryCodes: result.recoveryCodes };
  }

  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(Login, body);
    const r = await this.ctx.auth.startLogin(input, metaOf(req));
    return { challengeToken: r.challengeToken, possessionMethod: r.possessionMethod, expiresAt: r.expiresAt.toISOString(), ...(r.deliveryFailed ? { deliveryFailed: true } : {}) };
  }

  @Post('auth/resend')
  @HttpCode(200)
  async resend(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(Resend, body);
    const r = await this.ctx.auth.resendEmailOtp(input.challengeToken, metaOf(req));
    return { expiresAt: r.expiresAt.toISOString() };
  }

  @Post('auth/possession')
  @HttpCode(200)
  async possession(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const input = parseBody(Possession, body);
    return this.finish(await this.ctx.auth.verifyPossession(input, metaOf(req)), req, res);
  }

  @Post('auth/second-factor')
  @HttpCode(200)
  async secondFactor(@Body() body: unknown, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    const input = parseBody(SecondFactor, body);
    const factor = input.method === 'webauthn' ? { ...input, code: '', requestHost: req.hostname ?? null } : input;
    return this.finish(await this.ctx.auth.verifySecondFactor(factor, metaOf(req)), req, res);
  }

  /** Phase 15: assertion options for a pending challenge (public like the other challenge routes; rate limited). */
  @Post('auth/webauthn/options')
  @HttpCode(200)
  async webauthnOptions(@Body() body: unknown, @Req() req: AppRequest) {
    const input = parseBody(WebAuthnOptions, body);
    const hook = this.ctx.auth.webauthn();
    if (!hook) throw new ApiError(409, 'webauthn_unavailable', 'security keys are not available');
    return hook.assertionOptions(input.challengeToken, req.hostname ?? null);
  }

  /** Completes a challenge: login sets cookies; step-up rotates the current session token. */
  private async finish(state: ChallengeState, req: AppRequest, res: Response) {
    if (state.status === 'pending') return state;
    if (state.purpose === 'login') {
      this.setSessionCookies(res, state.session);
      return { status: 'complete', purpose: 'login' };
    }
    const cookie = req.cookies?.[sessionCookieName(this.ctx.config.COOKIE_SECURE)];
    if (typeof cookie === 'string') {
      const current = await this.ctx.auth.validateSession(cookie, { touch: false });
      if (current?.sessionId === state.sessionId) {
        const rotated = await this.ctx.auth.rotateSession(cookie, metaOf(req));
        if (rotated) this.setSessionCookies(res, rotated);
      }
    }
    return { status: 'complete', purpose: 'step_up' };
  }

  @Get('auth/session')
  @UseGuards(OwnerSessionGuard)
  session(@Req() req: AppRequest) {
    return this.sessionView(req.ownerSession!);
  }

  @Post('auth/logout')
  @HttpCode(200)
  @UseGuards(OwnerSessionGuard)
  async logout(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    await this.ctx.auth.revokeSession(req.ownerSession!.sessionId, 'logout', metaOf(req));
    this.clearSessionCookies(res);
    return { ok: true };
  }

  @Post('auth/step-up/start')
  @HttpCode(200)
  @UseGuards(OwnerSessionGuard)
  async stepUpStart(@Req() req: AppRequest) {
    const r = await this.ctx.auth.startStepUp(req.ownerSession!, metaOf(req));
    return { challengeToken: r.challengeToken, possessionMethod: r.possessionMethod, expiresAt: r.expiresAt.toISOString(), ...(r.deliveryFailed ? { deliveryFailed: true } : {}) };
  }

  @Post('recovery-codes/regenerate')
  @HttpCode(200)
  @UseGuards(OwnerSessionGuard)
  @RequireStepUp()
  async regenerate(@Req() req: AppRequest) {
    return { recoveryCodes: await this.ctx.auth.regenerateRecoveryCodes(req.ownerSession!, metaOf(req)) };
  }
}

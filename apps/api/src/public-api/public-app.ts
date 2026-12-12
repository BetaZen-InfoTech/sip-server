import { Controller, type DynamicModule, Get, Inject, Module, Post, Req, Res, UseGuards, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AppContext } from '../app-context';
import { AppError } from '../apps/application.service';
import { SCOPE_NAMES, type Scope } from '../apps/catalog';
import { TokenBucketLimiter } from '../apps/rate-limit';
import { ApiError, ApiExceptionFilter, RateLimiter, requestIdMiddleware, securityHeadersMiddleware } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { AppTokenGuard, APP_LIMITER, PUBLIC_OPTIONS, RequireScope, Route, type PublicOptions, type PublicRequest } from './guard';
import { buildOpenApi } from './openapi';
import { RingPublicController } from './ring.controller';
import { RtcPublicController } from './rtc.controller';
import { RtcTicketPublicController } from './rtc-ticket.controller';
import { V1BillingController } from './v1-billing.controller';
import { V1ComplianceController } from './v1-compliance.controller';
import { V1Controller } from './v1.controller';
import { V1AiController } from './v1-ai.controller'; // Phase 10
import { V1IvrController } from './v1-ivr.controller'; // Phase 10

export { AppTokenGuard, RequireScope };
export type { PublicRequest };

/**
 * Public application API (/v1, blueprint §19) on 127.0.0.1:3000, published by Nginx on the API
 * hostname. Separate from the owner admin API: different port, authentication and module; it
 * never exposes infrastructure operations.
 */
export const PUBLIC_PREFIX = 'v1';

const TokenRequest = z.object({
  grant_type: z.literal('client_credentials'),
  client_id: z.string().max(100).optional(),
  client_secret: z.string().max(200).optional(),
  scope: z.string().max(500).optional(),
});

@Controller()
export class PublicController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get('health')
  @Route('health')
  health() {
    return { status: 'ok' };
  }

  /**
   * OAuth 2.0 client credentials (RFC 6749 §4.4). Credentials in HTTP Basic or in the body;
   * JSON or form-encoded. Errors use the OAuth error format.
   */
  @Post('auth/token')
  @Route('token')
  async token(@Req() req: PublicRequest, @Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const oauthError = (status: number, error: string, description: string) => res.status(status).json({ error, error_description: description });
    const parsed = TokenRequest.safeParse(req.body ?? {});
    if (!parsed.success) return oauthError(400, 'unsupported_grant_type', 'grant_type must be client_credentials');
    let clientId = parsed.data.client_id;
    let clientSecret = parsed.data.client_secret;
    const basic = /^Basic ([A-Za-z0-9+/=]{1,400})$/.exec(req.get('authorization') ?? '');
    if (basic) {
      const decoded = Buffer.from(basic[1]!, 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i > 0) {
        try {
          clientId = decodeURIComponent(decoded.slice(0, i));
          clientSecret = decodeURIComponent(decoded.slice(i + 1));
        } catch {
          return oauthError(401, 'invalid_client', 'client authentication required');
        }
      }
    }
    if (!clientId || !clientSecret) return oauthError(401, 'invalid_client', 'client authentication required');
    let scopes: Scope[] | null = null;
    if (parsed.data.scope) {
      const requested = parsed.data.scope.split(/\s+/).filter(Boolean);
      if (!requested.every((s) => (SCOPE_NAMES as readonly string[]).includes(s))) return oauthError(400, 'invalid_scope', 'unknown scope requested');
      scopes = requested as Scope[];
    }
    try {
      const t = await this.ctx.apps.issueToken(clientId, clientSecret, scopes, { ip: req.ip ?? null, requestId: req.requestId ?? null });
      return res.status(200).json({ access_token: t.accessToken, token_type: t.tokenType, expires_in: t.expiresIn, scope: t.scope });
    } catch (err) {
      if (err instanceof AppError) {
        if (err.code === 'app_disabled') return oauthError(400, 'unauthorized_client', 'application is disabled');
        if (err.code === 'invalid_scope') return oauthError(400, 'invalid_scope', err.message);
        return oauthError(401, 'invalid_client', 'invalid client credentials');
      }
      throw err;
    }
  }

  /** Who am I: the application, its scopes and mapping (lets integrators verify their setup). */
  @Get('me')
  @UseGuards(AppTokenGuard)
  @Route('me')
  async me(@Req() req: PublicRequest) {
    const { app, scopes } = req.application!;
    const p = await this.ctx.policies.get(app._id);
    return {
      application: { id: app._id, name: app.name, kind: app.kind, status: app.status, mapping: app.mapping },
      scopes,
      limits: {
        maxVoiceAccounts: p.maxVoiceAccounts,
        maxConcurrentCalls: p.maxConcurrentCalls,
        callsPerMinute: p.callsPerMinute,
        requestsPerMinute: p.requestsPerMinute,
        allowOutbound: p.allowOutbound,
        allowedPrefixes: p.allowedPrefixes,
        ring: p.ring,
      },
    };
  }

  /** The OpenAPI 3.1 document of this API, generated from the same schemas the handlers parse with. */
  @Get('openapi.json')
  @Route('openapi')
  openapi(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return buildOpenApi();
  }

  /** The application's own webhook endpoints (read-only here; managed by the owner). */
  @Get('webhooks')
  @UseGuards(AppTokenGuard)
  @Route('listWebhooks')
  async webhooks(@Req() req: PublicRequest) {
    const rows = await this.ctx.webhooks.list(req.application!.app._id);
    return { webhooks: rows.map((w) => ({ id: w._id, url: w.url, events: w.events, enabled: w.enabled })) };
  }
}

@Module({})
class PublicModule {
  static forContext(ctx: AppContext, options: PublicOptions): DynamicModule {
    return {
      module: PublicModule,
      controllers: [PublicController, V1Controller, V1IvrController, V1AiController, RtcPublicController, RtcTicketPublicController, RingPublicController, V1BillingController, V1ComplianceController],
      providers: [
        { provide: APP_CONTEXT, useValue: ctx },
        { provide: APP_LIMITER, useValue: new TokenBucketLimiter(() => ctx.now().getTime()) },
        { provide: PUBLIC_OPTIONS, useValue: options },
        AppTokenGuard,
      ],
    };
  }
}

function errorHandler(filter: ApiExceptionFilter) {
  return (err: unknown, req: Request, res: Response, next: NextFunction) => {
    filter.catch(err, { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res, getNext: () => next }) } as never);
  };
}

export async function createPublicApp(
  ctx: AppContext,
  opts: { tokenRatePerMinute?: number; generalRatePerMinute?: number; logger?: false | ('error' | 'warn' | 'log')[]; appRateOverride?: number } = {},
): Promise<INestApplication> {
  const server = express();
  server.disable('x-powered-by');
  server.set('trust proxy', 'loopback');
  const filter = new ApiExceptionFilter();
  server.use(requestIdMiddleware as express.RequestHandler);
  server.use(securityHeadersMiddleware);
  server.use(`/${PUBLIC_PREFIX}`, new RateLimiter(opts.generalRatePerMinute ?? 1200, 60_000).middleware('v1'));
  server.use(`/${PUBLIC_PREFIX}/auth/token`, new RateLimiter(opts.tokenRatePerMinute ?? 30, 60_000).middleware('token'));
  server.use([`/${PUBLIC_PREFIX}/ivr`, `/${PUBLIC_PREFIX}/ai`], express.json({ limit: '256kb', strict: true, type: 'application/json' })); // Phase 10
  server.use(express.json({ limit: '64kb', strict: true, type: 'application/json' }));
  server.use(`/${PUBLIC_PREFIX}/auth/token`, express.urlencoded({ extended: false, limit: '4kb', type: 'application/x-www-form-urlencoded' }));
  server.use(errorHandler(filter));

  const app = await NestFactory.create<NestExpressApplication>(PublicModule.forContext(ctx, { appRateOverride: opts.appRateOverride }), new ExpressAdapter(server), {
    bodyParser: false,
    logger: opts.logger ?? ['error', 'warn'],
  });
  app.setGlobalPrefix(PUBLIC_PREFIX);
  app.useGlobalFilters(filter);
  await app.init();
  server.use((_req: Request, _res: Response, next: NextFunction) => next(new ApiError(404, 'not_found', 'not found')));
  server.use(errorHandler(filter));
  return app;
}

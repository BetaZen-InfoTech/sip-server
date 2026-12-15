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
import { V1MetaController } from './v1-meta.controller'; // Phase 11 (A)
import { MetaWebhookController } from './meta-webhook.controller'; // Phase 11 (A)
import { V1BizenlyController } from './v1-bizenly.controller'; // Phase 11 (B)
import { V1CallControlController, V1RecordingAudioController } from './v1-call-control.controller'; // 0.9.0
import { V1BzIntCoreController } from './v1-bzint-core.controller'; // 0.9.0 Bizenly integration
import { V1BzIntDidsController } from './v1-bzint-dids.controller'; // 0.9.0 Bizenly integration
import { V1BzIntResourcesController } from './v1-bzint-resources.controller'; // 0.9.0 Bizenly integration
import { BindingError } from '../apps/binding'; // Phase 11
import { ApiRequestLog } from './api-log'; // D13
import { DEFAULT_GENERAL_RATE_PER_MINUTE, DEFAULT_TOKEN_RATE_PER_MINUTE } from './rate-defaults'; // 0.9.0 docs read the same values
import { createDocsPortal } from '../bizenly/docs/portal'; // 0.9.0 Bizenly documentation portal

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
  // Phase 11: token binding (validated in the handler so a bad value answers invalid_target, not unsupported_grant_type)
  tenant_id: z.string().max(100).optional(),
  workstation_id: z.string().max(200).optional(),
  agency_id: z.string().max(200).optional(),
  voice_account_id: z.string().max(100).optional(),
  storefront_host: z.string().max(300).optional(),
});
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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
    // Phase 11: optional binding of the token to a tenant, workstation, agency, voice account or storefront.
    const b = parsed.data;
    const bad = (v: string | undefined, ok: (s: string) => boolean) => v !== undefined && !ok(v);
    if (bad(b.tenant_id, (s) => UUID_RE.test(s)) || bad(b.voice_account_id, (s) => UUID_RE.test(s)) || bad(b.workstation_id, (s) => REF_RE.test(s)) || bad(b.agency_id, (s) => REF_RE.test(s)) || bad(b.storefront_host, (s) => HOST_RE.test(s.trim().toLowerCase()))) {
      return oauthError(400, 'invalid_target', 'tenant_id and voice_account_id must be UUIDs, workstation_id and agency_id plain identifiers, storefront_host a hostname');
    }
    const wanted = { tenantId: b.tenant_id, workstationId: b.workstation_id, agencyId: b.agency_id, voiceAccountId: b.voice_account_id, storefrontHost: b.storefront_host?.trim().toLowerCase() };
    const meta = { ip: req.ip ?? null, requestId: req.requestId ?? null };
    try {
      const t = await this.ctx.apps.issueToken(clientId, clientSecret, scopes, meta, {
        bind: async (app) => {
          try {
            return await this.ctx.binding.resolveForToken(app, wanted);
          } catch (err) {
            if (err instanceof BindingError) {
              await this.ctx.audit
                .append({ actorType: 'application', actorId: app._id, action: 'api.token_denied', result: 'denied', ip: meta.ip, requestId: meta.requestId, targetType: 'application', targetId: app._id, details: { reason: err.code } })
                .catch(() => undefined);
            }
            throw err;
          }
        },
      });
      return res.status(200).json({
        access_token: t.accessToken,
        token_type: t.tokenType,
        expires_in: t.expiresIn,
        scope: t.scope,
        binding: t.binding ? { agencyId: t.binding.agencyId, workstationId: t.binding.workstationId, tenantId: t.binding.tenantId, voiceAccountId: t.binding.voiceAccountId } : null,
      });
    } catch (err) {
      if (err instanceof BindingError) return oauthError(400, 'invalid_target', err.message);
      if (err instanceof AppError) {
        if (err.code === 'app_disabled') return oauthError(400, 'unauthorized_client', 'application is disabled');
        if (err.code === 'invalid_scope') return oauthError(400, 'invalid_scope', err.message);
        if (err.code === 'ip_not_allowed') return oauthError(403, 'ip_not_allowed', err.message); // D13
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
    const { app, scopes, binding } = req.application!;
    const p = await this.ctx.policies.get(app._id);
    return {
      application: { id: app._id, name: app.name, kind: app.kind, status: app.status, mapping: binding ? null : app.mapping }, // a bound token never sees the other agencies, workstations or storefronts
      scopes,
      // Phase 11
      binding: binding ? { agencyId: binding.agencyId, workstationId: binding.workstationId, tenantId: binding.tenantId, voiceAccountId: binding.voiceAccountId } : null,
      profile: app.kind === 'bizenly' ? { requireBinding: (await this.ctx.profiles.bizenly(app._id)).requireBinding } : null,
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
      controllers: [PublicController, V1Controller, V1IvrController, V1AiController, RtcPublicController, RtcTicketPublicController, RingPublicController, V1BillingController, V1ComplianceController, V1MetaController, MetaWebhookController, V1BizenlyController, V1CallControlController, V1RecordingAudioController, V1BzIntCoreController, V1BzIntDidsController, V1BzIntResourcesController],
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
  server.use('/docs/bizenly', createDocsPortal(ctx)); // 0.9.0: public docs portal, outside the v1 prefix (own CSP with nonce)
  const apiLog = new ApiRequestLog(ctx.store); // D13: one metadata row per authenticated request, written in batches
  apiLog.start();
  server.use(`/${PUBLIC_PREFIX}`, apiLog.middleware());
  server.use(`/${PUBLIC_PREFIX}`, new RateLimiter(opts.generalRatePerMinute ?? DEFAULT_GENERAL_RATE_PER_MINUTE, 60_000).middleware('v1'));
  server.use(`/${PUBLIC_PREFIX}/auth/token`, new RateLimiter(opts.tokenRatePerMinute ?? DEFAULT_TOKEN_RATE_PER_MINUTE, 60_000).middleware('token'));
  server.use(`/${PUBLIC_PREFIX}/ivr/prompts`, express.raw({ type: ['audio/wav', 'audio/x-wav', 'audio/wave'], limit: '6mb' })); // prompt audio upload (raw WAV)
  server.use([`/${PUBLIC_PREFIX}/ivr`, `/${PUBLIC_PREFIX}/ai`], express.json({ limit: '256kb', strict: true, type: 'application/json' })); // Phase 10
  server.use(`/${PUBLIC_PREFIX}/integrations/meta/webhook`, express.raw({ type: () => true, limit: '1mb' })); // Phase 11: raw bytes for X-Hub-Signature-256
  server.use(`/${PUBLIC_PREFIX}/integrations/meta/webhook-relay`, express.json({ limit: '768kb', strict: true, type: 'application/json' })); // Phase 11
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
  const close = app.close.bind(app);
  app.close = async () => {
    await apiLog.stop();
    return close();
  };
  return app;
}

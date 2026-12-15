import { type DynamicModule, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AppContext } from '../app-context';
import { AdminController, HealthController } from './admin.controller';
import { ApplicationsController } from './applications.controller';
import { AppSecurityController } from './app-security.controller'; // D13
import { BizenlyAdminController } from './bizenly-admin.controller'; // 0.9.0 D16
import { BizenlyAdminDidsController } from './bizenly-admin-dids.controller';
import { BizenlyAdminOpsController } from './bizenly-admin-ops.controller';
import { CallsController, CdrController, RecordingsController } from './calls.controller';
import { AlertsController } from './alerts.controller';
import { BillingController } from './billing.controller';
import { BackupsController } from './backups.controller';
import { ComplianceController } from './compliance.controller';
import { RecoveryController } from './recovery.controller';
import { UpdatesController } from './updates.controller';
import { AiHardeningController } from './ai-hardening.controller';
import { EmailController } from './email.controller';
import { MonitoringController } from './monitoring.controller';
import { AuthController } from './auth.controller';
import { DomainsController } from './domains.controller';
import { EventsController } from './events.controller';
import { OperationsController } from './operations.controller';
import { RingAdminController } from './ring.controller';
import { RtcAdminController, PushAdminController } from './rtc.controller';
import { RtcHardeningController } from './rtc-hardening.controller';
import { SecurityController } from './security.controller';
import { SipController } from './sip.controller';
import { DidRoutingController, SipChannelsController } from './did-routing.controller'; // WP2
import { TenancyController } from './tenancy.controller';
import { AiController, AppAiPolicyController, CallAiController } from './ai.controller'; // Phase 10
import { DidRoutesController, IvrController, VoicePromptsController } from './ivr.controller'; // Phase 10
import { MetaController } from './meta.controller'; // Phase 11
import { AppProfilesController } from './app-profiles.controller'; // Phase 11
import { SetupController } from './setup.controller'; // Phase 15
import { ServerController } from './server.controller'; // Phase 15
import { SshController } from './ssh.controller'; // Phase 15
import { EmailOtpController, SecurityAlertsController, WebAuthnController } from './security-p15.controller'; // Phase 15
import { ConfigCenterController } from './config-center.controller'; // Phase 15
import { DiagnosticsController } from './diagnostics.controller'; // Phase 15
import { SupervisionController } from './supervision.controller'; // Phase 15
import { NETWORK_CONTROLLERS } from './network-controllers'; // Phase 5
import { AdminContractInterceptor } from './admin-idempotency'; // API-03
import { AdminOpenApiController } from './admin-openapi'; // API-02
import { APP_INTERCEPTOR } from '@nestjs/core'; // API-03
import {
  ApiError,
  ApiExceptionFilter,
  RateLimiter,
  jsonOnlyMiddleware,
  requestIdMiddleware,
  securityHeadersMiddleware,
  type AppRequest,
} from './http-support';
import { OwnerSessionGuard } from './owner-session.guard';
import { APP_CONTEXT } from './tokens';

export const ADMIN_PREFIX = 'admin/v1';
/** Phase 10: the one route that takes a non-JSON body. Still CSRF-safe: audio/wav is not CORS-safelisted and the guard checks X-CSRF-Token. */
const PROMPT_AUDIO_PATH = /^\/admin\/v1\/voice-prompts\/[0-9a-f-]{36}\/audio$/i;

@Module({})
class AdminModule {
  static forContext(ctx: AppContext): DynamicModule {
    return {
      module: AdminModule,
      controllers: [HealthController, AuthController, AdminController, DomainsController, OperationsController, ApplicationsController, AppSecurityController, BizenlyAdminController, BizenlyAdminDidsController, BizenlyAdminOpsController, SipController, DidRoutingController, SipChannelsController, CallsController, RecordingsController, CdrController, TenancyController, EventsController, IvrController, VoicePromptsController, DidRoutesController, AiController, CallAiController, AppAiPolicyController, RtcAdminController, PushAdminController, RingAdminController, MonitoringController, AlertsController, EmailController, BillingController, BackupsController, ComplianceController, RecoveryController, UpdatesController, MetaController, AppProfilesController, AiHardeningController, RtcHardeningController, SecurityController,
        // Phase 15
        SetupController, ServerController, SshController, EmailOtpController, WebAuthnController, SecurityAlertsController, ConfigCenterController, DiagnosticsController, SupervisionController,
        // Phase 5
        ...NETWORK_CONTROLLERS,
        // API-02
        AdminOpenApiController],
      providers: [{ provide: APP_CONTEXT, useValue: ctx }, OwnerSessionGuard, { provide: APP_INTERCEPTOR, useClass: AdminContractInterceptor }],
    };
  }
}

export interface AdminAppOptions {
  /** Per-IP budget for unauthenticated auth endpoints (requests per minute). */
  authRatePerMinute?: number;
  /** Per-IP budget for everything else (requests per minute). */
  generalRatePerMinute?: number;
  logger?: false | ('error' | 'warn' | 'log')[];
}

/** Express-level errors (before Nest routing) use the same envelope as the exception filter. */
function expressErrorHandler(filter: ApiExceptionFilter) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    filter.catch(err, {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res, getNext: () => _next }),
    } as never);
  };
}

/** Builds the owner admin API (/admin/v1). Used by main.ts and by the HTTP tests. */
export async function createAdminApp(ctx: AppContext, opts: AdminAppOptions = {}): Promise<INestApplication> {
  const server = express();
  server.disable('x-powered-by');
  // Only Nginx on loopback is trusted to set X-Forwarded-For.
  server.set('trust proxy', 'loopback');
  const filter = new ApiExceptionFilter();
  const authLimiter = new RateLimiter(opts.authRatePerMinute ?? 30, 60_000);
  const generalLimiter = new RateLimiter(opts.generalRatePerMinute ?? 600, 60_000);

  server.use(requestIdMiddleware as express.RequestHandler);
  server.use(securityHeadersMiddleware);
  server.use(`/${ADMIN_PREFIX}`, generalLimiter.middleware('all'));
  for (const p of ['auth/login', 'auth/possession', 'auth/second-factor', 'auth/resend', 'enrollment/begin', 'enrollment/complete', 'auth/step-up/start', 'auth/webauthn/options']) {
    server.use(`/${ADMIN_PREFIX}/${p}`, authLimiter.middleware('auth'));
  }
  // Phase 10: larger JSON for flow graphs and agent configs, raw WAV for prompt audio (both before the global 32 kb parser).
  server.use([`/${ADMIN_PREFIX}/ivr`, `/${ADMIN_PREFIX}/ai`], express.json({ limit: '256kb', strict: true, type: 'application/json' }));
  // Phase 5: hardware inventory, RouterOS generation and plan import (JSON up to 512 KB; the nginx location allows the same).
  server.use([`/${ADMIN_PREFIX}/hardware`, `/${ADMIN_PREFIX}/mikrotik`, `/${ADMIN_PREFIX}/artifacts`, `/${ADMIN_PREFIX}/sip/dids/import`], express.json({ limit: '512kb', strict: true, type: 'application/json' }));
  server.use(`/${ADMIN_PREFIX}/voice-prompts`, express.raw({ type: ['audio/wav', 'audio/x-wav', 'audio/wave'], limit: '6mb' }));
  server.use((req, res, next) => (req.method === 'PUT' && PROMPT_AUDIO_PATH.test(req.path) ? next() : jsonOnlyMiddleware(req, res, next)));
  server.use(express.json({ limit: '32kb', strict: true, type: 'application/json' }));
  server.use(cookieParser());
  server.use(expressErrorHandler(filter));

  const app = await NestFactory.create<NestExpressApplication>(AdminModule.forContext(ctx), new ExpressAdapter(server), {
    bodyParser: false,
    logger: opts.logger ?? ['error', 'warn'],
  });
  app.setGlobalPrefix(ADMIN_PREFIX);
  app.useGlobalFilters(filter);
  app.enableShutdownHooks();
  await app.init();
  // Anything Nest did not route: JSON 404 instead of Express' HTML page.
  server.use((req: AppRequest, res: Response, next: NextFunction) => next(new ApiError(404, 'not_found', 'not found')));
  server.use(expressErrorHandler(filter));
  return app;
}

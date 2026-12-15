import { ApiError } from '../http/http-support';
import type { ApplicationService } from '../apps/application.service';
import type { BindingService } from '../apps/binding';
import type { EventBus } from '../apps/contracts';
import type { PolicyService } from '../apps/policy.service';
import type { AppProfileService } from '../apps/profiles.service';
import type { TenancyService } from '../apps/tenancy.service';
import type { UsageService } from '../apps/usage.service';
import type { WebhookService } from '../apps/webhook.service';
import type { Store } from '../database/mongo';
import type { MetaConnectionService } from '../integrations/meta/connection.service';
import type { AuditLog } from '../security/audit-log';
import type { CallRuntime } from '../telephony/call-runtime';
import type { SipService } from '../telephony/sip.service';
import type { DidRoutesService } from '../voice/did-routes.service';
import type { BizenlyAccess } from './access';
import type { IntegrationEmitter } from './emitter';
import type { BizenlyServices, EntitlementsPort, OperationsPort } from './ports';

/**
 * The ONE dependency object every Bizenly integration service receives (`new XService(deps)`). Built once in
 * createAppContext (after tenancy, binding, voice and meta exist) by createBizenlyIntegration().
 * Services must not reach into AppContext; anything missing here is added here (additively).
 */
export interface BizenlyCoreDeps {
  store: Store;
  audit: AuditLog;
  /** Event bus (outbox). Prefer `emitter` for resource changes; the bus directly only for events without a change row. */
  bus: EventBus;
  tenancy: TenancyService;
  sip: SipService;
  apps: ApplicationService;
  policies: PolicyService;
  profiles: AppProfileService;
  binding: BindingService;
  didRoutes: DidRoutesService;
  webhooks: WebhookService;
  usage: UsageService;
  metaConnections: MetaConnectionService;
  /** The call runtime (live calls, hangup, mode). */
  runtime: () => CallRuntime;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export interface BizenlyDeps extends BizenlyCoreDeps {
  access: BizenlyAccess;
  emitter: IntegrationEmitter;
  entitlements: EntitlementsPort;
  operations: OperationsPort;
  /** Lazy access to the other services (cross-service calls at request time only, never in a constructor). */
  services: () => BizenlyServices;
}

/** What a not-yet-built service method answers (501). Never a fake success. */
export function notImplemented(what: string): never {
  throw new ApiError(501, 'not_implemented', `${what} is not available in this build yet`);
}

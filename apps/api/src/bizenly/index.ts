import { BizenlyAccess } from './access';
import { Capacity, CapacityGateImpl } from './capacity.service';
import type { BizenlyCoreDeps, BizenlyDeps } from './deps';
import { DidHealthChecks } from './did-health.service';
import { DidInventory } from './did-inventory.service';
import { DidLifecycle } from './did-lifecycle.service';
import { DidRelease } from './did-release.service';
import { BizenlyDocs } from './docs/docs.service';
import { IntegrationEmitter } from './emitter';
import { EntitlementsService } from './entitlements.service';
import { Integration } from './integration.service';
import { OperationsService } from './operations.service';
import type { BizenlyServices } from './ports';
import { Resources } from './resources.service';
import { Sync } from './sync.service';
import { WorkstationsService } from './workstations.service';

/** 0.9.0 Bizenly deep integration (design.md): every service of the namespace, typed by its port. AppContext `bz`. */
export interface BizenlyIntegration extends BizenlyServices {
  deps: BizenlyDeps;
  access: BizenlyAccess;
  emitter: IntegrationEmitter;
}

/** Builds the integration. Construction has no side effects (no timers, no database writes). */
export function createBizenlyIntegration(core: BizenlyCoreDeps): BizenlyIntegration {
  const access = new BizenlyAccess({ store: core.store, audit: core.audit, now: core.now });
  const emitter = new IntegrationEmitter({ store: core.store, bus: core.bus, now: core.now });
  const entitlements = new EntitlementsService({ store: core.store, audit: core.audit, emitter, now: core.now });
  const operations = new OperationsService({ store: core.store, now: core.now });
  let built: BizenlyIntegration | null = null;
  const services = (): BizenlyServices => {
    if (!built) throw new Error('Bizenly services used before construction finished');
    return built;
  };
  const deps: BizenlyDeps = { ...core, access, emitter, entitlements, operations, services };
  built = {
    deps,
    access,
    entitlements,
    emitter,
    operations,
    workstations: new WorkstationsService(deps),
    didInventory: new DidInventory(deps),
    didLifecycle: new DidLifecycle(deps),
    didRelease: new DidRelease(deps),
    didHealth: new DidHealthChecks(deps),
    capacity: new Capacity(deps),
    capacityGate: new CapacityGateImpl(deps),
    resources: new Resources(deps),
    sync: new Sync(deps),
    integration: new Integration(deps),
    docs: new BizenlyDocs(deps),
  };
  return built;
}

export type { BizenlyCoreDeps, BizenlyDeps } from './deps';
export type { Actor, BizenlyServices, BzScope } from './ports';

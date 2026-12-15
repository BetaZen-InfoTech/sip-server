import {
  HEALTH_INVALID_MIN_DISTINCT_CALLS,
  HEALTH_INVALID_MIN_FAILURES,
  HEALTH_INVALID_MIN_SPREAD_MS,
  type FailureClass,
  type HealthState,
  type OperationalStatus,
  type ProviderStatus,
} from './model';

/**
 * D10 DID health classification: a PURE function over collected evidence (no I/O, no clock). The service gathers the
 * evidence (did-health.service.ts), this file decides. Rules, in order:
 *   1. hard invalid: owner/provider status suspended|invalid|disconnected; workstation entitlement expired; a hard
 *      configuration mismatch (trunk missing/disabled while the DID is enabled, mapping mismatch, unauthorised caller id)
 *   2. trunk live state `down`  -> operational `unreachable`, health `degraded` (never `invalid`), call failures are ignored
 *   3. provider-rejection failures SINCE the last successful call, trunk not down:
 *        >= 5 failures on >= 3 distinct calls spread over >= 15 minutes -> `invalid`
 *        >= 3 failures                                                   -> `degraded`
 *        fewer (one failed call included)                                -> no change
 *   4. otherwise `ok` (this is also the recovery: a successful call or a passing verify removes the evidence).
 */

/** Q.850 / SIP-mapped hangup causes that mean the operator refused or could not route the number. */
export const PROVIDER_REJECTION_CAUSES: readonly number[] = [1, 3, 21, 28, 34, 38, 41, 42];
/** Causes that point at a wrong/unassigned number rather than at the network. */
const INVALID_ASSIGNMENT_CAUSES: readonly number[] = [1, 3, 28];
/** Evidence window of call outcomes. */
export const HEALTH_WINDOW_MS = 24 * 3600_000;
export const HEALTH_DEGRADED_MIN_FAILURES = 3;

export type TrunkLive = 'up' | 'down' | 'unknown';
export type ConfigMismatch = 'configuration_mismatch' | 'workstation_mapping_mismatch' | 'unauthorised_caller_id';

export interface CallFailure {
  /** The call session id (a call counts once). */
  callId: string;
  at: Date;
  cause: number | null;
}

export interface HealthEvidence {
  now: Date;
  enabled: boolean;
  providerStatus: ProviderStatus;
  /** The trunk of the DID: does it exist / is it enabled / what does the live state say. */
  trunk: { exists: boolean; enabled: boolean; live: TrunkLive };
  /** Entitlement of the owning workstation ended (suspended, archived, decommissioning, decommissioned). */
  entitlementExpired: boolean;
  configMismatch: { kind: ConfigMismatch; detail: string } | null;
  /** Provider-rejection failures inside the window (unsorted); the function drops those before the last success. */
  failures: CallFailure[];
  lastSuccessAt: Date | null;
  /** When the DID is released/quarantined it takes no calls: health is not judged on traffic. */
  takesCalls: boolean;
}

export interface HealthVerdict {
  state: HealthState;
  failureClass: FailureClass | null;
  failureReason: string | null;
  operational: OperationalStatus;
  checks: { name: string; ok: boolean; detail: string }[];
}

const REASON_MAX = 300;
const clip = (s: string) => (s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1)}…` : s);

/** The failure class that best explains a set of provider-rejection causes (most frequent group wins). */
export function classifyCauses(causes: (number | null)[]): FailureClass {
  let invalid = 0;
  let rejected = 0;
  let routing = 0;
  for (const c of causes) {
    if (c !== null && INVALID_ASSIGNMENT_CAUSES.includes(c)) invalid++;
    else if (c === 21) rejected++;
    else routing++;
  }
  if (invalid >= rejected && invalid >= routing && invalid > 0) return 'invalid_provider_assignment';
  if (rejected >= routing && rejected > 0) return 'provider_rejection';
  return 'repeated_routing_failures';
}

export function classifyHealth(e: HealthEvidence): HealthVerdict {
  const checks: HealthVerdict['checks'] = [];
  const providerOk = e.providerStatus === 'active' || e.providerStatus === 'pending_activation' || e.providerStatus === 'unknown';
  checks.push({
    name: 'provider_status',
    ok: providerOk,
    detail: providerOk ? `operator status is ${e.providerStatus}` : `operator status is ${e.providerStatus}`,
  });
  const trunkConfigOk = !e.enabled || (e.trunk.exists && e.trunk.enabled);
  checks.push({
    name: 'route_configuration',
    ok: trunkConfigOk,
    detail: !e.enabled ? 'the number is disabled' : trunkConfigOk ? 'the number is routed to an enabled operator connection' : 'the operator connection of the number is missing or disabled',
  });
  checks.push({
    name: 'operator_connection',
    ok: e.trunk.live !== 'down',
    detail: e.trunk.live === 'up' ? 'the operator connection answers' : e.trunk.live === 'down' ? 'the operator connection is unreachable' : 'the live state of the operator connection is not known',
  });
  checks.push({
    name: 'entitlement',
    ok: !e.entitlementExpired,
    detail: e.entitlementExpired ? 'the workstation of this number is no longer active' : 'the workstation is active',
  });
  checks.push({
    name: 'mapping_and_caller_id',
    ok: e.configMismatch === null,
    detail: e.configMismatch ? e.configMismatch.detail : 'the number is mapped to its workstation and presented only by authorised accounts',
  });

  const operationalBase = (): OperationalStatus => {
    if (!e.takesCalls || !e.enabled) return 'maintenance';
    if (e.trunk.live === 'down') return 'unreachable';
    if (e.trunk.live === 'unknown' && e.lastSuccessAt === null) return 'unknown';
    return 'ready';
  };

  // 1. hard invalid
  if (e.providerStatus === 'suspended') return hard('operator_suspension', 'The operator has suspended this number.');
  if (e.providerStatus === 'invalid') return hard('invalid_provider_assignment', 'The operator reports this number as invalid.');
  if (e.providerStatus === 'disconnected') return hard('invalid_provider_assignment', 'This number is disconnected at the operator.');
  if (e.entitlementExpired) return hard('expired_entitlement', 'The workstation this number belongs to is no longer active.');
  if (e.configMismatch) return hard(e.configMismatch.kind, e.configMismatch.detail);
  if (!trunkConfigOk) return hard('configuration_mismatch', 'The number is enabled but its operator connection is missing or disabled.');

  // 2. trunk down: degraded, never invalid
  if (e.trunk.live === 'down') {
    return { state: 'degraded', failureClass: 'trunk_failure', failureReason: 'The operator connection of this number is currently unreachable.', operational: 'unreachable', checks };
  }

  // 3. call evidence, only failures after the last success and only while the number takes calls
  if (e.takesCalls && e.enabled) {
    const since = e.lastSuccessAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const failures = e.failures.filter((f) => f.at.getTime() > since && f.at.getTime() >= e.now.getTime() - HEALTH_WINDOW_MS).sort((a, b) => a.at.getTime() - b.at.getTime());
    const distinct = new Set(failures.map((f) => f.callId)).size;
    const spread = failures.length > 1 ? failures[failures.length - 1]!.at.getTime() - failures[0]!.at.getTime() : 0;
    checks.push({ name: 'recent_calls', ok: failures.length < HEALTH_DEGRADED_MIN_FAILURES, detail: `${failures.length} operator-rejected call(s) since the last successful call` });
    if (failures.length >= HEALTH_INVALID_MIN_FAILURES && distinct >= HEALTH_INVALID_MIN_DISTINCT_CALLS && spread >= HEALTH_INVALID_MIN_SPREAD_MS) {
      const cls = classifyCauses(failures.map((f) => f.cause));
      return {
        state: 'invalid',
        failureClass: cls,
        failureReason: clip(`${failures.length} calls were rejected by the operator over ${Math.round(spread / 60_000)} minutes with no successful call.`),
        operational: 'degraded',
        checks,
      };
    }
    if (failures.length >= HEALTH_DEGRADED_MIN_FAILURES) {
      const cls = classifyCauses(failures.map((f) => f.cause));
      return { state: 'degraded', failureClass: cls, failureReason: clip(`${failures.length} calls were rejected by the operator and none succeeded since.`), operational: 'degraded', checks };
    }
  }

  return { state: 'ok', failureClass: null, failureReason: null, operational: operationalBase(), checks };

  function hard(cls: FailureClass, reason: string): HealthVerdict {
    return { state: 'invalid', failureClass: cls, failureReason: clip(reason), operational: e.trunk.live === 'down' ? 'unreachable' : 'degraded', checks };
  }
}

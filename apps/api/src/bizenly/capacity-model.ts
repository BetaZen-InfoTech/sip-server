import type { BzChannelAllocationView } from '../public-api/bizenly-int-contract';
import type { ChannelAllocationDoc, ChannelReservationKind } from './model';

/**
 * D7 channel arithmetic shared by the allocation service and the live gate (pure functions).
 *   - `dedicated` mode: `channels` are reserved for the workstation and counted in the application's `channels_committed`.
 *   - `shared` mode: nothing is reserved; every call is drawn from the application's shared remainder.
 *   - In both modes the workstation may hold at most `channels + burst` calls; whatever it holds above its committed
 *     channels comes from the shared remainder `channels_total - channels_committed`, which all workstations of the
 *     application share.
 * Trunk, application and global limits still apply on top (the runtime and the dialplan enforce them).
 */

/** Channels of the allocation that are counted in `channels_committed`. */
export function committedOf(a: Pick<ChannelAllocationDoc, 'mode' | 'channels'>): number {
  return a.mode === 'dedicated' ? a.channels : 0;
}

/** The most calls the workstation may hold at once. */
export function capOf(a: Pick<ChannelAllocationDoc, 'channels' | 'burst'>): number {
  return a.channels + (a.burst ?? 0);
}

/** Calls of the workstation that use the application's shared remainder. */
export function poolUseOf(a: Pick<ChannelAllocationDoc, 'mode' | 'channels' | 'in_use'>): number {
  return Math.max(0, (a.in_use ?? 0) - committedOf(a));
}

export interface CounterFields {
  in_use: number;
  in_use_inbound: number;
  in_use_outbound: number;
  ai_in_use: number;
  translation_in_use: number;
}

/** The counters an allocation must hold for the given reservation counts (by kind and direction). */
export function allocationCounters(rows: readonly { kind: ChannelReservationKind; direction: string | null; n: number }[]): CounterFields {
  const c: CounterFields = { in_use: 0, in_use_inbound: 0, in_use_outbound: 0, ai_in_use: 0, translation_in_use: 0 };
  for (const r of rows) {
    if (r.kind === 'ai') c.ai_in_use += r.n;
    else if (r.kind === 'translation') c.translation_in_use += r.n;
    else if (r.direction === 'inbound') c.in_use_inbound += r.n;
    else if (r.direction === 'outbound') c.in_use_outbound += r.n;
  }
  c.in_use = c.in_use_inbound + c.in_use_outbound;
  return c;
}

/** The app-facing view of one allocation (no trunk identity, nothing of other workstations). */
export function allocationView(a: ChannelAllocationDoc): BzChannelAllocationView {
  return {
    workstationId: a.workstation_id ?? null,
    tenantId: a.tenant_id,
    agencyId: a.agency_id ?? null,
    mode: a.mode,
    channels: a.channels,
    burst: a.burst ?? 0,
    inboundMax: a.inbound_max ?? null,
    outboundMax: a.outbound_max ?? null,
    cps: a.cps ?? null,
    maxCallDurationSec: a.max_call_duration_sec ?? null,
    dailyMinutes: a.daily_minutes ?? null,
    monthlyMinutes: a.monthly_minutes ?? null,
    aiSessions: a.ai_sessions ?? null,
    translationSessions: a.translation_sessions ?? null,
    conferenceLegs: a.conference_legs ?? null,
    aiBudgetMinor: a.ai_budget_minor ?? null,
    inUse: a.in_use ?? 0,
    inUseInbound: a.in_use_inbound ?? 0,
    inUseOutbound: a.in_use_outbound ?? 0,
    aiInUse: a.ai_in_use ?? 0,
    translationInUse: a.translation_in_use ?? 0,
    version: a.version,
    updatedAt: a.updated_at.toISOString(),
  };
}

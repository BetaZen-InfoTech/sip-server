import type { Store } from '../database/mongo';
import type { PolicyService } from '../apps/policy.service';
import type { CallRuntime } from './call-runtime';
import type { TrunkDoc } from './sip.service';

/**
 * Channel pools (DB-05, ADR-98). A "channel" is one live call leg that counts against a limit. There is no stored pool: the
 * limits are the trunk's `max_channels`, the trunk's calls-per-second (own or the global default), the application's
 * `maxConcurrentCalls` and the global `maxActiveCalls`; the usage is counted from the live call sessions plus the admission
 * reservations the runtime holds in memory (rebuilt from call_sessions when the runtime starts). This view reads both; it never
 * changes anything.
 */

export interface ChannelsView {
  at: string;
  /** false: the runtime has not been connected yet or the dialplan is in direct mode: only calls the runtime knows about are counted. */
  runtimeMode: 'controlled' | 'direct';
  global: { inUse: number; max: number; cpsPerTrunkDefault: number };
  trunks: { id: string; name: string; operator: string; enabled: boolean; inUse: number; inbound: number; outbound: number; reserved: number; limit: number; utilisationPct: number; cps: { limit: number; own: boolean; lastSecond: number } }[];
  apps: { appId: string; name: string; inUse: number; quota: number; utilisationPct: number | null }[];
  notes: string[];
}

const pct = (n: number, d: number) => (d > 0 ? Math.min(100, Math.round((n / d) * 100)) : 0);

export async function buildChannelsView(d: { store: Store; calls: Pick<CallRuntime, 'channelsSnapshot' | 'settings'>; policies: Pick<PolicyService, 'get'>; now: () => Date }): Promise<ChannelsView> {
  const [settings, trunks, apps] = await Promise.all([
    d.calls.settings(),
    d.store.col<TrunkDoc>('sip_trunks').find({}, { sort: { name: 1 } }).toArray(),
    d.store.col<{ _id: string; name: string }>('applications').find({}, { projection: { name: 1 } }).toArray(),
  ]);
  const snap = d.calls.channelsSnapshot();
  const appName = new Map(apps.map((a) => [a._id, a.name]));
  const appIds = [...new Set([...Object.keys(snap.apps)])];
  const appRows = await Promise.all(
    appIds.map(async (appId) => {
      const quota = await d.policies.get(appId).then((p) => p.maxConcurrentCalls).catch(() => 0);
      const inUse = snap.apps[appId] ?? 0;
      return { appId, name: appName.get(appId) ?? appId, inUse, quota, utilisationPct: quota > 0 ? pct(inUse, quota) : null };
    }),
  );
  const notes = [
    'In-use counts come from live call sessions and the reservations the call runtime holds while a call is being set up.',
    'The trunk limit is enforced by the call runtime (controlled mode) and by the dialplan group counter (direct mode). The application figure is an approximation of the quota check, which counts stored call sessions plus API call requests still originating.',
  ];
  if (settings.runtimeMode === 'direct') notes.push('The dialplan is in direct mode: calls bypass the call runtime, so per-trunk counts here may be lower than the real number of channels.');
  return {
    at: d.now().toISOString(),
    runtimeMode: settings.runtimeMode,
    global: { inUse: snap.total, max: settings.maxActiveCalls, cpsPerTrunkDefault: settings.cpsPerTrunk },
    trunks: trunks.map((t) => {
      const r = snap.trunks[t.name] ?? { active: 0, inbound: 0, outbound: 0, reserved: 0, cpsLastSecond: 0 };
      return {
        id: t._id,
        name: t.name,
        operator: t.operator,
        enabled: t.enabled,
        inUse: r.active,
        inbound: r.inbound,
        outbound: r.outbound,
        reserved: r.reserved,
        limit: t.max_channels,
        utilisationPct: pct(r.active, t.max_channels),
        cps: { limit: t.max_cps ?? settings.cpsPerTrunk, own: t.max_cps != null, lastSecond: r.cpsLastSecond },
      };
    }),
    apps: appRows.sort((a, b) => b.inUse - a.inUse),
    notes,
  };
}

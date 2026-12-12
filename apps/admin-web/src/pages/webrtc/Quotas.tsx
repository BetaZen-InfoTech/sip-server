import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { RtcQuotaView, RtcQuotas } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { Blocked, Help } from '../security/common';
import { EmptyState, ErrorNote, Field, Loading, LoadFailed, TableWrap } from '../../ui';
import { useAction, useResource } from '../applications/hooks';

type Form = Record<keyof RtcQuotas, string>;
const toForm = (q: RtcQuotas): Form => ({
  perAppPerHour: String(q.perAppPerHour),
  perVoiceAccountPerHour: String(q.perVoiceAccountPerHour),
  ownerPerHour: String(q.ownerPerHour),
  maxActivePerApp: q.maxActivePerApp === null ? '' : String(q.maxActivePerApp),
  serverBandwidthMbps: String(q.serverBandwidthMbps),
  perAllocationKbps: String(q.perAllocationKbps),
  allocationsPerCredential: String(q.allocationsPerCredential),
});

const RULES: { key: keyof Form; label: string; hint: string; min: number; max: number; optional?: boolean }[] = [
  { key: 'perAppPerHour', label: 'Relay credentials per application per hour', hint: 'Each WebRTC session request mints one.', min: 1, max: 100000 },
  { key: 'perVoiceAccountPerHour', label: 'Per voice account per hour', hint: 'Stops one phone from draining the application quota.', min: 1, max: 100000 },
  { key: 'ownerPerHour', label: 'Panel softphone per hour', hint: 'Credentials for your own test phone.', min: 1, max: 100000 },
  { key: 'maxActivePerApp', label: 'Unexpired credentials per application', hint: 'Empty = no limit.', min: 1, max: 100000, optional: true },
  { key: 'serverBandwidthMbps', label: 'Relay bandwidth of the whole server (Mbit/s)', hint: 'Set to what your VPS network can carry. coturn refuses allocations beyond it.', min: 1, max: 10000 },
  { key: 'perAllocationKbps', label: 'Bandwidth per relayed call (kbit/s)', hint: 'A call with Opus or G.711 needs about 64.', min: 32, max: 512 },
  { key: 'allocationsPerCredential', label: 'Relayed connections per credential', hint: 'A call uses one or two.', min: 1, max: 8 },
];

export function Quotas() {
  const { data, error, loading, reload } = useResource(() => api<RtcQuotaView>('GET', '/rtc/quotas'), []);
  const withStepUp = useStepUp();
  const action = useAction();
  const [form, setForm] = useState<Form | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (data) setForm(toForm(data.settings));
  }, [data]);
  if (loading && !data) return <Loading />;
  if (!data || !form) return <LoadFailed error={error} onRetry={() => void reload()} />;

  const problem = RULES.map((r) => {
    const v = form[r.key].trim();
    if (v === '' && r.optional) return null;
    return /^[0-9]{1,6}$/.test(v) && Number(v) >= r.min && Number(v) <= r.max ? null : `${r.label}: ${r.min} to ${r.max}.`;
  }).find(Boolean);

  async function save() {
    if (problem) return;
    if (!window.confirm('Save the relay quotas? New limits apply to every application at once, and the coturn relay is reconfigured (a brief restart of the TURN service) when WebRTC is enabled.')) return;
    await action.run(async () => {
      const body: Record<string, number | null> = {};
      for (const r of RULES) body[r.key] = form![r.key].trim() === '' ? null : Number(form![r.key]);
      const r = await withStepUp(() => api<{ settings: RtcQuotas; jobId: string | null }>('PUT', '/rtc/quotas', body));
      setMsg(r?.jobId ? `Saved. The relay is being reconfigured by job ${r.jobId} (see Jobs).` : 'Saved. The relay is not enabled on this server, so the coturn limits are applied when you enable it.');
      await reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="rtc-quotas">
      <h2 className="font-medium">Relay quotas</h2>
      <Help>
        TURN credentials give access to a relay that uses your server bandwidth. These limits stop one application or a leaked token from using it all. Relay traffic is also limited to the media port range and metered per source, so the relay cannot be used to reach
        other services on this server.
      </Help>
      <Blocked>
        Measuring real relay throughput needs live calls through the relay from outside your network. The limits here are enforced by coturn and the firewall, but the right values depend on your VPS bandwidth: start with the defaults and watch Monitoring.
      </Blocked>
      <ErrorNote error={action.error} />
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {RULES.map((r) => (
          <Field key={r.key} label={r.label} hint={r.hint}>
            <input className="input" value={form[r.key]} onChange={(e) => setForm({ ...form, [r.key]: e.target.value })} aria-label={r.label} />
          </Field>
        ))}
      </div>
      {problem && <p className="mt-2 text-sm text-rose-700">{problem}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <button className="btn btn-primary mt-3" disabled={!!problem || action.busy} onClick={() => void save()}>
        Save relay quotas
      </button>
      <h3 className="mt-6 text-sm font-medium">Credentials issued</h3>
      {data.usage.length === 0 ? (
        <div className="mt-2">
          <EmptyState>No credentials issued in the last hour.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-2 w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Application</th>
                <th>Last hour</th>
                <th>Unexpired</th>
              </tr>
            </thead>
            <tbody>
              {data.usage.map((u) => (
                <tr key={u.appId ?? 'owner'} className="border-t border-slate-100">
                  <td className="py-1">{u.appId ? u.name : 'Panel softphone'}</td>
                  <td>{u.lastHour}</td>
                  <td>{u.active}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

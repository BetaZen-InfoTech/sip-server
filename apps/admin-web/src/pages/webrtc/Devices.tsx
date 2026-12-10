import { useCallback, useEffect, useState } from 'react';
import { api, type DeviceView } from '../../api';
import { Badge, EmptyState, ErrorNote, Loading, LoadFailed, TableWrap, formatTime } from '../../ui';
import { useAction, useAppNames } from '../applications/hooks';

interface Page {
  items: DeviceView[];
  nextCursor: string | null;
}

export function Devices() {
  const names = useAppNames();
  const [appId, setAppId] = useState('');
  const [state, setState] = useState('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<DeviceView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const action = useAction();

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const q = new URLSearchParams({ limit: '25' });
        if (appId) q.set('appId', appId);
        if (state) q.set('state', state);
        if (cursor) q.set('cursor', cursor);
        const r = await api<Page>('GET', `/devices?${q}`);
        setItems((prev) => (cursor && prev ? [...prev, ...r.items] : r.items));
        setNext(r.nextCursor);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
      }
    },
    [appId, state],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  const needle = search.trim().toLowerCase();
  const rows = (items ?? []).filter((d) => !needle || d.installationId.toLowerCase().includes(needle) || (d.label ?? '').toLowerCase().includes(needle));

  async function revoke(d: DeviceView) {
    if (!window.confirm(`Revoke device ${d.label ?? d.installationId}? Its push token is deleted and it can no longer answer calls. The app must register again.`)) return;
    await action.run(async () => {
      const updated = await api<DeviceView>('POST', `/devices/${d.id}/revoke`, {});
      setItems((prev) => (prev ?? []).map((x) => (x.id === d.id ? updated : x)));
    });
  }

  return (
    <section className="card p-5" data-testid="rtc-devices">
      <h2 className="font-medium">Registered devices</h2>
      <p className="mt-1 text-sm text-slate-600">Phones and apps that applications registered for incoming-call notifications. Push tokens are stored encrypted and only their last characters are shown.</p>
      <ErrorNote error={action.error} />
      <div className="mt-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search installation id or label" aria-label="Search devices" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input max-w-xs" aria-label="Filter by application" value={appId} onChange={(e) => setAppId(e.target.value)}>
          <option value="">All applications</option>
          {Object.entries(names).map(([id, n]) => (
            <option key={id} value={id}>
              {n}
            </option>
          ))}
        </select>
        <select className="input max-w-[10rem]" aria-label="Filter by state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">Any state</option>
          <option value="active">active</option>
          <option value="revoked">revoked</option>
        </select>
      </div>
      {loading && !items ? (
        <Loading />
      ) : error && !items ? (
        <LoadFailed error={error} onRetry={() => void load(null)} />
      ) : rows.length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="devices-empty">
            {(items ?? []).length === 0
              ? 'No devices registered yet. An application registers a device with POST /v1/devices/register (needs the devices:write scope) when its mobile app starts.'
              : 'No device matches the search.'}
          </EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="device-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Device</th>
                <th className="pr-3">Application</th>
                <th className="pr-3">Push</th>
                <th className="pr-3">State</th>
                <th className="pr-3">Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id} className="border-t border-slate-100 align-top" data-testid={`device-${d.installationId}`}>
                  <td className="py-1.5 pr-3">
                    {d.label ?? '—'}
                    <div className="font-mono text-xs text-slate-500 break-all">{d.installationId}</div>
                    <div className="text-xs text-slate-500">
                      {d.platform}
                      {d.appVersion && ` · ${d.appVersion}`}
                    </div>
                  </td>
                  <td className="pr-3 text-xs">{names[d.applicationId] ?? d.applicationId}</td>
                  <td className="pr-3 text-xs">
                    {d.push.kind === 'none' ? <Badge tone="gray">no push</Badge> : <Badge tone="blue">{d.push.kind === 'fcm' ? 'FCM' : `APNs VoIP ${d.push.environment ?? ''}`}</Badge>}
                    {d.push.tokenSuffix && <div className="font-mono text-slate-500">…{d.push.tokenSuffix}</div>}
                    {d.push.lastPushAt && <div className="text-slate-500">last {formatTime(d.push.lastPushAt)}</div>}
                    {d.push.lastPushError && <div className="text-rose-700">{d.push.lastPushError}</div>}
                  </td>
                  <td className="pr-3">
                    <Badge tone={d.state === 'active' ? 'green' : 'gray'}>{d.state}</Badge>
                    {d.revokedBy && <div className="text-xs text-slate-500">by {d.revokedBy}</div>}
                  </td>
                  <td className="pr-3 text-xs">{formatTime(d.lastSeenAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    {d.state === 'active' && (
                      <button className="btn btn-danger px-2 py-1 text-xs" disabled={action.busy} onClick={() => void revoke(d)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {error != null && items && <LoadFailed error={error} onRetry={() => void load(next)} />}
      {next && (
        <button className="btn btn-secondary mt-3" disabled={loading} onClick={() => void load(next)}>
          {loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}

import { useState } from 'react';
import { api } from '../../api';
import type { OrphanList } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Loading, LoadFailed, TableWrap, formatTime } from '../../ui';
import { useAction, useAppNames, useResource } from '../applications/hooks';
import { Help } from './common';

export function Orphans() {
  const names = useAppNames();
  const { data, error, loading, reload } = useResource(() => api<OrphanList>('GET', '/security/orphans'), []);
  const withStepUp = useStepUp();
  const action = useAction();
  const [typed, setTyped] = useState<Record<string, string>>({});
  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;

  async function sweep() {
    await action.run(async () => {
      await api('POST', '/security/orphans/sweep', {});
      await reload(true);
    });
  }
  async function remove(id: string, name: string) {
    if (!window.confirm(`Permanently delete the orphan endpoint ${name}? This cannot be undone.`)) return;
    await action.run(async () => {
      await withStepUp(() => api('DELETE', `/security/orphans/${id}`, { confirm: 'DELETE ORPHAN' }));
      await reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="sipsec-orphans">
      <h2 className="font-medium">Orphan endpoints</h2>
      <Help>
        A SIP endpoint of an application that no longer exists, or that no voice account uses, could stay callable with nobody responsible for it. The server checks every hour, switches such endpoints off and lists them here. Nothing is deleted without your typed
        confirmation.
      </Help>
      <ErrorNote error={action.error} />
      <div className="mt-3 flex items-center gap-3">
        <button className="btn btn-secondary" disabled={action.busy} onClick={() => void sweep()}>
          Check now
        </button>
        <span className="text-sm text-slate-500">Last check: {data.lastRunAt ? formatTime(data.lastRunAt) : 'not yet since the server started'}</span>
      </div>
      {data.endpoints.length === 0 ? (
        <div className="mt-3">
          <EmptyState>No orphan endpoints found.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Endpoint</th>
                <th>Application</th>
                <th>Why</th>
                <th>Found</th>
                <th>State</th>
                <th>Delete (type DELETE ORPHAN)</th>
              </tr>
            </thead>
            <tbody>
              {data.endpoints.map((o) => (
                <tr key={o.endpointId} className="border-t border-slate-100">
                  <td className="py-1">
                    {o.username} <span className="text-slate-500">ext {o.extension}</span>
                  </td>
                  <td>{o.appId ? (names[o.appId] ?? o.appId) : '-'}</td>
                  <td>{o.reason === 'app_missing' ? 'application deleted' : 'no voice account'}</td>
                  <td>{formatTime(o.detectedAt)}</td>
                  <td>
                    <Badge tone={o.enabled ? 'red' : 'gray'}>{o.enabled ? 'still enabled' : 'switched off'}</Badge>
                  </td>
                  <td className="flex gap-2 py-1">
                    <input className="input max-w-[11rem]" aria-label={`Confirm delete ${o.username}`} value={typed[o.endpointId] ?? ''} onChange={(e) => setTyped({ ...typed, [o.endpointId]: e.target.value })} />
                    <button className="btn btn-secondary" disabled={action.busy || typed[o.endpointId] !== 'DELETE ORPHAN'} onClick={() => void remove(o.endpointId, o.username)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {data.accountsWithoutEndpoint.length > 0 && (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {data.accountsWithoutEndpoint.length} voice account(s) point to an endpoint that does not exist: {data.accountsWithoutEndpoint.map((a) => a.voiceAccountId.slice(0, 8)).join(', ')}. Delete or re-create them under Applications.
        </div>
      )}
    </section>
  );
}

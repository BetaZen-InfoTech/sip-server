import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { Badge, EmptyState, formatTime, Loading, LoadFailed, TableWrap } from '../../ui';

interface CallbackRow {
  id: string;
  sessionId: string;
  node: string;
  appId: string | null;
  number: string;
  state: 'pending' | 'done' | 'cancelled';
  dueAt: string;
  createdAt: string;
}

/** Call-back requests stored by this flow's call-back nodes. The owning application places the calls; requests expire 30 days after they are due. */
export function CallbacksTab({ flowId }: { flowId: string }) {
  const [rows, setRows] = useState<CallbackRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ callbacks: CallbackRow[] }>('GET', `/ivr/callbacks?flowId=${encodeURIComponent(flowId)}&limit=100`)).callbacks);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [flowId]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div data-testid="ivr-callbacks">
      <div className="mb-3 flex items-center gap-3">
        <button className="btn btn-secondary" onClick={() => void load()}>
          Refresh
        </button>
        <p className="text-sm text-slate-600">An application flow also sends the callback.requested event to the application, which places the call.</p>
      </div>
      {error && !rows ? (
        <LoadFailed error={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <EmptyState testId="callbacks-empty">No call-back requests yet.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Due</th>
                <th className="pr-3">Number</th>
                <th className="pr-3">Node</th>
                <th className="pr-3">State</th>
                <th>Requested</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 text-xs">{formatTime(r.dueAt)}</td>
                  <td className="pr-3 font-mono text-xs">{r.number}</td>
                  <td className="pr-3 font-mono text-xs">{r.node}</td>
                  <td className="pr-3">
                    <Badge tone={r.state === 'pending' ? 'blue' : 'gray'}>{r.state}</Badge>
                  </td>
                  <td className="text-xs">{formatTime(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {rows && rows.length >= 100 && (
        <p className="mt-2 text-xs text-slate-500" data-testid="callbacks-truncated">Showing the 100 most recent requests. Older ones are not listed.</p>
      )}
    </div>
  );
}

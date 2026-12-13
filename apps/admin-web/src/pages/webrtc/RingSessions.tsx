import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type RingSessionView, type RingState } from '../../api';
import { Badge, EmptyState, ErrorNote, Loading, LoadFailed, TableWrap, formatTime } from '../../ui';
import { useAppNames } from '../applications/hooks';

const LIVE: RingState[] = ['ringing', 'claimed', 'connected', 'reconnecting'];
const TONE: Record<RingState, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  ringing: 'blue',
  claimed: 'blue',
  connected: 'green',
  reconnecting: 'amber',
  completed: 'gray',
  missed: 'amber',
  cancelled: 'gray',
  fallback: 'amber',
  failed: 'red',
};

interface Page {
  items: RingSessionView[];
  nextCursor: string | null;
}
interface CallEventRow {
  seq?: number;
  event?: string;
  at?: string;
  timestamp?: string;
  [k: string]: unknown;
}

export function RingSessions() {
  const names = useAppNames();
  const [appId, setAppId] = useState('');
  const [state, setState] = useState('');
  const [items, setItems] = useState<RingSessionView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const itemsRef = useRef<RingSessionView[] | null>(null);
  itemsRef.current = items;

  const load = useCallback(
    async (cursor: string | null, background = false) => {
      if (!background) setLoading(true);
      try {
        const q = new URLSearchParams({ limit: '25' });
        if (appId) q.set('appId', appId);
        if (state) q.set('state', state);
        if (cursor) q.set('cursor', cursor);
        const r = await api<Page>('GET', `/ring-sessions?${q}`, undefined, { background });
        setItems((prev) => (cursor && prev ? [...prev, ...r.items] : r.items));
        if (!background) setNext(r.nextCursor);
        setError(null);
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

  // Refresh the first page every 5 s while any session is still live.
  useEffect(() => {
    const t = setInterval(() => {
      if (itemsRef.current?.some((r) => LIVE.includes(r.state))) void load(null, true);
    }, 5000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <section className="card p-5" data-testid="rtc-ring">
      <h2 className="font-medium">Ring sessions</h2>
      <p className="mt-1 text-sm text-slate-600">Incoming calls offered to an application's devices: who was offered the call, who answered, and how it ended. Live sessions refresh every 5 seconds.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <select className="input max-w-xs" aria-label="Filter by application" value={appId} onChange={(e) => setAppId(e.target.value)}>
          <option value="">All applications</option>
          {Object.entries(names).map(([id, n]) => (
            <option key={id} value={id}>
              {n}
            </option>
          ))}
        </select>
        <select className="input max-w-[12rem]" aria-label="Filter by ring state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">Any state</option>
          {(['ringing', 'claimed', 'connected', 'reconnecting', 'completed', 'missed', 'cancelled', 'fallback', 'failed'] as const).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      {error && items ? (
        <div data-testid="ring-refresh-failed">
          <ErrorNote error={error} />
          <p className="text-xs text-slate-500">The live refresh failed, the rows below may be out of date.</p>
        </div>
      ) : null}
      {loading && !items ? (
        <Loading />
      ) : error && !items ? (
        <LoadFailed error={error} onRetry={() => void load(null)} />
      ) : (items ?? []).length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="ring-empty">No ring sessions yet. One is created when a call reaches a voice account whose incoming mode is "claim" (Applications, Voice accounts).</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="ring-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Offered</th>
                <th className="pr-3">Application</th>
                <th className="pr-3">From</th>
                <th className="pr-3">State</th>
                <th className="pr-3">Answered by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items!.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top" data-testid={`ring-${r.callId}`}>
                  <td className="py-1.5 pr-3 text-xs">{formatTime(r.offeredAt)}</td>
                  <td className="pr-3 text-xs">{names[r.applicationId] ?? r.applicationId}</td>
                  <td className="pr-3 font-mono text-xs">
                    {r.from}
                    {r.did && <div className="text-slate-500">to {r.did}</div>}
                  </td>
                  <td className="pr-3">
                    <Badge tone={TONE[r.state]}>{r.state}</Badge>
                    {r.endCause && <div className="text-xs text-slate-500">{r.endCause.replace(/_/g, ' ')}</div>}
                  </td>
                  <td className="pr-3 font-mono text-xs">{r.claim ? (r.claim.deviceId ?? r.claim.voiceAccountId).slice(0, 8) : '—'}</td>
                  <td className="text-right">
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                      {open === r.id ? 'Hide' : 'Details'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {open && items?.find((r) => r.id === open) && <Detail row={items.find((r) => r.id === open)!} onClose={() => setOpen(null)} />}
      {next && (
        <button className="btn btn-secondary mt-3" disabled={loading} onClick={() => void load(next)}>
          {loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}

function Detail({ row, onClose }: { row: RingSessionView; onClose: () => void }) {
  const [events, setEvents] = useState<CallEventRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => {
    setError(null);
    api<{ ring: RingSessionView; events: CallEventRow[] }>('GET', `/ring-sessions/${row.id}`)
      .then((r) => setEvents(r.events))
      .catch(setError);
  }, [row.id]);
  useEffect(load, [load]);
  return (
    <aside className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm" data-testid="ring-detail" aria-label="Ring session details">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">Call {row.callId}</h3>
        <button className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose}>
          Close
        </button>
      </div>
      <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <KV k="Ring window ends" v={formatTime(row.expiresAt)} />
        <KV k="Policy" v={`ring ${row.policy.ringTimeoutSec}s · join ${row.policy.joinTimeoutSec}s · reconnect ${row.policy.reconnectSec}s · fallback ${row.policy.fallback}`} />
        <KV k="Claimed" v={row.claim ? `${formatTime(row.claim.claimedAt)} (attempt ${row.claim.attempt})` : '—'} />
        <KV k="Connected" v={row.connectedAt ? formatTime(row.connectedAt) : '—'} />
        <KV k="Reconnects" v={String(row.reconnects)} />
        <KV k="Direct push" v={`${row.push.sent} sent, ${row.push.failed} failed, ${row.push.cancelSent} cancel`} />
      </dl>
      <h4 className="mb-1 mt-4 text-xs font-medium text-slate-600">Call events</h4>
      <ErrorNote error={error} />
      {error != null ? (
        <button className="btn btn-secondary" onClick={load}>
          Retry
        </button>
      ) : !events ? (
        <Loading />
      ) : events.length === 0 ? (
        <p className="text-xs text-slate-500">No events recorded.</p>
      ) : (
        <ol className="space-y-1 text-xs">
          {events.map((e, i) => (
            <li key={i} className="font-mono">
              {(e.at ?? e.timestamp) ? formatTime(String(e.at ?? e.timestamp)) : ''} {e.event ?? ''}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{k}</dt>
      <dd className="break-words text-xs">{v}</dd>
    </div>
  );
}

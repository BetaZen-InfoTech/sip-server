import { useEffect, useState } from 'react';
import { api, listOf, type ApplicationDetail, type Dispatch, type DispatchDetail, type DispatchState, type WorkerStatus } from '../../api';
import { Badge, EmptyState, ErrorNote, formatTime, Loading, LoadFailed, TableWrap } from '../../ui';
import { useAction, useResource } from './hooks';

const STATES: { id: '' | DispatchState; label: string }[] = [
  { id: '', label: 'All states' },
  { id: 'pending', label: 'Pending' },
  { id: 'retrying', label: 'Retrying' },
  { id: 'in_flight', label: 'In flight' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'dead', label: 'Dead' },
];
const TONE: Record<DispatchState, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  pending: 'gray',
  in_flight: 'blue',
  retrying: 'amber',
  delivered: 'green',
  dead: 'red',
  canceled: 'gray',
};
const DEAD_TEXT: Record<string, string> = {
  max_attempts: 'all attempts used',
  expired: 'event too old',
  blocked: 'address refused (not a public HTTPS address)',
  gone: 'receiver answered 410 Gone',
};

export function Deliveries({ app }: { app: ApplicationDetail }) {
  const [state, setState] = useState<'' | DispatchState>('');
  const [endpointId, setEndpointId] = useState('');
  const [extra, setExtra] = useState<Dispatch[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error: actionError, run } = useAction();

  const query = () => {
    const q = new URLSearchParams({ limit: '50' });
    if (state) q.set('state', state);
    if (endpointId) q.set('endpointId', endpointId);
    return q;
  };
  const list = useResource(async () => {
    const r = await api<{ items?: Dispatch[]; nextCursor?: string | null }>('GET', `/applications/${app.id}/dispatches?${query()}`);
    setExtra([]);
    setCursor(r.nextCursor ?? null);
    return listOf<Dispatch>(r, 'dispatches').map(normDispatch);
  }, [app.id, state, endpointId]);

  // Keeps retry progress current while the tab is open (background polling is not counted as activity).
  useEffect(() => {
    const t = setInterval(() => void list.reload(true), 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.id, state, endpointId]);

  async function more() {
    await run(async () => {
      const q = query();
      if (cursor) q.set('cursor', cursor);
      const r = await api<{ items?: Dispatch[]; nextCursor?: string | null }>('GET', `/applications/${app.id}/dispatches?${q}`);
      setExtra((x) => [...x, ...listOf<Dispatch>(r, 'dispatches').map(normDispatch)]);
      setCursor(r.nextCursor ?? null);
    });
  }

  async function replay(d: Dispatch) {
    if (!window.confirm(`Replay ${d.eventType} (sequence ${d.sequence})? The same event, with the same event ID, is delivered again.`)) return;
    await run(async () => {
      await api('POST', `/applications/${app.id}/dispatches/${d.id}/replay`);
      setNotice('Queued for delivery again.');
      await list.reload(true);
    });
  }

  async function replayDead(wid: string, url: string) {
    await run(async () => {
      const dead = listOf<Dispatch>(await api('GET', `/applications/${app.id}/dispatches?state=dead&endpointId=${wid}&limit=200`), 'dispatches').map(normDispatch);
      if (dead.length === 0) {
        setNotice('No dead deliveries for that webhook.');
        return;
      }
      if (!window.confirm(`Replay ${dead.length}${dead.length >= 200 ? ' or more' : ''} dead deliveries to ${url}? At most 1000 are replayed at once.`)) return;
      await api('POST', `/applications/${app.id}/webhooks/${wid}/replay-dead`, {});
      setNotice(`Replay of the dead deliveries for ${url} queued.`);
      await list.reload(true);
    });
  }

  const rows = [...(list.data ?? []), ...extra];
  const hookUrl = (id: string) => app.webhooks.find((w) => w.id === id)?.url ?? 'deleted webhook';

  return (
    <section className="card p-5" data-testid="app-deliveries">
      <h3 className="font-medium">Deliveries</h3>
      <p className="mt-1 text-sm text-slate-600">
        Every event is stored first and delivered with automatic retries (up to 15 attempts over several hours). Events that fail every attempt become <em>dead</em> and stay here for 30 days so you
        can replay them.
      </p>
      <WorkerStrip />
      <ErrorNote error={actionError} />
      {notice && (
        <p className="mb-3 text-sm text-emerald-700" data-testid="deliveries-notice">
          {notice}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <select className="input max-w-[12rem]" value={state} onChange={(e) => setState(e.target.value as '' | DispatchState)} aria-label="Filter by state">
          {STATES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <select className="input max-w-xs" value={endpointId} onChange={(e) => setEndpointId(e.target.value)} aria-label="Filter by webhook">
          <option value="">All webhooks</option>
          {app.webhooks.map((w) => (
            <option key={w.id} value={w.id}>
              {w.url}
            </option>
          ))}
        </select>
        {endpointId && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void replayDead(endpointId, hookUrl(endpointId))}>
            Replay all dead
          </button>
        )}
      </div>

      {list.loading && !list.data ? (
        <Loading />
      ) : list.error && !list.data ? (
        <LoadFailed error={list.error} onRetry={() => void list.reload()} />
      ) : rows.length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="deliveries-empty">
            {app.webhooks.length === 0
              ? 'No webhook yet. Add a webhook endpoint on the Webhooks tab; events are delivered to it.'
              : 'Nothing here yet. Use Send test on the Webhooks tab, or wait for call events.'}
          </EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="dispatch-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Event</th>
                <th className="pr-3">State</th>
                <th className="pr-3">Attempts</th>
                <th className="pr-3">Next attempt</th>
                <th className="pr-3">Last result</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <FragmentRow key={d.id} d={d} open={open === d.id} onToggle={() => setOpen(open === d.id ? null : d.id)} onReplay={() => void replay(d)} busy={busy} appId={app.id} url={hookUrl(d.endpointId)} />
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {cursor && (
        <button type="button" className="btn btn-secondary mt-3" disabled={busy} onClick={() => void more()}>
          Load more
        </button>
      )}
    </section>
  );
}

/** The server names the event type `event`; the panel's type calls it `eventType`. */
function normDispatch(d: Dispatch): Dispatch {
  const raw = d as Dispatch & { event?: string };
  return { ...d, eventType: d.eventType ?? raw.event ?? '', synthetic: d.synthetic ?? (raw.event ?? d.eventType) === 'webhook.test' };
}

function FragmentRow({ d, open, onToggle, onReplay, busy, appId, url }: { d: Dispatch; open: boolean; onToggle: () => void; onReplay: () => void; busy: boolean; appId: string; url: string }) {
  const canReplay = d.state === 'delivered' || d.state === 'dead' || d.state === 'canceled';
  return (
    <>
      <tr className="border-t border-slate-100 align-top" data-testid={`dispatch-${d.state}`}>
        <td className="py-1.5 pr-3">
          <span className="font-mono text-xs">{d.eventType}</span> {d.synthetic || d.eventType === 'webhook.test' ? <Badge tone="blue">test</Badge> : null}
          <div className="text-xs text-slate-500">seq {d.sequence} · {formatTime(d.createdAt)}</div>
          <div className="break-all text-xs text-slate-500">{url}</div>
        </td>
        <td className="pr-3">
          <Badge tone={TONE[d.state]}>{d.state === 'in_flight' ? 'in flight' : d.state}</Badge>
          {d.state === 'dead' && d.deadReason && <div className="mt-1 text-xs text-slate-500">{DEAD_TEXT[d.deadReason] ?? d.deadReason}</div>}
        </td>
        <td className="pr-3">
          {d.attempts} / {d.maxAttempts}
          {d.replays > 0 && <div className="text-xs text-slate-500">replayed {d.replays}x</div>}
        </td>
        <td className="pr-3 text-xs">{d.nextAttemptAt && (d.state === 'pending' || d.state === 'retrying') ? formatTime(d.nextAttemptAt) : '—'}</td>
        <td className="pr-3 text-xs">
          {d.lastHttpStatus ? `HTTP ${d.lastHttpStatus}` : d.lastAttemptAt ? 'no response' : '—'}
          {d.lastError && <div className="max-w-xs break-words text-slate-500">{d.lastError}</div>}
        </td>
        <td className="whitespace-nowrap text-right">
          <button className="btn btn-secondary px-2 py-1 text-xs" onClick={onToggle} aria-expanded={open}>
            {open ? 'Hide' : 'Details'}
          </button>{' '}
          {canReplay && (
            <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={onReplay}>
              Replay
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="bg-slate-50 p-3">
            <DispatchDetailView appId={appId} id={d.id} />
          </td>
        </tr>
      )}
    </>
  );
}

function DispatchDetailView({ appId, id }: { appId: string; id: string }) {
  const detail = useResource(async () => {
    const r = await api<Dispatch & { attemptLog?: DispatchDetail['attempts']; envelope: DispatchDetail['envelope'] }>('GET', `/applications/${appId}/dispatches/${id}`);
    return { dispatch: normDispatch(r), attempts: r.attemptLog ?? [], envelope: r.envelope } as DispatchDetail;
  }, [appId, id]);
  if (detail.loading && !detail.data) return <Loading />;
  if (detail.error && !detail.data) return <LoadFailed error={detail.error} onRetry={() => void detail.reload()} />;
  const d = detail.data!;
  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-xs font-medium uppercase text-slate-500">Attempts</h4>
        {d.attempts.length === 0 ? (
          <p className="text-sm text-slate-600">No attempt has been made yet.</p>
        ) : (
          <TableWrap>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-200">
                {d.attempts.map((a) => (
                  <tr key={a.id}>
                    <td className="py-1 pr-2">#{a.attempt ?? '?'}</td>
                    <td className="pr-2">{formatTime(a.createdAt)}</td>
                    <td className="pr-2">{a.status}</td>
                    <td className="pr-2">{a.httpStatus ?? '—'}</td>
                    <td className="text-slate-500">{a.error ?? `${a.durationMs} ms`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
      <div>
        <h4 className="text-xs font-medium uppercase text-slate-500">Event sent</h4>
        {d.envelope ? (
          <pre className="max-h-72 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{JSON.stringify(d.envelope, null, 2)}</pre>
        ) : (
          <p className="text-sm text-slate-600">The stored event is no longer available (kept 30 days).</p>
        )}
      </div>
    </div>
  );
}

function WorkerStrip() {
  const status = useResource(async () => {
    const r = await api<{ worker: Omit<WorkerStatus, 'streams'>; streams: WorkerStatus['streams'] }>('GET', '/events/status', undefined, { background: true });
    return { ...r.worker, streams: r.streams } as WorkerStatus;
  }, []);
  useEffect(() => {
    const t = setInterval(() => void status.reload(true), 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (status.error && !status.data) return <LoadFailed error={status.error} onRetry={() => void status.reload()} />;
  if (!status.data) return <Loading label="Checking the delivery worker…" />;
  const s = status.data;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 p-3 text-xs" data-testid="worker-status">
      <Badge tone={s.running ? 'green' : 'red'}>{s.running ? 'worker running' : 'worker stopped'}</Badge>
      <span>pending {s.pending}</span>
      <span>retrying {s.retrying}</span>
      <span>in flight {s.inFlight}</span>
      <span>dead {s.dead}</span>
      {s.oldestDueAgeSec != null && s.oldestDueAgeSec > 30 && <Badge tone="amber">oldest due {s.oldestDueAgeSec}s ago</Badge>}
      <span>live streams {s.streams.connections}</span>
    </div>
  );
}

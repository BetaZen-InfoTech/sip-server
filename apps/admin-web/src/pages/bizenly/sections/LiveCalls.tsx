import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type RuntimeStatusView, type CallLegView, type CallSessionView, type CallState } from '../../../api';
import { bizenlyApi } from '../../../api-bizenly';
import { useStepUp } from '../../../StepUp';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, ErrorNote, Loading, LoadFailed, formatTime } from '../../../ui';
import { ConfirmPanel } from '../../ops-common';
import { useAction } from '../../applications/hooks';
import { SupervisorControls } from '../../calls/SupervisorControls';
import { CallAiControls } from '../../voice/CallAiControls';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const POLL_MS = 3000;

type ScopedCall = CallSessionView & { workstationId: string | null; agencyId: string | null };
interface ScopedLiveCalls {
  items: ScopedCall[];
  runtime: RuntimeStatusView;
}
const TONE: Record<CallState, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = {
  created: 'gray',
  routing: 'blue',
  ringing: 'blue',
  answered: 'green',
  active: 'green',
  held: 'amber',
  transferring: 'amber',
  conference: 'green',
  completed: 'gray',
  failed: 'red',
  canceled: 'gray',
};

/** Active calls of this application with the owner's call controls (hang up, hold, mute, supervision, AI). */
export default function LiveCalls({ appId }: SectionProps) {
  const withStepUp = useStepUp();
  const [data, setData] = useState<ScopedLiveCalls | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [hangup, setHangup] = useState<CallSessionView | null>(null);
  const act = useAction();
  const alive = useRef(true);

  const load = useCallback(async (background: boolean) => {
    try {
      const r = await bizenlyApi.get<ScopedLiveCalls>(appId, '/live-calls', { background });
      if (!alive.current) return;
      setData(r);
      setError(null);
    } catch (e) {
      if (alive.current) setError(e);
    }
  }, [appId]);
  useEffect(() => {
    alive.current = true;
    void load(false);
    const t = setInterval(() => {
      if (!document.hidden) void load(true);
    }, POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load]);

  const mine = useMemo(() => data?.items ?? [], [data]);
  const table = useClientTable<ScopedCall>(mine, {
    search: (s) => `${s.from} ${s.to} ${s.did ?? ''} ${s.id}`,
    filters: { state: (s) => s.state, direction: (s) => s.direction },
    pageSize: 15,
    initialSort: { id: 'started', dir: 'desc' },
    sorters: { started: (s) => s.createdAt },
  });
  const open = mine.find((s) => s.id === openId) ?? null;

  async function command(path: string, body?: unknown) {
    // The owner-wide control routes take a bare call id, so only ids of this application's own list are ever sent.
    const id = /^\/calls\/([^/]+)/.exec(path)?.[1];
    if (!id || !mine.some((s) => encodeURIComponent(s.id) === id)) return false;
    const ok = await act.run(async () => {
      await withStepUp(() => api('POST', path, body));
      return true;
    });
    if (ok) await load(false);
    return ok;
  }

  const columns: Column<ScopedCall>[] = [
    { id: 'from', header: 'From', cell: (s) => <span className="font-mono text-xs">{s.from}</span> },
    { id: 'to', header: 'To', cell: (s) => <span className="font-mono text-xs">{s.to}</span> },
    { id: 'dir', header: 'Direction', hideBelow: 'sm', cell: (s) => s.direction },
    {
      id: 'state',
      header: 'State',
      cell: (s) => (
        <span className="flex flex-wrap gap-1">
          <Badge tone={TONE[s.state]}>{s.state}</Badge>
          {s.park && <Badge tone="amber">parked</Badge>}
          {s.recording && <Badge tone="red">{s.recording.state}</Badge>}
          {s.mode && s.mode !== 'human' && <Badge tone="blue">{s.mode.replace('_', ' ')}</Badge>}
        </span>
      ),
    },
    { id: 'tenant', header: 'Workstation', hideBelow: 'md', cell: (s) => <span className="font-mono text-xs">{s.workstationId ?? (s.tenantId ? s.tenantId.slice(0, 8) : '-')}</span> },
    { id: 'started', header: 'Started', sort: (s) => s.createdAt, cell: (s) => <span className="text-xs">{formatTime(s.createdAt)}</span> },
    {
      id: 'actions',
      header: '',
      className: 'whitespace-nowrap text-right',
      cell: (s) => (
        <span className="flex justify-end gap-1">
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" data-testid={`live-control-${s.id}`} onClick={() => setOpenId(openId === s.id ? null : s.id)}>
            Control
          </button>
          <button type="button" className="btn btn-danger px-2 py-1 text-xs" onClick={() => setHangup(s)}>
            Hang up
          </button>
        </span>
      ),
    },
  ];

  const rt = data?.runtime;
  return (
    <section className="card p-5" data-testid="bizenly-live-calls">
      <SectionHeader
        title="Live calls"
        help={
          <>
            <p>
              Calls in progress that belong to this application, refreshed every {POLL_MS / 1000} seconds. As owner you can end a call, hold or mute a leg, listen, whisper or barge (when supervision is on) and start or stop an AI agent or
              translation. Transfer, merge, conference and parking are on the <a className="underline" href="#/calls">Calls</a> page. Commands are recorded in the audit log.
            </p>
            <p>Only calls whose application is this one are shown; calls of other applications and the owner's own phones never appear here.</p>
          </>
        }
        actions={
          <a className="btn btn-secondary" href="#/calls">
            Open Calls
          </a>
        }
      />
      {rt && (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600" data-testid="live-runtime">
          Call runtime: {!rt.configured ? <Badge tone="gray">not configured</Badge> : rt.connected ? <Badge tone="green">connected</Badge> : <Badge tone="red">disconnected</Badge>}
          <span className="text-xs">
            {mine.length} call(s) of this application, {rt.activeCalls} on the server
          </span>
        </p>
      )}
      <ErrorNote error={act.error} />
      {!data ? (
        error ? <LoadFailed error={error} onRetry={() => void load(false)} /> : <Loading />
      ) : (
        <>
          {error != null && <ErrorNote error={error} />}
          {mine.length === 0 ? (
            <EmptyState testId="live-calls-empty">No call of this application is in progress.</EmptyState>
          ) : (
            <>
              <div className="mb-3 flex flex-wrap items-end gap-3">
                <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search number or call ID" testId="live-calls-search" />
                <FilterSelect label="State" value={table.filters.state ?? ''} options={[...new Set(mine.map((s) => s.state))].map((v) => ({ value: v, label: v }))} onChange={(v) => table.setFilter('state', v)} />
                <FilterSelect label="Direction" value={table.filters.direction ?? ''} options={[{ value: 'inbound', label: 'Inbound' }, { value: 'outbound', label: 'Outbound' }, { value: 'internal', label: 'Internal' }]} onChange={(v) => table.setFilter('direction', v)} />
              </div>
              <DataTable rows={table.rows} columns={columns} rowKey={(s) => s.id} testId="bizenly-live-calls-table" sort={table.sort} onSort={table.setSort} empty="No call matches." />
              <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
            </>
          )}
          {hangup && (
            <ConfirmPanel
              title={`Hang up the call ${hangup.from} to ${hangup.to}?`}
              confirmLabel="Hang up"
              danger
              busy={act.busy}
              error={null}
              onCancel={() => setHangup(null)}
              onConfirm={() => void command(`/calls/${encodeURIComponent(hangup.id)}/hangup`, { reason: 'normal' }).then((ok) => ok && setHangup(null))}
              testId="live-hangup-confirm"
            >
              All parties are disconnected now.
            </ConfirmPanel>
          )}
          {open && (
            <div className="mt-4 space-y-4 rounded-lg border border-slate-200 p-4" data-testid="live-control-panel">
              <h3 className="font-medium">
                Control: {open.from} to {open.to}
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">Leg</th>
                      <th className="pr-3">Role</th>
                      <th className="pr-3">State</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {open.legs
                      .filter((l) => l.state !== 'gone')
                      .map((l: CallLegView) => (
                        <tr key={l.id} className="border-t border-slate-100">
                          <td className="py-1.5 pr-3 font-mono text-xs">{l.endpoint ?? l.number ?? l.trunk ?? l.id}</td>
                          <td className="pr-3">{l.role}</td>
                          <td className="pr-3">
                            {l.state} {l.held && <Badge tone="amber">held</Badge>} {l.muted && <Badge tone="amber">muted</Badge>}
                          </td>
                          <td className="whitespace-nowrap text-right">
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy || l.state !== 'up' && l.state !== 'held'} onClick={() => void command(`/calls/${encodeURIComponent(open.id)}/legs/${encodeURIComponent(l.id)}/${l.held ? 'unhold' : 'hold'}`)}>
                              {l.held ? 'Resume' : 'Hold'}
                            </button>{' '}
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy || l.state !== 'up' && l.state !== 'held'} onClick={() => void command(`/calls/${encodeURIComponent(open.id)}/legs/${encodeURIComponent(l.id)}/${l.muted ? 'unmute' : 'mute'}`)}>
                              {l.muted ? 'Unmute' : 'Mute'}
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              <SupervisorControls session={open} />
              <CallAiControls session={open} onChanged={() => void load(false)} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

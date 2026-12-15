import { useEffect } from 'react';
import { bzAdmin, bzRes, type BzOperation } from '../../../api-bizenly';
import { DataTable, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, ErrorNote, formatTime, Loading, LoadFailed } from '../../../ui';
import { useResource } from '../../applications/hooks';
import { LoadMore } from '../../ops-common';
import { LoadGate, SectionHeader } from '../common';
import { OperationProgress } from '../OperationProgress';
import { bzLink, useCursorList, useHashRest } from '../res-common';
import type { SectionProps } from '../types';
import { useState } from 'react';

const KINDS = ['did_release', 'did_replace', 'did_bulk_assign', 'workstation_decommission', 'resync'];
const STATES = ['pending', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'];
const STATE_TONE: Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = { succeeded: 'green', failed: 'red', cancelled: 'gray', running: 'blue', waiting: 'amber', pending: 'gray' };

function Detail({ appId, opId }: { appId: string; opId: string }) {
  const op = useResource(() => bzAdmin.operation(appId, opId), [appId, opId]);
  return (
    <div data-testid="bizenly-operation-detail">
      <a className="text-sm text-sky-700 underline" href={bzLink(appId, 'operations')} data-testid="operation-back">
        Back to all operations
      </a>
      <LoadGate state={op}>
        {({ operation }) => (
          <>
            <dl className="mt-3 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
              <div className="flex gap-3"><dt className="w-28 text-slate-500">Resource</dt><dd>{operation.resource.type.replace(/_/g, ' ')} <span className="font-mono text-xs">{operation.resource.id}</span></dd></div>
              <div className="flex gap-3">
                <dt className="w-28 text-slate-500">Workstation</dt>
                <dd>{operation.workstationId ? <a className="underline" href={bzLink(appId, 'workstations', operation.workstationId)}>{operation.workstationId}</a> : '-'}</dd>
              </div>
              <div className="flex gap-3"><dt className="w-28 text-slate-500">Started</dt><dd>{formatTime(operation.createdAt)}</dd></div>
              <div className="flex gap-3"><dt className="w-28 text-slate-500">Last change</dt><dd>{formatTime(operation.updatedAt)}</dd></div>
            </dl>
            <OperationProgress appId={appId} operation={operation} testId="operation-progress" onFinished={() => void op.reload(true)} />
            <p className="text-xs text-slate-500">While the operation is running this page follows it every two seconds. A failed operation can be started again from the page that created it; steps that already finished are not repeated.</p>
          </>
        )}
      </LoadGate>
    </div>
  );
}

/** Background operations of the application (decommission, DID release and replacement, resync) with their steps. */
export default function Operations({ appId }: SectionProps) {
  const opId = useHashRest('operations');
  const [kind, setKind] = useState('');
  const [state, setState] = useState('');
  const list = useCursorList(
    (cursor) => bzRes.operations(appId, `?limit=100${kind ? `&kind=${kind}` : ''}${state ? `&state=${state}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
    [appId, kind, state],
  );
  const rows = list.items ?? [];
  const open = rows.some((o) => o.state === 'pending' || o.state === 'running' || o.state === 'waiting');

  useEffect(() => {
    if (opId || !open) return;
    const t = setInterval(() => void list.reload(true), 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opId, open]);

  const table = useClientTable<BzOperation>(rows, {
    search: (o) => `${o.id} ${o.kind} ${o.resource.type} ${o.resource.id} ${o.workstationId ?? ''}`,
    pageSize: 20,
    initialSort: { id: 'updated', dir: 'desc' },
    sorters: { updated: (o) => o.updatedAt, kind: (o) => o.kind, state: (o) => o.state },
  });

  const columns: Column<BzOperation>[] = [
    {
      id: 'kind',
      header: 'Operation',
      sort: (o) => o.kind,
      cell: (o) => (
        <a className="font-medium text-sky-700 underline" href={bzLink(appId, 'operations', o.id)} data-testid={`operation-open-${o.id}`}>
          {o.kind.replace(/_/g, ' ')}
        </a>
      ),
    },
    { id: 'state', header: 'State', sort: (o) => o.state, cell: (o) => <Badge tone={STATE_TONE[o.state] ?? 'gray'}>{o.state}</Badge> },
    { id: 'resource', header: 'Resource', hideBelow: 'sm', cell: (o) => <span className="text-xs">{o.resource.type.replace(/_/g, ' ')} <span className="font-mono">{o.resource.id}</span></span> },
    { id: 'steps', header: 'Steps', hideBelow: 'md', cell: (o) => `${o.steps.filter((s) => s.state === 'done').length} of ${o.steps.length} done` },
    { id: 'error', header: 'Error', hideBelow: 'md', cell: (o) => (o.error ? <span className="text-xs text-rose-700">{o.error.message}</span> : '') },
    { id: 'updated', header: 'Updated', sort: (o) => o.updatedAt, cell: (o) => <span className="text-xs">{formatTime(o.updatedAt)}</span> },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-operations">
      <SectionHeader
        title="Operations"
        actions={
          !opId && (
            <button type="button" className="btn btn-secondary" onClick={() => void list.reload()} disabled={list.loading} data-testid="operations-refresh">
              Refresh
            </button>
          )
        }
        help={
          <>
            <p>
              Some changes take longer than one request: decommissioning a workstation, releasing or replacing a DID, resynchronising resources. They run in the background as an operation with visible steps. This page lists every operation of the
              application and shows what each step did.
            </p>
            <p>
              <strong>Automatic:</strong> the steps run on their own and the list refreshes while something is running. A step marked failed shows the reason; fix the cause (for example an unreachable service) and start the action again from the page
              that created it.
            </p>
          </>
        }
      />
      {opId ? (
        <Detail appId={appId} opId={opId} />
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search id, resource or workstation" testId="operations-search" />
            <select className="input w-auto" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} data-testid="operations-kind-filter">
              <option value="">Kind: all</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
            <select className="input w-auto" aria-label="State" value={state} onChange={(e) => setState(e.target.value)} data-testid="operations-state-filter">
              <option value="">State: all</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          {list.items === null && list.loading ? (
            <Loading />
          ) : list.items === null && list.error ? (
            <LoadFailed error={list.error} onRetry={() => void list.reload()} />
          ) : rows.length === 0 && !kind && !state ? (
            <EmptyState testId="operations-empty">No background operation has run yet. Decommissioning a workstation, releasing a DID or a resync creates one.</EmptyState>
          ) : (
            <>
              <ErrorNote error={list.error} />
              <DataTable rows={table.rows} columns={columns} rowKey={(o) => o.id} testId="bizenly-operations-table" sort={table.sort} onSort={table.setSort} empty="No operation matches the search or filter." />
              <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
              <LoadMore hasMore={list.hasMore} onMore={() => void list.loadMore()} busy={list.moreBusy} error={null} />
            </>
          )}
        </>
      )}
    </section>
  );
}

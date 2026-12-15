import { useMemo, useState } from 'react';
import { api, listOf, type DidAllocation } from '../../../api';
import type { DidRouteView, IvrFlowView } from '../../../api-voice';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, formatTime } from '../../../ui';
import { Gate, LoadMore, useLoad } from '../../ops-common';
import { useAction, useResource } from '../../applications/hooks';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const EFFECTIVE: Record<DidRouteView['effective'], { tone: 'green' | 'amber' | 'gray' | 'red'; text: string }> = {
  endpoint: { tone: 'green', text: 'goes to a SIP endpoint' },
  managed: { tone: 'green', text: 'handled by the call runtime' },
  apply_required: { tone: 'amber', text: 'saved, SIP apply needed' },
  inactive_direct_mode: { tone: 'amber', text: 'inactive (direct mode)' },
  unrouted: { tone: 'gray', text: 'not routed' },
};

/** IVR flows owned by the application and the routing of the numbers allocated to it (read only; edit in the IVR editor). */
export default function IvrIntegration({ appId }: SectionProps) {
  const [extra, setExtra] = useState<IvrFlowView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const more = useAction();
  const flows = useResource(async () => {
    const r = await api<{ flows: IvrFlowView[]; nextCursor: string | null }>('GET', `/ivr/flows?appId=${encodeURIComponent(appId)}&limit=50`);
    setExtra([]);
    setCursor(r.nextCursor);
    return r.flows;
  }, [appId]);
  const routes = useLoad<unknown>('/did-routes', 30_000);
  const allocations = useLoad<unknown>(`/applications/${encodeURIComponent(appId)}/dids`, 60_000);
  const flowRows: IvrFlowView[] = useMemo(() => [...(flows.data ?? []), ...extra], [flows.data, extra]);
  async function loadMore() {
    if (!cursor) return;
    await more.run(async () => {
      const r = await api<{ flows: IvrFlowView[]; nextCursor: string | null }>('GET', `/ivr/flows?appId=${encodeURIComponent(appId)}&limit=50&cursor=${encodeURIComponent(cursor)}`);
      setExtra((x) => [...x, ...r.flows]);
      setCursor(r.nextCursor);
    });
  }

  const mine = useMemo(() => new Set(listOf<DidAllocation>(allocations.data, 'allocations', 'dids').map((a) => a.number)), [allocations.data]);
  const routeRows = useMemo(() => listOf<DidRouteView>(routes.data, 'routes', 'didRoutes').filter((r) => r.appId === appId || mine.has(r.did)), [routes.data, mine, appId]);

  const ft = useClientTable<IvrFlowView>(flowRows, {
    search: (f) => `${f.name} ${f.description} ${f.routedDids.join(' ')}`,
    filters: { published: (f) => (f.publishedVersion == null ? 'draft' : 'published'), archived: (f) => (f.archived ? 'archived' : 'active') },
    pageSize: 10,
  });
  const rt = useClientTable<DidRouteView>(routeRows, {
    search: (r) => `${r.did} ${r.label} ${r.target ? ('flowName' in r.target ? r.target.flowName : r.target.agentName) : ''}`,
    filters: { effective: (r) => r.effective, kind: (r) => r.target?.kind ?? 'none' },
    pageSize: 10,
  });

  const flowCols: Column<IvrFlowView>[] = [
    { id: 'name', header: 'Flow', cell: (f) => <span><span className="font-medium">{f.name}</span>{f.description && <div className="text-xs text-slate-500">{f.description}</div>}</span> },
    { id: 'state', header: 'State', cell: (f) => (f.archived ? <Badge tone="gray">archived</Badge> : f.publishedVersion == null ? <Badge tone="amber">not published</Badge> : <Badge tone="green">v{f.publishedVersion}</Badge>) },
    { id: 'langs', header: 'Languages', hideBelow: 'sm', cell: (f) => <span className="text-xs">{f.languages.join(', ')}</span> },
    { id: 'dids', header: 'Numbers routed to it', hideBelow: 'md', cell: (f) => <span className="font-mono text-xs">{f.routedDids.join(', ') || '-'}</span> },
    { id: 'issues', header: 'Checks', cell: (f) => (f.errorCount > 0 ? <Badge tone="red">{f.errorCount} error(s)</Badge> : f.warningCount > 0 ? <Badge tone="amber">{f.warningCount} warning(s)</Badge> : <Badge tone="green">clean</Badge>) },
    { id: 'upd', header: 'Updated', hideBelow: 'md', cell: (f) => <span className="text-xs">{formatTime(f.updatedAt)}</span> },
  ];
  const routeCols: Column<DidRouteView>[] = [
    { id: 'did', header: 'Number', cell: (r) => <span className="font-mono text-xs">{r.did}</span> },
    { id: 'label', header: 'Label', hideBelow: 'sm', cell: (r) => r.label || '-' },
    {
      id: 'target',
      header: 'Routed to',
      cell: (r) =>
        r.target ? (
          <span>
            {r.target.kind === 'ivr' ? 'IVR' : 'AI agent'}: <span className="font-medium">{r.target.kind === 'ivr' ? r.target.flowName : r.target.agentName}</span>{' '}
            {r.target.publishedVersion == null ? <Badge tone="amber">not published</Badge> : <span className="text-xs text-slate-500">v{r.target.publishedVersion}</span>}
          </span>
        ) : (
          <span className="text-slate-500">{r.endpoint ? `endpoint ${r.endpoint}` : 'no IVR or agent'}</span>
        ),
    },
    { id: 'effective', header: 'Effect', cell: (r) => <Badge tone={EFFECTIVE[r.effective].tone}>{EFFECTIVE[r.effective].text}</Badge> },
  ];

  return (
    <div className="space-y-6" data-testid="bizenly-ivr">
      <section className="card p-5">
        <SectionHeader
          title="IVR integration"
          help={
            <>
              <p>
                An IVR flow answers a call with a menu (prompts, keypad input, business hours, transfer). Flows created by this application over the API are listed here, together with how the numbers allocated to it are routed. This page only
                reads; build and publish flows in the <a className="underline" href="#/ivr">IVR editor</a>, and set number routing there (Bindings) or under Numbers of the application.
              </p>
              <p>A number routed to an IVR flow or an AI agent bypasses the voice account that would otherwise ring. A flow that is not published does nothing.</p>
            </>
          }
          actions={
            <a className="btn btn-secondary" href="#/ivr">
              Open the IVR editor
            </a>
          }
        />
        <h3 className="mb-2 font-medium">Flows of this application</h3>
        {flows.loading && !flows.data ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : flows.error && !flows.data ? (
          <p className="text-sm text-rose-700">The flows could not be read.</p>
        ) : flowRows.length === 0 ? (
          <EmptyState testId="ivr-flows-empty">This application owns no IVR flow. Flows are created over the API (ivr:manage scope) or in the IVR editor with this application selected.</EmptyState>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <SearchBox value={ft.query} onChange={ft.setQuery} placeholder="Search flows" testId="ivr-flows-search" />
              <FilterSelect label="Publication" value={ft.filters.published ?? ''} options={[{ value: 'published', label: 'Published' }, { value: 'draft', label: 'Not published' }]} onChange={(v) => ft.setFilter('published', v)} />
              <FilterSelect label="Archive" value={ft.filters.archived ?? ''} options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} onChange={(v) => ft.setFilter('archived', v)} />
            </div>
            <DataTable rows={ft.rows} columns={flowCols} rowKey={(f) => f.id} testId="bizenly-ivr-flows" empty="No flow matches." />
            <Pagination page={ft.page} pageCount={ft.pageCount} onPage={ft.setPage} />
            <LoadMore hasMore={cursor !== null} onMore={() => void loadMore()} busy={more.busy} error={more.error} />
          </>
        )}
      </section>

      <section className="card p-5">
        <h3 className="mb-2 font-medium">Number routing</h3>
        <Gate state={routes}>
          {() =>
            routeRows.length === 0 ? (
              <EmptyState testId="ivr-routes-empty">No number allocated to this application is enabled on a trunk yet, so there is nothing to route.</EmptyState>
            ) : (
              <>
                <div className="mb-3 flex flex-wrap items-end gap-3">
                  <SearchBox value={rt.query} onChange={rt.setQuery} placeholder="Search number or target" testId="ivr-routes-search" />
                  <FilterSelect label="Target" value={rt.filters.kind ?? ''} options={[{ value: 'ivr', label: 'IVR' }, { value: 'ai_agent', label: 'AI agent' }, { value: 'none', label: 'None' }]} onChange={(v) => rt.setFilter('kind', v)} />
                  <FilterSelect label="Effect" value={rt.filters.effective ?? ''} options={Object.entries(EFFECTIVE).map(([value, e]) => ({ value, label: e.text }))} onChange={(v) => rt.setFilter('effective', v)} />
                </div>
                <DataTable rows={rt.rows} columns={routeCols} rowKey={(r) => r.did} testId="bizenly-ivr-routes" empty="No number matches." />
                <Pagination page={rt.page} pageCount={rt.pageCount} onPage={rt.setPage} />
              </>
            )
          }
        </Gate>
      </section>
    </div>
  );
}

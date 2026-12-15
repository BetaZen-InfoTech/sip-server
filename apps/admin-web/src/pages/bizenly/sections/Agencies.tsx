import { bzRes, type BzAgency } from '../../../api-bizenly';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, ErrorNote, formatTime, Loading, LoadFailed } from '../../../ui';
import { LoadMore } from '../../ops-common';
import { SectionHeader } from '../common';
import { useCursorList } from '../res-common';
import type { SectionProps } from '../types';

export const AGENCY_PRESET_KEY = 'bz.workstations.agency';

/** Agencies of the Bizenly application. An agency exists because workstations reference it; it is not created on its own. */
export default function Agencies({ appId }: SectionProps) {
  const list = useCursorList((cursor) => bzRes.agencies(appId, `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [appId]);
  const rows = list.items ?? [];
  const table = useClientTable<BzAgency>(rows, {
    search: (a) => `${a.agencyId} ${a.name ?? ''}`,
    filters: { status: (a) => a.status },
    pageSize: 15,
    initialSort: { id: 'name', dir: 'asc' },
    sorters: { name: (a) => (a.name ?? a.agencyId).toLowerCase(), ws: (a) => a.workstations, updated: (a) => a.updatedAt },
  });

  const columns: Column<BzAgency>[] = [
    { id: 'name', header: 'Agency', sort: (a) => a.name ?? a.agencyId, cell: (a) => <span className="font-medium">{a.name ?? <span className="text-slate-500">(no name)</span>}</span> },
    { id: 'id', header: 'Agency id', cell: (a) => <span className="font-mono text-xs">{a.agencyId}</span> },
    { id: 'status', header: 'Status', cell: (a) => <Badge tone={a.status === 'active' ? 'green' : 'gray'}>{a.status}</Badge> },
    { id: 'ws', header: 'Workstations', sort: (a) => a.workstations, cell: (a) => a.workstations },
    { id: 'updated', header: 'Updated', hideBelow: 'md', sort: (a) => a.updatedAt, cell: (a) => <span className="text-xs">{formatTime(a.updatedAt)}</span> },
    {
      id: 'open',
      header: '',
      cell: (a) => (
        <a
          className="text-sky-700 underline"
          href={`#/integrations/bizenly/${appId}/workstations`}
          onClick={() => sessionStorage.setItem(AGENCY_PRESET_KEY, a.agencyId)}
          data-testid={`agency-open-${a.agencyId}`}
        >
          Show workstations
        </a>
      ),
    },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-agencies">
      <SectionHeader
        title="Agencies"
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void list.reload()} disabled={list.loading} data-testid="agencies-refresh">
            Refresh
          </button>
        }
        help={
          <>
            <p>
              An agency is the Bizenly customer that owns one or more workstations. It appears here as soon as a workstation refers to it, either because Bizenly provisioned the workstation or because you provisioned it under{' '}
              <a className="underline" href={`#/integrations/bizenly/${appId}/workstations`}>Workstations</a>. Agencies are read-only on this page: their name follows the workstations.
            </p>
            <p>
              <strong>Automatic:</strong> the list and the workstation counts are read live from the controller. <strong>Done in Bizenly:</strong> creating and renaming agencies in the Bizenly product. Every request Bizenly makes for a
              workstation is checked against its agency.
            </p>
          </>
        }
      />
      {list.items === null && list.loading ? (
        <Loading />
      ) : list.items === null && list.error ? (
        <LoadFailed error={list.error} onRetry={() => void list.reload()} />
      ) : rows.length === 0 ? (
        <EmptyState testId="agencies-empty">
          No agency exists yet. Provision a workstation with an agency id under <a className="underline" href={`#/integrations/bizenly/${appId}/workstations`}>Workstations</a>, or let Bizenly create one through the API.
        </EmptyState>
      ) : (
        <>
          <ErrorNote error={list.error} />
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search agency name or id" testId="agencies-search" />
            <FilterSelect label="Status" value={table.filters.status ?? ''} options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} onChange={(v) => table.setFilter('status', v)} />
            <span className="pb-2 text-xs text-slate-500">
              {table.total} of {rows.length} loaded
            </span>
          </div>
          <DataTable rows={table.rows} columns={columns} rowKey={(a) => a.agencyId} testId="bizenly-agencies-table" sort={table.sort} onSort={table.setSort} empty="No agency matches the search or filter." />
          <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
          <LoadMore hasMore={list.hasMore} onMore={() => void list.loadMore()} busy={list.moreBusy} error={null} />
        </>
      )}
    </section>
  );
}

import { useMemo } from 'react';
import type { Application } from '../../api';
import { appsApi } from '../../api-bizenly';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../table';
import { Badge, EmptyState, Loading, LoadFailed, PageHeader, formatTime } from '../../ui';
import { useResource } from '../applications/hooks';
import { KIND_LABEL } from '../Applications';
import { STATUS_TONE } from '../bizenly/common';

/** Applications that are neither Bizenly nor WAapi: custom applications and WhatsApp Business Calling (Meta) applications. */
export function OtherApplications() {
  const apps = useResource(async () => (await appsApi.list()).applications.filter((a) => a.kind === 'custom' || a.kind === 'meta_whatsapp'), []);
  const rows = useMemo(() => apps.data ?? [], [apps.data]);
  const table = useClientTable<Application>(rows, {
    search: (a) => `${a.name} ${a.scopes.join(' ')}`,
    filters: { kind: (a) => a.kind, status: (a) => a.status },
    pageSize: 15,
    initialSort: { id: 'name', dir: 'asc' },
    sorters: { name: (a) => a.name.toLowerCase(), last: (a) => a.lastTokenAt ?? '' },
  });

  const columns: Column<Application>[] = [
    { id: 'name', header: 'Application', sort: (a) => a.name.toLowerCase(), cell: (a) => <span className="font-medium">{a.name}</span> },
    { id: 'kind', header: 'Kind', cell: (a) => KIND_LABEL[a.kind] },
    { id: 'status', header: 'Status', cell: (a) => <Badge tone={STATUS_TONE[a.status] ?? 'gray'}>{a.status}</Badge> },
    { id: 'scopes', header: 'Scopes', hideBelow: 'sm', cell: (a) => a.scopes.length },
    { id: 'last', header: 'Last token', hideBelow: 'md', sort: (a) => a.lastTokenAt ?? '', cell: (a) => <span className="text-xs">{a.lastTokenAt ? formatTime(a.lastTokenAt) : 'never'}</span> },
    {
      id: 'links',
      header: '',
      className: 'text-right',
      cell: (a) => (
        <span className="flex flex-wrap justify-end gap-2 text-xs">
          <a className="underline" href="#/applications">
            Manage
          </a>
          {a.kind === 'meta_whatsapp' && (
            <a className="underline" href="#/whatsapp">
              WhatsApp calling
            </a>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Other applications"
        description="Custom applications and WhatsApp Business Calling (Meta) applications. Like every application, they use the public API with their own scoped credentials and signed webhooks, and never receive server access."
        actions={
          <a className="btn btn-primary" href="#/applications">
            Register an application
          </a>
        }
      />
      <section className="card p-5" data-testid="other-applications">
        {apps.loading && !apps.data ? (
          <Loading />
        ) : apps.error && !apps.data ? (
          <LoadFailed error={apps.error} onRetry={() => void apps.reload()} />
        ) : rows.length === 0 ? (
          <EmptyState testId="other-applications-empty">
            No custom or Meta application is registered. Bizenly and WAapi have their own pages in this group. Register one under <a className="underline" href="#/applications">Applications</a>; choose the kind "Custom application" or "WhatsApp Business Calling (Meta)".
          </EmptyState>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search applications" testId="other-apps-search" />
              <FilterSelect label="Kind" value={table.filters.kind ?? ''} options={[{ value: 'custom', label: KIND_LABEL.custom }, { value: 'meta_whatsapp', label: KIND_LABEL.meta_whatsapp }]} onChange={(v) => table.setFilter('kind', v)} />
              <FilterSelect label="Status" value={table.filters.status ?? ''} options={['pending', 'configured', 'tested', 'active', 'disabled', 'error'].map((v) => ({ value: v, label: v }))} onChange={(v) => table.setFilter('status', v)} />
            </div>
            <DataTable rows={table.rows} columns={columns} rowKey={(a) => a.id} testId="other-applications-table" sort={table.sort} onSort={table.setSort} empty="No application matches." />
            <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
          </>
        )}
      </section>
    </>
  );
}

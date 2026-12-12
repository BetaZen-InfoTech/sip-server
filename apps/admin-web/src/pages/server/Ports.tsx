import { type ListenerView } from '../../api-p15';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../table';
import { Badge } from '../../ui';
import { Blocked, Gate, Info, Section } from '../ops-common';
import { useServerOverview } from './Overview';

/** Listening sockets with exposure: an unexpected public listener is a finding, not a detail. */
export function Ports() {
  const state = useServerOverview();
  return (
    <Gate state={state}>
      {(o) => (
        <PortsTable rows={o.listening} source={o.listeningSource} />
      )}
    </Gate>
  );
}

function PortsTable({ rows, source }: { rows: ListenerView[]; source: 'snapshot' | 'unprivileged' }) {
  const t = useClientTable(rows, {
    search: (r) => `${r.port} ${r.address} ${r.process ?? ''}`,
    filters: { exposure: (r) => r.exposure, expected: (r) => (r.expected ? 'expected' : 'unexpected') },
    pageSize: 25,
    sorters: { port: (r) => r.port, exposure: (r) => r.exposure },
    initialSort: { id: 'port', dir: 'asc' },
  });
  const unexpected = rows.filter((r) => !r.expected && r.exposure !== 'loopback');
  const cols: Column<ListenerView>[] = [
    { id: 'port', header: 'Port', sort: (r) => r.port, cell: (r) => <span className="font-mono">{r.proto}/{r.port}</span> },
    { id: 'address', header: 'Address', cell: (r) => <span className="font-mono text-xs break-all">{r.address}</span> },
    { id: 'process', header: 'Process', hideBelow: 'sm', cell: (r) => r.process ?? '—' },
    { id: 'exposure', header: 'Exposure', sort: (r) => r.exposure, cell: (r) => <Badge tone={r.exposure === 'loopback' ? 'green' : r.expected ? 'blue' : 'red'}>{r.exposure}</Badge> },
    { id: 'note', header: 'Note', cell: (r) => (r.expected ? <span className="text-xs text-slate-500">expected</span> : <span className="text-xs text-rose-700">{r.note ?? 'not expected on this address'}</span>) },
  ];
  return (
    <Section title="Listening ports" hint="Databases, Redis, ARI, AMI and the API ports must only listen on loopback.">
      {source === 'unprivileged' && (
        <Blocked title="Process names need the privileged snapshot" testId="ports-unprivileged">
          Showing sockets only. Run "Refresh (privileged)" on the Overview tab to see which process owns each port.
        </Blocked>
      )}
      {unexpected.length > 0 ? (
        <div role="alert" className="mb-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800" data-testid="ports-unexpected">
          {unexpected.length} listener{unexpected.length === 1 ? '' : 's'} reachable from outside that should not be. Close them in the firewall or the service configuration.
        </div>
      ) : (
        <Info>No unexpected public listener.</Info>
      )}
      <div className="mb-3 flex flex-wrap gap-2">
        <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search port or process" />
        <FilterSelect label="Exposure" value={t.filters.exposure ?? ''} options={['loopback', 'private', 'public'].map((v) => ({ value: v, label: v }))} onChange={(v) => t.setFilter('exposure', v)} />
        <FilterSelect label="Expected" value={t.filters.expected ?? ''} options={[{ value: 'unexpected', label: 'unexpected only' }, { value: 'expected', label: 'expected only' }]} onChange={(v) => t.setFilter('expected', v)} />
      </div>
      <DataTable rows={t.rows} columns={cols} rowKey={(r) => `${r.proto}-${r.address}-${r.port}`} sort={t.sort} onSort={t.setSort} empty="No listening sockets match." testId="ports-table" />
      <Pagination page={t.page} pageCount={t.pageCount} onPage={t.setPage} />
    </Section>
  );
}

import { type ServerOverview } from '../../api-p15';
import { DataTable, SearchBox, useClientTable, type Column } from '../../table';
import { formatBytes } from '../../ui';
import { Gate, Section } from '../ops-common';
import { useServerOverview } from './Overview';

type Proc = ServerOverview['processes'][number];

export function Processes() {
  const state = useServerOverview();
  return <Gate state={state}>{(o) => <ProcTable rows={o.processes} />}</Gate>;
}

function ProcTable({ rows }: { rows: Proc[] }) {
  const t = useClientTable(rows, {
    search: (r) => `${r.name} ${r.pid} ${r.user ?? ''}`,
    sorters: { rss: (r) => r.rssBytes, cpu: (r) => r.cpuSeconds, pid: (r) => r.pid },
    initialSort: { id: 'rss', dir: 'desc' },
    pageSize: 20,
  });
  const cols: Column<Proc>[] = [
    { id: 'pid', header: 'PID', sort: (r) => r.pid, cell: (r) => <span className="font-mono text-xs">{r.pid}</span> },
    { id: 'name', header: 'Process', cell: (r) => r.name },
    { id: 'user', header: 'User', hideBelow: 'sm', cell: (r) => r.user ?? '—' },
    { id: 'rss', header: 'Memory', sort: (r) => r.rssBytes, cell: (r) => formatBytes(r.rssBytes) },
    { id: 'cpu', header: 'CPU time', sort: (r) => r.cpuSeconds, cell: (r) => `${r.cpuSeconds.toFixed(1)} s` },
  ];
  return (
    <Section title="Top processes" hint="The 20 largest by memory, read without privileges. Killing processes is not offered here.">
      <div className="mb-3"><SearchBox value={t.query} onChange={t.setQuery} placeholder="Search process" /></div>
      <DataTable rows={t.rows} columns={cols} rowKey={(r) => String(r.pid)} sort={t.sort} onSort={t.setSort} empty="No processes could be read." testId="processes-table" />
    </Section>
  );
}

import { useState } from 'react';
import { type ConfigSetView } from '../api-p15';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../table';
import { Badge, PageHeader, Tabs } from '../ui';
import { Gate, StatusBadge, useLoad } from './ops-common';
import { Drift } from './config/Drift';
import { SetDetail } from './config/SetDetail';
import { Secrets } from './config/Secrets';

type Tab = 'sets' | 'drift' | 'secrets';

function worst(s: ConfigSetView): string {
  const order = ['unreadable', 'missing', 'drifted', 'unmanaged_extra', 'unknown_baseline', 'in_sync'];
  for (const o of order) if (s.files.some((f) => f.drift === o)) return o;
  return 'unknown_baseline';
}

export function ConfigCenter() {
  const [tab, setTab] = useState<Tab>('sets');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Configuration Center" description="Generated and installed configuration files, their history and whether anyone changed them outside the controller." />
      <Tabs label="Configuration" value={tab} onChange={(t) => { setTab(t); setOpen(null); }} tabs={[{ id: 'sets', label: 'Configuration sets' }, { id: 'drift', label: 'Drift' }, { id: 'secrets', label: 'Secrets and keys' }]} />
      {tab === 'sets' && (open ? <SetDetail id={open} onBack={() => setOpen(null)} /> : <Sets onOpen={setOpen} />)}
      {tab === 'drift' && <Drift />}
      {tab === 'secrets' && <Secrets />}
    </>
  );
}

function Sets({ onOpen }: { onOpen: (id: string) => void }) {
  const state = useLoad<ConfigSetView[]>('/config/sets');
  return <Gate state={state}>{(rows) => <SetTable rows={rows} onOpen={onOpen} />}</Gate>;
}

function SetTable({ rows, onOpen }: { rows: ConfigSetView[]; onOpen: (id: string) => void }) {
  const t = useClientTable(rows, { search: (r) => `${r.id} ${r.title}`, filters: { source: (r) => r.source, drift: (r) => worst(r) }, pageSize: 10 });
  const cols: Column<ConfigSetView>[] = [
    { id: 'title', header: 'Set', cell: (r) => (<><div className="font-medium">{r.title}</div><div className="text-xs text-slate-500">{r.description}</div></>) },
    { id: 'source', header: 'Source', hideBelow: 'sm', cell: (r) => <Badge tone="gray">{r.source}</Badge> },
    { id: 'files', header: 'Files', hideBelow: 'sm', cell: (r) => r.files.length },
    { id: 'rev', header: 'Applied revision', hideBelow: 'md', cell: (r) => (r.appliedRevision === null ? '—' : `#${r.appliedRevision}${r.pendingChanges ? ' (changes pending)' : ''}`) },
    { id: 'drift', header: 'Drift', cell: (r) => <StatusBadge status={worst(r) === 'in_sync' ? 'ok' : worst(r) === 'unknown_baseline' ? 'unknown' : 'warning'} /> },
    { id: 'open', header: '', cell: (r) => <button type="button" className="btn btn-secondary px-3 py-1" onClick={() => onOpen(r.id)} aria-label={`Open ${r.title}`}>Open</button> },
  ];
  return (
    <div data-testid="config-sets">
      <div className="mb-3 flex flex-wrap gap-2">
        <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search sets" />
        <FilterSelect label="Source" value={t.filters.source ?? ''} options={['generated', 'installer', 'mixed'].map((v) => ({ value: v, label: v }))} onChange={(v) => t.setFilter('source', v)} />
        <FilterSelect label="Drift" value={t.filters.drift ?? ''} options={['in_sync', 'drifted', 'missing', 'unmanaged_extra', 'unknown_baseline', 'unreadable'].map((v) => ({ value: v, label: v.replace(/_/g, ' ') }))} onChange={(v) => t.setFilter('drift', v)} />
      </div>
      <div className="card p-4">
        <DataTable rows={t.rows} columns={cols} rowKey={(r) => r.id} empty="No configuration sets match." testId="config-sets-table" />
        <Pagination page={t.page} pageCount={t.pageCount} onPage={t.setPage} />
      </div>
    </div>
  );
}

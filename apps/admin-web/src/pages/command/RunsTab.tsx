import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { Badge, EmptyState, ErrorNote, Loading, formatTime } from '../../ui';
import type { RunRow } from './types';

const KINDS: { value: RunRow['kind']; label: string }[] = [
  { value: 'update', label: 'Upgrades and rollbacks' },
  { value: 'restore', label: 'Restores and drills' },
  { value: 'backup', label: 'Backups' },
  { value: 'ssh', label: 'SSH changes' },
  { value: 'network', label: 'Network changes' },
];

/** Read-only: each run is managed on its own page (linked), never started or changed here. */
export function RunsTab() {
  const [kind, setKind] = useState('');
  const [rows, setRows] = useState<RunRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const q = kind ? `?kind=${kind}` : '';
      setRows((await api<{ runs: RunRow[] }>('GET', `/operations/runs${q}`)).runs);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [kind]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <p className="mb-3 text-sm text-slate-600">Long-running work that has its own page and state machine. This view only reads it: manage a run from the page it links to.</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of run">
          <option value="">All kinds</option>
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-secondary" onClick={() => void load()}>
          Refresh
        </button>
      </div>
      <ErrorNote error={error} />
      {!rows && !error && <Loading />}
      {rows?.length === 0 && <EmptyState testId="runs-empty">No upgrade, restore, backup, SSH or network run has been recorded yet.</EmptyState>}
      {rows && rows.length > 0 && (
        <div className="card divide-y divide-slate-100" data-testid="runs-list">
          {rows.map((r) => (
            <div key={`${r.kind}-${r.id}`} className="flex flex-wrap items-start justify-between gap-2 p-4">
              <div>
                <div className="font-medium">{r.title}</div>
                <div className="text-xs text-slate-500">
                  {formatTime(r.startedAt)}
                  {r.finishedAt ? ` to ${formatTime(r.finishedAt)}` : ''} · <span className="font-mono">{r.id}</span>
                </div>
                {r.error && <p className="mt-1 text-sm text-rose-700">{r.error}</p>}
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={r.active ? 'blue' : r.error || /fail/.test(r.state) ? 'red' : 'gray'}>{r.state.replace(/_/g, ' ')}</Badge>
                <a className="text-sm text-sky-700 underline" href={`#/${r.page}`}>
                  Open
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

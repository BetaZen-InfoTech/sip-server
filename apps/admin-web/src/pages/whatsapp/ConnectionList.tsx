import { useMemo, useState } from 'react';
import { STATE_LABEL, STATE_TONE, type MetaConnectionView, type MetaState } from '../../api-meta';
import { Badge, EmptyState, TableWrap, formatTime } from '../../ui';
import { blockerInfo } from './blockers';

const STATES: MetaState[] = ['pending', 'verified', 'configured', 'tested', 'active', 'error', 'disabled'];
const PAGE = 20;

export function ConnectionList({ items, selectedId, onSelect, onNew }: { items: MetaConnectionView[]; selectedId: string | null; onSelect: (id: string) => void; onNew: () => void }) {
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [page, setPage] = useState(0);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter((c) => (!state || c.state === state) && (!s || [c.label, c.businessNumber, c.phoneNumberId, c.appName].some((v) => v.toLowerCase().includes(s))));
  }, [items, q, state]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(Math.min(page, pages - 1) * PAGE, Math.min(page, pages - 1) * PAGE + PAGE);

  if (items.length === 0) {
    return (
      <EmptyState testId="meta-connections-empty">
        <p>No WhatsApp numbers are connected yet. The setup wizard walks you from the Meta prerequisites to the first answered call.</p>
        <button type="button" className="btn btn-primary mt-3" onClick={onNew}>
          Connect a WhatsApp number
        </button>
      </EmptyState>
    );
  }

  return (
    <div data-testid="meta-connections">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="label">Search</span>
          <input
            className="input"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(0);
            }}
            placeholder="Name, number or ID"
          />
        </label>
        <label className="block">
          <span className="label">State</span>
          <select
            className="input"
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {STATE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {rows.length === 0 ? (
        <EmptyState>No connection matches this filter.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Name</th>
                <th className="pr-3">Number</th>
                <th className="pr-3">Application</th>
                <th className="pr-3">State</th>
                <th className="pr-3">Blockers</th>
                <th className="pr-3">Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className={`border-t border-slate-100 ${selectedId === c.id ? 'bg-slate-50' : ''}`} data-testid={`meta-conn-${c.phoneNumberId}`}>
                  <td className="py-1.5 pr-3">
                    <button type="button" className="text-left font-medium underline-offset-2 hover:underline" onClick={() => onSelect(c.id)} aria-current={selectedId === c.id ? 'true' : undefined}>
                      {c.label}
                    </button>
                  </td>
                  <td className="pr-3 font-mono text-xs">{c.businessNumber}</td>
                  <td className="pr-3 text-xs">{c.appName}</td>
                  <td className="pr-3">
                    <Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge>
                  </td>
                  <td className="pr-3 text-xs" title={c.blockers.map((b) => blockerInfo(b).title).join(', ')}>
                    {c.blockers.length ? <Badge tone="red">{c.blockers.length} BLOCKED</Badge> : <span className="text-emerald-700">none</span>}
                  </td>
                  <td className="pr-3 text-xs">{formatTime(c.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-2 text-xs">
          <button type="button" className="btn btn-secondary px-2 py-1" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>
            Page {Math.min(page, pages - 1) + 1} of {pages}
          </span>
          <button type="button" className="btn btn-secondary px-2 py-1" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </div>
  );
}

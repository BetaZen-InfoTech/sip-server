import { useMemo, useState, type ReactNode } from 'react';

export interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  sort?: (row: T) => string | number;
  className?: string;
  hideBelow?: 'sm' | 'md';
}

type Sort = { id: string; dir: 'asc' | 'desc' } | null;

/** Client-side search, filters, sorting and pagination for lists that are already loaded (UI-03). */
export function useClientTable<T>(
  rows: T[],
  o: { search?: (r: T) => string; filters?: Record<string, (r: T) => string>; pageSize?: number; initialSort?: { id: string; dir: 'asc' | 'desc' }; sorters?: Record<string, (r: T) => string | number> },
) {
  const pageSize = o.pageSize ?? 20;
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSortState] = useState<Sort>(o.initialSort ?? null);
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let r = rows;
    if (q && o.search) r = r.filter((x) => o.search!(x).toLowerCase().includes(q));
    for (const [k, v] of Object.entries(filters)) {
      const f = o.filters?.[k];
      if (v && f) r = r.filter((x) => f(x) === v);
    }
    const s = sort && o.sorters?.[sort.id];
    if (sort && s) {
      const dir = sort.dir === 'asc' ? 1 : -1;
      r = [...r].sort((a, b) => {
        const x = s(a);
        const y = s(b);
        return (x < y ? -1 : x > y ? 1 : 0) * dir;
      });
    }
    return r;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, filters, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const cur = Math.min(page, pageCount);
  return {
    query,
    setQuery: (q: string) => {
      setQuery(q);
      setPage(1);
    },
    filters,
    setFilter: (k: string, v: string) => {
      setFilters((f) => ({ ...f, [k]: v }));
      setPage(1);
    },
    sort,
    setSort: (id: string) => setSortState((s) => (s && s.id === id ? (s.dir === 'asc' ? { id, dir: 'desc' } : null) : { id, dir: 'asc' })),
    page: cur,
    setPage,
    pageCount,
    total: filtered.length,
    rows: filtered.slice((cur - 1) * pageSize, cur * pageSize),
  };
}

const HIDE = { sm: 'hidden sm:table-cell', md: 'hidden md:table-cell' } as const;

export function DataTable<T>(p: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (r: T) => string;
  empty: ReactNode;
  testId?: string;
  onRowClick?: (r: T) => void;
  sort?: Sort;
  onSort?: (id: string) => void;
}) {
  if (p.rows.length === 0) return <div data-testid={p.testId ? `${p.testId}-empty` : undefined} className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600">{p.empty}</div>;
  return (
    <div className="overflow-x-auto" data-testid={p.testId}>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            {p.columns.map((c) => {
              const sorted = p.sort && p.sort.id === c.id ? p.sort.dir : null;
              return (
                <th key={c.id} className={`py-1 pr-3 ${c.hideBelow ? HIDE[c.hideBelow] : ''} ${c.className ?? ''}`} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                  {c.sort && p.onSort ? (
                    <button type="button" className="font-medium hover:text-slate-900" onClick={() => p.onSort!(c.id)}>
                      {c.header}
                      {sorted === 'asc' ? ' ▲' : sorted === 'desc' ? ' ▼' : ''}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {p.rows.map((r) => (
            <tr key={p.rowKey(r)} className={`border-t border-slate-100 ${p.onRowClick ? 'cursor-pointer hover:bg-slate-50' : ''}`} onClick={p.onRowClick ? () => p.onRowClick!(r) : undefined}>
              {p.columns.map((c) => (
                <td key={c.id} className={`py-1.5 pr-3 align-top ${c.hideBelow ? HIDE[c.hideBelow] : ''} ${c.className ?? ''}`}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SearchBox(p: { value: string; onChange: (v: string) => void; placeholder?: string; testId?: string }) {
  return <input type="search" className="input max-w-xs" value={p.value} onChange={(e) => p.onChange(e.target.value)} placeholder={p.placeholder ?? 'Search'} aria-label={p.placeholder ?? 'Search'} data-testid={p.testId} />;
}

export function FilterSelect(p: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <select className="input w-auto" value={p.value} aria-label={p.label} onChange={(e) => p.onChange(e.target.value)}>
      <option value="">{p.label}: all</option>
      {p.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Pagination(p: { page: number; pageCount: number; onPage: (n: number) => void }) {
  if (p.pageCount <= 1) return null;
  return (
    <div className="mt-3 flex items-center gap-2 text-sm" role="navigation" aria-label="Pagination">
      <button type="button" className="btn btn-secondary px-3 py-1" disabled={p.page <= 1} onClick={() => p.onPage(p.page - 1)}>
        Previous
      </button>
      <span className="text-slate-600">
        Page {p.page} of {p.pageCount}
      </span>
      <button type="button" className="btn btn-secondary px-3 py-1" disabled={p.page >= p.pageCount} onClick={() => p.onPage(p.page + 1)}>
        Next
      </button>
    </div>
  );
}

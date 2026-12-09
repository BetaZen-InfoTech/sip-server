import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api, type AuditEntry } from '../api';
import { Badge, ErrorNote, PageHeader, Spinner, formatTime } from '../ui';

const RESULT_TONE = { success: 'green', failure: 'red', denied: 'amber' } as const;

export function Audit() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [result, setResult] = useState('');
  const [action, setAction] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [chain, setChain] = useState<{ ok: boolean; checked: number; brokenAtId?: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const latest = useRef(0);
  const load = useCallback(
    async (beforeId?: number) => {
      const mine = ++latest.current; // a slower, older response must not overwrite a newer filter
      setBusy(true);
      try {
        const q = new URLSearchParams({ limit: '50' });
        if (beforeId) q.set('beforeId', String(beforeId));
        if (result) q.set('result', result);
        if (action.trim()) q.set('action', action.trim().toLowerCase());
        const r = await api<{ entries: AuditEntry[]; nextBeforeId: number | null }>('GET', `/audit?${q}`);
        if (mine !== latest.current) return;
        setEntries((prev) => (beforeId ? [...prev, ...r.entries] : r.entries));
        setNext(r.nextBeforeId);
        setError(null);
      } catch (e) {
        if (mine === latest.current) setError(e);
      } finally {
        if (mine === latest.current) setBusy(false);
      }
    },
    [result, action],
  );

  useEffect(() => {
    // Debounced so typing in the action filter does not fire a request per keystroke.
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  async function verify() {
    setChain(null);
    try {
      setChain(await api('GET', '/audit/verify'));
    } catch (e) {
      setError(e);
    }
  }

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Append-only and hash-chained. Secrets are redacted before anything is written."
        actions={
          <button className="btn btn-secondary" onClick={verify}>
            Verify integrity
          </button>
        }
      />
      {chain && (
        <div className={`mb-4 rounded-lg px-3 py-2 text-sm ${chain.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`} data-testid="chain-result">
          {chain.ok ? `Hash chain intact across ${chain.checked} entries.` : `Hash chain BROKEN at entry #${chain.brokenAtId}. The log was altered outside the controller.`}
        </div>
      )}
      <ErrorNote error={error} />
      <div className="mb-4 flex flex-wrap gap-3">
        <select className="input w-auto" value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result filter">
          <option value="">All results</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
          <option value="denied">Denied</option>
        </select>
        <input
          className="input w-64"
          placeholder="Action prefix, e.g. auth.login"
          value={action}
          onChange={(e) => setAction(e.target.value.replace(/[^a-zA-Z0-9_.]/g, ''))}
          aria-label="Action filter"
        />
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3 font-medium">#</th>
              <th className="px-4 py-3 font-medium">Time</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Result</th>
              <th className="px-4 py-3 font-medium">IP</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {entries.map((e) => (
              <Fragment key={e.id}>
                <tr className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(open === e.id ? null : e.id)} data-testid="audit-row">
                  <td className="px-4 py-2 font-mono text-xs text-slate-500">
                    <button type="button" className="underline-offset-2 hover:underline" aria-expanded={open === e.id} aria-label={`Details of audit entry ${e.id}`}>
                      {e.id}
                    </button>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2">{formatTime(e.occurredAt)}</td>
                  <td className="px-4 py-2 font-mono text-xs">{e.action}</td>
                  <td className="px-4 py-2">{e.actorType}</td>
                  <td className="px-4 py-2">
                    <Badge tone={RESULT_TONE[e.result]}>{e.result}</Badge>
                  </td>
                  <td className="px-4 py-2 font-mono text-xs">{e.ip ?? '—'}</td>
                </tr>
                {open === e.id && (
                  <tr className="bg-slate-50">
                    <td colSpan={6} className="px-4 py-3">
                      <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs text-slate-700">
                        {JSON.stringify({ target: e.targetType ? `${e.targetType}:${e.targetId}` : null, actorId: e.actorId, requestId: e.requestId, details: e.details }, null, 2)}
                      </pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {!busy && entries.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                  No entries match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex justify-center">
        {busy ? (
          <Spinner className="h-5 w-5 text-slate-400" />
        ) : (
          next && (
            <button className="btn btn-secondary" onClick={() => void load(next)}>
              Load older entries
            </button>
          )
        )}
      </div>
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { IvrRunView } from '../../api-voice';
import { Badge, EmptyState, formatTime, Loading, LoadFailed, TableWrap } from '../../ui';

const OUTCOMES = ['transferred', 'ai', 'hangup', 'caller_hangup', 'error', 'limit', 'translation'] as const;
const TONE: Record<string, 'green' | 'blue' | 'gray' | 'red' | 'amber'> = { transferred: 'green', ai: 'blue', translation: 'blue', hangup: 'gray', caller_hangup: 'gray', error: 'red', limit: 'amber' };

/** Recent IVR runs of the flow. The path lists node ids only; key presses are never stored. */
export function RunsTab({ flowId }: { flowId: string }) {
  const [outcome, setOutcome] = useState('');
  const [rows, setRows] = useState<IvrRunView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(
    async (cursor: string | null) => {
      const mine = ++seq.current;
      setLoading(true);
      try {
        const qs = new URLSearchParams({ flowId, limit: '25' });
        if (outcome) qs.set('outcome', outcome);
        if (cursor) qs.set('cursor', cursor);
        const r = await api<{ runs: IvrRunView[]; nextCursor: string | null }>('GET', `/ivr/runs?${qs}`);
        if (mine !== seq.current) return;
        setRows((p) => (cursor && p ? [...p, ...r.runs] : r.runs));
        setNext(r.nextCursor);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(e);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [flowId, outcome],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div data-testid="ivr-runs">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="run-outcome">
            Outcome
          </label>
          <select id="run-outcome" className="input" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">All</option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o.replace('_', ' ')}
              </option>
            ))}
          </select>
        </div>
        <button className="btn btn-secondary" onClick={() => void load(null)}>
          Refresh
        </button>
      </div>
      {loading && !rows ? (
        <Loading />
      ) : error && !rows ? (
        <LoadFailed error={error} onRetry={() => void load(null)} />
      ) : (rows ?? []).length === 0 ? (
        <EmptyState testId="runs-empty">No calls have used this flow{outcome ? ' with that outcome' : ' yet'}. Runs are kept for 180 days.</EmptyState>
      ) : (
        <>
          <TableWrap>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Started</th>
                  <th className="pr-3">Version</th>
                  <th className="pr-3">Outcome</th>
                  <th className="pr-3">Steps</th>
                  <th className="pr-3">Language</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows!.map((r) => (
                  <tr key={r.sessionId} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 text-xs">{formatTime(r.startedAt)}</td>
                    <td className="pr-3">{r.version === 0 ? 'draft test' : `v${r.version}`}</td>
                    <td className="pr-3">{r.outcome ? <Badge tone={TONE[r.outcome] ?? 'gray'}>{r.outcome.replace('_', ' ')}</Badge> : <Badge tone="blue">in progress</Badge>}</td>
                    <td className="pr-3">{r.steps}</td>
                    <td className="pr-3 font-mono text-xs">{r.lang}</td>
                    <td className="text-right">
                      <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setOpen(open === r.sessionId ? null : r.sessionId)}>
                        {open === r.sessionId ? 'Hide path' : 'Path'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {open && (
            <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm" data-testid="run-path">
              {(() => {
                const r = rows!.find((x) => x.sessionId === open)!;
                return (
                  <>
                    {r.error && <div className="mb-2 text-rose-700">Error: {r.error}</div>}
                    <ol className="list-decimal space-y-0.5 pl-5">
                      {r.path.map((p, i) => (
                        <li key={i}>
                          <span className="font-mono text-xs">{p.node}</span> <span className="text-slate-500">{p.type}</span>
                        </li>
                      ))}
                    </ol>
                    <a className="mt-2 inline-block text-sky-700 underline" href="#/calls/history">
                      Open the Calls page
                    </a>
                  </>
                );
              })()}
            </div>
          )}
          {next && (
            <button className="btn btn-secondary mt-3" disabled={loading} onClick={() => void load(next)}>
              Load more
            </button>
          )}
        </>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, listOf } from '../../api';
import type { AiSessionView } from '../../api-voice';
import { Badge, EmptyState, formatTime, Loading, LoadFailed, TableWrap } from '../../ui';

const TONE = { starting: 'amber', active: 'green', handing_over: 'blue', ended: 'gray', failed: 'red' } as const;

export function SessionsTable({ kind, onOpen, poll, pageSize = 25 }: { kind: 'voice_agent' | 'translator'; onOpen?: (s: AiSessionView) => void; poll?: boolean; pageSize?: number }) {
  const [state, setState] = useState('');
  const [rows, setRows] = useState<AiSessionView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const path = kind === 'voice_agent' ? '/ai/sessions' : '/ai/translation-sessions';

  const load = useCallback(
    async (cursor: string | null, background = false) => {
      const mine = ++seq.current;
      if (!background) setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: String(pageSize) });
        if (state) qs.set('state', state);
        if (cursor) qs.set('cursor', cursor);
        const r = await api<unknown>('GET', `${path}?${qs}`);
        if (mine !== seq.current) return;
        const list = listOf<AiSessionView>(r, 'sessions');
        setRows((p) => (cursor && p ? [...p, ...list] : list));
        setNext(r && typeof r === 'object' && 'nextCursor' in r ? ((r as { nextCursor: string | null }).nextCursor ?? null) : null);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(e);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [path, state, pageSize],
  );
  useEffect(() => {
    void load(null);
  }, [load]);
  useEffect(() => {
    if (!poll) return;
    const t = setInterval(() => void load(null, true), 5000);
    return () => clearInterval(t);
  }, [poll, load]);

  const noun = kind === 'voice_agent' ? 'AI agent sessions' : 'translation sessions';
  return (
    <div data-testid={`sessions-${kind}`}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor={`st-${kind}`}>
            State
          </label>
          <select id={`st-${kind}`} className="input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="ended">Ended</option>
            <option value="failed">Failed</option>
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
        <EmptyState testId={`sessions-empty-${kind}`}>No {noun}{state ? ' with that state' : ' yet'}. They appear here once a call has used an {kind === 'voice_agent' ? 'AI agent' : 'translator'}.</EmptyState>
      ) : (
        <>
          <TableWrap>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Started</th>
                  <th className="pr-3">{kind === 'voice_agent' ? 'Agent' : 'Translator'}</th>
                  <th className="pr-3">State</th>
                  <th className="pr-3">Pipeline</th>
                  <th className="pr-3">Turn delay p50 / p95</th>
                  <th className="pr-3">Ended because</th>
                  {onOpen && <th />}
                </tr>
              </thead>
              <tbody>
                {rows!.map((s) => (
                  <tr key={s.id} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 text-xs">{formatTime(s.startedAt)}</td>
                    <td className="pr-3">
                      {s.agentName} <span className="text-xs text-slate-500">v{s.version}</span>
                    </td>
                    <td className="pr-3">
                      <Badge tone={TONE[s.state]}>{s.state.replace('_', ' ')}</Badge>
                      {s.fallbackUsed && <div className="mt-1 text-xs text-amber-700">fallback used</div>}
                    </td>
                    <td className="pr-3 text-xs">{s.pipeline}</td>
                    <td className="pr-3 text-xs">
                      {s.metrics.latencyP50Ms ?? '-'} / {s.metrics.latencyP95Ms ?? '-'} ms
                    </td>
                    <td className="pr-3 text-xs">{s.endReason ?? (s.error ? s.error.code : '-')}</td>
                    {onOpen && (
                      <td className="text-right">
                        <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onOpen(s)}>
                          Details
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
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

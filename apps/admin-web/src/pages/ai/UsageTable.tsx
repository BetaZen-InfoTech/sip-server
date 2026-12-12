import { useMemo, useState } from 'react';
import { api } from '../../api';
import type { AiUsageCounters, AiUsageRow } from '../../api-voice';
import { EmptyState, Loading, LoadFailed, TableWrap } from '../../ui';
import { useResource } from '../applications/hooks';

type GroupBy = 'day' | 'provider' | 'agent' | 'app';
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);

export function UsageTable({ names }: { names: { providers: Record<string, string>; agents: Record<string, string>; apps: Record<string, string> } }) {
  const [from, setFrom] = useState(daysAgo(6));
  const [to, setTo] = useState(today());
  const [groupBy, setGroupBy] = useState<GroupBy>('day');
  const res = useResource(() => api<{ rows: AiUsageRow[]; totals: AiUsageCounters & { sessions: number } }>('GET', `/ai/usage?from=${from}&to=${to}&groupBy=${groupBy === 'day' ? 'owner' : groupBy}`), [from, to, groupBy]);
  const bad = from > to;
  const rows = res.data?.rows ?? [];
  const estimated = rows.some((r) => r.estimatedCost);
  const label = useMemo(
    () => (r: AiUsageRow) => (groupBy === 'day' ? r.day : groupBy === 'provider' ? (names.providers[r.providerId ?? ''] ?? r.providerId ?? '-') : groupBy === 'agent' ? (names.agents[r.agentId ?? ''] ?? r.agentId ?? '-') : r.appId ? (names.apps[r.appId] ?? r.appId) : 'Owner'),
    [groupBy, names],
  );

  return (
    <div data-testid="ai-usage">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="usage-from">
            From
          </label>
          <input id="usage-from" className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="usage-to">
            To
          </label>
          <input id="usage-to" className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="usage-group">
            Group by
          </label>
          <select id="usage-group" className="input" value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
            <option value="day">Day</option>
            <option value="provider">Provider</option>
            <option value="agent">Agent</option>
            <option value="app">Application</option>
          </select>
        </div>
      </div>
      {bad ? (
        <div className="text-sm text-rose-700">The start date is after the end date.</div>
      ) : res.loading && !res.data ? (
        <Loading />
      ) : res.error && !res.data ? (
        <LoadFailed error={res.error} onRetry={() => void res.reload()} />
      ) : rows.length === 0 ? (
        <EmptyState testId="usage-empty">No AI usage in this period.</EmptyState>
      ) : (
        <>
          <TableWrap>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">{groupBy === 'day' ? 'Day' : groupBy === 'app' ? 'Application' : groupBy[0]!.toUpperCase() + groupBy.slice(1)}</th>
                  <th className="pr-3">Sessions</th>
                  <th className="pr-3">Audio in / out (min)</th>
                  <th className="pr-3">Tokens in / out</th>
                  <th className="pr-3">Speech chars</th>
                  <th className="pr-3">Transcribed (min)</th>
                  <th className="pr-3">Translated chars</th>
                  {estimated && <th>Estimate*</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${label(r)}-${i}`} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3">{label(r)}</td>
                    <td className="pr-3">{r.sessions}</td>
                    <td className="pr-3">
                      {(r.audioInMs / 60000).toFixed(1)} / {(r.audioOutMs / 60000).toFixed(1)}
                    </td>
                    <td className="pr-3">
                      {r.inputTokens} / {r.outputTokens}
                    </td>
                    <td className="pr-3">{r.ttsChars}</td>
                    <td className="pr-3">{(r.sttMs / 60000).toFixed(1)}</td>
                    <td className="pr-3">{r.translateChars}</td>
                    {estimated && <td>{r.estimatedCost ? `${r.estimatedCost.amount} ${r.estimatedCost.currency}` : '-'}</td>}
                  </tr>
                ))}
                {res.data && (
                  <tr className="border-t-2 border-slate-300 font-medium">
                    <td className="py-1.5 pr-3">Total</td>
                    <td className="pr-3">{res.data.totals.sessions}</td>
                    <td className="pr-3">
                      {(res.data.totals.audioInMs / 60000).toFixed(1)} / {(res.data.totals.audioOutMs / 60000).toFixed(1)}
                    </td>
                    <td className="pr-3">
                      {res.data.totals.inputTokens} / {res.data.totals.outputTokens}
                    </td>
                    <td className="pr-3">{res.data.totals.ttsChars}</td>
                    <td className="pr-3">{(res.data.totals.sttMs / 60000).toFixed(1)}</td>
                    <td className="pr-3">{res.data.totals.translateChars}</td>
                    {estimated && <td />}
                  </tr>
                )}
              </tbody>
            </table>
          </TableWrap>
          {estimated && <p className="mt-2 text-xs text-slate-500">*Estimate from owner-entered rates. It is not an invoice; the provider's bill is authoritative. Providers without rates show a dash.</p>}
        </>
      )}
    </div>
  );
}

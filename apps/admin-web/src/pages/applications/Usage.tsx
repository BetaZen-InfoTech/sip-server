import { useState } from 'react';
import { api, type ApplicationDetail, type UsageReport } from '../../api';
import { EmptyState, formatDuration, Loading, LoadFailed, TableWrap } from '../../ui';
import { useResource } from './hooks';

function range(days: number): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  const d = (x: Date) => x.toISOString().slice(0, 10);
  return { from: d(from), to: d(to) };
}

export function Usage({ app }: { app: ApplicationDetail }) {
  const [days, setDays] = useState(7);
  const r = range(days);
  const usage = useResource(() => api<UsageReport>('GET', `/applications/${app.id}/usage?from=${r.from}&to=${r.to}`), [app.id, days]);

  return (
    <section className="card p-5" data-testid="app-usage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Usage</h3>
        <div className="flex gap-2">
          <select className="input max-w-[10rem]" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
          </select>
          <button type="button" className="btn btn-secondary" onClick={() => void usage.reload(true)}>
            Refresh
          </button>
        </div>
      </div>
      <p className="mt-1 text-sm text-slate-600">Counts only; billing amounts arrive in Phase 12. Request counters may lag by up to 10 seconds. Days are UTC days.</p>
      {usage.loading && !usage.data ? (
        <Loading />
      ) : usage.error && !usage.data ? (
        <LoadFailed error={usage.error} onRetry={() => void usage.reload()} />
      ) : (
        <>
          {usage.data?.live && (
            <p className="mt-3 text-sm" data-testid="usage-live">
              Live now: <strong>{usage.data.live.activeCalls}</strong> active call(s), {usage.data.live.originating} starting, limit {usage.data.live.maxConcurrentCalls}. Voice accounts: {usage.data.live.voiceAccounts.count} of{' '}
              {usage.data.live.voiceAccounts.max}.
            </p>
          )}
          {(usage.data?.items ?? []).length === 0 ? (
            <div className="mt-3">
              <EmptyState testId="usage-empty">No usage recorded in this period. Counters appear as soon as the application calls the API or makes calls.</EmptyState>
            </div>
          ) : (
            <TableWrap>
              <table className="mt-3 w-full text-sm" data-testid="usage-table">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Day</th>
                    <th className="pr-3 text-right">API requests</th>
                    <th className="pr-3 text-right">Rate limited</th>
                    <th className="pr-3 text-right">Calls in</th>
                    <th className="pr-3 text-right">Calls out</th>
                    <th className="pr-3 text-right">Internal</th>
                    <th className="pr-3 text-right">Answered</th>
                    <th className="pr-3 text-right">Talk time</th>
                    <th className="pr-3 text-right">Webhooks ok</th>
                    <th className="pr-3 text-right">Webhook failures</th>
                    <th className="pr-3 text-right">Webhooks dead</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.data!.items.map((u) => (
                    <tr key={u.day} className="border-t border-slate-100" data-testid={`usage-${u.day}`}>
                      <td className="py-1.5 pr-3 font-mono text-xs">{u.day}</td>
                      <td className="pr-3 text-right">{u.apiRequests}</td>
                      <td className="pr-3 text-right">{u.apiRateLimited}</td>
                      <td className="pr-3 text-right">{u.callsInbound}</td>
                      <td className="pr-3 text-right">{u.callsOutbound}</td>
                      <td className="pr-3 text-right">{u.callsInternal}</td>
                      <td className="pr-3 text-right">{u.callsAnswered}</td>
                      <td className="pr-3 text-right">{formatDuration(u.talkSeconds)}</td>
                      <td className="pr-3 text-right">{u.webhookDelivered}</td>
                      <td className="pr-3 text-right">{u.webhookFailedAttempts}</td>
                      <td className="pr-3 text-right">{u.webhookDead}</td>
                    </tr>
                  ))}
                  {usage.data!.totals && (
                    <tr className="border-t-2 border-slate-200 font-medium" data-testid="usage-totals">
                      <td className="py-1.5 pr-3">Total</td>
                      <td className="pr-3 text-right">{usage.data!.totals.apiRequests ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.apiRateLimited ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.callsInbound ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.callsOutbound ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.callsInternal ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.callsAnswered ?? 0}</td>
                      <td className="pr-3 text-right">{formatDuration(usage.data!.totals.talkSeconds ?? 0)}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.webhookDelivered ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.webhookFailedAttempts ?? 0}</td>
                      <td className="pr-3 text-right">{usage.data!.totals.webhookDead ?? 0}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
    </section>
  );
}

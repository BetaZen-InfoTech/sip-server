import { useMemo } from 'react';
import { api, listOf } from '../../../api';
import type { AiAgentView, AiUsageCounters, AiUsageRow, AppAiPolicyView } from '../../../api-voice';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, LoadFailed, Loading } from '../../../ui';
import { AiPolicyTab } from '../../applications/AiPolicyTab';
import { useResource } from '../../applications/hooks';
import { fmtNum } from '../../ops-common';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const day = (offset = 0) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

/** AI agents and translators the application can use, its AI policy and how much of the daily budget is used. */
export default function AiIntegration({ appId, app }: SectionProps) {
  const agents = useResource(async () => listOf<AiAgentView>(await api('GET', `/ai/agents?appId=${encodeURIComponent(appId)}`), 'agents'), [appId]);
  const owner = useResource(async () => listOf<AiAgentView>(await api('GET', '/ai/agents?appId=null'), 'agents'), [appId]);
  const policy = useResource(() => api<AppAiPolicyView>('GET', `/applications/${encodeURIComponent(appId)}/ai-policy`), [appId]);
  const usage = useResource(async () => (await api<{ rows: AiUsageRow[]; totals: AiUsageCounters & { sessions: number } }>('GET', `/ai/usage?groupBy=app&from=${day(13)}&to=${day()}`)).rows.filter((r) => r.appId === appId), [appId]);

  const allowed = useMemo(() => new Set(policy.data?.allowedAgentIds ?? []), [policy.data]);
  const rows = useMemo(() => {
    const own = agents.data ?? [];
    const shared = (owner.data ?? []).filter((a) => allowed.has(a.id));
    return [...own.map((a) => ({ a, source: 'application' as const })), ...shared.map((a) => ({ a, source: 'owner' as const }))];
  }, [agents.data, owner.data, allowed]);
  type Row = (typeof rows)[number];

  const table = useClientTable<Row>(rows, {
    search: (r) => `${r.a.name} ${r.a.languages.join(' ')}`,
    filters: { kind: (r) => r.a.kind, state: (r) => (r.a.archived ? 'archived' : r.a.publishedVersion == null ? 'draft' : 'published') },
    pageSize: 10,
  });
  const cols: Column<Row>[] = [
    { id: 'name', header: 'Agent', cell: (r) => <span className="font-medium">{r.a.name}</span> },
    { id: 'kind', header: 'Type', cell: (r) => (r.a.kind === 'voice_agent' ? 'AI voice agent' : 'Translator') },
    { id: 'state', header: 'State', cell: (r) => (r.a.archived ? <Badge tone="gray">archived</Badge> : r.a.publishedVersion == null ? <Badge tone="amber">not published</Badge> : <Badge tone="green">v{r.a.publishedVersion}</Badge>) },
    { id: 'src', header: 'Owned by', hideBelow: 'sm', cell: (r) => (r.source === 'application' ? 'this application' : 'owner (shared)') },
    { id: 'langs', header: 'Languages', hideBelow: 'md', cell: (r) => <span className="text-xs">{r.a.languages.join(', ') || '-'}</span> },
    { id: 'allowed', header: 'May start it', cell: (r) => (allowed.has(r.a.id) ? <Badge tone="green">allowed</Badge> : <Badge tone="gray">not allowed</Badge>) },
    { id: 'issues', header: 'Checks', hideBelow: 'md', cell: (r) => (r.a.errorCount > 0 ? <Badge tone="red">{r.a.errorCount} error(s)</Badge> : r.a.warningCount > 0 ? <Badge tone="amber">{r.a.warningCount} warning(s)</Badge> : <Badge tone="green">clean</Badge>) },
  ];

  const today = (usage.data ?? []).filter((r) => r.day === day());
  const sum = (f: (r: AiUsageRow) => number) => today.reduce((n, r) => n + f(r), 0);
  const p = policy.data;
  const meters: { label: string; used: number; limit: number | null; unit: string }[] = p
    ? [
        { label: 'Tokens today', used: sum((r) => r.inputTokens + r.outputTokens), limit: p.maxTokensPerDay, unit: 'tokens' },
        { label: 'Speech characters today', used: sum((r) => r.ttsChars), limit: p.maxTtsCharsPerDay, unit: 'characters' },
        { label: 'Audio minutes today (heard + spoken)', used: Math.round(sum((r) => r.audioInMs + r.audioOutMs) / 60000), limit: p.maxAudioMinutesPerDay, unit: 'minutes' },
      ]
    : [];

  const usageCols: Column<AiUsageRow>[] = [
    { id: 'day', header: 'Day', cell: (r) => r.day },
    { id: 'sessions', header: 'Sessions', cell: (r) => r.sessions },
    { id: 'audio', header: 'Audio (min)', cell: (r) => fmtNum((r.audioInMs + r.audioOutMs) / 60000, 1) },
    { id: 'tokens', header: 'Tokens', cell: (r) => r.inputTokens + r.outputTokens },
    { id: 'tts', header: 'Speech chars', hideBelow: 'sm', cell: (r) => r.ttsChars },
    { id: 'cost', header: 'Est. cost', hideBelow: 'sm', cell: (r) => (r.estimatedCost ? `${r.estimatedCost.amount} ${r.estimatedCost.currency}` : '-') },
  ];

  return (
    <div className="space-y-6" data-testid="bizenly-ai">
      <section className="card p-5">
        <SectionHeader
          title="AI integration"
          help={
            <>
              <p>
                The application can start AI voice agents and live translation on its calls over the API (scopes <code>ai:manage</code> and <code>ai:control</code>) only as far as its AI policy allows. The application never sees provider keys; it uses
                the providers and agents you allow below. Daily limits stop new AI sessions when reached.
              </p>
              <p>
                Agents are built and published under <a className="underline" href="#/ai-agents">AI agents</a>; providers and their keys under <a className="underline" href="#/ai-providers">AI providers</a>. Costs are estimates from the rates you entered on the provider.
              </p>
            </>
          }
        />
        <h3 className="mb-2 font-medium">Agents and translators</h3>
        {(agents.loading && !agents.data) || (owner.loading && !owner.data) ? (
          <Loading />
        ) : agents.error && !agents.data ? (
          <LoadFailed error={agents.error} onRetry={() => void agents.reload()} />
        ) : rows.length === 0 ? (
          <EmptyState testId="ai-agents-empty">No agent belongs to this application and no owner agent is shared with it. Create one under AI agents, then allow it in the policy below.</EmptyState>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search agents" testId="ai-agents-search" />
              <FilterSelect label="Type" value={table.filters.kind ?? ''} options={[{ value: 'voice_agent', label: 'Voice agent' }, { value: 'translator', label: 'Translator' }]} onChange={(v) => table.setFilter('kind', v)} />
              <FilterSelect label="State" value={table.filters.state ?? ''} options={[{ value: 'published', label: 'Published' }, { value: 'draft', label: 'Not published' }, { value: 'archived', label: 'Archived' }]} onChange={(v) => table.setFilter('state', v)} />
            </div>
            <DataTable rows={table.rows} columns={cols} rowKey={(r) => r.a.id} testId="bizenly-ai-agents" empty="No agent matches." />
            <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
          </>
        )}
      </section>

      <section className="card p-5" data-testid="ai-budget">
        <h3 className="mb-2 font-medium">Daily budget</h3>
        {policy.loading && !p ? (
          <Loading />
        ) : policy.error && !p ? (
          <LoadFailed error={policy.error} onRetry={() => void policy.reload()} />
        ) : p ? (
          <>
            <p className="mb-3 text-sm text-slate-600">
              AI is {p.enabled ? <Badge tone="green">allowed</Badge> : <Badge tone="gray">off</Badge>} for this application; up to {p.maxConcurrent} AI call(s) at once; outbound AI calls {p.outboundAiAllowed ? 'allowed' : 'not allowed'}.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {meters.map((m) => {
                const pct = m.limit ? Math.min(100, Math.round((m.used / m.limit) * 100)) : null;
                return (
                  <div key={m.label} className="rounded-lg border border-slate-200 p-3">
                    <div className="text-xs text-slate-500">{m.label}</div>
                    <div className="text-lg font-semibold">
                      {m.used.toLocaleString()} <span className="text-sm font-normal text-slate-500">/ {m.limit ? `${m.limit.toLocaleString()} ${m.unit}` : 'no limit'}</span>
                    </div>
                    {pct !== null && (
                      <div className="mt-1 h-2 rounded bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={m.label}>
                        <div className={`h-2 rounded ${pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        <h4 className="mb-2 mt-5 text-sm font-medium">Last 14 days</h4>
        {usage.loading && !usage.data ? (
          <Loading />
        ) : usage.error && !usage.data ? (
          <LoadFailed error={usage.error} onRetry={() => void usage.reload()} />
        ) : (usage.data ?? []).length === 0 ? (
          <EmptyState testId="ai-usage-empty">No AI usage was recorded for this application in the last 14 days.</EmptyState>
        ) : (
          <DataTable rows={usage.data ?? []} columns={usageCols} rowKey={(r) => `${r.day}-${r.agentId}-${r.providerId}`} testId="bizenly-ai-usage" empty="No usage." />
        )}
      </section>

      <AiPolicyTab app={app} />
    </div>
  );
}

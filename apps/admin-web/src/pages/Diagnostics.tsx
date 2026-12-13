import { useEffect, useState } from 'react';
import { api, ApiFailure } from '../api';
import { type DiagCatalogItem, type DiagCategory, type DiagnosticRunView, type DiagResult, type DiagStatus } from '../api-p15';
import { pageExists } from '../nav';
import { Badge, ErrorNote, Loading, PageHeader, Spinner, formatTime } from '../ui';
import { FilterSelect, SearchBox, useClientTable } from '../table';
import { Gate, Info, LoadMore, Section, downloadFile, useAction, useLoad, usePaged } from './ops-common';

const CATEGORIES: { id: DiagCategory; label: string }[] = [
  { id: 'network', label: 'Network' }, { id: 'dns', label: 'DNS' }, { id: 'certificate', label: 'Certificates' }, { id: 'sip', label: 'SIP' },
  { id: 'media', label: 'Media' }, { id: 'api', label: 'API' }, { id: 'storage', label: 'Storage' }, { id: 'security', label: 'Security' },
];
const TONE: Record<DiagStatus, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = { pass: 'green', warn: 'amber', fail: 'red', skipped: 'gray', blocked: 'amber' };
const LABEL: Record<DiagStatus, string> = { pass: 'Pass', warn: 'Warning', fail: 'Fail', skipped: 'Skipped', blocked: 'BLOCKED' };

function ResultRow({ r }: { r: DiagResult }) {
  return (
    <li className="py-3" data-testid={`diag-${r.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={TONE[r.status]}>{LABEL[r.status]}</Badge>
        <span className="font-medium">{r.title}</span>
        {r.critical && <span className="text-xs text-slate-400">critical</span>}
        <span className="text-xs text-slate-400">{r.durationMs} ms</span>
      </div>
      <p className="mt-1 break-words text-sm text-slate-700">{r.evidence}</p>
      <p className="mt-1 text-xs text-slate-500">{r.explanation}</p>
      {r.fix && r.status !== 'pass' && (
        <p className="mt-1 text-sm text-sky-800">
          What to do: {r.fix.text}
          {r.fix.page && pageExists(r.fix.page.replace(/^#\//, '').split('/')[0] ?? '') && <a className="ml-2 underline" href={r.fix.page}>Open the page</a>}
          {r.fix.runbook && <a className="ml-2 underline" href={`#/docs/${r.fix.runbook}`}>Runbook</a>}
        </p>
      )}
    </li>
  );
}

function RunResults({ run }: { run: DiagnosticRunView }) {
  const t = useClientTable(run.results, { search: (r) => `${r.title} ${r.evidence}`, filters: { status: (r) => r.status }, pageSize: 200 });
  const grouped = CATEGORIES.map((c) => ({ ...c, items: t.rows.filter((r) => r.category === c.id) })).filter((g) => g.items.length > 0);
  const s = run.summary;
  return (
    <div data-testid="diag-run">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={run.state === 'running' ? 'blue' : run.state === 'failed' ? 'red' : run.criticalFailures ? 'red' : 'green'}>{run.state === 'running' ? 'running' : run.state === 'failed' ? 'run failed' : run.criticalFailures ? `${run.criticalFailures} critical` : 'no critical failure'}</Badge>
        {run.state === 'running' && <Spinner className="h-4 w-4 text-slate-400" />}
        <span data-testid="diag-summary">{s.pass} pass, {s.warn} warning, {s.fail} fail, {s.blocked} blocked, {s.skipped} skipped</span>
        <span className="text-xs text-slate-400">started {formatTime(run.startedAt)}</span>
        {run.state !== 'running' && <button type="button" className="btn btn-secondary px-3 py-1" onClick={() => void downloadFile(`/diagnostics/runs/${run.id}/report`, 'betazen-diagnostics.json')}>Download report</button>}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search results" />
        <FilterSelect label="Status" value={t.filters.status ?? ''} options={(Object.keys(LABEL) as DiagStatus[]).map((v) => ({ value: v, label: LABEL[v] }))} onChange={(v) => t.setFilter('status', v)} />
      </div>
      {grouped.length === 0 && <p className="text-sm text-slate-600">{run.state === 'running' ? 'Waiting for the first results…' : 'No results match.'}</p>}
      {grouped.map((g) => (
        <Section key={g.id} title={g.label} testId={`diag-cat-${g.id}`}>
          <ul className="divide-y divide-slate-100">{g.items.map((r) => <ResultRow key={r.id} r={r} />)}</ul>
        </Section>
      ))}
    </div>
  );
}

export function Diagnostics() {
  const catalog = useLoad<{ tests: DiagCatalogItem[] }>('/diagnostics/tests');
  const start = useAction();
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<DiagnosticRunView | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const history = usePaged<Omit<DiagnosticRunView, 'results'>>('/diagnostics/runs', { limit: 10 });

  useEffect(() => {
    if (!runId) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api<DiagnosticRunView>('GET', `/diagnostics/runs/${runId}`, undefined, { background: true });
        if (stop) return;
        setRun(r);
        setLoadError(null);
        if (r.state === 'running') timer = setTimeout(poll, 2000);
        else void history.reload();
      } catch (e) {
        if (stop) return;
        setLoadError(e);
        // A permanent 4xx (run deleted, route gone) will not heal: stop, except 429 which is retried.
        if (e instanceof ApiFailure && e.status >= 400 && e.status < 500 && e.status !== 429) return;
        timer = setTimeout(poll, 5000);
      }
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  async function begin(categories?: DiagCategory[]) {
    const r = await start.run(() => api<DiagnosticRunView>('POST', '/diagnostics/runs', categories ? { categories } : {}));
    if (r) { setRun(r); setRunId(r.id); }
  }
  const running = run?.state === 'running';

  return (
    <>
      <PageHeader title="Diagnostics" description="Real tests of this server's network, DNS, certificates, SIP, media, API, storage and security. Each result says what it proves and what to do." actions={
        <button type="button" className="btn btn-primary" disabled={start.busy || running} onClick={() => void begin()}>{(start.busy || running) && <Spinner />}Run all</button>
      } />
      <ErrorNote error={start.error} />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Run one category">
        {CATEGORIES.map((c) => (
          <button key={c.id} type="button" className="btn btn-secondary px-3 py-1" disabled={start.busy || running} onClick={() => void begin([c.id])}>{c.label}</button>
        ))}
      </div>
      <Info>Tests use this server's loopback, fixed public hosts (Let's Encrypt) and the latest snapshots. Results marked BLOCKED need something from you, for example a trunk or an SMTP account.</Info>
      {run ? (
        <>
          <ErrorNote error={loadError} />
          <RunResults run={run} />
        </>
      ) : (
        <div data-testid="diag-empty" className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600">No run yet in this view. Press "Run all", or open an earlier run below.</div>
      )}
      <Section title="Catalog" hint="What each test checks.">
        <Gate state={catalog}>{({ tests: items }) => (
          <details>
            <summary className="cursor-pointer text-sm text-sky-800">{items.length} tests</summary>
            <ul className="mt-2 space-y-1 text-sm">{items.map((i) => <li key={i.id}><span className="font-mono text-xs">{i.id}</span> {i.title}{i.critical ? ' (critical)' : ''}</li>)}</ul>
          </details>
        )}</Gate>
      </Section>
      <Section title="History" testId="diag-history">
        {history.items === null ? (history.error ? <Gate state={{ ...history, data: null }}>{() => null}</Gate> : <Loading />) : history.items.length === 0 ? (
          <p className="text-sm text-slate-600">No earlier runs.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {history.items.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>{formatTime(h.startedAt)} · {h.summary.pass} pass, {h.summary.fail} fail, {h.summary.warn} warning{h.criticalFailures ? ` · ${h.criticalFailures} critical` : ''}</span>
                <button type="button" className="btn btn-secondary px-3 py-1" onClick={() => { setRun(null); setRunId(h.id); }}>Open</button>
              </li>
            ))}
          </ul>
        )}
        <LoadMore hasMore={history.hasMore} onMore={() => void history.loadMore()} busy={history.more.busy} error={history.more.error} />
      </Section>
    </>
  );
}

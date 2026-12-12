import { useState } from 'react';
import { api, type Job } from '../../api';
import { type ServiceView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../table';
import { Badge } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, useAction } from '../ops-common';
import { JobLog } from '../Jobs';
import { useServerOverview } from './Overview';
import { errCode } from './util';

const PHRASE: Record<string, string> = { restart: 'RESTART ASTERISK', stop: 'STOP ASTERISK' };

/** Services from the fixed allowlist. Only the actions the server allows are offered. */
export function Services() {
  const state = useServerOverview();
  return <Gate state={state}>{(o) => <ServicesTable rows={o.services} reload={() => void state.reload()} />}</Gate>;
}

function ServicesTable({ rows, reload }: { rows: ServiceView[]; reload: () => void }) {
  const withStepUp = useStepUp();
  const act = useAction();
  const [pending, setPending] = useState<{ svc: ServiceView; action: string } | null>(null);
  const [callsActive, setCallsActive] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);

  async function confirm(typed: string) {
    if (!pending) return;
    const body = callsActive ? { force: true, confirm: typed } : {};
    const r = await act.run(async () => {
      try {
        return await withStepUp(() => api<{ job: Job }>('POST', `/server/services/${pending.svc.unit}/${pending.action}`, body));
      } catch (e) {
        if (errCode(e) === 'active_calls') setCallsActive(true);
        throw e;
      }
    });
    if (r) {
      setJobId(r.job.id);
      setPending(null);
      setCallsActive(false);
      reload();
    }
  }
  // The server answers 409 active_calls when calls are connected: then the typed phrase is required.
  const needPhrase = callsActive;

  const t = useClientTable(rows, {
    search: (r) => `${r.unit} ${r.label}`,
    filters: { state: (r) => r.state },
    pageSize: 15,
    sorters: { unit: (r) => r.unit, state: (r) => r.state },
    initialSort: { id: 'unit', dir: 'asc' },
  });
  const cols: Column<ServiceView>[] = [
    { id: 'unit', header: 'Service', sort: (r) => r.unit, cell: (r) => (<><div className="font-medium">{r.label}</div><div className="font-mono text-xs text-slate-500">{r.unit}</div></>) },
    { id: 'state', header: 'State', sort: (r) => r.state, cell: (r) => <Badge tone={r.state === 'active' ? 'green' : r.state === 'unknown' ? 'gray' : 'red'}>{r.state}</Badge> },
    { id: 'enabled', header: 'At boot', hideBelow: 'sm', cell: (r) => (r.enabled === null ? '—' : r.enabled ? 'enabled' : 'disabled') },
    { id: 'version', header: 'Version', hideBelow: 'md', cell: (r) => <span className="font-mono text-xs">{r.version ?? '—'}</span> },
    { id: 'impact', header: 'Impact', hideBelow: 'md', cell: (r) => <span className="text-xs text-slate-600">{r.impact}</span> },
    {
      id: 'actions',
      header: 'Actions',
      cell: (r) =>
        r.actions.length === 0 ? (
          <span className="text-xs text-slate-400">console only</span>
        ) : (
          <div className="flex flex-wrap gap-1">
            {r.actions.map((a) => (
              <button key={a} type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} aria-label={`${a} ${r.unit}`} onClick={() => { act.clear(); setCallsActive(false); setPending({ svc: r, action: a }); }}>
                {a}
              </button>
            ))}
          </div>
        ),
    },
  ];
  const states = [...new Set(rows.map((r) => r.state))].map((s) => ({ value: s, label: s }));
  return (
    <Section title="Services" hint="MongoDB and the privileged agent cannot be controlled from the panel. Use the server console for them." testId="services">
      <div className="mb-3 flex flex-wrap gap-2">
        <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search services" />
        <FilterSelect label="State" value={t.filters.state ?? ''} options={states} onChange={(v) => t.setFilter('state', v)} />
      </div>
      <DataTable rows={t.rows} columns={cols} rowKey={(r) => r.unit} sort={t.sort} onSort={t.setSort} empty="No services match." testId="services-table" />
      <Pagination page={t.page} pageCount={t.pageCount} onPage={t.setPage} />
      {pending && (
        <ConfirmPanel
          title={`${pending.action} ${pending.svc.unit}`}
          confirmLabel={`Run ${pending.action}`}
          danger={pending.svc.unit === 'asterisk' || pending.svc.unit === 'betazen-api'}
          phrase={needPhrase ? PHRASE[pending.action] : undefined}
          busy={act.busy}
          error={act.error}
          onCancel={() => { setPending(null); setCallsActive(false); act.clear(); }}
          onConfirm={(typed) => void confirm(typed)}
          testId="service-confirm"
        >
          {pending.svc.impact}
          {needPhrase && <Info tone="warn">Calls are connected right now. Continuing ends them. Type the phrase to confirm.</Info>}
        </ConfirmPanel>
      )}
      {jobId && <JobLog id={jobId} onFinished={reload} />}
    </Section>
  );
}

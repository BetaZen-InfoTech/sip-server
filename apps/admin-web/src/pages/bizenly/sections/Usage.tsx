import { useMemo, useState } from 'react';
import { bzRes, type BzUsageLevel, type BzUsageReport } from '../../../api-bizenly';
import { DataTable, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, ErrorNote, Field, formatTime, Spinner } from '../../../ui';
import { useAction } from '../../applications/hooks';
import { Section, Stat } from '../../ops-common';
import { SectionHeader } from '../common';
import { saveText } from '../download';
import { daysAgoUtc, fmtMicros, fmtSeconds, num, toCsv, todayUtc, useCursorList } from '../res-common';
import type { SectionProps } from '../types';

type Series = BzUsageReport['calls']['series'][number];
type BillRow = BzUsageReport['billing']['rows'][number];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Calls and billing per workstation, agency or application, daily or monthly, with CSV export of the rows on screen. */
export default function Usage({ appId }: SectionProps) {
  const act = useAction();
  const [level, setLevel] = useState<BzUsageLevel>('workstation');
  const [granularity, setGranularity] = useState<'daily' | 'monthly'>('daily');
  const [from, setFrom] = useState(daysAgoUtc(29));
  const [to, setTo] = useState(todayUtc());
  const [period, setPeriod] = useState(todayUtc().slice(0, 7));
  const [agencyId, setAgencyId] = useState('');
  const [workstationId, setWorkstationId] = useState('');
  const [report, setReport] = useState<BzUsageReport | null>(null);
  const [shown, setShown] = useState<string>('');
  const [problem, setProblem] = useState<string | null>(null);

  const agencies = useCursorList((cursor) => bzRes.agencies(appId, `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [appId]);
  const workstations = useCursorList((cursor) => bzRes.workstations(appId, `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [appId]);

  function validate(): string | null {
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) return 'Enter the dates as YYYY-MM-DD.';
    if (from > to) return 'The start date must not be after the end date.';
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 400) return 'The range can span at most 400 days.';
    if (!PERIOD_RE.test(period)) return 'Enter the billing month as YYYY-MM.';
    return null;
  }

  async function load() {
    const v = validate();
    setProblem(v);
    if (v) return;
    const q = new URLSearchParams({ level, granularity, from, to, period });
    if (agencyId && level !== 'application') q.set('agencyId', agencyId);
    if (workstationId && level === 'workstation') q.set('workstationId', workstationId);
    const r = await act.run(() => bzRes.usage(appId, `?${q.toString()}`));
    if (r) {
      setReport(r);
      setShown(`${r.level}, ${r.granularity}, ${r.from} to ${r.to}`);
    }
  }

  const rows = report?.calls.series ?? [];
  const table = useClientTable<Series>(rows, {
    search: (s) => `${s.key ?? ''} ${s.label ?? ''} ${s.bucket}`,
    pageSize: 20,
    initialSort: { id: 'bucket', dir: 'desc' },
    sorters: { bucket: (s) => s.bucket, key: (s) => (s.label ?? s.key ?? '').toLowerCase(), calls: (s) => s.calls, talk: (s) => s.talkSeconds },
  });
  const billRows = report?.billing.rows ?? [];
  const keyLabel = (k: string | null, l: string | null) => l ?? k ?? '(not attributed)';
  const columns: Column<Series>[] = useMemo(
    () => [
      { id: 'bucket', header: report?.granularity === 'monthly' ? 'Month' : 'Day', sort: (s) => s.bucket, cell: (s) => <span className="font-mono text-xs">{s.bucket}</span> },
      { id: 'key', header: level === 'agency' ? 'Agency' : level === 'application' ? 'Application' : 'Workstation', sort: (s) => s.label ?? s.key ?? '', cell: (s) => keyLabel(s.key, s.label) },
      { id: 'calls', header: 'Calls', sort: (s) => s.calls, cell: (s) => num(s.calls) },
      { id: 'in', header: 'Inbound', hideBelow: 'sm', cell: (s) => num(s.inbound) },
      { id: 'out', header: 'Outbound', hideBelow: 'sm', cell: (s) => num(s.outbound) },
      { id: 'int', header: 'Internal', hideBelow: 'md', cell: (s) => num(s.internal) },
      { id: 'ans', header: 'Answered', cell: (s) => num(s.answered) },
      { id: 'talk', header: 'Talk time', sort: (s) => s.talkSeconds, cell: (s) => fmtSeconds(s.talkSeconds) },
    ],
    [report?.granularity, level],
  );

  const exportCalls = () => {
    if (!report) return;
    saveText(`bizenly-usage-${report.level}-${report.granularity}-${report.from}_${report.to}.csv`, toCsv(['bucket', 'key', 'label', 'calls', 'inbound', 'outbound', 'internal', 'answered', 'talk_seconds'], rows.map((s) => [s.bucket, s.key, s.label, s.calls, s.inbound, s.outbound, s.internal, s.answered, s.talkSeconds])), 'text/csv');
  };
  const exportBilling = () => {
    if (!report) return;
    saveText(
      `bizenly-billing-${report.level}-${report.billing.period}.csv`,
      toCsv(['period', 'key', 'label', 'currency', 'price', 'cost', 'units'], billRows.map((b) => [report.billing.period, b.key, b.label, b.currency, fmtPlain(b.priceMicros), fmtPlain(b.costMicros), b.units])),
      'text/csv',
    );
  };

  return (
    <section className="card p-5" data-testid="bizenly-usage">
      <SectionHeader
        title="Usage and billing"
        help={
          <>
            <p>
              Calls and talk time are counted from the finished call records of this application's tenants, grouped by workstation, agency or the whole application. Billing rows come from the rating of the same calls with the price card of this
              application for the chosen month. Choose the level and the period, then press "Show".
            </p>
            <p>
              <strong>Automatic:</strong> counting, rating and the monthly statements. <strong>Yours:</strong> issuing and settling invoices with the customer. The CSV export contains exactly the rows on this page; nothing else is sent anywhere. Amounts
              are shown in the currency of the price card.
            </p>
          </>
        }
      />
      <form
        className="mb-4 grid gap-x-4 sm:grid-cols-3 lg:grid-cols-4"
        aria-label="Usage filters"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
        data-testid="usage-form"
      >
        <Field label="Level">
          <select className="input" value={level} onChange={(e) => { setLevel(e.target.value as BzUsageLevel); setWorkstationId(''); setAgencyId(''); }} data-testid="usage-level">
            <option value="workstation">Workstation</option>
            <option value="agency">Agency</option>
            <option value="application">Application</option>
          </select>
        </Field>
        <Field label="Granularity">
          <select className="input" value={granularity} onChange={(e) => setGranularity(e.target.value as 'daily' | 'monthly')} data-testid="usage-granularity">
            <option value="daily">Daily</option>
            <option value="monthly">Monthly</option>
          </select>
        </Field>
        <Field label="From">
          <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} max={to} data-testid="usage-from" />
        </Field>
        <Field label="To">
          <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} min={from} data-testid="usage-to" />
        </Field>
        <Field label="Billing month" hint="Month the billing rows cover.">
          <input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} data-testid="usage-period" />
        </Field>
        {level !== 'application' && (
          <Field label="Agency">
            <select className="input" value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
              <option value="">All agencies</option>
              {(agencies.items ?? []).map((a) => (
                <option key={a.agencyId} value={a.agencyId}>
                  {a.name ?? a.agencyId}
                </option>
              ))}
            </select>
          </Field>
        )}
        {level === 'workstation' && (
          <Field label="Workstation">
            <select className="input" value={workstationId} onChange={(e) => setWorkstationId(e.target.value)}>
              <option value="">All workstations</option>
              {(workstations.items ?? []).map((w) => (
                <option key={w.workstationId} value={w.workstationId}>
                  {w.displayName ?? w.workstationId}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="flex items-end pb-4">
          <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="usage-show">
            {act.busy && <Spinner />}Show
          </button>
        </div>
      </form>
      {problem && (
        <p className="mb-3 text-sm text-rose-700" role="alert" data-testid="usage-validation">
          {problem}
        </p>
      )}
      <ErrorNote error={act.error} />
      {!report ? (
        <EmptyState testId="usage-initial">Choose the level and the period and press "Show" to read the usage from the controller.</EmptyState>
      ) : (
        <>
          <p className="mb-2 text-xs text-slate-500" data-testid="usage-shown">
            Showing {shown}.
          </p>
          <div className="grid gap-3 sm:grid-cols-5">
            <Stat label="Calls" value={num(report.calls.totals.calls)} />
            <Stat label="Inbound" value={num(report.calls.totals.inbound)} />
            <Stat label="Outbound" value={num(report.calls.totals.outbound)} />
            <Stat label="Answered" value={num(report.calls.totals.answered)} />
            <Stat label="Talk time" value={fmtSeconds(report.calls.totals.talkSeconds)} />
          </div>

          <Section
            title="Calls"
            testId="usage-calls"
            actions={
              <button type="button" className="btn btn-secondary" onClick={exportCalls} disabled={rows.length === 0} data-testid="usage-export-calls">
                Export CSV
              </button>
            }
          >
            {rows.length === 0 ? (
              <EmptyState testId="usage-calls-empty">No calls were recorded in this range.</EmptyState>
            ) : (
              <>
                <div className="mb-3">
                  <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search name or date" testId="usage-search" />
                </div>
                <DataTable rows={table.rows} columns={columns} rowKey={(s) => `${s.bucket}|${s.key ?? ''}`} testId="bizenly-usage-table" sort={table.sort} onSort={table.setSort} empty="No row matches the search." />
                <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
              </>
            )}
          </Section>

          <Section
            title={`Billing, ${report.billing.period}`}
            hint={report.billing.note}
            testId="usage-billing"
            actions={
              <button type="button" className="btn btn-secondary" onClick={exportBilling} disabled={billRows.length === 0} data-testid="usage-export-billing">
                Export CSV
              </button>
            }
          >
            {billRows.length === 0 ? (
              <EmptyState testId="usage-billing-empty">Nothing is rated for this month yet.</EmptyState>
            ) : (
              <DataTable
                rows={billRows}
                rowKey={(b: BillRow) => `${b.key ?? ''}|${b.currency}`}
                testId="bizenly-billing-table"
                empty=""
                columns={[
                  { id: 'k', header: level === 'agency' ? 'Agency' : level === 'application' ? 'Application' : 'Workstation', cell: (b: BillRow) => keyLabel(b.key, b.label) },
                  { id: 'u', header: 'Units', cell: (b: BillRow) => num(b.units) },
                  { id: 'p', header: 'Price', cell: (b: BillRow) => `${fmtMicros(b.priceMicros)} ${b.currency}` },
                  { id: 'c', header: 'Cost', hideBelow: 'sm', cell: (b: BillRow) => `${fmtMicros(b.costMicros)} ${b.currency}` },
                ]}
              />
            )}
          </Section>

          {report.applicationDaily && report.applicationDaily.items.length > 0 && (
            <Section title="API and webhook activity" hint="Application-wide daily counters." testId="usage-api-activity">
              <div className="grid gap-3 sm:grid-cols-4">
                <Stat label="API requests" value={num(report.applicationDaily.totals.apiRequests)} sub={`${num(report.applicationDaily.totals.apiRateLimited)} rate limited`} />
                <Stat label="Call originations" value={num(report.applicationDaily.totals.originateRequests)} sub={`${num(report.applicationDaily.totals.originateRefused)} refused, ${num(report.applicationDaily.totals.originateFailed)} failed`} />
                <Stat label="Webhooks delivered" value={num(report.applicationDaily.totals.webhookDelivered)} sub={`${num(report.applicationDaily.totals.webhookFailedAttempts)} failed attempts, ${num(report.applicationDaily.totals.webhookDead)} dead`} />
                <Stat label="Events pushed" value={num(report.applicationDaily.totals.wsEventsSent)} />
              </div>
            </Section>
          )}

          <Section title="Usage statements" hint="Issued statements of this application." testId="usage-statements">
            {report.statements.length === 0 ? (
              <EmptyState testId="usage-statements-empty">No statement has been issued yet.</EmptyState>
            ) : (
              <ul className="divide-y divide-slate-100 text-sm">
                {report.statements.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 py-1.5">
                    <span className="font-mono text-xs">{s.number}</span>
                    <span>{s.period}</span>
                    <span>{s.currency}</span>
                    <Badge tone={s.state === 'issued' ? 'green' : 'gray'}>{s.state}</Badge>
                    <span className="text-xs text-slate-500">{formatTime(s.issuedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </section>
  );
}

/** Plain decimal for CSV (no thousands separators, so spreadsheets parse it in every locale). */
function fmtPlain(micros: number): string {
  return (micros / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
}

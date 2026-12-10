import { useState } from 'react';
import { api, type BillingSummaryView, type RatingRunView } from '../api';
import { EmptyState, ErrorNote, PageHeader, Spinner, TableWrap, Tabs } from '../ui';
import { BillingSettings } from './billing/BillingSettings';
import { Invoices } from './billing/Invoices';
import { Ledger } from './billing/Ledger';
import { RateCards } from './billing/RateCards';
import { Reconciliation } from './billing/Reconciliation';
import { Usage } from './billing/Usage';
import { Blocked, Gate, Info, Section, Stat, currentPeriod, fmtTime, useAction, useLoad } from './ops-common';

type Tab = 'summary' | 'cards' | 'usage' | 'ledger' | 'invoices' | 'reconciliation' | 'settings';

function Summary() {
  const [period, setPeriod] = useState(currentPeriod());
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const q = useLoad<BillingSummaryView>(ok ? `/billing/summary?period=${period}` : null, 60_000);
  const run = useAction();
  const [last, setLast] = useState<RatingRunView | null>(null);
  async function rate() {
    const r = await run.run(() => api<RatingRunView>('POST', '/billing/rate', {}));
    if (r) {
      setLast(r);
      void q.reload();
    }
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm">Period (YYYY-MM)<input className="input w-40" value={period} onChange={(e) => setPeriod(e.target.value)} aria-invalid={!ok} />{!ok && <span className="block text-xs text-rose-700">Use YYYY-MM.</span>}</label>
        <button type="button" className="btn btn-secondary" onClick={() => void rate()} disabled={run.busy}>{run.busy && <Spinner />}Run rating now</button>
      </div>
      <ErrorNote error={run.error} />
      {last && (
        <Info testId="rating-run">
          Rating run {fmtTime(last.at)}: {last.sessions} sessions, {last.legsCreated} legs created, {last.cdrMerged} merged with CDR, {last.cdrOnly} CDR-only, {last.snapshots} daily snapshots, {last.rated} rated, {last.unrated} unrated ({last.durationMs} ms){last.error && <span className="text-rose-700"> Error: {last.error}</span>}
        </Info>
      )}
      {ok && (
        <Gate state={q}>
          {(d) => (
            <div data-testid="billing-summary">
              <div className="mb-4 grid grid-cols-3 gap-3">
                <Stat label="Final records" value={d.counts.final} />
                <Stat label="Provisional (waiting for CDR)" value={d.counts.provisional} tone={d.counts.provisional > 0 ? 'warning' : 'ok'} />
                <Stat label="Unrated (no matching card)" value={d.counts.unrated} tone={d.counts.unrated > 0 ? 'critical' : 'ok'} />
              </div>
              {d.counts.unrated > 0 && <Blocked title="Some usage has no rate">Create or activate a rate card covering it (Rate cards tab), then run rating again. Nothing is charged without a card.</Blocked>}
              <Section title="By application" hint="Price = what you charge; cost = what the operator charges you, from your own rate cards.">
                {d.byApp.length === 0 ? (
                  <EmptyState testId="summary-empty">No charges in {d.period}. Charges appear after calls end and a matching rate card is active. No rates are pre-filled.</EmptyState>
                ) : (
                  <TableWrap>
                    <table className="w-full text-left text-sm">
                      <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Application</th><th className="pr-3">Currency</th><th className="pr-3 text-right">Price</th><th className="pr-3 text-right">Cost</th><th className="text-right">Margin</th></tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {d.byApp.map((r) => <tr key={`${r.appId}${r.currency}`}><td className="py-2 pr-3">{r.appName}</td><td className="pr-3">{r.currency}</td><td className="pr-3 text-right font-mono">{r.price}</td><td className="pr-3 text-right font-mono">{r.cost}</td><td className="text-right font-mono">{r.margin}</td></tr>)}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Section>
              <Section title="By trunk">
                {d.byTrunk.length === 0 ? (
                  <EmptyState>No trunk cost in this period.</EmptyState>
                ) : (
                  <TableWrap>
                    <table className="w-full text-left text-sm">
                      <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Trunk</th><th className="pr-3 text-right">Minutes</th><th className="text-right">Cost</th></tr></thead>
                      <tbody className="divide-y divide-slate-100">{d.byTrunk.map((r) => <tr key={`${r.trunk}${r.currency}`}><td className="py-2 pr-3 font-mono">{r.trunk}</td><td className="pr-3 text-right">{(r.seconds / 60).toFixed(1)}</td><td className="text-right font-mono">{r.cost} {r.currency}</td></tr>)}</tbody>
                    </table>
                  </TableWrap>
                )}
              </Section>
              {d.lastRun && <p className="text-xs text-slate-500">Last automatic rating run: {fmtTime(d.lastRun.at)}{d.lastRun.error && ` (error: ${d.lastRun.error})`}</p>}
            </div>
          )}
        </Gate>
      )}
    </>
  );
}

export function Billing() {
  const [tab, setTab] = useState<Tab>('summary');
  return (
    <>
      <PageHeader title="Billing" description="Metered usage, your own rate cards, an append-only ledger and usage statements. Amounts come only from rate cards you enter; statements are not tax invoices." />
      <Tabs
        label="Billing"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'summary', label: 'Summary' },
          { id: 'cards', label: 'Rate cards' },
          { id: 'usage', label: 'Usage' },
          { id: 'ledger', label: 'Ledger' },
          { id: 'invoices', label: 'Invoices' },
          { id: 'reconciliation', label: 'Reconciliation' },
          { id: 'settings', label: 'Settings' },
        ]}
      />
      {tab === 'summary' && <Summary />}
      {tab === 'cards' && <RateCards />}
      {tab === 'usage' && <Usage />}
      {tab === 'ledger' && <Ledger />}
      {tab === 'invoices' && <Invoices />}
      {tab === 'reconciliation' && <Reconciliation />}
      {tab === 'settings' && <BillingSettings />}
    </>
  );
}

import { useState, type FormEvent } from 'react';
import { api, type ReconciliationView } from '../../api';
import { useStepUp } from '../../StepUp';
import { EmptyState, ErrorNote, Field, SubmitButton, TableWrap } from '../../ui';
import { DECIMAL_RE, Gate, Info, Section, StatusBadge, currentPeriod, useAction, useLoad } from '../ops-common';

type Row = ReconciliationView['trunks'][number];
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];

function StatementForm({ period, row, onDone, onCancel }: { period: string; row: Row; onDone: () => void; onCancel: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [amount, setAmount] = useState(row.statement ?? '');
  const [currency, setCurrency] = useState(row.currency);
  const [note, setNote] = useState(row.note);
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!DECIMAL_RE.test(amount)) return setLocal('Enter the operator statement total as a decimal such as 1234.56.');
    if (note.length > 500) return setLocal('The note is limited to 500 characters.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('PUT', `/billing/reconciliation/${encodeURIComponent(period)}/${encodeURIComponent(row.trunk)}`, { statementAmount: amount, currency, note })));
    if (r !== undefined) onDone();
  }
  return (
    <form onSubmit={save} className="my-3 rounded-lg border border-slate-300 bg-slate-50 p-4" aria-label={`Operator statement for ${row.trunk}`}>
      <h3 className="mb-2 font-medium">Operator statement for {row.trunk}, {period}</h3>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
        <Field label="Statement total"><input className="input font-mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Currency"><select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Note"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="flex gap-2"><SubmitButton busy={a.busy} className="btn btn-primary">Save statement</SubmitButton><button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export function Reconciliation() {
  const [period, setPeriod] = useState(currentPeriod());
  const ok = /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const q = useLoad<ReconciliationView>(ok ? `/billing/reconciliation?period=${period}` : null);
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <Section title="Operator reconciliation" hint="Compares the cost the controller computed from your cost cards with the operator's statement. A variance usually means a missing CDR, a wrong rate, or a rounding difference.">
      <label className="mb-3 block text-sm">Period (YYYY-MM)<input className="input max-w-40" value={period} onChange={(e) => setPeriod(e.target.value)} aria-invalid={!ok} />{!ok && <span className="text-xs text-rose-700">Use YYYY-MM.</span>}</label>
      {ok && (
        <Gate state={q}>
          {(d) => (
            <div data-testid="reconciliation">
              {d.missingUsage > 0 && <Info tone="warn">{d.missingUsage} ended call leg(s) in this period have no usage record yet. Run rating on the Summary tab.</Info>}
              {d.trunks.length === 0 ? (
                <EmptyState testId="reconciliation-empty">No trunk usage in {d.period}. Cost is computed only for trunk legs that match an active cost card.</EmptyState>
              ) : (
                <TableWrap>
                  <table className="w-full min-w-[52rem] text-left text-sm">
                    <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Trunk</th><th className="pr-3">Legs (final / provisional)</th><th className="pr-3">No CDR</th><th className="pr-3">CDR only</th><th className="pr-3">Mismatch</th><th className="pr-3">Unrated</th><th className="pr-3 text-right">Computed cost</th><th className="pr-3 text-right">Statement</th><th className="pr-3 text-right">Variance</th><th /></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.trunks.map((t) => (
                        <tr key={t.trunk} className="align-top">
                          <td className="py-2 pr-3 font-mono">{t.trunk}</td>
                          <td className="pr-3">{t.counts.legs} ({t.counts.final} / {t.counts.provisional})</td>
                          <td className="pr-3">{t.counts.noCdr}</td><td className="pr-3">{t.counts.cdrOnly}</td><td className="pr-3">{t.counts.billsecMismatch}</td><td className="pr-3">{t.counts.unrated}</td>
                          <td className="pr-3 text-right font-mono">{t.computedCost} {t.currency}</td>
                          <td className="pr-3 text-right font-mono">{t.statement ?? '—'}</td>
                          <td className="pr-3 text-right font-mono">{t.variance ?? '—'} <StatusBadge status={t.status} /></td>
                          <td><button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setEdit(edit === t.trunk ? null : t.trunk)}>Enter statement</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
              {edit && d.trunks.find((t) => t.trunk === edit) && <StatementForm key={edit} period={d.period} row={d.trunks.find((t) => t.trunk === edit)!} onCancel={() => setEdit(null)} onDone={() => { setEdit(null); void q.reload(); }} />}
            </div>
          )}
        </Gate>
      )}
    </Section>
  );
}

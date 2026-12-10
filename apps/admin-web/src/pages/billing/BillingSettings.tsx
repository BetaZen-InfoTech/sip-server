import { useState, type FormEvent } from 'react';
import { api, type BillingSettingsView } from '../../api';
import { useStepUp } from '../../StepUp';
import { ErrorNote, Field, SubmitButton } from '../../ui';
import { Gate, Section, useAction, useLoad } from '../ops-common';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];

function Form({ s, onSaved }: { s: BillingSettingsView; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [cur, setCur] = useState(s.defaultCurrency);
  const [tax, setTax] = useState(String(s.taxBps / 100));
  const [label, setLabel] = useState(s.taxLabel);
  const [grace, setGrace] = useState(String(s.provisionalGraceMin));
  const [tol, setTol] = useState(String(s.billsecToleranceS));
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const bps = Math.round(Number(tax) * 100);
    const g = Number(grace);
    const t = Number(tol);
    if (!/^\d+(\.\d{1,2})?$/.test(tax) || bps < 0 || bps > 10000) return setLocal('Tax must be 0 to 100 percent with at most two decimals.');
    if (label.length > 40) return setLocal('The tax label is limited to 40 characters.');
    if (!Number.isInteger(g) || g < 5 || g > 1440) return setLocal('Provisional grace must be 5 to 1440 minutes.');
    if (!Number.isInteger(t) || t < 0 || t > 60) return setLocal('CDR tolerance must be 0 to 60 seconds.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('PUT', '/billing/settings', { defaultCurrency: cur, taxBps: bps, taxLabel: label, provisionalGraceMin: g, billsecToleranceS: t })), 'Saved.');
    if (r !== undefined) onSaved();
  }
  return (
    <form onSubmit={save} aria-label="Billing settings">
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label="Default currency"><select className="input" value={cur} onChange={(e) => setCur(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Tax on statements (%)" hint="Printed on usage statements. Statements are not tax invoices."><input className="input" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} /></Field>
        <Field label="Tax label"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. GST" /></Field>
        <Field label="Provisional grace (minutes)" hint="A call leg waits this long for its CDR before it is finalised without one."><input className="input" inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} /></Field>
        <Field label="CDR tolerance (seconds)" hint="Runtime and CDR durations differing by more than this are flagged."><input className="input" inputMode="numeric" value={tol} onChange={(e) => setTol(e.target.value)} /></Field>
      </div>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="flex items-center gap-3">
        <SubmitButton busy={a.busy} className="btn btn-primary">Save billing settings</SubmitButton>
        {a.done && <span className="text-sm text-emerald-700">{a.done}</span>}
      </div>
    </form>
  );
}

export function BillingSettings() {
  const q = useLoad<BillingSettingsView>('/billing/settings');
  return (
    <Section title="Billing settings" hint="Changing these never alters charges that are already rated.">
      <Gate state={q}>{(d) => <Form key={JSON.stringify(d)} s={d} onSaved={() => void q.reload()} />}</Gate>
    </Section>
  );
}

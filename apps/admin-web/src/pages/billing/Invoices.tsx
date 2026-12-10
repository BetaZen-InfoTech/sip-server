import { useState } from 'react';
import { api, type InvoicePreviewView, type InvoiceView } from '../../api';
import { useStepUp } from '../../StepUp';
import { EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { ConfirmPanel, Info, LoadMore, Section, StatusBadge, downloadFile, fmtTime, qs, useAction, usePaged, useRefs } from '../ops-common';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];
const DISCLAIMER = 'Usage statement generated from metered usage. Not a tax invoice.';

function LinesTable({ lines }: { lines: InvoicePreviewView['lines'] }) {
  return lines.length === 0 ? (
    <EmptyState testId="invoice-no-lines">No billable lines for this application, period and currency.</EmptyState>
  ) : (
    <TableWrap>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Description</th><th className="pr-3">Quantity</th><th className="pr-3">Unit</th><th className="text-right">Amount</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map((l, i) => <tr key={i}><td className="py-2 pr-3">{l.description}</td><td className="pr-3">{l.quantity}</td><td className="pr-3">{l.unit}</td><td className="text-right font-mono">{l.amount}</td></tr>)}
        </tbody>
      </table>
    </TableWrap>
  );
}

function Totals({ v }: { v: { subtotal: string; taxLabel: string; taxBps: number; tax: string; total: string; currency: string } }) {
  return (
    <dl className="mt-3 ml-auto max-w-xs space-y-1 text-sm">
      <div className="flex justify-between"><dt>Subtotal</dt><dd className="font-mono">{v.subtotal} {v.currency}</dd></div>
      <div className="flex justify-between"><dt>{v.taxLabel || 'Tax'} ({v.taxBps / 100}%)</dt><dd className="font-mono">{v.tax}</dd></div>
      <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold"><dt>Total</dt><dd className="font-mono">{v.total} {v.currency}</dd></div>
    </dl>
  );
}

function Preview({ onIssued }: { onIssued: () => void }) {
  const refs = useRefs();
  const withStepUp = useStepUp();
  const a = useAction();
  const b = useAction();
  const [appId, setAppId] = useState('');
  const [period, setPeriod] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [p, setP] = useState<InvoicePreviewView | null>(null);
  const [allowUnrated, setAllowUnrated] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  async function preview(e: React.FormEvent) {
    e.preventDefault();
    if (!appId) return setLocal('Choose the application.');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return setLocal('The period is YYYY-MM.');
    setLocal(null);
    setConfirm(false);
    setAllowUnrated(false);
    const r = await a.run(() => api<InvoicePreviewView>('GET', `/billing/invoices/preview${qs({ appId, period, currency })}`));
    if (r) setP(r);
  }
  const blocked = p ? p.blockers.provisional + p.blockers.unrated : 0;
  return (
    <Section title="Preview and issue a usage statement" hint="A statement freezes the price-side ledger of one closed month for one application and currency.">
      <form onSubmit={preview} aria-label="Preview usage statement">
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-4">
          <Field label="Application"><select className="input" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">choose…</option>{refs.apps.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <Field label="Period (YYYY-MM)"><input className="input" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-11" /></Field>
          <Field label="Currency"><select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <div className="mb-4 flex items-end"><SubmitButton busy={a.busy} className="btn btn-secondary">Preview</SubmitButton></div>
        </div>
        {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
        <ErrorNote error={a.error} />
      </form>
      {p && (
        <div className="mt-2" data-testid="invoice-preview">
          <h3 className="font-medium">{p.appName} · {p.period} · {p.currency}</h3>
          {p.periodOpen && <Info tone="warn">This period is still open. A statement can be issued once the month has ended.</Info>}
          {p.existingInvoiceId && <Info tone="warn">A statement is already issued for this application, period and currency. Void it first to issue a new one.</Info>}
          {blocked > 0 && <Info tone="warn">{p.blockers.provisional} provisional and {p.blockers.unrated} unrated usage records exist for this period. Provisional records are still waiting for their CDR; unrated ones have no matching price card.</Info>}
          <LinesTable lines={p.lines} />
          <Totals v={p} />
          <p className="mt-3 text-xs text-slate-500" data-testid="invoice-disclaimer">{p.disclaimer || DISCLAIMER}</p>
          {!confirm ? (
            <button type="button" className="btn btn-primary mt-3" disabled={p.periodOpen || !!p.existingInvoiceId} onClick={() => setConfirm(true)}>Issue statement…</button>
          ) : (
            <ConfirmPanel title="Issue this usage statement" confirmLabel="Issue statement" busy={b.busy} error={b.error} onCancel={() => setConfirm(false)} onConfirm={() => void b.run(() => withStepUp(() => api('POST', '/billing/invoices', { appId: p.appId, period: p.period, currency: p.currency, allowUnrated: allowUnrated || undefined })), 'Issued.').then((r) => { if (r !== undefined) { setConfirm(false); setP(null); onIssued(); } })}>
              <p>The statement gets the next number and is frozen with a checksum. It can be voided later but not edited.</p>
              {blocked > 0 && <label className="mt-2 flex items-start gap-2"><input type="checkbox" className="mt-1" checked={allowUnrated} onChange={(e) => setAllowUnrated(e.target.checked)} /> <span>Issue anyway, without the {blocked} provisional/unrated records.</span></label>}
            </ConfirmPanel>
          )}
        </div>
      )}
    </Section>
  );
}

function InvoiceRow({ inv, onChanged }: { inv: InvoiceView; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const dl = (format: 'csv' | 'json') => void a.run(() => downloadFile(`/billing/invoices/${inv.id}/download?format=${format}`, `${inv.number}.${format}`));
  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><span className="font-mono font-medium">{inv.number}</span> <span className="text-xs text-slate-500">{inv.appName} · {inv.period} · issued {fmtTime(inv.issuedAt)}</span></span>
        <span className="flex items-center gap-2"><span className="font-mono text-sm">{inv.total} {inv.currency}</span><StatusBadge status={inv.state} /></span>
      </button>
      {open && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <LinesTable lines={inv.lines} />
          <Totals v={inv} />
          <p className="mt-2 break-all text-xs text-slate-500">{DISCLAIMER} Checksum {inv.ledgerChecksum} over {inv.ledgerCount} ledger entries.{inv.voidedAt && ` Voided ${fmtTime(inv.voidedAt)}: ${inv.voidReason ?? ''}`}</p>
          <ErrorNote error={a.error} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => dl('csv')} disabled={a.busy}>Download CSV</button>
            <button type="button" className="btn btn-secondary" onClick={() => dl('json')} disabled={a.busy}>Download JSON</button>
            {inv.state === 'issued' && !voiding && <button type="button" className="btn btn-danger" onClick={() => setVoiding(true)}>Void…</button>}
          </div>
          {voiding && (
            <ConfirmPanel title={`Void ${inv.number}`} danger confirmLabel="Void statement" busy={a.busy} error={null} onCancel={() => setVoiding(false)} onConfirm={() => { if (reason.trim().length < 5) return; void a.run(() => withStepUp(() => api('POST', `/billing/invoices/${inv.id}/void`, { reason: reason.trim() }))).then((r) => { if (r !== undefined) { setVoiding(false); onChanged(); } }); }}>
              <p>Voiding frees the period to be issued again. The ledger is never changed.</p>
              <label className="mt-2 block"><span className="label">Reason (at least 5 characters)</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></label>
            </ConfirmPanel>
          )}
        </div>
      )}
    </div>
  );
}

export function Invoices() {
  const refs = useRefs();
  const [appId, setAppId] = useState('');
  const [period, setPeriod] = useState('');
  const periodOk = period === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const q = usePaged<InvoiceView>('/billing/invoices', { appId, period: periodOk ? period : '', limit: 25 });
  return (
    <>
      <Preview onIssued={() => void q.reload()} />
      <Section title="Issued usage statements" hint={DISCLAIMER}>
        <div className="mb-3 flex flex-wrap gap-3">
          <label className="text-sm">Application<select className="input" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">all</option>{refs.apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label className="text-sm">Period<input className="input" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="YYYY-MM" aria-invalid={!periodOk} /></label>
        </div>
        {q.items === null ? (
          q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
        ) : q.items.length === 0 ? (
          <EmptyState testId="invoices-empty">No usage statements yet. Preview one above once a month has ended and its usage is final.</EmptyState>
        ) : (
          <div className="space-y-3" data-testid="invoice-list">{q.items.map((i) => <InvoiceRow key={i.id} inv={i} onChanged={() => void q.reload()} />)}</div>
        )}
        <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
      </Section>
    </>
  );
}

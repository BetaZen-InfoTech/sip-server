import { useState, type FormEvent } from 'react';
import { api, type LedgerEntryView } from '../../api';
import { useStepUp } from '../../StepUp';
import { EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { ConfirmPanel, LoadMore, SIGNED_DECIMAL_RE, Section, StatusBadge, currentPeriod, fmtTime, useAction, usePaged, useRefs } from '../ops-common';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];

function Adjustment({ onDone }: { onDone: () => void }) {
  const refs = useRefs();
  const withStepUp = useStepUp();
  const a = useAction();
  const [appId, setAppId] = useState('');
  const [side, setSide] = useState<'price' | 'cost'>('price');
  const [currency, setCurrency] = useState('INR');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [period, setPeriod] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!appId) return setLocal('Choose the application.');
    if (!SIGNED_DECIMAL_RE.test(amount) || Number(amount) === 0) return setLocal('The amount is a non-zero decimal (negative = credit), up to 6 digits after the point.');
    if (reason.trim().length < 5 || reason.length > 300) return setLocal('Give a reason of 5 to 300 characters.');
    if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return setLocal('The period is YYYY-MM or empty.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('POST', '/billing/adjustments', { appId, side, currency, amount, reason: reason.trim(), period: period || undefined })), 'Adjustment recorded.');
    if (r !== undefined) {
      setAmount('');
      setReason('');
      onDone();
    }
  }
  return (
    <form onSubmit={save} aria-label="Ledger adjustment" className="mt-4 rounded-lg border border-slate-200 p-4">
      <h3 className="mb-2 font-medium">Add an adjustment</h3>
      <p className="mb-2 text-sm text-slate-600">The ledger is append-only: an adjustment is a new entry, never an edit. It is audited with your reason.</p>
      <div className="grid grid-cols-2 gap-x-3 md:grid-cols-5">
        <Field label="Application"><select className="input" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">choose…</option>{refs.apps.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Side"><select className="input" value={side} onChange={(e) => setSide(e.target.value as 'price' | 'cost')}><option>price</option><option>cost</option></select></Field>
        <Field label="Currency"><select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Amount"><input className="input font-mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="-1.5000" /></Field>
        <Field label="Period (optional)"><input className="input" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="YYYY-MM" /></Field>
      </div>
      <Field label="Reason"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="flex items-center gap-3"><SubmitButton busy={a.busy} className="btn btn-secondary">Record adjustment</SubmitButton>{a.done && <span className="text-sm text-emerald-700">{a.done}</span>}</div>
    </form>
  );
}

function Rerate() {
  const withStepUp = useStepUp();
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [side, setSide] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  return (
    <div className="mt-4">
      {!open ? (
        <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>Re-rate a date range…</button>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
            <Field label="From (date)"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To (date)"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            <Field label="Side"><select className="input" value={side} onChange={(e) => setSide(e.target.value)}><option value="">both</option><option>price</option><option>cost</option></select></Field>
          </div>
          {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
          <ConfirmPanel
            title="Re-rate final usage in this range"
            danger
            confirmLabel="Re-rate"
            busy={a.busy}
            error={a.error}
            phrase="RERATE"
            onCancel={() => setOpen(false)}
            onConfirm={() => {
              if (!from || !to || from > to) return setLocal('Choose a valid date range.');
              setLocal(null);
              void a.run(() => withStepUp(() => api('POST', '/billing/rerate', { from, to, side: side || undefined })), 'Re-rating finished.');
            }}
          >
            <p>Uses the cards in force now. Where an amount changes, the old charge is reversed and a new one added (the ledger keeps both). Periods with an issued usage statement are refused: void the statement first.</p>
            {a.done && <p className="mt-1 text-emerald-700">{a.done}</p>}
          </ConfirmPanel>
        </>
      )}
    </div>
  );
}

export function Ledger() {
  const refs = useRefs();
  const [side, setSide] = useState('');
  const [appId, setAppId] = useState('');
  const [trunk, setTrunk] = useState('');
  const [period, setPeriod] = useState(currentPeriod());
  const periodOk = period === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const q = usePaged<LedgerEntryView>('/billing/ledger', { side, appId, trunk, period: periodOk ? period : '', limit: 50 });
  const totals = new Map<string, number>();
  for (const e of q.items ?? []) totals.set(`${e.side} ${e.currency}`, (totals.get(`${e.side} ${e.currency}`) ?? 0) + e.amountMicros);
  return (
    <Section title="Ledger" hint="Insert-only record of every charge, reversal and adjustment. Corrections are new entries.">
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <label className="text-sm">Side<select className="input" value={side} onChange={(e) => setSide(e.target.value)}><option value="">both</option><option>price</option><option>cost</option></select></label>
        <label className="text-sm">Application<select className="input" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">all</option>{refs.apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm">Trunk<select className="input" value={trunk} onChange={(e) => setTrunk(e.target.value)}><option value="">all</option>{refs.trunks.map((t) => <option key={t.id}>{t.name}</option>)}</select></label>
        <label className="text-sm">Period (YYYY-MM)<input className="input" value={period} onChange={(e) => setPeriod(e.target.value)} aria-invalid={!periodOk} />{!periodOk && <span className="text-xs text-rose-700">Use YYYY-MM.</span>}</label>
      </div>
      {q.items === null ? (
        q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
      ) : q.items.length === 0 ? (
        <EmptyState testId="ledger-empty">No ledger entries match. Entries are written when usage is final and a rate card matches.</EmptyState>
      ) : (
        <>
          <TableWrap>
            <table className="w-full min-w-[48rem] text-left text-sm" data-testid="ledger-table">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">When</th><th className="pr-3">Side</th><th className="pr-3">Type</th><th className="pr-3">Kind</th><th className="pr-3">Application / trunk</th><th className="pr-3 text-right">Amount</th><th>Reason</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {q.items.map((e) => (
                  <tr key={e.id}>
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(e.createdAt)}</td>
                    <td className="pr-3">{e.side}</td>
                    <td className="pr-3"><StatusBadge status={e.entryType} /></td>
                    <td className="pr-3">{e.kind}</td>
                    <td className="pr-3">{refs.apps.find((a) => a.id === e.appId)?.name ?? e.trunk ?? '—'}</td>
                    <td className="pr-3 text-right font-mono whitespace-nowrap">{e.amount} {e.currency}</td>
                    <td className="break-words">{e.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <p className="mt-2 text-sm text-slate-600" data-testid="ledger-totals">
            Totals of the loaded rows: {[...totals.entries()].map(([k, v]) => `${k}: ${(v / 1_000_000).toFixed(4)}`).join(' · ')}
          </p>
        </>
      )}
      <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
      <Adjustment onDone={() => void q.reload()} />
      <Rerate />
    </Section>
  );
}

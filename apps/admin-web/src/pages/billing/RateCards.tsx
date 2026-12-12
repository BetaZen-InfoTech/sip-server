import { useState, type FormEvent } from 'react';
import { api, listOf, type RateCardView } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { ConfirmPanel, DECIMAL_RE, Info, Section, StatusBadge, fmtTime, qs, useAction, useLoad, useRefs } from '../ops-common';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'];
const USAGE_KINDS = ['call_leg', 'did_rental', 'recording_storage', 'ai_tokens', 'ai_audio', 'translation'];
const UNITS: Record<string, string[]> = {
  call_leg: ['minute', 'second', 'call'],
  did_rental: ['day'],
  recording_storage: ['gb_month'],
  ai_tokens: ['k_tokens'],
  ai_audio: ['minute', 'second'],
  translation: ['minute', 'second'],
};
const UNIT_HELP: Record<string, string> = { did_rental: 'rate per month, charged per day', recording_storage: 'rate per GB per month, charged per day', ai_tokens: 'rate per 1000 tokens' };

interface RuleDraft { id: string; usageKind: string; direction: string; leg: string; prefix: string; unit: string; rate: string; connectFee: string }
const emptyRule = (n: number): RuleDraft => ({ id: `r${n}`, usageKind: 'call_leg', direction: 'any', leg: 'any', prefix: '', unit: 'minute', rate: '', connectFee: '0' });

function validateRules(rules: RuleDraft[]): string | null {
  if (rules.length > 500) return 'A card holds at most 500 rules.';
  const ids = new Set<string>();
  for (const [i, r] of rules.entries()) {
    const n = i + 1;
    if (!r.id || r.id.length > 40) return `Rule ${n}: id is required (40 characters at most).`;
    if (ids.has(r.id)) return `Rule ${n}: id "${r.id}" is used twice.`;
    ids.add(r.id);
    if (!/^(\+[0-9]{0,15})?$/.test(r.prefix)) return `Rule ${n}: the prefix is empty or starts with + followed by digits.`;
    if (!UNITS[r.usageKind]?.includes(r.unit)) return `Rule ${n}: unit ${r.unit} does not fit ${r.usageKind}.`;
    if (!DECIMAL_RE.test(r.rate)) return `Rule ${n}: the rate is a decimal with up to 6 digits after the point.`;
    if (!DECIMAL_RE.test(r.connectFee || '0')) return `Rule ${n}: the connect fee is a decimal with up to 6 digits after the point.`;
  }
  return null;
}

function CardEditor({ card, onDone, onCancel }: { card: RateCardView | null; onDone: () => void; onCancel: () => void }) {
  const refs = useRefs();
  const a = useAction();
  const [name, setName] = useState(card?.name ?? '');
  const [kind, setKind] = useState<'cost' | 'price'>(card?.kind ?? 'price');
  const [scopeKey, setScopeKey] = useState(card?.scopeKey ?? 'app:*');
  const [currency, setCurrency] = useState(card?.currency ?? 'INR');
  const [inc, setInc] = useState(String(card?.rounding.incrementS ?? 1));
  const [min, setMin] = useState(String(card?.rounding.minimumS ?? 0));
  const [notes, setNotes] = useState(card?.notes ?? '');
  const [rules, setRules] = useState<RuleDraft[]>(card ? card.rules.map((r) => ({ id: r.id, usageKind: r.usageKind, direction: r.direction, leg: r.leg, prefix: r.prefix, unit: r.unit, rate: r.rate, connectFee: r.connectFee })) : [emptyRule(1)]);
  const [local, setLocal] = useState<string | null>(null);
  const setRule = (i: number, p: Partial<RuleDraft>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const scopes = kind === 'cost' ? ['trunk:*', ...refs.trunks.map((t) => `trunk:${t.name}`)] : ['app:*', ...refs.apps.map((x) => `app:${x.id}`)];
  const scopeLabel = (s: string) => (s.endsWith(':*') ? (kind === 'cost' ? 'All trunks (default)' : 'All applications (default)') : kind === 'cost' ? `Trunk ${s.slice(6)}` : `Application ${refs.apps.find((x) => x.id === s.slice(4))?.name ?? s.slice(4)}`);
  async function save(e: FormEvent) {
    e.preventDefault();
    const i = Number(inc);
    const m = Number(min);
    if (!name.trim() || name.length > 80) return setLocal('Enter a name (1 to 80 characters).');
    if (!Number.isInteger(i) || i < 1 || i > 3600) return setLocal('Billing increment must be 1 to 3600 seconds.');
    if (!Number.isInteger(m) || m < 0 || m > 3600) return setLocal('Minimum billed time must be 0 to 3600 seconds.');
    const bad = validateRules(rules);
    if (bad) return setLocal(bad);
    setLocal(null);
    const body = { name: name.trim(), kind, scopeKey, currency, rounding: { incrementS: i, minimumS: m }, notes, rules: rules.map((r) => ({ ...r, connectFee: r.connectFee || '0' })) };
    const r = await a.run(() => (card ? api('PATCH', `/billing/rate-cards/${card.id}`, body) : api('POST', '/billing/rate-cards', body)));
    if (r !== undefined) onDone();
  }
  return (
    <form onSubmit={save} className="card mb-6 p-5" aria-label={card ? 'Edit rate card draft' : 'New rate card'} data-testid="rate-card-editor">
      <h3 className="mb-3 text-base font-semibold">{card ? `Edit draft: ${card.name}` : 'New rate card (saved as a draft)'}</h3>
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label="Card name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <Field label="Card type" hint="Cost = what the operator charges you (per trunk). Price = what you charge an application.">
          <select className="input" value={kind} disabled={!!card} onChange={(e) => { const k = e.target.value as 'cost' | 'price'; setKind(k); setScopeKey(k === 'cost' ? 'trunk:*' : 'app:*'); }}>
            <option value="price">Price (application)</option>
            <option value="cost">Cost (trunk)</option>
          </select>
        </Field>
        <Field label="Applies to">
          <select className="input" value={scopeKey} disabled={!!card} onChange={(e) => setScopeKey(e.target.value)}>
            {scopes.map((s) => <option key={s} value={s}>{scopeLabel(s)}</option>)}
          </select>
        </Field>
        <Field label="Currency"><select className="input" value={currency} onChange={(e) => setCurrency(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Billing increment (seconds)" hint="Call time is rounded up to a multiple of this."><input className="input" inputMode="numeric" value={inc} onChange={(e) => setInc(e.target.value)} /></Field>
        <Field label="Minimum billed time (seconds)"><input className="input" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
      </div>
      <Field label="Notes"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="e.g. operator tariff sheet date" /></Field>
      <h4 className="mb-2 mt-2 text-sm font-medium">Rules</h4>
      <p className="mb-2 text-xs text-slate-500">The longest matching prefix wins; an empty prefix matches everything. Amounts are decimals such as 0.4500 (up to 6 digits). Nothing is pre-filled.</p>
      <TableWrap>
        <table className="w-full min-w-[56rem] text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th className="pr-2">Id</th><th className="pr-2">Usage</th><th className="pr-2">Direction</th><th className="pr-2">Leg</th><th className="pr-2">Prefix</th><th className="pr-2">Unit</th><th className="pr-2">Rate</th><th className="pr-2">Connect fee</th><th /></tr></thead>
          <tbody>
            {rules.map((r, i) => (
              <tr key={i} className="align-top">
                <td className="pr-2 pb-2"><input className="input w-20 font-mono" aria-label={`Rule ${i + 1} id`} value={r.id} onChange={(e) => setRule(i, { id: e.target.value })} maxLength={40} /></td>
                <td className="pr-2 pb-2"><select className="input" aria-label={`Rule ${i + 1} usage`} value={r.usageKind} onChange={(e) => setRule(i, { usageKind: e.target.value, unit: UNITS[e.target.value]![0]! })}>{USAGE_KINDS.map((u) => <option key={u}>{u}</option>)}</select></td>
                <td className="pr-2 pb-2"><select className="input" aria-label={`Rule ${i + 1} direction`} value={r.direction} onChange={(e) => setRule(i, { direction: e.target.value })}>{['any', 'inbound', 'outbound', 'internal'].map((u) => <option key={u}>{u}</option>)}</select></td>
                <td className="pr-2 pb-2"><select className="input" aria-label={`Rule ${i + 1} leg`} value={r.leg} onChange={(e) => setRule(i, { leg: e.target.value })}>{['any', 'trunk', 'endpoint'].map((u) => <option key={u}>{u}</option>)}</select></td>
                <td className="pr-2 pb-2"><input className="input w-28 font-mono" aria-label={`Rule ${i + 1} prefix`} value={r.prefix} onChange={(e) => setRule(i, { prefix: e.target.value })} placeholder="+91" /></td>
                <td className="pr-2 pb-2"><select className="input" aria-label={`Rule ${i + 1} unit`} value={r.unit} onChange={(e) => setRule(i, { unit: e.target.value })}>{UNITS[r.usageKind]!.map((u) => <option key={u}>{u}</option>)}</select>{UNIT_HELP[r.usageKind] && <div className="text-xs text-slate-500">{UNIT_HELP[r.usageKind]}</div>}</td>
                <td className="pr-2 pb-2"><input className="input w-28 font-mono" inputMode="decimal" aria-label={`Rule ${i + 1} rate`} value={r.rate} onChange={(e) => setRule(i, { rate: e.target.value })} placeholder="0.0000" /></td>
                <td className="pr-2 pb-2"><input className="input w-24 font-mono" inputMode="decimal" aria-label={`Rule ${i + 1} connect fee`} value={r.connectFee} onChange={(e) => setRule(i, { connectFee: e.target.value })} /></td>
                <td className="pb-2"><button type="button" className="btn btn-secondary px-2 py-1 text-xs" aria-label={`Remove rule ${i + 1}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>Remove</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <button type="button" className="btn btn-secondary mb-3" onClick={() => setRules((rs) => [...rs, emptyRule(rs.length + 1 + Math.floor(Math.random() * 1000))])} disabled={rules.length >= 500}>Add rule</button>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="flex gap-2">
        <SubmitButton busy={a.busy} className="btn btn-primary">{card ? 'Save draft' : 'Create draft'}</SubmitButton>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function CardDetail({ card, onChanged, onEdit }: { card: RateCardView; onChanged: () => void; onEdit: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [mode, setMode] = useState<null | 'activate' | 'retire' | 'delete'>(null);
  const [from, setFrom] = useState('');
  async function act(fn: () => Promise<unknown>) {
    const r = await a.run(fn);
    if (r !== undefined) {
      setMode(null);
      onChanged();
    }
  }
  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      <TableWrap>
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th className="pr-3">Usage</th><th className="pr-3">Direction</th><th className="pr-3">Leg</th><th className="pr-3">Prefix</th><th className="pr-3">Unit</th><th className="pr-3">Rate</th><th>Connect fee</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {card.rules.map((r) => (
              <tr key={r.id}><td className="py-1 pr-3">{r.usageKind}</td><td className="pr-3">{r.direction}</td><td className="pr-3">{r.leg}</td><td className="pr-3 font-mono">{r.prefix || '(all)'}</td><td className="pr-3">{r.unit}</td><td className="pr-3 font-mono">{r.rate} {card.currency}</td><td className="font-mono">{r.connectFee}</td></tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <p className="mt-2 text-xs text-slate-500">Rounding: up to {card.rounding.incrementS}s steps, minimum {card.rounding.minimumS}s. {card.notes && `Notes: ${card.notes}`}</p>
      <ErrorNote error={a.error} />
      {mode === null && (
        <div className="mt-3 flex flex-wrap gap-2">
          {card.state === 'draft' && <button type="button" className="btn btn-secondary" onClick={onEdit}>Edit draft</button>}
          {card.state === 'draft' && <button type="button" className="btn btn-primary" onClick={() => setMode('activate')}>Activate</button>}
          {card.state === 'active' && <button type="button" className="btn btn-secondary" onClick={() => setMode('retire')}>Retire</button>}
          <button type="button" className="btn btn-secondary" onClick={() => void act(() => api('POST', `/billing/rate-cards/${card.id}/clone`, {}))} disabled={a.busy}>Clone as new draft</button>
          {card.state === 'draft' && <button type="button" className="btn btn-danger" onClick={() => setMode('delete')}>Delete draft</button>}
        </div>
      )}
      {mode === 'activate' && (
        <ConfirmPanel title={`Activate ${card.name} v${card.version}`} confirmLabel="Activate card" busy={a.busy} error={null} onCancel={() => setMode(null)} onConfirm={() => void act(() => withStepUp(() => api('POST', `/billing/rate-cards/${card.id}/activate`, from ? { effectiveFrom: new Date(from).toISOString() } : {})))}>
          <p>Once active the rules are frozen and cannot be edited. The active card for the same scope is retired at the effective time. Cards never apply to usage before their start, so nothing already rated changes.</p>
          <label className="mt-2 block"><span className="label">Effective from (optional, not in the past; empty = now)</span><input className="input max-w-xs" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        </ConfirmPanel>
      )}
      {mode === 'retire' && (
        <ConfirmPanel title={`Retire ${card.name} v${card.version}`} danger confirmLabel="Retire card" busy={a.busy} error={null} onCancel={() => setMode(null)} onConfirm={() => void act(() => withStepUp(() => api('POST', `/billing/rate-cards/${card.id}/retire`, {})))}>
          <p>New usage of this scope will be unrated until another card is activated. Past usage is unaffected.</p>
        </ConfirmPanel>
      )}
      {mode === 'delete' && (
        <ConfirmPanel title="Delete this draft" danger confirmLabel="Delete draft" busy={a.busy} error={null} onCancel={() => setMode(null)} onConfirm={() => void act(() => api('DELETE', `/billing/rate-cards/${card.id}`))}>
          <p>Only drafts can be deleted. Active and retired cards are kept for audit.</p>
        </ConfirmPanel>
      )}
    </div>
  );
}

function Simulate() {
  const refs = useRefs();
  const a = useAction();
  const [kind, setKind] = useState<'cost' | 'price'>('price');
  const [scopeKey, setScopeKey] = useState('app:*');
  const [usageKind, setUsageKind] = useState('call_leg');
  const [direction, setDirection] = useState('outbound');
  const [leg, setLeg] = useState('endpoint');
  const [number, setNumber] = useState('');
  const [quantity, setQuantity] = useState('60');
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const scopes = kind === 'cost' ? ['trunk:*', ...refs.trunks.map((t) => `trunk:${t.name}`)] : ['app:*', ...refs.apps.map((x) => `app:${x.id}`)];
  async function run(e: FormEvent) {
    e.preventDefault();
    const q = Number(quantity);
    if (!Number.isFinite(q) || q < 0) return setLocal('Quantity must be a number of 0 or more.');
    if (number && !/^\+[0-9]{1,15}$/.test(number)) return setLocal('The number must look like +919812345678.');
    setLocal(null);
    const r = await a.run(() => api<Record<string, unknown>>('POST', '/billing/rate-cards/simulate', { kind, scopeKey, usageKind, direction, leg, number: number || undefined, quantity: q }));
    if (r) setResult(r);
  }
  return (
    <Section title="Simulate a rating" hint="Calculates a charge from the active cards without writing anything. Quantity is in seconds for call legs and audio, days for DID rental, byte-days for storage, tokens for AI tokens.">
      <form onSubmit={run} aria-label="Simulate rating">
        <div className="grid grid-cols-2 gap-x-3 md:grid-cols-4">
          <Field label="Card type"><select className="input" value={kind} onChange={(e) => { const k = e.target.value as 'cost' | 'price'; setKind(k); setScopeKey(k === 'cost' ? 'trunk:*' : 'app:*'); }}><option value="price">price</option><option value="cost">cost</option></select></Field>
          <Field label="Scope"><select className="input" value={scopeKey} onChange={(e) => setScopeKey(e.target.value)}>{scopes.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="Usage kind"><select className="input" value={usageKind} onChange={(e) => setUsageKind(e.target.value)}>{USAGE_KINDS.map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="Direction"><select className="input" value={direction} onChange={(e) => setDirection(e.target.value)}>{['inbound', 'outbound', 'internal'].map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="Leg"><select className="input" value={leg} onChange={(e) => setLeg(e.target.value)}>{['trunk', 'endpoint'].map((u) => <option key={u}>{u}</option>)}</select></Field>
          <Field label="Number (optional)"><input className="input font-mono" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="+91…" /></Field>
          <Field label="Quantity"><input className="input" inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></Field>
        </div>
        {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
        <ErrorNote error={a.error} />
        <SubmitButton busy={a.busy} className="btn btn-secondary">Simulate</SubmitButton>
      </form>
      {result && (
        <div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm" data-testid="simulate-result">
          {typeof result.rated !== 'object' || result.rated === null ? (
            <p><Badge tone="amber">unrated</Badge> {String(result.reason ?? 'No active card or rule matches.')}</p>
          ) : (
            <p>
              <strong>{String((result.rated as Record<string, unknown>).amount ?? '')}</strong> for {String((result.rated as Record<string, unknown>).billableUnits)} billable units (card v{String((result.rated as Record<string, unknown>).cardVersion)}, rule {String((result.rated as Record<string, unknown>).ruleId)}).
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

export function RateCards() {
  const [kind, setKind] = useState('');
  const [state, setState] = useState('');
  const path = `/billing/rate-cards${qs({ kind, state })}`;
  const q = useLoad<unknown>(path);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<RateCardView | 'new' | null>(null);
  const cards = q.data ? listOf<RateCardView>(q.data, 'cards') : null;
  return (
    <>
      <Section title="Rate cards" hint="Cost cards = operator charges per trunk. Price cards = your charges per application. Active cards are immutable and never back-dated." actions={<button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>New rate card</button>}>
        <div className="mb-3 flex flex-wrap gap-3">
          <label className="text-sm">Type <select className="input ml-1 inline-block w-auto" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">all</option><option value="cost">cost</option><option value="price">price</option></select></label>
          <label className="text-sm">State <select className="input ml-1 inline-block w-auto" value={state} onChange={(e) => setState(e.target.value)}><option value="">all</option><option value="draft">draft</option><option value="active">active</option><option value="retired">retired</option></select></label>
        </div>
        {editing && <CardEditor key={editing === 'new' ? 'new' : editing.id} card={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); void q.reload(); }} />}
        {cards === null ? (
          q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
        ) : cards.length === 0 ? (
          <EmptyState testId="rate-cards-empty">No rate cards. Rates are never pre-filled: enter your operator's and your own rates. Without a matching card usage stays "unrated" and is not charged.</EmptyState>
        ) : (
          <div className="space-y-3" data-testid="rate-card-list">
            {cards.map((c) => (
              <div key={c.id} className="rounded-lg border border-slate-200 p-3">
                <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                  <span className="min-w-0">
                    <span className="font-medium">{c.name}</span> <span className="text-xs text-slate-500">v{c.version} · {c.kind} · {c.scopeLabel} · {c.currency}</span>
                    <span className="block text-xs text-slate-500">{c.effectiveFrom ? `from ${fmtTime(c.effectiveFrom)}` : 'not active yet'}{c.effectiveTo ? ` until ${fmtTime(c.effectiveTo)}` : ''}</span>
                  </span>
                  <StatusBadge status={c.state} />
                </button>
                {open === c.id && <CardDetail card={c} onChanged={() => void q.reload()} onEdit={() => setEditing(c)} />}
              </div>
            ))}
          </div>
        )}
      </Section>
      <Simulate />
      <Info>Activation needs a fresh verification. A new version of a card is created by cloning it; the previous version stays valid for usage before the new start time.</Info>
    </>
  );
}

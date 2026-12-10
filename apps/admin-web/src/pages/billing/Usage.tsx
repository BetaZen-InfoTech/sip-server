import { useState } from 'react';
import type { UsageRecordView } from '../../api';
import { Badge, EmptyState, Loading, LoadFailed, TableWrap } from '../../ui';
import { LoadMore, Section, StatusBadge, currentPeriod, fmtNum, fmtTime, useRefs, usePaged } from '../ops-common';

const FLAG_HELP: Record<string, string> = {
  no_cdr: 'No CDR arrived for this trunk leg within the grace period; the runtime duration was used.',
  billsec_mismatch: 'Runtime and CDR durations differ by more than the tolerance; the CDR value is used for trunk legs.',
  cdr_only: 'Only a CDR exists (no controller session).',
  no_cost_rule: 'No active cost card or rule matched.',
  no_price_rule: 'No active price card or rule matched.',
  currency_mismatch: 'Cost and price currencies differ.',
};

export function Usage() {
  const refs = useRefs();
  const [period, setPeriod] = useState(currentPeriod());
  const [appId, setAppId] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [trunk, setTrunk] = useState('');
  const periodOk = period === '' || /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
  const q = usePaged<UsageRecordView>('/billing/usage', { period: periodOk ? period : '', appId, kind, status, trunk, limit: 50 });
  return (
    <Section title="Usage records" hint="One record per call leg, DID day and recording day. Full phone numbers are never stored: only the first digits and a keyed hash.">
      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-5">
        <label className="text-sm">Period (YYYY-MM)<input className="input" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-12" aria-invalid={!periodOk} />{!periodOk && <span className="text-xs text-rose-700">Use YYYY-MM.</span>}</label>
        <label className="text-sm">Application<select className="input" value={appId} onChange={(e) => setAppId(e.target.value)}><option value="">all</option>{refs.apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label className="text-sm">Kind<select className="input" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">all</option>{['call_leg', 'did_rental', 'recording_storage', 'ai_tokens', 'ai_audio', 'translation'].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="text-sm">Status<select className="input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">all</option>{['provisional', 'final', 'unrated', 'excluded'].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label className="text-sm">Trunk<select className="input" value={trunk} onChange={(e) => setTrunk(e.target.value)}><option value="">all</option>{refs.trunks.map((t) => <option key={t.id}>{t.name}</option>)}</select></label>
      </div>
      {q.items === null ? (
        q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
      ) : q.items.length === 0 ? (
        <EmptyState testId="usage-empty">No usage records match. Records appear a few minutes after a call ends; legs wait for their CDR before they are final.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full min-w-[60rem] text-left text-sm" data-testid="usage-table">
            <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">When</th><th className="pr-3">Kind</th><th className="pr-3">Application</th><th className="pr-3">Trunk / endpoint</th><th className="pr-3">Dir.</th><th className="pr-3">Quantity</th><th className="pr-3">Status</th><th className="pr-3">Cost</th><th className="pr-3">Price</th><th>Flags</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {q.items.map((u) => (
                <tr key={u.id} className="align-top">
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(u.occurredAt)}</td>
                  <td className="pr-3">{u.kind}</td>
                  <td className="pr-3">{u.appName ?? '—'}</td>
                  <td className="pr-3">{u.trunk ?? u.endpoint ?? '—'}{u.numberPrefix && <span className="block font-mono text-xs text-slate-500">{u.numberPrefix}…</span>}</td>
                  <td className="pr-3">{u.direction ?? '—'}</td>
                  <td className="pr-3 whitespace-nowrap">{fmtNum(u.quantity, 2)} {u.quantityUnit}{u.cdrBillsec !== null && <span className="block text-xs text-slate-500">CDR {u.cdrBillsec}s / runtime {u.runtimeSeconds ?? '—'}s</span>}</td>
                  <td className="pr-3"><StatusBadge status={u.status} /></td>
                  <td className="pr-3 whitespace-nowrap">{u.cost ? `${u.cost.amount} ${u.cost.currency}` : '—'}</td>
                  <td className="pr-3 whitespace-nowrap">{u.price ? `${u.price.amount} ${u.price.currency}` : '—'}</td>
                  <td>{u.flags.map((f) => <span key={f} title={FLAG_HELP[f] ?? f} className="mr-1 inline-block"><Badge tone="amber">{f}</Badge></span>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
    </Section>
  );
}

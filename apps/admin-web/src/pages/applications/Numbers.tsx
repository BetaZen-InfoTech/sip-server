import { useMemo, useState, type FormEvent } from 'react';
import { api, listOf, type ApplicationDetail, type DidAllocation, type SipOverview, type Tenant, type VoiceAccount } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, formatTime, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { useAction, useResource } from './hooks';

export function Numbers({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const alloc = useResource(async () => listOf<DidAllocation>(await api('GET', `/applications/${app.id}/dids`), 'allocations', 'dids'), [app.id]);
  const sip = useResource(() => api<SipOverview>('GET', '/sip/overview'), [app.id]);
  const tenants = useResource(async () => listOf<Tenant>(await api('GET', `/applications/${app.id}/tenants`), 'tenants'), [app.id]);
  const accounts = useResource(async () => listOf<VoiceAccount>(await api('GET', `/applications/${app.id}/voice-accounts`), 'voiceAccounts'), [app.id]);
  const { busy, error: actionError, run } = useAction();
  const [number, setNumber] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [note, setNote] = useState('');

  const tenantName = useMemo(() => new Map((tenants.data ?? []).map((t) => [t.id, t.name])), [tenants.data]);
  const accountName = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a.displayName])), [accounts.data]);

  // Which DIDs may be allocated: not yet allocated to this application, and not routed to another application's endpoint.
  const candidates = useMemo(() => {
    const mine = new Set((alloc.data ?? []).map((d) => d.number));
    const epApp = new Map((sip.data?.endpoints ?? []).map((e) => [e.id, e.appId ?? null]));
    return (sip.data?.dids ?? [])
      .filter((d) => !mine.has(d.number))
      .map((d) => {
        const owner = d.routeEndpointId ? (epApp.get(d.routeEndpointId) ?? null) : null;
        return { number: d.number, label: d.label, blocked: owner && owner !== app.id ? 'routed to another application' : null };
      });
  }, [alloc.data, sip.data, app.id]);

  async function allocate(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await withStepUp(() => api('POST', `/applications/${app.id}/dids`, { number, ...(tenantId ? { tenantId } : {}), ...(note.trim() ? { note: note.trim() } : {}) }));
      setNumber('');
      setNote('');
      await alloc.reload(true);
    });
  }

  const loading = (alloc.loading && !alloc.data) || (sip.loading && !sip.data);
  const failed = (alloc.error && !alloc.data) || (sip.error && !sip.data);

  return (
    <section className="card p-5" data-testid="app-numbers">
      <h3 className="font-medium">Numbers</h3>
      <p className="mt-1 text-sm text-slate-600">
        A number allocated here gives the application its inbound call events and lets its voice accounts use it as caller ID. Allocating needs no apply. Which voice account answers a number is set
        on the SIP page (that part does need an apply).
      </p>
      <ErrorNote error={actionError} />
      {loading ? (
        <Loading />
      ) : failed ? (
        <LoadFailed
          error={alloc.error ?? sip.error}
          onRetry={() => {
            void alloc.reload();
            void sip.reload();
          }}
        />
      ) : (alloc.data ?? []).length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="numbers-empty">No number is allocated to this application. Add numbers on the SIP page first, then allocate one below.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="did-allocation-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Number</th>
                <th className="pr-3">Tenant</th>
                <th className="pr-3">Inbound route</th>
                <th className="pr-3">Caller ID use</th>
                <th className="pr-3">Allocated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {alloc.data!.map((d) => (
                <tr key={d.number} className="border-t border-slate-100 align-top" data-testid={`did-alloc-${d.number}`}>
                  <td className="py-1.5 pr-3 font-mono">{d.number}</td>
                  <td className="pr-3">{d.tenantId ? (tenantName.get(d.tenantId) ?? '—') : <span className="text-slate-500">any tenant</span>}</td>
                  <td className="pr-3">{d.inboundVoiceAccountId ? (accountName.get(d.inboundVoiceAccountId) ?? 'a voice account') : <span className="text-slate-500">not routed</span>}</td>
                  <td className="pr-3">{d.callerIdUsers ? <Badge tone="blue">{d.callerIdUsers} account(s)</Badge> : <span className="text-slate-500">—</span>}</td>
                  <td className="pr-3 text-xs">{formatTime(d.allocatedAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    <button
                      className="btn btn-secondary px-2 py-1 text-xs"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Release ${d.number}? The application stops receiving its events. This is refused while an account uses it.`))
                          void run(async () => {
                            await api('DELETE', `/applications/${app.id}/dids/${encodeURIComponent(d.number)}`);
                            await alloc.reload(true);
                          });
                      }}
                    >
                      Release
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <form onSubmit={allocate} className="mt-4 border-t border-slate-100 pt-4">
        <h4 className="mb-3 text-sm font-medium">Allocate a number</h4>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field label="Number to allocate">
            <select className="input" value={number} onChange={(e) => setNumber(e.target.value)} required>
              <option value="">Choose a number…</option>
              {candidates.map((c) => (
                <option key={c.number} value={c.number} disabled={!!c.blocked}>
                  {c.number}
                  {c.label ? ` (${c.label})` : ''}
                  {c.blocked ? ` - ${c.blocked}` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Restrict to tenant (optional)">
            <select className="input" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
              <option value="">Any tenant</option>
              {(tenants.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note (optional)">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          </Field>
        </div>
        {sip.data && candidates.length === 0 && <p className="mb-3 text-sm text-slate-600">There is no unallocated number. Add one on the SIP page.</p>}
        <SubmitButton busy={busy} className="btn btn-primary">
          Allocate number
        </SubmitButton>
      </form>
    </section>
  );
}

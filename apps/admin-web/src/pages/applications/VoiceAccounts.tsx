import { useMemo, useState, type FormEvent } from 'react';
import { api, listOf, type AppPolicy, type ApplicationDetail, type DidAllocation, type Tenant, type VoiceAccount, type VoiceAccountCreated, type VoiceAccountRotated } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, SecretOnce, SubmitButton, TableWrap } from '../../ui';
import { useAction, useResource } from './hooks';

const STATE_TONE = { pending_apply: 'amber', active: 'green', disabled: 'gray' } as const;

export function VoiceAccounts({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const accounts = useResource(async () => listOf<VoiceAccount>(await api('GET', `/applications/${app.id}/voice-accounts`), 'voiceAccounts'), [app.id]);
  const tenants = useResource(async () => listOf<Tenant>(await api('GET', `/applications/${app.id}/tenants`), 'tenants'), [app.id]);
  const dids = useResource(async () => listOf<DidAllocation>(await api('GET', `/applications/${app.id}/dids`), 'allocations', 'dids'), [app.id]);
  const policy = useResource(async () => (await api<{ policy: AppPolicy }>('GET', `/applications/${app.id}/policy`)).policy, [app.id]);
  const { busy, error: actionError, run } = useAction();
  const [editing, setEditing] = useState<VoiceAccount | null>(null);
  const [edit, setEdit] = useState({ displayName: '', externalRef: '', webrtc: false, incomingMode: 'sip' as 'sip' | 'claim' });
  const [tenantFilter, setTenantFilter] = useState('');
  const [secret, setSecret] = useState<{ items: { label: string; value: string }[]; notice: string; title: string } | null>(null);
  const [form, setForm] = useState({ tenantId: '', displayName: '', externalRef: '', outboundDid: '', allowedPrefixes: '', maxContacts: '1', webrtc: false, incomingMode: 'sip' as 'sip' | 'claim' });
  // A claim account rings nowhere unless something tells the devices: a webhook for call.ringing or direct push.
  const hasRingHook = app.webhooks.some((w) => w.enabled && w.events.includes('call.ringing'));
  const noRingRoute = !hasRingHook && !policy.data?.ring?.directPush;

  const tenantName = useMemo(() => new Map((tenants.data ?? []).map((t) => [t.id, t.name])), [tenants.data]);
  const rows = (accounts.data ?? []).filter((a) => !tenantFilter || a.tenantId === tenantFilter);
  const usableTenants = (tenants.data ?? []).filter((t) => t.status === 'active' && t.usable);

  async function create(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const prefixes = form.allowedPrefixes
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const body: Record<string, unknown> = { tenantId: form.tenantId, displayName: form.displayName.trim(), maxContacts: Number(form.maxContacts) };
      if (form.externalRef.trim()) body.externalRef = form.externalRef.trim();
      if (form.outboundDid) body.outboundDid = form.outboundDid;
      if (prefixes.length) body.allowedPrefixes = prefixes;
      if (form.webrtc) body.webrtc = true;
      if (form.incomingMode === 'claim') body.incomingMode = 'claim';
      const r = await withStepUp(() => api<VoiceAccountCreated>('POST', `/applications/${app.id}/voice-accounts`, body));
      setSecret({
        title: 'created',
        notice: r.notice,
        items: [
          { label: 'sip_username', value: r.sip.username },
          { label: 'sip_password', value: r.sip.password },
          { label: 'sip_domain', value: `${r.sip.domain}:${r.sip.port}` },
        ],
      });
      setForm({ ...form, displayName: '', externalRef: '', webrtc: false, incomingMode: 'sip' });
      await accounts.reload(true);
    });
  }

  function startEdit(a: VoiceAccount) {
    setEditing(a);
    setEdit({ displayName: a.displayName, externalRef: a.externalRef ?? '', webrtc: a.webrtc === true, incomingMode: a.incomingMode ?? 'sip' });
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editing || !edit.displayName.trim()) return;
    await run(async () => {
      const body: Record<string, unknown> = { displayName: edit.displayName.trim(), webrtc: edit.webrtc, incomingMode: edit.incomingMode };
      if (edit.externalRef.trim()) body.externalRef = edit.externalRef.trim();
      await withStepUp(() => api('PATCH', `/applications/${app.id}/voice-accounts/${editing.id}`, body));
      setEditing(null);
      await accounts.reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="app-voice-accounts">
      <h3 className="font-medium">Voice accounts</h3>
      <p className="mt-1 text-sm text-slate-600">
        A voice account is a SIP login the application's agents use. A new or changed account stays <strong>pending apply</strong> until you apply the SIP configuration (SIP page); it is
        not reported as working before Asterisk has it. Phones register only from networks listed under SIP → SIP access networks (Phone networks).
      </p>
      <ErrorNote error={actionError} />
      {secret && (
        <div className="my-3" data-testid="voice-account-secret">
          <SecretOnce items={secret.items} notice={secret.notice} onDone={() => setSecret(null)} />
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <select className="input max-w-xs" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)} aria-label="Filter by tenant">
          <option value="">All tenants</option>
          {(tenants.data ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>

      {accounts.loading && !accounts.data ? (
        <Loading />
      ) : accounts.error && !accounts.data ? (
        <LoadFailed error={accounts.error} onRetry={() => void accounts.reload()} />
      ) : rows.length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="voice-accounts-empty">
            {(accounts.data ?? []).length === 0
              ? 'No voice accounts yet. Set the Policy & quotas (maximum accounts and an extension range) and create a tenant first, then create an account below.'
              : 'No voice account for this tenant.'}
          </EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="voice-account-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Name</th>
                <th className="pr-3">Tenant</th>
                <th className="pr-3">Login</th>
                <th className="pr-3">State</th>
                <th className="pr-3">By</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-slate-100 align-top" data-testid={`voice-account-${a.sip.username}`}>
                  <td className="py-1.5 pr-3">
                    {a.displayName}
                    {a.externalRef && <div className="font-mono text-xs text-slate-500">{a.externalRef}</div>}
                  </td>
                  <td className="pr-3">{tenantName.get(a.tenantId) ?? '—'}</td>
                  <td className="pr-3 font-mono text-xs">
                    {a.sip.username}
                    <div className="text-slate-500">ext. {a.sip.extension}</div>
                  </td>
                  <td className="pr-3">
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={STATE_TONE[a.state]}>{a.state === 'pending_apply' ? 'pending apply' : a.state}</Badge>
                      {a.credentialsPending && <Badge tone="amber">credentials pending</Badge>}
                      {a.webrtc && <Badge tone="blue">WebRTC</Badge>}
                      {a.incomingMode === 'claim' && <Badge tone="blue">incoming: claim</Badge>}
                      {a.incomingMode === 'claim' && noRingRoute && (
                        <Badge tone="amber">no ring notification route</Badge>
                      )}
                    </div>
                    {a.state === 'pending_apply' && (
                      <a className="mt-1 block text-xs text-sky-700 underline" href="#/sip">
                        Apply SIP configuration
                      </a>
                    )}
                  </td>
                  <td className="pr-3 text-xs">{a.createdBy ?? '—'}</td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={() => startEdit(a)}>
                      Edit
                    </button>{' '}
                    <button
                      className="btn btn-secondary px-2 py-1 text-xs"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const r = await withStepUp(() => api<VoiceAccountRotated>('POST', `/applications/${app.id}/voice-accounts/${a.id}/rotate`));
                          setSecret({
                            title: 'rotated',
                            notice: r.notice,
                            items: [
                              { label: 'sip_username', value: r.sip.username },
                              { label: 'sip_password', value: r.sip.password },
                            ],
                          });
                          await accounts.reload(true);
                        })
                      }
                    >
                      Rotate
                    </button>{' '}
                    {a.enabled ? (
                      <button
                        className="btn btn-secondary px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Disable ${a.displayName}? The login stops working after the next apply.`))
                            void run(async () => {
                              await api('POST', `/applications/${app.id}/voice-accounts/${a.id}/disable`);
                              await accounts.reload(true);
                            });
                        }}
                      >
                        Disable
                      </button>
                    ) : (
                      <button
                        className="btn btn-secondary px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await withStepUp(() => api('POST', `/applications/${app.id}/voice-accounts/${a.id}/enable`));
                            await accounts.reload(true);
                          })
                        }
                      >
                        Enable
                      </button>
                    )}{' '}
                    <button
                      className="btn btn-danger px-2 py-1 text-xs"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete voice account ${a.displayName}? Its SIP login is removed at the next apply. This is refused while a number routes to it.`))
                          void run(async () => {
                            await withStepUp(() => api('DELETE', `/applications/${app.id}/voice-accounts/${a.id}`));
                            await accounts.reload(true);
                          });
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      {editing && (
        <form onSubmit={saveEdit} className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4" data-testid="voice-account-edit">
          <h4 className="mb-3 text-sm font-medium">Edit {editing.sip.username}</h4>
          <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
            <Field label="Edit voice account name">
              <input className="input" value={edit.displayName} onChange={(e) => setEdit({ ...edit, displayName: e.target.value })} required maxLength={80} />
            </Field>
            <Field label="Edit application's own ID">
              <input className="input font-mono" value={edit.externalRef} onChange={(e) => setEdit({ ...edit, externalRef: e.target.value })} />
            </Field>
          </div>
          <ModeFields webrtc={edit.webrtc} mode={edit.incomingMode} onWebrtc={(v) => setEdit({ ...edit, webrtc: v })} onMode={(v) => setEdit({ ...edit, incomingMode: v })} />
          <p className="mb-3 text-xs text-slate-500">Changing WebRTC or the incoming mode needs a new SIP apply before it takes effect.</p>
          <div className="flex gap-2">
            <SubmitButton busy={busy} className="btn btn-primary">
              Save changes
            </SubmitButton>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <form onSubmit={create} className="mt-4 border-t border-slate-100 pt-4">
        <h4 className="mb-3 text-sm font-medium">New voice account</h4>
        {tenants.data && usableTenants.length === 0 && <p className="mb-3 text-sm text-amber-800">Create an active, mapped tenant first (Tenants tab).</p>}
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="Voice account tenant">
            <select className="input" value={form.tenantId} onChange={(e) => setForm({ ...form, tenantId: e.target.value })} required>
              <option value="">Choose a tenant…</option>
              {usableTenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Voice account name">
            <input className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required minLength={1} maxLength={80} />
          </Field>
          <Field label="Application's own ID (optional)" hint="For example the employee or voice account ID in the application. Unique per application.">
            <input className="input font-mono" value={form.externalRef} onChange={(e) => setForm({ ...form, externalRef: e.target.value })} />
          </Field>
          <Field label="Simultaneous registrations">
            <select className="input" value={form.maxContacts} onChange={(e) => setForm({ ...form, maxContacts: e.target.value })}>
              {['1', '2', '3'].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
          <Field label="Outbound caller ID (optional)" hint="Only numbers allocated to this application. Needs outbound enabled in Policy & quotas.">
            <select className="input" value={form.outboundDid} onChange={(e) => setForm({ ...form, outboundDid: e.target.value })}>
              <option value="">Internal calls only</option>
              {(dids.data ?? []).map((d) => (
                <option key={d.number} value={d.number}>
                  {d.number}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Allowed prefixes (optional, comma separated)" hint="Default: the application's policy prefixes.">
            <input className="input font-mono" value={form.allowedPrefixes} onChange={(e) => setForm({ ...form, allowedPrefixes: e.target.value })} placeholder="+91" />
          </Field>
        </div>
        <ModeFields webrtc={form.webrtc} mode={form.incomingMode} onWebrtc={(v) => setForm({ ...form, webrtc: v })} onMode={(v) => setForm({ ...form, incomingMode: v })} />
        <SubmitButton busy={busy} className="btn btn-primary">
          Create voice account
        </SubmitButton>
      </form>
    </section>
  );
}

function ModeFields({ webrtc, mode, onWebrtc, onMode }: { webrtc: boolean; mode: 'sip' | 'claim'; onWebrtc: (v: boolean) => void; onMode: (v: 'sip' | 'claim') => void }) {
  return (
    <div className="mb-4 space-y-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={webrtc} onChange={(e) => onWebrtc(e.target.checked)} />
        WebRTC (browser or mobile app connects over secure WebSocket)
      </label>
      <Field label="Incoming call mode" hint='"sip" rings the registered SIP phones. "claim" keeps the caller ringing while the application notifies devices; the first device to answer joins the call.'>
        <select className="input max-w-sm" value={mode} onChange={(e) => onMode(e.target.value as 'sip' | 'claim')}>
          <option value="sip">sip (ring registered phones)</option>
          <option value="claim">claim (application notifies devices)</option>
        </select>
      </Field>
    </div>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import type { ApplicationDetail } from '../../api';
import { profilesApi, type BindingTestResult, type BizenlyProfile } from '../../api-profiles';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { useAction, useResource } from './hooks';
import { MappingEditor } from './MappingEditor';

/** Bizenly: behaviour profile, owner-controlled mapping, workstations and a binding tester (no token is issued by the test). */
export function BizenlyTab({ app, onChanged }: { app: ApplicationDetail; onChanged: () => void }) {
  return (
    <div className="space-y-6" data-testid="bizenly-tab">
      <ProfileCard app={app} />
      <section className="card p-5">
        <h3 className="mb-3 font-medium">Mapping</h3>
        <MappingEditor app={app} onSaved={onChanged} />
      </section>
      <Workstations app={app} />
      <BindingTester app={app} />
    </div>
  );
}

function ProfileCard({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const { data, error, loading, reload } = useResource(() => profilesApi.get(app.id), [app.id]);
  const { busy, error: saveError, run } = useAction();
  const [form, setForm] = useState<BizenlyProfile | null>(null);
  const [limit, setLimit] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data?.bizenly) {
      setForm(data.bizenly);
      setLimit(data.bizenly.maxVoiceAccountsPerWorkstation == null ? '' : String(data.bizenly.maxVoiceAccountsPerWorkstation));
    }
  }, [data]);

  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  if (!form) return <EmptyState>No Bizenly profile is available for this application.</EmptyState>;

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    let max: number | null = null;
    if (limit.trim()) {
      const n = Number(limit);
      if (!Number.isInteger(n) || n < 1 || n > 10000) return setProblem('The limit is a whole number from 1 to 10000, or empty for no limit.');
      max = n;
    }
    setProblem(null);
    const loosening = data?.bizenly?.requireBinding === 'workstation' && form!.requireBinding === 'none';
    if (loosening && !window.confirm('Turn token binding off? Tokens that are not bound to a workstation can then reach every workstation of this application.')) return;
    const r = await run(() => withStepUp(() => profilesApi.save(app.id, { ...form!, maxVoiceAccountsPerWorkstation: max })));
    if (r) {
      setSaved(true);
      await reload(true);
    }
  }

  return (
    <section className="card p-5" data-testid="bizenly-profile">
      <h3 className="font-medium">Profile</h3>
      <p className="mb-3 mt-1 text-sm text-slate-600">
        Bizenly obtains tokens with its client credentials. When binding is required, a token must be bound to a workstation (or narrower) and can only reach that
        workstation's tenant, voice accounts, calls and WhatsApp connection.
      </p>
      <form onSubmit={save} aria-label="Bizenly profile">
        <ErrorNote error={saveError} />
        {problem && (
          <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {problem}
          </div>
        )}
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="Token binding" hint="Recommended: workstation. Unbound tokens are refused on resource routes.">
            <select className="input" value={form.requireBinding} onChange={(e) => setForm({ ...form, requireBinding: e.target.value as BizenlyProfile['requireBinding'] })}>
              <option value="workstation">Required: bind tokens to a workstation</option>
              <option value="none">Not required (any token reaches the whole application)</option>
            </select>
          </Field>
          <Field label="Default incoming-call mode" hint="For voice accounts Bizenly creates: SIP phone, or claim (mobile app answers after a push).">
            <select className="input" value={form.defaultIncomingMode} onChange={(e) => setForm({ ...form, defaultIncomingMode: e.target.value as BizenlyProfile['defaultIncomingMode'] })}>
              <option value="sip">SIP registration</option>
              <option value="claim">Claim (push to the mobile app)</option>
            </select>
          </Field>
          <Field label="Voice accounts per workstation (optional)">
            <input className="input" inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="no limit" />
          </Field>
          <div className="mb-4 flex items-center">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.allowTenantProvisioning} onChange={(e) => setForm({ ...form, allowTenantProvisioning: e.target.checked })} />
              Bizenly may create the tenant of a mapped workstation itself
            </label>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <SubmitButton busy={busy} className="btn btn-primary">
            Save profile
          </SubmitButton>
          {saved && <Badge tone="green">saved</Badge>}
        </div>
      </form>
    </section>
  );
}

function Workstations({ app }: { app: ApplicationDetail }) {
  const { data, error, loading, reload } = useResource(() => profilesApi.workstations(app.id), [app.id, app.updatedAt]);
  return (
    <section className="card p-5" data-testid="bizenly-workstations">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-medium">Workstations</h3>
        <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => void reload()}>
          Refresh
        </button>
      </div>
      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <LoadFailed error={error} onRetry={() => void reload()} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState testId="bizenly-workstations-empty">No workstations are mapped yet. Add an agency with its workstation IDs in the mapping above.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Workstation</th>
                <th className="pr-3">Agency</th>
                <th className="pr-3">Tenant</th>
                <th className="pr-3">Voice accounts</th>
                <th>Storefronts</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.workstationId} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 font-mono text-xs">{w.workstationId}</td>
                  <td className="pr-3 font-mono text-xs">{w.agencyId ?? '—'}</td>
                  <td className="pr-3 text-xs">
                    {w.tenantId ? (
                      <>
                        {w.tenantName ?? w.tenantId} <Badge tone={w.tenantStatus === 'active' ? 'green' : 'amber'}>{w.tenantStatus ?? 'unknown'}</Badge>
                      </>
                    ) : (
                      <Badge tone="gray">no tenant yet</Badge>
                    )}
                  </td>
                  <td className="pr-3">{w.voiceAccounts}</td>
                  <td className="break-all text-xs">{w.storefronts.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

function BindingTester({ app }: { app: ApplicationDetail }) {
  const { busy, error, run } = useAction();
  const [workstationId, setWorkstationId] = useState('');
  const [agencyId, setAgencyId] = useState('');
  const [storefrontHost, setStorefrontHost] = useState('');
  const [voiceAccountId, setVoiceAccountId] = useState('');
  const [result, setResult] = useState<BindingTestResult | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, string> = {};
    if (workstationId.trim()) body.workstationId = workstationId.trim();
    if (agencyId.trim()) body.agencyId = agencyId.trim();
    if (storefrontHost.trim()) body.storefrontHost = storefrontHost.trim().toLowerCase();
    if (voiceAccountId.trim()) body.voiceAccountId = voiceAccountId.trim();
    setResult(null);
    const r = await run(() => profilesApi.bindingTest(app.id, body));
    if (r) setResult(r);
  }

  return (
    <section className="card p-5" data-testid="bizenly-binding-test">
      <h3 className="font-medium">Binding tester</h3>
      <p className="mb-3 mt-1 text-sm text-slate-600">Checks how a token with these parameters would be bound, without issuing any token. Use it to verify the mapping before Bizenly goes live.</p>
      <form onSubmit={submit} aria-label="Binding test">
        <ErrorNote error={error} />
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="Workstation ID">
            <input className="input font-mono" value={workstationId} onChange={(e) => setWorkstationId(e.target.value)} />
          </Field>
          <Field label="Agency ID">
            <input className="input font-mono" value={agencyId} onChange={(e) => setAgencyId(e.target.value)} />
          </Field>
          <Field label="Storefront hostname">
            <input className="input font-mono" value={storefrontHost} onChange={(e) => setStorefrontHost(e.target.value)} />
          </Field>
          <Field label="Voice account ID">
            <input className="input font-mono" value={voiceAccountId} onChange={(e) => setVoiceAccountId(e.target.value)} />
          </Field>
        </div>
        <SubmitButton busy={busy} className="btn btn-secondary">
          Test binding
        </SubmitButton>
      </form>
      {result && (
        <div className={`mt-4 rounded-lg border p-3 text-sm ${result.ok ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'}`} data-testid="binding-result">
          {result.ok ? (
            <>
              <p className="font-medium text-emerald-800">Binding accepted.</p>
              <p className="mt-1 text-xs text-slate-700">
                Reaches {result.tenantIds.length} tenant(s). Agency {result.binding?.agencyId ?? '—'}, workstation {result.binding?.workstationId ?? '—'}, voice account {result.binding?.voiceAccountId ?? '—'}.
              </p>
            </>
          ) : (
            <p className="text-rose-800">
              <span className="font-mono text-xs" data-testid="binding-error-code">{result.error?.code}</span> {result.error?.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

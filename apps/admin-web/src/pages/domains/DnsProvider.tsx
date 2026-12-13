import { useEffect, useState, type FormEvent } from 'react';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, LoadFailed, Loading, SubmitButton, TableWrap, formatTime } from '../../ui';
import { ConfirmDialog } from '../voice/common';
import { providerApi, type ApplyResult, type DnsPlan, type ProviderKind, type ProviderView } from './api';

const ACTION_TONE = { create: 'blue', update: 'amber', none: 'green', blocked: 'red' } as const;
const ACTION_LABEL = { create: 'Create', update: 'Update', none: 'Already correct', blocked: 'Needs attention' } as const;

/**
 * Optional DNS provider integration. Manual mode (default) changes nothing: the owner creates the records from the
 * list above. With a provider the panel can plan and apply the A records of this product's own hostnames only.
 */
export function DnsProvider({ onApplied }: { onApplied?: () => void }) {
  const withStepUp = useStepUp();
  const [view, setView] = useState<ProviderView | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [provider, setProvider] = useState<ProviderKind>('manual');
  const [zone, setZone] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [serverId, setServerId] = useState('localhost');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<DnsPlan | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<ApplyResult | null>(null);

  async function load() {
    try {
      const v = await providerApi.get();
      setView(v);
      setProvider(v.provider);
      setZone(v.zoneIsDefault ? '' : (v.zone ?? ''));
      setBaseUrl(v.baseUrl ?? '');
      setServerId(v.serverId);
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = {
        provider,
        zone: zone.trim() || null,
        ...(provider === 'powerdns' ? { baseUrl: baseUrl.trim(), serverId: serverId.trim() || 'localhost' } : {}),
        ...(token ? { token } : {}),
      };
      const v = await withStepUp(() => providerApi.put(body));
      setToken('');
      setView(v);
      setPlan(null);
      setApplied(null);
      setTestMsg(null);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function removeToken() {
    setSaving(true);
    setError(null);
    try {
      setView(await withStepUp(() => providerApi.put({ provider, clearToken: true })));
      setPlan(null);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    setTesting(true);
    setError(null);
    try {
      setTestMsg(await providerApi.test());
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setTesting(false);
    }
  }

  async function runPlan() {
    setPlanning(true);
    setError(null);
    setApplied(null);
    try {
      setPlan(await providerApi.plan());
    } catch (err) {
      setPlan(null);
      setError(err);
    } finally {
      setPlanning(false);
    }
  }

  async function runApply() {
    if (!plan) return;
    setApplying(true);
    setError(null);
    try {
      const r = await withStepUp(() => providerApi.apply(plan.hash));
      setApplied(r);
      setConfirm(false);
      setPlan(null);
      await load();
      onApplied?.();
    } catch (err) {
      setConfirm(false);
      setError(err);
    } finally {
      setApplying(false);
    }
  }

  if (loadError && !view) return <LoadFailed error={loadError} onRetry={() => void load()} />;
  if (!view) return <Loading />;

  const ops = plan?.hosts.flatMap((h) => h.ops) ?? [];
  const live = view.provider !== 'manual';

  return (
    <div className="space-y-4" data-testid="dns-provider">
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
        <p>
          <strong>Optional.</strong> By default ("Manual") you create the records above at your DNS provider yourself. If you prefer, give this panel a token and it
          creates or corrects only the A records of the hostnames listed above. It never reads or changes MX, TXT, NS, your website records or the zone apex, and
          it always writes "DNS only" (no proxy).
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            <strong>Cloudflare:</strong> My Profile → API Tokens → Create Token → permission <strong>Zone / DNS / Edit</strong>, resources{' '}
            <strong>Include → Specific zone → your one domain</strong>. No other permission is needed.
          </li>
          <li>
            <strong>PowerDNS:</strong> the Authoritative HTTP API base URL (https://host:8081, or http://10.x.x.x:8081 over the VPN) and its API key. Loopback and
            link-local addresses are refused.
          </li>
          <li>The token is stored encrypted, never shown again and never written to logs. Replacing or removing it, and applying changes, ask for your second factor.</li>
        </ul>
      </div>

      <ErrorNote error={error} />

      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Provider">
            <select className="input" value={provider} onChange={(e) => setProvider(e.target.value as ProviderKind)} aria-label="DNS provider">
              <option value="manual">Manual (default): I create the records myself</option>
              <option value="cloudflare">Cloudflare</option>
              <option value="powerdns">PowerDNS</option>
            </select>
          </Field>
          {provider !== 'manual' && (
            <Field label="Zone (optional)" hint={`Leave empty to use your base domain${view.zoneIsDefault && view.zone ? ` (${view.zone})` : ''}.`}>
              <input className="input font-mono" value={zone} onChange={(e) => setZone(e.target.value)} placeholder="your-domain.com" />
            </Field>
          )}
          {provider === 'powerdns' && (
            <>
              <Field label="API base URL" hint="https://dns.example.net:8081, http://10.0.0.5:8081 (private management address) or, for PowerDNS installed on this server, exactly http://127.0.0.1:8081. No path.">
                <input className="input font-mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://dns.example.net:8081" required />
                <button type="button" className="btn btn-secondary mt-2" onClick={() => setBaseUrl('http://127.0.0.1:8081')}>
                  PowerDNS on this server
                </button>
              </Field>
              <Field label="Server id" hint="Almost always localhost.">
                <input className="input font-mono" value={serverId} onChange={(e) => setServerId(e.target.value)} />
              </Field>
            </>
          )}
          {provider !== 'manual' && (
            <Field
              label={provider === 'cloudflare' ? 'API token' : 'API key'}
              hint={view.tokenConfigured ? 'A token is stored. Type a new one only to replace it; it is never shown.' : 'Paste it once; it cannot be read back.'}
            >
              <input className="input font-mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={view.tokenConfigured ? '•••••••• (stored)' : ''} />
            </Field>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <SubmitButton busy={saving} className="btn btn-primary">
            Save provider settings
          </SubmitButton>
          {view.tokenConfigured && (
            <button type="button" className="btn btn-secondary" onClick={() => void removeToken()} disabled={saving}>
              Remove stored token
            </button>
          )}
        </div>
      </form>

      {!live && <p className="text-sm text-slate-600">Provider mode is manual: nothing is sent to any DNS provider. Choose Cloudflare or PowerDNS above to use this.</p>}
      {live && !view.tokenConfigured && <p className="text-sm text-amber-800">Not configured yet: enter a token and save before testing or planning.</p>}

      {live && view.tokenConfigured && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => void runTest()} disabled={testing}>
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void runPlan()} disabled={planning}>
              {planning ? 'Reading records…' : 'Plan DNS changes'}
            </button>
            {view.lastTest && !testMsg && (
              <span className="text-xs text-slate-500">
                Last test {formatTime(view.lastTest.at)}: {view.lastTest.ok ? 'ok' : 'failed'}
              </span>
            )}
          </div>
          {testMsg && <p className={`text-sm ${testMsg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{testMsg.message}</p>}

          {plan && (
            <div data-testid="dns-plan">
              <p className="text-sm text-slate-600">
                Zone <span className="font-mono">{plan.zone}</span>, wanted address <span className="font-mono">{plan.expectedIpv4}</span>, TTL 300, DNS only. Read{' '}
                {formatTime(plan.generatedAt)}.
              </p>
              <TableWrap>
                <table className="mt-2 w-full text-sm">
                  <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Hostname</th>
                      <th className="py-2 pr-3">Current</th>
                      <th className="py-2 pr-3">Wanted</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {plan.hosts.map((h) => (
                      <tr key={h.role} className="align-top">
                        <td className="py-2 pr-3 font-mono">{h.fqdn}</td>
                        <td className="py-2 pr-3 font-mono text-xs">
                          {h.current.length ? h.current.map((r, i) => <div key={i}>{`${r.type} ${r.content}${r.proxied ? ' (proxied)' : ''}`}</div>) : <span className="text-slate-400">no A/AAAA record</span>}
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs">{h.wanted.map((r) => `${r.type} ${r.content}`).join(', ')}</td>
                        <td className="py-2">
                          <Badge tone={ACTION_TONE[h.action]}>{ACTION_LABEL[h.action]}</Badge>
                          {h.problems.map((p) => (
                            <p key={p} className="mt-1 max-w-xs text-xs text-rose-700">
                              {p}
                            </p>
                          ))}
                          {h.notes.map((n) => (
                            <p key={n} className="mt-1 max-w-xs text-xs text-slate-600">
                              {n}
                            </p>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <div className="mt-3">
                {ops.length ? (
                  <button type="button" className="btn btn-primary" onClick={() => setConfirm(true)}>
                    Review and apply {ops.length} change{ops.length === 1 ? '' : 's'}
                  </button>
                ) : (
                  <p className="text-sm text-emerald-700">Nothing to change: the provider already has the wanted records (or the remaining items above need manual attention).</p>
                )}
              </div>
            </div>
          )}

          {applied && (
            <div className="rounded-lg border border-slate-200 p-3 text-sm" data-testid="dns-applied">
              <p className={applied.failed ? 'text-rose-700' : 'text-emerald-700'}>
                {applied.changed} change(s) applied{applied.failed ? `, ${applied.failed} failed` : ''}. Run "Check DNS now" below once the records have propagated.
              </p>
              <ul className="mt-2 space-y-1 text-xs">
                {applied.results.map((r, i) => (
                  <li key={i} className={r.ok ? '' : 'text-rose-700'}>
                    {r.ok ? 'OK' : 'FAILED'} {r.op} {r.type} {r.fqdn} → {r.to}
                    {r.error ? `: ${r.error}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {confirm && plan && (
        <ConfirmDialog title="Apply these DNS changes?" confirmLabel="Apply changes" busy={applying} onConfirm={() => void runApply()} onCancel={() => setConfirm(false)}>
          <p>The provider will be changed exactly like this, nothing else. If the records changed since the plan was read, the apply is refused and you plan again.</p>
          <div className="mt-3 max-h-64 overflow-auto">
            <ul className="space-y-1 font-mono text-xs">
              {ops.map((o, i) => (
                <li key={i}>
                  <strong>{o.op.toUpperCase()}</strong> {o.type} {o.fqdn}: {o.from.length ? o.from.join(', ') : '(none)'} → {o.to} (TTL {o.ttl}, DNS only)
                </li>
              ))}
            </ul>
          </div>
        </ConfirmDialog>
      )}

      {view.history.length > 0 && (
        <details className="rounded-lg border border-slate-200 p-3 text-sm">
          <summary className="cursor-pointer font-medium">Configuration history ({view.history.length})</summary>
          <TableWrap>
            <table className="mt-2 w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                {view.history.slice(0, 20).map((h) => (
                  <tr key={h.id} className="align-top">
                    <td className="py-1 pr-3 whitespace-nowrap">{formatTime(h.at)}</td>
                    <td className="py-1 pr-3">{h.kind === 'apply' ? 'Applied' : 'Settings'}</td>
                    <td className="py-1">{h.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </details>
      )}
    </div>
  );
}

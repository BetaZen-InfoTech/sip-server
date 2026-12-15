import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type AppCatalog, type AppKind, type Application, type ApplicationDetail, type Delivery, type WebhookEndpoint } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, CodeBlock, ErrorNote, Field, PageHeader, SecretOnce, Spinner, SubmitButton, Tabs, formatTime } from '../ui';
import { AiPolicyTab } from './applications/AiPolicyTab';
import { Deliveries } from './applications/Deliveries';
import { Numbers } from './applications/Numbers';
import { Policy } from './applications/Policy';
import { Push } from './applications/Push';
import { Tenants } from './applications/Tenants';
import { Usage } from './applications/Usage';
import { SecurityTab } from './applications/SecurityTab'; // D13
import { BizenlyTab } from './applications/BizenlyTab'; // Phase 11
import { WaapiTab } from './applications/WaapiTab'; // Phase 11
import { VoiceAccounts } from './applications/VoiceAccounts';
import { usePublicEndpoint } from '../public-endpoint';

export const KIND_LABEL: Record<AppKind, string> = {
  bizenly: 'Bizenly',
  waapi: 'WAapi',
  meta_whatsapp: 'WhatsApp Business Calling (Meta)',
  custom: 'Custom application',
};

const STATUS_TONE: Record<Application['status'], 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  pending: 'gray',
  configured: 'blue',
  tested: 'blue',
  active: 'green',
  disabled: 'amber',
  error: 'red',
};

type AppTab = 'overview' | 'bizenly' | 'waapi' | 'tenants' | 'voice' | 'numbers' | 'policy' | 'security' | 'push' | 'ai' | 'webhooks' | 'deliveries' | 'usage';
const APP_TABS: { id: AppTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'tenants', label: 'Tenants' },
  { id: 'voice', label: 'Voice accounts' },
  { id: 'numbers', label: 'Numbers' },
  { id: 'policy', label: 'Policy & quotas' },
  { id: 'security', label: 'Security' },
  { id: 'push', label: 'Push' },
  { id: 'ai', label: 'AI' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'deliveries', label: 'Deliveries' },
  { id: 'usage', label: 'Usage' },
];

type MappingField = { key: string; label: string; required?: boolean; type?: 'text' | 'list' | 'select'; options?: { value: string; label: string }[]; hint?: string };

const MAPPING_FIELDS: Record<Exclude<AppKind, 'custom'>, MappingField[]> = {
  bizenly: [
    { key: 'bizenlyApplicationId', label: 'Bizenly application ID', required: true, hint: 'The ID of the Bizenly installation that will call this server.' },
    { key: 'agencyId', label: 'Agency ID (optional)' },
    { key: 'workstationIds', label: 'Workstation IDs (comma separated)', type: 'list', hint: 'Only these workstations may use voice. Ownership is never taken from a request body.' },
    { key: 'backendUrl', label: 'Bizenly backend URL (optional, https)' },
  ],
  waapi: [
    { key: 'waapiAccountId', label: 'WAapi account ID', required: true },
    {
      key: 'connectionType',
      label: 'WhatsApp connection',
      type: 'select',
      required: true,
      options: [
        { value: 'qr_session', label: 'QR-linked session (messaging only, no official calling)' },
        { value: 'official_cloud_api', label: 'Official WhatsApp Cloud API' },
      ],
    },
    { key: 'wabaId', label: 'WABA ID (official only)' },
    { key: 'phoneNumberId', label: 'Phone number ID (official only)' },
    { key: 'backendUrl', label: 'WAapi backend URL (optional, https)' },
  ],
  meta_whatsapp: [
    { key: 'wabaId', label: 'WhatsApp Business Account (WABA) ID', required: true },
    { key: 'phoneNumberId', label: 'Phone number ID', required: true },
    { key: 'businessNumber', label: 'Business phone number (E.164)', required: true, hint: 'e.g. +9198XXXXXXXX' },
    {
      key: 'callingDirection',
      label: 'Calling direction',
      type: 'select',
      required: true,
      options: [
        { value: 'inbound', label: 'User-initiated (customers call the business)' },
        { value: 'outbound', label: 'Business-initiated (needs the user\'s call permission)' },
        { value: 'both', label: 'Both' },
      ],
    },
  ],
};

function buildMapping(kind: AppKind, values: Record<string, string>): Record<string, unknown> {
  if (kind === 'custom') {
    const out: Record<string, string> = {};
    for (const line of (values.__custom ?? '').split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const f of MAPPING_FIELDS[kind]) {
    const v = (values[f.key] ?? '').trim();
    if (f.type === 'list') out[f.key] = v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
    else if (v) out[f.key] = v;
  }
  return out;
}

export function Applications() {
  const [apps, setApps] = useState<Application[] | null>(null);
  const [catalog, setCatalog] = useState<AppCatalog | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function load() {
    try {
      const [a, c] = await Promise.all([api<{ applications: Application[] }>('GET', '/applications'), api<AppCatalog>('GET', '/applications/catalog')]);
      setApps(a.applications);
      setCatalog(c);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <PageHeader
        title="Applications"
        description="Bizenly, WAapi and other apps use the voice platform through the /v1 API with their own scoped credentials. They never receive trunk passwords or server access."
        actions={
          <button className="btn btn-primary" disabled={!catalog} onClick={() => setCreating(true)}>
            New application
          </button>
        }
      />
      <ErrorNote error={error} />
      {creating && catalog && (
        <CreateApp
          catalog={catalog}
          onCancel={() => setCreating(false)}
          onCreated={(a) => {
            setCreating(false);
            setSelected(a.id);
            void load();
          }}
        />
      )}
      {!apps ? (
        error ? (
          <button className="btn btn-secondary" onClick={() => void load()}>
            Retry
          </button>
        ) : (
          <Spinner className="h-6 w-6 text-slate-400" />
        )
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <div className="card divide-y divide-slate-100 self-start">
            {apps.length === 0 && <p className="p-4 text-sm text-slate-600">No applications yet.</p>}
            {apps.map((a) => (
              <button
                key={a.id}
                className={`block w-full p-4 text-left ${selected === a.id ? 'bg-slate-50' : 'hover:bg-slate-50'}`}
                onClick={() => setSelected(a.id)}
                aria-current={selected === a.id ? 'true' : undefined}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{a.name}</span>
                  <Badge tone={STATUS_TONE[a.status]}>{a.status}</Badge>
                </div>
                <div className="text-xs text-slate-500">{KIND_LABEL[a.kind]}</div>
              </button>
            ))}
          </div>
          <div>
            {selected && catalog ? (
              <AppDetail key={selected} id={selected} catalog={catalog} onChanged={() => void load()} onDeleted={() => {
                  setSelected(null);
                  void load();
                }}
              />
            ) : (
              <div className="card p-6 text-sm text-slate-600">
                Select an application, or create one. Typical order: register the app → create a credential → add a webhook and send a test → activate.
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function CreateApp({ catalog, onCancel, onCreated }: { catalog: AppCatalog; onCancel: () => void; onCreated: (a: Application) => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AppKind>('bizenly');
  const [values, setValues] = useState<Record<string, string>>({});
  const [scopes, setScopes] = useState<string[]>(catalog.kinds.find((k) => k.kind === 'bizenly')!.defaultScopes);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  function pickKind(k: AppKind) {
    setKind(k);
    setValues({});
    setScopes(catalog.kinds.find((x) => x.kind === k)!.defaultScopes);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onCreated(await api<Application>('POST', '/applications', { name: name.trim(), kind, mapping: buildMapping(kind, values), scopes }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card mb-6 p-5">
      <h2 className="mb-4 font-medium">Register an application</h2>
      <ErrorNote error={error} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} placeholder="Bizenly production" />
        </Field>
        <Field label="Kind">
          <select className="input" value={kind} onChange={(e) => pickKind(e.target.value as AppKind)}>
            {catalog.kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {KIND_LABEL[k.kind]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {kind === 'waapi' && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          QR-linked WhatsApp sessions are not official WhatsApp calling. Calls over WhatsApp need the official Cloud API with SIP enabled on the number (see
          Integration guides).
        </p>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {kind === 'custom' ? (
          <Field label="Mapping fields (key=value per line, optional)">
            <textarea className="input font-mono" rows={4} value={values.__custom ?? ''} onChange={(e) => setValues({ __custom: e.target.value })} placeholder="crmTenant=acme" />
          </Field>
        ) : (
          MAPPING_FIELDS[kind].map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint}>
              {f.type === 'select' ? (
                <select className="input" value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} required={f.required}>
                  <option value="">Choose…</option>
                  {f.options!.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input" value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} required={f.required} />
              )}
            </Field>
          ))
        )}
      </div>
      <fieldset className="mb-4">
        <legend className="label">Scopes</legend>
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {catalog.scopes.map((s) => (
            <label key={s.scope} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={scopes.includes(s.scope)}
                onChange={(e) => setScopes(e.target.checked ? [...scopes, s.scope] : scopes.filter((x) => x !== s.scope))}
              />
              <span>
                <span className="font-mono text-xs">{s.scope}</span> <span className="text-slate-600">{s.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <SubmitButton busy={busy} className="btn btn-primary">
          Create
        </SubmitButton>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function formatTtl(sec: number): string {
  return sec % 3600 === 0 ? `${sec / 3600} hour${sec === 3600 ? '' : 's'}` : sec % 60 === 0 ? `${sec / 60} minutes` : `${sec} seconds`;
}

function AppDetail({ id, catalog, onChanged, onDeleted }: { id: string; catalog: AppCatalog; onChanged: () => void; onDeleted: () => void }) {
  const withStepUp = useStepUp();
  const endpoint = usePublicEndpoint();
  const [app, setApp] = useState<ApplicationDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [secret, setSecret] = useState<{ items: { label: string; value: string }[]; notice: string } | null>(null);
  const [label, setLabel] = useState('');
  const [tab, setTab] = useState<AppTab>('overview');

  async function load() {
    try {
      setApp(await api<ApplicationDetail>('GET', `/applications/${id}`));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void load();
  }, [id]);

  const [acting, setActing] = useState(false);
  const actingRef = useRef(false);
  async function act(fn: () => Promise<unknown>) {
    if (actingRef.current) return; // a double click must not repeat a credential or status change
    actingRef.current = true;
    setActing(true);
    setError(null);
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      actingRef.current = false;
      setActing(false);
    }
  }

  if (!app) {
    return error ? (
      <div>
        <ErrorNote error={error} />
        <button className="btn btn-secondary" onClick={() => void load()}>
          Retry
        </button>
      </div>
    ) : (
      <Spinner className="h-6 w-6 text-slate-400" />
    );
  }
  const apiBase = endpoint.url;
  // Phase 11: Bizenly and WAapi get their own tab after Overview.
  const appTabs = app.kind === 'bizenly' ? [APP_TABS[0]!, { id: 'bizenly' as AppTab, label: 'Bizenly' }, ...APP_TABS.slice(1)] : app.kind === 'waapi' ? [APP_TABS[0]!, { id: 'waapi' as AppTab, label: 'WAapi' }, ...APP_TABS.slice(1)] : APP_TABS;

  return (
    <div className="space-y-6">
      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{app.name}</h2>
            <div className="text-sm text-slate-600">
              {KIND_LABEL[app.kind]} · <Badge tone={STATUS_TONE[app.status]}>{app.status}</Badge>
              {app.lastTokenAt && <span className="ml-2 text-xs">last token {formatTime(app.lastTokenAt)}</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {app.status !== 'active' && (
              <button className="btn btn-primary" disabled={acting} onClick={() => void act(() => withStepUp(() => api('POST', `/applications/${id}/status`, { status: 'active' })))}>
                Activate
              </button>
            )}
            {app.status !== 'disabled' && (
              <button
                className="btn btn-secondary"
                disabled={acting}
                onClick={() => {
                  if (window.confirm(`Disable ${app.name}? Its tokens and credentials stop working until you activate it again.`)) void act(() => api('POST', `/applications/${id}/status`, { status: 'disabled' }));
                }}
              >
                Disable
              </button>
            )}
            <button
              className="btn btn-danger"
              onClick={() => {
                if (window.confirm(`Delete ${app.name}? Its credentials, tokens and webhooks stop working immediately.`)) {
                  void withStepUp(() => api('DELETE', `/applications/${id}`)).then(onDeleted, setError);
                }
              }}
            >
              Delete
            </button>
          </div>
        </div>
        <ErrorNote error={error} />
        <dl className="mt-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
          {Object.entries(app.mapping).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-slate-500">{k}</dt>
              <dd className="font-mono">{Array.isArray(v) ? v.join(', ') || '—' : String(v)}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 flex flex-wrap gap-1">
          {app.scopes.map((s) => (
            <span key={s} className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs">
              {s}
            </span>
          ))}
        </div>
      </section>

      {secret && (
        <div data-testid="app-secret">
          <SecretOnce items={secret.items} notice={secret.notice} onDone={() => setSecret(null)} />
        </div>
      )}

      <Tabs tabs={appTabs} value={tab} onChange={setTab} label="Application sections" />

      {tab === 'overview' && app.kind === 'meta_whatsapp' && (
        <p className="card p-4 text-sm" data-testid="meta-app-link">
          WhatsApp numbers of this application are set up under <a className="underline" href="#/whatsapp">Open WhatsApp calling</a>.
        </p>
      )}
      {tab === 'overview' && (
      <section className="card p-5">
        <h3 className="font-medium">API credentials</h3>
        <p className="mt-1 text-sm text-slate-600">OAuth 2.0 client credentials. The secret is shown once; only a keyed hash is stored. Tokens last {formatTtl(app.tokenTtlSeconds ?? 3600)}. Rotate credentials on the Security tab.</p>
        <div className="overflow-x-auto">
        <table className="mt-3 w-full text-sm">
          <tbody className="divide-y divide-slate-100">
            {app.credentials.map((c) => (
              <tr key={c.id}>
                <td className="py-2 pr-3 font-mono text-xs">{c.clientId}</td>
                <td className="py-2 pr-3">{c.label ?? ''}</td>
                <td className="py-2 pr-3 text-xs text-slate-500">
                  {c.revokedAt ? `revoked ${formatTime(c.revokedAt)}` : c.revokesAt ? `revoked at ${formatTime(c.revokesAt)} (rotation)` : c.lastUsedAt ? `used ${formatTime(c.lastUsedAt)}` : 'never used'}
                </td>
                <td className="py-2 text-right">
                  {!c.revokedAt && (
                    <button
                      className="btn btn-secondary px-2 py-1 text-xs"
                      disabled={acting}
                      onClick={() => {
                        if (window.confirm(`Revoke credential ${c.clientId}? The application using it loses access immediately.`)) void act(() => api('POST', `/applications/${id}/credentials/${c.id}/revoke`));
                      }}
                    >
                      Revoke
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const r = await withStepUp(() => api<{ clientId: string; clientSecret: string; notice: string }>('POST', `/applications/${id}/credentials`, label.trim() ? { label: label.trim() } : {}));
              setSecret({ notice: r.notice, items: [{ label: 'client_id', value: r.clientId }, { label: 'client_secret', value: r.clientSecret }] });
              setLabel('');
            });
          }}
        >
          <input className="input max-w-xs" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Label (e.g. production)" aria-label="Credential label" />
          <button className="btn btn-primary" type="submit" disabled={acting}>
            Create credential
          </button>
        </form>
        <CodeBlock
          title="Get a token (replace the placeholders)"
          code={`curl -s ${apiBase}/auth/token \\\n  -u 'CLIENT_ID:CLIENT_SECRET' \\\n  -d grant_type=client_credentials\n\ncurl -s ${apiBase}/me -H 'Authorization: Bearer ACCESS_TOKEN'`}
        />
      </section>

      )}
      {tab === 'bizenly' && app.kind === 'bizenly' && <BizenlyTab app={app} onChanged={() => void load()} />}
      {tab === 'waapi' && app.kind === 'waapi' && <WaapiTab app={app} />}
      {tab === 'tenants' && <Tenants app={app} />}
      {tab === 'voice' && <VoiceAccounts app={app} />}
      {tab === 'numbers' && <Numbers app={app} />}
      {tab === 'policy' && <Policy app={app} />}
      {tab === 'security' && <SecurityTab app={app} onChanged={() => void load()} onSecret={setSecret} />}
      {tab === 'push' && <Push app={app} />}
      {tab === 'ai' && <AiPolicyTab app={app} />}
      {tab === 'webhooks' && <Webhooks appId={id} hooks={app.webhooks} events={catalog.events} onChanged={() => void load()} onSecret={setSecret} />}
      {tab === 'deliveries' && <Deliveries app={app} />}
      {tab === 'usage' && <Usage app={app} />}
    </div>
  );
}

function Webhooks({
  appId,
  hooks,
  events,
  onChanged,
  onSecret,
}: {
  appId: string;
  hooks: WebhookEndpoint[];
  events: string[];
  onChanged: () => void;
  onSecret: (s: { items: { label: string; value: string }[]; notice: string }) => void;
}) {
  const withStepUp = useStepUp();
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<string[]>(['call.incoming', 'call.answered', 'call.completed', 'call.failed', 'call.missed']);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ id: string; rows: Delivery[] } | null>(null);
  const [lastTest, setLastTest] = useState<Delivery | null>(null);
  const [rotating, setRotating] = useState<string | null>(null);
  const [overlap, setOverlap] = useState('24');

  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  async function run(fn: () => Promise<unknown>) {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await run(async () => {
      const r = await withStepUp(() => api<{ signingSecret: string; notice: string }>('POST', `/applications/${appId}/webhooks`, { url: url.trim(), events: picked }));
      onSecret({ notice: r.notice, items: [{ label: 'signing_secret', value: r.signingSecret }] });
      setUrl('');
    });
    setBusy(false);
  }

  async function showLog(id: string) {
    try {
      setLog({ id, rows: (await api<{ deliveries: Delivery[] }>('GET', `/applications/${appId}/webhooks/${id}/deliveries`)).deliveries });
    } catch (e) {
      setError(e);
    }
  }

  return (
    <section className="card p-5">
      <h3 className="font-medium">Webhooks</h3>
      <p className="mt-1 text-sm text-slate-600">
        Signed HTTPS callbacks. Private, loopback and cloud-metadata addresses are refused, redirects are not followed, and each delivery is logged for 30 days.
      </p>
      <ErrorNote error={error} />
      {lastTest && (
        <p className={`mt-2 text-sm ${lastTest.status === 'delivered' ? 'text-emerald-700' : 'text-rose-700'}`} data-testid="webhook-test-result">
          Test {lastTest.status}
          {lastTest.httpStatus ? ` (HTTP ${lastTest.httpStatus}, ${lastTest.durationMs} ms)` : ''}
          {lastTest.error ? `: ${lastTest.error}` : ''}
        </p>
      )}
      <div className="mt-3 space-y-3">
        {hooks.map((h) => (
          <div key={h.id} className="rounded-lg border border-slate-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="break-all font-mono text-sm">{h.url}</span>
              <span className="flex items-center gap-2">
                {!h.enabled && <Badge tone="gray">paused</Badge>}
                {(h.consecutiveFailures ?? 0) > 0 && <Badge tone="amber">{h.consecutiveFailures} failure(s) in a row</Badge>}
                {h.lastStatus && <Badge tone={h.lastStatus === 'delivered' ? 'green' : 'red'}>{h.lastStatus}</Badge>}
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500">{h.events.join(', ')}</div>
            {h.previousSecretValidUntil && new Date(h.previousSecretValidUntil).getTime() > Date.now() && (
              <p className="mt-1 text-xs text-amber-800" data-testid={`previous-secret-${h.id}`}>
                Previous signing secret also valid until {formatTime(h.previousSecretValidUntil)}.{' '}
                <button
                  type="button"
                  className="underline"
                  disabled={running}
                  onClick={() => {
                    if (window.confirm('End the overlap now? Receivers still using the previous secret will fail signature checks immediately.'))
                      void run(() => api('POST', `/applications/${appId}/webhooks/${h.id}/end-overlap`));
                  }}
                >
                  End overlap now
                </button>
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button className="btn btn-secondary px-2 py-1 text-xs" disabled={running} onClick={() => void run(async () => setLastTest(await api<Delivery>('POST', `/applications/${appId}/webhooks/${h.id}/test`)))}>
                Send test
              </button>
              <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => void showLog(h.id)}>
                Delivery log
              </button>
              <button className="btn btn-secondary px-2 py-1 text-xs" disabled={running} onClick={() => void run(() => api('PATCH', `/applications/${appId}/webhooks/${h.id}`, { enabled: !h.enabled }))}>
                {h.enabled ? 'Pause' : 'Resume'}
              </button>
              <button
                className="btn btn-secondary px-2 py-1 text-xs"
                disabled={running}
                onClick={() => setRotating(rotating === h.id ? null : h.id)}
              >
                Rotate secret
              </button>
              <button
                className="btn btn-secondary px-2 py-1 text-xs text-rose-700"
                disabled={running}
                onClick={() => {
                  if (window.confirm(`Delete the webhook ${h.url}? Its delivery history is removed too.`)) void run(() => api('DELETE', `/applications/${appId}/webhooks/${h.id}`));
                }}
              >
                Delete
              </button>
            </div>
            {rotating === h.id && (
              <div className="mt-3 rounded-lg bg-slate-50 p-3" data-testid="rotate-dialog">
                <Field label="Keep the old secret valid for" hint="During the overlap each delivery also carries X-BetaZen-Signature-Previous, so you can update the receiver without losing events.">
                  <select className="input max-w-xs" value={overlap} onChange={(e) => setOverlap(e.target.value)}>
                    <option value="0">0 hours (switch immediately)</option>
                    <option value="1">1 hour</option>
                    <option value="24">24 hours</option>
                    <option value="72">72 hours</option>
                    <option value="168">168 hours (7 days)</option>
                  </select>
                </Field>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={running}
                    onClick={() =>
                      void run(async () => {
                        const r = await withStepUp(() =>
                          api<{ signingSecret: string; previousValidUntil?: string | null; notice: string }>('POST', `/applications/${appId}/webhooks/${h.id}/rotate-secret`, { overlapHours: Number(overlap) }),
                        );
                        onSecret({
                          notice: r.previousValidUntil ? `${r.notice} The previous secret also works until ${formatTime(r.previousValidUntil)}.` : r.notice,
                          items: [{ label: 'signing_secret', value: r.signingSecret }],
                        });
                        setRotating(null);
                      })
                    }
                  >
                    Rotate now
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => setRotating(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {log?.id === h.id && (
              <div className="overflow-x-auto">
              <table className="mt-3 w-full text-xs">
                <tbody className="divide-y divide-slate-100">
                  {log.rows.length === 0 && (
                    <tr>
                      <td className="py-1 text-slate-500">No deliveries yet.</td>
                    </tr>
                  )}
                  {log.rows.map((d) => (
                    <tr key={d.id}>
                      <td className="py-1 pr-2">{formatTime(d.createdAt)}</td>
                      <td className="py-1 pr-2 font-mono">{d.event}{d.attempt ? ` #${d.attempt}` : ''}</td>
                      <td className="py-1 pr-2">{d.status}</td>
                      <td className="py-1 pr-2">{d.httpStatus ?? '—'}</td>
                      <td className="py-1 text-slate-500">{d.error ?? `${d.durationMs} ms`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>
        ))}
      </div>
      <form onSubmit={create} className="mt-4 border-t border-slate-100 pt-4">
        <Field label="Endpoint URL (https)">
          <input className="input font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/betazen/webhook" required />
        </Field>
        <fieldset className="mb-4">
          <legend className="label">Events</legend>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-3">
            {events.map((ev) => (
              <label key={ev} className="flex items-center gap-2 font-mono text-xs">
                <input type="checkbox" checked={picked.includes(ev)} onChange={(e) => setPicked(e.target.checked ? [...picked, ev] : picked.filter((x) => x !== ev))} />
                {ev}
              </label>
            ))}
          </div>
        </fieldset>
        <SubmitButton busy={busy} className="btn btn-primary">
          Add webhook
        </SubmitButton>
      </form>
    </section>
  );
}

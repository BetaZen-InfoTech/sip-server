import { useCallback, useState, type FormEvent } from 'react';
import { api, listOf, type Application, type Tenant } from '../../api';
import { BIC_BLOCKED_PREFIXES, DIGITS_RE, E164_RE, metaApi, type MetaConnectionView, type MetaCreateInput, type MetaDirection, type MetaOverviewView } from '../../api-meta';
import { Badge, ErrorNote, Field, Loading, LoadFailed, SubmitButton } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { ActivateStep, CredentialsStep, EnableStep, NetworkStep, RouteStep, SipStep, TestStep, VerifyStep, WebhookStep, WhoDoesWhat, type StepProps } from './steps';
import { Permissions } from './Permissions';

type StepId = 'prereq' | 'app' | 'credentials' | 'verify' | 'webhook' | 'network' | 'sip' | 'route' | 'enable' | 'test' | 'activate';
const STEPS: { id: StepId; label: string }[] = [
  { id: 'prereq', label: '1. Prerequisites' },
  { id: 'app', label: '2. Application and number' },
  { id: 'credentials', label: '3. Credentials' },
  { id: 'verify', label: '4. Verify with Meta' },
  { id: 'webhook', label: '5. Webhook' },
  { id: 'network', label: '6. Network and TLS' },
  { id: 'sip', label: '7. SIP at Meta' },
  { id: 'route', label: '8. Routing' },
  { id: 'enable', label: '9. Enable calling' },
  { id: 'test', label: '10. Test' },
  { id: 'activate', label: '11. Activate' },
];

/** Step-by-step setup. Steps 1 and 2 happen before the connection exists; every later step shows live state. */
export function ConnectionWizard({ overview, initial, onClose, onChanged, reloadOverview }: { overview: MetaOverviewView | null; initial: MetaConnectionView | null; onClose: () => void; onChanged: () => void; reloadOverview: () => void }) {
  const [conn, setConn] = useState<MetaConnectionView | null>(initial);
  const [step, setStep] = useState<StepId>(initial ? 'credentials' : 'prereq');
  const idx = STEPS.findIndex((s) => s.id === step);

  const update = useCallback(
    (c: MetaConnectionView) => {
      setConn(c);
      onChanged();
    },
    [onChanged],
  );

  const props: StepProps | null = conn ? { c: conn, overview, setConn: update, reloadOverview } : null;
  return (
    <section className="card p-5" data-testid="meta-wizard" aria-label="WhatsApp connection setup">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{conn ? `Set up ${conn.label}` : 'New WhatsApp connection'}</h2>
          {conn && (
            <p className="text-sm text-slate-600">
              {conn.businessNumber} · phone number ID <span className="font-mono text-xs">{conn.phoneNumberId}</span>
            </p>
          )}
        </div>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close wizard
        </button>
      </div>
      <ol className="mb-4 mt-4 flex flex-wrap gap-1" aria-label="Setup steps">
        {STEPS.map((s, i) => {
          const locked = i > 1 && !conn;
          return (
            <li key={s.id}>
              <button
                type="button"
                disabled={locked || (i === 0 && !!conn) || (i === 1 && !!conn)}
                aria-current={step === s.id ? 'step' : undefined}
                className={`rounded-md px-2 py-1 text-xs font-medium ${step === s.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'} disabled:cursor-not-allowed disabled:opacity-50`}
                onClick={() => setStep(s.id)}
              >
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>

      {step === 'prereq' && <Prerequisites overview={overview} />}
      {step === 'app' && (
        <AppStep
          onCreated={(c) => {
            update(c);
            setStep('credentials');
          }}
        />
      )}
      {props && step === 'credentials' && <CredentialsStep {...props} />}
      {props && step === 'verify' && <VerifyStep {...props} />}
      {props && step === 'webhook' && <WebhookStep {...props} />}
      {props && step === 'network' && <NetworkStep {...props} />}
      {props && step === 'sip' && <SipStep {...props} />}
      {props && step === 'route' && <RouteStep {...props} />}
      {props && step === 'enable' && <EnableStep {...props} />}
      {props && step === 'test' && (
        <>
          <TestStep {...props} />
          <div className="mt-6 border-t border-slate-100 pt-4">
            <Permissions c={props.c} />
          </div>
        </>
      )}
      {props && step === 'activate' && <ActivateStep {...props} />}

      <div className="mt-6 flex justify-between border-t border-slate-100 pt-4">
        <button type="button" className="btn btn-secondary" disabled={idx <= 0 || (!!conn && idx <= 2)} onClick={() => setStep(STEPS[idx - 1]!.id)}>
          Back
        </button>
        <button type="button" className="btn btn-primary" disabled={idx >= STEPS.length - 1 || (!conn && idx >= 1)} onClick={() => setStep(STEPS[idx + 1]!.id)}>
          Next
        </button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ 1. prerequisites

function Prerequisites({ overview }: { overview: MetaOverviewView | null }) {
  const items: { text: string; where: 'Meta-side' | 'Meta approval' | 'This server'; state?: boolean | null }[] = [
    { text: 'A Meta Business account with a WhatsApp Business Account (WABA).', where: 'Meta-side' },
    { text: 'The business phone number is registered on the WhatsApp Business Platform Cloud API (not the WhatsApp Business app).', where: 'Meta-side' },
    { text: 'Messaging limit of at least 2,000 unique recipients per day for the number (Meta eligibility rule for calling).', where: 'Meta approval' },
    { text: 'A Meta app in Live mode with whatsapp_business_management (Advanced access for business use) and whatsapp_business_messaging.', where: 'Meta approval' },
    { text: 'A system user with a long-lived access token for that WABA, and the app secret of the Meta app.', where: 'Meta-side' },
    { text: 'The sip-meta hostname resolves to this server (A record, not proxied).', where: 'This server', state: !!overview?.sipMetaHost.fqdn && overview.sipMetaHost.enabled },
    { text: 'A public HTTPS API hostname with a valid certificate for Meta webhooks.', where: 'This server', state: !!overview?.apiHost },
    { text: 'Call runtime in controlled mode.', where: 'This server', state: overview ? overview.runtimeMode === 'controlled' : null },
  ];
  return (
    <div data-testid="meta-step-prereq">
      <WhoDoesWhat
        automatic="Shows which prerequisites this server can already see."
        you="Meta-side items are done in Meta Business settings and the Meta App Dashboard."
        approval="Items marked 'Meta approval' depend on Meta's review, business verification or the number's messaging tier."
      />
      <ul className="space-y-2 text-sm">
        {items.map((i) => (
          <li key={i.text} className="flex flex-wrap items-start gap-2">
            <Badge tone={i.where === 'Meta approval' ? 'amber' : i.where === 'Meta-side' ? 'blue' : 'gray'}>{i.where}</Badge>
            <span className="min-w-0 flex-1">{i.text}</span>
            {i.state !== undefined && i.state !== null && <Badge tone={i.state ? 'green' : 'red'}>{i.state ? 'ready' : 'BLOCKED'}</Badge>}
          </li>
        ))}
      </ul>
      <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        Business-initiated calling (the business calls the customer) is not available for business numbers in the United States, Canada, Egypt, Vietnam and Nigeria. Incoming
        calls from customers work everywhere WhatsApp calling is available. Video calls are not available.
      </p>
      <p className="mt-3 text-xs text-slate-500">Facts are from Meta's current documentation (see the Guide tab for the list and the date it was read).</p>
    </div>
  );
}

// ------------------------------------------------------------------ 2. application and number

function AppStep({ onCreated }: { onCreated: (c: MetaConnectionView) => void }) {
  const { data: apps, error, loading, reload } = useResource(async () => listOf<Application>(await api('GET', '/applications'), 'applications'), []);
  const { busy, error: createError, run } = useAction();
  const [appId, setAppId] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [label, setLabel] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [businessNumber, setBusinessNumber] = useState('');
  const [metaAppId, setMetaAppId] = useState('');
  const [direction, setDirection] = useState<MetaDirection>('inbound');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const app = apps?.find((a) => a.id === appId) ?? null;
  const qr = (a: Application) => a.kind === 'waapi' && a.mapping.connectionType !== 'official_cloud_api';
  const eligible = (a: Application) => a.kind === 'meta_whatsapp' || a.kind === 'waapi' || a.kind === 'bizenly';
  const tenants = useResource(async () => (app?.kind === 'bizenly' ? listOf<Tenant>(await api('GET', `/applications/${app.id}/tenants`), 'tenants') : []), [appId]);

  function pickApp(id: string) {
    setAppId(id);
    setTenantId('');
    const a = apps?.find((x) => x.id === id);
    if (a) {
      const m = a.mapping as Record<string, unknown>;
      if (typeof m.wabaId === 'string') setWabaId(m.wabaId);
      if (typeof m.phoneNumberId === 'string') setPhoneNumberId(m.phoneNumberId);
      if (typeof m.businessNumber === 'string') setBusinessNumber(m.businessNumber);
      if (typeof m.callingDirection === 'string') setDirection(m.callingDirection as MetaDirection);
      if (!label) setLabel(a.name);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const er: Record<string, string> = {};
    if (!app) er.app = 'Choose an application.';
    else if (qr(app)) er.app = 'This WAapi application uses a QR-linked session. WhatsApp calling needs the official Cloud API.';
    if (app?.kind === 'bizenly' && !tenantId) er.tenant = 'Choose the workstation tenant of this connection.';
    if (!/^[A-Za-z0-9 _.,()@&'+-]{2,60}$/.test(label.trim())) er.label = 'A name of 2 to 60 characters (letters, digits, spaces and _ . , ( ) @ & \' + -).';
    if (!DIGITS_RE.test(wabaId.trim())) er.wabaId = 'The WABA ID is 5 to 32 digits.';
    if (!DIGITS_RE.test(phoneNumberId.trim())) er.phoneNumberId = 'The phone number ID is 5 to 32 digits.';
    if (!E164_RE.test(businessNumber.trim())) er.businessNumber = 'Use the international form, for example +919800000000.';
    if (metaAppId.trim() && !DIGITS_RE.test(metaAppId.trim())) er.metaAppId = 'The Meta app ID is 5 to 32 digits.';
    if ((direction === 'outbound' || direction === 'both') && BIC_BLOCKED_PREFIXES.some((p) => businessNumber.trim().startsWith(p))) er.direction = 'Meta does not offer business-initiated calling for business numbers in this country. Choose inbound only.';
    setErrors(er);
    if (Object.keys(er).length > 0 || !app) return;
    const input: MetaCreateInput = {
      appId: app.id,
      tenantId: tenantId || null,
      label: label.trim(),
      wabaId: wabaId.trim(),
      phoneNumberId: phoneNumberId.trim(),
      businessNumber: businessNumber.trim(),
      metaAppId: metaAppId.trim() || null,
      messagingAccountId: null,
      callingDirection: direction,
      graphVersion: 'v26.0',
      sip: { srtp: 'SDES', additionalCodecs: ['PCMA', 'PCMU'], webhookDelivery: true, usernameForm: 'e164_noplus', identify: 'header', maxChannels: 10 },
    };
    const r = await run(() => metaApi.create(input));
    if (r) onCreated(r);
  }

  if (loading && !apps) return <Loading />;
  if (error && !apps) return <LoadFailed error={error} onRetry={() => void reload()} />;

  return (
    <form onSubmit={submit} aria-label="New WhatsApp connection" data-testid="meta-step-app" noValidate>
      <WhoDoesWhat automatic="Creates the connection in 'Pending' state, a verify token and a private webhook address. Nothing is sent to Meta yet." you="Copy the IDs from Meta Business settings → WhatsApp accounts (WABA ID) and the phone number's ID." />
      <ErrorNote error={createError} />
      {(apps ?? []).filter((a) => !eligible(a)).length > 0 && <p className="mb-3 text-xs text-slate-500">Custom applications cannot own a WhatsApp connection and are not listed.</p>}
      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        <Field label="Application" hint={errors.app ? undefined : 'The application that owns this WhatsApp number and receives its events.'}>
          <select className="input" value={appId} onChange={(e) => pickApp(e.target.value)} aria-invalid={!!errors.app}>
            <option value="">Choose…</option>
            {(apps ?? []).filter(eligible).map((a) => (
              <option key={a.id} value={a.id} disabled={qr(a)}>
                {a.name} ({a.kind === 'meta_whatsapp' ? 'WhatsApp Business Calling' : a.kind === 'waapi' ? 'WAapi' : 'Bizenly'}){qr(a) ? ' - QR session, not supported' : ''}
              </option>
            ))}
          </select>
        </Field>
        {app?.kind === 'bizenly' && (
          <Field label="Workstation tenant">
            <select className="input" value={tenantId} onChange={(e) => setTenantId(e.target.value)} aria-invalid={!!errors.tenant}>
              <option value="">Choose…</option>
              {(tenants.data ?? []).filter((t) => t.usable && t.status === 'active').map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} (workstation {t.externalRef})
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {Object.entries(errors).map(([k, v]) => (
        <div key={k} role="alert" className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {v}
        </div>
      ))}
      {(apps ?? []).some(qr) && (
        <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="meta-qr-note">
          WAapi applications connected by QR code are listed but cannot be selected: QR-linked WhatsApp sessions cannot place or receive WhatsApp calls through this server.
        </p>
      )}
      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        <Field label="Connection name">
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
        </Field>
        <Field label="WhatsApp Business Account (WABA) ID">
          <input className="input font-mono" inputMode="numeric" value={wabaId} onChange={(e) => setWabaId(e.target.value)} />
        </Field>
        <Field label="Phone number ID">
          <input className="input font-mono" inputMode="numeric" value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
        </Field>
        <Field label="Business phone number (E.164)">
          <input className="input font-mono" value={businessNumber} onChange={(e) => setBusinessNumber(e.target.value)} placeholder="+919800000000" />
        </Field>
        <Field label="Meta app ID (optional)" hint="The app whose token and secret you will enter. Needed to check the SIP server and the webhook subscription.">
          <input className="input font-mono" inputMode="numeric" value={metaAppId} onChange={(e) => setMetaAppId(e.target.value)} />
        </Field>
        <Field label="Calling direction">
          <select className="input" value={direction} onChange={(e) => setDirection(e.target.value as MetaDirection)}>
            <option value="inbound">Incoming only (customers call the business)</option>
            <option value="outbound">Business-initiated only (needs user permission)</option>
            <option value="both">Both</option>
          </select>
        </Field>
      </div>
      <SubmitButton busy={busy} className="btn btn-primary">
        Create connection
      </SubmitButton>
    </form>
  );
}

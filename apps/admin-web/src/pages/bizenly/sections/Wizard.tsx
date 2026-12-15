import { useEffect, useState, type ReactNode } from 'react';
import { ApiFailure } from '../../../api';
import { bzAdmin, type BzCheck, type BzSetup, type BzSetupStep, type BzVerifyWebhookResult } from '../../../api-bizenly';
import { useStepUp } from '../../../StepUp';
import { Badge, CodeBlock, CopyButton, ErrorNote, formatTime } from '../../../ui';
import { ConfirmPanel, Info, useAction } from '../../ops-common';
import { useResource } from '../../applications/hooks';
import { LoadGate, SectionHeader } from '../common';
import { saveText } from '../download';
import type { SectionProps } from '../types';

const KIND: Record<BzSetupStep['kind'], { label: string; tone: 'blue' | 'amber' | 'gray'; text: string }> = {
  owner: { label: 'You, in this panel', tone: 'blue', text: 'You do this here.' },
  external: { label: 'In Bizenly', tone: 'amber', text: 'This happens inside Bizenly. The controller only shows the evidence when it arrives; nothing here can do it for you.' },
  automatic: { label: 'Automatic', tone: 'gray', text: 'The controller computes this from stored evidence.' },
};
const STATE_TONE = { done: 'green', pending: 'gray', blocked: 'red' } as const;

/** Per-step instructions (what to do, where). The state itself always comes from the API. */
const HELP: Record<string, ReactNode> = {
  register_application: 'The Bizenly application exists under Applications. If it does not, register one with the kind "Bizenly".',
  credentials: 'Open "API Credentials", create a credential and copy the client secret when it is shown (it is shown once). Enter client ID and secret in Bizenly.',
  docs_url: 'The documentation URL is derived from the API host. Give it to the Bizenly developers; they can read the integration guide there. Choose public or password-protected access under "Documentation".',
  api_base_url: 'The API base URL appears when the API host (sip-api) is active with a certificate under Domains and SSL. Enter it in Bizenly as the base URL.',
  configure_bizenly: 'In Bizenly: enter the API base URL, token URL, client ID, client secret and the integration version. Use the values below or download the template.',
  authenticate: 'Bizenly requests an access token with its client credentials. This step turns green after the first successful token request.',
  version_compat: 'Bizenly sends its integration version with each request. This step is done when a supported version has been used.',
  capabilities: 'Bizenly calls the capabilities endpoint to learn what it may do. Done after its first successful call.',
  webhook_config: 'In Bizenly: provide the HTTPS endpoint that receives call events and note the signing secret. Verify the signature with the secret shown once when you create the webhook.',
  webhook_registered: 'Open "Webhooks" and register the receiving URL with the events Bizenly needs. The signing secret is shown once.',
  verification_event: 'Press "Send verification event" below. A signed test event is sent to the webhook. Evidence is stored only when the receiver answers with a 2xx status.',
  delivery_ack: 'Done when the receiver acknowledged a test delivery. If it fails, read the webhook logs, fix the receiver (HTTPS, reachable, signature check) and send the event again.',
  sync_resources: 'Bizenly reads the initial snapshot of workstations, DIDs and channels, then follows the change feed. Done after its first snapshot. See "Synchronization".',
  activate: 'Activation turns the integration on. Open checks are listed and must pass; you can activate with open checks only after acknowledging them (this is recorded in the audit log).',
};

const q = (v: string | null) => v ?? '';

export default function Wizard({ appId, app, reloadApp }: SectionProps) {
  const withStepUp = useStepUp();
  const setup = useResource(() => bzAdmin.setup(appId), [appId]);
  const verify = useAction();
  const activate = useAction();
  const suspend = useAction();
  const [webhookId, setWebhookId] = useState('');
  const [result, setResult] = useState<BzVerifyWebhookResult | null>(null);
  const [confirm, setConfirm] = useState<'activate' | 'suspend' | null>(null);
  const [failedChecks, setFailedChecks] = useState<BzCheck[] | null>(null);
  const [acknowledge, setAcknowledge] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const t = setInterval(() => void setup.reload(true), 10000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);

  async function sendVerification() {
    const r = await verify.run(() => bzAdmin.verifyWebhook(appId, webhookId || undefined));
    if (r) {
      setResult(r);
      void setup.reload(true);
      reloadApp();
    }
  }
  async function doActivate() {
    setFailedChecks(null);
    const ack = acknowledge;
    const r = await activate.run(async () => {
      try {
        return await withStepUp(() => bzAdmin.activate(appId, ack));
      } catch (e) {
        if (e instanceof ApiFailure && e.code === 'activation_blocked') setFailedChecks((e.body.checks as BzCheck[] | undefined) ?? []);
        throw e;
      }
    });
    if (r) {
      setConfirm(null);
      setAcknowledge(false);
      void setup.reload(true);
      reloadApp();
    }
  }
  async function doSuspend() {
    const r = await suspend.run(() => bzAdmin.suspend(appId));
    if (r) {
      setConfirm(null);
      void setup.reload(true);
      reloadApp();
    }
  }

  return (
    <div className="space-y-4" data-testid="bizenly-wizard">
      <SectionHeader
        title="Setup wizard"
        help={
          <>
            <p>The 14 steps connect Bizenly to this controller. Each step shows who does it: <strong>you in this panel</strong>, <strong>Bizenly</strong> (outside this panel), or <strong>automatic</strong>. The state of every step is read from stored evidence and refreshes every 10 seconds.</p>
            <p>If a step stays pending, open it: it says what is missing. Steps in Bizenly cannot be completed from here; ask the Bizenly developers to use the values and files on this page.</p>
          </>
        }
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void setup.reload()} disabled={setup.loading} data-testid="wizard-refresh">
            Refresh
          </button>
        }
      />
      <LoadGate state={setup}>
        {(s: BzSetup) => {
          const done = s.steps.filter((x) => x.state === 'done').length;
          const v = s.template.values;
          const envFile = [
            '# Bizenly integration settings. Fill the placeholders; never commit real secrets.',
            `BIZENLY_API_BASE_URL=${q(v.apiBaseUrl)}`,
            `BIZENLY_TOKEN_URL=${q(v.tokenUrl)}`,
            `BIZENLY_NAMESPACE_URL=${q(v.namespaceUrl)}`,
            `BIZENLY_DOCS_URL=${q(v.docsUrl)}`,
            `BIZENLY_INTEGRATION_VERSION=${v.integrationVersion}`,
            `BIZENLY_CLIENT_ID=${v.clientId}`,
            `BIZENLY_CLIENT_SECRET=${v.clientSecret}`,
            `BIZENLY_WEBHOOK_SIGNING_SECRET=${v.webhookSigningSecret}`,
            '',
          ].join('\n');
          const jsonFile = JSON.stringify(v, null, 2) + '\n';
          const active = s.status === 'active';
          return (
            <>
              <div className="card p-4" data-testid="wizard-summary">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm font-medium">
                    {done} of {s.steps.length} steps done
                  </span>
                  <Badge tone={active ? 'green' : s.status === 'disabled' ? 'amber' : 'gray'}>application {s.status}</Badge>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={s.steps.length} aria-valuenow={done} aria-label="Steps done">
                  <div className="h-full bg-emerald-500" style={{ width: `${s.steps.length ? Math.round((done / s.steps.length) * 100) : 0}%` }} />
                </div>
              </div>

              <ol className="space-y-2" data-testid="wizard-steps">
                {s.steps.map((st) => {
                  const isOpen = open === st.n || (open === null && st.state !== 'done' && s.steps.find((x) => x.state !== 'done')?.n === st.n);
                  return (
                    <li key={st.key} className="card p-3" data-testid={`wizard-step-${st.key}`} data-state={st.state}>
                      <button type="button" className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => setOpen(isOpen ? -1 : st.n)} aria-expanded={isOpen}>
                        <span className="w-6 text-sm font-semibold text-slate-500">{st.n}</span>
                        <span className="font-medium">{st.title}</span>
                        <Badge tone={STATE_TONE[st.state]}>{st.state}</Badge>
                        <Badge tone={KIND[st.kind].tone}>{KIND[st.kind].label}</Badge>
                        {st.evidenceAt && <span className="text-xs text-slate-500">{formatTime(st.evidenceAt)}</span>}
                      </button>
                      {isOpen && (
                        <div className="mt-2 space-y-2 pl-8 text-sm">
                          <p className="text-slate-700">{st.detail}</p>
                          <p className="text-slate-600">{HELP[st.key]}</p>
                          <p className="text-xs text-slate-500">{KIND[st.kind].text}</p>
                          {st.action && <p className="text-xs text-slate-500">Next: <span className="font-mono">{st.action}</span></p>}
                          {st.key === 'credentials' && <a className="underline" href={`#/integrations/bizenly/${appId}/credentials`}>Open API Credentials</a>}
                          {st.key === 'webhook_registered' && <a className="underline" href={`#/integrations/bizenly/${appId}/webhooks`}>Open Webhooks</a>}
                          {st.key === 'docs_url' && <a className="underline" href={`#/integrations/bizenly/${appId}/docs`}>Open Documentation</a>}
                          {st.key === 'sync_resources' && <a className="underline" href={`#/integrations/bizenly/${appId}/sync`}>Open Synchronization</a>}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>

              <section className="card p-4" data-testid="wizard-values">
                <h3 className="font-semibold">Values to enter in Bizenly</h3>
                <p className="text-sm text-slate-600">{s.template.description}</p>
                <dl className="mt-2 grid gap-1 text-sm">
                  {Object.entries(v).map(([k, val]) => (
                    <div key={k} className="flex flex-wrap items-center gap-2">
                      <dt className="w-52 shrink-0 text-xs text-slate-500">{k}</dt>
                      <dd className="flex min-w-0 flex-1 items-center gap-2">
                        {val ? (
                          <>
                            <code className="min-w-0 break-all rounded bg-slate-50 px-2 py-1 font-mono text-xs">{val}</code>
                            <CopyButton text={val} />
                          </>
                        ) : (
                          <span className="text-amber-800">Not available until the API host is active.</span>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 text-xs text-slate-500">The client ID, secret and signing secret stay placeholders here: the secrets are shown only once, when you create the credential or the webhook.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn btn-secondary" onClick={() => saveText('bizenly-integration.env', envFile)} data-testid="wizard-download-env">
                    Download .env template
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => saveText('bizenly-integration.json', jsonFile, 'application/json')} data-testid="wizard-download-json">
                    Download JSON template
                  </button>
                </div>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-sky-700">Preview the .env template</summary>
                  <CodeBlock code={envFile} title="bizenly-integration.env" />
                </details>
              </section>

              <section className="card p-4" data-testid="wizard-verify">
                <h3 className="font-semibold">Verification event</h3>
                <p className="text-sm text-slate-600">Sends one signed test event to a webhook of this application. It counts as evidence only when the receiver answers with a 2xx status.</p>
                {app.webhooks.length === 0 ? (
                  <Info tone="warn">No webhook is registered yet. Register one under "Webhooks" first.</Info>
                ) : (
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <label className="block min-w-[16rem]">
                      <span className="label">Webhook</span>
                      <select className="input" value={webhookId} onChange={(e) => setWebhookId(e.target.value)} data-testid="wizard-webhook-select">
                        <option value="">First enabled webhook</option>
                        {app.webhooks.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.url}
                            {w.enabled ? '' : ' (disabled)'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="btn btn-primary" onClick={() => void sendVerification()} disabled={verify.busy} data-testid="wizard-send-verification">
                      {verify.busy ? 'Sending…' : 'Send verification event'}
                    </button>
                  </div>
                )}
                <ErrorNote error={verify.error} />
                {result && (
                  <div className={`mt-3 rounded-lg p-3 text-sm ${result.verified ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'}`} role="status" data-testid="wizard-verify-result">
                    <p className="font-medium">{result.message}</p>
                    <p className="mt-1 text-xs">
                      {result.delivery.event}: {result.delivery.status}
                      {result.delivery.httpStatus ? `, HTTP ${result.delivery.httpStatus}` : ''}, {result.delivery.durationMs} ms{result.delivery.error ? `, ${result.delivery.error}` : ''}
                    </p>
                  </div>
                )}
              </section>

              <section className="card p-4" data-testid="wizard-activate">
                <h3 className="font-semibold">Activation</h3>
                {s.activationChecks && (
                  <ul className="mt-2 space-y-1 text-sm" data-testid="wizard-checks">
                    {s.activationChecks.map((c) => (
                      <li key={c.code} className="flex flex-wrap items-center gap-2">
                        <Badge tone={c.ok ? 'green' : 'red'}>{c.ok ? 'ok' : 'failing'}</Badge>
                        <span className="font-mono text-xs">{c.code}</span>
                        <span className="text-slate-600">{c.message}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {s.activationChecksError && <Info tone="warn">Checks are unavailable: {s.activationChecksError.message}</Info>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {!active && (
                    <button type="button" className="btn btn-primary" onClick={() => setConfirm('activate')} disabled={activate.busy} data-testid="wizard-activate-button">
                      Activate integration
                    </button>
                  )}
                  {active && (
                    <button type="button" className="btn btn-danger" onClick={() => setConfirm('suspend')} disabled={suspend.busy} data-testid="wizard-suspend-button">
                      Suspend integration
                    </button>
                  )}
                </div>
                {confirm === 'activate' && (
                  <ConfirmPanel title="Activate the Bizenly integration?" confirmLabel="Activate" busy={activate.busy} error={activate.error} onConfirm={() => void doActivate()} onCancel={() => { setConfirm(null); setFailedChecks(null); }} testId="wizard-activate-confirm">
                    <p>Bizenly may use the API with the granted scopes. You will be asked to confirm your identity.</p>
                    {failedChecks && failedChecks.length > 0 && (
                      <ul className="mt-2 list-inside list-disc text-xs" data-testid="wizard-blocking-checks">
                        {failedChecks.filter((c) => !c.ok).map((c) => (
                          <li key={c.code}>{c.message}</li>
                        ))}
                      </ul>
                    )}
                    <label className="mt-2 flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={acknowledge} onChange={(e) => setAcknowledge(e.target.checked)} data-testid="wizard-acknowledge" />
                      <span>I understand some checks are open and want to activate anyway (recorded in the audit log).</span>
                    </label>
                  </ConfirmPanel>
                )}
                {confirm === 'suspend' && (
                  <ConfirmPanel title="Suspend the Bizenly integration?" danger confirmLabel="Suspend" busy={suspend.busy} error={suspend.error} onConfirm={() => void doSuspend()} onCancel={() => setConfirm(null)} testId="wizard-suspend-confirm">
                    All access tokens of the application end now. Running calls are not hung up. You can activate it again later.
                  </ConfirmPanel>
                )}
              </section>
            </>
          );
        }}
      </LoadGate>
    </div>
  );
}

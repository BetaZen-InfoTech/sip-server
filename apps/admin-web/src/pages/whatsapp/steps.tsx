import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, listOf, type IvrFlowView, type AiAgentView, type VoiceAccount } from '../../api';
import { BIC_BLOCKED_PREFIXES, metaApi, type MetaCheck, type MetaConnectionView, type MetaOverviewView } from '../../api-meta';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, ErrorNote, Field, Loading, LoadFailed, SecretOnce, Spinner, SubmitButton, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { JobLog } from '../Jobs';
import { BlockerList, ChecksPanel } from './ChecksPanel';
import { IpRanges } from './IpRanges';

export interface StepProps {
  c: MetaConnectionView;
  overview: MetaOverviewView | null;
  setConn: (c: MetaConnectionView) => void;
  reloadOverview: () => void;
}

/** Who does what in a step: nothing is automatic that needs the owner at Meta. */
export function WhoDoesWhat({ automatic, you, approval }: { automatic?: ReactNode; you?: ReactNode; approval?: ReactNode }) {
  return (
    <div className="mb-4 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3" data-testid="who-does-what">
      <div className="rounded-lg bg-emerald-50 p-2 text-emerald-900">
        <div className="font-semibold">Automatic (this server)</div>
        {automatic ?? 'Nothing in this step.'}
      </div>
      <div className="rounded-lg bg-sky-50 p-2 text-sky-900">
        <div className="font-semibold">You, at Meta</div>
        {you ?? 'Nothing in this step.'}
      </div>
      <div className="rounded-lg bg-amber-50 p-2 text-amber-900">
        <div className="font-semibold">Needs Meta approval</div>
        {approval ?? 'Nothing in this step.'}
      </div>
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ 3. credentials

export function CredentialsStep({ c, setConn }: StepProps) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const cr = c.credentials;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(null);
    const body: { accessToken?: string; appSecret?: string } = {};
    if (token.trim()) {
      if (!/^[A-Za-z0-9_|.-]{20,1024}$/.test(token.trim())) return setProblem('The access token looks wrong: 20 to 1024 letters, digits and _ | . - only.');
      body.accessToken = token.trim();
    }
    if (secret.trim()) {
      if (!/^[0-9a-f]{32}$/i.test(secret.trim())) return setProblem('The app secret is 32 hexadecimal characters (Meta App Dashboard → App settings → Basic).');
      body.appSecret = secret.trim();
    }
    if (!body.accessToken && !body.appSecret) return setProblem('Enter an access token, an app secret, or both.');
    setProblem(null);
    if (!window.confirm('Store these credentials encrypted on this server? Changing them sends the connection back to "Pending" until you verify it again.')) return;
    const r = await run(() => withStepUp(() => metaApi.setCredentials(c.id, body)));
    if (r) {
      setToken('');
      setSecret('');
      setSaved('Credentials stored. Run the Meta checks next.');
      setConn({ ...c, credentials: r.credentials, state: 'pending' });
      try {
        setConn(await metaApi.get(c.id, true));
      } catch {
        /* the stored flags above are already shown */
      }
    }
  }

  return (
    <div data-testid="meta-step-credentials">
      <WhoDoesWhat
        automatic="Stores the values encrypted (never shown again, never logged) and signs every Graph request with an app-secret proof."
        you="Create a system user in Meta Business settings, give it your WhatsApp Business Account with full control, generate a token with whatsapp_business_management and whatsapp_business_messaging, and copy the app secret."
        approval="Advanced access to whatsapp_business_management (business apps) needs app review and business verification at Meta."
      />
      <dl className="mb-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-slate-500">Access token</dt>
          <dd>{cr.accessTokenSet ? <Badge tone="green">set {cr.setAt.accessToken ? formatTime(cr.setAt.accessToken) : ''}</Badge> : <Badge tone="red">BLOCKED: not set</Badge>}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">App secret</dt>
          <dd>{cr.appSecretSet ? <Badge tone="green">set {cr.setAt.appSecret ? formatTime(cr.setAt.appSecret) : ''}</Badge> : <Badge tone="red">BLOCKED: not set</Badge>}</dd>
        </div>
      </dl>
      <form onSubmit={submit} aria-label="Meta credentials">
        <ErrorNote error={error} />
        {problem && <Alert>{problem}</Alert>}
        {saved && (
          <p className="mb-3 text-sm text-emerald-700" role="status">
            {saved}
          </p>
        )}
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="Access token" hint="System-user token. Leave empty to keep the stored one.">
            <input className="input font-mono" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} spellCheck={false} />
          </Field>
          <Field label="App secret" hint="32 hexadecimal characters. Leave empty to keep the stored one.">
            <input className="input font-mono" type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} spellCheck={false} />
          </Field>
        </div>
        <SubmitButton busy={busy} className="btn btn-primary">
          Store credentials
        </SubmitButton>
      </form>
    </div>
  );
}

// ------------------------------------------------------------------ 4. verify

export function VerifyStep({ c, setConn }: StepProps) {
  const { busy, error, run } = useAction();
  const [checks, setChecks] = useState<MetaCheck[] | null>(null);

  async function check() {
    const r = await run(() => metaApi.check(c.id));
    if (r) {
      setChecks(r.checks);
      setConn(r.connection);
    }
  }

  return (
    <div data-testid="meta-step-verify">
      <WhoDoesWhat
        automatic="Reads the phone number, the WABA, Meta's SIP health status and the SIP settings with the stored token and compares them with what you entered. It changes nothing at Meta."
        you="If a check fails, fix the cause at Meta (token, permissions, number) and run the checks again."
        approval="Cloud API registration, messaging limit of at least 2,000 unique recipients per day and calling enabled for the number are Meta-side prerequisites."
      />
      <button type="button" className="btn btn-primary" disabled={busy || !c.credentials.accessTokenSet} onClick={() => void check()}>
        {busy && <Spinner />}Run checks with Meta
      </button>
      {!c.credentials.accessTokenSet && <p className="mt-2 text-sm text-rose-700">BLOCKED: store the access token first.</p>}
      <div className="mt-3">
        <ErrorNote error={error} />
      </div>
      {checks ? (
        <div className="mt-3 space-y-4">
          <ChecksPanel checks={checks} />
          <div>
            <h4 className="mb-2 text-sm font-medium">Blockers</h4>
            <BlockerList blockers={c.blockers} />
          </div>
        </div>
      ) : (
        <div className="mt-3">
          <h4 className="mb-2 text-sm font-medium">Recorded blockers</h4>
          <BlockerList blockers={c.blockers} />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ 5. webhook

export function WebhookStep({ c, setConn }: StepProps) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [token, setToken] = useState<{ verifyToken: string; callbackUrl: string | null } | null>(null);

  // Live state: the handshake and the first signed event arrive while this step is open.
  useEffect(() => {
    const t = setInterval(() => {
      metaApi.get(c.id, true).then(setConn, () => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [c.id, setConn]);

  const url = c.webhook.callbackUrl;

  return (
    <div data-testid="meta-step-webhook">
      <WhoDoesWhat
        automatic="Answers Meta's verification request, checks the X-Hub-Signature-256 of every delivery against the app secret before reading it, ignores duplicates and keeps only call and call-permission facts."
        you="In the Meta App Dashboard open WhatsApp → Configuration, paste the callback URL and verify token, press Verify and save, then subscribe to the fields calls and messages."
      />
      {url ? (
        <CodeBlock code={url} title="Callback URL" />
      ) : (
        <p className="mb-3 text-sm text-rose-700" data-testid="webhook-url-blocked">
          BLOCKED: no public API hostname is active. Activate the domains and certificate under Domains &amp; SSL; Meta only accepts a valid public HTTPS certificate.
        </p>
      )}
      <ErrorNote error={error} />
      {token && (
        <div className="mb-3" data-testid="meta-verify-token">
          <SecretOnce items={[{ label: 'verify_token', value: token.verifyToken }]} notice="Paste this verify token into the Meta App Dashboard. It is shown only on request and every reveal is audited." onDone={() => setToken(null)} />
        </div>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('Reveal the verify token? The reveal is written to the audit log.')) return;
            void run(async () => setToken(await withStepUp(() => metaApi.revealVerifyToken(c.id))));
          }}
        >
          Reveal verify token
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('Rotate the verify token? Meta keeps working with the old value until you verify the webhook again with the new one.')) return;
            void run(async () => setToken(await withStepUp(() => metaApi.rotateVerifyToken(c.id))));
          }}
        >
          Rotate verify token
        </button>
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3" data-testid="meta-webhook-state">
        <div>
          <dt className="text-xs text-slate-500">Verification handshake</dt>
          <dd>{c.webhook.verifiedAt ? <Badge tone="green">received {formatTime(c.webhook.verifiedAt)}</Badge> : <Badge tone="amber">not received yet</Badge>}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Last signed event</dt>
          <dd>{c.webhook.lastSignedEventAt ? <Badge tone="green">{formatTime(c.webhook.lastSignedEventAt)}</Badge> : <Badge tone="gray">none yet</Badge>}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Rejected signatures today</dt>
          <dd>
            <Badge tone={c.webhook.signatureFailuresToday > 0 ? 'red' : 'green'}>{c.webhook.signatureFailuresToday}</Badge>
          </dd>
        </div>
      </dl>
      <details className="mt-4 text-sm text-slate-600">
        <summary className="cursor-pointer font-medium text-slate-700">The Meta app's callback belongs to another system (Bizenly, WAapi)?</summary>
        <p className="mt-2">
          A Meta app has one callback URL. If another backend already receives it, keep it and let that backend forward each raw request body together with its
          X-Hub-Signature-256 value to the relay route <code>POST /v1/integrations/meta/webhook-relay</code> of this server (scope <code>meta:provision</code>). The signature is
          verified here with the same app secret. See the Meta WhatsApp guide for the exact request.
        </p>
      </details>
    </div>
  );
}

// ------------------------------------------------------------------ 6. network and TLS

export function TlsPanel({ overview, reloadOverview }: { overview: MetaOverviewView | null; reloadOverview: () => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [jobId, setJobId] = useState<string | null>(null);
  const host = overview?.sipMetaHost;
  const tls = overview?.tls;

  async function sync() {
    if (!window.confirm(`Issue or extend the Let's Encrypt certificate for ${host?.fqdn ?? 'the sip-meta host'} and install it for Asterisk (port 5061)? Asterisk loads it at the next restart when idle.`)) return;
    const r = await run(() => withStepUp(() => metaApi.syncTls()));
    if (r) setJobId(r.job.id);
  }

  return (
    <div className="space-y-3" data-testid="meta-tls">
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">sip-meta hostname</dt>
          <dd>
            {host?.fqdn ? (
              <>
                <span className="font-mono text-xs">{host.fqdn}</span> <Badge tone={host.enabled ? 'green' : 'amber'}>{host.enabled ? 'enabled' : 'disabled'}</Badge>
              </>
            ) : (
              <Badge tone="red">BLOCKED: not configured</Badge>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">TLS certificate for Asterisk</dt>
          <dd>{tls?.ready ? <Badge tone="green">installed ({tls.host})</Badge> : <Badge tone="red">BLOCKED: not installed</Badge>}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Runtime mode</dt>
          <dd>{overview?.runtimeMode === 'controlled' ? <Badge tone="green">controlled</Badge> : <Badge tone="red">BLOCKED: {overview?.runtimeMode ?? 'unknown'}</Badge>}</dd>
        </div>
      </dl>
      {!host?.fqdn && (
        <p className="text-sm text-slate-600">
          Add the <code>sip-meta</code> hostname under <a className="underline" href="#/domains">Domains &amp; SSL</a>: an A record that points straight at this server (never an HTTP proxy), then check DNS there.
        </p>
      )}
      <p className="text-xs text-slate-500">
        Meta connects to this server over TLS on port 5061 and requires a certificate that is valid for the configured hostname. The certificate comes from the same
        Let's Encrypt lineage as the other hostnames and is copied for Asterisk; renewals copy it again.
      </p>
      <ErrorNote error={error} />
      <button type="button" className="btn btn-primary" disabled={busy || !host?.fqdn || !host.enabled} onClick={() => void sync()}>
        {busy && <Spinner />}Install TLS certificate
      </button>
      {jobId && (
        <JobLog
          id={jobId}
          onFinished={() => {
            reloadOverview();
          }}
        />
      )}
    </div>
  );
}

export function NetworkStep({ overview, reloadOverview }: StepProps) {
  return (
    <div data-testid="meta-step-network">
      <WhoDoesWhat
        automatic="Reads Meta's address ranges, issues and installs the sip-meta certificate, and opens port 5061 and the media ports only for the confirmed ranges when you apply the SIP configuration."
        you="Create the sip-meta DNS A record at your DNS provider if it is not managed here."
      />
      <h4 className="mb-2 text-sm font-medium">Hostname and TLS certificate</h4>
      <TlsPanel overview={overview} reloadOverview={reloadOverview} />
      <h4 className="mb-2 mt-6 text-sm font-medium">Meta IP ranges</h4>
      <IpRanges onChanged={reloadOverview} />
    </div>
  );
}

// ------------------------------------------------------------------ 7. SIP at Meta

export function SipStep({ c, setConn, overview }: StepProps) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [replace, setReplace] = useState(false);
  const [typed, setTyped] = useState('');
  const [resetTyped, setResetTyped] = useState('');
  const [reset, setReset] = useState(false);
  const [applyRequired, setApplyRequired] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const applyAction = useAction();
  const otherOwner = c.blockers.includes('sip_server_owned_by_other_app');
  const body = {
    sip: {
      status: 'ENABLED',
      webhook_delivery: c.sip.webhookDelivery ? 'ENABLED' : 'DISABLED',
      servers: [{ hostname: c.sip.hostname ?? '<sip-meta hostname>', port: '5061' }],
    },
    srtp_key_exchange_protocol: c.sip.srtp,
    audio: { additional_codecs: c.sip.additionalCodecs },
  };
  const ready = !!c.sip.hostname && !!overview?.tls.ready && (overview?.ipRanges.count ?? 0) > 0 && overview?.runtimeMode === 'controlled';
  const stateOk = c.state !== 'pending';

  async function configure() {
    if (!window.confirm(`Tell Meta to send calls for ${c.businessNumber} to ${c.sip.hostname}:5061 over TLS? Calling status at Meta is not changed in this step.`)) return;
    const r = await run(() => withStepUp(() => metaApi.configureSip(c.id, replace ? { replaceOtherServer: true, confirm: typed.trim() } : {})));
    if (r) {
      setConn(r.connection);
      setApplyRequired(r.applyRequired);
    }
  }

  async function applySip() {
    if (!window.confirm('Apply the SIP configuration to Asterisk now? The previous files are backed up and restored automatically if the apply fails.')) return;
    const r = await applyAction.run(() => withStepUp(() => metaApi.applySip()));
    if (r) {
      setJob(r.job.id);
      setApplyRequired(false);
    }
  }

  async function resetPassword() {
    if (!window.confirm('Reset the SIP password? Meta stops sending calls to this number for a moment, generates a new password, and you must apply the SIP configuration afterwards.')) return;
    const r = await run(() => withStepUp(() => metaApi.resetSipPassword(c.id, resetTyped.trim())));
    if (r) {
      setConn(r.connection);
      setApplyRequired(r.applyRequired);
      setReset(false);
      setResetTyped('');
    }
  }

  return (
    <div data-testid="meta-step-sip">
      <WhoDoesWhat
        automatic="Writes the SIP settings at Meta, reads the SIP password Meta generates, stores it encrypted, creates the WhatsApp trunk and renders it for Asterisk (TLS 5061, digest in both directions, encrypted media, no re-INVITE features)."
        you="Nothing at Meta, unless the number already has a SIP server for another system."
        approval="Meta must have calling available for the number (eligibility is checked by the Meta checks)."
      />
      {!ready && (
        <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" data-testid="meta-sip-blocked">
          <div className="font-medium">BLOCKED until:</div>
          <ul className="ml-4 list-disc">
            {!c.sip.hostname && <li>the sip-meta hostname is enabled and verified (Domains &amp; SSL)</li>}
            {!overview?.tls.ready && <li>the TLS certificate is installed (previous step)</li>}
            {(overview?.ipRanges.count ?? 0) === 0 && <li>Meta IP ranges are confirmed (previous step)</li>}
            {overview?.runtimeMode !== 'controlled' && <li>the call runtime is in controlled mode (Calls page)</li>}
          </ul>
        </div>
      )}
      {!stateOk && <p className="mb-3 text-sm text-rose-700">BLOCKED: verify the connection with Meta first (step 4).</p>}
      <h4 className="mb-1 text-sm font-medium">Exactly what will be sent to Meta (no secrets)</h4>
      <CodeBlock title={`POST /${c.graphVersion}/${c.phoneNumberId}/settings  →  "calling": …`} code={JSON.stringify(body, null, 2)} />
      <dl className="mb-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-slate-500">Media encryption</dt>
          <dd>{c.sip.srtp === 'SDES' ? 'SDES (no ICE needed)' : 'DTLS-SRTP'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Extra codecs</dt>
          <dd>{c.sip.additionalCodecs.join(', ') || 'none (Opus only)'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Opus in Asterisk</dt>
          <dd>{c.capabilities?.opus_transcoder == null ? 'unknown' : c.capabilities.opus_transcoder ? 'available' : 'not installed, PCMA/PCMU are used'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">SIP password</dt>
          <dd>{c.credentials.sipPasswordSet ? <Badge tone="green">stored</Badge> : <Badge tone="gray">not yet</Badge>}</dd>
        </div>
      </dl>
      <ErrorNote error={error} />
      {otherOwner && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="meta-other-server">
          <p className="font-medium text-amber-900">Another SIP server is configured for this number at Meta.</p>
          <p className="mt-1 text-amber-900">Replacing it stops that system from receiving WhatsApp calls for this number. Type the phone number ID to allow it.</p>
          <label className="mt-2 block">
            <span className="label">Phone number ID ({c.phoneNumberId})</span>
            <input
              className="input font-mono"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setReplace(e.target.value.trim() === c.phoneNumberId);
              }}
            />
          </label>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || !ready || !stateOk || (otherOwner && !replace)} onClick={() => void configure()}>
          {busy && <Spinner />}Configure SIP at Meta
        </button>
        <button type="button" className="btn btn-secondary" disabled={applyAction.busy || !c.credentials.sipPasswordSet} onClick={() => void applySip()}>
          {applyAction.busy && <Spinner />}Apply SIP configuration
        </button>
        <button type="button" className="btn btn-secondary" disabled={!c.credentials.sipPasswordSet && c.state !== 'error'} onClick={() => setReset(!reset)}>
          Reset SIP password
        </button>
      </div>
      {applyRequired && (
        <p className="mt-3 text-sm text-amber-900" role="status" data-testid="meta-apply-required">
          Meta is configured. Apply the SIP configuration now so Asterisk loads the WhatsApp trunk.
        </p>
      )}
      <ErrorNote error={applyAction.error} />
      {reset && (
        <div className="mt-3 rounded-lg border border-slate-200 p-3 text-sm">
          <p>This disables SIP for the number at Meta, enables it again with this server and reads the new password. Type the phone number ID to confirm.</p>
          <input className="input mt-2 max-w-xs font-mono" aria-label="Confirm phone number ID" value={resetTyped} onChange={(e) => setResetTyped(e.target.value)} />
          <button type="button" className="btn btn-danger mt-2" disabled={busy || resetTyped.trim() !== c.phoneNumberId} onClick={() => void resetPassword()}>
            Reset password
          </button>
        </div>
      )}
      {job && (
        <div className="mt-3" data-testid="meta-apply-job">
          <JobLog
            id={job}
            onFinished={() => {
              metaApi.get(c.id, true).then(setConn, () => undefined);
            }}
          />
        </div>
      )}
      <div className="mt-4 space-y-1 text-sm">
        <div>
          Trunk <span className="font-mono text-xs">{c.sip.trunkName}</span> {c.blockers.includes('sip_apply_pending') ? <Badge tone="amber">apply pending</Badge> : c.evidence.appliedRevision != null ? <Badge tone="green">applied (revision {c.evidence.appliedRevision})</Badge> : <Badge tone="gray">not applied</Badge>}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 8. routing

export function RouteStep({ c, setConn }: StepProps) {
  const { busy, error, run } = useAction();
  const kind = c.route.kind;
  const [pick, setPick] = useState(kind);
  const [target, setTarget] = useState(c.route.kind === 'voice_account' ? c.route.voiceAccountId : c.route.kind === 'ivr' ? c.route.flowId : c.route.kind === 'ai_agent' ? c.route.agentId : '');
  const accounts = useResource(async () => listOf<VoiceAccount>(await api('GET', `/applications/${c.appId}/voice-accounts`), 'voiceAccounts'), [c.appId]);
  const flows = useResource(async () => listOf<IvrFlowView>(await api('GET', '/ivr/flows?limit=200'), 'flows'), []);
  const agents = useResource(async () => listOf<AiAgentView>(await api('GET', '/ai/agents?kind=voice_agent&limit=200'), 'agents'), []);

  const usableAccounts = (accounts.data ?? []).filter((a) => a.state === 'active' && a.enabled && (!c.tenantId || a.tenantId === c.tenantId));
  const usableFlows = (flows.data ?? []).filter((f) => f.publishedVersion != null && !f.archived && (!f.appId || f.appId === c.appId) && (!f.tenantId || f.tenantId === c.tenantId));
  const usableAgents = (agents.data ?? []).filter((a) => a.publishedVersion != null && !a.archived && (!a.appId || a.appId === c.appId) && (!a.tenantId || a.tenantId === c.tenantId));

  async function save() {
    const route =
      pick === 'none'
        ? ({ kind: 'none' } as const)
        : pick === 'voice_account'
          ? ({ kind: 'voice_account', voiceAccountId: target } as const)
          : pick === 'ivr'
            ? ({ kind: 'ivr', flowId: target } as const)
            : ({ kind: 'ai_agent', agentId: target } as const);
    if (pick === 'none' && !window.confirm('Remove the routing? Incoming WhatsApp calls will be refused until you choose a target again.')) return;
    const r = await run(() => metaApi.setRoute(c.id, route));
    if (r) setConn(r);
  }

  const loading = accounts.loading || flows.loading || agents.loading;
  const loadError = accounts.error ?? flows.error ?? agents.error;
  const list = pick === 'voice_account' ? usableAccounts.map((a) => ({ id: a.id, name: `${a.displayName} (${a.sip.username})` })) : pick === 'ivr' ? usableFlows.map((f) => ({ id: f.id, name: `${f.name} (v${f.publishedVersion})` })) : pick === 'ai_agent' ? usableAgents.map((a) => ({ id: a.id, name: a.name })) : [];

  return (
    <div data-testid="meta-step-route">
      <WhoDoesWhat automatic="Routes every incoming WhatsApp call of this number to the target you choose. Ownership always comes from this connection, never from the caller." />
      {loadError != null && <LoadFailed error={loadError} onRetry={() => { void accounts.reload(); void flows.reload(); void agents.reload(); }} />}
      {loading && <Loading />}
      <ErrorNote error={error} />
      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        <Field label="Incoming WhatsApp calls go to">
          <select
            className="input"
            value={pick}
            onChange={(e) => {
              setPick(e.target.value as typeof pick);
              setTarget('');
            }}
          >
            <option value="none">Nowhere (calls are refused)</option>
            <option value="voice_account">A voice account (phone or app)</option>
            <option value="ivr">An IVR flow</option>
            <option value="ai_agent">An AI voice agent</option>
          </select>
        </Field>
        {pick !== 'none' && (
          <Field label="Target" hint={list.length === 0 ? 'Nothing usable yet: voice accounts must be active, IVR flows and agents must be published and not archived.' : undefined}>
            <select className="input" value={target} onChange={(e) => setTarget(e.target.value)} required>
              <option value="">Choose…</option>
              {list.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {pick === 'voice_account' && <p className="mb-3 text-xs text-slate-500">A voice account in claim mode rings the mobile app first; a ring window of 25 seconds applies because Meta only waits 30 to 60 seconds for the answer.</p>}
      <button type="button" className="btn btn-primary" disabled={busy || (pick !== 'none' && !target)} onClick={() => void save()}>
        {busy && <Spinner />}Save routing
      </button>
      <p className="mt-2 text-sm">
        Current: <Badge tone={c.route.kind === 'none' ? 'amber' : 'green'}>{c.route.kind === 'none' ? 'none' : c.route.kind}</Badge>
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ 9. enable calling

export function EnableStep({ c, setConn }: StepProps) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [icon, setIcon] = useState<'' | 'DEFAULT' | 'DISABLE_ALL'>('');
  const allowed = ['configured', 'tested', 'active'].includes(c.state) && !c.blockers.some((b) => ['sip_apply_pending', 'tls_not_ready', 'meta_ip_ranges_missing'].includes(b));

  async function enable() {
    if (!window.confirm(`Turn WhatsApp calling on at Meta for ${c.businessNumber}? Customers will see the call button (WhatsApp clients can take up to 7 days to show changes).`)) return;
    const r = await run(() => withStepUp(() => metaApi.enableCalling(c.id, icon ? { callIconVisibility: icon } : {})));
    if (r) setConn(r);
  }

  return (
    <div data-testid="meta-step-enable">
      <WhoDoesWhat
        automatic="Sets calling to ENABLED for the number at Meta (last, after the SIP settings, password, TLS and trunk are in place)."
        you="Nothing."
        approval="Meta can still refuse calling for the number; the reason is shown in the checks."
      />
      {!allowed && <p className="mb-3 text-sm text-rose-700" data-testid="meta-enable-blocked">BLOCKED: configure and apply SIP first (state "SIP configured", no pending apply, TLS and IP ranges ready).</p>}
      <ErrorNote error={error} />
      <Field label="Call button visibility" hint="Default shows the call button in the chat and the business profile. Hide-all keeps calling enabled but removes the buttons.">
        <select className="input max-w-xs" value={icon} onChange={(e) => setIcon(e.target.value as typeof icon)}>
          <option value="">Leave as it is</option>
          <option value="DEFAULT">Default (visible)</option>
          <option value="DISABLE_ALL">Hidden everywhere</option>
        </select>
      </Field>
      <button type="button" className="btn btn-primary" disabled={busy || !allowed} onClick={() => void enable()}>
        {busy && <Spinner />}Enable calling
      </button>
      <p className="mt-2 text-sm">
        Calling at Meta: {c.capabilities?.calling_status ? <Badge tone={c.capabilities.calling_status === 'ENABLED' ? 'green' : 'gray'}>{c.capabilities.calling_status}</Badge> : <Badge tone="gray">unknown, run the checks</Badge>}
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ 10. test

export function TestStep({ c, setConn }: StepProps) {
  useEffect(() => {
    const t = setInterval(() => {
      metaApi.get(c.id, true).then(setConn, () => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [c.id, setConn]);
  const tested = c.state === 'tested' || c.state === 'active';
  return (
    <div data-testid="meta-step-test">
      <WhoDoesWhat
        automatic="Watches for the first real WhatsApp call that is answered through the trunk, and then marks the connection as tested. Nothing is marked tested without a real call."
        you="Call the business number from WhatsApp on a phone (a personal number that is not the business number), and answer it at the routed target."
      />
      <ol className="mb-4 ml-5 list-decimal space-y-1 text-sm">
        <li>Make sure the routing step points at a phone, app, IVR flow or agent that can answer.</li>
        <li>On a phone with WhatsApp, open the chat of {c.businessNumber} and press the call button (it can take up to 7 days to appear after enabling).</li>
        <li>Answer the call and speak for a few seconds. This page updates by itself.</li>
      </ol>
      <p className="text-sm" data-testid="meta-test-state">
        State: <Badge tone={tested ? 'green' : 'amber'}>{c.state}</Badge>{' '}
        {c.evidence.lastInboundAnsweredAt ? <>Last answered incoming call: {formatTime(c.evidence.lastInboundAnsweredAt)}.</> : <>No answered WhatsApp call yet.</>}
      </p>
      <p className="mt-3 text-xs text-slate-500">
        Optional outbound test: send a call permission request to your own WhatsApp number (Permissions tab), accept it on the phone, then place a business-initiated call through the API.
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ 11. activate

export function ActivateStep({ c, setConn }: StepProps) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const blockedCountry = BIC_BLOCKED_PREFIXES.some((p) => c.businessNumber.startsWith(p));

  async function activate() {
    if (!window.confirm(`Activate the connection for ${c.businessNumber}? It is then treated as live production.`)) return;
    const r = await run(() => withStepUp(() => metaApi.activate(c.id)));
    if (r) setConn(r);
  }
  async function outbound(on: boolean) {
    if (on && !window.confirm('Allow business-initiated WhatsApp calls through the API? Every call still needs the user\'s permission, respects the opt-out list and the kill switch.')) return;
    const r = await run(() => withStepUp(() => metaApi.update(c.id, { outboundEnabled: on })));
    if (r) setConn(r);
  }

  return (
    <div data-testid="meta-step-activate">
      <WhoDoesWhat automatic="Marks the connection active and, optionally, allows applications to start business-initiated calls." />
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={busy || c.state !== 'tested'} onClick={() => void activate()}>
          {busy && <Spinner />}Activate connection
        </button>
        {c.state !== 'tested' && c.state !== 'active' && <span className="text-sm text-rose-700">BLOCKED: needs a real answered WhatsApp call first (state "tested").</span>}
        {c.state === 'active' && <Badge tone="green">active</Badge>}
      </div>
      <div className="mt-6 border-t border-slate-100 pt-4">
        <h4 className="text-sm font-medium">Business-initiated calls (optional)</h4>
        <p className="mt-1 text-xs text-slate-500">
          Not available for business numbers in the United States, Canada, Egypt, Vietnam and Nigeria (Meta). Needs the call direction "outbound" or "both" and an active connection.
        </p>
        {blockedCountry && <p className="mt-2 text-sm text-rose-700" data-testid="meta-bic-country">BLOCKED: Meta does not offer business-initiated calling for the country of {c.businessNumber}.</p>}
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={c.outboundEnabled} disabled={busy || blockedCountry || c.state !== 'active' || c.callingDirection === 'inbound'} onChange={(e) => void outbound(e.target.checked)} />
          Allow business-initiated calls
        </label>
        {c.callingDirection === 'inbound' && <p className="mt-1 text-xs text-slate-500">The call direction is "inbound only". Change it on the Status tab to allow outbound.</p>}
      </div>
    </div>
  );
}

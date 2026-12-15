import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  api,
  type DomainsOverview,
  type Job,
  type SipCodec,
  type SipConfigPreview,
  type SipDid,
  type SipEndpoint,
  type SipNumberFormat,
  type SipOperatorId,
  type SipOverview,
  type SipStatus,
  type SipTrunk,
  type SipVersion,
} from '../api';
import { useStepUp } from '../StepUp';
import { Badge, CopyButton, ErrorNote, Field, PageHeader, SecretOnce, Spinner, SubmitButton, formatTime } from '../ui';
import { JobLog } from './Jobs';
import { ChannelsSection } from './sip/Channels';
import { DidBulkSection } from './sip/DidBulk';
import { DidRoutingSection } from './sip/DidRouting';
import { HandoffTrunkSection } from './sip/HandoffTrunk';

const CODECS: SipCodec[] = ['alaw', 'ulaw', 'g722', 'opus'];
const E164_SHAPE = /^\+[1-9][0-9]{6,14}$/;

/** Comma / whitespace / newline separated list -> trimmed non-empty items. */
function parseList(s: string): string[] {
  return s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function CodecPicker({ value, onChange, label }: { value: SipCodec[]; onChange: (v: SipCodec[]) => void; label: string }) {
  return (
    <fieldset className="mb-4">
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-3 text-sm">
        {CODECS.map((c) => (
          <label key={c} className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={value.includes(c)} onChange={(e) => onChange(e.target.checked ? [...value, c] : value.filter((x) => x !== c))} />
            {c}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">{children}</p>;
}

type StepUp = ReturnType<typeof useStepUp>;
interface SectionProps {
  data: SipOverview;
  reload: () => Promise<void>;
  withStepUp: StepUp;
}

export function Sip() {
  const withStepUp = useStepUp();
  const [data, setData] = useState<SipOverview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [server, setServer] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<SipOverview>('GET', '/sip/overview'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    void load();
    // Softphone server address: the SIP hostname when Domains has one, else the server IP. Best effort only.
    api<DomainsOverview>('GET', '/domains', undefined, { background: true })
      .then((d) => {
        const host = d.hosts.find((h) => h.role === 'sip' && h.enabled && h.fqdn);
        setServer(host?.fqdn ?? d.publicIpv4.effective ?? null);
      })
      .catch(() => setServer(null));
  }, [load]);

  return (
    <>
      <PageHeader
        title="SIP"
        description="Phones (endpoints), operator trunks and numbers (DIDs). Changes are collected here and sent to Asterisk only when you apply the configuration."
      />
      <ErrorNote error={error} />
      {!data ? (
        error ? (
          <button className="btn btn-secondary" onClick={() => void load()}>
            Retry
          </button>
        ) : (
          <Spinner className="h-6 w-6 text-slate-400" />
        )
      ) : (
        <div className="space-y-6">
          <StatusSection endpointCount={data.endpoints.length} />
          <EndpointsSection data={data} server={server} reload={load} withStepUp={withStepUp} />
          <TrunksSection data={data} reload={load} withStepUp={withStepUp} />
          <HandoffTrunkSection reload={load} />
          <DidsSection data={data} reload={load} withStepUp={withStepUp} />
          <DidBulkSection data={data} reload={load} />
          <DidRoutingSection data={data} />
          <NetworksSection data={data} reload={load} withStepUp={withStepUp} />
          <ChannelsSection />
          <ConfigSection data={data} reload={load} withStepUp={withStepUp} />
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ 1. live status

function StatusSection({ endpointCount }: { endpointCount: number }) {
  const [status, setStatus] = useState<SipStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await api<SipStatus>('GET', '/sip/status'));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function inspect() {
    setInspecting(true);
    setError(null);
    try {
      const r = await api<{ job: Job }>('POST', '/sip/status/inspect');
      setJobId(r.job.id);
    } catch (e) {
      setError(e);
    } finally {
      setInspecting(false);
    }
  }

  return (
    <section className="card p-5" data-testid="sip-status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">1. Live status</h2>
        <div className="flex gap-2">
          <button className="btn btn-secondary" onClick={() => void refresh()} disabled={busy}>
            {busy && <Spinner />}Refresh
          </button>
          <button className="btn btn-secondary" onClick={() => void inspect()} disabled={inspecting}>
            {inspecting && <Spinner />}Inspect on server
          </button>
        </div>
      </div>
      <ErrorNote error={error} />
      {!status ? (
        !error && <Spinner className="mt-3 h-5 w-5 text-slate-400" />
      ) : !status.reachable ? (
        <p className="mt-3 text-sm text-amber-800">
          Asterisk is not reachable from the panel{status.error ? `: ${status.error}` : ''}. Phones cannot register until it is running and the configuration has been applied.
        </p>
      ) : status.endpoints.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">Asterisk is running and has no SIP endpoints loaded yet. Apply the configuration below.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Endpoint</th>
                <th className="pr-3">State</th>
                <th>Active channels</th>
              </tr>
            </thead>
            <tbody>
              {status.endpoints.map((e) => (
                <tr key={e.resource} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 font-mono text-xs">{e.resource}</td>
                  <td className="pr-3">
                    <Badge tone={e.state === 'online' ? 'green' : e.state === 'offline' ? 'gray' : 'amber'}>{e.state}</Badge>
                  </td>
                  <td>{e.channelCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">{endpointCount} endpoint(s) defined in the panel. "Online" means a phone is registered right now.</p>
      {jobId && <JobLog id={jobId} onFinished={() => void refresh()} />}
    </section>
  );
}

// ------------------------------------------------------------------ 2. endpoints

interface EndpointForm {
  username: string;
  extension: string;
  displayName: string;
  codecs: SipCodec[];
  maxContacts: number;
  enabled: boolean;
  outboundTrunkId: string;
  outboundDid: string;
  allowedPrefixes: string;
  webrtc: boolean;
  dtmfMode: 'rfc4733' | 'inband' | 'info' | 'auto';
}
const EMPTY_ENDPOINT: EndpointForm = {
  username: '',
  extension: '',
  displayName: '',
  codecs: ['alaw', 'ulaw'],
  maxContacts: 1,
  enabled: true,
  outboundTrunkId: '',
  outboundDid: '',
  allowedPrefixes: '',
  webrtc: false,
  dtmfMode: 'rfc4733',
};

function EndpointsSection({ data, server, reload, withStepUp }: SectionProps & { server: string | null }) {
  const [form, setForm] = useState<EndpointForm>(EMPTY_ENDPOINT);
  const [editing, setEditing] = useState<SipEndpoint | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ endpoint: SipEndpoint; password: string } | null>(null);
  const [online, setOnline] = useState<Record<string, string>>({});
  const [appNames, setAppNames] = useState<Record<string, string>>({});

  // Names of the applications that own endpoints (voice accounts), for the badge. Best effort.
  const hasAppEndpoints = data.endpoints.some((e) => e.appId);
  useEffect(() => {
    if (!hasAppEndpoints) return;
    api<{ applications: { id: string; name: string }[] }>('GET', '/applications', undefined, { background: true })
      .then((r) => setAppNames(Object.fromEntries(r.applications.map((a) => [a.id, a.name]))))
      .catch(() => setAppNames({}));
  }, [hasAppEndpoints]);

  // Registration state per endpoint (best effort: the status section reports ARI problems itself).
  useEffect(() => {
    api<SipStatus>('GET', '/sip/status', undefined, { background: true })
      .then((s) => setOnline(Object.fromEntries(s.endpoints.map((e) => [e.resource, e.state]))))
      .catch(() => setOnline({}));
  }, [data]);

  const trunkName = (id: string | null) => data.trunks.find((t) => t.id === id)?.name ?? null;
  const trunkDids = data.dids.filter((d) => d.trunkId === form.outboundTrunkId);
  const set = <K extends keyof EndpointForm>(k: K, v: EndpointForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  function startEdit(ep: SipEndpoint) {
    setEditing(ep);
    setForm({
      username: ep.username,
      extension: ep.extension,
      displayName: ep.displayName,
      codecs: ep.codecs,
      maxContacts: ep.maxContacts,
      enabled: ep.enabled,
      outboundTrunkId: ep.outboundTrunkId ?? '',
      outboundDid: ep.outboundDid ?? '',
      allowedPrefixes: ep.allowedPrefixes.join(', '),
      webrtc: ep.webrtc === true,
      dtmfMode: ep.dtmfMode ?? 'rfc4733',
    });
  }
  function cancelEdit() {
    setEditing(null);
    setForm(EMPTY_ENDPOINT);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const trunk = form.outboundTrunkId || null;
    const body = {
      extension: form.extension.trim(),
      displayName: form.displayName.trim(),
      codecs: form.codecs,
      maxContacts: form.maxContacts,
      enabled: form.enabled,
      outboundTrunkId: trunk,
      outboundDid: trunk && form.outboundDid ? form.outboundDid : null,
      allowedPrefixes: trunk ? parseList(form.allowedPrefixes) : [],
      webrtc: form.webrtc,
      dtmfMode: form.webrtc ? 'rfc4733' : form.dtmfMode,
    };
    try {
      if (editing) {
        await withStepUp(() => api('PATCH', `/sip/endpoints/${editing.id}`, body));
        cancelEdit();
      } else {
        const r = await withStepUp(() => api<{ endpoint: SipEndpoint; password: string }>('POST', '/sip/endpoints', { username: form.username.trim(), ...body }));
        setSecret(r);
        setForm(EMPTY_ENDPOINT);
      }
      await reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function toggle(ep: SipEndpoint) {
    setError(null);
    try {
      await withStepUp(() => api('PATCH', `/sip/endpoints/${ep.id}`, { enabled: !ep.enabled }));
      await reload();
    } catch (err) {
      setError(err);
    }
  }

  async function rotate(ep: SipEndpoint) {
    if (!window.confirm(`Rotate the secret of ${ep.username}? The phone stops registering until the new password is entered and the configuration is applied.`)) return;
    setError(null);
    try {
      const r = await withStepUp(() => api<{ endpoint: SipEndpoint; password: string }>('POST', `/sip/endpoints/${ep.id}/rotate`));
      setSecret(r);
      await reload();
    } catch (err) {
      setError(err);
    }
  }

  async function remove(ep: SipEndpoint) {
    if (!window.confirm(`Delete endpoint ${ep.username} (${ep.extension})? It is removed from Asterisk at the next apply.`)) return;
    setError(null);
    try {
      await api('DELETE', `/sip/endpoints/${ep.id}`);
      if (editing?.id === ep.id) cancelEdit();
      await reload();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <section className="card p-5" data-testid="sip-endpoints">
      <h2 className="font-medium">2. Endpoints (phones / softphones)</h2>
      <ErrorNote error={error} />
      {secret && (
        <div className="mb-5 space-y-3" data-testid="endpoint-secret">
          <SecretOnce
            notice={`Password for ${secret.endpoint.username}. It is shown only once and cannot be read again; rotate the secret if it is lost.`}
            items={[{ label: 'password', value: secret.password }]}
            onDone={() => setSecret(null)}
          />
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm" data-testid="softphone-settings">
            <h3 className="font-medium">Softphone settings</h3>
            <dl className="mt-2 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-slate-500">Server</dt>
              <dd className="font-mono text-xs">{server ?? '(the server IP, or a SIP hostname from Domains & SSL)'}</dd>
              <dt className="text-slate-500">Port</dt>
              <dd className="font-mono text-xs">5060</dd>
              <dt className="text-slate-500">Transport</dt>
              <dd>UDP (TCP also works)</dd>
              <dt className="text-slate-500">Username</dt>
              <dd className="font-mono text-xs">{secret.endpoint.username}</dd>
              <dt className="text-slate-500">Password</dt>
              <dd>the password above</dd>
              <dt className="text-slate-500">Realm</dt>
              <dd className="font-mono text-xs">betazen</dd>
            </dl>
            <p className="mt-3 text-xs text-slate-600">
              The server firewall only lets the networks listed under "SIP access networks" reach the phone port. Add the phone's public network there and apply the configuration, otherwise the phone cannot register. The password works after the next apply.
            </p>
          </div>
        </div>
      )}

      {data.endpoints.length === 0 ? (
        <Empty>No endpoints yet. Create one below.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="endpoint-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Ext.</th>
                <th className="pr-3">Username</th>
                <th className="pr-3">Name</th>
                <th className="pr-3">Codecs</th>
                <th className="pr-3">Outbound</th>
                <th className="pr-3">State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.endpoints.map((ep) => {
                const reg = online[ep.username];
                return (
                  <tr key={ep.id} className="border-t border-slate-100 align-top" data-testid={`endpoint-${ep.username}`}>
                    <td className="py-1.5 pr-3 font-mono">{ep.extension}</td>
                    <td className="pr-3 font-mono text-xs">{ep.username}</td>
                    <td className="pr-3">
                      {ep.displayName}
                      {ep.appId && (
                        <div>
                          <Badge tone="blue">Application: {appNames[ep.appId] ?? 'unknown'}</Badge>
                        </div>
                      )}
                    </td>
                    <td className="pr-3 text-xs">{ep.codecs.join(', ')}</td>
                    <td className="pr-3 text-xs">
                      {ep.outboundTrunkId ? (
                        <>
                          {trunkName(ep.outboundTrunkId) ?? 'unknown trunk'}
                          <br />
                          <span className="font-mono">{ep.outboundDid ?? 'no caller ID'}</span>
                        </>
                      ) : (
                        <span className="text-slate-500">internal only</span>
                      )}
                    </td>
                    <td className="pr-3">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={ep.enabled ? 'green' : 'gray'}>{ep.enabled ? 'enabled' : 'disabled'}</Badge>
                        {ep.webrtc && <Badge tone="blue">WebRTC</Badge>}
                        {reg && <Badge tone={reg === 'online' ? 'green' : 'gray'}>{reg === 'online' ? 'registered' : reg}</Badge>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <button className="btn btn-secondary px-2 py-1" onClick={() => void toggle(ep)}>
                        {ep.enabled ? 'Disable' : 'Enable'}
                      </button>{' '}
                      <button className="btn btn-secondary px-2 py-1" onClick={() => startEdit(ep)}>
                        Edit
                      </button>{' '}
                      <button className="btn btn-secondary px-2 py-1" onClick={() => void rotate(ep)}>
                        Rotate secret
                      </button>{' '}
                      <button
                        className="btn btn-danger px-2 py-1"
                        disabled={!!ep.appId}
                        title={ep.appId ? 'This endpoint is a voice account of an application. Delete the voice account on the Applications page instead.' : undefined}
                        onClick={() => void remove(ep)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={submit} className="mt-6 border-t border-slate-100 pt-4">
        <h3 className="mb-3 text-sm font-medium">{editing ? `Edit ${editing.username}` : 'New endpoint'}</h3>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field label="Endpoint username" hint="3-32 characters: a-z, 0-9, . - _ . Cannot be changed later.">
            <input className="input font-mono" value={form.username} onChange={(e) => set('username', e.target.value)} disabled={!!editing} required autoComplete="off" />
          </Field>
          <Field label="Extension" hint="Internal number, 3-6 digits (600 is the echo test).">
            <input className="input font-mono" value={form.extension} onChange={(e) => set('extension', e.target.value)} inputMode="numeric" required />
          </Field>
          <Field label="Display name">
            <input className="input" value={form.displayName} onChange={(e) => set('displayName', e.target.value)} required maxLength={40} />
          </Field>
          <Field label="Max devices" hint="Phones allowed to register at once (1-5).">
            <input className="input" type="number" min={1} max={5} value={form.maxContacts} onChange={(e) => set('maxContacts', Number(e.target.value))} required />
          </Field>
          <Field label="Outbound trunk" hint="Empty = internal calls only.">
            <select className="input" value={form.outboundTrunkId} onChange={(e) => setForm((f) => ({ ...f, outboundTrunkId: e.target.value, outboundDid: '' }))}>
              <option value="">None (internal only)</option>
              {data.trunks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          {form.outboundTrunkId && (
            <Field label="Caller ID (DID)" hint="Must be a number registered on that trunk (Numbers section).">
              <select className="input" value={form.outboundDid} onChange={(e) => set('outboundDid', e.target.value)}>
                <option value="">None</option>
                {trunkDids.map((d) => (
                  <option key={d.number} value={d.number}>
                    {d.number}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        {form.outboundTrunkId && (
          <Field label="Allowed destination prefixes" hint="E.164 prefixes this phone may dial, e.g. +91. Anything else is refused.">
            <input className="input font-mono" value={form.allowedPrefixes} onChange={(e) => set('allowedPrefixes', e.target.value)} placeholder="+91" />
          </Field>
        )}
        <CodecPicker label="Endpoint codecs" value={form.codecs} onChange={(v) => set('codecs', v)} />
        <label className="mb-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.webrtc} onChange={(e) => set('webrtc', e.target.checked)} />
          WebRTC (browser/app)
        </label>
        <p className="mb-4 text-xs text-slate-500">Lets a browser or mobile app register over secure WebSocket (DTLS-SRTP, ICE). Needs WebRTC installed (WebRTC &amp; Devices page); the change takes effect at the next apply.</p>
        <Field label="DTMF mode" hint="How keypad tones travel. rfc4733 suits nearly every phone; use inband only for a device that cannot send RFC 4733 events, info for SIP INFO. A WebRTC endpoint is always rfc4733. Takes effect at the next apply.">
          <select className="input" value={form.webrtc ? 'rfc4733' : form.dtmfMode} disabled={form.webrtc} onChange={(e) => set('dtmfMode', e.target.value as EndpointForm['dtmfMode'])}>
            <option value="rfc4733">rfc4733 (default)</option>
            <option value="inband">inband</option>
            <option value="info">info (SIP INFO)</option>
            <option value="auto">auto</option>
          </select>
        </Field>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Enabled
        </label>
        <div className="flex gap-2">
          <SubmitButton busy={busy} className="btn btn-primary">
            {editing ? 'Save endpoint' : 'Create endpoint'}
          </SubmitButton>
          {editing && (
            <button type="button" className="btn btn-secondary" onClick={cancelEdit}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ 3. trunks

interface TrunkForm {
  name: string;
  operator: SipOperatorId;
  authMode: 'ip' | 'register';
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
  maxCps: string;
  matchCidrs: string;
  codecs: SipCodec[];
  dtmfMode: 'rfc4733' | 'inband' | 'info';
  numberFormat: SipNumberFormat;
  maxChannels: number;
  username: string;
  password: string;
  fromDomain: string;
  enabled: boolean;
}
const EMPTY_TRUNK: TrunkForm = {
  name: '',
  operator: 'generic',
  authMode: 'ip',
  host: '',
  port: 5060,
  transport: 'udp',
  maxCps: '',
  matchCidrs: '',
  codecs: ['alaw', 'ulaw'],
  dtmfMode: 'rfc4733',
  numberFormat: 'e164',
  maxChannels: 10,
  username: '',
  password: '',
  fromDomain: '',
  enabled: true,
};
const FROM_SHEET = "From your operator's handoff sheet; never guessed.";

function TrunksSection({ data, reload, withStepUp }: SectionProps) {
  const [form, setForm] = useState<TrunkForm>(EMPTY_TRUNK);
  const [editing, setEditing] = useState<SipTrunk | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof TrunkForm>(k: K, v: TrunkForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const operator = data.operators.find((o) => o.id === form.operator);

  function startEdit(t: SipTrunk) {
    setEditing(t);
    setForm({
      name: t.name,
      operator: t.operator === 'meta' ? 'generic' : t.operator,
      authMode: t.authMode === 'meta' ? 'ip' : t.authMode,
      host: t.host,
      port: t.port,
      transport: t.transport,
      maxCps: t.maxCps ? String(t.maxCps) : '',
      matchCidrs: t.matchCidrs.join('\n'),
      codecs: t.codecs,
      dtmfMode: t.dtmfMode,
      numberFormat: t.numberFormat,
      maxChannels: t.maxChannels,
      username: t.username ?? '',
      password: '',
      fromDomain: t.fromDomain ?? '',
      enabled: t.enabled,
    });
  }
  function cancelEdit() {
    setEditing(null);
    setForm(EMPTY_TRUNK);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const reg = form.authMode === 'register';
    const body: Record<string, unknown> = {
      name: form.name.trim(),
      operator: form.operator,
      authMode: form.authMode,
      host: form.host.trim(),
      port: form.port,
      transport: form.transport,
      matchCidrs: parseList(form.matchCidrs),
      codecs: form.codecs,
      dtmfMode: form.dtmfMode,
      numberFormat: form.numberFormat,
      maxChannels: form.maxChannels,
      maxCps: form.maxCps.trim() ? Number(form.maxCps) : null,
      username: reg ? form.username.trim() || null : null,
      fromDomain: form.fromDomain.trim() || null,
      enabled: form.enabled,
    };
    // Password: on edit an empty field keeps the stored one; a typed value replaces it.
    if (reg && form.password) body.password = form.password;
    try {
      await withStepUp(() => (editing ? api('PATCH', `/sip/trunks/${editing.id}`, body) : api('POST', '/sip/trunks', body)));
      cancelEdit();
      await reload();
    } catch (err) {
      setError(err);
      setForm((f) => ({ ...f, password: '' }));
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: SipTrunk) {
    if (!window.confirm(`Delete trunk ${t.name}? Calls through it stop at the next apply.`)) return;
    setError(null);
    try {
      await withStepUp(() => api('DELETE', `/sip/trunks/${t.id}`));
      if (editing?.id === t.id) cancelEdit();
      await reload();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <section className="card p-5" data-testid="sip-trunks">
      <h2 className="font-medium">3. Trunks (operator connections)</h2>
      <ErrorNote error={error} />
      {data.trunks.length === 0 ? (
        <Empty>No trunks yet. Create one from your operator's handoff sheet below.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="trunk-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Name</th>
                <th className="pr-3">Operator</th>
                <th className="pr-3">Peer</th>
                <th className="pr-3">Auth</th>
                <th className="pr-3">Channels</th>
                <th className="pr-3">State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.trunks.map((t) => (
                <tr key={t.id} className="border-t border-slate-100 align-top" data-testid={`trunk-${t.name}`}>
                  <td className="py-1.5 pr-3 font-mono text-xs">{t.name}</td>
                  <td className="pr-3">{t.operator === 'meta' ? 'WhatsApp (Meta)' : (data.operators.find((o) => o.id === t.operator)?.title ?? t.operator)}</td>
                  <td className="pr-3 font-mono text-xs">
                    {t.host}:{t.port} {t.transport}
                  </td>
                  <td className="pr-3 text-xs">
                    {t.authMode === 'meta' ? 'Digest (Meta)' : t.authMode === 'ip' ? 'IP' : 'Registration'}{' '}
                    {t.authMode === 'register' && <Badge tone={t.hasPassword ? 'green' : 'red'}>{t.hasPassword ? 'password stored' : 'no password'}</Badge>}
                  </td>
                  <td className="pr-3">{t.maxChannels}</td>
                  <td className="pr-3">
                    <Badge tone={t.enabled ? 'green' : 'gray'}>{t.enabled ? 'enabled' : 'disabled'}</Badge>
                  </td>
                  <td className="whitespace-nowrap text-right">
                    {t.operator === 'meta' ? (
                      <span className="text-xs text-slate-500" data-testid={`trunk-managed-${t.name}`}>
                        WhatsApp (Meta), managed by its connection · <a className="underline" href="#/whatsapp">open WhatsApp calling</a>
                      </span>
                    ) : (
                      <>
                        <button className="btn btn-secondary px-2 py-1" onClick={() => startEdit(t)}>
                          Edit
                        </button>{' '}
                        <button className="btn btn-danger px-2 py-1" onClick={() => void remove(t)}>
                          Delete
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={submit} className="mt-6 border-t border-slate-100 pt-4">
        <h3 className="mb-1 text-sm font-medium">{editing ? `Edit trunk ${editing.name}` : 'New trunk'}</h3>
        <p className="mb-3 text-xs text-slate-500">Fields marked "carrier" come from your operator's handoff sheet. Nothing here is preset for any operator.</p>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field label="Trunk name" hint="Short label: a-z, 0-9, dash.">
            <input className="input font-mono" value={form.name} onChange={(e) => set('name', e.target.value)} required />
          </Field>
          <Field label="Operator" hint={operator?.note}>
            <select className="input" value={form.operator} onChange={(e) => set('operator', e.target.value as SipOperatorId)}>
              {data.operators.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Authentication" hint="IP: the carrier sends from fixed addresses. Registration: we register with a username and password.">
            <select className="input" value={form.authMode} onChange={(e) => set('authMode', e.target.value as 'ip' | 'register')}>
              <option value="ip">IP-authenticated</option>
              <option value="register">Registration (username + password)</option>
            </select>
          </Field>
          <Field label="Carrier SIP host" hint={`Carrier field. ${FROM_SHEET}`}>
            <input className="input font-mono" value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="203.0.113.10" required />
          </Field>
          <Field label="Carrier SIP port" hint={`Carrier field. ${FROM_SHEET}`}>
            <input className="input" type="number" min={1} max={65535} value={form.port} onChange={(e) => set('port', Number(e.target.value))} required />
          </Field>
          <Field label="Signaling transport">
            <select className="input" value={form.transport} onChange={(e) => set('transport', e.target.value as 'udp' | 'tcp' | 'tls')}>
              <option value="udp">UDP</option>
              <option value="tcp">TCP</option>
              <option value="tls">TLS (port 5061, needs the SIP certificate)</option>
            </select>
          </Field>
        </div>
        <Field
          label="Carrier source networks (CIDR)"
          hint={`Carrier field, required for IP trunks. One per line or comma separated. ${FROM_SHEET} These addresses are also opened in the firewall.`}
        >
          <textarea className="input font-mono" rows={2} value={form.matchCidrs} onChange={(e) => set('matchCidrs', e.target.value)} placeholder="192.0.2.0/24" />
        </Field>
        {form.authMode === 'register' && (
          <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
            <Field label="Carrier username" hint={`Carrier field. ${FROM_SHEET}`}>
              <input className="input font-mono" value={form.username} onChange={(e) => set('username', e.target.value)} required autoComplete="off" />
            </Field>
            <Field
              label="Carrier password"
              hint={editing ? (editing.hasPassword ? 'A password is stored. Leave empty to keep it, or type a new one to replace it.' : 'No password stored yet.') : 'Stored encrypted; never shown again.'}
            >
              <input className="input font-mono" type="password" value={form.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" required={!editing} />
            </Field>
            <Field label="From domain (optional)" hint="Carrier field. Only if the carrier requires a specific domain.">
              <input className="input font-mono" value={form.fromDomain} onChange={(e) => set('fromDomain', e.target.value)} />
            </Field>
          </div>
        )}
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field label="DTMF mode">
            <select className="input" value={form.dtmfMode} onChange={(e) => set('dtmfMode', e.target.value as TrunkForm['dtmfMode'])}>
              <option value="rfc4733">RFC 4733</option>
              <option value="inband">In-band</option>
              <option value="info">SIP INFO</option>
            </select>
          </Field>
          <Field label="Number format" hint={`Carrier field. ${FROM_SHEET}`}>
            <select className="input" value={form.numberFormat} onChange={(e) => set('numberFormat', e.target.value as SipNumberFormat)}>
              {data.numberFormats.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Max concurrent channels" hint="The limit agreed with the carrier; enforced in the dialplan.">
            <input className="input" type="number" min={1} max={10000} value={form.maxChannels} onChange={(e) => set('maxChannels', Number(e.target.value))} required />
          </Field>
          <Field label="Calls per second" hint="Optional. Empty = the global limit (Calls > settings).">
            <input className="input" type="number" min={1} max={1000} value={form.maxCps} onChange={(e) => set('maxCps', e.target.value)} />
          </Field>
        </div>
        <CodecPicker label="Trunk codecs" value={form.codecs} onChange={(v) => set('codecs', v)} />
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Enabled
        </label>
        <div className="flex gap-2">
          <SubmitButton busy={busy} className="btn btn-primary">
            {editing ? 'Save trunk' : 'Create trunk'}
          </SubmitButton>
          {editing && (
            <button type="button" className="btn btn-secondary" onClick={cancelEdit}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ 4. DIDs

function DidsSection({ data, reload, withStepUp }: SectionProps) {
  const [number, setNumber] = useState('');
  const [trunkId, setTrunkId] = useState('');
  const [route, setRoute] = useState('');
  const [label, setLabel] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [editing, setEditing] = useState<SipDid | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setEditing(null);
    setNumber('');
    setTrunkId('');
    setRoute('');
    setLabel('');
    setEnabled(true);
  }
  function startEdit(d: SipDid) {
    setEditing(d);
    setNumber(d.number);
    setTrunkId(d.trunkId);
    setRoute(d.routeEndpointId ?? '');
    setLabel(d.label);
    setEnabled(d.enabled);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = { trunkId, routeEndpointId: route || null, label: label.trim(), enabled };
    try {
      if (editing) await withStepUp(() => api('PATCH', `/sip/dids/${encodeURIComponent(editing.number)}`, body));
      else await withStepUp(() => api('POST', '/sip/dids', { number: number.trim(), ...body }));
      reset();
      await reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function remove(d: SipDid) {
    if (!window.confirm(`Delete number ${d.number}? Calls to it are refused at the next apply.`)) return;
    setError(null);
    try {
      await withStepUp(() => api('DELETE', `/sip/dids/${encodeURIComponent(d.number)}`));
      if (editing?.number === d.number) reset();
      await reload();
    } catch (err) {
      setError(err);
    }
  }

  const trunkName = (id: string) => data.trunks.find((t) => t.id === id)?.name ?? 'unknown';
  const epName = (id: string | null) => {
    const ep = data.endpoints.find((x) => x.id === id);
    return ep ? `${ep.extension} (${ep.username})` : null;
  };
  const shapeWarn = !editing && number.trim() !== '' && !E164_SHAPE.test(number.replace(/[\s()-]/g, ''));

  return (
    <section className="card p-5" data-testid="sip-dids">
      <h2 className="font-medium">4. Numbers (DIDs)</h2>
      <ErrorNote error={error} />
      {data.dids.length === 0 ? (
        <Empty>No numbers yet. A DID tells Asterisk where to send calls that arrive on a trunk.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="did-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Number</th>
                <th className="pr-3">Trunk</th>
                <th className="pr-3">Inbound route</th>
                <th className="pr-3">Label</th>
                <th className="pr-3">State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.dids.map((d) => (
                <tr key={d.number} className="border-t border-slate-100" data-testid={`did-${d.number}`}>
                  <td className="py-1.5 pr-3 font-mono text-xs">{d.number}</td>
                  <td className="pr-3">{trunkName(d.trunkId)}</td>
                  <td className="pr-3">{epName(d.routeEndpointId) ?? <span className="text-slate-500">reject calls</span>}</td>
                  <td className="pr-3">{d.label || <span className="text-slate-400">-</span>}</td>
                  <td className="pr-3">
                    <Badge tone={d.enabled ? 'green' : 'gray'}>{d.enabled ? 'enabled' : 'disabled'}</Badge>
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-secondary px-2 py-1" onClick={() => startEdit(d)}>
                      Edit
                    </button>{' '}
                    <button className="btn btn-danger px-2 py-1" onClick={() => void remove(d)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={submit} className="mt-6 border-t border-slate-100 pt-4">
        <h3 className="mb-3 text-sm font-medium">{editing ? `Edit ${editing.number}` : 'New number'}</h3>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-4">
          <Field label="DID number (E.164)" hint="With country code, e.g. +919876543210. Cannot be changed later.">
            <input className="input font-mono" value={number} onChange={(e) => setNumber(e.target.value)} disabled={!!editing} required />
          </Field>
          <Field label="DID trunk">
            <select className="input" value={trunkId} onChange={(e) => setTrunkId(e.target.value)} required>
              <option value="">Select a trunk</option>
              {data.trunks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Inbound route" hint="Where calls to this number ring.">
            <select className="input" value={route} onChange={(e) => setRoute(e.target.value)}>
              <option value="">Reject calls</option>
              {data.endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.extension} ({ep.username})
                </option>
              ))}
            </select>
          </Field>
          <Field label="DID label (optional)">
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
          </Field>
        </div>
        {data.trunks.length === 0 && <p className="mb-3 text-xs text-amber-800">Create a trunk first.</p>}
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
        </label>
        <div className="flex gap-2">
          <SubmitButton busy={busy} className="btn btn-primary">
            {editing ? 'Save number' : 'Create number'}
          </SubmitButton>
          {editing && (
            <button type="button" className="btn btn-secondary" onClick={reset}>
              Cancel
            </button>
          )}
        </div>
        {shapeWarn && <p className="mt-2 text-xs text-amber-800">This does not look like an E.164 number yet (+ and country code, 7-15 digits).</p>}
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ 5. SIP access networks

function NetworksSection({ data, reload, withStepUp }: SectionProps) {
  const current = data.clientNetworks.join('\n');
  const [text, setText] = useState(current);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => setText(current), [current]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await withStepUp(() => api('PUT', '/sip/client-networks', { cidrs: parseList(text) }));
      setSaved(true);
      await reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-5" data-testid="sip-networks">
      <h2 className="font-medium">5. SIP access networks</h2>
      <p className="mt-1 text-sm text-slate-600">
        The firewall only lets these networks, plus the carrier addresses of enabled trunks, reach the SIP port (5060) and the audio ports. Add the public address or network of every place a phone registers from. Takes effect when the configuration is applied.
      </p>
      <ErrorNote error={error} />
      <form onSubmit={save} className="mt-4">
        <Field label="Phone networks (CIDR)" hint="One per line or comma separated, e.g. 198.51.100.7 or 198.51.100.0/24. Do not open 0.0.0.0/0.">
          <textarea className="input font-mono" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="198.51.100.0/24" />
        </Field>
        <div className="flex items-center gap-3">
          <SubmitButton busy={busy} className="btn btn-primary">
            Save networks
          </SubmitButton>
          {saved && <span className="text-sm text-emerald-700">Saved.</span>}
        </div>
      </form>
    </section>
  );
}

// ------------------------------------------------------------------ 6. configuration

const VERSION_TONE: Record<SipVersion['status'], 'green' | 'blue' | 'red' | 'gray'> = { applied: 'green', applying: 'blue', failed: 'red', superseded: 'gray' };

function ConfigSection({ data, reload, withStepUp }: SectionProps) {
  const [preview, setPreview] = useState<SipConfigPreview | null>(null);
  const [versions, setVersions] = useState<SipVersion[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [job, setJob] = useState<{ id: string; revision: number } | null>(null);
  // Apply renders from the current stored state, so a preview of older data must not stay on screen.
  useEffect(() => {
    setPreview(null);
  }, [data]);

  const loadVersions = useCallback(async () => {
    try {
      setVersions((await api<{ versions: SipVersion[] }>('GET', '/sip/config/versions')).versions);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    void loadVersions();
  }, [loadVersions]);

  async function showPreview() {
    setBusy('preview');
    setError(null);
    try {
      setPreview(await api<SipConfigPreview>('GET', '/sip/config/preview'));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    if (!window.confirm('Apply the configuration to Asterisk now? The previous files are backed up on the server and restored automatically if the apply fails.')) return;
    setBusy('apply');
    setError(null);
    try {
      const r = await withStepUp(() => api<{ job: Job; revision: number }>('POST', '/sip/config/apply'));
      setJob({ id: r.job.id, revision: r.revision });
      await loadVersions();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  const { config } = data;
  return (
    <section className="card p-5" data-testid="sip-config">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">6. Configuration</h2>
        <div className="flex items-center gap-2">
          {config.pendingChanges ? <Badge tone="amber">Pending changes</Badge> : <Badge tone="green">Up to date</Badge>}
          <span className="text-xs text-slate-500">{config.appliedRevision != null ? `Applied revision ${config.appliedRevision}` : 'Nothing applied yet'}</span>
        </div>
      </div>
      <ErrorNote error={error} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn btn-secondary" onClick={() => void showPreview()} disabled={busy !== null}>
          {busy === 'preview' && <Spinner />}Preview
        </button>
        <button className="btn btn-primary" onClick={() => void apply()} disabled={busy !== null}>
          {busy === 'apply' && <Spinner />}Apply configuration
        </button>
      </div>

      {preview && (
        <div className="mt-4 space-y-3" data-testid="sip-preview">
          <p className="text-sm text-slate-600">Next revision {preview.revision}. Passwords are never shown: endpoints use a digest hash and trunk passwords are redacted here.</p>
          <div>
            <h3 className="text-sm font-medium">Firewall: allowed networks</h3>
            {preview.firewallCidrs.length ? (
              <p className="mt-1 font-mono text-xs" data-testid="preview-firewall">
                {preview.firewallCidrs.join(', ')}
              </p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">None: no outside network can reach SIP yet.</p>
            )}
          </div>
          <div>
            <h3 className="flex items-center gap-2 text-sm font-medium">
              pjsip.conf <CopyButton text={preview.pjsip} />
            </h3>
            <pre className="mt-1 max-h-96 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100" data-testid="preview-pjsip">
              <code>{preview.pjsip}</code>
            </pre>
          </div>
          <div>
            <h3 className="flex items-center gap-2 text-sm font-medium">
              extensions.conf (dialplan) <CopyButton text={preview.dialplan} />
            </h3>
            <pre className="mt-1 max-h-96 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100" data-testid="preview-dialplan">
              <code>{preview.dialplan}</code>
            </pre>
          </div>
        </div>
      )}

      {job && (
        <div className="mt-4" data-testid="apply-job">
          <p className="text-sm text-slate-600">Applying revision {job.revision}.</p>
          <JobLog
            id={job.id}
            onFinished={() => {
              void loadVersions();
              void reload();
            }}
          />
        </div>
      )}

      <h3 className="mb-2 mt-6 text-sm font-medium">Version history</h3>
      {!versions ? (
        <Spinner className="h-5 w-5 text-slate-400" />
      ) : versions.length === 0 ? (
        <Empty>No configuration has been applied yet.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="version-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Revision</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Created</th>
                <th className="pr-3">By</th>
                <th>Checksum (pjsip)</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.revision} className="border-t border-slate-100" data-testid={`version-${v.revision}`}>
                  <td className="py-1.5 pr-3 font-mono">{v.revision}</td>
                  <td className="pr-3">
                    <Badge tone={VERSION_TONE[v.status]}>{v.status}</Badge>
                    {v.error ? <div className="mt-1 max-w-xs text-xs text-red-600" data-testid={`version-error-${v.revision}`}>{v.error}</div> : null}
                    {v.jobId ? <div className="mt-0.5 font-mono text-[10px] text-slate-400">job {v.jobId.slice(0, 8)} (see Jobs)</div> : null}
                  </td>
                  <td className="pr-3">{formatTime(v.createdAt)}</td>
                  <td className="pr-3">{v.createdBy}</td>
                  <td className="font-mono text-xs">{v.sha256.pjsip.slice(0, 12)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">To roll back, change the settings back and apply again. Every apply backs up the previous files on the server and restores them if Asterisk rejects the new ones.</p>
    </section>
  );
}

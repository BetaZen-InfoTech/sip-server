import { useEffect, useState, type FormEvent } from 'react';
import { api, type ProbeResult, type RtcSettings, type RtcStatusView } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Loading, LoadFailed, SubmitButton, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';

function probeBadge(p: ProbeResult) {
  if (p.ok === null) return <Badge tone="gray">not run</Badge>;
  return <Badge tone={p.ok ? 'green' : 'red'}>{p.ok ? 'ok' : 'failed'}</Badge>;
}

export function validateSettings(ttl: string): string | null {
  if (!/^\d+$/.test(ttl) || Number(ttl) < 900 || Number(ttl) > 86400) return 'Whole number of seconds from 900 to 86400.';
  return null;
}

export function validateRelay(min: string, max: string): string | null {
  if (!/^\d+$/.test(min) || !/^\d+$/.test(max)) return 'Both ports must be whole numbers.';
  const a = Number(min);
  const b = Number(max);
  if (a < 1024 || b > 65535) return 'Ports must be between 1024 and 65535.';
  if (b - a < 99 || b - a > 16383) return 'The range must hold between 100 and 16384 ports.';
  const overlaps = (lo: number, hi: number) => a <= hi && b >= lo;
  if (overlaps(10000, 20000)) return 'The relay range must not overlap the RTP range 10000-20000.';
  for (const p of [3478, 5349, 5060, 8088, 3000, 3001, 27017, 6379]) if (a <= p && b >= p) return `The relay range must not include port ${p}.`;
  return null;
}

export function Status() {
  const status = useResource(() => api<RtcStatusView>('GET', '/rtc/status'), []);
  const probe = useAction();
  const [probed, setProbed] = useState<RtcStatusView | null>(null);
  const s = probed ?? status.data;

  if (status.loading && !status.data) return <Loading />;
  if (status.error && !status.data) return <LoadFailed error={status.error} onRetry={() => void status.reload()} />;
  if (!s) return <Loading />;

  async function runProbe() {
    await probe.run(async () => setProbed(await api<RtcStatusView>('POST', '/rtc/probe', {})));
  }

  return (
    <div className="space-y-6" data-testid="rtc-status">
      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Media relay and signalling</h2>
          <div className="flex flex-wrap gap-1">
            <Badge tone={s.installed ? 'green' : 'amber'}>{s.installed ? 'installed' : 'not installed'}</Badge>
            <Badge tone={s.enabled ? 'green' : 'gray'}>{s.enabled ? 'enabled' : 'disabled'}</Badge>
            {s.natUnsupported && <Badge tone="red">NAT not supported</Badge>}
          </div>
        </div>
        {!s.installed && !s.natUnsupported && (
          <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="rtc-not-installed">
            The WebRTC components (TURN relay and WSS endpoint) are not installed on this server yet. They are installed by the installer: run the upgrade command once
            (Installation guide), then reload this page. Nothing here pretends otherwise.
          </p>
        )}
        {s.natUnsupported && (
          <p className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
            This server's public IPv4 address is not on a network interface (typical for 1:1 NAT clouds). WebRTC is disabled in this release; use SIP softphones instead.
          </p>
        )}
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Item label="Public IPv4" value={s.publicIpv4 ?? '—'} mono />
          <Item label="TURN host" value={s.turn.host ?? '—'} mono />
          <Item label="TURN over TLS host" value={s.turn.tlsHost ?? 'off (needs turn.<domain> DNS and certificate)'} mono={!!s.turn.tlsHost} />
          <Item label="TURN ports" value={`UDP ${s.turn.ports.udp}, TCP ${s.turn.ports.tcp}${s.turn.ports.tls ? `, TLS ${s.turn.ports.tls}` : ''}`} />
          <Item label="Relay range (not public)" value={s.turn.relayRange ? `${s.turn.relayRange.min}-${s.turn.relayRange.max}` : '—'} mono />
          <Item
            label="Last applied"
            value={s.turn.applied ? `${s.turn.applied.enabled ? 'enabled' : 'disabled'} · ${s.turn.applied.relayMin}-${s.turn.applied.relayMax} · ${formatTime(s.turn.applied.at)}` : 'never'}
          />
          <Item label="WSS signalling URL" value={s.wss.url ?? '—'} mono />
          <div>
            <dt className="text-xs text-slate-500">WSS certificate</dt>
            <dd>
              {s.wss.url ? (
                <Badge tone={s.wss.certificateTrusted ? 'green' : 'amber'}>{s.wss.certificateTrusted ? 'trusted (domain certificate)' : 'self-signed (IP address)'}</Badge>
              ) : (
                '—'
              )}
            </dd>
          </div>
          <Item label="WebRTC endpoints" value={`${s.asterisk.webrtcEndpoints}${s.asterisk.wsTransportRendered ? ' (WebSocket transport rendered)' : ''}`} />
        </dl>
        {!s.wss.certificateTrusted && s.wss.url && (
          <p className="mt-3 text-xs text-slate-600">Mobile apps refuse a self-signed certificate. Activate a domain with a trusted certificate (Domains &amp; SSL) so apps can use the sip-api hostname.</p>
        )}
      </section>

      <section className="card p-5" data-testid="rtc-probes">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Connectivity checks</h2>
          <button className="btn btn-primary" disabled={probe.busy} onClick={() => void runProbe()}>
            {probe.busy ? 'Running…' : 'Run checks'}
          </button>
        </div>
        <ErrorNote error={probe.error} />
        <p className="mt-1 text-xs text-slate-500">{s.probes.at ? `Last run ${formatTime(s.probes.at)}.` : 'Never run. These are real network tests against this server, run from the server itself.'}</p>
        <ul className="mt-3 divide-y divide-slate-100 text-sm">
          {(
            [
              ['STUN binding', 'stun'],
              ['TURN relay allocation', 'turnAllocate'],
              ['Asterisk WebSocket (loopback)', 'asteriskWs'],
              ['nginx WSS path /rtc/ws', 'nginxWss'],
            ] as const
          ).map(([label, key]) => (
            <li key={key} className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid={`probe-${key}`}>
              <span>{label}</span>
              <span className="flex items-center gap-2">
                <span className="text-xs text-slate-500">
                  {s.probes[key].detail}
                  {s.probes[key].ms !== null && ` · ${s.probes[key].ms} ms`}
                </span>
                {probeBadge(s.probes[key])}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <SettingsForm settings={s.settings} onSaved={() => void status.reload(true)} />
      <ApplyForm status={s} onApplied={() => void status.reload(true)} />

      <section className="card p-5 text-sm text-slate-700">
        <h2 className="font-medium">How it works</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Signalling travels over secure WebSocket on the normal HTTPS port (443, path /rtc/ws); nothing new is exposed for it.</li>
          <li>Audio goes through the TURN relay on 3478 (UDP/TCP) and 5349 (TLS, only with a turn.&lt;domain&gt; certificate). The relay can reach only this server's RTP ports; it is not an open relay.</li>
          <li>The relay's own port range stays closed to the internet on purpose: clients talk to the relay only on the TURN ports.</li>
          <li>For TURN over TLS create the DNS record turn.&lt;your-domain&gt; (DNS only, no proxy) under Domains &amp; SSL.</li>
        </ul>
      </section>
    </div>
  );
}

function Item({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`break-all ${mono ? 'font-mono text-xs' : ''}`}>{value}</dd>
    </div>
  );
}

function SettingsForm({ settings, onSaved }: { settings: RtcSettings; onSaved: () => void }) {
  const { busy, error, run } = useAction();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [ttl, setTtl] = useState(String(settings.credentialTtlSeconds));
  const [force, setForce] = useState(settings.forceRelay);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setEnabled(settings.enabled);
    setTtl(String(settings.credentialTtlSeconds));
    setForce(settings.forceRelay);
  }, [settings]);
  const err = validateSettings(ttl);

  async function save(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    setSaved(false);
    if (err) return;
    await run(async () => {
      await api('PUT', '/rtc/settings', { enabled, credentialTtlSeconds: Number(ttl), forceRelay: force });
      setSaved(true);
      onSaved();
    });
  }

  return (
    <section className="card p-5" data-testid="rtc-settings">
      <h2 className="font-medium">Settings</h2>
      <p className="mt-1 text-sm text-slate-600">Applies to new sessions immediately; calls in progress are not affected.</p>
      <ErrorNote error={error} />
      {saved && (
        <p className="mb-3 text-sm text-emerald-700" data-testid="rtc-settings-saved">
          Settings saved.
        </p>
      )}
      <form onSubmit={save} noValidate>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          WebRTC calling enabled
        </label>
        <Field label="Credential lifetime (seconds)" hint="900 to 86400. A relayed call cannot outlive its credential, so keep it above your longest expected call (default 14400 = 4 hours).">
          <input className="input w-40" inputMode="numeric" value={ttl} onChange={(e) => setTtl(e.target.value)} />
          {touched && err && <span className="text-xs text-rose-700">{err}</span>}
        </Field>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          Force relay (clients may only use TURN; hides client addresses, adds latency)
        </label>
        <SubmitButton busy={busy} className="btn btn-primary">
          Save settings
        </SubmitButton>
      </form>
    </section>
  );
}

function ApplyForm({ status, onApplied }: { status: RtcStatusView; onApplied: () => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [enabled, setEnabled] = useState(status.turn.applied?.enabled ?? true);
  const [min, setMin] = useState(String(status.turn.applied?.relayMin ?? status.turn.relayRange?.min ?? 49152));
  const [max, setMax] = useState(String(status.turn.applied?.relayMax ?? status.turn.relayRange?.max ?? 49999));
  const [touched, setTouched] = useState(false);
  const [job, setJob] = useState<string | null>(null);
  const err = validateRelay(min, max);

  async function apply(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (err) return;
    if (!window.confirm(`${enabled ? 'Apply the TURN relay with ports' : 'Disable the TURN relay. Ports'} ${min}-${max}? The relay restarts and calls in progress over the relay may drop.`)) return;
    await run(async () => {
      const r = await withStepUp(() => api<{ jobId: string }>('POST', '/rtc/apply', { enabled, relayMin: Number(min), relayMax: Number(max) }));
      setJob(r.jobId);
      onApplied();
    });
  }

  return (
    <section className="card p-5" data-testid="rtc-apply">
      <h2 className="font-medium">Apply TURN settings</h2>
      <p className="mt-1 text-sm text-slate-600">Rewrites the relay configuration on this server through the restricted system agent, validates it and rolls back on failure.</p>
      <ErrorNote error={error} />
      {job && (
        <p className="mb-3 text-sm text-emerald-700" data-testid="rtc-apply-started">
          Job started. Follow it on the <a className="underline" href="#/jobs">Jobs page</a> (id <span className="font-mono text-xs">{job}</span>).
        </p>
      )}
      <form onSubmit={apply} noValidate>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          TURN relay enabled
        </label>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field label="Relay port range start" hint="1024 or higher. Not opened to the internet.">
            <input className="input" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} />
          </Field>
          <Field label="Relay port range end" hint="At least 100 ports; must not overlap 10000-20000 or the service ports.">
            <input className="input" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} />
          </Field>
        </div>
        {touched && err && <p className="mb-3 text-xs text-rose-700">{err}</p>}
        <SubmitButton busy={busy} className="btn btn-primary">
          Apply TURN settings
        </SubmitButton>
      </form>
    </section>
  );
}

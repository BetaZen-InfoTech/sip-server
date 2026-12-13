import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiFailure, type DnsCheckResult, type DnsStatus, type DomainHost, type DomainsOverview, type Job, type TlsState } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, CopyButton, ErrorNote, Field, PageHeader, Spinner, SubmitButton, formatTime } from '../ui';
import { JobLog } from './Jobs';
import { TLS_PORTS } from './domains/api';
import { DnsProvider } from './domains/DnsProvider';
import { TlsTestButton } from './domains/TlsTestButton';

const DNS_BADGE: Record<DnsStatus, { tone: 'green' | 'amber' | 'red' | 'gray' | 'blue'; label: string }> = {
  unknown: { tone: 'gray', label: 'Not checked' },
  ok: { tone: 'green', label: 'Points here' },
  missing: { tone: 'red', label: 'No record' },
  wrong_ip: { tone: 'red', label: 'Wrong IP' },
  proxied: { tone: 'red', label: 'Proxied (orange cloud)' },
  partial: { tone: 'amber', label: 'Propagating' },
  error: { tone: 'amber', label: 'Check failed' },
};

/** "Propagating" whose authoritative answers are already right is ready for a certificate: say so. */
function dnsBadge(status: DnsStatus, certReady: boolean | undefined) {
  if (status === 'partial' && certReady) return { tone: 'blue' as const, label: 'Propagating · certificate OK' };
  return DNS_BADGE[status];
}

function recordName(fqdn: string, base: string | null): string {
  return base && fqdn.endsWith(`.${base}`) ? fqdn.slice(0, -(base.length + 1)) : fqdn;
}

/** Same TTL the zone export and the DNS check advice use. */
const RECORD_TTL = 300;
const DOMAIN_SHAPE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4_SHAPE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/** Shown in full hostnames until a valid base domain is typed. */
const PLACEHOLDER_BASE = '<your-domain>';

/** One A record the owner has to create, built from what is typed in step 1 (saved or not). */
interface PlannedRecord {
  role: string;
  title: string;
  ports: string;
  fqdn: string;
  /** The saved host when it already has this hostname, so its DNS status applies. */
  saved: DomainHost | null;
}

/**
 * The hostname a role will get when step 1 is saved: a typed custom name, or the default label under the typed base
 * domain. A hostname that is still the default under the saved base domain follows a new base domain (as the API does).
 */
function plannedFqdn(h: DomainHost, typed: string, savedBase: string | null, base: string): string {
  const t = typed.trim().toLowerCase().replace(/\.$/, '');
  if (!t || (savedBase && t === `${h.prefix}.${savedBase}`)) return `${h.prefix}.${base}`;
  return t;
}

export function Domains() {
  return (
    <>
      <PageHeader
        title="Domains & SSL"
        description="Point your hostnames at this server (DNS only, no proxy), verify them from several resolvers, then get a trusted certificate."
      />
      <DomainSetup />
    </>
  );
}

/**
 * The whole domain workflow (domain + IP, records, DNS check, Let's Encrypt). Used on the Domains & SSL page and
 * inside the DNS & SSL integration guide, so the owner can finish setup from either place.
 */
export function DomainSetup({ onTlsChanged }: { onTlsChanged?: (tls: TlsState) => void } = {}) {
  const withStepUp = useStepUp();
  const [data, setData] = useState<DomainsOverview | null>(null);
  const [tls, setTls] = useState<TlsState | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [base, setBase] = useState('');
  const [ipOverride, setIpOverride] = useState('');
  const [hostEdits, setHostEdits] = useState<Record<string, { fqdn: string; enabled: boolean }>>({});
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<DnsCheckResult | null>(null);

  async function load() {
    try {
      const [d, t] = await Promise.all([api<DomainsOverview>('GET', '/domains'), api<TlsState>('GET', '/tls')]);
      setData(d);
      setTls(t);
      onTlsChanged?.(t);
      setBase(d.baseDomain ?? '');
      setIpOverride(d.publicIpv4.override ?? '');
      setHostEdits(Object.fromEntries(d.hosts.map((h) => [h.role, { fqdn: h.fqdn ?? '', enabled: h.enabled }])));
      setError(null);
    } catch (e) {
      setError(e);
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
      // A name that is still the default under the saved base domain is not sent, so it follows a new base domain.
      const followsBase = (role: string, fqdn: string) => {
        const h = data?.hosts.find((x) => x.role === role);
        return Boolean(h && data?.baseDomain && fqdn === `${h.prefix}.${data.baseDomain}`);
      };
      const hosts = editing
        ? Object.fromEntries(
            Object.entries(hostEdits).map(([role, h]) => {
              const fqdn = h.fqdn.trim().toLowerCase();
              return [role, { ...(fqdn && !followsBase(role, fqdn) ? { fqdn } : {}), enabled: h.enabled }];
            }),
          )
        : undefined;
      await withStepUp(() =>
        api('PUT', '/domains', { baseDomain: base.trim(), publicIpv4: ipOverride.trim() ? ipOverride.trim() : null, ...(hosts ? { hosts } : {}) }),
      );
      setEditing(false);
      setCheck(null);
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function verify() {
    setChecking(true);
    setError(null);
    try {
      setCheck(await api<DnsCheckResult>('POST', '/domains/verify'));
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setChecking(false);
    }
  }

  // The record list is always shown and follows the form as it is typed. Name (sip-admin, ...) and Content (the IP)
  // do not depend on the domain, so the owner sees what to create even before a domain is entered.
  const typedBase = base.trim().toLowerCase().replace(/\.$/, '');
  const baseOk = DOMAIN_SHAPE.test(typedBase);
  const shownBase = baseOk ? typedBase : PLACEHOLDER_BASE;
  const typedIp = ipOverride.trim();
  const ip = (IPV4_SHAPE.test(typedIp) ? typedIp : null) ?? data?.publicIpv4.detected[0] ?? data?.publicIpv4.effective ?? '<server IP>';
  const records: PlannedRecord[] = data
    ? data.hosts
        .filter((h) => hostEdits[h.role]?.enabled ?? h.enabled)
        .map((h) => {
          const fqdn = plannedFqdn(h, hostEdits[h.role]?.fqdn ?? '', data.baseDomain, shownBase);
          return { role: h.role, title: h.title, ports: h.ports, fqdn, saved: baseOk && h.enabled && h.fqdn === fqdn ? h : null };
        })
    : [];
  const savedKey = (data?.hosts ?? [])
    .filter((h) => h.enabled && h.fqdn)
    .map((h) => `${h.role}=${h.fqdn}`)
    .join(',');
  /** Fetches the zone file so a failure (expired session, no domain yet) shows here, not as a downloaded error page. */
  async function downloadZone(format: string, filename: string) {
    setError(null);
    try {
      const res = await fetch(`/admin/v1/domains/zone?format=${format}`, { credentials: 'same-origin' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
        throw new ApiFailure(res.status, body.error?.code ?? 'download_failed', body.error?.message ?? 'The file could not be downloaded');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof ApiFailure ? e : new ApiFailure(0, 'network_error', 'The file could not be downloaded'));
    }
  }
  const unsaved =
    !!data &&
    (typedBase !== (data.baseDomain ?? '') ||
      (typedIp || null) !== data.publicIpv4.override ||
      records.map((r) => `${r.role}=${r.fqdn}`).join(',') !== savedKey);

  return (
    <>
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
          {/* ------------------------------------------------------------- step 1 */}
          <section className="card p-5">
            <h2 className="font-medium">1. Domain and server address</h2>
            <form onSubmit={save} className="mt-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Base domain" hint="Hostnames are created under it, e.g. sip-admin.<domain>. Your website and email records are not touched.">
                  <input className="input" value={base} onChange={(e) => setBase(e.target.value)} placeholder="your-domain.com" required />
                </Field>
                <Field
                  label="Public IPv4 override (optional)"
                  hint={
                    data.publicIpv4.detected.length
                      ? `Detected on this server: ${data.publicIpv4.detected.join(', ')}. Leave empty to use it.`
                      : 'No public IPv4 detected automatically: enter the server\'s public address.'
                  }
                >
                  <input className="input font-mono" value={ipOverride} onChange={(e) => setIpOverride(e.target.value)} placeholder={data.publicIpv4.detected[0] ?? '203.0.114.10'} />
                </Field>
              </div>
              {editing && (
                <div className="mb-4 overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-slate-500">
                      <tr>
                        <th className="py-1 pr-3">Use</th>
                        <th className="py-1 pr-3">Role</th>
                        <th className="py-1">Hostname (empty = default under the base domain)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.hosts.map((h) => (
                        <tr key={h.role}>
                          <td className="py-1 pr-3">
                            <input
                              type="checkbox"
                              aria-label={`Use ${h.title}`}
                              checked={hostEdits[h.role]?.enabled ?? false}
                              onChange={(e) => setHostEdits({ ...hostEdits, [h.role]: { ...hostEdits[h.role]!, enabled: e.target.checked } })}
                            />
                          </td>
                          <td className="py-1 pr-3">{h.title}</td>
                          <td className="py-1">
                            <input
                              className="input font-mono"
                              aria-label={`Hostname for ${h.title}`}
                              value={hostEdits[h.role]?.fqdn ?? ''}
                              onChange={(e) => setHostEdits({ ...hostEdits, [h.role]: { ...hostEdits[h.role]!, fqdn: e.target.value } })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <SubmitButton busy={saving} className="btn btn-primary">
                  Save
                </SubmitButton>
                <button type="button" className="btn btn-secondary" onClick={() => setEditing(!editing)}>
                  {editing ? 'Hide hostname editor' : 'Customise hostnames'}
                </button>
              </div>
            </form>
          </section>

          {/* ------------------------------------------------------------- step 2 */}
          <section className="card p-5" data-testid="dns-records">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-medium">2. Create these DNS records at your DNS provider</h2>
                <p className="mt-1 text-sm text-slate-600">
                  One record per row, exactly as shown. On Cloudflare every one must be <strong>DNS only (grey cloud)</strong>. Do not create AAAA
                  records, and leave your website and email (MX) records unchanged.
                </p>
              </div>
              {!unsaved && (
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['bind', 'BIND zone', 'betazen-dns.zone'],
                      ['csv', 'CSV', 'betazen-dns.csv'],
                      ['json', 'JSON', 'betazen-dns.json'],
                    ] as const
                  ).map(([format, label, filename]) => (
                    <button key={format} type="button" className="btn btn-secondary" onClick={() => void downloadZone(format, filename)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {unsaved && (
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="dns-records-unsaved">
                {!records.length
                  ? 'Tick at least one role in step 1 (Customise hostnames) to see the records.'
                  : baseOk
                    ? 'Preview of what you typed above: click Save in step 1 first, then create these records.'
                    : 'Type and Save your domain in step 1 (for example betazeninfotech.com). Name, Content, TTL and Proxy status below are already what you enter at your DNS provider.'}
              </p>
            )}
            {records.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3">Name</th>
                      <th className="py-2 pr-3">Content (IPv4 address)</th>
                      <th className="py-2 pr-3">TTL</th>
                      <th className="py-2 pr-3">Proxy status</th>
                      <th className="py-2 pr-3">Used for</th>
                      <th className="py-2">DNS status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {records.map((r) => (
                      <HostRow key={r.role} r={r} base={shownBase} ip={ip} unsaved={unsaved} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <ProviderHelp />
          </section>

          {/* ------------------------------------------------------------- optional: DNS provider */}
          {data.baseDomain && (
            <section className="card p-5" data-testid="dns-provider-section">
              <h2 className="font-medium">Optional: let this panel create the records (DNS provider)</h2>
              <div className="mt-3">
                <DnsProvider onApplied={() => void load()} />
              </div>
            </section>
          )}

          {/* ------------------------------------------------------------- step 3 */}
          {data.baseDomain && (
            <section className="card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-medium">3. Verify DNS</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Each hostname is resolved through Cloudflare, Google, Quad9 and OpenDNS and directly at your domain's own name servers.
                    {data.lastCheckedAt && ` Last check: ${formatTime(data.lastCheckedAt)}.`}
                  </p>
                </div>
                <button className="btn btn-primary" onClick={() => void verify()} disabled={checking}>
                  {checking && <Spinner />}Check DNS now
                </button>
              </div>
              {check && <CheckDetail check={check} />}
            </section>
          )}

          {/* ------------------------------------------------------------- step 4 */}
          {data.baseDomain && tls && <TlsSection data={data} tls={tls} onChanged={() => void load()} />}
        </div>
      )}
    </>
  );
}

function HostRow({ r, base, ip, unsaved }: { r: PlannedRecord; base: string; ip: string; unsaved: boolean }) {
  const h = unsaved ? null : r.saved;
  const b = h ? dnsBadge(h.dnsStatus, h.certReady) : { tone: 'gray' as const, label: 'Save first' };
  const name = recordName(r.fqdn, base);
  return (
    <tr className="align-top" data-testid={`host-${r.role}`}>
      <td className="py-2 pr-3 font-mono">A</td>
      <td className="py-2 pr-3">
        <div className="flex items-center gap-2">
          <span className="font-mono">{name}</span>
          <CopyButton text={name} />
        </div>
        <div className="text-xs text-slate-500">{r.fqdn}</div>
      </td>
      <td className="py-2 pr-3">
        <div className="flex items-center gap-2">
          <span className="font-mono">{ip}</span>
          <CopyButton text={ip} />
        </div>
      </td>
      <td className="py-2 pr-3">
        <div className="font-mono">{RECORD_TTL}</div>
        <div className="text-xs text-slate-500">Cloudflare: Auto</div>
      </td>
      <td className="py-2 pr-3">
        <Badge tone="gray">DNS only</Badge>
        <div className="mt-1 text-xs text-slate-500">grey cloud, not proxied</div>
      </td>
      <td className="py-2 pr-3">
        <div>{r.title}</div>
        <div className="text-xs text-slate-500">{r.ports}</div>
      </td>
      <td className="py-2">
        <Badge tone={b.tone}>{b.label}</Badge>
        {h?.problems.map((p) => (
          <p key={p} className="mt-1 max-w-sm text-xs text-rose-700">
            {p}
          </p>
        ))}
        {h?.warnings.map((w) => (
          <p key={w} className="mt-1 max-w-sm text-xs text-amber-800">
            {w}
          </p>
        ))}
        {h && r.saved && <TlsTestButton host={r.fqdn} port={TLS_PORTS[r.role]} />}
      </td>
    </tr>
  );
}

function CheckDetail({ check }: { check: DnsCheckResult }) {
  return (
    <div className="mt-4 space-y-2">
      {check.results.map((r) => (
        <details key={r.role} className="rounded-lg border border-slate-200 p-3">
          <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm">
            <span className="font-mono">{r.fqdn}</span>
            <Badge tone={dnsBadge(r.status, r.certReady).tone}>{dnsBadge(r.status, r.certReady).label}</Badge>
          </summary>
          <div className="overflow-x-auto">
          <table className="mt-2 w-full text-xs">
            <thead className="text-left text-slate-500">
              <tr>
                <th className="py-1 pr-3">Resolver</th>
                <th className="py-1 pr-3">A</th>
                <th className="py-1">AAAA</th>
              </tr>
            </thead>
            <tbody>
              {r.answers.map((a) => (
                <tr key={a.resolver}>
                  <td className="py-1 pr-3">{a.resolver}</td>
                  <td className="py-1 pr-3 font-mono">{a.error ? `(${a.error})` : a.a.join(', ') || '—'}</td>
                  <td className="py-1 font-mono">{a.aaaa.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </details>
      ))}
    </div>
  );
}

function ProviderHelp() {
  return (
    <div className="mt-4 space-y-2 text-sm">
      <details className="rounded-lg border border-slate-200 p-3">
        <summary className="cursor-pointer font-medium">Cloudflare</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-slate-700">
          <li>Dashboard → your domain → DNS → Records → Add record.</li>
          <li>Type A, Name as shown above (e.g. sip-admin), IPv4 address = this server, TTL Auto or 5 min.</li>
          <li>
            Click the orange cloud so it turns <strong>grey (DNS only)</strong>. A proxied record returns Cloudflare's addresses and breaks SIP, media and this
            server's certificate.
          </li>
          <li>Repeat for each hostname. Leave existing website and MX records unchanged.</li>
        </ol>
      </details>
      <details className="rounded-lg border border-slate-200 p-3">
        <summary className="cursor-pointer font-medium">GoDaddy, Namecheap, Hostinger and others</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
          <li>GoDaddy: My Products → Domain → DNS → Add New Record → A, Host = name, Points to = IP, TTL = 600 s or less.</li>
          <li>Namecheap: Domain List → Manage → Advanced DNS → Add New Record → A Record, Host = name, Value = IP.</li>
          <li>Hostinger: Domains → DNS / Nameservers → Manage DNS records → Type A, Name = name, Points to = IP.</li>
          <li>Any provider: create one A record per hostname; the name is the part before your domain. Some panels want the full name instead.</li>
          <li>If your domain uses another provider's name servers (check the "authoritative" rows of the DNS check), create the records there.</li>
        </ul>
      </details>
    </div>
  );
}

function TlsSection({ data, tls, onChanged }: { data: DomainsOverview; tls: TlsState; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const admin = data.hosts.find((h) => h.role === 'sip-admin');
  const api_ = data.hosts.find((h) => h.role === 'sip-api');
  const [staging, setStaging] = useState(!tls.activeDomains);
  const [email, setEmail] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const [skippedApi, setSkippedApi] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const ready = !!admin?.certReady;
  const apiReady = !!(api_?.enabled && api_.certReady);

  async function activate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await withStepUp(() => api<{ job: Job; skippedApiHost: string | null }>('POST', '/tls/activate', { staging, email: email.trim() || null }));
      setJobId(r.job.id);
      setSkippedApi(r.skippedApiHost);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function deactivate() {
    if (!window.confirm('Stop serving the hostnames? The admin and API hostnames go offline; the panel stays reachable on the server IP address.')) return;
    setError(null);
    try {
      const r = await withStepUp(() => api<{ job: Job }>('POST', '/tls/deactivate'));
      setJobId(r.job.id);
    } catch (err) {
      setError(err);
    }
  }

  /** Forces a re-issue of the certificate that is served now, even when it is not due (certbot --force-renewal). */
  async function renewNow() {
    const staging = tls.activeDomains?.staging === true;
    const msg = staging
      ? 'Renew the staging certificate now? Nothing is trusted by browsers yet, and Let\'s Encrypt staging limits are generous.'
      : 'Renew the trusted certificate now, although it is not due? Let\'s Encrypt allows only 5 identical certificates per week; certificates already renew automatically about 30 days before they expire. Use this after a DNS or hostname problem, not routinely.';
    if (!window.confirm(msg)) return;
    setError(null);
    try {
      const r = await withStepUp(() => api<{ job: Job }>('POST', '/domains/tls/renew', { confirm: true, email: email.trim() || null }));
      setJobId(r.job.id);
    } catch (err) {
      setError(err);
    }
  }

  /** Read-only: lists the certificates on the server through the privileged agent. */
  async function inspect() {
    setError(null);
    try {
      const r = await api<{ job: Job }>('POST', '/tls/inspect');
      setJobId(r.job.id);
    } catch (err) {
      setError(err);
    }
  }

  const finished = (j: Job) => {
    if (j.status === 'succeeded' && j.op !== 'tls.status') onChanged();
  };

  return (
    <section className="card p-5">
      <h2 className="font-medium">4. Trusted certificate (Let's Encrypt)</h2>
      <ErrorNote error={error} />
      <div className="mt-2 grid grid-cols-1 gap-4 text-sm md:grid-cols-2">
        <div className="rounded-lg bg-slate-50 p-3">
          <div className="text-xs font-medium uppercase text-slate-500">Server IP certificate</div>
          <div className="mt-1">
            {tls.ipCertificate.present
              ? `${tls.ipCertificate.selfSigned ? 'Self-signed' : 'CA-issued'}, ${tls.ipCertificate.daysLeft} days left`
              : 'not present on this host'}
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 p-3">
          <div className="text-xs font-medium uppercase text-slate-500">Hostnames served with a certificate</div>
          {tls.activeDomains ? (
            <div className="mt-1">
              <a className="font-mono text-sky-700 underline" href={`https://${tls.activeDomains.adminHost}/`}>
                {tls.activeDomains.adminHost}
              </a>
              {tls.activeDomains.apiHost && <span className="font-mono">, {tls.activeDomains.apiHost}</span>}{' '}
              <Badge tone={tls.activeDomains.staging ? 'amber' : 'green'}>{tls.activeDomains.staging ? 'staging (not trusted)' : 'trusted'}</Badge>
              <div className="text-xs text-slate-500">since {formatTime(tls.activeDomains.activatedAt)}; renews automatically</div>
            </div>
          ) : (
            <div className="mt-1">none yet</div>
          )}
        </div>
      </div>

      {!ready ? (
        <p className="mt-4 text-sm text-amber-800">
          {admin?.fqdn ?? 'The admin hostname'} must point to this server before a certificate can be issued: "Points here", or "Propagating" once your domain's own name servers already answer with this server. Run the DNS check above.
        </p>
      ) : (
        <form onSubmit={activate} className="mt-4">
          <p className="mb-3 text-sm text-slate-600">
            Requests a certificate for <span className="font-mono">{admin!.fqdn}</span>
            {apiReady && (
              <>
                {' '}
                and <span className="font-mono">{api_.fqdn}</span>
              </>
            )}{' '}
            over port 80 (HTTP-01), then serves the admin panel{apiReady ? ' and the application API' : ''} on it. The panel stays
            reachable on the server IP.
          </p>
          <label className="mb-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={staging} onChange={(e) => setStaging(e.target.checked)} />
            Test run with the Let's Encrypt staging service (certificate is not trusted by browsers; no rate-limit risk)
          </label>
          <Field label="Email for expiry notices (optional)">
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" />
          </Field>
          <SubmitButton busy={busy} className="btn btn-primary">
            {staging ? 'Run staging test' : 'Issue trusted certificate'}
          </SubmitButton>
        </form>
      )}
      {/* Outside the form: stopping and inspecting must work even when DNS no longer verifies. */}
      <div className="mt-3 flex flex-wrap gap-2">
        {tls.activeDomains && (
          <button type="button" className="btn btn-secondary" onClick={() => void renewNow()}>
            Renew now
          </button>
        )}
        {tls.activeDomains && (
          <button type="button" className="btn btn-secondary" onClick={() => void deactivate()}>
            Stop serving hostnames
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={() => void inspect()}>
          Check certificates on the server
        </button>
      </div>
      {skippedApi && <p className="mt-3 text-sm text-amber-800">{skippedApi} was left out: its DNS is not verified yet.</p>}
      {jobId && <JobLog id={jobId} onFinished={finished} />}
    </section>
  );
}

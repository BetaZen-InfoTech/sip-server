import { useEffect, useState, type FormEvent } from 'react';
import { api, type ApplicationDetail, type Credential } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, SubmitButton, formatTime } from '../../ui';
import { useAction } from './hooks';

const MAX_CIDRS = 50;
const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;
const V6 = /^[0-9a-fA-F:.]{2,45}(?:\/(\d{1,3}))?$/;

/** Client-side check that mirrors the server (which stays the authority and normalises the value). */
export function validateCidrLine(line: string): string | null {
  const v4 = V4.exec(line);
  if (v4) {
    if ([v4[1], v4[2], v4[3], v4[4]].some((o) => Number(o) > 255)) return 'an IPv4 octet is above 255';
    if (v4[5] !== undefined && (Number(v4[5]) < 1 || Number(v4[5]) > 32)) return 'the IPv4 prefix length is 1 to 32';
    return null;
  }
  if (line.includes(':') && V6.test(line)) {
    const p = line.split('/')[1];
    if (p !== undefined && (Number(p) < 1 || Number(p) > 128)) return 'the IPv6 prefix length is 1 to 128';
    if ((line.split('/')[0]!.match(/::/g) ?? []).length > 1) return 'an IPv6 address can contain :: only once';
    return null;
  }
  return 'not an IPv4/IPv6 address or CIDR';
}

export function validateCidrText(text: string): { lines: string[]; errors: string[] } {
  const lines = text.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  const errors: string[] = [];
  if (lines.length > MAX_CIDRS) errors.push(`At most ${MAX_CIDRS} networks.`);
  for (const l of lines) {
    const e = validateCidrLine(l);
    if (e) errors.push(`${l}: ${e}`);
  }
  return { lines, errors };
}

const TTL_OPTIONS = [
  { value: 300, label: '5 minutes' },
  { value: 900, label: '15 minutes' },
  { value: 1800, label: '30 minutes' },
  { value: 3600, label: '1 hour (default)' },
  { value: 14400, label: '4 hours' },
  { value: 43200, label: '12 hours' },
  { value: 86400, label: '24 hours' },
];

const OVERLAPS = [
  { value: 0, label: 'Revoke the old credential now' },
  { value: 1, label: 'After 1 hour' },
  { value: 24, label: 'After 24 hours' },
  { value: 72, label: 'After 3 days' },
  { value: 168, label: 'After 7 days' },
];

interface RotateResult {
  clientId: string;
  clientSecret: string;
  notice: string;
}

/** Per-application security: allowed networks, access-token lifetime and credential rotation (design D13). */
export function SecurityTab({ app, onChanged, onSecret }: { app: ApplicationDetail; onChanged: () => void; onSecret: (s: { items: { label: string; value: string }[]; notice: string }) => void }) {
  const withStepUp = useStepUp();
  const nets = useAction();
  const rot = useAction();
  const [text, setText] = useState((app.allowedCidrs ?? []).join('\n'));
  const [ttl, setTtl] = useState(app.tokenTtlSeconds ?? 3600);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [rotating, setRotating] = useState<Credential | null>(null);
  const [overlap, setOverlap] = useState(24);

  useEffect(() => {
    setText((app.allowedCidrs ?? []).join('\n'));
    setTtl(app.tokenTtlSeconds ?? 3600);
  }, [app.allowedCidrs, app.tokenTtlSeconds]);

  const parsed = validateCidrText(text);
  const active = app.credentials.filter((c) => !c.revokedAt);

  async function save(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (parsed.errors.length) return;
    await nets.run(async () => {
      await withStepUp(() => api('PATCH', `/applications/${app.id}/security`, { allowedCidrs: parsed.lines, tokenTtlSeconds: ttl }));
      setSaved(true);
      onChanged();
    });
  }

  async function rotate() {
    const c = rotating;
    if (!c) return;
    await rot.run(async () => {
      const r = await withStepUp(() => api<RotateResult>('POST', `/applications/${app.id}/credentials/${c.id}/rotate`, { overlapHours: overlap }));
      onSecret({ notice: r.notice, items: [{ label: 'client_id', value: r.clientId }, { label: 'client_secret', value: r.clientSecret }] });
      setRotating(null);
      onChanged();
    });
  }

  return (
    <div className="space-y-6" data-testid="app-security">
      <section className="card p-5">
        <h3 className="font-medium">Allowed networks and token lifetime</h3>
        <p className="mt-1 text-sm text-slate-600">
          When networks are listed, this application can request tokens and call the API only from those addresses (REST, event stream and WebSocket tickets). Other addresses get 403 <code>ip_not_allowed</code> and the
          refusal is written to the audit log. An empty list means no restriction. Your own access to this panel is never affected. Use the address your integration server sees as its public address
          (behind NAT or a load balancer, the outgoing address).
        </p>
        <ErrorNote error={nets.error} />
        {saved && (
          <p className="mb-3 mt-2 text-sm text-emerald-700" data-testid="security-saved">
            Security settings saved.
          </p>
        )}
        <form onSubmit={save} noValidate className="mt-3">
          <Field label="Allowed networks (one per line, IPv4 or IPv6, CIDR or single address)" hint={`${parsed.lines.length} of ${MAX_CIDRS}. Examples: 203.0.113.0/24, 198.51.100.7, 2001:db8::/32. A /0 network is refused; leave the list empty instead.`}>
            <textarea
              className="input h-32 font-mono text-sm"
              value={text}
              onChange={(e) => {
                setSaved(false);
                setText(e.target.value);
              }}
              placeholder="No restriction"
              aria-label="Allowed networks"
              spellCheck={false}
            />
            {touched && parsed.errors.length > 0 && (
              <ul className="mt-1 text-xs text-rose-700" data-testid="cidr-errors">
                {parsed.errors.map((er) => (
                  <li key={er}>{er}</li>
                ))}
              </ul>
            )}
          </Field>
          <Field label="Access token lifetime" hint="Applies to tokens issued from now on; tokens already issued keep their expiry.">
            <select
              className="input max-w-xs"
              value={ttl}
              onChange={(e) => {
                setSaved(false);
                setTtl(Number(e.target.value));
              }}
              aria-label="Access token lifetime"
            >
              {TTL_OPTIONS.some((o) => o.value === ttl) ? null : <option value={ttl}>{ttl} seconds</option>}
              {TTL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          {parsed.lines.length > 0 && (app.allowedCidrs ?? []).join(',') !== parsed.lines.join(',') && (
            <p className="mb-3 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
              Saving restricts this application to the listed networks. An integration calling from another address will be refused until you add its address.
            </p>
          )}
          <SubmitButton busy={nets.busy}>Save security settings</SubmitButton>
        </form>
      </section>

      <section className="card p-5">
        <h3 className="font-medium">Rotate a credential</h3>
        <p className="mt-1 text-sm text-slate-600">
          Rotation creates a new credential and schedules the old one for automatic revocation, so the integration can switch without downtime. The schedule is stored with the credential and survives restarts. The new secret
          is shown once.
        </p>
        <ErrorNote error={rot.error} />
        {active.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No active credential. Create one on the Overview tab.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-3 w-full text-sm">
              <tbody className="divide-y divide-slate-100">
                {active.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-3 font-mono text-xs">{c.clientId}</td>
                    <td className="py-2 pr-3">{c.label ?? ''}</td>
                    <td className="py-2 pr-3 text-xs text-slate-500">
                      {c.revokesAt ? <Badge tone="amber">revokes {formatTime(c.revokesAt)}</Badge> : c.lastUsedAt ? `used ${formatTime(c.lastUsedAt)}` : 'never used'}
                    </td>
                    <td className="py-2 text-right">
                      <button className="btn btn-secondary px-2 py-1 text-xs" disabled={rot.busy} onClick={() => setRotating(c)}>
                        Rotate
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {rotating && (
          <div className="mt-4 rounded-lg border border-slate-300 p-4" role="dialog" aria-label="Rotate credential" data-testid="rotate-dialog">
            <p className="text-sm">
              Rotate <code className="font-mono text-xs">{rotating.clientId}</code>? A new credential is created now.
            </p>
            <Field label="Old credential">
              <select className="input max-w-sm" value={overlap} onChange={(e) => setOverlap(Number(e.target.value))} aria-label="Overlap">
                {OVERLAPS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex gap-2">
              <button className="btn btn-primary" disabled={rot.busy} onClick={() => void rotate()}>
                Rotate credential
              </button>
              <button className="btn btn-secondary" disabled={rot.busy} onClick={() => setRotating(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

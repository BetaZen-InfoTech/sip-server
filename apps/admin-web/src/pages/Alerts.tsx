import { useState, type FormEvent } from 'react';
import { api, type AlertEventView, type AlertRuleView, type AlertSettingsView, type SmtpView } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, ErrorNote, Field, PageHeader, Spinner, SubmitButton, TableWrap, Tabs, EmptyState, Loading } from '../ui';
import { Blocked, Gate, HHMM_RE, Info, LoadMore, Section, StatusBadge, fmtNum, fmtTime, useAction, useLoad, usePaged } from './ops-common';

type Tab = 'active' | 'history' | 'rules' | 'notifications';

function SeverityBadge({ s }: { s: AlertEventView['severity'] }) {
  return <Badge tone={s === 'critical' ? 'red' : 'amber'}>{s}</Badge>;
}

function Events({ state }: { state: 'firing' | 'resolved' }) {
  const q = usePaged<AlertEventView>('/alerts/events', { state, limit: 50 }, 15_000);
  const ack = useAction();
  const [open, setOpen] = useState<string | null>(null);
  async function doAck(id: string) {
    await ack.run(() => api('POST', `/alerts/events/${id}/ack`, {}));
    void q.reload();
  }
  return (
    <div data-testid={`alerts-${state}`}>
      <ErrorNote error={ack.error} />
      {q.items === null ? (
        q.error ? <Gate state={{ ...q, data: null }}>{() => null}</Gate> : <Loading />
      ) : q.items.length === 0 ? (
        <EmptyState testId={`alerts-${state}-empty`}>{state === 'firing' ? 'No alert is firing. Rules are evaluated every minute against the monitoring samples.' : 'No resolved alerts in the last 180 days.'}</EmptyState>
      ) : (
        <div className="space-y-3">
          {q.items.map((e) => (
            <div key={e.id} className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge s={e.severity} />
                    <span className="font-medium">{e.title}</span>
                    {Object.entries(e.labels).map(([k, v]) => (
                      <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs">{k}={v}</span>
                    ))}
                  </div>
                  <p className="mt-1 break-words text-sm text-slate-700">{e.summary}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Started {fmtTime(e.startedAt)} · last seen {fmtTime(e.lastSeenAt)}
                    {e.resolvedAt && ` · resolved ${fmtTime(e.resolvedAt)}`} · value {fmtNum(e.value, 3)} · threshold {fmtNum(e.threshold, 3)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={e.notifyState} />
                  {e.state === 'firing' && (e.ackedAt ? <Badge tone="gray">acknowledged</Badge> : <button type="button" className="btn btn-secondary" disabled={ack.busy} onClick={() => void doAck(e.id)}>Acknowledge</button>)}
                  <button type="button" className="btn btn-secondary" aria-expanded={open === e.id} onClick={() => setOpen(open === e.id ? null : e.id)}>Notifications ({e.notifications.length})</button>
                </div>
              </div>
              {open === e.id && (
                <div className="mt-3 border-t border-slate-100 pt-3">
                  {e.notifications.length === 0 ? (
                    <p className="text-sm text-slate-600">No notification has been attempted ({e.notifyState.replace(/_/g, ' ')}).</p>
                  ) : (
                    <ul className="space-y-1 text-sm">
                      {e.notifications.map((n, i) => (
                        <li key={i}>
                          {fmtTime(n.at)} · {n.kind} · <StatusBadge status={n.result} /> {n.error && <span className="text-rose-700">{n.error}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
    </div>
  );
}

function RuleEditor({ rule, onDone }: { rule: AlertRuleView; onDone: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [enabled, setEnabled] = useState(rule.enabled);
  const [notify, setNotify] = useState(rule.notify);
  const [warn, setWarn] = useState(rule.warn === null ? '' : String(rule.warn));
  const [crit, setCrit] = useState(rule.crit === null ? '' : String(rule.crit));
  const [forS, setForS] = useState(String(rule.forS));
  const [repeatS, setRepeatS] = useState(String(rule.repeatS));
  const [local, setLocal] = useState<string | null>(null);
  const num = (s: string): number | null | undefined => (s.trim() === '' ? null : Number.isFinite(Number(s)) ? Number(s) : undefined);
  async function save(e: FormEvent) {
    e.preventDefault();
    const w = num(warn);
    const c = num(crit);
    const f = Number(forS);
    const r = Number(repeatS);
    if (w === undefined || c === undefined) return setLocal('Thresholds must be numbers (or empty to disable that level).');
    if (!Number.isInteger(f) || f < 0 || f > 86400) return setLocal('"Hold before firing" must be 0 to 86400 seconds.');
    if (!Number.isInteger(r) || r < 300 || r > 604800) return setLocal('"Repeat every" must be 300 to 604800 seconds.');
    setLocal(null);
    const ok = await a.run(() => withStepUp(() => api('PATCH', `/alerts/rules/${rule.id}`, { enabled, notify, warn: w, crit: c, forS: f, repeatS: r })));
    if (ok !== undefined) onDone();
  }
  return (
    <form onSubmit={save} className="my-2 rounded-lg border border-slate-300 bg-slate-50 p-4" aria-label={`Edit rule ${rule.title}`}>
      <p className="mb-3 text-sm text-slate-600">{rule.description} Condition: value {rule.comparator} threshold, unit {rule.unit}. Leave a threshold empty to disable that level.</p>
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label="Warning threshold"><input className="input" inputMode="decimal" value={warn} onChange={(e) => setWarn(e.target.value)} /></Field>
        <Field label="Critical threshold"><input className="input" inputMode="decimal" value={crit} onChange={(e) => setCrit(e.target.value)} /></Field>
        <Field label="Hold before firing (seconds)"><input className="input" inputMode="numeric" value={forS} onChange={(e) => setForS(e.target.value)} /></Field>
        <Field label="Repeat email every (seconds)"><input className="input" inputMode="numeric" value={repeatS} onChange={(e) => setRepeatS(e.target.value)} /></Field>
      </div>
      <label className="mr-6 inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Rule enabled</label>
      <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send email</label>
      {local && <p role="alert" className="mt-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="mt-3 flex gap-2">
        <SubmitButton busy={a.busy} className="btn btn-primary">Save rule</SubmitButton>
        <button type="button" className="btn btn-secondary" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function Rules() {
  const q = useLoad<{ rules: AlertRuleView[] }>('/alerts/rules');
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <Gate state={q}>
      {({ rules }) => (
        <div data-testid="alerts-rules">
          <p className="mb-3 text-sm text-slate-600">Rules are built in; only thresholds and timing can be changed. A series that cannot be measured never fires or resolves an alert.</p>
          <TableWrap>
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Rule</th><th className="pr-3">Condition</th><th className="pr-3">Warning</th><th className="pr-3">Critical</th><th className="pr-3">Hold</th><th className="pr-3">State</th><th /></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rules.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="py-2 pr-3"><div className="font-medium">{r.title}</div><div className="font-mono text-xs text-slate-500">{r.id}</div></td>
                    <td className="pr-3 whitespace-nowrap">{r.comparator} ({r.unit})</td>
                    <td className="pr-3">{fmtNum(r.warn, 4)}</td>
                    <td className="pr-3">{fmtNum(r.crit, 4)}</td>
                    <td className="pr-3 whitespace-nowrap">{r.forS}s / repeat {r.repeatS}s</td>
                    <td className="pr-3">{r.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>} {!r.notify && <Badge tone="gray">no email</Badge>}</td>
                    <td><button type="button" className="btn btn-secondary px-2 py-1 text-xs" aria-label={`Edit ${r.title}`} onClick={() => setEdit(edit === r.id ? null : r.id)}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {edit && rules.find((r) => r.id === edit) && <RuleEditor key={edit} rule={rules.find((r) => r.id === edit)!} onDone={() => { setEdit(null); void q.reload(); }} />}
        </div>
      )}
    </Gate>
  );
}

function timezones(): string[] {
  try {
    const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (f) return f('timeZone');
  } catch {
    /* fall through */
  }
  return ['UTC', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'America/New_York'];
}

function SettingsForm({ s, onSaved }: { s: AlertSettingsView; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [emailTo, setEmailTo] = useState(s.emailTo ?? '');
  const [qEnabled, setQEnabled] = useState(s.quietHours.enabled);
  const [start, setStart] = useState(s.quietHours.start);
  const [end, setEnd] = useState(s.quietHours.end);
  const [tz, setTz] = useState(s.quietHours.tz);
  const [bypass, setBypass] = useState(s.criticalBypassQuiet);
  const [max, setMax] = useState(String(s.maxEmailsPerHour));
  const [local, setLocal] = useState<string | null>(null);
  const zones = timezones();
  async function save(e: FormEvent) {
    e.preventDefault();
    const m = Number(max);
    if (!HHMM_RE.test(start) || !HHMM_RE.test(end)) return setLocal('Quiet hours need the form HH:MM (24 hour).');
    if (!Number.isInteger(m) || m < 1 || m > 100) return setLocal('Maximum emails per hour must be 1 to 100.');
    if (emailTo.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo.trim())) return setLocal('Enter a valid email address or leave it empty to use the owner email.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('PUT', '/alerts/settings', { emailTo: emailTo.trim() || null, quietHours: { enabled: qEnabled, start, end, tz }, criticalBypassQuiet: bypass, maxEmailsPerHour: m })), 'Saved.');
    if (r !== undefined) onSaved();
  }
  return (
    <form onSubmit={save} aria-label="Alert notification settings" data-testid="alert-settings">
      <Field label="Send alert emails to" hint={`Empty = the owner email${s.effectiveEmailTo ? ` (${s.effectiveEmailTo})` : ''}.`}>
        <input className="input" type="email" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} autoComplete="off" />
      </Field>
      <label className="mb-3 inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={qEnabled} onChange={(e) => setQEnabled(e.target.checked)} /> Defer warning emails during quiet hours</label>
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
        <Field label="Quiet from (HH:MM)"><input className="input font-mono" value={start} onChange={(e) => setStart(e.target.value)} disabled={!qEnabled} /></Field>
        <Field label="Quiet until (HH:MM)"><input className="input font-mono" value={end} onChange={(e) => setEnd(e.target.value)} disabled={!qEnabled} /></Field>
        <Field label="Time zone">
          <select className="input" value={tz} onChange={(e) => setTz(e.target.value)} disabled={!qEnabled}>
            {(zones.includes(tz) ? zones : [tz, ...zones]).map((z) => <option key={z}>{z}</option>)}
          </select>
        </Field>
      </div>
      <label className="mb-3 inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={bypass} onChange={(e) => setBypass(e.target.checked)} /> Critical alerts ignore quiet hours</label>
      <Field label="Maximum emails per hour" hint="Excess alerts are collected into the next digest."><input className="input max-w-32" inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <div className="flex items-center gap-3">
        <SubmitButton busy={a.busy} className="btn btn-primary">Save notification settings</SubmitButton>
        {a.done && <span className="text-sm text-emerald-700">{a.done}</span>}
      </div>
    </form>
  );
}

function SmtpCard({ v, onChanged }: { v: SmtpView; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const t = useAction();
  const [host, setHost] = useState(v.host ?? '');
  const [port, setPort] = useState(String(v.port ?? 587));
  const [security, setSecurity] = useState<'starttls' | 'tls'>(v.security ?? 'starttls');
  const [username, setUsername] = useState(v.username ?? '');
  const [password, setPassword] = useState('');
  const [from, setFrom] = useState(v.from ?? '');
  const [allowPrivate, setAllowPrivate] = useState(v.allowPrivate);
  const [to, setTo] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const p = Number(port);
    if (!host.trim()) return setLocal('Enter the SMTP server host name.');
    if (!Number.isInteger(p) || p < 1 || p > 65535) return setLocal('Port must be 1 to 65535.');
    if (!v.passwordSet && !password) return setLocal('Enter the SMTP password.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from.trim())) return setLocal('The sender must be an email address.');
    setLocal(null);
    const body: Record<string, unknown> = { host: host.trim(), port: p, security, username: username.trim(), from: from.trim(), allowPrivate };
    if (password) body.password = password;
    const r = await a.run(() => withStepUp(() => api('PUT', '/email/smtp', body)), 'SMTP settings saved. Send a test email to verify them.');
    if (r !== undefined) {
      setPassword('');
      onChanged();
    }
  }
  async function remove() {
    if (!window.confirm('Remove the SMTP settings and the stored password? Alert emails stop until you configure SMTP again.')) return;
    const r = await a.run(() => withStepUp(() => api('DELETE', '/email/smtp')));
    if (r !== undefined) onChanged();
  }
  async function test() {
    const r = await t.run(() => api<{ ok: true; sentAt: string }>('POST', '/email/smtp/test', to.trim() ? { to: to.trim() } : {}), 'Test email sent.');
    if (r) onChanged();
  }
  return (
    <div data-testid="smtp-card">
      {!v.configured ? (
        <Blocked title="Email is not configured" testId="smtp-blocked">
          Alerts are recorded but cannot be sent (state <code>blocked_smtp</code>) until you enter an SMTP account here. TLS is required: port 465 (implicit TLS) or 587 (STARTTLS). The password is stored encrypted and is never shown again.
        </Blocked>
      ) : (
        <p className="mb-3 text-sm">
          {v.verifiedAt ? <Badge tone="green">verified {fmtTime(v.verifiedAt)}</Badge> : <Badge tone="amber">not verified yet: send a test email</Badge>} Using <span className="font-mono">{v.host}:{v.port}</span> ({v.security}).
        </p>
      )}
      <form onSubmit={save} aria-label="SMTP settings">
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field label="SMTP host"><input className="input" value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" /></Field>
          <Field label="Port"><input className="input" inputMode="numeric" value={port} onChange={(e) => { setPort(e.target.value); if (e.target.value === '465') setSecurity('tls'); else if (e.target.value === '587') setSecurity('starttls'); }} /></Field>
          <Field label="Security">
            <select className="input" value={security} onChange={(e) => setSecurity(e.target.value as 'starttls' | 'tls')}>
              <option value="starttls">STARTTLS (587, 25, 2525)</option>
              <option value="tls">Implicit TLS (465)</option>
            </select>
          </Field>
          <Field label="SMTP username"><input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" /></Field>
          <Field label="SMTP password" hint={v.passwordSet ? 'A password is stored. Leave empty to keep it.' : undefined}><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
          <Field label="Sender address"><input className="input" type="email" value={from} onChange={(e) => setFrom(e.target.value)} autoComplete="off" /></Field>
        </div>
        <label className="mb-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={allowPrivate} onChange={(e) => setAllowPrivate(e.target.checked)} /> <span>Allow a private-network SMTP server (only for a relay you run yourself inside your VPN).</span>
        </label>
        {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
        <ErrorNote error={a.error} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={a.busy} className="btn btn-primary">Save SMTP settings</SubmitButton>
          {v.configured && <button type="button" className="btn btn-secondary" onClick={() => void remove()} disabled={a.busy}>Remove SMTP settings</button>}
          {a.done && <span className="text-sm text-emerald-700">{a.done}</span>}
        </div>
      </form>
      <div className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="font-medium">Send a test email</h3>
        <p className="mb-2 text-sm text-slate-600">Sends a real message through the saved settings. Limited to 3 per 10 minutes.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block"><span className="label">Recipient (optional)</span><input className="input w-72 max-w-full" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="owner email" /></label>
          <button type="button" className="btn btn-secondary" onClick={() => void test()} disabled={t.busy || !v.configured}>{t.busy && <Spinner />}Send test email</button>
        </div>
        {!v.configured && <p className="mt-1 text-xs text-slate-500">Save the SMTP settings first.</p>}
        <div className="mt-2"><ErrorNote error={t.error} /></div>
        {t.done && <p className="text-sm text-emerald-700" role="status">{t.done}</p>}
      </div>
    </div>
  );
}

function Notifications() {
  const s = useLoad<AlertSettingsView>('/alerts/settings');
  const smtp = useLoad<SmtpView>('/email/smtp');
  return (
    <>
      <Section title="Where alerts go" hint="Emails never contain phone numbers, SIP credentials, audio or tokens.">
        <Gate state={s}>{(d) => <SettingsForm key={JSON.stringify(d)} s={d} onSaved={() => void s.reload()} />}</Gate>
      </Section>
      <Section title="SMTP account" hint="Used for alert emails. It does not change owner sign-in.">
        <Gate state={smtp}>{(d) => <SmtpCard key={`${d.configured}${d.verifiedAt}${d.host}`} v={d} onChanged={() => { void smtp.reload(); void s.reload(); }} />}</Gate>
      </Section>
    </>
  );
}

export function Alerts() {
  const [tab, setTab] = useState<Tab>('active');
  return (
    <>
      <PageHeader title="Alerts" description="Fixed rules evaluated every minute on the monitoring samples. An alert opens once, repeats by schedule and resolves by itself." />
      <Tabs label="Alerts" value={tab} onChange={setTab} tabs={[{ id: 'active', label: 'Active' }, { id: 'history', label: 'History' }, { id: 'rules', label: 'Rules' }, { id: 'notifications', label: 'Notifications' }]} />
      {tab === 'active' && <Events state="firing" />}
      {tab === 'history' && <Events state="resolved" />}
      {tab === 'rules' && <Rules />}
      {tab === 'notifications' && <Notifications />}
      <Info>Tip: alert emails need an SMTP account. Until one is saved, alerts are still listed here.</Info>
    </>
  );
}

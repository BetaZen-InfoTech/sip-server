import { useState, type FormEvent } from 'react';
import { api, listOf, type ComplianceRequestView, type ComplianceSettingsView, type OptOutView, type RetentionRunView } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, PageHeader, SubmitButton, TableWrap, Tabs } from '../ui';
import { ConfirmPanel, E164_RE, Gate, Info, LoadMore, Section, StatusBadge, fmtTime, useAction, useLoad, usePaged } from './ops-common';

type Tab = 'disclosures' | 'optouts' | 'retention' | 'requests';

function DisclosuresTab() {
  const q = useLoad<ComplianceSettingsView>('/compliance/settings');
  return (
    <Gate state={q}>
      {(s) => (
        <>
          <Section title="Recording announcement" hint="Callers must be told when a call is recorded where the law requires it. This is configured on the Calls page, not duplicated here.">
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3" data-testid="recording-disclosure">
              <div>
                <dt className="text-xs text-slate-500">Recording mode</dt>
                <dd>{s.recording.mode}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Announce to callers</dt>
                <dd>{s.recording.announce ? <Badge tone="green">on</Badge> : <Badge tone="amber">off</Badge>}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Announcement sound</dt>
                <dd>{s.recording.promptAvailable ? <Badge tone="green">installed</Badge> : <Badge tone="amber">not available</Badge>}</dd>
              </div>
            </dl>
            {s.recording.mode !== 'off' && !s.recording.announce && <Info tone="warn">Recording is enabled but callers are not told. Check your local rules on consent before keeping this setting.</Info>}
            <a className="btn btn-secondary mt-2" href="#/calls">
              Open Calls (Settings tab)
            </a>
          </Section>
          <AiDisclosure key={JSON.stringify(s.aiDisclosure)} s={s} onSaved={() => void q.refresh()} />
        </>
      )}
    </Gate>
  );
}

function AiDisclosure({ s, onSaved }: { s: ComplianceSettingsView; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [required, setRequired] = useState(s.aiDisclosure.required);
  const [text, setText] = useState(s.aiDisclosure.text);
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (text.length > 500) return setLocal('The text is limited to 500 characters.');
    if (required && !text.trim()) return setLocal('Write the sentence AI voice agents must play first, or switch the requirement off.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('PUT', '/compliance/settings', { aiDisclosure: { required, text }, retention: s.retention })), 'Saved.');
    if (r !== undefined) onSaved();
  }
  return (
    <Section title="AI agent disclosure" hint="When required, AI voice agents must say this first on every call. Wording and legal duty are yours to decide.">
      <form onSubmit={save} aria-label="AI disclosure" data-testid="ai-disclosure">
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Require a spoken AI disclosure
        </label>
        <Field label="Disclosure text" hint={`${text.length} / 500`}>
          <textarea className="input min-h-24" value={text} onChange={(e) => setText(e.target.value)} maxLength={500} />
        </Field>
        {local && (
          <p role="alert" className="mb-2 text-sm text-rose-700">
            {local}
          </p>
        )}
        <ErrorNote error={a.error} />
        <div className="flex items-center gap-3">
          <SubmitButton busy={a.busy} className="btn btn-primary">
            Save disclosure
          </SubmitButton>
          {a.done && (
            <span className="text-sm text-emerald-700" role="status">
              {a.done}
            </span>
          )}
        </div>
      </form>
    </Section>
  );
}

function OptOuts() {
  const withStepUp = useStepUp();
  const [search, setSearch] = useState('');
  const q = usePaged<OptOutView>('/compliance/opt-outs', { q: search, limit: 50 });
  const add = useAction();
  const rem = useAction();
  const imp = useAction();
  const [number, setNumber] = useState('');
  const [scope, setScope] = useState<'automated' | 'all'>('automated');
  const [reason, setReason] = useState('');
  const [expires, setExpires] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<{ added: number; skipped: number; invalid: { line: number; reason: string }[] } | null>(null);
  const [localCsv, setLocalCsv] = useState<string | null>(null);
  async function onAdd(e: FormEvent) {
    e.preventDefault();
    if (!E164_RE.test(number.trim())) return setLocal('Use the international form, for example +919812345678.');
    if (reason.length > 200) return setLocal('The reason is limited to 200 characters.');
    setLocal(null);
    const r = await add.run(() => api('POST', '/compliance/opt-outs', { number: number.trim(), scope, reason, expiresAt: expires ? new Date(`${expires}T23:59:59Z`).toISOString() : undefined }), 'Added.');
    if (r !== undefined) {
      setNumber('');
      setReason('');
      setExpires('');
      void q.reload();
    }
  }
  async function onImport(e: FormEvent) {
    e.preventDefault();
    if (!csv.trim()) return setLocalCsv('Paste a CSV with one E.164 number per line.');
    if (csv.length > 1_000_000) return setLocalCsv('The CSV is limited to 1 MB.');
    if (csv.split('\n').length > 10_001) return setLocalCsv('At most 10,000 rows.');
    setLocalCsv(null);
    const r = await imp.run(() => withStepUp(() => api<{ added: number; skipped: number; invalid: { line: number; reason: string }[] }>('POST', '/compliance/opt-outs/import', { csv })));
    if (r) {
      setResult(r);
      setCsv('');
      void q.reload();
    }
  }
  return (
    <div data-testid="optouts">
      <Info>
        Numbers on this list are refused for calls started by applications (scope "automated") or for every outbound call (scope "all"). Applications can add entries through the API but cannot remove them.
      </Info>
      <Section title="Add a number">
        <form onSubmit={onAdd} aria-label="Add opt-out">
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Phone number (E.164)">
              <input className="input font-mono" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="+919812345678" autoComplete="off" />
            </Field>
            <Field label="Scope">
              <select className="input" value={scope} onChange={(e) => setScope(e.target.value as 'automated' | 'all')}>
                <option value="automated">Automated calls from applications</option>
                <option value="all">All outbound calls</option>
              </select>
            </Field>
            <Field label="Reason">
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
            </Field>
            <Field label="Expires on (optional)">
              <input className="input" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
            </Field>
          </div>
          {local && (
            <p role="alert" className="mb-2 text-sm text-rose-700">
              {local}
            </p>
          )}
          <ErrorNote error={add.error} />
          <div className="flex items-center gap-3">
            <SubmitButton busy={add.busy} className="btn btn-primary">
              Add to opt-out list
            </SubmitButton>
            {add.done && (
              <span className="text-sm text-emerald-700" role="status">
                {add.done}
              </span>
            )}
          </div>
        </form>
      </Section>
      <Section title="Opt-out list">
        <label className="mb-3 block text-sm">
          Search by number
          <input className="input max-w-xs font-mono" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="+91…" />
        </label>
        <ErrorNote error={rem.error} />
        {q.items === null ? (
          q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
        ) : q.items.length === 0 ? (
          <EmptyState testId="optouts-empty">{search ? 'No opt-out matches this search.' : 'The opt-out list is empty.'}</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full min-w-[40rem] text-left text-sm" data-testid="optout-table">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Number</th>
                  <th className="pr-3">Scope</th>
                  <th className="pr-3">Source</th>
                  <th className="pr-3">Reason</th>
                  <th className="pr-3">Added</th>
                  <th className="pr-3">Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {q.items.map((o) => (
                  <tr key={o.number}>
                    <td className="py-2 pr-3 font-mono">{o.number}</td>
                    <td className="pr-3">{o.scope}</td>
                    <td className="pr-3">{o.source}</td>
                    <td className="max-w-xs break-words pr-3">{o.reason || '—'}</td>
                    <td className="pr-3 whitespace-nowrap">{fmtTime(o.createdAt)}</td>
                    <td className="pr-3 whitespace-nowrap">{o.expiresAt ? fmtTime(o.expiresAt) : 'never'}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-secondary px-2 py-1 text-xs"
                        disabled={rem.busy}
                        aria-label={`Remove ${o.number}`}
                        onClick={() => {
                          if (!window.confirm(`Remove ${o.number} from the opt-out list? Calls to this number are allowed again.`)) return;
                          void rem.run(() => withStepUp(() => api('DELETE', `/compliance/opt-outs/${encodeURIComponent(o.number)}`))).then((r) => {
                            if (r !== undefined) void q.reload();
                          });
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
      </Section>
      <Section title="Import from CSV" hint="One E.164 number per line (a header line is ignored). Up to 10,000 rows and 1 MB. Existing entries are skipped.">
        <form onSubmit={onImport} aria-label="Import opt-outs">
          <textarea className="input min-h-28 font-mono" aria-label="CSV content" value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'number\n+919812345678'} />
          {localCsv && (
            <p role="alert" className="mt-1 text-sm text-rose-700">
              {localCsv}
            </p>
          )}
          <ErrorNote error={imp.error} />
          <div className="mt-2">
            <SubmitButton busy={imp.busy} className="btn btn-secondary">
              Import
            </SubmitButton>
          </div>
        </form>
        {result && (
          <div className="mt-3 text-sm" data-testid="import-result">
            <p>
              Added {result.added}, skipped {result.skipped}, invalid {result.invalid.length}.
            </p>
            {result.invalid.length > 0 && (
              <TableWrap>
                <table className="mt-2 w-full text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">Line</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {result.invalid.map((i, k) => (
                      <tr key={k}>
                        <td className="py-1 pr-3">{i.line}</td>
                        <td>{i.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}

function RetentionForm({ s, onSaved }: { s: ComplianceSettingsView; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const r = s.retention;
  const [sessions, setSessions] = useState(r.callSessionsDays === null ? '' : String(r.callSessionsDays));
  const [cdr, setCdr] = useState(r.cdrDays === null ? '' : String(r.cdrDays));
  const [usage, setUsage] = useState(r.usageRecordsDays === null ? '' : String(r.usageRecordsDays));
  const [paused, setPaused] = useState(r.paused);
  const [local, setLocal] = useState<string | null>(null);
  const days = (v: string): number | null | undefined => (v.trim() === '' ? null : /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 36500 ? Number(v) : undefined);
  async function save(e: FormEvent) {
    e.preventDefault();
    const a1 = days(sessions);
    const a2 = days(cdr);
    const a3 = days(usage);
    if (a1 === undefined || a2 === undefined || a3 === undefined) return setLocal('Days are whole numbers from 1 to 36500, or empty to keep forever.');
    setLocal(null);
    const res = await a.run(() => withStepUp(() => api('PUT', '/compliance/settings', { aiDisclosure: s.aiDisclosure, retention: { callSessionsDays: a1, cdrDays: a2, usageRecordsDays: a3, paused } })), 'Saved.');
    if (res !== undefined) onSaved();
  }
  return (
    <form onSubmit={save} aria-label="Retention" data-testid="retention-form">
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
        <Field label="Call sessions (days)" hint="Empty = keep forever">
          <input className="input" inputMode="numeric" value={sessions} onChange={(e) => setSessions(e.target.value)} />
        </Field>
        <Field label="Call detail records (days)" hint="Empty = keep forever">
          <input className="input" inputMode="numeric" value={cdr} onChange={(e) => setCdr(e.target.value)} />
        </Field>
        <Field label="Usage records (days)" hint="Only billed or very old periods; the ledger is never deleted.">
          <input className="input" inputMode="numeric" value={usage} onChange={(e) => setUsage(e.target.value)} />
        </Field>
      </div>
      <label className="mb-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} /> Pause all automatic deletion
      </label>
      {local && (
        <p role="alert" className="mb-2 text-sm text-rose-700">
          {local}
        </p>
      )}
      <ErrorNote error={a.error} />
      <div className="flex items-center gap-3">
        <SubmitButton busy={a.busy} className="btn btn-primary">
          Save retention
        </SubmitButton>
        {a.done && (
          <span className="text-sm text-emerald-700" role="status">
            {a.done}
          </span>
        )}
      </div>
    </form>
  );
}

function Retention() {
  const q = useLoad<ComplianceSettingsView>('/compliance/settings');
  const runs = useLoad<unknown>('/compliance/retention/runs');
  const withStepUp = useStepUp();
  const a = useAction();
  const [confirm, setConfirm] = useState(false);
  const list = runs.data ? listOf<RetentionRunView>(runs.data, 'runs') : null;
  return (
    <Gate state={q}>
      {(s) => (
        <div data-testid="retention">
          <Section title="Retention policy" hint="A daily job at 03:30 UTC deletes data older than these limits. Recordings keep their own retention on the Calls page.">
            <RetentionForm key={JSON.stringify(s.retention)} s={s} onSaved={() => void q.refresh()} />
          </Section>
          <Section title="Fixed retention" hint="These are built in and cannot be changed here.">
            <TableWrap>
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Data</th>
                    <th className="pr-3">Kept</th>
                    <th>How</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {s.fixedRetention.map((f) => (
                    <tr key={f.name}>
                      <td className="py-2 pr-3">{f.name}</td>
                      <td className="pr-3">{f.days} days</td>
                      <td>{f.mechanism === 'ttl' ? 'automatic database expiry' : 'cleanup job'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Section>
          <Section title="Run retention now" hint="Deletes everything older than the limits above immediately.">
            {!confirm ? (
              <button type="button" className="btn btn-secondary" onClick={() => setConfirm(true)}>
                Run now…
              </button>
            ) : (
              <ConfirmPanel
                title="Run retention now"
                danger
                confirmLabel="Delete expired data"
                phrase="RUN RETENTION"
                busy={a.busy}
                error={a.error}
                onCancel={() => setConfirm(false)}
                onConfirm={() =>
                  void a.run(() => withStepUp(() => api('POST', '/compliance/retention/run', {})), 'Retention run finished.').then((r) => {
                    if (r !== undefined) {
                      setConfirm(false);
                      void runs.reload();
                    }
                  })
                }
              >
                <p>Deleted data cannot be recovered except from backups. Classes without a limit are not touched.</p>
              </ConfirmPanel>
            )}
            {a.done && (
              <p className="mt-2 text-sm text-emerald-700" role="status">
                {a.done}
              </p>
            )}
          </Section>
          <Section title="Retention runs">
            {list === null ? (
              runs.error ? <LoadFailed error={runs.error} onRetry={() => void runs.reload()} /> : <Loading />
            ) : list.length === 0 ? (
              <EmptyState testId="retention-runs-empty">No retention run yet.</EmptyState>
            ) : (
              <TableWrap>
                <table className="w-full min-w-[36rem] text-left text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">Started</th>
                      <th className="pr-3">By</th>
                      <th className="pr-3">State</th>
                      <th>Deleted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {list.map((r) => (
                      <tr key={r.id} className="align-top">
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(r.startedAt)}</td>
                        <td className="pr-3">{r.trigger}</td>
                        <td className="pr-3">
                          <StatusBadge status={r.state} />
                        </td>
                        <td className="break-words text-xs">
                          {Object.entries(r.counts)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(', ') || '—'}
                          {r.errors.length > 0 && <div className="text-rose-700">{r.errors.join('; ')}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Section>
        </div>
      )}
    </Gate>
  );
}

function Requests() {
  const withStepUp = useStepUp();
  const q = useLoad<unknown>('/compliance/requests', 15_000);
  const a = useAction();
  const [type, setType] = useState<'erasure' | 'export'>('export');
  const [number, setNumber] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const list = q.data ? listOf<ComplianceRequestView>(q.data, 'requests') : null;
  const last4 = number.trim().slice(-4);
  function arm(e: FormEvent) {
    e.preventDefault();
    if (!E164_RE.test(number.trim())) return setLocal('Use the international form, for example +919812345678.');
    setLocal(null);
    setArmed(true);
  }
  return (
    <div data-testid="requests">
      <Section title="Data subject request" hint="Erase or export the call records of one phone number.">
        <form onSubmit={arm} aria-label="Data request">
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
            <Field label="Request type">
              <select className="input" value={type} onChange={(e) => { setType(e.target.value as 'erasure' | 'export'); setArmed(false); }}>
                <option value="export">Export (download a JSON of call records)</option>
                <option value="erasure">Erasure (redact the number and delete its recordings)</option>
              </select>
            </Field>
            <Field label="Phone number (E.164)">
              <input className="input font-mono" value={number} onChange={(e) => { setNumber(e.target.value); setArmed(false); }} placeholder="+919812345678" autoComplete="off" />
            </Field>
          </div>
          {local && (
            <p role="alert" className="mb-2 text-sm text-rose-700">
              {local}
            </p>
          )}
          {!armed && (
            <SubmitButton busy={false} className="btn btn-secondary">
              Continue
            </SubmitButton>
          )}
        </form>
        {armed && type === 'erasure' && (
          <ConfirmPanel
            title={`Erase call data of ${number.trim().slice(0, 3)}…${last4}`}
            danger
            confirmLabel="Erase"
            phrase={`ERASE ${last4}`}
            busy={a.busy}
            error={a.error}
            onCancel={() => setArmed(false)}
            onConfirm={(typed) =>
              void a.run(() => withStepUp(() => api('POST', '/compliance/requests', { type, number: number.trim(), confirm: typed })), 'Request accepted. It runs in the background.').then((r) => {
                if (r !== undefined) {
                  setArmed(false);
                  setNumber('');
                  void q.reload();
                }
              })
            }
          >
            <p>Recordings of this number are deleted; the number in call sessions and CDRs is replaced by a redaction marker. This cannot be undone.</p>
            <Info tone="warn">Not rewritten: call event logs (expire after 180 days), the event outbox (30 days), webhook delivery records, audit logs (tamper-evident chain), the opt-out entry itself, and pseudonymous usage hashes. Whether this satisfies a legal request is for you and your adviser to decide.</Info>
          </ConfirmPanel>
        )}
        {armed && type === 'export' && (
          <ConfirmPanel
            title={`Export call data of ${number.trim().slice(0, 3)}…${last4}`}
            confirmLabel="Create export"
            busy={a.busy}
            error={a.error}
            onCancel={() => setArmed(false)}
            onConfirm={() =>
              void a.run(() => withStepUp(() => api('POST', '/compliance/requests', { type, number: number.trim() })), 'Export requested. The download link appears below for 10 minutes.').then((r) => {
                if (r !== undefined) {
                  setArmed(false);
                  void q.reload();
                }
              })
            }
          >
            <p>Creates a JSON file of sessions and CDRs for this number (up to 10,000 each). The one-time download link is valid for 10 minutes and tied to your session.</p>
          </ConfirmPanel>
        )}
        {a.done && (
          <p className="mt-2 text-sm text-emerald-700" role="status">
            {a.done}
          </p>
        )}
      </Section>
      <Section title="Requests">
        {list === null ? (
          q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
        ) : list.length === 0 ? (
          <EmptyState testId="requests-empty">No data requests yet.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full min-w-[40rem] text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">When</th>
                  <th className="pr-3">Type</th>
                  <th className="pr-3">Subject</th>
                  <th className="pr-3">State</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(r.createdAt)}</td>
                    <td className="pr-3">{r.type}</td>
                    <td className="pr-3 font-mono">{r.subjectMasked}</td>
                    <td className="pr-3">
                      <StatusBadge status={r.state} />
                    </td>
                    <td className="break-words text-xs">
                      {Object.entries(r.counts)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(', ')}
                      {r.error && <div className="text-rose-700">{r.error}</div>}
                      {r.downloadUrl && (
                        <a className="underline" href={r.downloadUrl} download>
                          Download (one time, 10 minutes)
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Section>
    </div>
  );
}

export function Compliance() {
  const [tab, setTab] = useState<Tab>('disclosures');
  return (
    <>
      <PageHeader title="Compliance" description="Disclosures, opt-outs, retention and data requests." />
      <Info tone="warn">Technical controls only. Legal and provider review is the owner's responsibility: the texts, periods and scopes you set here are your decisions.</Info>
      <Tabs label="Compliance" value={tab} onChange={setTab} tabs={[{ id: 'disclosures', label: 'Disclosures' }, { id: 'optouts', label: 'Opt-out list' }, { id: 'retention', label: 'Retention' }, { id: 'requests', label: 'Data requests' }]} />
      {tab === 'disclosures' && <DisclosuresTab />}
      {tab === 'optouts' && <OptOuts />}
      {tab === 'retention' && <Retention />}
      {tab === 'requests' && <Requests />}
    </>
  );
}

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiFailure, listOf, type BackupsOverview, type BackupView, type Job, type RestoreRunView } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, PageHeader, Spinner, SubmitButton, TableWrap, Tabs, formatBytes } from '../ui';
import { JobLog } from './Jobs';
import { Blocked, ConfirmPanel, Gate, HHMM_RE, Info, LoadMore, Section, Stat, StatusBadge, downloadFile, fmtTime, useAction, useLoad, usePaged } from './ops-common';

type Tab = 'backups' | 'schedule' | 'keys' | 'offsite';
const TERMINAL = new Set(['succeeded', 'failed', 'rolled_back', 'rollback_failed', 'canceled']);

/** Live progress of a restore or drill run. Keeps polling while the API restarts (up to 3 minutes). */
export function RunProgress({ id, onFinished }: { id: string; onFinished?: () => void }) {
  const [run, setRun] = useState<RestoreRunView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [downSince, setDownSince] = useState<number | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const withStepUp = useStepUp();
  const act = useAction();
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    let firstFail: number | null = null;
    const poll = async () => {
      let done = false;
      try {
        const r = await api<RestoreRunView>('GET', `/restore-runs/${id}`, undefined, { background: true });
        if (stop) return;
        firstFail = null;
        setDownSince(null);
        setRun(r);
        setError(null);
        done = TERMINAL.has(r.state);
        if (done) finished.current?.();
      } catch (e) {
        if (stop) return;
        if (e instanceof ApiFailure && e.status >= 400 && e.status < 500 && e.status !== 429) {
          setError(e);
          return;
        }
        firstFail ??= Date.now();
        setDownSince(firstFail);
        if (Date.now() - firstFail > 180_000) {
          setError(e);
          return;
        }
      }
      if (!done) timer = setTimeout(poll, 2000);
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);
  const d = run?.drain;
  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-4" data-testid="run-progress" aria-live="polite">
      {downSince !== null && !error && <Info tone="warn">The server is restarting. This page keeps checking for up to 3 minutes.</Info>}
      <ErrorNote error={error} />
      {!run && !error && <Loading label="Waiting for the run to start…" />}
      {run && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">
              {run.mode === 'drill' ? 'Verification drill' : 'Restore'} of <span className="font-mono">{run.backupId}</span>
            </span>
            <StatusBadge status={run.state} />
            {!TERMINAL.has(run.state) && <Spinner className="h-4 w-4 text-slate-400" />}
          </div>
          {d && (
            <p className="mt-2 text-sm" data-testid="drain-counter">
              Draining calls: {d.active ?? '?'} active (started with {d.activeAtStart}), timeout {d.timeoutS}s{d.forced ? ', forced' : ''}.
            </p>
          )}
          {run.state === 'drain_timeout' && (
            <div className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Calls are still active after the timeout. Outbound calls stay blocked until you decide.
              <ErrorNote error={act.error} />
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={act.busy}
                  onClick={() => {
                    if (window.confirm('Force the restore now? Calls still connected will be cut when the API restarts.')) void act.run(() => withStepUp(() => api('POST', `/restore-runs/${id}/force`, {})));
                  }}
                >
                  Force restore
                </button>
                <button type="button" className="btn btn-secondary" disabled={act.busy} onClick={() => void act.run(() => api('POST', `/restore-runs/${id}/cancel`, {}))}>
                  Cancel restore
                </button>
              </div>
            </div>
          )}
          <ol className="mt-3 space-y-1 text-sm">
            {run.steps.map((s, i) => (
              <li key={i}>
                <StatusBadge status={s.state} /> {s.name} <span className="text-xs text-slate-500">{fmtTime(s.at)}</span>
              </li>
            ))}
          </ol>
          {run.preSnapshotId && (
            <p className="mt-2 text-xs text-slate-500">
              Pre-restore snapshot: <span className="font-mono">{run.preSnapshotId}</span>
            </p>
          )}
          {run.error && <p className="mt-2 break-words text-sm text-rose-700">{run.error}</p>}
          {run.state === 'rolled_back' && <Info tone="warn">The restore failed and the pre-restore snapshot was put back automatically. Nothing was lost.</Info>}
          {run.state === 'rollback_failed' && <Info tone="warn">The automatic rollback failed. Use the server console: see the runbooks in the Recovery Center.</Info>}
          {run.result && <pre className="mt-2 max-h-48 overflow-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(run.result, null, 2)}</pre>}
        </>
      )}
    </div>
  );
}

const CLASSES = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/];
export function passphraseProblem(p: string): string | null {
  if (p.length < 16) return 'Use at least 16 characters.';
  if (p.length > 256) return 'Use at most 256 characters.';
  if (p.length < 24 && CLASSES.filter((r) => r.test(p)).length < 3) return 'Under 24 characters the passphrase needs at least 3 of: lower case, upper case, digits, symbols.';
  return null;
}

function hasServerKey(b: BackupView, fp: string): boolean {
  return b.recipients.some((r) => r.type === 'server' && r.fingerprint === fp);
}

function RestoreWizard({ backup, serverFp, onClose, onStarted }: { backup: BackupView; serverFp: string; onClose: () => void; onStarted: (id: string) => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const foreign = !hasServerKey(backup, serverFp);
  const [scope, setScope] = useState<string[]>(['database']);
  const [pass, setPass] = useState('');
  const [drain, setDrain] = useState('300');
  const [force, setForce] = useState(false);
  const [mk, setMk] = useState(false);
  const [unauth, setUnauth] = useState(false);
  const unverified = backup.authenticity === 'unverified';
  const [local, setLocal] = useState<string | null>(null);
  const toggle = (s: string) => setScope((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]));
  const scopes = [
    { id: 'database', label: 'Database (settings, accounts, call history)' },
    { id: 'asterisk', label: 'Asterisk configuration (generated files and kept revisions)' },
    { id: 'prompts', label: 'IVR prompt recordings (files are added; existing files are never overwritten)' },
    ...(backup.includeRecordings ? [{ id: 'recordings', label: 'Recordings (files are added; newer files are never overwritten)' }] : []),
    ...(foreign ? [{ id: 'master_key', label: 'Master key (disaster recovery on a new server)' }] : []),
  ];
  return (
    <div className="my-3 rounded-lg border border-rose-300 bg-rose-50 p-4" data-testid="restore-wizard">
      <h3 className="font-medium">
        Restore <span className="font-mono">{backup.id}</span>
      </h3>
      <p className="mt-1 text-sm text-slate-700">
        The API is stopped while data is replaced. A pre-restore snapshot is taken first and put back automatically if anything fails. Server-specific files (api.env, runtime.env, domain.env) are never restored.
      </p>
      <fieldset className="mt-3">
        <legend className="label">What to restore</legend>
        {scopes.map((s) => (
          <label key={s.id} className="mb-1 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={scope.includes(s.id)} onChange={() => toggle(s.id)} /> <span>{s.label}</span>
          </label>
        ))}
      </fieldset>
      {scope.includes('master_key') && (
        <label className="mt-2 flex items-start gap-2 text-sm text-rose-900">
          <input type="checkbox" className="mt-1" checked={mk} onChange={(e) => setMk(e.target.checked)} /> <span>I understand this replaces this server's master key. Secrets encrypted with the old key become unreadable.</span>
        </label>
      )}
      {unverified && (
        <label className="mt-2 flex items-start gap-2 text-sm text-rose-900" data-testid="restore-unauth">
          <input type="checkbox" className="mt-1" checked={unauth} onChange={(e) => setUnauth(e.target.checked)} /> <span>This archive was imported without proof that this server's owner made it (no valid integrity code). I accept restoring it anyway.</span>
        </label>
      )}
      {foreign && (
        <Field label="Backup passphrase" hint="This backup was not made for this server's key, so the owner passphrase is needed to decrypt it.">
          <input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" />
        </Field>
      )}
      <div className="mt-3 grid grid-cols-1 gap-x-4 sm:grid-cols-2">
        <Field label="Wait for calls to end (seconds, 0 to 3600)" hint="Outbound calls are blocked meanwhile.">
          <input className="input" inputMode="numeric" value={drain} onChange={(e) => setDrain(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Continue anyway when the wait ends
        </label>
      </div>
      {local && (
        <p role="alert" className="mb-2 text-sm text-rose-700">
          {local}
        </p>
      )}
      <ConfirmPanel
        title="Confirm restore"
        danger
        confirmLabel="Restore now"
        phrase={`RESTORE ${backup.id}`}
        busy={a.busy}
        error={a.error}
        onCancel={onClose}
        onConfirm={(typed) => {
          const d = Number(drain);
          if (scope.length === 0) return setLocal('Choose at least one thing to restore.');
          if (!Number.isInteger(d) || d < 0 || d > 3600) return setLocal('The wait must be 0 to 3600 seconds.');
          if (foreign && !pass) return setLocal('Enter the backup passphrase.');
          if (scope.includes('master_key') && !mk) return setLocal('Confirm the master key replacement.');
          if (unverified && !unauth) return setLocal('This archive is unauthenticated: tick the box to accept it.');
          setLocal(null);
          void a
            .run(() => withStepUp(() => api<RestoreRunView>('POST', `/backups/${backup.id}/restore`, { scope, confirm: typed, passphrase: foreign ? pass : undefined, drainTimeoutS: d, force, ...(unverified ? { acceptUnauthenticated: true } : {}) })))
            .then((r) => {
              if (r) onStarted(r.id);
            });
        }}
      >
        <span>Restoring replaces current data with the state at {fmtTime(backup.startedAt)}. Changes made since then are lost (they stay in the pre-restore snapshot).</span>
      </ConfirmPanel>
    </div>
  );
}

function VerifyPanel({ backup, serverFp, onClose, onStarted }: { backup: BackupView; serverFp: string; onClose: () => void; onStarted: (id: string) => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const foreign = !hasServerKey(backup, serverFp);
  const [pass, setPass] = useState('');
  async function go(e: FormEvent) {
    e.preventDefault();
    if (foreign && !pass) return;
    const run = () => api<RestoreRunView>('POST', `/backups/${backup.id}/verify`, foreign ? { passphrase: pass } : {});
    const r = await a.run(() => (foreign ? withStepUp(run) : run()));
    if (r) onStarted(r.id);
  }
  return (
    <form onSubmit={go} className="my-3 rounded-lg border border-slate-300 bg-slate-50 p-4" aria-label={`Verify ${backup.id}`}>
      <h3 className="font-medium">
        Verify <span className="font-mono">{backup.id}</span>
      </h3>
      <p className="mt-1 text-sm text-slate-700">Decrypts the archive and restores it into a scratch database to compare record counts, then drops the scratch database. Live data is not touched.</p>
      {foreign && (
        <Field label="Backup passphrase" hint="Needed because this backup was not made for this server's key.">
          <input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" />
        </Field>
      )}
      <ErrorNote error={a.error} />
      <div className="mt-2 flex gap-2">
        <SubmitButton busy={a.busy} className="btn btn-primary">
          Start verification
        </SubmitButton>
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function BackupsTab({ ov, reload }: { ov: BackupsOverview; reload: () => void }) {
  const q = usePaged<BackupView>('/backups/list', { limit: 25 }, 15_000);
  const withStepUp = useStepUp();
  const a = useAction();
  const [withRec, setWithRec] = useState(false);
  const [panel, setPanel] = useState<{ kind: 'restore' | 'verify' | 'delete'; id: string } | null>(null);
  const [runId, setRunId] = useState<string | null>(ov.activeRestore?.id ?? null);
  const [started, setStarted] = useState<string | null>(null);
  const toolsMissing = ov.tools.age === false || ov.tools.mongodump === false;
  const active = !!ov.activeRestore && !TERMINAL.has(ov.activeRestore.state);
  async function now() {
    const r = await a.run(() => api<{ backup: BackupView; job: Job }>('POST', '/backups', { includeRecordings: withRec }));
    if (r) {
      setStarted(r.backup.id);
      void q.reload();
      reload();
    }
  }
  const sel = q.items?.find((b) => b.id === panel?.id) ?? null;
  return (
    <div data-testid="backups-tab">
      {toolsMissing && (
        <Blocked title="Backup tools are missing on the server" testId="tools-missing">
          The tools <code>age</code> and <code>mongodump</code> are not both installed. Run <code>sudo bash install.sh --upgrade</code> on the server; no backup can be made until then.
        </Blocked>
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Last backup" value={ov.last.ok ? fmtTime(ov.last.ok.finishedAt ?? ov.last.ok.startedAt) : 'none yet'} sub={ov.last.ok ? formatBytes(ov.last.ok.bytes ?? 0) : 'use Back up now below'} tone={ov.last.ok ? 'ok' : 'warning'} />
        <Stat label="Last verified" value={ov.last.verified?.verify.at ? fmtTime(ov.last.verified.verify.at) : 'never'} sub="restore drill into a scratch database" tone={ov.last.verified ? 'ok' : 'warning'} />
        <Stat label="Off-site copy" value={ov.offsite.configured ? (ov.last.offsite?.offsite.at ? fmtTime(ov.last.offsite.offsite.at) : 'none yet') : 'BLOCKED'} sub={ov.offsite.configured ? ov.offsite.endpoint : 'needs S3-compatible storage'} tone={ov.offsite.configured ? 'ok' : 'warning'} />
        <Stat label="Backups disk free" value={ov.disk.freeBytes === null ? 'not measured' : formatBytes(ov.disk.freeBytes)} sub={ov.disk.totalBytes ? `of ${formatBytes(ov.disk.totalBytes)}` : undefined} />
      </div>
      {!ov.ownerKey && <Blocked title="No owner recovery key">Backups are encrypted to this server's key only. If the server is lost they cannot be opened. Set an owner passphrase on the Encryption keys tab.</Blocked>}
      {active && (
        <Info tone="warn" testId="restore-banner">
          A {ov.activeRestore!.mode} is in progress ({ov.activeRestore!.state.replace(/_/g, ' ')}). Maintenance mode is on: outbound calls are blocked and service alerts are suppressed.
        </Info>
      )}
      {runId && (
        <RunProgress
          id={runId}
          onFinished={() => {
            reload();
            void q.reload();
          }}
        />
      )}
      <Section title="Back up now" hint="Runs in the background on the server. The archive is encrypted before it is written.">
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={withRec} onChange={(e) => setWithRec(e.target.checked)} /> Include call recordings (can be large)
        </label>
        <ErrorNote error={a.error} />
        <button type="button" className="btn btn-primary" onClick={() => void now()} disabled={a.busy || toolsMissing}>
          {a.busy && <Spinner />}Back up now
        </button>
        {started && (
          <p className="mt-2 text-sm text-slate-700" role="status">
            Backup <span className="font-mono">{started}</span> started. It shows as running below and turns green when finished.
          </p>
        )}
      </Section>
      <Section title="Backups">
        {q.items === null ? (
          q.error ? (
            <LoadFailed error={q.error} onRetry={() => void q.reload()} />
          ) : (
            <Loading />
          )
        ) : q.items.length === 0 ? (
          <EmptyState testId="backups-empty">No backups yet. Press "Back up now", or enable a schedule on the Schedule and retention tab.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full min-w-[56rem] text-left text-sm" data-testid="backup-table">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Backup</th>
                  <th className="pr-3">State</th>
                  <th className="pr-3">Size</th>
                  <th className="pr-3">Keys</th>
                  <th className="pr-3">Verified</th>
                  <th className="pr-3">Off-site</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {q.items.map((b) => (
                  <tr key={b.id} className="align-top">
                    <td className="py-2 pr-3">
                      <div className="font-mono text-xs">{b.id}</div>
                      <div className="text-xs text-slate-500">
                        {b.kind.replace('_', ' ')} · {fmtTime(b.startedAt)}
                        {b.release && ` · v${b.release}`}
                      </div>
                      {b.authenticity && <div className="text-xs" data-testid="backup-authenticity"><span className={b.authenticity === 'unverified' ? 'text-rose-700' : 'text-slate-500'}>integrity: {b.authenticity}</span></div>}
                      {b.error && <div className="max-w-xs break-words text-xs text-rose-700">{b.error}</div>}
                      {b.progress?.step && b.state === 'running' && <div className="text-xs text-sky-700">{b.progress.step}</div>}
                    </td>
                    <td className="pr-3">
                      <StatusBadge status={b.state} />
                    </td>
                    <td className="pr-3 whitespace-nowrap">{b.bytes === null ? '—' : formatBytes(b.bytes)}</td>
                    <td className="pr-3 text-xs">{b.recipients.map((r) => r.type.replace('owner_', '')).join(', ') || '—'}</td>
                    <td className="pr-3">
                      <StatusBadge status={b.verify.state} />
                    </td>
                    <td className="pr-3">
                      <StatusBadge status={b.offsite.state} />
                      {b.offsite.hold && <div className="text-xs text-amber-700" data-testid="backup-held">held until uploaded</div>}
                      {b.offsite.error && <div className="max-w-[10rem] break-words text-xs text-rose-700">{b.offsite.error}</div>}
                    </td>
                    <td>
                      {b.state === 'local_ok' && (
                        <div className="flex flex-wrap gap-1">
                          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setPanel({ kind: 'verify', id: b.id })}>
                            Verify
                          </button>
                          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={active} onClick={() => setPanel({ kind: 'restore', id: b.id })}>
                            Restore
                          </button>
                          {ov.offsite.configured && b.offsite.state !== 'uploaded' && (
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => api('POST', `/backups/${b.id}/offsite`, {})).then(() => q.reload())}>
                              Upload off-site
                            </button>
                          )}
                          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setPanel({ kind: 'delete', id: b.id })}>
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
        {sel && panel?.kind === 'verify' && (
          <VerifyPanel
            backup={sel}
            serverFp={ov.serverKey.fingerprint}
            onClose={() => setPanel(null)}
            onStarted={(id) => {
              setPanel(null);
              setRunId(id);
            }}
          />
        )}
        {sel && panel?.kind === 'restore' && (
          <RestoreWizard
            backup={sel}
            serverFp={ov.serverKey.fingerprint}
            onClose={() => setPanel(null)}
            onStarted={(id) => {
              setPanel(null);
              setRunId(id);
              reload();
            }}
          />
        )}
        {sel && panel?.kind === 'delete' && (
          <ConfirmPanel
            title={`Delete ${sel.id}`}
            danger
            confirmLabel="Delete backup"
            phrase={sel.offsite.hold ? 'DELETE NOT UPLOADED' : `DELETE ${sel.id}`}
            busy={a.busy}
            error={a.error}
            onCancel={() => setPanel(null)}
            onConfirm={(typed) =>
              void a.run(() => withStepUp(() => api('DELETE', `/backups/${sel.id}`, sel.offsite.hold ? { force: true, confirm: typed } : { confirm: typed }))).then((r) => {
                if (r !== undefined) {
                  setPanel(null);
                  void q.reload();
                  reload();
                }
              })
            }
          >
            {sel.offsite.hold && <p className="mb-2 text-rose-700">This backup is not off-site yet. Deleting it now loses the only protected copy if this server is lost.</p>}
            <p>Removes the encrypted archive from this server. The newest verified backup and the only remaining backup cannot be deleted.</p>
          </ConfirmPanel>
        )}
      </Section>
    </div>
  );
}

function ScheduleTab({ ov, reload }: { ov: BackupsOverview; reload: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const s = ov.settings;
  const [on, setOn] = useState(s.schedule !== 'off');
  const [time, setTime] = useState(s.schedule === 'off' ? '02:30' : s.schedule);
  const [rec, setRec] = useState(s.includeRecordings);
  const [last, setLast] = useState(String(s.keepLast));
  const [days, setDays] = useState(String(s.keepDays));
  const [serverOnly, setServerOnly] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const [job, setJob] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const kl = Number(last);
    const kd = Number(days);
    if (on && !HHMM_RE.test(time)) return setLocal('The time is HH:MM (24 hour, UTC).');
    if (!Number.isInteger(kl) || kl < 1 || kl > 90) return setLocal('Keep the last N backups: 1 to 90.');
    if (!Number.isInteger(kd) || kd < 1 || kd > 365) return setLocal('Keep backups for N days: 1 to 365.');
    setLocal(null);
    const r = await a.run(
      () => withStepUp(() => api<{ job?: Job; id?: string }>('PUT', '/backups/settings', { schedule: on ? time : 'off', includeRecordings: rec, keepLast: kl, keepDays: kd, allowServerOnly: serverOnly || undefined })),
      'Saved. The server applies the schedule in the background.',
    );
    if (r) {
      setJob(r.job?.id ?? r.id ?? null);
      reload();
    }
  }
  return (
    <Section title="Schedule and retention" hint="The newest verified backup, the last 3 pre-upgrade and the last 3 pre-restore backups are always kept in addition.">
      <form onSubmit={save} aria-label="Backup schedule" data-testid="backup-schedule">
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Back up automatically every day
        </label>
        <Field label="Time of day (UTC, HH:MM)">
          <input className="input max-w-40 font-mono" value={time} onChange={(e) => setTime(e.target.value)} disabled={!on} />
        </Field>
        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={rec} onChange={(e) => setRec(e.target.checked)} /> Include recordings in scheduled backups
        </label>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field label="Keep the last (backups)">
            <input className="input" inputMode="numeric" value={last} onChange={(e) => setLast(e.target.value)} />
          </Field>
          <Field label="Keep backups newer than (days)">
            <input className="input" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </div>
        {!ov.ownerKey && (
          <label className="mb-3 flex items-start gap-2 text-sm text-amber-900">
            <input type="checkbox" className="mt-1" checked={serverOnly} onChange={(e) => setServerOnly(e.target.checked)} /> <span>I accept encrypting to this server's key only (no owner key). Backups cannot be opened if this server is lost.</span>
          </label>
        )}
        {local && (
          <p role="alert" className="mb-2 text-sm text-rose-700">
            {local}
          </p>
        )}
        <ErrorNote error={a.error} />
        <div className="flex items-center gap-3">
          <SubmitButton busy={a.busy} className="btn btn-primary">
            Save schedule
          </SubmitButton>
          {a.done && (
            <span className="text-sm text-emerald-700" role="status">
              {a.done}
            </span>
          )}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Currently {s.applied ? 'applied on the server' : 'NOT yet applied on the server'}
          {s.appliedAt && ` (${fmtTime(s.appliedAt)})`}.
        </p>
      </form>
      {job && <JobLog id={job} onFinished={reload} />}
    </Section>
  );
}

function KeysTab({ ov, reload }: { ov: BackupsOverview; reload: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const b = useAction();
  const c = useAction();
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [key, setKey] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [localKey, setLocalKey] = useState<string | null>(null);
  async function savePass(e: FormEvent) {
    e.preventDefault();
    const p = passphraseProblem(pass);
    if (p) return setLocal(p);
    if (pass !== pass2) return setLocal('The two passphrases differ.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('POST', '/backups/keys/passphrase', { passphrase: pass })), 'Owner passphrase set. It is never stored: keep it safe, the backups cannot be opened without it if the server is lost.');
    if (r !== undefined) {
      setPass('');
      setPass2('');
      reload();
    }
  }
  async function saveKey(e: FormEvent) {
    e.preventDefault();
    if (!/^age1[02-9ac-hj-np-z]{58}$/.test(key.trim())) return setLocalKey('Paste an age public key: it starts with age1 and is 62 characters long.');
    setLocalKey(null);
    const r = await b.run(() => withStepUp(() => api('POST', '/backups/keys/recipient', { recipient: key.trim() })), 'Owner key set.');
    if (r !== undefined) {
      setKey('');
      reload();
    }
  }
  return (
    <div data-testid="backup-keys">
      <Section title="Who can open the backups" hint="Every backup is encrypted (age, X25519) to two recipients; either one is enough.">
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">Server key (derived from the master key)</dt>
            <dd className="font-mono">{ov.serverKey.fingerprint}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Owner key</dt>
            <dd>
              {ov.ownerKey ? (
                <>
                  <Badge tone="green">{ov.ownerKey.type}</Badge> <span className="font-mono">{ov.ownerKey.fingerprint}</span> <span className="text-xs text-slate-500">set {fmtTime(ov.ownerKey.setAt)}</span>
                </>
              ) : (
                <Badge tone="red">not set</Badge>
              )}
            </dd>
          </div>
        </dl>
        {!ov.ownerKey && <Blocked title="Owner key missing">Without an owner key, a lost server means lost backups. Set a passphrase below.</Blocked>}
        <Info tone="warn">Backups never contain root-only secrets (database root credentials, TLS private keys, SSH and WireGuard keys). The installer recreates them on a replacement server.</Info>
      </Section>
      <Section title="Owner passphrase" hint="Turned into a key with scrypt on the server. The passphrase itself is never stored or logged.">
        <form onSubmit={savePass} aria-label="Owner passphrase">
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            <Field label="Backup passphrase">
              <input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Repeat passphrase">
              <input className="input" type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} autoComplete="new-password" />
            </Field>
          </div>
          <p className="mb-2 text-xs text-slate-500">16 to 256 characters; under 24 characters it needs three of lower case, upper case, digits and symbols. Check: {pass ? (passphraseProblem(pass) ?? 'acceptable') : 'enter one'}.</p>
          {local && (
            <p role="alert" className="mb-2 text-sm text-rose-700">
              {local}
            </p>
          )}
          <ErrorNote error={a.error} />
          <div className="flex items-center gap-3">
            <SubmitButton busy={a.busy} className="btn btn-primary">
              {ov.ownerKey ? 'Replace owner passphrase' : 'Set owner passphrase'}
            </SubmitButton>
            {a.done && (
              <span className="text-sm text-emerald-700" role="status">
                {a.done}
              </span>
            )}
          </div>
        </form>
      </Section>
      <Section title="Or use your own age public key" hint="Generate it offline with age-keygen and keep the private key off this server.">
        <form onSubmit={saveKey} aria-label="Owner age key">
          <Field label="Public key (age1…)">
            <input className="input font-mono" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          {localKey && (
            <p role="alert" className="mb-2 text-sm text-rose-700">
              {localKey}
            </p>
          )}
          <ErrorNote error={b.error} />
          <div className="flex items-center gap-3">
            <SubmitButton busy={b.busy} className="btn btn-secondary">
              Use this key
            </SubmitButton>
            {b.done && (
              <span className="text-sm text-emerald-700" role="status">
                {b.done}
              </span>
            )}
          </div>
        </form>
      </Section>
      <Section title="Recovery kit" hint="A JSON file with the key parameters needed to rebuild your key offline (it holds no secret). Store it with the passphrase, away from this server.">
        <ErrorNote error={c.error} />
        <button type="button" className="btn btn-secondary" disabled={c.busy || !ov.ownerKey} onClick={() => void c.run(() => withStepUp(() => downloadFile('/backups/keys/recovery-kit', 'betazen-recovery-kit.json')))}>
          {c.busy && <Spinner />}Download recovery kit
        </button>
        {!ov.ownerKey && <p className="mt-1 text-xs text-slate-500">Set an owner key first.</p>}
      </Section>
    </div>
  );
}

interface OffsiteConfig {
  configured?: boolean;
  endpoint?: string | null;
  region?: string | null;
  bucket?: string | null;
  prefix?: string | null;
  pathStyle?: boolean;
  allowPrivateEndpoint?: boolean;
  keepDays?: number | null;
  verifiedAt?: string | null;
}
interface RemoteBackup {
  id: string;
  bytes?: number | null;
}

function OffsiteTab({ ov, reload }: { ov: BackupsOverview; reload: () => void }) {
  const cfg = useLoad<OffsiteConfig>('/backups/offsite');
  const remote = useLoad<unknown>(ov.offsite.configured ? '/backups/offsite/remote' : null);
  const withStepUp = useStepUp();
  const a = useAction();
  const t = useAction();
  const f = useAction();
  const [unauthId, setUnauthId] = useState<string | null>(null);
  const [unauthTyped, setUnauthTyped] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState('');
  const [bucket, setBucket] = useState('');
  const [prefix, setPrefix] = useState('');
  const [pathStyle, setPathStyle] = useState(false);
  const [priv, setPriv] = useState(false);
  const [keepDays, setKeepDays] = useState('30');
  const [akid, setAkid] = useState('');
  const [secret, setSecret] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const seeded = useRef(false);
  const d = cfg.data;
  useEffect(() => {
    if (d && !seeded.current) {
      seeded.current = true;
      setEndpoint(d.endpoint ?? '');
      setRegion(d.region ?? '');
      setBucket(d.bucket ?? '');
      setPrefix(d.prefix ?? '');
      setPathStyle(!!d.pathStyle);
      setPriv(!!d.allowPrivateEndpoint);
      setKeepDays(String(d.keepDays ?? 30));
    }
  }, [d]);
  const configured = ov.offsite.configured;
  async function save(e: FormEvent) {
    e.preventDefault();
    const kd = Number(keepDays);
    if (!/^https:\/\/[^\s/]+(\/\S*)?$/.test(endpoint.trim())) return setLocal('The endpoint must be an https:// URL.');
    if (!region.trim() || !bucket.trim()) return setLocal('Region and bucket are required.');
    if (!Number.isInteger(kd) || kd < 7 || kd > 3650) return setLocal('Keep off-site backups 7 to 3650 days.');
    if (!configured && (!akid || !secret)) return setLocal('Enter the access key ID and the secret access key.');
    if (!!akid !== !!secret) return setLocal('Enter both keys, or leave both empty to keep the stored ones.');
    setLocal(null);
    const body: Record<string, unknown> = { endpoint: endpoint.trim(), region: region.trim(), bucket: bucket.trim(), prefix: prefix.trim(), pathStyle, allowPrivateEndpoint: priv, keepDays: kd };
    if (akid) {
      body.accessKeyId = akid;
      body.secretAccessKey = secret;
    }
    const r = await a.run(() => withStepUp(() => api('PUT', '/backups/offsite', body)), 'Saved.');
    if (r !== undefined) {
      setAkid('');
      setSecret('');
      reload();
      void cfg.refresh();
    }
  }
  async function remove() {
    if (!window.confirm('Remove the off-site storage settings and its stored keys? Objects already uploaded stay in the bucket.')) return;
    const r = await a.run(() => withStepUp(() => api('DELETE', '/backups/offsite')));
    if (r !== undefined) reload();
  }
  const rb = remote.data ? listOf<RemoteBackup>(remote.data, 'backups') : null;
  return (
    <div data-testid="backup-offsite">
      {!configured ? (
        <Blocked title="Off-site storage needs your S3-compatible account" testId="offsite-blocked">
          {ov.offsite.blockedReason ?? 'Enter the endpoint, bucket and access keys below.'} Until then every backup exists only on this server and does not survive losing it. Any S3-compatible storage works (provider object storage, or MinIO over the VPN). Uploads up to 5 GiB are supported.
        </Blocked>
      ) : (
        <p className="mb-3 text-sm">
          <Badge tone="green">configured</Badge> {ov.offsite.endpoint} / {ov.offsite.bucket}
          {ov.offsite.verifiedAt ? ` · tested ${fmtTime(ov.offsite.verifiedAt)}` : ' · not tested yet'}
        </p>
      )}
      <Section title="S3-compatible storage">
        {!d && !cfg.error ? (
          <Loading />
        ) : cfg.error && !d ? (
          <LoadFailed error={cfg.error} onRetry={() => void cfg.reload()} />
        ) : (
          <form onSubmit={save} aria-label="Off-site storage">
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
              <Field label="Endpoint (https URL)">
                <input className="input" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://s3.example.com" autoComplete="off" />
              </Field>
              <Field label="Region">
                <input className="input" value={region} onChange={(e) => setRegion(e.target.value)} />
              </Field>
              <Field label="Bucket">
                <input className="input" value={bucket} onChange={(e) => setBucket(e.target.value)} />
              </Field>
              <Field label="Prefix (folder)">
                <input className="input" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="betazen/" />
              </Field>
              <Field label="Access key ID" hint={configured ? 'Stored. Leave empty to keep it.' : undefined}>
                <input className="input" value={akid} onChange={(e) => setAkid(e.target.value)} autoComplete="off" />
              </Field>
              <Field label="Secret access key" hint={configured ? 'Stored. Leave empty to keep it.' : undefined}>
                <input className="input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" />
              </Field>
              <Field label="Keep off-site backups (days, 7 to 3650)">
                <input className="input" inputMode="numeric" value={keepDays} onChange={(e) => setKeepDays(e.target.value)} />
              </Field>
            </div>
            <label className="mb-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={pathStyle} onChange={(e) => setPathStyle(e.target.checked)} /> Path-style addressing (MinIO and similar)
            </label>
            <label className="mb-3 flex items-start gap-2 text-sm text-amber-900">
              <input type="checkbox" className="mt-1" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> <span>Allow a private-network endpoint. Only for storage you run yourself inside the VPN; otherwise private addresses are refused.</span>
            </label>
            {local && (
              <p role="alert" className="mb-2 text-sm text-rose-700">
                {local}
              </p>
            )}
            <ErrorNote error={a.error} />
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton busy={a.busy} className="btn btn-primary">
                Save off-site storage
              </SubmitButton>
              {configured && (
                <button type="button" className="btn btn-secondary" onClick={() => void remove()} disabled={a.busy}>
                  Remove
                </button>
              )}
              {a.done && (
                <span className="text-sm text-emerald-700" role="status">
                  {a.done}
                </span>
              )}
            </div>
          </form>
        )}
        {configured && (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <ErrorNote error={t.error} />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={t.busy}
              onClick={() =>
                void t.run(() => api<{ ok: boolean; latencyMs: number }>('POST', '/backups/offsite/test', {})).then((r) => {
                  if (r) {
                    setLatency(r.latencyMs);
                    reload();
                  }
                })
              }
            >
              {t.busy && <Spinner />}Test connection
            </button>
            {latency !== null && (
              <span className="ml-3 text-sm text-emerald-700" role="status">
                Write and delete test passed ({latency} ms).
              </span>
            )}
          </div>
        )}
      </Section>
      {configured && (
        <Section title="Backups found off-site that are not on this server" hint="Use this on a replacement server to bring a backup back before restoring it.">
          <ErrorNote error={f.error} />
          {rb === null ? (
            remote.error ? (
              <LoadFailed error={remote.error} onRetry={() => void remote.reload()} />
            ) : (
              <Loading />
            )
          ) : rb.length === 0 ? (
            <EmptyState>Nothing off-site that is missing locally.</EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {rb.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-mono text-xs">{r.id}</span> {r.bytes ? <span className="text-xs text-slate-500">{formatBytes(r.bytes)}</span> : null}
                  </span>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={f.busy} onClick={() => void f.run(() => withStepUp(() => api('POST', `/backups/offsite/${r.id}/fetch`, {})), 'Fetch started.').then(() => remote.reload())}>
                    Fetch
                  </button>
                  {f.error instanceof ApiFailure && f.error.code === 'archive_unauthenticated' && unauthId !== r.id && (
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs text-rose-700" onClick={() => setUnauthId(r.id)}>
                      Import without integrity proof
                    </button>
                  )}
                  {unauthId === r.id && (
                    <span className="flex items-center gap-2" data-testid="fetch-unauth">
                      <input className="input" placeholder="IMPORT UNAUTHENTICATED" value={unauthTyped} onChange={(e) => setUnauthTyped(e.target.value)} />
                      <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={f.busy || unauthTyped !== 'IMPORT UNAUTHENTICATED'} onClick={() => void f.run(() => withStepUp(() => api('POST', `/backups/offsite/${r.id}/fetch`, { acceptUnauthenticated: true, confirm: unauthTyped })), 'Fetch started.').then(() => { setUnauthId(null); setUnauthTyped(''); void remote.reload(); })}>
                        Import anyway
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {f.done && (
            <p className="mt-2 text-sm text-emerald-700" role="status">
              {f.done}
            </p>
          )}
        </Section>
      )}
    </div>
  );
}

export function Backups() {
  const [tab, setTab] = useState<Tab>('backups');
  const [fast, setFast] = useState(false);
  const ov = useLoad<BackupsOverview>('/backups', fast ? 2000 : 15_000);
  useEffect(() => {
    setFast(!!ov.data?.activeRestore && !TERMINAL.has(ov.data.activeRestore.state));
  }, [ov.data]);
  return (
    <>
      <PageHeader title="Backups" description="Encrypted backups of the database, configuration and Asterisk setup, with verification drills and guarded restore. Off-site copies and your own recovery key keep them usable if this server is lost." />
      <Tabs label="Backups" value={tab} onChange={setTab} tabs={[{ id: 'backups', label: 'Backups' }, { id: 'schedule', label: 'Schedule and retention' }, { id: 'keys', label: 'Encryption keys' }, { id: 'offsite', label: 'Off-site' }]} />
      <Gate state={ov}>
        {(o) => (
          <>
            {tab === 'backups' && <BackupsTab ov={o} reload={() => void ov.refresh()} />}
            {tab === 'schedule' && <ScheduleTab key={JSON.stringify(o.settings)} ov={o} reload={() => void ov.refresh()} />}
            {tab === 'keys' && <KeysTab ov={o} reload={() => void ov.refresh()} />}
            {tab === 'offsite' && <OffsiteTab ov={o} reload={() => void ov.refresh()} />}
          </>
        )}
      </Gate>
    </>
  );
}

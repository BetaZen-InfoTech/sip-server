import { useEffect, useState, type FormEvent } from 'react';
import { api, type ManifestView, type UpdateRunView, type UpdatesOverview } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, CopyButton, EmptyState, ErrorNote, Field, PageHeader, Spinner, SubmitButton, TableWrap, formatBytes } from '../ui';
import { Blocked, ConfirmPanel, Gate, Info, Section, Stat, StatusBadge, fmtTime, useAction, useLoad } from './ops-common';

const RUN_DONE = new Set(['succeeded', 'failed', 'rolled_back', 'rollback_failed', 'canceled']);
const CANCELABLE = new Set(['created', 'staging', 'staged', 'backing_up', 'draining', 'drain_timeout']);

function RunCard({ run, onChanged, restarting }: { run: UpdateRunView; onChanged: () => void; restarting: boolean }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const done = RUN_DONE.has(run.state);
  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-4" data-testid="update-run" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">
          {run.kind === 'upgrade' ? 'Upgrade' : run.kind === 'rollback_code' ? 'Code rollback' : 'Rollback with restore'} {run.fromVersion} to {run.toVersion}
        </span>
        <StatusBadge status={run.state} />
        {!done && <Spinner className="h-4 w-4 text-slate-400" />}
        <span className="text-xs text-slate-500">started {fmtTime(run.createdAt)}</span>
      </div>
      {restarting && !done && <Info tone="warn">The server is restarting as part of the upgrade. This page keeps checking and tolerates a gap of up to 3 minutes.</Info>}
      {run.drain && (
        <p className="mt-2 text-sm" data-testid="update-drain">
          Draining calls: {run.drain.active ?? '?'} active (started with {run.drain.activeAtStart}), timeout {run.drain.timeoutS}s{run.drain.forced ? ', forced' : ''}.
        </p>
      )}
      {run.backupId && (
        <p className="mt-1 text-xs text-slate-500">
          Pre-upgrade backup: <span className="font-mono">{run.backupId}</span>
        </p>
      )}
      <ol className="mt-2 space-y-1 text-sm">
        {run.steps.map((s, i) => (
          <li key={i}>
            <StatusBadge status={s.state} /> {s.name} <span className="text-xs text-slate-500">{fmtTime(s.at)}</span> {s.detail && <span className="text-xs text-slate-600">{s.detail}</span>}
          </li>
        ))}
      </ol>
      {run.error && <p className="mt-2 break-words text-sm text-rose-700">{run.error}</p>}
      {run.state === 'rolled_back' && <Info tone="warn">The upgrade failed its health check and the previous release was switched back.</Info>}
      {run.state === 'rollback_failed' && <Info tone="warn">The automatic rollback failed. Use the server console and the runbooks in the Recovery Center.</Info>}
      <ErrorNote error={a.error} />
      {run.state === 'drain_timeout' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-danger"
            disabled={a.busy}
            onClick={() => {
              if (window.confirm('Continue the upgrade now? Calls still connected may be cut when services restart.')) void a.run(() => withStepUp(() => api('POST', `/updates/runs/${run.id}/force`, {}))).then(onChanged);
            }}
          >
            Continue anyway
          </button>
        </div>
      )}
      {CANCELABLE.has(run.state) && (
        <button type="button" className="btn btn-secondary mt-2" disabled={a.busy} onClick={() => void a.run(() => api('POST', `/updates/runs/${run.id}/cancel`, {})).then(onChanged)}>
          Cancel this run
        </button>
      )}
    </div>
  );
}

function ManifestCard({ m, onUpgrade, canUpgrade }: { m: ManifestView; onUpgrade: () => void; canUpgrade: boolean }) {
  return (
    <div className="rounded-lg border border-slate-200 p-4" data-testid="manifest-card">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">Version {m.version}</h3>
        <Badge tone="gray">{m.channel}</Badge>
        {m.newer ? <Badge tone="green">newer than installed</Badge> : <Badge tone="gray">not newer</Badge>}
        {m.disruptive && <Badge tone="amber">disruptive</Badge>}
        {m.restartsAsterisk && <Badge tone="amber">restarts Asterisk</Badge>}
        {!m.compatible && <Badge tone="red">incompatible</Badge>}
      </div>
      <p className="mt-1 text-xs text-slate-500">
        Published {fmtTime(m.publishedAt)} · signature verified {fmtTime(m.verifiedAt)} ({m.source}) · artifact {formatBytes(m.artifactBytes)} · upgrade from {m.minUpgradeFrom} or later
      </p>
      {m.incompatibleReason && <p className="mt-2 text-sm text-rose-700">{m.incompatibleReason}</p>}
      {m.disruptive && <Info tone="warn">This release interrupts service. Calls are drained first; calls still connected at the end of the wait are cut.</Info>}
      {m.restartsAsterisk && <Info tone="warn">Asterisk restarts during this upgrade, which ends calls in progress.</Info>}
      <h4 className="mt-3 text-sm font-medium">Changelog</h4>
      <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-3 text-xs">{m.changelog || '(none)'}</pre>
      <h4 className="mt-3 text-sm font-medium">Database migrations ({m.migrations.length})</h4>
      {m.migrations.length === 0 ? <p className="text-sm text-slate-600">None.</p> : <p className="break-words font-mono text-xs">{m.migrations.join(', ')}</p>}
      {m.irreversibleMigrations.length > 0 && (
        <Info tone="warn">
          Irreversible migrations: <span className="font-mono">{m.irreversibleMigrations.join(', ')}</span>. After this upgrade, going back to the previous code needs a restore of the pre-upgrade backup.
        </Info>
      )}
      <h4 className="mt-3 text-sm font-medium">Rollback notes</h4>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-3 text-xs">{m.rollbackNotes || '(none)'}</pre>
      <button type="button" className="btn btn-primary mt-3" disabled={!m.newer || !m.compatible || !canUpgrade} onClick={onUpgrade}>
        Upgrade to {m.version}…
      </button>
    </div>
  );
}

function SettingsForm({ s, onSaved }: { s: UpdatesOverview['settings']; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [url, setUrl] = useState(s.releaseBaseUrl ?? '');
  const [channel, setChannel] = useState<'stable' | 'beta'>(s.channel);
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (url.trim() && !/^https:\/\/[a-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/.test(url.trim())) return setLocal('Use an https:// address with a host name (lower case) and an optional path.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api('PUT', '/updates/settings', { releaseBaseUrl: url.trim() || null, channel })), 'Saved.');
    if (r !== undefined) onSaved();
  }
  return (
    <form onSubmit={save} aria-label="Update source" data-testid="update-settings">
      <Field label="Release address (https)" hint="Where signed releases are published: <address>/<channel>/release-manifest.json. Leave empty to use only releases you copy to the server inbox.">
        <input className="input font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://releases.example.com/betazen-sip" autoComplete="off" />
      </Field>
      <Field label="Channel">
        <select className="input max-w-48" value={channel} onChange={(e) => setChannel(e.target.value as 'stable' | 'beta')}>
          <option value="stable">stable</option>
          <option value="beta">beta</option>
        </select>
      </Field>
      {local && (
        <p role="alert" className="mb-2 text-sm text-rose-700">
          {local}
        </p>
      )}
      <ErrorNote error={a.error} />
      <div className="flex items-center gap-3">
        <SubmitButton busy={a.busy} className="btn btn-primary">
          Save update source
        </SubmitButton>
        {a.done && (
          <span className="text-sm text-emerald-700" role="status">
            {a.done}
          </span>
        )}
        {!s.applied && <span className="text-xs text-amber-800">Not yet applied on the server.</span>}
      </div>
    </form>
  );
}

function UpgradePanel({ m, onClose, onStarted }: { m: ManifestView; onClose: () => void; onStarted: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [drain, setDrain] = useState('300');
  const [force, setForce] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  return (
    <>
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
        title={`Upgrade to ${m.version}`}
        confirmLabel="Start upgrade"
        phrase={`UPGRADE ${m.version}`}
        busy={a.busy}
        error={a.error}
        onCancel={onClose}
        onConfirm={(typed) => {
          const d = Number(drain);
          if (!Number.isInteger(d) || d < 0 || d > 3600) return setLocal('The wait must be 0 to 3600 seconds.');
          setLocal(null);
          void a.run(() => withStepUp(() => api('POST', '/updates/runs', { version: m.version, drainTimeoutS: d, forceAfterTimeout: force, confirm: typed }))).then((r) => {
            if (r !== undefined) onStarted();
          });
        }}
      >
        <p>Order: download and verify the signed release, take a pre-upgrade backup, drain calls, apply, check health. If the health check fails the previous release is switched back automatically.</p>
      </ConfirmPanel>
    </>
  );
}

function RollbackPanel({ o, onClose, onStarted }: { o: UpdatesOverview; onClose: () => void; onStarted: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const targets = o.releases.filter((r) => !r.current);
  const backups = o.runs.filter((r) => r.kind === 'upgrade' && r.state === 'succeeded' && r.backupId);
  const [mode, setMode] = useState<'code' | 'restore'>('code');
  const [dir, setDir] = useState(targets[0]?.dir ?? '');
  const [backupId, setBackupId] = useState(backups[0]?.backupId ?? '');
  const [pass, setPass] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  if (targets.length === 0) {
    return (
      <Info tone="warn">
        No previous release is kept on this server, so there is nothing to roll back to. <button className="underline" onClick={onClose}>Close</button>
      </Info>
    );
  }
  return (
    <div data-testid="rollback-panel">
      <Field label="Roll back to release">
        <select className="input" value={dir} onChange={(e) => setDir(e.target.value)}>
          {targets.map((t) => (
            <option key={t.dir} value={t.dir}>
              {t.version} ({t.dir})
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="mb-3">
        <legend className="label">Method</legend>
        <label className="mb-1 flex items-start gap-2 text-sm">
          <input type="radio" name="rbmode" className="mt-1" checked={mode === 'code'} onChange={() => setMode('code')} /> <span>Code only: switch back to that release and keep today's data. Allowed only when the newer release applied no database migration the old code does not know.</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="rbmode" className="mt-1" checked={mode === 'restore'} onChange={() => setMode('restore')} /> <span>Code and restore: also restore the pre-upgrade backup. Data created after the upgrade is lost (it stays in the pre-restore snapshot).</span>
        </label>
      </fieldset>
      {mode === 'restore' && (
        <>
          {backups.length === 0 ? (
            <Info tone="warn">No successful upgrade with a pre-upgrade backup is recorded, so a restoring rollback is not possible from here.</Info>
          ) : (
            <Field label="Pre-upgrade backup">
              <select className="input font-mono" value={backupId} onChange={(e) => setBackupId(e.target.value)}>
                {backups.map((b) => (
                  <option key={b.id} value={b.backupId!}>
                    {b.backupId}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Backup passphrase (only if the server key cannot open it)">
            <input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" />
          </Field>
        </>
      )}
      {local && (
        <p role="alert" className="mb-2 text-sm text-rose-700">
          {local}
        </p>
      )}
      <ConfirmPanel
        title="Confirm rollback"
        danger
        confirmLabel="Roll back"
        phrase={mode === 'restore' && backupId ? `ROLLBACK ${backupId}` : 'ROLLBACK'}
        busy={a.busy}
        error={a.error}
        onCancel={onClose}
        onConfirm={(typed) => {
          if (!dir) return setLocal('Choose a release.');
          if (mode === 'restore' && !backupId) return setLocal('Choose the pre-upgrade backup.');
          setLocal(null);
          void a.run(() => withStepUp(() => api('POST', '/updates/rollback', { mode, releaseDir: dir, backupId: mode === 'restore' ? backupId : undefined, passphrase: mode === 'restore' && pass ? pass : undefined, confirm: typed }))).then((r) => {
            if (r !== undefined) onStarted();
          });
        }}
      >
        <p>Services restart. If the code-only rollback is refused with "rollback needs restore", use the second method.</p>
      </ConfirmPanel>
    </div>
  );
}

export function Updates() {
  const [fast, setFast] = useState(false);
  const q = useLoad<UpdatesOverview>('/updates', fast ? 2000 : 15_000);
  useEffect(() => {
    setFast(!!q.data?.activeRun && !RUN_DONE.has(q.data.activeRun.state));
  }, [q.data]);
  const [candidate, setCandidate] = useState<ManifestView | null>(null);
  const [upgrading, setUpgrading] = useState(false);
  const [rolling, setRolling] = useState(false);
  const check = useAction();
  const [checked, setChecked] = useState<string | null>(null);
  async function doCheck(source: 'url' | 'inbox') {
    setChecked(null);
    const r = await check.run(() => api<{ manifest: ManifestView | null }>('POST', '/updates/check', { source }));
    if (r) {
      setCandidate(r.manifest);
      setChecked(r.manifest ? null : source === 'url' ? 'No release found at the release address.' : 'The inbox holds no verified release.');
      void q.refresh();
    }
  }
  return (
    <>
      <PageHeader title="Update Center" description="Signed releases only. Every upgrade takes a backup first, drains calls, checks health afterwards and rolls back by itself when the health check fails." />
      <Gate state={q}>
        {(o) => {
          const restarting = !!q.error && !!o.activeRun && !RUN_DONE.has(o.activeRun.state);
          const active = o.activeRun && !RUN_DONE.has(o.activeRun.state);
          const latest = candidate ?? o.latest;
          return (
            <div data-testid="updates-page">
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Installed version" value={o.installed.version} sub={o.installed.releaseDir ?? undefined} />
                <Stat label="Release channel" value={o.settings.channel} />
                <Stat label="Signing key" value={o.signingKey ? <span className="font-mono text-xs break-all">{o.signingKey.fingerprint.slice(0, 16)}…</span> : 'BLOCKED'} tone={o.signingKey ? 'ok' : 'warning'} sub={o.signingKey ? 'pinned on the server' : 'not pinned'} />
                <Stat label="Kept releases" value={o.releases.length} sub="for code rollback" />
              </div>
              {!o.signingKey && (
                <Blocked title="No pinned release signing key" testId="signing-key-blocked">
                  Updates are verified against an Ed25519 public key that only the server console can pin, never this panel. Copy your public key to the server and run:
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <code className="break-all rounded bg-white px-2 py-1 text-xs">sudo bash install.sh --release-key=/path/to/release-signing.pub</code>
                    <CopyButton text="sudo bash install.sh --release-key=/path/to/release-signing.pub" />
                  </div>
                  <p className="mt-1">Until then no update can be checked or applied. The owner holds the matching private key; it must never be placed on this server.</p>
                </Blocked>
              )}
              {o.blocked.filter((b) => b !== 'signing_key_missing').map((b) => (
                <Blocked key={b} title={b.replace(/_/g, ' ')}>
                  This must be resolved before an update can run.
                </Blocked>
              ))}
              {o.activeRun && <RunCard run={o.activeRun} onChanged={() => void q.refresh()} restarting={restarting} />}
              <Section title="Update source">
                <SettingsForm key={JSON.stringify(o.settings)} s={o.settings} onSaved={() => void q.refresh()} />
              </Section>
              <Section title="Check for updates" hint="Both checks verify the signature in the controller before anything is shown, and again on the server before anything is applied.">
                <ErrorNote error={check.error} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-secondary" disabled={check.busy || !o.signingKey || !o.settings.releaseBaseUrl} onClick={() => void doCheck('url')}>
                    {check.busy && <Spinner />}Check release address
                  </button>
                  <button type="button" className="btn btn-secondary" disabled={check.busy || !o.signingKey} onClick={() => void doCheck('inbox')}>
                    Check server inbox
                  </button>
                </div>
                {!o.settings.releaseBaseUrl && <p className="mt-2 text-xs text-slate-500">No release address is set: only the server inbox (/var/lib/betazen-sip/updates/inbox) can be checked.</p>}
                {checked && (
                  <p className="mt-2 text-sm text-slate-700" role="status">
                    {checked}
                  </p>
                )}
                <div className="mt-4">
                  {latest ? (
                    <ManifestCard m={latest} canUpgrade={!active && !!o.signingKey} onUpgrade={() => setUpgrading(true)} />
                  ) : (
                    <EmptyState testId="no-manifest">No release has been checked yet.</EmptyState>
                  )}
                  {upgrading && latest && <UpgradePanel m={latest} onClose={() => setUpgrading(false)} onStarted={() => { setUpgrading(false); void q.refresh(); }} />}
                </div>
              </Section>
              <Section title="Installed releases and rollback" actions={<button type="button" className="btn btn-secondary" disabled={!!active} onClick={() => setRolling(!rolling)}>Roll back…</button>}>
                <TableWrap>
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-500">
                      <tr>
                        <th className="py-1 pr-3">Release</th>
                        <th className="pr-3">Version</th>
                        <th>Deployed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {o.releases.map((r) => (
                        <tr key={r.dir}>
                          <td className="py-2 pr-3 font-mono text-xs">
                            {r.dir} {r.current && <Badge tone="green">current</Badge>}
                          </td>
                          <td className="pr-3">{r.version}</td>
                          <td>{fmtTime(r.deployedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
                {o.releases.length === 0 && <EmptyState>The release list is not available yet (it is written by the installer).</EmptyState>}
                {rolling && <RollbackPanel o={o} onClose={() => setRolling(false)} onStarted={() => { setRolling(false); void q.refresh(); }} />}
              </Section>
              <Section title="History">
                {o.runs.length === 0 ? (
                  <EmptyState testId="runs-empty">No updates have been run on this server.</EmptyState>
                ) : (
                  <TableWrap>
                    <table className="w-full text-left text-sm">
                      <thead className="text-xs text-slate-500">
                        <tr>
                          <th className="py-1 pr-3">When</th>
                          <th className="pr-3">Action</th>
                          <th className="pr-3">Versions</th>
                          <th className="pr-3">Result</th>
                          <th>Backup</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {o.runs.map((r) => (
                          <tr key={r.id} className="align-top">
                            <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(r.createdAt)}</td>
                            <td className="pr-3">{r.kind.replace(/_/g, ' ')}</td>
                            <td className="pr-3">
                              {r.fromVersion} to {r.toVersion}
                            </td>
                            <td className="pr-3">
                              <StatusBadge status={r.state} />
                              {r.error && <div className="max-w-xs break-words text-xs text-rose-700">{r.error}</div>}
                            </td>
                            <td className="font-mono text-xs">{r.backupId ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
              </Section>
            </div>
          );
        }}
      </Gate>
    </>
  );
}

import { useState } from 'react';
import { api, listOf, type Job, type RecoveryCheckView, type RecoveryOverview, type SipRevisionView } from '../api';
import { useStepUp } from '../StepUp';
import { Badge, CodeBlock, EmptyState, ErrorNote, Loading, LoadFailed, PageHeader, Spinner, TableWrap } from '../ui';
import { JobLog } from './Jobs';
import { Blocked, ConfirmPanel, Gate, Info, Section, StatusBadge, fmtTime, useAction, useLoad } from './ops-common';

const RUNBOOKS: Record<string, { title: string; steps: string[]; commands?: string }> = {
  lost_totp: {
    title: 'I lost my authenticator app',
    steps: [
      'Sign in with your password and the one-time code, then choose "Use a recovery code" and enter one of the 10 recovery codes you stored when you enrolled. Each code works once.',
      'Open Security and generate new recovery codes. Re-enrol an authenticator app.',
      'If you have no recovery code left, use the next runbook (console reset).',
    ],
  },
  lost_everything: {
    title: 'I lost the password, the authenticator and the recovery codes',
    steps: [
      'Log in to the server over SSH with your key (or the provider console).',
      'The reset removes the owner account, its sessions, MFA and recovery codes. Data (calls, settings, backups) is not touched.',
      'Open the panel: it shows the enrolment page. Run the second command for a one-time enrolment token and create the owner again.',
    ],
    commands: 'sudo betazen-sip owner reset --confirm\nsudo betazen-sip enroll-token',
  },
  lost_server: {
    title: 'The server is gone (disaster recovery on a new VPS)',
    steps: [
      'Order a fresh Ubuntu 24.04 VPS and run the installer as in INSTALLATION.md. Root-only secrets (database credentials, TLS keys, SSH and WireGuard keys) are created again; they are not in backups.',
      'Pin your release key if you use the Update Center: sudo bash install.sh --release-key=FILE.',
      'Get a backup onto the new server: configure off-site storage in Backups > Off-site and fetch it, or copy the .tar.age and .meta.json files into /var/lib/betazen-backups/ (owner root, group betazen-api, mode 0640).',
      'Restore with your owner passphrase (Backups > Restore, scope database, asterisk and, for a foreign backup, master key). The passphrase cannot be recovered: keep it and the recovery kit outside this server.',
      'Re-issue TLS certificates (Domains & SSL), then re-enter the SMTP password and the off-site storage keys; those secrets are re-encrypted with the restored master key only if the master key scope was restored.',
      'Point DNS to the new IP and run the SIP apply and the test calls from the setup guide.',
    ],
    commands: 'sudo bash install.sh\nsudo bash install.sh --release-key=/root/release-signing.pub\nls -l /var/lib/betazen-backups/',
  },
  provider_console: {
    title: 'I cannot reach the server over SSH',
    steps: [
      'Use your VPS provider\'s web console (VNC/serial). It does not depend on the server network or SSH keys.',
      'Check the firewall: sudo ufw status verbose. Only 22, 80 and 443 should be open to the world; SIP ports are limited to the allow-list.',
      'Check services: sudo betazen-sip status. Restart the API with sudo systemctl restart betazen-api.',
      'Test the console login once while everything works (the check on this page asks you to confirm it every 90 days).',
    ],
    commands: 'sudo ufw status verbose\nsudo betazen-sip status\nsudo systemctl restart betazen-api',
  },
};

function CheckRow({ c, onChanged }: { c: RecoveryCheckView; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [attest, setAttest] = useState(false);
  const [note, setNote] = useState('');
  const rb = RUNBOOKS[c.runbook];
  return (
    <li className="py-3" data-testid={`check-${c.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={c.status} />
            <span className="font-medium">{c.title}</span>
          </div>
          <p className="mt-1 break-words text-sm text-slate-600">{c.evidence}</p>
          <p className="text-xs text-slate-500">
            Checked {fmtTime(c.checkedAt)}
            {c.attestedAt && ` · confirmed by you ${fmtTime(c.attestedAt)}${c.attestExpiresAt ? `, valid until ${fmtTime(c.attestExpiresAt)}` : ''}`}
          </p>
        </div>
        <div className="flex gap-2">
          {rb && (
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
              Runbook
            </button>
          )}
          {c.attestable && (
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setAttest(!attest)}>
              I did this
            </button>
          )}
        </div>
      </div>
      {open && rb && (
        <div className="mt-2 rounded-lg bg-slate-50 p-3 text-sm">
          <h4 className="font-medium">{rb.title}</h4>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            {rb.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          {rb.commands && <CodeBlock code={rb.commands} title="on the server" />}
        </div>
      )}
      {attest && (
        <ConfirmPanel
          title={`Confirm: ${c.title}`}
          confirmLabel="Record confirmation"
          busy={a.busy}
          error={a.error}
          onCancel={() => setAttest(false)}
          onConfirm={() => {
            if (note.length > 300) return;
            void a.run(() => withStepUp(() => api('POST', `/recovery/checks/${encodeURIComponent(c.id)}/attest`, { note }))).then((r) => {
              if (r !== undefined) {
                setAttest(false);
                setNote('');
                onChanged();
              }
            });
          }}
        >
          <p>This check cannot be measured by the server. Confirm only if you really did it; the confirmation expires and is audited.</p>
          <label className="mt-2 block">
            <span className="label">Note (optional, 300 characters at most)</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
          </label>
        </ConfirmPanel>
      )}
    </li>
  );
}

function SipRevisions() {
  const q = useLoad<unknown>('/recovery/sip-revisions');
  const withStepUp = useStepUp();
  const a = useAction();
  const [target, setTarget] = useState<number | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const revs = q.data ? listOf<SipRevisionView>(q.data, 'revisions') : null;
  const applied = revs?.find((r) => r.applied)?.revision ?? null;
  const newest = revs && revs.length ? Math.max(...revs.map((r) => r.revision)) : null;
  return (
    <Section title="SIP configuration rollback" hint="Puts a kept Asterisk configuration revision back through the same validation and verification as a normal apply. Your SIP settings (endpoints, trunks, DIDs) are not rewritten.">
      {revs === null ? (
        q.error ? <LoadFailed error={q.error} onRetry={() => void q.reload()} /> : <Loading />
      ) : revs.length === 0 ? (
        <EmptyState testId="revisions-empty">No configuration revision has been applied yet.</EmptyState>
      ) : (
        <>
          {applied !== null && newest !== null && applied !== newest && <Info tone="warn">The running revision ({applied}) is older than the newest generated revision ({newest}). Your saved SIP settings may differ from what Asterisk runs; apply them again on the SIP page when you are ready.</Info>}
          <TableWrap>
            <table className="w-full text-left text-sm" data-testid="sip-revisions">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Revision</th>
                  <th className="pr-3">Created</th>
                  <th className="pr-3">State</th>
                  <th />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {revs.map((r) => (
                  <tr key={r.revision}>
                    <td className="py-2 pr-3 font-mono">{r.revision}</td>
                    <td className="pr-3">{fmtTime(r.createdAt)}</td>
                    <td className="pr-3">{r.applied ? <Badge tone="green">running</Badge> : r.kept ? <Badge tone="gray">kept</Badge> : <Badge tone="amber">files no longer kept</Badge>}</td>
                    <td>
                      {!r.applied && r.kept && (
                        <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setTarget(r.revision)}>
                          Roll back to this
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
      {target !== null && (
        <ConfirmPanel
          title={`Roll Asterisk configuration back to revision ${target}`}
          danger
          confirmLabel="Roll back"
          phrase={`ROLLBACK ${target}`}
          busy={a.busy}
          error={a.error}
          onCancel={() => setTarget(null)}
          onConfirm={(typed) =>
            void a.run(() => withStepUp(() => api<Job | { job?: Job }>('POST', `/recovery/sip-revisions/${target}/rollback`, { confirm: typed }))).then((r) => {
              if (r) {
                const j = (r as { job?: Job }).job ?? (r as Job);
                setJob(j.id ?? null);
                setTarget(null);
                void q.reload();
              }
            })
          }
        >
          <p>Asterisk reloads the older files. Calls in progress may be affected by a reload. Firewall allow-list entries saved with that revision are restored with it.</p>
        </ConfirmPanel>
      )}
      {job && <JobLog id={job} onFinished={() => void q.reload()} />}
    </Section>
  );
}

function Firewall({ fw }: { fw: RecoveryOverview['firewall'] }) {
  const a = useAction();
  const [job, setJob] = useState<string | null>(null);
  return (
    <Section title="Firewall" hint="Read-only inspection of the host firewall as the privileged agent sees it.">
      {fw ? (
        <p className="mb-2 text-sm" data-testid="firewall-summary">
          Firewall {fw.active === null ? 'state unknown' : fw.active ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>} · default incoming {fw.defaultIncoming ?? 'unknown'} · {fw.sipRules ?? '?'} SIP rules · inspected {fmtTime(fw.at)}
        </p>
      ) : (
        <EmptyState>The firewall has not been inspected yet.</EmptyState>
      )}
      <ErrorNote error={a.error} />
      <button
        type="button"
        className="btn btn-secondary mt-2"
        disabled={a.busy}
        onClick={() =>
          void a.run(() => api<Job | { job?: Job }>('POST', '/recovery/firewall/inspect', {})).then((r) => {
            if (r) setJob(((r as { job?: Job }).job ?? (r as Job)).id ?? null);
          })
        }
      >
        {a.busy && <Spinner />}Inspect firewall now
      </button>
      {job && <JobLog id={job} />}
    </Section>
  );
}

export function Recovery() {
  const q = useLoad<RecoveryOverview>('/recovery', 30_000);
  const run = useAction();
  return (
    <>
      <PageHeader
        title="Recovery Center"
        description="What you need to recover from a mistake, a failed update or a lost server, and whether it is ready today. Each item says how it was measured; the rest you confirm yourself."
        actions={
          <button type="button" className="btn btn-secondary" disabled={run.busy} onClick={() => void run.run(() => api('POST', '/recovery/checks/run', {})).then(() => q.refresh())}>
            {run.busy && <Spinner />}Run checks now
          </button>
        }
      />
      <ErrorNote error={run.error} />
      <Gate state={q}>
        {(o) => (
          <div data-testid="recovery-page">
            {o.maintenance.active && <Info tone="warn">Maintenance mode is on ({o.maintenance.kind ?? 'unknown'} since {fmtTime(o.maintenance.since)}). Outbound calls may be blocked and service alerts are suppressed.</Info>}
            <Section title="Readiness checks">
              <ul className="divide-y divide-slate-100" data-testid="recovery-checks">
                {o.checks.map((c) => (
                  <CheckRow key={c.id} c={c} onChanged={() => void q.refresh()} />
                ))}
              </ul>
              {o.checks.length === 0 && <EmptyState>No checks have run yet. Press "Run checks now".</EmptyState>}
              {o.checks.some((c) => c.status === 'blocked') && <Blocked title="Some checks depend on things only you can provide">Off-site storage and the release signing key need your accounts or keys; see Backups and Update Center.</Blocked>}
            </Section>
            <Section title="Restore data" hint="Verified, guarded restore with an automatic pre-restore snapshot lives on the Backups page.">
              {o.lastRestore ? (
                <p className="mb-2 text-sm">
                  Last restore run: <StatusBadge status={o.lastRestore.state} /> {fmtTime(o.lastRestore.createdAt)} of <span className="font-mono text-xs">{o.lastRestore.backupId}</span>
                </p>
              ) : (
                <p className="mb-2 text-sm text-slate-600">No restore or drill has been run yet.</p>
              )}
              <a className="btn btn-secondary" href="#/backups">
                Open Backups
              </a>
            </Section>
            <SipRevisions />
            <Firewall fw={o.firewall} />
            <Section title="Network and VPN rollback">
              <Blocked title="Not available until the Network Planner exists (Phase 5)">
                {o.networkRollback.reason} Until then, a bad network change is undone from the provider console: see the runbook "I cannot reach the server over SSH" below.
              </Blocked>
            </Section>
            <Section title="Owner runbooks" hint="Step-by-step instructions for the situations that need the server console. Commands can be copied.">
              <div className="space-y-4">
                {Object.entries(RUNBOOKS).map(([id, r]) => (
                  <details key={id} className="rounded-lg border border-slate-200 p-3" data-testid={`runbook-${id}`}>
                    <summary className="cursor-pointer font-medium">{r.title}</summary>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                      {r.steps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ol>
                    {r.commands && <CodeBlock code={r.commands} title="on the server" />}
                  </details>
                ))}
              </div>
            </Section>
          </div>
        )}
      </Gate>
    </>
  );
}

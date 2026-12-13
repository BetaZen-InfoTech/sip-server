import { useEffect, useState } from 'react';
import { api, type Job } from '../../api';
import { type SshRunView, type SshView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, ErrorNote, Field, Spinner, formatTime, useTick } from '../../ui';
import { ConfirmPanel, Info, Section, useAction } from '../ops-common';
import { JobLog } from '../Jobs';

const STATE_TONE: Record<string, 'green' | 'amber' | 'red' | 'blue' | 'gray'> = {
  verified: 'green', confirmed: 'green', pending_confirm: 'amber', waiting_login: 'blue', applying: 'blue', rolled_back: 'amber', rollback_failed: 'red', failed: 'red', expired: 'gray',
};

function RunBadge({ run }: { run: SshRunView }) {
  return <Badge tone={STATE_TONE[run.state] ?? 'gray'}>{run.state.replace(/_/g, ' ')}</Badge>;
}

/** The four-step hardening workflow. The old settings come back automatically unless a new key login is confirmed. */
export function Hardening({ view, reload }: { view: SshView; reload: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const [user, setUser] = useState(view.users.find((u) => u.keys.length)?.user ?? 'root');
  const keys = view.users.find((u) => u.user === user)?.keys ?? [];
  const [fp, setFp] = useState('');
  const [verify, setVerify] = useState<SshRunView | null>(null);
  const [pollError, setPollError] = useState<unknown>(null);
  const [permit, setPermit] = useState<'prohibit-password' | 'no'>('prohibit-password');
  const [seconds, setSeconds] = useState(300);
  const [ack, setAck] = useState(false);
  const [applyOpen, setApplyOpen] = useState(false);
  const [revertOpen, setRevertOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const start = useAction();
  const check = useAction();
  const apply = useAction();
  const confirm = useAction();
  const rollback = useAction();
  const revert = useAction();
  useTick(1000);

  const active = view.hardening.activeRun;
  const last = view.hardening.lastRun;

  // Keep the verification run fresh while it waits.
  useEffect(() => {
    if (!verify || !['waiting_login'].includes(verify.state)) return;
    const t = setInterval(() => {
      void api<SshRunView>('GET', `/ssh/runs/${verify.id}`, undefined, { background: true }).then((r) => { setVerify(r); setPollError(null); }, (e) => setPollError(e));
    }, 5000);
    return () => clearInterval(t);
  }, [verify]);

  const chosen = fp || keys[0]?.fingerprint || '';
  const deadline = active?.deadlineAt ? new Date(active.deadlineAt) : null;
  const left = deadline ? Math.max(0, Math.round((deadline.getTime() - Date.now()) / 1000)) : 0;

  return (
    <div data-testid="ssh-hardening">
      <Section title="What this does" hint="Turns off password login for SSH. It never changes the port, allowed users or other SSH settings.">
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>It only starts after the server has seen a successful key login from you in its own log.</li>
          <li>It then waits for you to log in again with the key. If you do not confirm in time, the old settings come back by themselves.</li>
          <li>Existing sessions stay open while it is applied.</li>
        </ul>
      </Section>

      {view.hardening.applied && !active && (
        <Info testId="ssh-hardened">SSH hardening is active (password login is off).{last?.confirmedAt ? ` Confirmed ${formatTime(last.confirmedAt)}.` : ''}</Info>
      )}

      {active ? (
        <Section title="Pending confirmation" testId="ssh-active-run">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <RunBadge run={active} />
            <span>user {active.user}</span>
          </div>
          {active.state === 'pending_confirm' && (
            <>
              <p className="mt-2 text-sm" data-testid="ssh-countdown">
                The old settings return in <strong>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</strong> unless you confirm.
              </p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-700">
                <li>On your computer open a NEW terminal. Do not close the old one. Where: your computer.</li>
                <li>Log in with your key: <code className="font-mono">ssh -i &lt;your key file&gt; {active.user}@&lt;server address&gt;</code></li>
                <li>Only when that works, press Confirm.</li>
              </ol>
              <ErrorNote error={confirm.error} />
              <ErrorNote error={rollback.error} />
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary" disabled={confirm.busy} onClick={async () => { const r = await confirm.run(() => api<{ job: Job }>('POST', `/ssh/hardening/${active.id}/confirm`, {})); if (r) { setJobId(r.job.id); } }}>
                  {confirm.busy && <Spinner />}I logged in with a new session: confirm
                </button>
                <button type="button" className="btn btn-secondary" disabled={rollback.busy} onClick={async () => { const r = await rollback.run(() => api<{ job: Job }>('POST', `/ssh/hardening/${active.id}/rollback`, {})); if (r) setJobId(r.job.id); }}>
                  Roll back now
                </button>
              </div>
            </>
          )}
          {active.state === 'applying' && <p className="mt-2 flex items-center gap-2 text-sm"><Spinner /> Applying…</p>}
        </Section>
      ) : (
        <>
          <Section title="Step 1: prove a key login" hint="Choose the user and key you will use after password login is off.">
            {keys.length === 0 && <Info tone="warn">This user has no keys yet. Add one on the Keys tab first.</Info>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="User">
                <select className="input" value={user} onChange={(e) => { setUser(e.target.value); setFp(''); setVerify(null); }}>
                  {(view.users.length ? view.users.map((u) => u.user) : ['root']).map((u) => <option key={u}>{u}</option>)}
                </select>
              </Field>
              <Field label="Key">
                <select className="input font-mono text-xs" value={chosen} onChange={(e) => setFp(e.target.value)} disabled={keys.length === 0}>
                  {keys.map((k) => <option key={k.fingerprint} value={k.fingerprint}>{k.fingerprint} {k.comment}</option>)}
                </select>
              </Field>
            </div>
            <ErrorNote error={start.error} />
            <button type="button" className="btn btn-primary mt-3" disabled={!chosen || start.busy} onClick={async () => { const r = await start.run(() => api<SshRunView>('POST', '/ssh/verify-login', { user, fingerprint: chosen })); if (r) setVerify(r); }}>
              {start.busy && <Spinner />}Start verification
            </button>
            {verify && (
              <div className="mt-4" data-testid="ssh-verify">
                <div className="flex items-center gap-2 text-sm"><RunBadge run={verify} />{verify.expiresAt && <span className="text-xs text-slate-500">valid until {formatTime(verify.expiresAt)}</span>}</div>
                {verify.state === 'waiting_login' && verify.instructions && (
                  <>
                    <p className="mt-2 text-sm">Where: your computer. Log in once with this key:</p>
                    {verify.instructions.map((l) => <CodeBlock key={l} code={l} />)}
                    <ErrorNote error={check.error} />
                    <button type="button" className="btn btn-secondary" disabled={check.busy} onClick={async () => { const r = await check.run(() => api<{ job: Job; run: SshRunView }>('POST', `/ssh/verify-login/${verify.id}/check`, {})); if (r) { setVerify(r.run); setJobId(r.job.id); } }}>
                      {check.busy && <Spinner />}I logged in: check now
                    </button>
                  </>
                )}
                {pollError ? <div data-testid="ssh-verify-poll-error"><ErrorNote error={pollError} /><p className="text-xs text-slate-500">The status could not be refreshed, the state above may be out of date.</p></div> : null}
                {verify.state === 'verified' && verify.evidence && <p className="mt-2 text-sm text-emerald-700">Login seen at {formatTime(verify.evidence.at)} from {verify.evidence.ip}.</p>}
                {verify.state === 'expired' && <p className="mt-2 text-sm text-amber-800">The verification expired. Start it again.</p>}
              </div>
            )}
          </Section>

          <Section title="Step 2: apply with a safety timer">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Root login">
                <select className="input" value={permit} onChange={(e) => setPermit(e.target.value as 'prohibit-password' | 'no')} aria-label="Root login">
                  <option value="prohibit-password">Allowed with a key only</option>
                  <option value="no" disabled={user === 'root'}>Not allowed (needs another user with a key)</option>
                </select>
              </Field>
              <Field label="Rollback after (seconds, 120 to 900)">
                <input className="input" type="number" min={120} max={900} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
              </Field>
            </div>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span>I know how to open my provider's web console. If SSH stops working I can still log in there. The automatic rollback also restores the old settings if I do not confirm. (Steps: documentation "Recovery console".)</span>
            </label>
            {view.recovery.consoleInstructions.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-xs text-slate-600">{view.recovery.consoleInstructions.map((l) => <li key={l}>{l}</li>)}</ul>
            )}
            {!applyOpen && (
              <button type="button" className="btn btn-danger mt-3" disabled={!ack || verify?.state !== 'verified' || !(seconds >= 120 && seconds <= 900)} onClick={() => { apply.clear(); setApplyOpen(true); }}>
                Apply hardening…
              </button>
            )}
            {verify?.state !== 'verified' && <p className="mt-2 text-xs text-slate-500">Available after step 1 shows a verified login.</p>}
            {applyOpen && verify && (
              <ConfirmPanel
                title="Turn off SSH password login"
                phrase="HARDEN SSH"
                confirmLabel="Apply"
                danger
                busy={apply.busy}
                error={apply.error}
                onCancel={() => setApplyOpen(false)}
                onConfirm={async (typed) => {
                  const r = await apply.run(() => withStepUp(() => api<{ job: Job; run: SshRunView }>('POST', '/ssh/hardening/apply', { verifyRunId: verify.id, permitRootLogin: permit, rollbackSeconds: seconds, acknowledgeConsoleRecovery: true, confirm: typed })));
                  if (r) { setJobId(r.job.id); setApplyOpen(false); void reload(); }
                }}
                testId="ssh-apply-confirm"
              >
                Password login stops working. You then have {seconds} seconds to log in with your key from a new session and press Confirm. Otherwise the old settings come back.
              </ConfirmPanel>
            )}
          </Section>
        </>
      )}

      {last && !active && (
        <Section title="Last run">
          <div className="flex flex-wrap items-center gap-2 text-sm"><RunBadge run={last} /><span>{last.kind} for {last.user}, {formatTime(last.startedAt)}</span></div>
          {last.state === 'rolled_back' && <p className="mt-2 text-sm text-amber-800">It was rolled back{last.rolledBackAt ? ` at ${formatTime(last.rolledBackAt)}` : ''}. Password login is as before.</p>}
          {last.state === 'rollback_failed' && <p className="mt-2 text-sm text-rose-700">The automatic rollback failed. Use your provider's web console and follow "Recovery console" in the documentation.</p>}
          {last.error && <p className="mt-2 text-sm text-rose-700">{last.error}</p>}
        </Section>
      )}

      {view.hardening.applied && !active && (
        <Section title="Revert hardening" hint="Removes only the file this controller wrote. Password login returns if the system's other settings allow it.">
          {!revertOpen && <button type="button" className="btn btn-secondary" onClick={() => { revert.clear(); setRevertOpen(true); }}>Revert hardening…</button>}
          {revertOpen && (
            <ConfirmPanel title="Revert SSH hardening" phrase="REVERT SSH HARDENING" confirmLabel="Revert" danger busy={revert.busy} error={revert.error} onCancel={() => setRevertOpen(false)}
              onConfirm={async (typed) => {
                const r = await revert.run(() => withStepUp(() => api<{ job: Job }>('POST', '/ssh/hardening/revert', { confirm: typed })));
                if (r) { setJobId(r.job.id); setRevertOpen(false); }
              }}>
              Password login may work again afterwards.
            </ConfirmPanel>
          )}
        </Section>
      )}
      {jobId && <JobLog id={jobId} onFinished={() => void reload()} />}
    </div>
  );
}

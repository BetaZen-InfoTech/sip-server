import { useState } from 'react';
import { api, type Job } from '../../api';
import { type VaultStatus } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, formatTime } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, useAction, useLoad } from '../ops-common';
import { JobLog } from '../Jobs';

type Target = 'ari' | 'turn';

const TARGETS: { id: Target; title: string; text: string }[] = [
  {
    id: 'ari',
    title: 'Asterisk REST Interface (ARI) password',
    text: 'The server generates a new password, writes it to the Asterisk ARI file and to the runtime settings, reloads ARI and checks that the new password works. If any step fails the old password is put back. The password is never shown. Calls in progress continue; the call runtime signs in again with the new password.',
  },
  {
    id: 'turn',
    title: 'TURN shared secret (WebRTC relay)',
    text: 'The server generates a new secret, updates the runtime settings and the coturn configuration and restarts coturn. The restart drops every call that is currently relayed through TURN, and credentials issued before now stop working at their next refresh. Rotate while no WebRTC call is running (see the Calls page). The secret is never shown.',
  },
];

/** AGT-02: rotate the ARI and TURN secrets and add a master-key version. All of it runs on the server through the privileged helper. */
export function Secrets() {
  const vault = useLoad<VaultStatus>('/config/vault');
  const withStepUp = useStepUp();
  const rotate = useAction();
  const keyAdd = useAction();
  const rekey = useAction();
  const [target, setTarget] = useState<Target | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);

  return (
    <div data-testid="config-secrets">
      <Info>These operations change secrets on the server. Each needs a fresh second factor and a typed confirmation, is recorded in the audit log, and runs as a job you can follow below. No secret value is ever shown or sent to this page.</Info>

      <Section title="Rotate a service secret" hint="Where: automatic, done by the server. Nothing to do on the device.">
        <div className="space-y-4">
          {TARGETS.map((t) => (
            <div key={t.id} className="rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{t.title}</div>
                <button type="button" className="btn btn-secondary" onClick={() => { rotate.clear(); setTarget(t.id); }} aria-label={`Rotate ${t.id.toUpperCase()}`}>Rotate…</button>
              </div>
              <p className="mt-1 text-sm text-slate-600">{t.text}</p>
            </div>
          ))}
        </div>
        {target && (
          <ConfirmPanel title={`Rotate the ${target.toUpperCase()} secret`} phrase={`ROTATE ${target.toUpperCase()}`} confirmLabel="Rotate" danger busy={rotate.busy} error={rotate.error} onCancel={() => setTarget(null)} testId="rotate-confirm"
            onConfirm={async (typed) => {
              const r = await rotate.run(() => withStepUp(() => api<{ job: Job }>('POST', '/config/secrets/rotate', { target, confirm: typed })));
              if (r) { setJobId(r.job.id); setTarget(null); }
            }}>
            {TARGETS.find((x) => x.id === target)!.text}
          </ConfirmPanel>
        )}
      </Section>

      <Section title="Master encryption key" hint="Every stored credential is encrypted under a master key kept in a root-only file on the server.">
        <Gate state={vault}>
          {(v) => (
            <>
              <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[14rem_1fr]" data-testid="vault-status">
                <dt className="font-medium">Current key version</dt>
                <dd>{v.currentVersion} <span className="text-xs text-slate-500">(versions on the server: {v.versions.join(', ')})</span></dd>
                <dt className="font-medium">Secrets under an older version</dt>
                <dd>{v.staleSecrets === 0 ? <Badge tone="green">none</Badge> : <><Badge tone="amber">{v.staleSecrets}</Badge> <span className="text-xs text-slate-500">run Re-encrypt</span></>}</dd>
                <dt className="font-medium">Recordings under an older version</dt>
                <dd>{v.staleRecordings === 0 ? <Badge tone="green">none</Badge> : <><Badge tone="amber">{v.staleRecordings}</Badge> <span className="text-xs text-slate-500">their keys are re-encrypted in the background, or now with Re-encrypt</span></>}</dd>
                <dt className="font-medium">Versions still needed</dt>
                <dd>{v.neededVersions.join(', ')} <span className="text-xs text-slate-500">(never remove a version from the key file: older backups need it as well)</span></dd>
                {v.lastRekey && (<><dt className="font-medium">Last re-encryption</dt><dd>{formatTime(v.lastRekey.at)}: {v.lastRekey.reencrypted} re-encrypted, {v.lastRekey.remaining} remaining</dd></>)}
              </dl>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn btn-secondary" onClick={() => { keyAdd.clear(); setKeyOpen(true); }}>Add a new key version…</button>
                <button type="button" className="btn btn-secondary" disabled={rekey.busy}
                  onClick={async () => { await rekey.run(() => withStepUp(() => api('POST', '/config/vault/reencrypt', {})), 'Re-encryption finished.'); void vault.reload(); }}>Re-encrypt now</button>
              </div>
              {rekey.done && <p className="mt-2 text-sm text-emerald-700" role="status">{rekey.done}</p>}
              {rekey.error != null && <p className="mt-2 text-sm text-rose-700" role="alert">{rekey.error instanceof Error ? rekey.error.message : 'The re-encryption failed. No data was lost; try again.'}</p>}
            </>
          )}
        </Gate>
        {keyOpen && (
          <ConfirmPanel title="Add a new master key version" phrase="ADD KEY" confirmLabel="Add key" danger busy={keyAdd.busy} error={keyAdd.error} onCancel={() => setKeyOpen(false)} testId="key-add-confirm"
            onConfirm={async (typed) => {
              const r = await keyAdd.run(() => withStepUp(() => api<{ job: Job }>('POST', '/config/vault/key', { confirm: typed })));
              if (r) { setJobId(r.job.id); setKeyOpen(false); }
            }}>
            The server adds a new 256-bit key to the key file and makes it current. Old keys stay in the file, so nothing becomes unreadable at any point, even if this is interrupted. The panel then re-encrypts every stored credential under the new key. Make a new backup afterwards: backups contain the key file as it was at backup time.
          </ConfirmPanel>
        )}
      </Section>

      {jobId && <Section title="Job"><JobLog id={jobId} onFinished={() => void vault.reload()} /></Section>}
    </div>
  );
}

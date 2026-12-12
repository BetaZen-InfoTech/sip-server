import { useState, type FormEvent } from 'react';
import { api, type Job } from '../../api';
import { type SshKeyView, type SshView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';
import { ConfirmPanel, Section, useAction } from '../ops-common';
import { JobLog } from '../Jobs';

const KEY_RE = /^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com|ssh-rsa) [A-Za-z0-9+/]+={0,2}( .*)?$/;

/** Client-side check; the server and the helper validate again. Returns an error text or null. */
export function checkPublicKey(raw: string): string | null {
  const line = raw.trim();
  if (!line) return 'Paste the public key (one line, starts with ssh-ed25519 or similar).';
  if (line.includes('\n')) return 'Paste exactly one key on one line.';
  if (line.length > 16_384) return 'This is too long to be a public key.';
  if (/^(command|from|environment|no-|permitopen|restrict|tunnel|cert-authority|principals|expiry-time)/i.test(line)) return 'Keys with options in front are not accepted.';
  if (/PRIVATE KEY/i.test(line)) return 'That is a PRIVATE key. Never paste it anywhere. Paste the public key (the .pub file).';
  if (!KEY_RE.test(line)) return 'Not a supported public key. Use ssh-ed25519, ecdsa-sha2-nistp256/384/521, a security-key type, or RSA with at least 3072 bits.';
  return null;
}

export function Keys({ view, reload }: { view: SshView; reload: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const add = useAction();
  const del = useAction();
  const refresh = useAction();
  const [user, setUser] = useState(view.users[0]?.user ?? 'root');
  const [pub, setPub] = useState('');
  const [label, setLabel] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ user: string; key: SshKeyView } | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = checkPublicKey(pub);
    setFieldError(problem);
    if (problem) return;
    const r = await add.run(() => withStepUp(() => api<{ job: Job; fingerprint: string }>('POST', '/ssh/keys', { user, publicKey: pub.trim(), label: label.trim() })));
    if (r) {
      setJobId(r.job.id);
      setAdded(r.fingerprint);
      setPub('');
      setLabel('');
    }
  }

  return (
    <div data-testid="ssh-keys">
      <Section
        title="Keys per user"
        actions={
          <button type="button" className="btn btn-secondary" disabled={refresh.busy} onClick={async () => { const r = await refresh.run(() => api<{ job: Job }>('POST', '/ssh/refresh', {})); if (r) setJobId(r.job.id); }}>
            {refresh.busy && <Spinner />}Refresh
          </button>
        }
      >
        <ErrorNote error={refresh.error} />
        {view.users.length === 0 && <p className="text-sm text-slate-600" data-testid="ssh-no-users">No users could be read. Press Refresh to read them through the agent.</p>}
        {view.users.map((u) => (
          <div key={u.user} className="mb-4" data-testid={`ssh-user-${u.user}`}>
            <h3 className="font-medium">{u.user} <span className="text-xs font-normal text-slate-500">uid {u.uid}, {u.shell}</span></h3>
            {u.authorizedKeysFile !== 'ok' && <p className="text-sm text-amber-800">authorized_keys: {u.authorizedKeysFile}</p>}
            {u.keys.length === 0 ? (
              <p className="text-sm text-slate-600">No keys.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 pr-3">Fingerprint</th><th className="pr-3">Type</th><th className="pr-3">Label</th><th /></tr></thead>
                  <tbody>
                    {u.keys.map((k) => (
                      <tr key={k.fingerprint} className="border-t border-slate-100">
                        <td className="py-1.5 pr-3 font-mono text-xs break-all">{k.fingerprint}</td>
                        <td className="pr-3">{k.type}{k.bits ? ` ${k.bits}` : ''}</td>
                        <td className="pr-3">{k.comment || '—'} {k.managed && <Badge tone="blue">added here</Badge>} {k.hasOptions && <Badge tone="amber">has options</Badge>}</td>
                        <td><button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => { del.clear(); setRemoving({ user: u.user, key: k }); }} aria-label={`Remove ${k.fingerprint}`}>Remove</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}
        {removing && (
          <ConfirmPanel
            title={`Remove this key from ${removing.user}?`}
            confirmLabel="Remove key"
            danger
            busy={del.busy}
            error={del.error}
            onCancel={() => setRemoving(null)}
            onConfirm={async () => {
              const r = await del.run(() => withStepUp(() => api<{ job: Job }>('POST', '/ssh/keys/remove', { user: removing.user, fingerprint: removing.key.fingerprint })));
              if (r) { setJobId(r.job.id); setRemoving(null); }
            }}
            testId="ssh-remove-confirm"
          >
            <span className="break-all font-mono text-xs">{removing.key.fingerprint}</span>
            <p className="mt-1">The last key of a user cannot be removed while password login is off.</p>
          </ConfirmPanel>
        )}
        {jobId && <JobLog id={jobId} onFinished={() => void reload()} />}
      </Section>

      <Section title="Add a public key" hint="Paste the contents of your .pub file. The private key never leaves your computer.">
        <form onSubmit={submit} className="space-y-3" noValidate>
          <Field label="User">
            <select className="input max-w-xs" value={user} onChange={(e) => setUser(e.target.value)}>
              {(view.users.length ? view.users.map((u) => u.user) : ['root']).map((u) => <option key={u}>{u}</option>)}
            </select>
          </Field>
          <Field label="Public key">
            <textarea className="input font-mono text-xs" rows={3} value={pub} onChange={(e) => setPub(e.target.value)} placeholder="ssh-ed25519 AAAA… you@laptop" spellCheck={false} aria-label="Public key" />
          </Field>
          {fieldError && <p role="alert" className="text-sm text-rose-700" data-testid="ssh-key-error">{fieldError}</p>}
          <Field label="Label (optional, 60 characters)">
            <input className="input max-w-sm" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <ErrorNote error={add.error} />
          <button type="submit" className="btn btn-primary" disabled={add.busy}>{add.busy && <Spinner />}Add key</button>
          {added && <p className="text-sm text-slate-600">Requested. Fingerprint <span className="break-all font-mono text-xs">{added}</span></p>}
        </form>
      </Section>

      <Section title="Rotating a key" hint="Add the new key, prove a login with it on the Hardening tab, then remove the old key.">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>Create a new key on your computer: <code className="font-mono">ssh-keygen -t ed25519</code> (Where: your computer).</li>
          <li>Add the new public key here.</li>
          <li>Log in once with the new key, then remove the old key here.</li>
        </ol>
      </Section>
    </div>
  );
}

import { useState } from 'react';
import { api } from '../api';
import { RecoveryCodes } from '../auth/RecoveryCodes';
import { useStepUp } from '../StepUp';
import { ErrorNote, PageHeader } from '../ui';
import { EmailOtpCard } from './security/EmailOtpCard';
import { SecurityAlertsCard } from './security/SecurityAlertsCard';
import { SecurityKeysCard } from './security/SecurityKeysCard';

export function Security() {
  const withStepUp = useStepUp();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function regenerate() {
    if (!window.confirm('Generate new recovery codes? All previous recovery codes stop working immediately.')) return;
    setBusy(true);
    setError(null);
    try {
      const r = await withStepUp(() => api<{ recoveryCodes: string[] }>('POST', '/recovery-codes/regenerate'));
      setCodes(r.recoveryCodes);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Security" description="Owner sign-in factors." />
      <ErrorNote error={error} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <EmailOtpCard />
        <SecurityKeysCard />
        <SecurityAlertsCard />
        <section className="card p-5">
          <h2 className="font-medium">Recovery codes</h2>
          <p className="mt-1 text-sm text-slate-600">
            Single-use codes that replace the authenticator app if you lose it. Generating new codes invalidates all previous ones and
            requires verifying again.
          </p>
          {codes ? (
            <div className="mt-4">
              <RecoveryCodes codes={codes} onContinue={() => setCodes(null)} continueLabel="Done" />
            </div>
          ) : (
            <button className="btn btn-primary mt-4" onClick={regenerate} disabled={busy}>
              Generate new recovery codes
            </button>
          )}
        </section>
        <section className="card p-5">
          <h2 className="font-medium">Sign-in policy</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
            <li>Password (Argon2id), then a one-time code (email once activated, otherwise the console code), then the authenticator app or a security key, on every sign-in.</li>
            <li>10 failed attempts from one address, or 25 in total, lock sign-in for 15 minutes.</li>
            <li>Sessions end after 15 minutes idle and 8 hours at most.</li>
            <li>Sensitive changes need verification within the last 5 minutes.</li>
            <li>Lost everything? On the server console run <code className="font-mono">betazen-sip owner reset --confirm</code>.</li>
          </ul>
        </section>
      </div>
    </>
  );
}

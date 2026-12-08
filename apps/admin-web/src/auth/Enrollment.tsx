import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api';
import { AuthLayout, CodeInput, ErrorNote, Field, SubmitButton } from '../ui';
import { RecoveryCodes } from './RecoveryCodes';

/**
 * First-run owner creation. Requires the one-time enrollment token printed on the server console
 * (`betazen-sip enroll-token`), so nobody on the internet can claim the panel first.
 */
export function Enrollment({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<'token' | 'account' | 'codes'>('token');
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState<{ totpSecret: string; otpauthUri: string } | null>(null);
  const [qrSvg, setQrSvg] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!secret) return;
    // Rendered locally: the TOTP secret never leaves the browser/server pair.
    QRCode.toString(secret.otpauthUri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then(setQrSvg, () => setQrSvg(''));
  }, [secret]);

  async function begin(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSecret(await api<{ totpSecret: string; otpauthUri: string }>('POST', '/enrollment/begin', { token }));
      setStep('account');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function complete(ev: FormEvent) {
    ev.preventDefault();
    if (password !== confirm) {
      setError(new Error('The two passwords do not match.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ recoveryCodes: string[] }>('POST', '/enrollment/complete', { token, email, password, totpCode });
      setPassword('');
      setConfirm('');
      setCodes(r.recoveryCodes);
      setStep('codes');
    } catch (e) {
      setError(e);
      setTotpCode('');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'codes') {
    return (
      <AuthLayout title="Save your recovery codes" subtitle="Each code works once if you lose your authenticator. They are shown only now.">
        <RecoveryCodes codes={codes} onContinue={onDone} />
      </AuthLayout>
    );
  }

  if (step === 'account' && secret) {
    return (
      <AuthLayout title="Create the owner account" subtitle="Scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis…).">
        <ErrorNote error={error} />
        <form onSubmit={complete}>
          <div className="mb-5 flex flex-col items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
            {qrSvg ? (
              <div className="h-44 w-44 bg-white p-1 [&>svg]:h-full [&>svg]:w-full" data-testid="totp-qr" dangerouslySetInnerHTML={{ __html: qrSvg }} />
            ) : (
              <div className="h-44 w-44 animate-pulse rounded bg-slate-200" />
            )}
            <details className="w-full text-xs text-slate-600">
              <summary className="cursor-pointer text-center">Can't scan? Enter the key manually</summary>
              <code className="mt-2 block break-all rounded bg-white p-2 text-center font-mono text-sm" data-testid="totp-secret">
                {secret.totpSecret.replace(/(.{4})/g, '$1 ').trim()}
              </code>
            </details>
          </div>
          <Field label="Owner email" hint="Used to sign in and, once SMTP is set up, to receive login codes.">
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label="Password" hint="At least 14 characters. A passphrase of several words works well.">
            <input className="input" type="password" autoComplete="new-password" minLength={14} maxLength={256} value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          <Field label="Confirm password">
            <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </Field>
          <Field label="6-digit code from the authenticator app">
            <CodeInput value={totpCode} onChange={setTotpCode} />
          </Field>
          <SubmitButton busy={busy}>Create owner account</SubmitButton>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Set up this controller"
      subtitle="No owner account exists yet. Prove you control the server to create one."
    >
      <ErrorNote error={error} />
      <form onSubmit={begin}>
        <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
          On the server console (SSH as root) run:
          <pre className="mt-2 overflow-x-auto rounded bg-slate-900 px-3 py-2 font-mono text-xs text-sky-200">betazen-sip enroll-token</pre>
          and paste the token here. It is valid for one hour and works once.
        </div>
        <Field label="Enrollment token">
          <input className="input font-mono" value={token} onChange={(e) => setToken(e.target.value.trim())} spellCheck={false} autoComplete="off" required autoFocus />
        </Field>
        <SubmitButton busy={busy}>Continue</SubmitButton>
      </form>
    </AuthLayout>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiFailure, type AuthState, type Challenge, type ChallengeResult } from '../api';
import { CodeInput, ErrorNote, Field, Spinner, SubmitButton } from '../ui';
import { describeWebAuthnError, getAssertion, webauthnSupported, type RequestOptionsJSON } from './webauthn';

/**
 * The two verification steps shared by sign-in and step-up:
 *   1. possession: email OTP, or (before SMTP is set up) a console token from the server
 *   2. second factor: authenticator code, or a single-use recovery code
 */
export function ChallengeSteps({
  challenge,
  onComplete,
  onRestart,
}: {
  challenge: Challenge;
  onComplete: (purpose: 'login' | 'step_up') => void;
  onRestart: () => void;
}) {
  const [step, setStep] = useState<'possession' | 'second'>('possession');
  const [code, setCode] = useState('');
  const [factor, setFactor] = useState<'totp' | 'recovery_code'>('totp');
  const [keyAvailable, setKeyAvailable] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handle = (r: ChallengeResult) => {
    if (r.status === 'complete') return onComplete(r.purpose);
    setCode('');
    setStep(r.possessionVerified ? 'second' : 'possession');
  };

  // A security key can be offered only when one is registered and this address is the production hostname.
  useEffect(() => {
    if (step !== 'second' || !webauthnSupported()) return;
    let stop = false;
    api<AuthState>('GET', '/auth/state', undefined, { quiet401: true, background: true }).then((s) => !stop && setKeyAvailable(!!s.webauthnAvailable), () => undefined);
    return () => {
      stop = true;
    };
  }, [step]);

  async function useSecurityKey() {
    setKeyBusy(true);
    setError(null);
    setNotice(null);
    try {
      const options = await api<RequestOptionsJSON>('POST', '/auth/webauthn/options', { challengeToken: challenge.challengeToken });
      const credential = await getAssertion(options);
      handle(await api<ChallengeResult>('POST', '/auth/second-factor', { challengeToken: challenge.challengeToken, method: 'webauthn', credential }));
    } catch (e) {
      if (e instanceof ApiFailure) fail(e);
      else setError(new ApiFailure(0, 'webauthn_failed', describeWebAuthnError(e)));
    } finally {
      setKeyBusy(false);
    }
  }

  const fail = (e: unknown) => {
    setError(e);
    // An expired/consumed challenge cannot continue: start over.
    if (e instanceof ApiFailure && (e.code === 'invalid_challenge' || e.code === 'locked')) onRestart();
  };

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (step === 'possession') {
        handle(await api<ChallengeResult>('POST', '/auth/possession', { challengeToken: challenge.challengeToken, code }));
      } else {
        handle(await api<ChallengeResult>('POST', '/auth/second-factor', { challengeToken: challenge.challengeToken, method: factor, code }));
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    try {
      await api('POST', '/auth/resend', { challengeToken: challenge.challengeToken });
      setNotice('A new code was sent.');
    } catch (e) {
      fail(e);
    }
  }

  return (
    <form onSubmit={submit}>
      <ol className="mb-5 flex gap-2 text-xs font-medium">
        <li className={`flex-1 rounded-md px-2 py-1 text-center ${step === 'possession' ? 'bg-slate-900 text-white' : 'bg-emerald-50 text-emerald-700'}`}>
          1 · {challenge.possessionMethod === 'email_otp' ? 'Email code' : 'Console code'}
        </li>
        <li className={`flex-1 rounded-md px-2 py-1 text-center ${step === 'second' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-500'}`}>
          2 · Authenticator
        </li>
      </ol>
      <ErrorNote error={error} />
      {notice && <div className="mb-4 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-800">{notice}</div>}

      {step === 'possession' && challenge.deliveryFailed && (
        <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="otp-delivery-failed">
          The email could not be sent. Use the console code instead: run <code className="font-mono">betazen-sip login-token</code> on the server console.
        </div>
      )}
      {step === 'possession' && challenge.possessionMethod === 'console_token' && (
        <>
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            {challenge.deliveryFailed ? 'The email code could not be delivered.' : 'Email codes are not set up yet.'} On the server console (SSH as root) run:
            <pre className="mt-2 overflow-x-auto rounded bg-slate-900 px-3 py-2 font-mono text-xs text-sky-200">betazen-sip login-token</pre>
            and paste the one-time code below. It is valid for 10 minutes.
          </div>
          <Field label="Console code">
            <CodeInput mode="text" value={code} onChange={setCode} autoFocus placeholder="paste the code" />
          </Field>
        </>
      )}
      {step === 'possession' && challenge.possessionMethod === 'email_otp' && (
        <Field
          label="Code from your email"
          hint={
            <button type="button" className="text-sky-700 hover:underline" onClick={resend}>
              Send a new code
            </button>
          }
        >
          <CodeInput value={code} onChange={setCode} autoFocus />
        </Field>
      )}
      {step === 'second' && (
        <>
          <Field label={factor === 'totp' ? 'Authenticator app code' : 'Recovery code'}>
            {factor === 'totp' ? (
              <CodeInput key="totp" value={code} onChange={setCode} autoFocus />
            ) : (
              <CodeInput key="rc" mode="text" value={code} onChange={setCode} autoFocus placeholder="xxxxx-xxxxx" />
            )}
          </Field>
          <button
            type="button"
            className="mb-4 text-sm text-sky-700 hover:underline"
            onClick={() => {
              setFactor(factor === 'totp' ? 'recovery_code' : 'totp');
              setCode('');
              setError(null);
            }}
          >
            {factor === 'totp' ? 'Lost your authenticator? Use a recovery code' : 'Use the authenticator app instead'}
          </button>
          {keyAvailable && (
            <div className="mb-4">
              <button type="button" className="btn btn-secondary w-full" onClick={() => void useSecurityKey()} disabled={keyBusy}>
                {keyBusy && <Spinner />}Use security key
              </button>
            </div>
          )}
        </>
      )}
      <SubmitButton busy={busy}>Verify</SubmitButton>
    </form>
  );
}

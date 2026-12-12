import { useState } from 'react';
import { api } from '../../api';
import { type EmailOtpView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, CodeInput, ErrorNote, Field, LoadFailed, Loading, Spinner, formatTime } from '../../ui';
import { Blocked, ConfirmPanel, useAction, useLoad } from '../ops-common';

/** Email one-time code on every new sign-in. Activation needs a verified SMTP account and proof that you read the mailbox. */
export function EmailOtpCard() {
  const state = useLoad<EmailOtpView>('/security/email-otp');
  const withStepUp = useStepUp();
  const start = useAction();
  const confirm = useAction();
  const off = useAction();
  const [code, setCode] = useState('');
  const [offOpen, setOffOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const v = state.data;
  return (
    <section className="card p-5" data-testid="email-otp-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Email code at sign-in</h2>
        {v && <Badge tone={v.active ? 'green' : 'gray'}>{v.active ? 'active' : 'not active'}</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">Every new sign-in needs a code sent to the owner email, plus your authenticator app or security key. Email alone is never enough.</p>
      {state.loading && !v && <Loading />}
      {!!state.error && !v && <LoadFailed error={state.error} onRetry={() => void state.reload()} />}
      {v && (
        <div className="mt-3 space-y-3">
          {v.active ? (
            <>
              <p className="text-sm">Active since {v.activatedAt ? formatTime(v.activatedAt) : 'unknown'}.</p>
              {v.smtp.changedSinceActivation && <p className="text-sm text-amber-800">The SMTP settings changed after activation. Send a test email on the Alerts page to be sure codes still arrive.</p>}
              {v.lastFallback && (
                <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900" data-testid="otp-fallback-note">
                  The email could not be sent at {formatTime(v.lastFallback.at)} ({v.lastFallback.count} time{v.lastFallback.count === 1 ? '' : 's'} in total). Sign-in used the console code instead. Check the SMTP account.
                </p>
              )}
              {!offOpen && <button type="button" className="btn btn-secondary" onClick={() => { off.clear(); setOffOpen(true); }}>Turn off…</button>}
              {offOpen && (
                <ConfirmPanel title="Turn off the email code" phrase="TURN OFF EMAIL OTP" confirmLabel="Turn off" danger busy={off.busy} error={off.error} onCancel={() => setOffOpen(false)}
                  onConfirm={async (typed) => {
                    const r = await off.run(() => withStepUp(() => api<EmailOtpView>('POST', '/security/email-otp/deactivate', { confirm: typed })));
                    if (r) { setOffOpen(false); void state.reload(); }
                  }}>
                  Sign-in then uses the console code from the server instead of an email. This weakens the second possession proof.
                </ConfirmPanel>
              )}
            </>
          ) : v.blocked ? (
            <Blocked title={v.blocked.code === 'smtp_not_configured' ? 'An SMTP account is needed' : 'The SMTP account is not verified'} testId="email-otp-blocked">
              <p>{v.blocked.text}</p>
              <a className="mt-1 inline-block underline" href={v.blocked.page.startsWith('#') ? v.blocked.page : '#/alerts'}>Open the SMTP form (Alerts page)</a>
            </Blocked>
          ) : (
            <>
              {v.pendingActivation ? (
                <form
                  className="space-y-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const r = await confirm.run(() => withStepUp(() => api<EmailOtpView>('POST', '/security/email-otp/activation/confirm', { code })));
                    if (r) { setCode(''); void state.reload(); }
                  }}
                >
                  <Field label="Code from the email we just sent" hint={`Valid until ${formatTime(v.pendingActivation.expiresAt)}`}>
                    <CodeInput value={code} onChange={setCode} />
                  </Field>
                  <ErrorNote error={confirm.error} />
                  <button type="submit" className="btn btn-primary" disabled={confirm.busy || code.length < 6}>{confirm.busy && <Spinner />}Activate</button>
                </form>
              ) : (
                <p className="text-sm text-slate-600">We send a code to your owner email. Entering it proves you can read that mailbox before the sign-in depends on it.</p>
              )}
              <ErrorNote error={start.error} />
              <button type="button" className="btn btn-primary" disabled={start.busy}
                onClick={async () => {
                  const r = await start.run(() => withStepUp(() => api<{ expiresAt: string }>('POST', '/security/email-otp/activation/start', {})));
                  if (r) { setSent(r.expiresAt); void state.reload(); }
                }}>
                {start.busy && <Spinner />}{v.pendingActivation ? 'Send a new code' : 'Send activation code'}
              </button>
              {sent && !v.pendingActivation && <p className="text-xs text-slate-500">Code sent.</p>}
            </>
          )}
        </div>
      )}
    </section>
  );
}

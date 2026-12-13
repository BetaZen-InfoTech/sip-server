import { useState } from 'react';
import { api } from '../../api';
import { type WebAuthnCredentialView, type WebAuthnStatus } from '../../api-p15';
import { createCredential, describeWebAuthnError, webauthnSupported, type CreationOptionsJSON } from '../../auth/webauthn';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, LoadFailed, Loading, Spinner, formatTime } from '../../ui';
import { Blocked, ConfirmPanel, useAction, useLoad } from '../ops-common';

/** Security keys (WebAuthn): an additional second factor. The authenticator app stays required. */
export function SecurityKeysCard() {
  const state = useLoad<WebAuthnStatus>('/security/webauthn');
  const withStepUp = useStepUp();
  const reg = useAction();
  const ren = useAction();
  const del = useAction();
  const [name, setName] = useState('');
  const [removing, setRemoving] = useState<WebAuthnCredentialView | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const v = state.data;

  async function register() {
    const label = name.trim();
    if (!label || label.length > 60) return;
    const ok = await reg.run(
      () =>
        withStepUp(async () => {
          const options = await api<CreationOptionsJSON>('POST', '/security/webauthn/register/options', {});
          let credential;
          try {
            credential = await createCredential(options);
          } catch (e) {
            throw Object.assign(new Error(describeWebAuthnError(e)), { code: 'webauthn_browser' });
          }
          return api('POST', '/security/webauthn/register/verify', { name: label, credential });
        }),
      'Security key added.',
    );
    if (ok !== undefined) setName('');
    void state.reload();
  }

  return (
    <section className="card p-5" data-testid="security-keys-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Security keys</h2>
        {v && <Badge tone={v.credentials.length ? 'green' : 'gray'}>{v.credentials.length} registered</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">A hardware or phone security key can replace the authenticator app code at sign-in. The authenticator app stays enabled as a fallback.</p>
      {state.loading && !v && <Loading />}
      {!!state.error && !v && <LoadFailed error={state.error} onRetry={() => void state.reload()} />}
      {v && (
        <div className="mt-3 space-y-3">
          {!v.available && (
            <Blocked title="Security keys cannot be used on this address" testId="webauthn-blocked">
              {v.blockedReason ?? 'Open the panel at its https hostname with a production certificate (Domains & SSL).'}
            </Blocked>
          )}
          {v.credentials.length === 0 ? (
            <p className="text-sm text-slate-600" data-testid="webauthn-empty">No security key registered.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm" data-testid="webauthn-list">
              {v.credentials.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="font-medium">{c.name}</span>
                    <span className="ml-2 text-xs text-slate-500">added {formatTime(c.createdAt)}{c.lastUsedAt ? `, last used ${formatTime(c.lastUsedAt)}` : ', never used'}</span>
                  </span>
                  <span className="flex gap-1">
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setRenaming({ id: c.id, name: c.name })}>Rename</button>
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => { del.clear(); setRemoving(c); }}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {renaming && (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                const r = await ren.run(() => api('PATCH', `/security/webauthn/${renaming.id}`, { name: renaming.name.trim() }));
                if (r !== undefined) { setRenaming(null); void state.reload(); }
              }}
            >
              <Field label="New name"><input className="input" maxLength={60} value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} /></Field>
              <button type="submit" className="btn btn-primary mb-4" disabled={ren.busy || !renaming.name.trim()}>Save</button>
              <button type="button" className="btn btn-secondary mb-4" onClick={() => setRenaming(null)}>Cancel</button>
            </form>
          )}
          <ErrorNote error={ren.error} />
          {removing && (
            <ConfirmPanel title={`Remove "${removing.name}"?`} confirmLabel="Remove" danger busy={del.busy} error={del.error} onCancel={() => setRemoving(null)}
              onConfirm={async () => {
                const r = await del.run(() => withStepUp(() => api('DELETE', `/security/webauthn/${removing.id}`)));
                if (r !== undefined) { setRemoving(null); void state.reload(); }
              }}>
              You can still sign in with the authenticator app.
            </ConfirmPanel>
          )}
          {v.available && webauthnSupported() && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void register(); }}>
              <Field label={'Name for the new key (for example "YubiKey blue")'}><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <button type="submit" className="btn btn-primary mb-4" disabled={reg.busy || !name.trim()}>{reg.busy && <Spinner />}Add security key</button>
            </form>
          )}
          {v.available && !webauthnSupported() && <p className="text-sm text-amber-800">This browser does not support security keys.</p>}
          <ErrorNote error={reg.error} />
          {reg.done && <p className="text-sm text-emerald-700" role="status">{reg.done}</p>}
        </div>
      )}
    </section>
  );
}

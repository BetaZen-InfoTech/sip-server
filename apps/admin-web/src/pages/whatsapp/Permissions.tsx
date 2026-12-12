import { useState, type FormEvent } from 'react';
import { E164_RE, metaApi, type MetaConnectionView, type MetaPermissionView } from '../../api-meta';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';

const TONE: Record<MetaPermissionView['status'], 'green' | 'amber' | 'red' | 'gray'> = {
  permanent: 'green',
  temporary: 'green',
  no_permission: 'gray',
  expired: 'amber',
  rejected: 'red',
  revoked: 'red',
};

const STATUSES: MetaPermissionView['status'][] = ['permanent', 'temporary', 'expired', 'rejected', 'revoked', 'no_permission'];

/** Call permissions of WhatsApp users (from signed Meta webhooks or live checks) and a test request. */
export function Permissions({ c }: { c: MetaConnectionView }) {
  const withStepUp = useStepUp();
  const [status, setStatus] = useState('');
  const [pages, setPages] = useState<string[]>([]); // cursors of the pages already passed
  const cursor = pages[pages.length - 1];
  const { data, error, loading, reload } = useResource(() => metaApi.permissions(c.id, { cursor, limit: 25, status: status || undefined }), [c.id, status, cursor]);
  const del = useAction();
  const req = useAction();
  const [to, setTo] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [toError, setToError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function send(e: FormEvent) {
    e.preventDefault();
    setSent(null);
    if (!E164_RE.test(to.trim())) {
      setToError('Enter the WhatsApp number in international form, for example +919800000000.');
      return;
    }
    setToError(null);
    if (!window.confirm(`Send a WhatsApp call permission request to ${to.trim()}? Meta allows 1 request per 24 hours and 2 per 7 days for each user, and it only works inside the 24-hour customer service window.`)) return;
    const r = await req.run(() => metaApi.requestPermission(c.id, { to: to.trim(), kind: 'interactive', ...(bodyText.trim() ? { bodyText: bodyText.trim() } : {}) }));
    if (r) {
      setSent(`Request sent${r.metaMessageId ? ' (Meta message accepted)' : ''}. The user's answer arrives by webhook.`);
      setTo('');
    }
  }

  async function remove(p: MetaPermissionView) {
    if (!window.confirm(`Delete the stored call permission of ${p.waId}? This only removes it here (privacy deletion); it does not change anything at Meta.`)) return;
    const ok = await del.run(async () => {
      await withStepUp(() => metaApi.removePermission(c.id, p.waId.replace(/\D/g, '')));
      return true;
    });
    if (ok) await reload(true);
  }

  return (
    <div className="space-y-5" data-testid="meta-permissions">
      <p className="text-sm text-slate-600">
        Business-initiated calls need the user's call permission. Permissions arrive from Meta webhooks (the user answers a permission request). Temporary
        permissions last 7 days and Meta sends no event when they expire; they are treated as expired here. After 4 unanswered calls in a row Meta revokes the
        permission.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="label">Status</span>
          <select
            className="input"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPages([]);
            }}
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ErrorNote error={del.error} />
      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <LoadFailed error={error} onRetry={() => void reload()} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState testId="meta-permissions-empty">No call permissions recorded yet. They appear after a WhatsApp user answers a permission request.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm" data-testid="meta-permissions-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">WhatsApp user</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Expires</th>
                <th className="pr-3">Source</th>
                <th className="pr-3">Unanswered</th>
                <th className="pr-3">Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((p) => (
                <tr key={p.waId} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3 font-mono text-xs">{p.waId}</td>
                  <td className="pr-3">
                    <Badge tone={TONE[p.status]}>{p.status}</Badge>
                  </td>
                  <td className="pr-3 text-xs">{p.expiresAt ? formatTime(p.expiresAt) : '—'}</td>
                  <td className="pr-3 text-xs">{p.source}</td>
                  <td className="pr-3 text-xs">{p.consecutiveUnanswered}</td>
                  <td className="pr-3 text-xs">{formatTime(p.updatedAt)}</td>
                  <td className="text-right">
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={del.busy} aria-label={`Delete permission ${p.waId}`} onClick={() => void remove(p)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {data && (pages.length > 0 || data.nextCursor) && (
        <div className="flex gap-2">
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={pages.length === 0} onClick={() => setPages(pages.slice(0, -1))}>
            Previous
          </button>
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={!data.nextCursor} onClick={() => data.nextCursor && setPages([...pages, data.nextCursor])}>
            Next
          </button>
        </div>
      )}

      <form onSubmit={send} className="border-t border-slate-100 pt-4" aria-label="Send call permission request">
        <h3 className="font-medium">Send a permission request (test)</h3>
        <p className="mb-3 mt-1 text-xs text-slate-500">
          Sends an interactive "call permission" message from {c.businessNumber}. It only works inside the customer service window (the user wrote to you in the last 24
          hours). Use your own WhatsApp number to test the whole path.
        </p>
        <ErrorNote error={req.error} />
        {toError && (
          <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {toError}
          </div>
        )}
        {sent && (
          <p className="mb-3 text-sm text-emerald-700" role="status">
            {sent}
          </p>
        )}
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="User's WhatsApp number (E.164)">
            <input className="input font-mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="+919800000000" required />
          </Field>
          <Field label="Message text (optional)" hint="Shown above the permission buttons, 1024 characters at most.">
            <input className="input" value={bodyText} maxLength={1024} onChange={(e) => setBodyText(e.target.value)} />
          </Field>
        </div>
        <SubmitButton busy={req.busy} className="btn btn-primary">
          Send permission request
        </SubmitButton>
      </form>
    </div>
  );
}

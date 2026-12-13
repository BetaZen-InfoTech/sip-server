import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../../api';
import { netApi, type NetChangeView } from '../../api-network';
import { ErrorNote, Spinner } from '../../ui';
import { useLoad } from '../ops-common';
import { NetStatus } from './net-common';

/**
 * Shown on every network page while a staged change waits for confirmation. The server undoes the change by itself at
 * the deadline (helper-side timer); this banner lets the owner confirm from a working session or roll back now.
 */
export function PendingChangeBanner({ onSettled }: { onSettled?: () => void }) {
  const q = useLoad<{ items: NetChangeView[] }>('/network/changes?limit=5', 4000);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState<null | 'confirm' | 'rollback'>(null);
  const [error, setError] = useState<unknown>(null);
  const settledSeen = useRef<string | null>(null);

  const mounted = useRef(true);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    mounted.current = true;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      mounted.current = false;
      clearInterval(t);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, []);

  const items = q.data?.items ?? [];
  const pending = items.find((c) => c.state === 'awaiting_confirmation' || c.state === 'staging') ?? null;
  const last = items.find((c) => c.state === 'rolled_back' || c.state === 'failed') ?? null;

  useEffect(() => {
    if (!q.data || pending) return;
    const newest = items[0];
    if (newest && settledSeen.current !== null && settledSeen.current !== newest.id + newest.state) onSettled?.();
    settledSeen.current = newest ? newest.id + newest.state : '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, pending?.id]);

  async function act(kind: 'confirm' | 'rollback', c: NetChangeView, retry = 0): Promise<void> {
    setBusy(kind);
    setError(null);
    try {
      await (kind === 'confirm' ? netApi.confirm(c.id) : netApi.rollback(c.id));
      await q.reload();
      if (!mounted.current) return;
      onSettled?.();
      setBusy(null);
    } catch (e) {
      if (!mounted.current) return;
      // The helper may be finishing another job: retry the confirmation every 3 s until shortly before the deadline.
      const deadline = c.deadline ? new Date(c.deadline).getTime() : 0;
      if (kind === 'confirm' && e instanceof ApiFailure && e.code === 'busy' && Date.now() < deadline - 15_000 && retry < 20) {
        retryTimer.current = setTimeout(() => void act(kind, c, retry + 1), 3000);
        return;
      }
      setError(e);
      setBusy(null);
    }
  }

  if (q.error && !q.data) {
    return (
      <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="pending-change-unknown">
        The status of pending network changes could not be read. A staged change may still be waiting for confirmation and will be rolled back automatically at its deadline.{' '}
        <button type="button" className="underline" onClick={() => void q.reload()}>Retry</button>
      </div>
    );
  }
  if (!pending) {
    if (!last || last.finishedAt === null || Date.now() - new Date(last.finishedAt).getTime() > 3600_000) return null;
    return (
      <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="last-change">
        <NetStatus status={last.state} /> <span className="ml-1">{last.summary}</span>
        {last.rolledBackBy && <span> Rolled back by {last.rolledBackBy.replace('_', ' ')}.</span>}
        {last.error && <span> {last.error}</span>}
      </div>
    );
  }
  const left = pending.deadline ? Math.max(0, Math.round((new Date(pending.deadline).getTime() - now) / 1000)) : null;
  return (
    <div className="mb-4 rounded-lg border-2 border-amber-400 bg-amber-50 p-4" role="status" data-testid="pending-change">
      <div className="flex flex-wrap items-center gap-3">
        <NetStatus status={pending.state} />
        <span className="text-sm font-medium text-amber-900">{pending.summary}</span>
        {left !== null && (
          <span className="font-mono text-lg font-semibold text-amber-900" data-testid="countdown">
            {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-amber-900">
        {pending.state === 'staging'
          ? 'Applying on the server and checking that SSH and the default route are unchanged.'
          : 'If you can still use this page, the change did not lock you out: confirm it. Otherwise the server undoes it automatically when the time runs out.'}
      </p>
      <ErrorNote error={error} />
      {pending.state === 'awaiting_confirmation' && (
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" disabled={busy !== null} onClick={() => void act('confirm', pending)}>
            {busy === 'confirm' && <Spinner />} Confirm and keep
          </button>
          <button className="btn btn-secondary" disabled={busy !== null} onClick={() => void act('rollback', pending)}>
            {busy === 'rollback' && <Spinner />} Roll back now
          </button>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { api, type RecordingEncryptionView, type RecordingView } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Spinner, formatTime } from '../../ui';

/** How one recording is stored (ADR-123). Nothing is shown while it is being recorded, or after it was deleted. */
export function StoredBadge({ recording: r }: { recording: RecordingView }) {
  const e = r.encryption;
  if (!e) return <>-</>;
  return (
    <div data-testid={`recording-encryption-${r.id}`}>
      {e.state === 'encrypted' && <Badge tone="green">encrypted</Badge>}
      {e.state === 'pending' && <Badge tone="amber">waiting for encryption</Badge>}
      {e.state === 'plain' && <Badge tone="gray">not encrypted</Badge>}
      {e.state === 'missing' && <Badge tone="red">file missing</Badge>}
      {e.state === 'encrypted' && e.plainCopy && <div className="mt-1 text-xs text-amber-800">the unencrypted copy is still to be removed</div>}
      {e.error && <div className="mt-1 max-w-xs text-xs text-red-600">{e.error}</div>}
    </div>
  );
}

/** Counts, problems and the conversion of recordings made before encryption was introduced. */
export function RecordingEncryptionCard({ onChanged }: { onChanged: () => void }) {
  const withStepUp = useStepUp();
  const [v, setV] = useState<RecordingEncryptionView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setV(await api<RecordingEncryptionView>('GET', '/recordings/encryption'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const running = v?.conversion?.state === 'running';
  const moving = running || (v != null && v.pending + v.plainCopies > 0);
  useEffect(() => {
    if (!moving) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [moving, load]);

  async function control(action: 'start' | 'pause') {
    setBusy(true);
    setError(null);
    try {
      setV(await withStepUp(() => api<RecordingEncryptionView>('POST', '/recordings/encryption/conversion', { action })));
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const c = v?.conversion ?? null;
  const total = c ? Math.max(c.total, v!.plain) : 0;
  const done = total - (v?.plain ?? 0);
  return (
    <section className="card p-5" data-testid="recording-encryption">
      <h2 className="font-medium">Encryption of stored recordings</h2>
      <p className="mt-1 text-xs text-slate-500">
        A recording is written unencrypted while the call runs, and encrypted as soon as it is finished. Recordings made before this was introduced stay as they are until you convert them.
      </p>
      <div className="mt-3">
        <ErrorNote error={error} />
      </div>
      {!v ? (
        error == null && <Spinner />
      ) : (
        <>
          {v.problem && (
            <p className="mb-3 text-sm text-red-700" role="alert">
              Recordings are not being encrypted: {v.problem}
            </p>
          )}
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[16rem_1fr]">
            <dt className="font-medium">Encrypted</dt>
            <dd>{v.encrypted}</dd>
            <dt className="font-medium">Waiting for encryption</dt>
            <dd>{v.pending}</dd>
            <dt className="font-medium">Not encrypted (older)</dt>
            <dd>{v.plain}</dd>
            {v.missing > 0 && (
              <>
                <dt className="font-medium">File missing</dt>
                <dd>
                  <Badge tone="red">{v.missing}</Badge>
                </dd>
              </>
            )}
            {v.plainCopies > 0 && (
              <>
                <dt className="font-medium">Unencrypted copies to remove</dt>
                <dd>
                  {v.plainCopies}
                  {v.heldByBackup && ' (kept until the running backup is finished)'}
                </dd>
              </>
            )}
            {v.orphanFiles > 0 && (
              <>
                <dt className="font-medium">Files without a recording</dt>
                <dd>{v.orphanFiles} (kept on the server, for example after a restore without the database)</dd>
              </>
            )}
            {v.keyVersions.length > 0 && (
              <>
                <dt className="font-medium">Master key versions in use</dt>
                <dd>
                  {v.keyVersions.join(', ')} (current: {v.currentKeyVersion})
                </dd>
              </>
            )}
          </dl>

          {c && (
            <div className="mt-3 text-sm" data-testid="recording-conversion">
              <div>
                {c.state === 'running' ? 'Converting older recordings' : c.state === 'paused' ? 'Conversion paused' : 'Conversion finished'}: {done} of {total} processed
                {c.finishedAt && `, ${formatTime(c.finishedAt)}`}
              </div>
              {c.state !== 'done' && <progress className="mt-1 w-full max-w-md" max={Math.max(1, total)} value={done} aria-label="Conversion progress" />}
              {c.problem && <p className="mt-1 text-amber-800">{c.problem}</p>}
            </div>
          )}

          {v.errorCount > 0 && (
            <div className="mt-3 text-sm" data-testid="recording-encryption-errors">
              <p className="font-medium text-red-700">{v.errorCount === 1 ? '1 recording needs attention' : `${v.errorCount} recordings need attention`}</p>
              <ul className="mt-1 list-disc pl-5 text-xs text-slate-700">
                {v.errors.map((e) => (
                  <li key={e.id}>
                    {formatTime(e.startedAt)}: {e.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(v.plain > 0 || running) && (
            <div className="mt-3">
              <button type="button" className="btn btn-secondary" disabled={busy || (!running && !v.available)} onClick={() => void control(running ? 'pause' : 'start')}>
                {busy && <Spinner />}
                {running ? 'Pause conversion' : c?.state === 'paused' ? 'Resume conversion' : 'Encrypt older recordings'}
              </button>
              <p className="mt-1 text-xs text-slate-500">
                Runs in the background, slower while calls are live, and continues after a restart. Each unencrypted file is removed only after its encrypted copy was read back and compared.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

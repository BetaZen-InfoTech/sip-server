import { useState } from 'react';
import { bzAdmin, BZ_RESYNC_RESOURCES, type BzOperation, type BzSyncLog, type BzSyncOverview } from '../../../api-bizenly';
import { Badge, ErrorNote, formatTime } from '../../../ui';
import { DataTable, FilterSelect } from '../../../table';
import { ConfirmPanel, Info, LoadMore, Section, Stat, useAction, useLoad, usePaged, Gate } from '../../ops-common';
import { OperationProgress } from '../OperationProgress';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const RESULT_TONE = { ok: 'green', drift: 'amber', failed: 'red' } as const;

function counts(c: Record<string, number>): string {
  const e = Object.entries(c).filter(([, v]) => v !== 0);
  return e.length ? e.map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(', ') : '';
}

/** Change-feed state, lag, the log of snapshots/reconciles/resyncs, and the two repair tools. */
export default function Synchronization({ appId }: SectionProps) {
  const sync = useLoad<BzSyncOverview>(`/bizenly/${appId}/sync`, 10000);
  const [kind, setKind] = useState('');
  const [result, setResult] = useState('');
  const logs = usePaged<BzSyncLog>(`/bizenly/${appId}/sync/logs`, { kind, result, limit: 25 });
  const rec = useAction();
  const rs = useAction();
  const [panel, setPanel] = useState<'reconcile' | 'resync' | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [op, setOp] = useState<BzOperation | null>(null);
  const [recResult, setRecResult] = useState<Awaited<ReturnType<typeof bzAdmin.reconcile>> | null>(null);

  async function reconcile() {
    const r = await rec.run(() => bzAdmin.reconcile(appId));
    if (r) {
      setRecResult(r);
      setPanel(null);
      void sync.refresh();
      void logs.reload();
    }
  }
  async function resync() {
    const r = await rs.run(() => bzAdmin.resync(appId, { ...(picked.length ? { resources: picked } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }));
    if (r) {
      setOp(r.operation);
      setPanel(null);
    }
  }
  const reasonTooLong = reason.length > 200;

  return (
    <div className="space-y-4" data-testid="bizenly-sync">
      <SectionHeader
        title="Synchronization"
        help={
          <>
            <p>Bizenly keeps its copy of workstations, DIDs, channels and endpoints up to date by reading a numbered change feed (and webhook events). <strong>Lag</strong> is how many changes Bizenly has not read yet; <strong>stale</strong> means it has not read for a long time.</p>
            <p><strong>Reconcile</strong> compares this controller's records with each other and repairs what it safely can; it never deletes data. <strong>Manual resync</strong> asks Bizenly to read a full snapshot again by emitting a resync event; it runs as an operation you can watch. Whether Bizenly then really reads the snapshot is visible below once it does.</p>
          </>
        }
        actions={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setPanel('reconcile')} disabled={rec.busy} data-testid="sync-reconcile-button">
              Reconcile
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setPanel('resync')} disabled={rs.busy} data-testid="sync-resync-button">
              Manual resync
            </button>
          </>
        }
      />
      <Gate state={sync}>
        {(s) => (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="sync-status">
              <Stat label="Latest change" value={`#${s.status.latestSeq}`} sub={s.status.lastChangesAt ? formatTime(s.status.lastChangesAt) : 'no changes yet'} />
              <Stat label="Bizenly has read up to" value={s.status.lastCursor === null ? 'nothing yet' : `#${s.status.lastCursor}`} />
              <Stat label="Lag" value={s.status.lag === null ? 'unknown' : `${s.status.lag} changes`} tone={s.status.stale ? 'warning' : undefined} sub={s.status.stale ? 'stale: Bizenly has not read for a long time' : 'up to date or reading'} />
              <Stat label="Last snapshot" value={s.status.lastSnapshotAt ? formatTime(s.status.lastSnapshotAt) : 'never'} sub={`changes are kept ${s.status.retentionDays} days`} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="sync-flags">
              {s.status.stale ? <Badge tone="amber">stale</Badge> : <Badge tone="green">not stale</Badge>}
              {s.status.lastReconcile ? (
                <>
                  <span>Last reconcile {formatTime(s.status.lastReconcile.at)}</span>
                  <Badge tone={RESULT_TONE[s.status.lastReconcile.result]}>{s.status.lastReconcile.result}</Badge>
                  {s.status.lastReconcile.detail && <span className="text-slate-600">{s.status.lastReconcile.detail}</span>}
                </>
              ) : (
                <span className="text-slate-600">No reconcile has run yet.</span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              First token {s.bootstrap.firstTokenAt ? formatTime(s.bootstrap.firstTokenAt) : 'none'}; first capabilities call {s.bootstrap.firstCapabilitiesAt ? formatTime(s.bootstrap.firstCapabilitiesAt) : 'none'}; first snapshot{' '}
              {s.bootstrap.firstSnapshotAt ? formatTime(s.bootstrap.firstSnapshotAt) : 'none'}.
            </p>
          </>
        )}
      </Gate>

      {panel === 'reconcile' && (
        <ConfirmPanel title="Run a reconcile now?" confirmLabel="Reconcile" busy={rec.busy} error={rec.error} onConfirm={() => void reconcile()} onCancel={() => setPanel(null)} testId="sync-reconcile-confirm">
          Compares this application's workstations, DIDs, channel allocations and endpoints and repairs inconsistencies that can be repaired safely. Nothing is deleted. The result is logged below.
        </ConfirmPanel>
      )}
      {panel === 'resync' && (
        <ConfirmPanel title="Ask Bizenly to resynchronise?" confirmLabel="Start resync" busy={rs.busy} error={rs.error} onConfirm={() => void resync()} onCancel={() => setPanel(null)} testId="sync-resync-confirm">
          <p>An "integration.resync.requested" event is sent so Bizenly reads fresh snapshots. Choose the resources, or none to resynchronise everything.</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {BZ_RESYNC_RESOURCES.map((r) => (
              <label key={r} className="flex items-center gap-1 text-sm">
                <input type="checkbox" checked={picked.includes(r)} onChange={(e) => setPicked(e.target.checked ? [...picked, r] : picked.filter((x) => x !== r))} data-testid={`sync-res-${r}`} />
                {r.replace(/_/g, ' ')}
              </label>
            ))}
          </div>
          <label className="mt-2 block">
            <span className="label">Reason (optional, up to 200 characters)</span>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={reasonTooLong} data-testid="sync-reason" />
          </label>
          {reasonTooLong && <p className="text-xs text-rose-700">The reason is too long ({reason.length}/200).</p>}
        </ConfirmPanel>
      )}
      {op && <OperationProgress appId={appId} operation={op} onFinished={() => { void logs.reload(); void sync.refresh(); }} testId="sync-operation" />}
      {recResult && (
        <Info tone={recResult.result === 'ok' ? 'info' : 'warn'} testId="sync-reconcile-result">
          Reconcile finished with result <strong>{recResult.result}</strong> at {formatTime(recResult.at)}.{' '}
          {Object.keys(recResult.repaired).length > 0 ? `Repaired: ${counts(recResult.repaired) || 'nothing'}. ` : 'Nothing needed repair. '}
          {recResult.reported.length > 0 && (
            <ul className="mt-1 list-inside list-disc">
              {recResult.reported.map((r, i) => (
                <li key={`${r.code}-${i}`}>
                  <span className="font-mono text-xs">{r.code}</span> {r.message}
                </li>
              ))}
            </ul>
          )}
        </Info>
      )}
      <ErrorNote error={sync.error} />

      <Section
        title="Synchronization log"
        testId="sync-log-section"
        actions={
          <>
            <FilterSelect label="Kind" value={kind} onChange={setKind} options={['snapshot', 'reconcile', 'resync', 'failure'].map((v) => ({ value: v, label: v }))} />
            <FilterSelect label="Result" value={result} onChange={setResult} options={['ok', 'drift', 'failed'].map((v) => ({ value: v, label: v }))} />
          </>
        }
      >
        {logs.error && !logs.items ? (
          <ErrorNote error={logs.error} />
        ) : logs.loading && !logs.items ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <>
            <DataTable
              testId="bizenly-sync-table"
              rows={logs.items ?? []}
              rowKey={(r) => r.id}
              empty="No synchronization activity matches these filters yet."
              columns={[
                { id: 'at', header: 'Time', cell: (r) => formatTime(r.at) },
                { id: 'kind', header: 'Kind', cell: (r) => r.kind },
                { id: 'result', header: 'Result', cell: (r) => <Badge tone={RESULT_TONE[r.result]}>{r.result}</Badge> },
                { id: 'resource', header: 'Resource', cell: (r) => r.resource ?? '-', hideBelow: 'sm' },
                { id: 'detail', header: 'Detail', cell: (r) => <span className="text-slate-600">{[r.detail, counts(r.counts)].filter(Boolean).join(' | ') || '-'}</span> },
                { id: 'actor', header: 'By', cell: (r) => r.actor.type, hideBelow: 'md' },
              ]}
            />
            <LoadMore hasMore={logs.hasMore} onMore={() => void logs.loadMore()} busy={logs.more.busy} error={logs.more.error} />
          </>
        )}
      </Section>
    </div>
  );
}

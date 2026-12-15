import { useState } from 'react';
import { bzDids, type BzOperation, type BzReleasedDid } from '../../../api-bizenly';
import { OperationProgress } from '../OperationProgress';
import { useStepUp } from '../../../StepUp';
import { DataTable, type Column } from '../../../table';
import { Badge, ErrorNote, formatTime } from '../../../ui';
import { useAction } from '../../applications/hooks';
import { ConfirmPanel } from '../../ops-common';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';
import { AllocationBadge, Countdown, DidDetailPanel, label, ListGate, PageBar, ProviderBadge, useOffsetList } from '../did-common';

const STATES = ['all', 'release_pending', 'quarantined', 'released', 'retired'] as const;
const STATE_HELP: Record<string, string> = {
  release_pending: 'Waiting for live calls to end or for cleanup to finish. No new calls are accepted.',
  quarantined: 'Held back for the quarantine period so a late call or stale routing cannot reach the next holder.',
  released: 'Free of any holder. It becomes available again once it is enabled and provider-active.',
  retired: 'Permanently taken out of service (disconnected at the operator).',
};
const JOB_TONE: Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = { completed: 'green', failed: 'red', cancelled: 'gray', quarantined: 'amber', waiting_calls: 'amber', cleaning: 'blue', requested: 'blue' };

type Pending = { kind: 'force' | 'retire'; did: BzReleasedDid } | null;

/** Released numbers by stage: release pending, quarantined (with countdown), released and retired; owner actions force-available and retire. */
export default function ReleasedDids({ appId }: SectionProps) {
  const [state, setState] = useState<(typeof STATES)[number]>('all');
  const list = useOffsetList((q) => bzDids.released(appId, q), { state: state === 'all' ? '' : state }, 25);
  const [pending, setPending] = useState<Pending>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const act = useAction();
  const withStepUp = useStepUp();
  const [reason, setReason] = useState('');

  const [op, setOp] = useState<BzOperation | null>(null);
  const control = async (d: BzReleasedDid, action: 'retry' | 'force' | 'cancel') => {
    const r = await act.run(() => withStepUp(() => bzDids.releaseControl(appId, d.id ?? d.number, action)));
    if (r) {
      setOp(r.operation);
      setNotice(`${d.number}: release ${action === 'cancel' ? 'cancelled' : action === 'force' ? 'forced' : 'retried'}.`);
      void list.reload(true);
    }
  };
  const canForce = (d: BzReleasedDid) => ['quarantined', 'released', 'retired'].includes(d.allocationStatus);
  const canRetire = (d: BzReleasedDid) => ['available', 'quarantined', 'released'].includes(d.allocationStatus);

  const columns: Column<BzReleasedDid>[] = [
    {
      id: 'number',
      header: 'Number',
      cell: (d) => (
        <button type="button" className="font-mono font-medium text-sky-700 underline" onClick={() => setSelected(d.id ?? d.number)} data-testid={`released-open-${d.number}`}>
          {d.number}
        </button>
      ),
    },
    {
      id: 'status',
      header: 'Stage',
      cell: (d) => (
        <div>
          <AllocationBadge value={d.allocationStatus} />
          <span className="mt-1 block text-[11px] text-slate-500">
            provider <ProviderBadge value={d.providerStatus} />
          </span>
          {STATE_HELP[d.allocationStatus] && <span className="mt-1 block max-w-xs text-[11px] text-slate-500">{STATE_HELP[d.allocationStatus]}</span>}
        </div>
      ),
    },
    {
      id: 'quarantine',
      header: 'Quarantine',
      cell: (d) =>
        d.quarantine ? (
          <div className="text-xs">
            {d.quarantine.endedAt ? (
              <>
                ended {formatTime(d.quarantine.endedAt)} <span className="text-slate-500">({d.quarantine.outcome ?? 'ended'})</span>
              </>
            ) : (
              <>
                ends in <Countdown until={d.quarantine.until} endedLabel="over, waiting for the sweeper" />
              </>
            )}
            {d.quarantine.reason && <span className="block text-slate-500">{d.quarantine.reason}</span>}
          </div>
        ) : d.quarantineUntil ? (
          <Countdown until={d.quarantineUntil} />
        ) : (
          <span className="text-slate-400">-</span>
        ),
    },
    {
      id: 'job',
      header: 'Release job',
      hideBelow: 'sm',
      cell: (d) =>
        d.releaseJob ? (
          <div className="text-xs">
            <Badge tone={JOB_TONE[d.releaseJob.state] ?? 'gray'}>{label(d.releaseJob.state)}</Badge>
            <span className="block text-slate-500">policy {d.releaseJob.activeCalls}</span>
            {d.releaseJob.waitDeadline && d.releaseJob.state === 'waiting_calls' && (
              <span className="block">
                gives up in <Countdown until={d.releaseJob.waitDeadline} />
              </span>
            )}
            {d.releaseJob.error && <span className="block text-rose-700">{d.releaseJob.error.message}</span>}
          </div>
        ) : (
          <span className="text-slate-400">-</span>
        ),
    },
    {
      id: 'last',
      header: 'Last holder',
      hideBelow: 'md',
      cell: (d) =>
        d.lastAssignment ? (
          <span className="text-xs">
            {d.lastAssignment.workstationId ?? 'application level'}
            <span className="block text-slate-500">
              {formatTime(d.lastAssignment.startedAt)} - {d.lastAssignment.endedAt ? formatTime(d.lastAssignment.endedAt) : 'open'}
              {d.lastAssignment.endReason ? ` (${label(d.lastAssignment.endReason)})` : ''}
            </span>
          </span>
        ) : (
          <span className="text-slate-400">-</span>
        ),
    },
    {
      id: 'actions',
      header: 'Owner actions',
      cell: (d) => (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={!canForce(d)} title={canForce(d) ? undefined : 'Only quarantined, released or retired numbers can be forced available.'} onClick={() => { setReason(''); setPending({ kind: 'force', did: d }); }} data-testid={`released-force-${d.number}`}>
            Force available
          </button>
          {d.releaseJob && ['requested', 'waiting_calls', 'cleaning', 'failed'].includes(d.releaseJob.state) && (
            <>
              {d.releaseJob.state === 'failed' && (
                <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} title="Run the failed release again" onClick={() => void control(d, 'retry')} data-testid={`released-retry-${d.number}`}>
                  Retry release
                </button>
              )}
              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} title="Hang up the live calls on the number and finish the release now" onClick={() => void control(d, 'force')} data-testid={`released-terminate-${d.number}`}>
                Force release
              </button>
              {!d.releaseJob.stepsDone.includes('cleaned') && (
                <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} title="Stop the release: the number returns to assigned" onClick={() => void control(d, 'cancel')} data-testid={`released-cancel-${d.number}`}>
                  Cancel release
                </button>
              )}
            </>
          )}
          <button type="button" className="btn btn-danger px-2 py-1 text-xs" disabled={!canRetire(d)} title={canRetire(d) ? undefined : 'Assigned or release-pending numbers cannot be retired.'} onClick={() => { setReason(''); setPending({ kind: 'retire', did: d }); }} data-testid={`released-retire-${d.number}`}>
            Retire
          </button>
        </div>
      ),
    },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-released-dids">
      <SectionHeader
        title="Released DIDs"
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void list.reload()} data-testid="released-refresh">
            Refresh
          </button>
        }
        help={
          <>
            <p>
              A released number passes through <strong>release pending</strong> (calls drain or are ended, routing is removed), <strong>quarantined</strong> (held for the quarantine period set in Permissions) and then becomes available again
              automatically if it is enabled and provider-active. <strong>Retired</strong> numbers are permanently out of service.
            </p>
            <p>
              <strong>Force available</strong> skips the rest of a quarantine; use it only when you are sure no call or stale routing can still reach the previous holder. <strong>Retire</strong> marks the number disconnected: it does not cancel the
              subscription, which you must do at the operator. Both need fresh two-factor confirmation and are recorded in the audit log.
            </p>
          </>
        }
      />
      {notice && (
        <p className="mb-3 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="released-notice">
          {notice}
        </p>
      )}
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" data-testid="released-states">
        {STATES.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={state === s} className={`btn ${state === s ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setState(s)} data-testid={`released-state-${s}`}>
            {s === 'all' ? 'All' : label(s)}
          </button>
        ))}
      </div>

      {pending && (
        <ConfirmPanel
          title={pending.kind === 'force' ? `Force ${pending.did.number} available` : `Retire ${pending.did.number}`}
          confirmLabel={pending.kind === 'force' ? 'Force available' : 'Retire number'}
          danger={pending.kind === 'retire'}
          phrase={pending.kind === 'retire' ? pending.did.number : undefined}
          busy={act.busy}
          error={act.error}
          testId="released-confirm"
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const p = pending;
            const body = { confirm: true as const, ...(reason.trim() ? { reason: reason.trim() } : {}) };
            const ref = p.did.id ?? p.did.number;
            void act.run(() => withStepUp(() => (p.kind === 'force' ? bzDids.forceAvailable(appId, ref, body) : bzDids.retire(appId, ref, body)))).then((r) => {
              if (r) {
                setPending(null);
                setNotice(p.kind === 'force' ? `${p.did.number} is available again.` : `${p.did.number} was retired.`);
                void list.reload(true);
              }
            });
          }}
        >
          {pending.kind === 'force' ? (
            <p>The quarantine ends now and the number can be offered to applications again right away. Confirm that no call or routing of the previous holder can still reach it.</p>
          ) : (
            <p>The number is taken out of service permanently and its provider status becomes disconnected. Cancel the subscription at the operator separately; the controller cannot do that.</p>
          )}
          <label className="mt-2 block">
            <span className="label">Reason (optional)</span>
            <input className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} data-testid="released-reason" />
          </label>
        </ConfirmPanel>
      )}

      {!pending && <ErrorNote error={act.error} />}
      {op && <OperationProgress appId={appId} operation={op} />}

      {selected && <DidDetailPanel appId={appId} didRef={selected} onClose={() => setSelected(null)} />}

      <ListGate list={list} empty="No released number for this stage. Numbers appear here after an assignment is released.">
        {(rows) => (
          <>
            <DataTable rows={rows} columns={columns} rowKey={(d) => d.id ?? d.number} testId="bizenly-released-dids-table" empty="No numbers." />
            <PageBar list={list} />
          </>
        )}
      </ListGate>
    </section>
  );
}

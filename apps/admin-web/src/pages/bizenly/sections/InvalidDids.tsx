import { useState } from 'react';
import { bzDids, type BzDidVerify, type BzInvalidDid, type BzOperation, type BzRecommendedDid } from '../../../api-bizenly';
import { useStepUp } from '../../../StepUp';
import { DataTable, type Column } from '../../../table';
import { ErrorNote, formatTime, Loading, Spinner } from '../../../ui';
import { useAction, useResource } from '../../applications/hooks';
import { SectionHeader } from '../common';
import { OperationProgress } from '../OperationProgress';
import type { SectionProps } from '../types';
import { FAILURE_CLASS_HELP, HealthBadge, label, ListGate, PageBar, StatusTrio, useOffsetList } from '../did-common';

function VerifyResult({ r }: { r: BzDidVerify }) {
  return (
    <div className="mt-2 rounded border border-slate-200 bg-white p-3 text-xs" data-testid="did-verify-result">
      <p>
        Checked {formatTime(r.at)}: health <strong>{r.result.state}</strong>
        {r.result.failureClass ? `, ${label(r.result.failureClass)}` : ''}; operational status <strong>{label(r.operationalStatus)}</strong>. No test call was placed.
      </p>
      <ul className="mt-1 space-y-0.5">
        {r.checks.map((c) => (
          <li key={c.name} className={c.ok ? 'text-emerald-700' : 'text-rose-700'}>
            {c.ok ? 'pass' : 'fail'}: {label(c.name)} {c.detail && <span className="text-slate-500">- {c.detail}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReplacePanel({ appId, did, onClose, onChanged }: { appId: string; did: BzInvalidDid; onClose: () => void; onChanged: () => void }) {
  const ref = did.id ?? did.number;
  const rec = useResource(() => bzDids.recommend(appId, ref), [appId, ref]);
  const act = useAction();
  const withStepUp = useStepUp();
  const [choice, setChoice] = useState('');
  const [policy, setPolicy] = useState<'wait' | 'terminate'>('wait');
  const [confirm, setConfirm] = useState(false);
  const [op, setOp] = useState<BzOperation | null>(null);
  const items: BzRecommendedDid[] = rec.data?.items ?? [];
  const chosen = items.find((i) => i.id === choice);

  return (
    <div className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-4" data-testid="did-replace-panel">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">
          Replace <span className="font-mono">{did.number}</span>
        </h3>
        <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="mt-1 text-sm text-slate-600">
        The replacement is assigned to the same workstation and receives the routing, caller-ID use and defaults of this number. The old number is then quarantined, or retired if the operator disconnected it. Candidates are numbers available to
        this application, same operator first, then same region.
      </p>
      {op ? (
        <OperationProgress
          appId={appId}
          operation={op}
          testId="did-replace-operation"
          onFinished={() => {
            onChanged();
          }}
        />
      ) : (
        <>
          {rec.data === null ? (
            rec.error ? <ErrorNote error={rec.error} /> : <Loading />
          ) : items.length === 0 ? (
            <p className="mt-2 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="did-recommend-empty">
              No suitable replacement is available. Offer more numbers to this application in DID Inventory, or buy numbers from the operator, then reopen this panel.
            </p>
          ) : (
            <fieldset className="mt-3" data-testid="did-recommendations">
              <legend className="label">Recommended replacements</legend>
              <label className="mb-1 flex items-center gap-2 text-sm">
                <input type="radio" name="replacement" checked={choice === ''} onChange={() => setChoice('')} data-testid="did-replace-auto" />
                Let the controller pick the best candidate
              </label>
              {items.map((i) => (
                <label key={i.id} className="mb-1 flex items-center gap-2 text-sm">
                  <input type="radio" name="replacement" checked={choice === i.id} onChange={() => setChoice(i.id)} data-testid={`did-replace-choice-${i.number}`} />
                  <span className="font-mono">{i.number}</span>
                  <span className="text-xs text-slate-500">
                    {i.operator ?? '-'} / {i.region ?? '-'} / {label(i.numberType)}
                  </span>
                  <HealthBadge health={i.health} />
                </label>
              ))}
            </fieldset>
          )}
          <fieldset className="mt-3">
            <legend className="label">Live calls on the old number</legend>
            <label className="mr-4 text-sm">
              <input type="radio" name="replace-policy" checked={policy === 'wait'} onChange={() => setPolicy('wait')} /> Wait for them to end
            </label>
            <label className="text-sm">
              <input type="radio" name="replace-policy" checked={policy === 'terminate'} onChange={() => setPolicy('terminate')} /> End them now
            </label>
          </fieldset>
          <ErrorNote error={act.error} />
          {!confirm ? (
            <button type="button" className="btn btn-primary mt-3" onClick={() => setConfirm(true)} disabled={items.length === 0} data-testid="did-replace-start">
              Replace number
            </button>
          ) : (
            <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="did-replace-confirm">
              <p>
                Replace <span className="font-mono">{did.number}</span> with {chosen ? <span className="font-mono">{chosen.number}</span> : 'the best candidate'}
                {did.affectedWorkstations.length ? ` for ${did.affectedWorkstations.map((w) => w.displayName ?? w.workstationId).join(', ')}` : ''}? Requires fresh two-factor confirmation.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={act.busy}
                  data-testid="did-replace-confirm-yes"
                  onClick={() => {
                    void act
                      .run(() => withStepUp(() => bzDids.replace(appId, ref, { activeCalls: policy, ...(choice ? { replacementDidId: choice } : {}) })))
                      .then((r) => {
                        if (r) {
                          setOp(r.operation);
                          setConfirm(false);
                        }
                      });
                  }}
                >
                  {act.busy && <Spinner />}Confirm replacement
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)} disabled={act.busy}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Numbers that are invalid, degraded, suspended or unreachable, with the workstations they affect, verification and replacement. */
export default function InvalidDids({ appId }: SectionProps) {
  const list = useOffsetList((q) => bzDids.invalid(appId, q), {}, 25);
  const verify = useAction();
  const [verified, setVerified] = useState<Record<string, BzDidVerify>>({});
  const [replacing, setReplacing] = useState<BzInvalidDid | null>(null);
  const [busyRef, setBusyRef] = useState<string | null>(null);

  async function doVerify(d: BzInvalidDid) {
    const ref = d.id ?? d.number;
    setBusyRef(ref);
    const r = await verify.run(() => bzDids.verify(appId, ref));
    setBusyRef(null);
    if (r) {
      setVerified((v) => ({ ...v, [d.number]: r }));
      void list.reload(true);
    }
  }

  const columns: Column<BzInvalidDid>[] = [
    { id: 'number', header: 'Number', cell: (d) => <span className="font-mono font-medium">{d.number}</span> },
    { id: 'health', header: 'Health', cell: (d) => <HealthBadge health={d.health} /> },
    {
      id: 'class',
      header: 'Failure',
      cell: (d) => (
        <div className="max-w-xs text-xs">
          <strong>{d.health.failureClass ? label(d.health.failureClass) : d.providerStatus !== 'active' ? `provider ${label(d.providerStatus)}` : d.operationalStatus === 'unreachable' ? 'unreachable' : '-'}</strong>
          {d.health.failureReason && <span className="block text-slate-600">{d.health.failureReason}</span>}
          {d.health.failureClass && FAILURE_CLASS_HELP[d.health.failureClass] && <span className="block text-slate-500">{FAILURE_CLASS_HELP[d.health.failureClass]}</span>}
          {d.health.since && <span className="block text-slate-400">since {formatTime(d.health.since)}</span>}
        </div>
      ),
    },
    { id: 'statuses', header: 'Statuses', hideBelow: 'sm', cell: (d) => <StatusTrio did={d} /> },
    {
      id: 'affected',
      header: 'Affected workstations',
      hideBelow: 'sm',
      cell: (d) =>
        d.affectedWorkstations.length === 0 ? (
          <span className="text-slate-400">none</span>
        ) : (
          <ul className="text-xs">
            {d.affectedWorkstations.map((w) => (
              <li key={`${w.workstationId}-${w.reason}`}>
                {w.displayName ?? w.workstationId} <span className="text-slate-500">({label(w.reason)}, {w.status})</span>
              </li>
            ))}
          </ul>
        ),
    },
    {
      id: 'actions',
      header: 'Actions',
      cell: (d) => (
        <div>
          <div className="flex flex-wrap gap-1">
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => void doVerify(d)} disabled={verify.busy} data-testid={`did-verify-${d.number}`}>
              {busyRef === (d.id ?? d.number) && <Spinner />}Verify
            </button>
            <button type="button" className="btn btn-primary px-2 py-1 text-xs" onClick={() => setReplacing(d)} disabled={d.allocationStatus !== 'assigned'} title={d.allocationStatus !== 'assigned' ? 'Only an assigned number can be replaced.' : undefined} data-testid={`did-replace-${d.number}`}>
              Replace
            </button>
          </div>
          {verified[d.number] && <VerifyResult r={verified[d.number]!} />}
        </div>
      ),
    },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-invalid-dids">
      <SectionHeader
        title="Invalid DIDs"
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void list.reload()} data-testid="invalid-refresh">
            Refresh
          </button>
        }
        help={
          <>
            <p>
              Lists this application's numbers that are invalid, degraded, suspended or unreachable. A number becomes <strong>invalid</strong> only on solid evidence (the operator or you marked it suspended or invalid, repeated provider rejections with no
              success, or a configuration mismatch). A single failed call never changes its health, and a trunk outage shows as unreachable or degraded, not invalid.
            </p>
            <p>
              <strong>Verify</strong> re-runs the checks now (trunk, configuration, mapping) without placing a call, and stores the result. A passing verification or a successful call restores a number. <strong>Replace</strong> moves the routing to
              another available number; it is a tracked operation. <strong>At the operator:</strong> suspension, reactivation or reassignment of the number can only be done by the operator.
            </p>
          </>
        }
      />
      <ErrorNote error={verify.error} />
      {replacing && (
        <ReplacePanel
          appId={appId}
          did={replacing}
          onClose={() => setReplacing(null)}
          onChanged={() => {
            void list.reload(true);
          }}
        />
      )}
      <ListGate list={list} empty="No invalid or degraded number. Everything this application holds is healthy.">
        {(rows) => (
          <>
            <DataTable rows={rows} columns={columns} rowKey={(d) => d.id ?? d.number} testId="bizenly-invalid-dids-table" empty="No numbers." />
            <PageBar list={list} />
          </>
        )}
      </ListGate>
    </section>
  );
}

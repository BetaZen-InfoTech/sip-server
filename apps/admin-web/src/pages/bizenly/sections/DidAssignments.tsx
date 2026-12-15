import { useState } from 'react';
import { bzDids, bzRes, type BzDidAssignment, type BzOperation, type BzReleaseJob } from '../../../api-bizenly';
import { useStepUp } from '../../../StepUp';
import { DataTable, type Column } from '../../../table';
import { ErrorNote, Field, formatTime, Spinner } from '../../../ui';
import { useAction, useResource } from '../../applications/hooks';
import { ConfirmPanel } from '../../ops-common';
import { SectionHeader } from '../common';
import { OperationProgress } from '../OperationProgress';
import type { SectionProps } from '../types';
import { HealthBadge, HistoryTable, label, ListGate, PageBar, StatusTrio, useDebounced, useOffsetList } from '../did-common';

type Panel =
  | { kind: 'assign' }
  | { kind: 'bulk' }
  | { kind: 'release'; row: BzDidAssignment }
  | { kind: 'transfer'; row: BzDidAssignment }
  | { kind: 'history'; row: BzDidAssignment }
  | null;

const NUMBER_RE = /^\+?[1-9]\d{6,14}$/;

/** Workstations of the application, for the pickers. */
function useWorkstations(appId: string) {
  return useResource(async () => {
    const out: { workstationId: string; displayName: string | null; status: string }[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const r: Awaited<ReturnType<typeof bzRes.workstations>> = await bzRes.workstations(appId, `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      out.push(...r.items.map((w) => ({ workstationId: w.workstationId, displayName: w.displayName, status: w.status })));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    return out;
  }, [appId]);
}

type Ws = NonNullable<ReturnType<typeof useWorkstations>['data']>;

function WsSelect({ value, onChange, workstations, allowNone, testId, onlyActive }: { value: string; onChange: (v: string) => void; workstations: Ws; allowNone?: boolean; testId: string; onlyActive?: boolean }) {
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
      <option value="">{allowNone ? 'Application level (no workstation)' : 'Choose a workstation'}</option>
      {workstations
        .filter((w) => !onlyActive || w.status === 'active')
        .map((w) => (
          <option key={w.workstationId} value={w.workstationId}>
            {w.displayName ?? w.workstationId} ({w.workstationId}){w.status !== 'active' ? ` - ${w.status}` : ''}
          </option>
        ))}
    </select>
  );
}

/** Assign one number: pick from the numbers that are available now, or type one. */
function AssignForm({ appId, workstations, bulk, onDone, onCancel }: { appId: string; workstations: Ws; bulk: boolean; onDone: () => void; onCancel: () => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const avail = useResource(() => bzDids.list(appId, '?scope=available&limit=200'), [appId]);
  const [number, setNumber] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [ws, setWs] = useState('');
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [results, setResults] = useState<{ number: string; ok: boolean; message: string }[] | null>(null);

  const bulkNumbers = bulkText
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const bulkBad = bulkNumbers.find((n) => !NUMBER_RE.test(n));
  const err = bulk
    ? bulkNumbers.length === 0
      ? 'Enter at least one number.'
      : bulkNumbers.length > 100
        ? 'At most 100 numbers per run.'
        : bulkBad
          ? `"${bulkBad}" is not a valid number (digits, optional +, 7 to 15 digits).`
          : new Set(bulkNumbers).size !== bulkNumbers.length
            ? 'A number appears twice.'
            : null
    : !number.trim()
      ? 'Choose or enter a number.'
      : !NUMBER_RE.test(number.trim())
        ? 'The number must be digits with an optional leading +, 7 to 15 digits.'
        : null;

  async function submit() {
    setTouched(true);
    if (err) return;
    const common = { ...(ws ? { workstationId: ws } : {}), ...(note.trim() ? { note: note.trim() } : {}) };
    if (!bulk) {
      const r = await act.run(() => withStepUp(() => bzDids.assign(appId, { number: number.trim(), ...common })));
      if (r) onDone();
      return;
    }
    // The owner API assigns one number per call; each item succeeds or fails on its own.
    const out: { number: string; ok: boolean; message: string }[] = [];
    const r = await act.run(async () => {
      for (const n of bulkNumbers) {
        try {
          await withStepUp(() => bzDids.assign(appId, { number: n, ...common }));
          out.push({ number: n, ok: true, message: 'assigned' });
        } catch (e) {
          out.push({ number: n, ok: false, message: e instanceof Error ? e.message : 'failed' });
        }
        setResults([...out]);
      }
      return true;
    });
    if (r) onDone();
  }

  return (
    <form
      className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-4"
      aria-label={bulk ? 'Bulk assign numbers' : 'Assign a number'}
      data-testid={bulk ? 'did-bulk-form' : 'did-assign-form'}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="font-medium">{bulk ? 'Bulk assign numbers' : 'Assign a number'}</h3>
      <p className="mt-1 text-sm text-slate-600">
        {bulk
          ? 'One number per line. Each number is assigned on its own: a refused number does not stop the others. A number must be enabled, provider-active and available.'
          : 'Only numbers that are enabled, provider-active and available can be assigned. The number is attached to the workstation (its tenant) and its inbound calls are routed there. Requires fresh two-factor confirmation.'}
      </p>
      <div className="mt-3 grid gap-x-4 sm:grid-cols-2">
        {bulk ? (
          <Field label="Numbers" hint="Separate with new lines, commas or spaces; at most 100.">
            <textarea className="input font-mono text-xs" rows={5} value={bulkText} onChange={(e) => setBulkText(e.target.value)} data-testid="did-bulk-numbers" />
          </Field>
        ) : (
          <Field label="Number" hint={avail.data ? `${avail.data.total} available numbers` : 'Loading available numbers'}>
            <input className="input font-mono" list="did-available-list" value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" data-testid="did-assign-number" />
            <datalist id="did-available-list">
              {(avail.data?.items ?? []).map((d) => (
                <option key={d.number} value={d.number}>
                  {d.operator ?? ''} {d.region ?? ''}
                </option>
              ))}
            </datalist>
          </Field>
        )}
        <div>
          <Field label="Workstation" hint="Leave empty to assign at application level.">
            <WsSelect value={ws} onChange={setWs} workstations={workstations} allowNone onlyActive testId="did-assign-workstation" />
          </Field>
          <Field label="Note">
            <input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </div>
      {touched && err && (
        <p className="mb-2 text-sm text-rose-700" role="alert" data-testid="did-assign-validation">
          {err}
        </p>
      )}
      <ErrorNote error={act.error} />
      {results && (
        <table className="mb-3 w-full text-xs" data-testid="did-bulk-results">
          <tbody>
            {results.map((r) => (
              <tr key={r.number} className="border-t border-slate-200">
                <td className="py-1 font-mono">{r.number}</td>
                <td className={r.ok ? 'text-emerald-700' : 'text-rose-700'}>{r.ok ? 'assigned' : r.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="did-assign-submit">
          {act.busy && <Spinner />}
          {bulk ? 'Assign all' : 'Assign number'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={act.busy}>
          Close
        </button>
      </div>
    </form>
  );
}

function ReleasePanel({ appId, row, onDone, onCancel }: { appId: string; row: BzDidAssignment; onDone: () => void; onCancel: () => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const [policy, setPolicy] = useState<'wait' | 'terminate'>('wait');
  const [reason, setReason] = useState('');
  const [res, setRes] = useState<{ job: BzReleaseJob; operation: BzOperation | null } | null>(null);
  if (res) {
    return (
      <div className="mb-4 rounded-lg border border-slate-300 p-4" data-testid="did-release-result">
        <p className="text-sm">
          Release of <span className="font-mono">{row.number}</span> started: <strong>{label(res.job.state)}</strong>. The number is blocked for new calls immediately and goes to quarantine when cleanup is done.
        </p>
        {res.operation ? <OperationProgress appId={appId} operation={res.operation} onFinished={onDone} testId="did-release-operation" /> : <p className="mt-1 text-xs text-slate-500">No operation record was created; the job state is shown above.</p>}
        <button type="button" className="btn btn-secondary mt-2" onClick={onCancel}>
          Close
        </button>
      </div>
    );
  }
  return (
    <ConfirmPanel
      title={`Release ${row.number}`}
      confirmLabel="Release number"
      danger
      busy={act.busy}
      error={act.error}
      testId="did-release-confirm"
      onCancel={onCancel}
      onConfirm={() => {
        void act.run(() => withStepUp(() => bzDids.release(appId, row.didId ?? row.number, { activeCalls: policy, ...(reason.trim() ? { reason: reason.trim() } : {}) }))).then((r) => r && setRes(r));
      }}
    >
      <p>
        The number leaves {row.workstationName ?? row.workstationId ?? 'the application'}: routing and caller-ID use are removed, then the number is quarantined before it can be offered again. Calls, recordings and billing records are kept. The operator
        subscription is not touched.
      </p>
      <fieldset className="mt-2 space-y-1">
        <legend className="label">Calls that are live on this number</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="release-policy" checked={policy === 'wait'} onChange={() => setPolicy('wait')} data-testid="did-release-wait" />
          <span>Wait for them to end (up to 4 hours; the number accepts no new calls meanwhile).</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="release-policy" checked={policy === 'terminate'} onChange={() => setPolicy('terminate')} data-testid="did-release-terminate" />
          <span>End them now (callers are disconnected).</span>
        </label>
      </fieldset>
      <label className="mt-2 block">
        <span className="label">Reason (optional)</span>
        <input className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      </label>
    </ConfirmPanel>
  );
}

function TransferPanel({ appId, row, workstations, onDone, onCancel }: { appId: string; row: BzDidAssignment; workstations: Ws; onDone: () => void; onCancel: () => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const [to, setTo] = useState('');
  const [policy, setPolicy] = useState<'refuse' | 'terminate'>('refuse');
  const [touched, setTouched] = useState(false);
  const err = !to ? 'Choose the target workstation.' : to === row.workstationId ? 'The number is already on that workstation.' : null;
  return (
    <ConfirmPanel
      title={`Transfer ${row.number}`}
      confirmLabel="Transfer number"
      busy={act.busy}
      error={act.error}
      testId="did-transfer-confirm"
      onCancel={onCancel}
      onConfirm={() => {
        setTouched(true);
        if (err) return;
        void act.run(() => withStepUp(() => bzDids.transfer(appId, row.didId ?? row.number, { toWorkstationId: to, activeCalls: policy, expectedVersion: row.version }))).then((r) => r && onDone());
      }}
    >
      <p>Moves the number to another workstation of this application without quarantine. Routing of the old workstation is removed.</p>
      <label className="mt-2 block">
        <span className="label">Target workstation</span>
        <WsSelect value={to} onChange={setTo} workstations={workstations} onlyActive testId="did-transfer-target" />
      </label>
      <fieldset className="mt-2 space-y-1">
        <legend className="label">If calls are live on the number</legend>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="transfer-policy" checked={policy === 'refuse'} onChange={() => setPolicy('refuse')} /> Refuse the transfer
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name="transfer-policy" checked={policy === 'terminate'} onChange={() => setPolicy('terminate')} /> End the calls and transfer
        </label>
      </fieldset>
      {touched && err && (
        <p className="mt-2 text-sm text-rose-700" role="alert">
          {err}
        </p>
      )}
    </ConfirmPanel>
  );
}

function HistoryPanel({ appId, number, onClose }: { appId: string; number: string; onClose: () => void }) {
  const list = useOffsetList((q) => bzDids.history(appId, q), { number }, 25);
  return (
    <div className="mb-4 rounded-lg border border-slate-300 bg-white p-4" data-testid="did-history-drawer">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">
          History of <span className="font-mono">{number}</span>
        </h3>
        <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose}>
          Close
        </button>
      </div>
      <ListGate list={list} empty="No assignment period has been recorded for this number.">
        {(rows) => (
          <>
            <HistoryTable rows={rows} />
            <PageBar list={list} />
          </>
        )}
      </ListGate>
    </div>
  );
}

/** Current assignments of numbers to workstations, with assign, bulk assign, transfer, release and history. */
export default function DidAssignments({ appId }: SectionProps) {
  const [tab, setTab] = useState<'current' | 'history'>('current');
  const [panel, setPanel] = useState<Panel>(null);
  const [wsFilter, setWsFilter] = useState('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const q = useDebounced(search.trim());
  const searchErr = search.trim() && !/^\+?\d{1,15}$/.test(search.trim()) ? 'Search by digits of the number, optionally starting with +.' : null;
  const workstations = useWorkstations(appId);
  const params = { workstationId: wsFilter, search: searchErr ? '' : q };
  const list = useOffsetList((x) => bzDids.assignments(appId, x), params, 25);
  const hist = useOffsetList((x) => bzDids.history(appId, x), params, 25, tab === 'history');
  const ws = workstations.data ?? [];

  const columns: Column<BzDidAssignment>[] = [
    { id: 'number', header: 'Number', cell: (r) => <span className="font-mono font-medium">{r.number}</span> },
    { id: 'statuses', header: 'Statuses', cell: (r) => <StatusTrio did={r} /> },
    { id: 'health', header: 'Health', hideBelow: 'sm', cell: (r) => <HealthBadge health={r.health} /> },
    {
      id: 'ws',
      header: 'Workstation',
      cell: (r) => (r.workstationId ? <span>{r.workstationName ?? r.workstationId}<span className="block font-mono text-xs text-slate-500">{r.workstationId}</span></span> : <span className="text-slate-400">application level</span>),
    },
    { id: 'op', header: 'Operator', hideBelow: 'md', cell: (r) => r.operator ?? '-' },
    { id: 'since', header: 'Assigned', hideBelow: 'md', cell: (r) => <span className="text-xs">{formatTime(r.allocatedAt)}<span className="block text-slate-500">{r.allocatedBy}</span></span> },
    {
      id: 'actions',
      header: 'Actions',
      cell: (r) => (
        <div className="flex flex-wrap gap-1">
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setPanel({ kind: 'history', row: r })} data-testid={`did-history-${r.number}`}>
            History
          </button>
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setPanel({ kind: 'transfer', row: r })} disabled={r.allocationStatus !== 'assigned'} data-testid={`did-transfer-${r.number}`}>
            Transfer
          </button>
          <button type="button" className="btn btn-danger px-2 py-1 text-xs" onClick={() => setPanel({ kind: 'release', row: r })} disabled={r.allocationStatus !== 'assigned'} data-testid={`did-release-${r.number}`}>
            Release
          </button>
        </div>
      ),
    },
  ];

  const refresh = () => {
    void list.reload(true);
    void hist.reload(true);
  };

  return (
    <section className="card p-5" data-testid="bizenly-did-assignments">
      <SectionHeader
        title="DID Assignments"
        actions={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setPanel({ kind: 'bulk' })} data-testid="did-bulk-assign">
              Bulk assign
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setPanel({ kind: 'assign' })} data-testid="did-assign">
              Assign number
            </button>
          </>
        }
        help={
          <>
            <p>
              Shows which numbers this application currently holds and on which workstation. <strong>Automatic:</strong> status, routing cleanup and the change notification to Bizenly. <strong>Your decision:</strong> assigning, transferring and
              releasing. Releasing never cancels the number at the operator: the number goes to quarantine and can be offered again afterwards (see Released DIDs).
            </p>
            <p>A release can wait for live calls to finish or end them, according to the policy you choose. It runs as an operation whose steps are shown until it finishes.</p>
          </>
        }
      />
      {notice && (
        <p className="mb-3 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="did-assign-notice">
          {notice}
        </p>
      )}
      {panel?.kind === 'assign' && (
        <AssignForm
          appId={appId}
          workstations={ws}
          bulk={false}
          onCancel={() => setPanel(null)}
          onDone={() => {
            setPanel(null);
            setNotice('The number was assigned.');
            refresh();
          }}
        />
      )}
      {panel?.kind === 'bulk' && (
        <AssignForm
          appId={appId}
          workstations={ws}
          bulk
          onCancel={() => {
            setPanel(null);
            refresh();
          }}
          onDone={refresh}
        />
      )}
      {panel?.kind === 'release' && (
        <ReleasePanel
          appId={appId}
          row={panel.row}
          onCancel={() => {
            setPanel(null);
            refresh();
          }}
          onDone={refresh}
        />
      )}
      {panel?.kind === 'transfer' && (
        <TransferPanel
          appId={appId}
          row={panel.row}
          workstations={ws}
          onCancel={() => setPanel(null)}
          onDone={() => {
            setPanel(null);
            setNotice(`${panel.row.number} was transferred.`);
            refresh();
          }}
        />
      )}
      {panel?.kind === 'history' && <HistoryPanel appId={appId} number={panel.row.number} onClose={() => setPanel(null)} />}

      <div className="mb-3 flex flex-wrap items-end gap-2" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'current'} className={`btn ${tab === 'current' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('current')} data-testid="did-tab-current">
          Current assignments
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} className={`btn ${tab === 'history' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('history')} data-testid="did-tab-history">
          History
        </button>
        <input className="input w-44" placeholder="Search digits" aria-label="Search number" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="did-assign-search" />
        <select className="input w-auto" aria-label="Workstation" value={wsFilter} onChange={(e) => setWsFilter(e.target.value)} data-testid="did-assign-ws-filter">
          <option value="">Workstation: all</option>
          {ws.map((w) => (
            <option key={w.workstationId} value={w.workstationId}>
              {w.displayName ?? w.workstationId}
            </option>
          ))}
        </select>
      </div>
      {searchErr && (
        <p className="mb-2 text-sm text-rose-700" role="alert">
          {searchErr}
        </p>
      )}
      {!!workstations.error && !workstations.data && <ErrorNote error={workstations.error} />}

      {tab === 'current' ? (
        <ListGate list={list} empty={<>No number is assigned{wsFilter || search ? ' for this filter' : ' yet'}. Use "Assign number" to give a workstation its first number.</>}>
          {(rows) => (
            <>
              <DataTable rows={rows} columns={columns} rowKey={(r) => r.number} testId="bizenly-did-assignments-table" empty="No assignments." />
              <PageBar list={list} />
            </>
          )}
        </ListGate>
      ) : (
        <ListGate list={hist} empty="No assignment history matches the filter.">
          {(rows) => (
            <>
              <HistoryTable rows={rows} />
              <PageBar list={hist} />
            </>
          )}
        </ListGate>
      )}
    </section>
  );
}

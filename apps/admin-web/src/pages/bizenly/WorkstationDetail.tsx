import { useState, type ReactNode } from 'react';
import { bzRes, type BzOperation, type BzWorkstation, type BzWorkstationDetail } from '../../api-bizenly';
import { Badge, EmptyState, ErrorNote, Field, formatTime, Spinner } from '../../ui';
import { useStepUp } from '../../StepUp';
import { useAction, useResource } from '../applications/hooks';
import { ConfirmPanel, Section, Stat } from '../ops-common';
import { LoadGate } from './common';
import { OperationProgress } from './OperationProgress';
import { bzLink, daysAgoUtc, fmtSeconds, metadataText, num, parseMetadata, parseServices, todayUtc, WsStatusBadge } from './res-common';

type Panel = null | 'edit' | 'suspend' | 'reactivate' | 'archive' | 'decommission';

function Meter({ label, used, total, testId }: { label: string; used: number; total: number; testId?: string }) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  return (
    <div data-testid={testId}>
      <div className="flex justify-between text-xs text-slate-600">
        <span>{label}</span>
        <span>
          {num(used)} of {num(total)}
        </span>
      </div>
      <div className="mt-1 h-2 w-full overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={used} aria-label={label}>
        <div className={`h-full ${pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function ResourceCard({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3" data-testid={testId}>
      <h4 className="text-sm font-medium">{title}</h4>
      <div className="mt-2 space-y-1 text-sm">{children}</div>
    </div>
  );
}

const KV = ({ k, v }: { k: string; v: ReactNode }) => (
  <div className="flex justify-between gap-3">
    <span className="text-slate-500">{k}</span>
    <span>{v}</span>
  </div>
);

/** Detail of one workstation: resource dashboard (spec 14), voice accounts, DIDs, usage, operations and the lifecycle actions. */
export function WorkstationDetail({ appId, wsId, onChanged }: { appId: string; wsId: string; onChanged: () => void }) {
  const detail = useResource(() => bzRes.workstationDetail(appId, wsId), [appId, wsId]);
  const usage = useResource(() => bzRes.workstationUsage(appId, wsId, `?from=${daysAgoUtc(29)}&to=${todayUtc()}`), [appId, wsId]);
  const withStepUp = useStepUp();
  const act = useAction();
  const [panel, setPanel] = useState<Panel>(null);
  const [op, setOp] = useState<BzOperation | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const refresh = () => {
    void detail.reload(true);
    void usage.reload(true);
    onChanged();
  };
  const done = (msg: string) => {
    setPanel(null);
    setFlash(msg);
    refresh();
  };

  const open = (p: Panel) => {
    act.setError(null);
    setFlash(null);
    setPanel(panel === p ? null : p);
  };

  return (
    <div data-testid="bizenly-workstation-detail" className="space-y-4">
      <a className="text-sm text-sky-700 underline" href={bzLink(appId, 'workstations')} data-testid="workstation-back">
        Back to all workstations
      </a>
      <LoadGate state={detail}>
        {(d: BzWorkstationDetail) => {
          const ws: BzWorkstation = d.workstation;
          const gone = ws.status === 'decommissioned';
          const busyState = ws.status === 'decommissioning';
          return (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-lg font-semibold">{ws.displayName ?? ws.workstationId}</h3>
                <WsStatusBadge status={ws.status} />
                <Badge tone="gray">{ws.source === 'owner_mapping' ? 'mapped by owner' : 'created by application'}</Badge>
                <span className="font-mono text-xs text-slate-500">{ws.workstationId}</span>
              </div>
              {ws.statusReason && <p className="text-sm text-slate-600">Reason: {ws.statusReason}</p>}
              {flash && (
                <p className="rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="workstation-flash">
                  {flash}
                </p>
              )}
              {ws.status === 'decommissioning' && <p className="rounded bg-sky-50 px-3 py-1.5 text-sm text-sky-900">Decommissioning is running. The workstation becomes final when the operation below succeeds.</p>}

              <div className="flex flex-wrap gap-2" data-testid="workstation-actions">
                <button type="button" className="btn btn-secondary" onClick={() => open('edit')} disabled={gone || busyState} data-testid="workstation-edit">
                  Edit
                </button>
                {ws.status === 'active' && (
                  <button type="button" className="btn btn-secondary" onClick={() => open('suspend')} data-testid="workstation-suspend">
                    Suspend
                  </button>
                )}
                {(ws.status === 'suspended' || ws.status === 'archived') && (
                  <button type="button" className="btn btn-secondary" onClick={() => open('reactivate')} data-testid="workstation-reactivate">
                    Reactivate
                  </button>
                )}
                {(ws.status === 'active' || ws.status === 'suspended') && (
                  <button type="button" className="btn btn-secondary" onClick={() => open('archive')} data-testid="workstation-archive">
                    Archive
                  </button>
                )}
                {!gone && !busyState && (
                  <button type="button" className="btn btn-danger" onClick={() => open('decommission')} data-testid="workstation-decommission">
                    Decommission
                  </button>
                )}
                <button type="button" className="btn btn-secondary" onClick={refresh} data-testid="workstation-refresh">
                  Refresh
                </button>
              </div>

              {panel === 'edit' && <EditForm key={ws.version} ws={ws} appId={appId} onSaved={() => done('Workstation saved.')} onCancel={() => setPanel(null)} />}
              {panel === 'suspend' && (
                <LifecycleConfirm
                  title={`Suspend ${ws.workstationId}`}
                  confirmLabel="Suspend workstation"
                  withCalls
                  help="A suspended workstation cannot place or receive calls and its application requests are refused. Nothing is deleted; you can reactivate it later."
                  act={act}
                  onCancel={() => setPanel(null)}
                  testId="workstation-suspend-confirm"
                  onConfirm={async ({ reason, endActiveCalls }) => {
                    const r = await act.run(() => bzRes.suspendWorkstation(appId, wsId, { endActiveCalls, ...(reason ? { reason } : {}) }));
                    if (r) done('Workstation suspended.');
                  }}
                />
              )}
              {panel === 'reactivate' && (
                <LifecycleConfirm
                  title={`Reactivate ${ws.workstationId}`}
                  confirmLabel="Reactivate workstation"
                  help="Returns the workstation to service with its resources as they are. Requires fresh two-factor confirmation."
                  act={act}
                  onCancel={() => setPanel(null)}
                  testId="workstation-reactivate-confirm"
                  onConfirm={async ({ reason }) => {
                    const r = await act.run(() => withStepUp(() => bzRes.reactivateWorkstation(appId, wsId, reason ? { reason } : {})));
                    if (r) done('Workstation reactivated.');
                  }}
                />
              )}
              {panel === 'archive' && (
                <LifecycleConfirm
                  title={`Archive ${ws.workstationId}`}
                  confirmLabel="Archive workstation"
                  withCalls
                  help="Archiving takes the workstation out of everyday use but keeps its history, DIDs and usage. Use Decommission to release the resources."
                  act={act}
                  onCancel={() => setPanel(null)}
                  testId="workstation-archive-confirm"
                  onConfirm={async ({ reason, endActiveCalls }) => {
                    const r = await act.run(() => bzRes.archiveWorkstation(appId, wsId, { endActiveCalls, ...(reason ? { reason } : {}) }));
                    if (r) done('Workstation archived.');
                  }}
                />
              )}
              {panel === 'decommission' && (
                <Decommission
                  ws={ws}
                  act={act}
                  onCancel={() => setPanel(null)}
                  onStart={async (activeCalls, reason) => {
                    const r = await act.run(() => withStepUp(() => bzRes.decommissionWorkstation(appId, wsId, { activeCalls, ...(reason ? { reason } : {}) })));
                    if (r) {
                      setPanel(null);
                      setOp(r.operation);
                      refresh();
                    }
                  }}
                />
              )}
              {op && <OperationProgress appId={appId} operation={op} testId="workstation-operation" onFinished={() => refresh()} />}
              {op && (
                <p className="text-xs">
                  <a className="underline" href={bzLink(appId, 'operations', op.id)}>
                    Open this operation in Operations
                  </a>
                </p>
              )}

              <Section title="Resources" hint="What this workstation holds right now. Read live from the controller." testId="workstation-resources">
                {d.errors.resources && (
                  <p className="mb-2 rounded bg-rose-50 px-3 py-1.5 text-sm text-rose-800" role="alert">
                    Resources could not be read: {d.errors.resources.message} ({d.errors.resources.code})
                  </p>
                )}
                {d.resources ? (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <ResourceCard title="DIDs" testId="res-did">
                      <KV k="Assigned" v={num(d.resources.resources.did.assigned)} />
                      <KV k="Active" v={num(d.resources.resources.did.active)} />
                      <KV k="Invalid" v={<span className={d.resources.resources.did.invalid > 0 ? 'font-medium text-rose-700' : ''}>{num(d.resources.resources.did.invalid)}</span>} />
                      <KV k="Degraded" v={num(d.resources.resources.did.degraded)} />
                      <KV k="Release pending" v={num(d.resources.resources.did.releasePending)} />
                    </ResourceCard>
                    <ResourceCard title="Channels" testId="res-channels">
                      <Meter label="In use" used={d.resources.resources.channels.inUse} total={d.resources.resources.channels.allocated} />
                      <KV k="Allocated" v={num(d.resources.resources.channels.allocated)} />
                      <KV k="Available" v={num(d.resources.resources.channels.available)} />
                      <a className="text-xs text-sky-700 underline" href={bzLink(appId, 'channels')}>
                        Edit in Channel Allocations
                      </a>
                    </ResourceCard>
                    <ResourceCard title="SIP endpoints" testId="res-sip">
                      <KV k="Allocated" v={num(d.resources.resources.sipEndpoints.allocated)} />
                      <KV k="Registered now" v={d.resources.resources.sipEndpoints.online === null ? <span className="text-amber-800">unknown (Asterisk not reachable)</span> : num(d.resources.resources.sipEndpoints.online)} />
                    </ResourceCard>
                    <ResourceCard title="WhatsApp calling" testId="res-wa">
                      <KV k="Accounts" v={num(d.resources.resources.whatsappCalling.accounts)} />
                      <KV k="Active" v={num(d.resources.resources.whatsappCalling.active)} />
                    </ResourceCard>
                    <ResourceCard title="AI sessions" testId="res-ai">
                      <Meter label="Active" used={d.resources.resources.ai.activeSessions} total={d.resources.resources.ai.sessionLimit} />
                    </ResourceCard>
                    <ResourceCard title="Translation sessions" testId="res-tr">
                      <Meter label="Active" used={d.resources.resources.translation.activeSessions} total={d.resources.resources.translation.sessionLimit} />
                    </ResourceCard>
                  </div>
                ) : (
                  !d.errors.resources && <EmptyState>No resource information is available for this workstation.</EmptyState>
                )}
                <p className="mt-2 text-xs text-slate-500">{d.resources ? `Read ${formatTime(d.resources.at)}.` : ''} {d.errors.channels ? `Channels: ${d.errors.channels.message}` : ''}</p>
              </Section>

              <Section title="Details" testId="workstation-info">
                <div className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
                  <KV k="Agency" v={ws.agencyName ?? ws.agencyId ?? '-'} />
                  <KV k="Tenant" v={<span className="font-mono text-xs">{ws.tenantId ?? '-'}</span>} />
                  <KV k="External tenant id" v={ws.externalTenantId ?? '-'} />
                  <KV k="Subscription" v={ws.subscriptionId ?? '-'} />
                  <KV k="Services" v={ws.services.length ? ws.services.join(', ') : '-'} />
                  <KV k="Created" v={formatTime(ws.createdAt)} />
                  <KV k="Updated" v={formatTime(ws.updatedAt)} />
                  <KV k="Version" v={ws.version} />
                  {ws.suspendedAt && <KV k="Suspended" v={formatTime(ws.suspendedAt)} />}
                  {ws.archivedAt && <KV k="Archived" v={formatTime(ws.archivedAt)} />}
                  {ws.decommissionedAt && <KV k="Decommissioned" v={formatTime(ws.decommissionedAt)} />}
                </div>
                {Object.keys(ws.metadata).length > 0 && <pre className="mt-2 rounded bg-slate-50 p-2 text-xs">{metadataText(ws.metadata)}</pre>}
              </Section>

              <Section title="Voice accounts" testId="workstation-voice-accounts">
                {d.voiceAccounts.length === 0 ? (
                  <EmptyState>No voice account is linked to this workstation.</EmptyState>
                ) : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {d.voiceAccounts.map((v) => (
                      <li key={v.id} className="flex flex-wrap items-center gap-2 py-1.5">
                        <span className="font-medium">{v.displayName}</span>
                        <span className="font-mono text-xs">{v.sip.username}</span>
                        <span className="text-xs text-slate-500">ext. {v.sip.extension}</span>
                        <Badge tone={v.state === 'active' ? 'green' : v.state === 'disabled' ? 'gray' : 'amber'}>{v.state.replace('_', ' ')}</Badge>
                        {v.webrtc && <Badge tone="blue">WebRTC</Badge>}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="DIDs" testId="workstation-dids">
                {d.dids.length === 0 ? (
                  <EmptyState>No DID is assigned to this workstation.</EmptyState>
                ) : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {d.dids.map((x) => (
                      <li key={x.number} className="flex flex-wrap items-center gap-3 py-1.5">
                        <span className="font-mono">{x.number}</span>
                        <span className="text-xs text-slate-500">since {formatTime(x.allocatedAt)}</span>
                        {x.note && <span className="text-xs text-slate-600">{x.note}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="Usage, last 30 days" testId="workstation-usage">
                <LoadGate state={usage}>
                  {(u) => (
                    <>
                      <div className="grid gap-3 sm:grid-cols-4">
                        <Stat label="Inbound calls" value={num(u.totals.callsInbound)} />
                        <Stat label="Outbound calls" value={num(u.totals.callsOutbound)} />
                        <Stat label="Answered" value={num(u.totals.callsAnswered)} sub={`${num(u.totals.callsMissed)} missed, ${num(u.totals.callsFailed)} failed`} />
                        <Stat label="Talk time" value={fmtSeconds(u.totals.talkSeconds)} />
                      </div>
                      <p className="mt-2 text-xs text-slate-500">
                        {u.from} to {u.to}. For daily rows, billing and CSV export open <a className="underline" href={bzLink(appId, 'usage')}>Usage and Billing</a>.
                      </p>
                    </>
                  )}
                </LoadGate>
              </Section>

              <Section title="Operations" testId="workstation-operations">
                {d.operations.length === 0 ? (
                  <EmptyState>No background operation has run for this workstation.</EmptyState>
                ) : (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {d.operations.map((o) => (
                      <li key={o.id} className="flex flex-wrap items-center gap-2 py-1.5">
                        <a className="underline" href={bzLink(appId, 'operations', o.id)}>
                          {o.kind.replace(/_/g, ' ')}
                        </a>
                        <Badge tone={o.state === 'succeeded' ? 'green' : o.state === 'failed' ? 'red' : o.state === 'cancelled' ? 'gray' : 'blue'}>{o.state}</Badge>
                        <span className="text-xs text-slate-500">{formatTime(o.updatedAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </>
          );
        }}
      </LoadGate>
    </div>
  );
}

type ActionApi = ReturnType<typeof useAction>;

function LifecycleConfirm(p: {
  title: string;
  confirmLabel: string;
  help: string;
  withCalls?: boolean;
  act: ActionApi;
  onCancel: () => void;
  onConfirm: (v: { reason: string; endActiveCalls: boolean }) => void;
  testId: string;
}) {
  const [reason, setReason] = useState('');
  const [end, setEnd] = useState(false);
  const tooLong = reason.length > 200;
  return (
    <div>
      <ConfirmPanel title={p.title} confirmLabel={p.confirmLabel} busy={p.act.busy} error={p.act.error} testId={p.testId} onCancel={p.onCancel} onConfirm={() => !tooLong && p.onConfirm({ reason: reason.trim(), endActiveCalls: end })}>
        <p>{p.help}</p>
        <label className="mt-3 block">
          <span className="label">Reason (optional, kept in the audit log)</span>
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={220} data-testid="lifecycle-reason" />
        </label>
        {tooLong && <p className="mt-1 text-xs text-rose-700">At most 200 characters.</p>}
        {p.withCalls && (
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={end} onChange={(e) => setEnd(e.target.checked)} />
            End the calls that are active right now (otherwise they finish normally)
          </label>
        )}
      </ConfirmPanel>
    </div>
  );
}

function Decommission({ ws, act, onCancel, onStart }: { ws: BzWorkstation; act: ActionApi; onCancel: () => void; onStart: (activeCalls: 'wait' | 'terminate', reason: string) => void }) {
  const [calls, setCalls] = useState<'wait' | 'terminate'>('wait');
  const [reason, setReason] = useState('');
  return (
    <ConfirmPanel
      title={`Decommission ${ws.workstationId}`}
      danger
      phrase={ws.workstationId}
      confirmLabel="Decommission permanently"
      busy={act.busy}
      error={act.error}
      testId="workstation-decommission-confirm"
      onCancel={onCancel}
      onConfirm={() => reason.length <= 200 && onStart(calls, reason.trim())}
    >
      <p>
        This cannot be undone. The controller releases the workstation's DIDs (they enter quarantine), removes its channel allocation and SIP endpoints and then marks the workstation decommissioned. Call records, usage and billing history are kept.
        It runs as a background operation; you can follow every step below. Requires fresh two-factor confirmation.
      </p>
      <label className="mt-3 block">
        <span className="label">Calls that are active right now</span>
        <select className="input" value={calls} onChange={(e) => setCalls(e.target.value as 'wait' | 'terminate')} data-testid="decommission-calls">
          <option value="wait">Wait until they end</option>
          <option value="terminate">End them immediately</option>
        </select>
      </label>
      <label className="mt-3 block">
        <span className="label">Reason (optional)</span>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={220} />
      </label>
    </ConfirmPanel>
  );
}

function EditForm({ ws, appId, onSaved, onCancel }: { ws: BzWorkstation; appId: string; onSaved: () => void; onCancel: () => void }) {
  const act = useAction();
  const [displayName, setDisplayName] = useState(ws.displayName ?? '');
  const [agencyName, setAgencyName] = useState(ws.agencyName ?? '');
  const [externalTenantId, setExternal] = useState(ws.externalTenantId ?? '');
  const [subscriptionId, setSubscription] = useState(ws.subscriptionId ?? '');
  const [services, setServices] = useState(ws.services.join(', '));
  const [metadata, setMetadata] = useState(metadataText(ws.metadata));
  const [touched, setTouched] = useState(false);
  const sv = parseServices(services);
  const md = parseMetadata(metadata);
  const err = displayName.length > 120 ? 'The display name has at most 120 characters.' : agencyName.length > 120 ? 'The agency name has at most 120 characters.' : (sv.error ?? md.error);

  async function save() {
    setTouched(true);
    if (err) return;
    const r = await act.run(() =>
      bzRes.patchWorkstation(appId, ws.workstationId, {
        expectedVersion: ws.version,
        displayName: displayName.trim() || null,
        ...(ws.agencyId ? { agencyName: agencyName.trim() || null } : {}),
        externalTenantId: externalTenantId.trim() || null,
        subscriptionId: subscriptionId.trim() || null,
        services: sv.value,
        metadata: md.value,
      }),
    );
    if (r) onSaved();
  }

  return (
    <form
      className="rounded-lg border border-slate-300 bg-slate-50 p-4"
      aria-label="Edit workstation"
      data-testid="workstation-edit-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="font-medium">Edit workstation</h3>
      <div className="mt-3 grid gap-x-4 sm:grid-cols-2">
        <Field label="Display name">
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={130} />
        </Field>
        {ws.agencyId && (
          <Field label="Agency name">
            <input className="input" value={agencyName} onChange={(e) => setAgencyName(e.target.value)} maxLength={130} />
          </Field>
        )}
        <Field label="External tenant id">
          <input className="input" value={externalTenantId} onChange={(e) => setExternal(e.target.value)} />
        </Field>
        <Field label="Subscription id">
          <input className="input" value={subscriptionId} onChange={(e) => setSubscription(e.target.value)} />
        </Field>
        <Field label="Services" hint="Comma separated, for example voice, ai, translation.">
          <input className="input" value={services} onChange={(e) => setServices(e.target.value)} />
        </Field>
        <Field label="Metadata" hint="One key=value per line, at most 20.">
          <textarea className="input font-mono text-xs" rows={3} value={metadata} onChange={(e) => setMetadata(e.target.value)} />
        </Field>
      </div>
      {touched && err && (
        <p className="mb-2 text-sm text-rose-700" role="alert">
          {err}
        </p>
      )}
      <ErrorNote error={act.error} />
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="workstation-edit-save">
          {act.busy && <Spinner />}Save changes
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={act.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

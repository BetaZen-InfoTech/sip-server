import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  appsApi,
  bzDids,
  type BzAllocationStatus,
  type BzDidDetail,
  type BzDidHealth,
  type BzDidHistoryRow,
  type BzDidPatch,
  type BzNumberType,
  type BzOffsetPage,
  type BzOperationalStatus,
  type BzOwnerDid,
  type BzProviderStatus,
} from '../../api-bizenly';
import { Pagination } from '../../table';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, formatTime, Loading, LoadFailed, Spinner, useTick } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { UUID_RE } from './common';

/** Shared pieces of the four DID sections (inventory, assignments, invalid DIDs, released DIDs). */

type Tone = 'green' | 'amber' | 'red' | 'gray' | 'blue';

export const PROVIDER_STATUSES: BzProviderStatus[] = ['pending_activation', 'active', 'suspended', 'invalid', 'disconnected', 'unknown'];
export const ALLOCATION_STATUSES: BzAllocationStatus[] = ['available', 'reserved', 'assigned', 'release_pending', 'quarantined', 'released', 'retired'];
export const OPERATIONAL_STATUSES: BzOperationalStatus[] = ['ready', 'busy', 'degraded', 'unreachable', 'maintenance', 'unknown'];
export const NUMBER_TYPES: BzNumberType[] = ['geographic', 'mobile', 'toll_free', 'national', 'unknown'];
export const HEALTH_STATES = ['ok', 'degraded', 'invalid'] as const;

const PROVIDER_TONE: Record<string, Tone> = { active: 'green', pending_activation: 'blue', suspended: 'amber', invalid: 'red', disconnected: 'red', unknown: 'gray' };
const ALLOCATION_TONE: Record<string, Tone> = { available: 'green', reserved: 'blue', assigned: 'blue', release_pending: 'amber', quarantined: 'amber', released: 'gray', retired: 'gray' };
const OPERATIONAL_TONE: Record<string, Tone> = { ready: 'green', busy: 'blue', degraded: 'amber', unreachable: 'red', maintenance: 'amber', unknown: 'gray' };
const HEALTH_TONE: Record<string, Tone> = { ok: 'green', degraded: 'amber', invalid: 'red' };

export const label = (s: string) => s.replace(/_/g, ' ');

export const ProviderBadge = ({ value }: { value: string }) => (
  <span data-testid="did-provider-status">
    <Badge tone={PROVIDER_TONE[value] ?? 'gray'}>{label(value)}</Badge>
  </span>
);
export const AllocationBadge = ({ value }: { value: string }) => (
  <span data-testid="did-allocation-status">
    <Badge tone={ALLOCATION_TONE[value] ?? 'gray'}>{label(value)}</Badge>
  </span>
);
export const OperationalBadge = ({ value }: { value: string }) => (
  <span data-testid="did-operational-status">
    <Badge tone={OPERATIONAL_TONE[value] ?? 'gray'}>{label(value)}</Badge>
  </span>
);
export const HealthBadge = ({ health }: { health: BzDidHealth }) => (
  <span data-testid="did-health">
    <Badge tone={HEALTH_TONE[health.state] ?? 'gray'}>{health.state}</Badge>
  </span>
);

/** The three statuses of a DID, each with its own badge and a caption so they are never confused. */
export function StatusTrio({ did }: { did: Pick<BzOwnerDid, 'providerStatus' | 'allocationStatus' | 'operationalStatus'> }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-1 text-[11px] text-slate-500">
        provider <ProviderBadge value={did.providerStatus} />
      </span>
      <span className="flex items-center gap-1 text-[11px] text-slate-500">
        allocation <AllocationBadge value={did.allocationStatus} />
      </span>
      <span className="flex items-center gap-1 text-[11px] text-slate-500">
        operational <OperationalBadge value={did.operationalStatus} />
      </span>
    </div>
  );
}

export const FAILURE_CLASS_HELP: Record<string, string> = {
  operator_suspension: 'The operator suspended the number. Only the operator can reactivate it; the controller cannot fix this.',
  invalid_provider_assignment: 'The operator does not recognise the number on the trunk. Check the number with the operator, then re-verify.',
  trunk_failure: 'The trunk that carries the number is failing. Check the trunk under SIP trunks.',
  unauthorised_caller_id: 'An endpoint presents this number as caller ID without being allowed to. Fix the endpoint or the assignment.',
  repeated_routing_failures: 'Several calls to or from this number failed without a success. Check routing and the trunk.',
  provider_rejection: 'The operator rejected calls with provider-side causes. Raise it with the operator.',
  configuration_mismatch: 'The number is enabled but its trunk is missing or disabled. Fix the trunk or the number.',
  expired_entitlement: 'The workstation holding the number is suspended or decommissioned.',
  workstation_mapping_mismatch: 'The number is assigned to a workstation that is no longer mapped to this application.',
};

export function Countdown({ until, endedLabel = 'elapsed' }: { until: string | null; endedLabel?: string }) {
  useTick(1000);
  if (!until) return <span className="text-slate-400">-</span>;
  const ms = new Date(until).getTime() - Date.now();
  if (Number.isNaN(ms)) return <span className="text-slate-400">-</span>;
  if (ms <= 0) return <span className="text-xs text-slate-600">{endedLabel}</span>;
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const txt = d > 0 ? `${d}d ${h}h ${m}m` : h > 0 ? `${h}h ${m}m ${s % 60}s` : `${m}m ${s % 60}s`;
  return (
    <span className="font-mono text-xs" title={formatTime(until)} data-testid="did-countdown">
      {txt}
    </span>
  );
}

export const money = (c: { amountMinor: number; currency: string } | null) => (c ? `${(c.amountMinor / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })} ${c.currency}` : '-');

/** Debounced copy of a value (typing in a search box must not fire a request per key). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** `?a=b&c=d` from the non-empty values (offset cursor `o<n>` is added from the page). */
export function buildQuery(params: Record<string, string>, page: number, pageSize: number): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v);
  p.set('limit', String(pageSize));
  if (page > 1) p.set('cursor', `o${(page - 1) * pageSize}`);
  return `?${p.toString()}`;
}

/** Server-paged list (offset cursor + total). The page returns to 1 whenever a filter changes. */
export function useOffsetList<T>(fetchPage: (query: string) => Promise<BzOffsetPage<T>>, params: Record<string, string>, pageSize = 25, enabled = true) {
  const key = JSON.stringify(params);
  const [pg, setPg] = useState({ key, page: 1 });
  const page = pg.key === key ? pg.page : 1;
  const res = useResource(() => (enabled ? fetchPage(buildQuery(params, page, pageSize)) : Promise.resolve({ items: [], total: 0, nextCursor: null } as BzOffsetPage<T>)), [key, page, pageSize, enabled]);
  const total = res.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  return { ...res, page, pageCount, total, setPage: (n: number) => setPg({ key, page: n }), pageSize };
}

export function ListGate<T>({ list, empty, children }: { list: { data: BzOffsetPage<T> | null; error: unknown; loading: boolean; reload: (background?: boolean) => Promise<void> }; empty: ReactNode; children: (rows: T[]) => ReactNode }) {
  if (!list.data) return list.error ? <LoadFailed error={list.error} onRetry={() => void list.reload()} /> : <Loading />;
  return (
    <>
      <ErrorNote error={list.error} />
      {list.data.items.length === 0 ? <EmptyState testId="did-list-empty">{empty}</EmptyState> : children(list.data.items)}
    </>
  );
}

export function PageBar({ list }: { list: { page: number; pageCount: number; setPage: (n: number) => void; total: number; pageSize: number; data: BzOffsetPage<unknown> | null } }) {
  return (
    <>
      <Pagination page={list.page} pageCount={list.pageCount} onPage={list.setPage} />
      <p className="mt-1 text-xs text-slate-500" data-testid="did-total">
        {list.data?.items.length ?? 0} of {list.total} numbers shown.
      </p>
    </>
  );
}

export const historyEndLabel = (r: BzDidHistoryRow) => (r.endedAt ? label(r.endReason ?? 'ended') : 'open');

/** History rows of one DID or workstation, as a table. */
export function HistoryTable({ rows }: { rows: BzDidHistoryRow[] }) {
  if (rows.length === 0) return <EmptyState testId="did-history-empty">No assignment period has been recorded yet.</EmptyState>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs" data-testid="did-history-table">
        <thead className="text-left text-slate-500">
          <tr>
            <th className="py-1 pr-3">Number</th>
            <th className="pr-3">Workstation</th>
            <th className="pr-3">Started</th>
            <th className="pr-3">Ended</th>
            <th className="pr-3">Outcome</th>
            <th>By</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100">
              <td className="py-1 pr-3 font-mono">{r.number}</td>
              <td className="pr-3">{r.workstationId ?? <span className="text-slate-400">tenant-wide</span>}</td>
              <td className="pr-3">{formatTime(r.startedAt)}</td>
              <td className="pr-3">{r.endedAt ? formatTime(r.endedAt) : '-'}</td>
              <td className="pr-3">
                {historyEndLabel(r)}
                {r.replacedBy && <span className="ml-1 text-slate-500">(replaced)</span>}
                {r.source === 'migration' && <span className="ml-1 text-slate-400">(from before the upgrade)</span>}
              </td>
              <td>
                {r.startedBy.type}
                {r.endedBy ? ` / ${r.endedBy.type}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const intOrNull = (s: string): { value: number | null; error: string | null } => {
  const t = s.trim();
  if (!t) return { value: null, error: null };
  if (!/^\d{1,6}$/.test(t)) return { value: null, error: 'Use a whole number of 0 to 999999, or leave empty for no limit.' };
  return { value: Number(t), error: null };
};

/** Owner attribute editor. Sends only what changed, with the version the form was loaded at. */
export function DidAttributeEditor({ appId, did, onSaved }: { appId: string; did: BzOwnerDid; onSaved: (d: BzOwnerDid) => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const apps = useResource(async () => (await appsApi.list()).applications, []);
  const init = useMemo(
    () => ({
      providerStatus: did.providerStatus,
      country: did.country ?? '',
      region: did.region ?? '',
      numberType: did.numberType,
      inbound: did.capabilities.inbound,
      outbound: did.capabilities.outbound,
      callerId: did.capabilities.callerId,
      sharing: did.sharing,
      maxConcurrent: did.maxConcurrent === null ? '' : String(did.maxConcurrent),
      costAmount: did.monthlyCost ? (did.monthlyCost.amountMinor / 100).toFixed(2) : '',
      costCurrency: did.monthlyCost?.currency ?? 'INR',
      offered: did.offeredAppIds,
    }),
    [did],
  );
  const [f, setF] = useState(init);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => setF(init), [init]);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const mc = intOrNull(f.maxConcurrent);
  const costOk = f.costAmount.trim() === '' || /^\d{1,9}(\.\d{1,2})?$/.test(f.costAmount.trim());
  const countryOk = f.country.trim() === '' || /^[A-Za-z]{2}$/.test(f.country.trim());
  const regionOk = f.region.length <= 60;
  const currencyOk = f.costAmount.trim() === '' || /^[A-Za-z]{3}$/.test(f.costCurrency.trim());
  const err =
    mc.error ??
    (!costOk ? 'The monthly cost has at most 2 decimals, for example 499.00.' : null) ??
    (!currencyOk ? 'The currency is a 3 letter code such as INR.' : null) ??
    (!countryOk ? 'The country is a 2 letter ISO code such as IN.' : null) ??
    (!regionOk ? 'The region has at most 60 characters.' : null);

  const body: BzDidPatch = {};
  if (f.providerStatus !== init.providerStatus) body.providerStatus = f.providerStatus;
  if (f.country.trim().toUpperCase() !== init.country) body.country = f.country.trim() ? f.country.trim().toUpperCase() : null;
  if (f.region.trim() !== init.region) body.region = f.region.trim() || null;
  if (f.numberType !== init.numberType) body.numberType = f.numberType;
  if (f.inbound !== init.inbound || f.outbound !== init.outbound || f.callerId !== init.callerId) body.capabilities = { inbound: f.inbound, outbound: f.outbound, callerId: f.callerId };
  if (f.sharing !== init.sharing) body.sharing = f.sharing;
  if (f.maxConcurrent.trim() !== init.maxConcurrent) body.maxConcurrent = mc.value;
  if (f.costAmount.trim() !== init.costAmount || (f.costAmount.trim() !== '' && f.costCurrency.trim().toUpperCase() !== init.costCurrency)) {
    body.monthlyCost = f.costAmount.trim() === '' ? null : { amountMinor: Math.round(Number(f.costAmount.trim()) * 100), currency: f.costCurrency.trim().toUpperCase() };
  }
  if (JSON.stringify([...f.offered].sort()) !== JSON.stringify([...init.offered].sort())) body.offeredAppIds = f.offered;
  const changed = Object.keys(body).length > 0;

  async function save() {
    setTouched(true);
    setSaved(false);
    if (err || !changed) return;
    const r = await act.run(() => withStepUp(() => bzDids.patch(appId, did.id ?? did.number, { ...body, expectedVersion: did.version })));
    if (r) {
      setSaved(true);
      onSaved(r.did);
    }
  }

  const conflict = !!act.error && typeof act.error === 'object' && 'code' in act.error && (act.error as { code?: string }).code === 'version_conflict';

  return (
    <form
      className="mt-3 rounded-lg border border-slate-300 bg-slate-50 p-4"
      aria-label="Edit DID attributes"
      data-testid="did-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h4 className="font-medium">Attributes (owner)</h4>
      <p className="mt-1 text-sm text-slate-600">
        Changing the provider status, sharing or the offered applications needs fresh two-factor confirmation. The provider status records what the operator told you; the controller cannot change it at the operator. Sharing "shared" is only valid when
        the number also has an explicit routing target (IVR, AI or endpoint) so inbound calls know which tenant owns them.
      </p>
      <div className="mt-3 grid gap-x-4 sm:grid-cols-3">
        <Field label="Provider status">
          <select className="input" value={f.providerStatus} onChange={(e) => set('providerStatus', e.target.value as BzProviderStatus)} data-testid="did-edit-provider-status">
            {PROVIDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Number type">
          <select className="input" value={f.numberType} onChange={(e) => set('numberType', e.target.value as BzNumberType)} data-testid="did-edit-number-type">
            {NUMBER_TYPES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Sharing" hint="Applications cannot make a number shared.">
          <select className="input" value={f.sharing} onChange={(e) => set('sharing', e.target.value as 'dedicated' | 'shared')} data-testid="did-edit-sharing">
            <option value="dedicated">dedicated</option>
            <option value="shared">shared</option>
          </select>
        </Field>
        <Field label="Country" hint="ISO code, for example IN.">
          <input className="input" value={f.country} maxLength={2} onChange={(e) => set('country', e.target.value)} data-testid="did-edit-country" />
        </Field>
        <Field label="Region / telecom circle">
          <input className="input" value={f.region} maxLength={60} onChange={(e) => set('region', e.target.value)} data-testid="did-edit-region" />
        </Field>
        <Field label="Max concurrent calls" hint="Empty = no per-number limit.">
          <input className="input" inputMode="numeric" value={f.maxConcurrent} onChange={(e) => set('maxConcurrent', e.target.value)} data-testid="did-edit-max-concurrent" />
        </Field>
        <Field label="Monthly cost" hint="Empty = not recorded.">
          <input className="input" inputMode="decimal" value={f.costAmount} onChange={(e) => set('costAmount', e.target.value)} data-testid="did-edit-cost" />
        </Field>
        <Field label="Currency">
          <input className="input" value={f.costCurrency} maxLength={3} onChange={(e) => set('costCurrency', e.target.value)} />
        </Field>
        <div className="mb-4">
          <span className="label">Capabilities</span>
          {(['inbound', 'outbound', 'callerId'] as const).map((c) => (
            <label key={c} className="mr-3 inline-flex items-center gap-1 text-sm">
              <input type="checkbox" checked={f[c]} onChange={(e) => set(c, e.target.checked)} data-testid={`did-edit-cap-${c}`} />
              {c === 'callerId' ? 'caller ID' : c}
            </label>
          ))}
        </div>
      </div>
      <fieldset className="mb-3">
        <legend className="label">Offered applications</legend>
        <p className="mb-1 text-xs text-slate-500">Applications that may see and take this number while it is available. Applications with "all available" pool access see every number regardless.</p>
        {apps.data === null ? (
          apps.error ? <ErrorNote error={apps.error} /> : <Loading />
        ) : apps.data.length === 0 ? (
          <p className="text-sm text-slate-500">No application exists.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {apps.data.map((a) => (
              <label key={a.id} className="inline-flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  checked={f.offered.includes(a.id)}
                  onChange={(e) => set('offered', e.target.checked ? [...f.offered, a.id] : f.offered.filter((x) => x !== a.id))}
                  data-testid={`did-edit-offer-${a.id}`}
                />
                {a.name} <span className="text-xs text-slate-400">({a.kind})</span>
              </label>
            ))}
            {f.offered.filter((id) => UUID_RE.test(id) && !apps.data!.some((a) => a.id === id)).map((id) => (
              <label key={id} className="inline-flex items-center gap-1 text-sm">
                <input type="checkbox" checked onChange={() => set('offered', f.offered.filter((x) => x !== id))} />
                <span className="font-mono text-xs">{id}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {touched && err && (
        <p className="mb-2 text-sm text-rose-700" role="alert" data-testid="did-edit-validation">
          {err}
        </p>
      )}
      {touched && !err && !changed && <p className="mb-2 text-sm text-slate-600">Nothing changed.</p>}
      {conflict && <p className="mb-2 text-sm text-amber-800">Someone changed this number meanwhile. Close and reopen it to load the current version, then repeat your change.</p>}
      <ErrorNote error={act.error} />
      {saved && (
        <p className="mb-2 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="did-edit-saved">
          Saved. Applications are notified of the change through the integration change feed.
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="did-edit-save">
        {act.busy && <Spinner />}Save attributes
      </button>
    </form>
  );
}

/** Owner maintenance: while on, the number is not offered for reservation or assignment (it keeps its holder and its calls). */
function MaintenanceToggle({ appId, did, onChanged }: { appId: string; did: BzOwnerDid; onChanged: () => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const [reason, setReason] = useState('');
  const on = did.ownerMaintenance === true;
  return (
    <div className="mt-3 rounded border border-slate-200 p-3 text-sm" data-testid="did-maintenance">
      <div className="flex flex-wrap items-center gap-2">
        <strong>Maintenance</strong>
        <Badge tone={on ? 'amber' : 'gray'}>{on ? 'on' : 'off'}</Badge>
        <input className="input w-56" placeholder="Reason (optional)" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Maintenance reason" data-testid="did-maintenance-reason" />
        <button
          type="button"
          className="btn btn-secondary"
          disabled={act.busy}
          onClick={() => void act.run(() => withStepUp(() => bzDids.setMaintenance(appId, did.id ?? did.number, { on: !on, ...(reason.trim() ? { reason: reason.trim() } : {}) }))).then((r) => r && onChanged())}
          data-testid="did-maintenance-toggle"
        >
          {on ? 'End maintenance' : 'Start maintenance'}
        </button>
      </div>
      <p className="mt-1 text-xs text-slate-500">Use it while you move the number to another connection. It stays out of the available pool; existing calls are not touched. Needs fresh two-factor confirmation and is audited.</p>
      <ErrorNote error={act.error} />
    </div>
  );
}

/** Detail of one DID: facts, health checks, release jobs, quarantine and history; optionally the owner editor. */
export function DidDetailPanel({ appId, didRef, editable, onClose, onChanged }: { appId: string; didRef: string; editable?: boolean; onClose: () => void; onChanged?: () => void }) {
  const res = useResource(() => bzDids.detail(appId, didRef), [appId, didRef]);
  const d: BzDidDetail | null = res.data;
  return (
    <div className="mb-4 rounded-lg border border-slate-300 bg-white p-4" data-testid="did-detail">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">
          Number <span className="font-mono">{d?.did.number ?? didRef}</span>
        </h3>
        <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose} data-testid="did-detail-close">
          Close
        </button>
      </div>
      {!d ? (
        res.error ? <LoadFailed error={res.error} onRetry={() => void res.reload()} /> : <Loading />
      ) : (
        <>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-slate-500">Statuses</dt>
              <dd>
                <StatusTrio did={d.did} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Health</dt>
              <dd>
                <HealthBadge health={d.did.health} />
                {d.did.health.failureClass && <span className="ml-1 text-xs">{label(d.did.health.failureClass)}</span>}
                {d.did.health.failureReason && <p className="text-xs text-slate-500">{d.did.health.failureReason}</p>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Trunk / operator</dt>
              <dd>
                {d.did.trunkName ?? '-'} {d.did.operator && <span className="text-xs text-slate-500">({d.did.operator})</span>}
                {d.did.trunkEnabled === false && <span className="ml-1 text-xs text-rose-700">trunk disabled</span>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Assignment</dt>
              <dd>
                {d.did.allocation ? `${d.did.allocation.applicationName ?? d.did.allocation.applicationId}${d.did.allocation.workstationId ? ' / ' + d.did.allocation.workstationId : ''}` : 'not assigned'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Last verified / last success</dt>
              <dd className="text-xs">
                {d.did.lastVerifiedAt ? formatTime(d.did.lastVerifiedAt) : 'never'} / {d.did.lastSuccessAt ? formatTime(d.did.lastSuccessAt) : 'never'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Version</dt>
              <dd className="font-mono text-xs">{d.did.version}</dd>
            </div>
          </dl>

          {editable && <MaintenanceToggle appId={appId} did={d.did} onChanged={() => { void res.reload(true); onChanged?.(); }} />}

          {editable && (
            <DidAttributeEditor
              appId={appId}
              did={d.did}
              onSaved={() => {
                void res.reload(true);
                onChanged?.();
              }}
            />
          )}

          <h4 className="mt-4 text-sm font-medium">Assignment history</h4>
          <HistoryTable rows={d.history} />

          <h4 className="mt-4 text-sm font-medium">Health checks</h4>
          {d.healthChecks.length === 0 ? (
            <p className="text-sm text-slate-500">No health check has been stored yet. Use Verify on the Invalid DIDs page.</p>
          ) : (
            <ul className="mt-1 space-y-1 text-xs" data-testid="did-health-checks">
              {d.healthChecks.slice(0, 10).map((h) => (
                <li key={h.id}>
                  {formatTime(h.at)} ({h.source}): {h.health.state}
                  {h.health.failureClass ? `, ${label(h.health.failureClass)}` : ''}; {h.checks.filter((c) => !c.ok).map((c) => c.name).join(', ') || 'all checks passed'}
                </li>
              ))}
            </ul>
          )}

          {d.releaseJobs.length > 0 && (
            <>
              <h4 className="mt-4 text-sm font-medium">Release jobs</h4>
              <ul className="mt-1 space-y-1 text-xs">
                {d.releaseJobs.map((j) => (
                  <li key={j.id}>
                    {formatTime(j.createdAt)}: <strong>{label(j.state)}</strong> (policy {j.activeCalls}){j.error ? `, ${j.error.message}` : ''}
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.quarantine.length > 0 && (
            <>
              <h4 className="mt-4 text-sm font-medium">Quarantine</h4>
              <ul className="mt-1 space-y-1 text-xs">
                {d.quarantine.map((q) => (
                  <li key={q.id}>
                    {formatTime(q.startedAt)} until {formatTime(q.until)}
                    {q.endedAt ? `, ended ${formatTime(q.endedAt)} (${q.outcome ?? 'ended'})` : ', still running'}
                    {q.reason ? `: ${q.reason}` : ''}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Filter select with an "all" entry, used by the section toolbars. */
export function FilterBox({ label: l, value, onChange, options, testId }: { label: string; value: string; onChange: (v: string) => void; options: readonly string[]; testId: string }) {
  return (
    <select className="input w-auto" aria-label={l} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
      <option value="">{l}: all</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {label(o)}
        </option>
      ))}
    </select>
  );
}

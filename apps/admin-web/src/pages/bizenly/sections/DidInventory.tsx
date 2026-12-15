import { useState } from 'react';
import { bzDids, type BzOwnerDid } from '../../../api-bizenly';
import { DataTable, type Column } from '../../../table';
import { ErrorNote, formatTime, Spinner } from '../../../ui';
import { useAction } from '../../applications/hooks';
import { downloadFile, qs } from '../../ops-common';
import { useResource } from '../../applications/hooks';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';
import {
  ALLOCATION_STATUSES,
  DidDetailPanel,
  FilterBox,
  HEALTH_STATES,
  HealthBadge,
  label,
  ListGate,
  money,
  NUMBER_TYPES,
  OPERATIONAL_STATUSES,
  PageBar,
  PROVIDER_STATUSES,
  StatusTrio,
  useDebounced,
  useOffsetList,
} from '../did-common';

const SCOPES = [
  { v: 'all', t: 'Whole inventory' },
  { v: 'mine', t: 'Assigned to this application' },
  { v: 'available', t: 'Available' },
  { v: 'offered', t: 'Offered to this application' },
];
const SORTS = [
  { v: 'number', t: 'Number, ascending' },
  { v: '-number', t: 'Number, descending' },
  { v: '-updated', t: 'Recently changed' },
  { v: 'updated', t: 'Least recently changed' },
];

const OPERATOR_RE = /^[a-z]{2,20}$/;

/** Owner DID inventory: every number with its three statuses (provider, allocation, operational), filters, export and the attribute editor. */
export default function DidInventory({ appId }: SectionProps) {
  const [f, setF] = useState({ scope: 'all', operator: '', region: '', country: '', numberType: '', allocationStatus: '', providerStatus: '', operationalStatus: '', health: '', sharing: '', search: '', sort: 'number' });
  const [selected, setSelected] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const search = useDebounced(f.search.trim());
  const operator = useDebounced(f.operator.trim().toLowerCase());
  const region = useDebounced(f.region.trim());
  const country = useDebounced(f.country.trim().toUpperCase());

  const searchErr = f.search.trim() && !/^\+?\d{1,15}$/.test(f.search.trim()) ? 'Search by digits of the number, optionally starting with +.' : null;
  const operatorErr = f.operator.trim() && !OPERATOR_RE.test(f.operator.trim().toLowerCase()) ? 'The operator is 2 to 20 letters, for example jio, airtel, vi or bsnl.' : null;
  const countryErr = f.country.trim() && !/^[A-Za-z]{2}$/.test(f.country.trim()) ? 'The country is a 2 letter code such as IN.' : null;
  const invalidInput = !!(searchErr || operatorErr || countryErr);

  const params: Record<string, string> = {
    scope: f.scope === 'all' ? '' : f.scope,
    operator: operatorErr ? '' : operator,
    region,
    country: countryErr ? '' : country,
    numberType: f.numberType,
    allocationStatus: f.allocationStatus,
    providerStatus: f.providerStatus,
    operationalStatus: f.operationalStatus,
    health: f.health,
    sharing: f.sharing,
    search: searchErr ? '' : search,
    sort: f.sort === 'number' ? '' : f.sort,
  };
  const list = useOffsetList((q) => bzDids.list(appId, q), params, 25);
  const summary = useResource(() => bzDids.summary(appId), [appId]);
  const exp = useAction();
  const [exported, setExported] = useState(false);

  async function exportCsv() {
    setExported(false);
    const p = { ...params, sort: params.sort };
    const r = await exp.run(() => downloadFile(bzDids.exportPath(appId, qs(p)), 'did-inventory.csv'));
    void r;
    setExported(true);
  }

  const columns: Column<BzOwnerDid>[] = [
    {
      id: 'number',
      header: 'Number',
      cell: (d) => (
        <button type="button" className="font-mono font-medium text-sky-700 underline" onClick={() => setSelected(d.id ?? d.number)} data-testid={`did-open-${d.number}`}>
          {d.number}
        </button>
      ),
    },
    { id: 'statuses', header: 'Statuses', cell: (d) => <StatusTrio did={d} /> },
    { id: 'health', header: 'Health', hideBelow: 'sm', cell: (d) => <HealthBadge health={d.health} /> },
    {
      id: 'operator',
      header: 'Operator / region',
      hideBelow: 'sm',
      cell: (d) => (
        <>
          {d.operator ?? '-'}
          <span className="block text-xs text-slate-500">
            {[d.country, d.region].filter(Boolean).join(' / ') || '-'} {d.numberType !== 'unknown' && `(${label(d.numberType)})`}
          </span>
        </>
      ),
    },
    {
      id: 'assignment',
      header: 'Assigned to',
      hideBelow: 'md',
      cell: (d) =>
        d.allocation ? (
          <span className="text-xs">
            {d.allocation.applicationName ?? d.allocation.applicationId}
            {d.allocation.workstationId && <span className="block font-mono">{d.allocation.workstationId}</span>}
          </span>
        ) : (
          <span className="text-slate-400">-</span>
        ),
    },
    {
      id: 'limits',
      header: 'Limits and cost',
      hideBelow: 'md',
      cell: (d) => (
        <span className="text-xs">
          {d.sharing}
          <span className="block">max {d.maxConcurrent ?? 'no limit'} calls</span>
          <span className="block">{money(d.monthlyCost)}</span>
        </span>
      ),
    },
    { id: 'updated', header: 'Updated', hideBelow: 'md', cell: (d) => <span className="text-xs">{formatTime(d.updatedAt)}</span> },
  ];

  const s = summary.data;
  return (
    <section className="card p-5" data-testid="bizenly-did-inventory">
      <SectionHeader
        title="DID Inventory"
        actions={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                void list.reload();
                void summary.reload(true);
              }}
              data-testid="did-refresh"
            >
              Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void exportCsv()} disabled={exp.busy || invalidInput} data-testid="did-export">
              {exp.busy && <Spinner />}Export CSV
            </button>
          </>
        }
        help={
          <>
            <p>
              Every number on this controller has three independent statuses. <strong>Provider status</strong> is what the operator says about the number (you record it here). <strong>Allocation status</strong> says who holds it on the controller
              (available, reserved, assigned, being released, quarantined, retired). <strong>Operational status</strong> is measured: whether it can carry calls right now. A number is assignable only when it is enabled, provider-active and
              available.
            </p>
            <p>
              <strong>Automatic:</strong> allocation status, operational status and health. <strong>Done by you:</strong> provider status, region, country, type, capabilities, cost, concurrency limit, sharing and which applications are offered the
              number. <strong>Done at the operator:</strong> buying, activating or cancelling the number itself; nothing here changes the operator subscription.
            </p>
            <p>The export contains the numbers that match the current filters (at most 20000) and is recorded in the audit log.</p>
          </>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6" data-testid="did-summary">
        {summary.data === null ? (
          <p className="col-span-full text-sm text-slate-500">{summary.error ? 'The summary could not be loaded.' : 'Loading summary...'}</p>
        ) : (
          <>
            <Tile name="Total numbers" value={s!.total} />
            <Tile name="Assigned here" value={s!.thisApplication.assigned} onClick={() => set('scope')('mine')} />
            <Tile name="Offered here" value={s!.thisApplication.offered} onClick={() => set('scope')('offered')} />
            <Tile name="Available" value={s!.byAllocationStatus.available ?? 0} onClick={() => set('allocationStatus')('available')} />
            <Tile name="Health invalid" value={s!.byHealth.invalid ?? 0} tone="red" onClick={() => set('health')('invalid')} />
            <Tile name="Health degraded" value={s!.byHealth.degraded ?? 0} tone="amber" onClick={() => set('health')('degraded')} />
          </>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-end gap-2" data-testid="did-filters">
        <input className="input w-44" placeholder="Search digits" aria-label="Search number" value={f.search} onChange={(e) => set('search')(e.target.value)} data-testid="did-search" />
        <select className="input w-auto" aria-label="Scope" value={f.scope} onChange={(e) => set('scope')(e.target.value)} data-testid="did-filter-scope">
          {SCOPES.map((o) => (
            <option key={o.v} value={o.v}>
              {o.t}
            </option>
          ))}
        </select>
        <FilterBox label="Provider status" value={f.providerStatus} onChange={set('providerStatus')} options={PROVIDER_STATUSES} testId="did-filter-provider" />
        <FilterBox label="Allocation status" value={f.allocationStatus} onChange={set('allocationStatus')} options={ALLOCATION_STATUSES} testId="did-filter-allocation" />
        <FilterBox label="Operational status" value={f.operationalStatus} onChange={set('operationalStatus')} options={OPERATIONAL_STATUSES} testId="did-filter-operational" />
        <FilterBox label="Health" value={f.health} onChange={set('health')} options={HEALTH_STATES} testId="did-filter-health" />
        <FilterBox label="Type" value={f.numberType} onChange={set('numberType')} options={NUMBER_TYPES} testId="did-filter-type" />
        <FilterBox label="Sharing" value={f.sharing} onChange={set('sharing')} options={['dedicated', 'shared']} testId="did-filter-sharing" />
        <input className="input w-28" placeholder="Operator" aria-label="Operator" value={f.operator} onChange={(e) => set('operator')(e.target.value)} data-testid="did-filter-operator" />
        <input className="input w-32" placeholder="Region" aria-label="Region" value={f.region} onChange={(e) => set('region')(e.target.value)} data-testid="did-filter-region" />
        <input className="input w-20" placeholder="Country" aria-label="Country" maxLength={2} value={f.country} onChange={(e) => set('country')(e.target.value)} data-testid="did-filter-country" />
        <select className="input w-auto" aria-label="Sort" value={f.sort} onChange={(e) => set('sort')(e.target.value)} data-testid="did-sort">
          {SORTS.map((o) => (
            <option key={o.v} value={o.v}>
              {o.t}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-secondary px-3 py-1" onClick={() => setF({ scope: 'all', operator: '', region: '', country: '', numberType: '', allocationStatus: '', providerStatus: '', operationalStatus: '', health: '', sharing: '', search: '', sort: 'number' })} data-testid="did-filters-clear">
          Clear filters
        </button>
      </div>
      {(searchErr || operatorErr || countryErr) && (
        <p className="mb-2 text-sm text-rose-700" role="alert" data-testid="did-filter-validation">
          {searchErr ?? operatorErr ?? countryErr}
        </p>
      )}
      <ErrorNote error={exp.error} />
      {exported && !exp.error && (
        <p className="mb-2 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status">
          The export was downloaded.
        </p>
      )}

      {selected && <DidDetailPanel appId={appId} didRef={selected} editable onClose={() => setSelected(null)} onChanged={() => { void list.reload(true); void summary.reload(true); }} />}

      <ListGate list={list} empty="No number matches the filters. If the inventory is empty, add numbers under SIP trunks first; they appear here automatically.">
        {(rows) => (
          <>
            <DataTable rows={rows} columns={columns} rowKey={(d) => d.id ?? d.number} testId="bizenly-did-inventory-table" empty="No numbers." />
            <PageBar list={list} />
          </>
        )}
      </ListGate>
    </section>
  );
}

function Tile({ name, value, tone, onClick }: { name: string; value: number; tone?: 'red' | 'amber'; onClick?: () => void }) {
  const cls = tone === 'red' ? 'text-rose-700' : tone === 'amber' ? 'text-amber-700' : 'text-slate-900';
  const inner = (
    <>
      <span className="block text-xs text-slate-500">{name}</span>
      <span className={`text-xl font-semibold ${cls}`}>{value.toLocaleString()}</span>
    </>
  );
  return onClick ? (
    <button type="button" className="rounded-lg border border-slate-200 p-2 text-left hover:bg-slate-50" onClick={onClick} data-testid={`did-tile-${name.toLowerCase().replace(/\s+/g, '-')}`}>
      {inner}
    </button>
  ) : (
    <div className="rounded-lg border border-slate-200 p-2" data-testid={`did-tile-${name.toLowerCase().replace(/\s+/g, '-')}`}>
      {inner}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { bzRes, type BzWorkstation, type BzWorkstationStatus } from '../../../api-bizenly';
import { DataTable, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { EmptyState, ErrorNote, Field, formatTime, Loading, LoadFailed, Spinner } from '../../../ui';
import { useStepUp } from '../../../StepUp';
import { useAction } from '../../applications/hooks';
import { LoadMore } from '../../ops-common';
import { SectionHeader } from '../common';
import { bzLink, parseMetadata, parseServices, useCursorList, useHashRest, WS_ID_RE, WsStatusBadge } from '../res-common';
import { WorkstationDetail } from '../WorkstationDetail';
import type { SectionProps } from '../types';
import { AGENCY_PRESET_KEY } from './Agencies';

const STATUSES: BzWorkstationStatus[] = ['active', 'suspended', 'archived', 'decommissioning', 'decommissioned'];

function ProvisionForm({ appId, onDone, onCancel }: { appId: string; onDone: (ws: BzWorkstation, created: boolean) => void; onCancel: () => void }) {
  const act = useAction();
  const withStepUp = useStepUp();
  const [f, setF] = useState({ workstationId: '', displayName: '', agencyId: '', agencyName: '', externalTenantId: '', subscriptionId: '', services: '', metadata: '' });
  const [touched, setTouched] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const sv = parseServices(f.services);
  const md = parseMetadata(f.metadata);
  const idErr = !f.workstationId ? 'The workstation id is required.' : !WS_ID_RE.test(f.workstationId) ? 'Use 1 to 128 characters: letters, digits and _ . : -' : null;
  const agencyErr = f.agencyId && !WS_ID_RE.test(f.agencyId) ? 'The agency id may use letters, digits and _ . : - only.' : null;
  const err = idErr ?? agencyErr ?? (f.displayName.length > 120 ? 'The display name has at most 120 characters.' : null) ?? (f.agencyName.length > 120 ? 'The agency name has at most 120 characters.' : null) ?? sv.error ?? md.error;

  async function submit() {
    setTouched(true);
    if (err) return;
    const body = {
      workstationId: f.workstationId.trim(),
      ...(f.agencyId.trim() ? { agencyId: f.agencyId.trim() } : {}),
      ...(f.displayName.trim() ? { displayName: f.displayName.trim() } : {}),
      ...(f.agencyName.trim() ? { agencyName: f.agencyName.trim() } : {}),
      ...(f.externalTenantId.trim() ? { externalTenantId: f.externalTenantId.trim() } : {}),
      ...(f.subscriptionId.trim() ? { subscriptionId: f.subscriptionId.trim() } : {}),
      ...(sv.value.length ? { services: sv.value } : {}),
      ...(Object.keys(md.value).length ? { metadata: md.value } : {}),
    };
    const r = await act.run(() => withStepUp(() => bzRes.createWorkstation(appId, body)));
    if (r) onDone(r.workstation, r.created);
  }

  return (
    <form
      className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-4"
      aria-label="Provision workstation"
      data-testid="workstation-provision-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="font-medium">Provision a workstation</h3>
      <p className="mt-1 text-sm text-slate-600">
        Creates the workstation on this controller together with its tenant. If it already exists nothing is changed. If workstation management is set to "owner" in Permissions, the workstation must already be in the owner mapping. Requires fresh
        two-factor confirmation.
      </p>
      <div className="mt-3 grid gap-x-4 sm:grid-cols-2">
        <Field label="Workstation id" hint="The id Bizenly uses for this workstation, for example wsA1.">
          <input className="input font-mono" value={f.workstationId} onChange={set('workstationId')} autoComplete="off" data-testid="provision-workstation-id" />
        </Field>
        <Field label="Display name">
          <input className="input" value={f.displayName} onChange={set('displayName')} maxLength={130} />
        </Field>
        <Field label="Agency id" hint="Optional. Creates or joins this agency.">
          <input className="input font-mono" value={f.agencyId} onChange={set('agencyId')} autoComplete="off" />
        </Field>
        <Field label="Agency name">
          <input className="input" value={f.agencyName} onChange={set('agencyName')} maxLength={130} />
        </Field>
        <Field label="External tenant id">
          <input className="input" value={f.externalTenantId} onChange={set('externalTenantId')} />
        </Field>
        <Field label="Subscription id">
          <input className="input" value={f.subscriptionId} onChange={set('subscriptionId')} />
        </Field>
        <Field label="Services" hint="Comma separated, for example voice, ai.">
          <input className="input" value={f.services} onChange={set('services')} />
        </Field>
        <Field label="Metadata" hint="One key=value per line.">
          <textarea className="input font-mono text-xs" rows={2} value={f.metadata} onChange={set('metadata')} />
        </Field>
      </div>
      {touched && err && (
        <p className="mb-2 text-sm text-rose-700" role="alert" data-testid="provision-validation">
          {err}
        </p>
      )}
      <ErrorNote error={act.error} />
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="provision-submit">
          {act.busy && <Spinner />}Provision workstation
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={act.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Workstations of the Bizenly application: list, provision, and the detail page with the resource dashboard and lifecycle actions. */
export default function Workstations({ appId }: SectionProps) {
  const wsId = useHashRest('workstations');
  const [status, setStatus] = useState('');
  const [agency, setAgency] = useState('');
  const [provision, setProvision] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const preset = sessionStorage.getItem(AGENCY_PRESET_KEY);
    if (preset) {
      setAgency(preset);
      sessionStorage.removeItem(AGENCY_PRESET_KEY);
    }
  }, []);

  const list = useCursorList(
    (cursor) => bzRes.workstations(appId, `?limit=100${status ? `&status=${status}` : ''}${agency ? `&agencyId=${encodeURIComponent(agency)}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
    [appId, status, agency],
  );
  const agencies = useCursorList((cursor) => bzRes.agencies(appId, `?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [appId]);
  const rows = list.items ?? [];
  const table = useClientTable<BzWorkstation>(rows, {
    search: (w) => `${w.workstationId} ${w.displayName ?? ''} ${w.agencyName ?? ''} ${w.agencyId ?? ''} ${w.services.join(' ')}`,
    pageSize: 15,
    initialSort: { id: 'id', dir: 'asc' },
    sorters: { id: (w) => w.workstationId.toLowerCase(), status: (w) => w.status, updated: (w) => w.updatedAt },
  });

  const columns: Column<BzWorkstation>[] = [
    {
      id: 'id',
      header: 'Workstation',
      sort: (w) => w.workstationId,
      cell: (w) => (
        <a className="font-medium text-sky-700 underline" href={bzLink(appId, 'workstations', w.workstationId)} data-testid={`workstation-open-${w.workstationId}`}>
          {w.displayName ?? w.workstationId}
          {w.displayName && <span className="ml-2 font-mono text-xs text-slate-500">{w.workstationId}</span>}
        </a>
      ),
    },
    { id: 'agency', header: 'Agency', hideBelow: 'sm', cell: (w) => w.agencyName ?? w.agencyId ?? <span className="text-slate-400">-</span> },
    { id: 'status', header: 'Status', sort: (w) => w.status, cell: (w) => <WsStatusBadge status={w.status} /> },
    { id: 'services', header: 'Services', hideBelow: 'md', cell: (w) => (w.services.length ? w.services.join(', ') : '-') },
    { id: 'source', header: 'Source', hideBelow: 'md', cell: (w) => <span className="text-xs">{w.source === 'owner_mapping' ? 'owner mapping' : 'application'}</span> },
    { id: 'updated', header: 'Updated', hideBelow: 'md', sort: (w) => w.updatedAt, cell: (w) => <span className="text-xs">{formatTime(w.updatedAt)}</span> },
  ];

  if (wsId) {
    return (
      <section className="card p-5" data-testid="bizenly-workstations">
        <SectionHeader
          title="Workstation"
          help={
            <p>
              One workstation of the Bizenly application, with what it holds right now. <strong>Automatic:</strong> counts and state are read live. <strong>Your decisions:</strong> suspend, reactivate, archive and decommission. Suspend and
              archive keep everything; decommission releases the resources and cannot be undone.
            </p>
          }
        />
        <WorkstationDetail appId={appId} wsId={wsId} onChanged={() => void list.reload(true)} />
      </section>
    );
  }

  return (
    <section className="card p-5" data-testid="bizenly-workstations">
      <SectionHeader
        title="Workstations"
        actions={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => void list.reload()} disabled={list.loading} data-testid="workstations-refresh">
              Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setProvision((p) => !p)} data-testid="workstation-provision">
              Provision workstation
            </button>
          </>
        }
        help={
          <>
            <p>
              A workstation is one Bizenly work area (a team of employees) with its own tenant on this controller: its voice accounts, DIDs, channels and usage are kept apart from every other workstation. Bizenly can provision workstations itself when
              the Permissions page allows it; you can also provision them here.
            </p>
            <p>
              <strong>Automatic:</strong> tenant creation, isolation and the change notification to Bizenly. <strong>Done in Bizenly:</strong> deciding which workstation belongs to which customer. Open a workstation for its resource dashboard and the
              lifecycle actions.
            </p>
          </>
        }
      />
      {notice && (
        <p className="mb-3 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="workstations-notice">
          {notice}
        </p>
      )}
      {provision && (
        <ProvisionForm
          appId={appId}
          onCancel={() => setProvision(false)}
          onDone={(ws, created) => {
            setProvision(false);
            setNotice(created ? `Workstation ${ws.workstationId} was provisioned.` : `Workstation ${ws.workstationId} already existed; nothing was changed.`);
            void list.reload(true);
            void agencies.reload(true);
          }}
        />
      )}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search id, name, agency or service" testId="workstations-search" />
        <select className="input w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} data-testid="workstations-status-filter">
          <option value="">Status: all</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select className="input w-auto" aria-label="Agency" value={agency} onChange={(e) => setAgency(e.target.value)} data-testid="workstations-agency-filter">
          <option value="">Agency: all</option>
          {(agencies.items ?? []).map((a) => (
            <option key={a.agencyId} value={a.agencyId}>
              {a.name ?? a.agencyId}
            </option>
          ))}
        </select>
      </div>
      {list.items === null && list.loading ? (
        <Loading />
      ) : list.items === null && list.error ? (
        <LoadFailed error={list.error} onRetry={() => void list.reload()} />
      ) : (
        <>
          <ErrorNote error={list.error} />
          {rows.length === 0 && !status && !agency ? (
            <EmptyState testId="workstations-empty">No workstation exists yet. Provision one above, or let Bizenly provision workstations through the API once the integration is active.</EmptyState>
          ) : (
            <>
              <DataTable rows={table.rows} columns={columns} rowKey={(w) => w.workstationId} testId="bizenly-workstations-table" sort={table.sort} onSort={table.setSort} empty="No workstation matches the search or filter." />
              <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
              <p className="mt-2 text-xs text-slate-500">{table.total} of {rows.length} loaded workstations shown.</p>
              <LoadMore hasMore={list.hasMore} onMore={() => void list.loadMore()} busy={list.moreBusy} error={null} />
            </>
          )}
        </>
      )}
    </section>
  );
}

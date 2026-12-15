import { useState } from 'react';
import { bzRes, type BzChannelAllocationInput, type BzChannelsOverview } from '../../../api-bizenly';
import { DataTable, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, ErrorNote, Field, formatTime, Spinner } from '../../../ui';
import { useAction, useResource } from '../../applications/hooks';
import { ConfirmPanel, Section, Stat } from '../../ops-common';
import { LoadGate, SectionHeader } from '../common';
import { bzLink, num, useCursorList, WsStatusBadge } from '../res-common';
import type { SectionProps } from '../types';

type Alloc = BzChannelsOverview['allocations'][number];

const optInt = (s: string, min: number, max: number, label: string): { v: number | null; e: string | null } => {
  if (s.trim() === '') return { v: null, e: null };
  if (!/^\d+$/.test(s.trim())) return { v: null, e: `${label} must be a whole number.` };
  const n = Number(s);
  return n < min || n > max ? { v: null, e: `${label} must be between ${min} and ${max}.` } : { v: n, e: null };
};
const reqInt = (s: string, label: string, max = 100000): { v: number; e: string | null } => {
  if (!/^\d+$/.test(s.trim())) return { v: 0, e: `${label} must be a whole number of 0 or more.` };
  const n = Number(s);
  return n > max ? { v: n, e: `${label} must be at most ${max}.` } : { v: n, e: null };
};

function Editor({
  appId,
  ov,
  initial,
  workstationId,
  onDone,
  onCancel,
}: {
  appId: string;
  ov: BzChannelsOverview;
  initial: Alloc | null;
  workstationId: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const act = useAction();
  const a = initial;
  const [mode, setMode] = useState<'dedicated' | 'shared'>(a?.mode ?? 'dedicated');
  const [f, setF] = useState({
    channels: String(a?.channels ?? 0),
    burst: String(a?.burst ?? 0),
    inboundMax: a?.inboundMax?.toString() ?? '',
    outboundMax: a?.outboundMax?.toString() ?? '',
    cps: a?.cps?.toString() ?? '',
    maxCallDurationSec: a?.maxCallDurationSec?.toString() ?? '',
    dailyMinutes: a?.dailyMinutes?.toString() ?? '',
    monthlyMinutes: a?.monthlyMinutes?.toString() ?? '',
    aiSessions: a && a.aiSessions !== null ? String(a.aiSessions) : '',
    translationSessions: a && a.translationSessions !== null ? String(a.translationSessions) : '',
    conferenceLegs: a && a.conferenceLegs !== null ? String(a.conferenceLegs) : '',
    aiBudgetMinor: a?.aiBudgetMinor?.toString() ?? '',
  });
  const [touched, setTouched] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const channels = reqInt(f.channels, 'Channels');
  const burst = reqInt(f.burst, 'Burst');
  const inb = optInt(f.inboundMax, 0, 100000, 'Inbound maximum');
  const outb = optInt(f.outboundMax, 0, 100000, 'Outbound maximum');
  const cps = optInt(f.cps, 1, 1000, 'Calls per second');
  const dur = optInt(f.maxCallDurationSec, 30, 86400, 'Maximum call duration');
  const daily = optInt(f.dailyMinutes, 0, 10_000_000, 'Daily minutes');
  const monthly = optInt(f.monthlyMinutes, 0, 100_000_000, 'Monthly minutes');
  const ai = optInt(f.aiSessions, 0, 1000, 'AI sessions');
  const tr = optInt(f.translationSessions, 0, 1000, 'Translation sessions');
  const conf = optInt(f.conferenceLegs, 0, 1000, 'Conference legs');
  const budget = optInt(f.aiBudgetMinor, 0, 1_000_000_000, 'AI budget');

  const othersDedicated = ov.allocations.filter((x) => x.workstationId !== workstationId && x.mode === 'dedicated').reduce((s, x) => s + x.channels, 0);
  const wouldCommit = othersDedicated + (mode === 'dedicated' ? channels.v : 0);
  const room = ov.entitlements.channelsTotal - othersDedicated;
  const fieldErr = [channels, burst, inb, outb, cps, dur, daily, monthly, ai, tr, conf, budget].map((x) => x.e).find(Boolean) ?? null;
  const capErr = wouldCommit > ov.entitlements.channelsTotal ? `This would commit ${num(wouldCommit)} dedicated channels but the application total is ${num(ov.entitlements.channelsTotal)}. At most ${num(Math.max(0, room))} can go to this workstation.` : null;
  const err = fieldErr ?? capErr;

  async function save() {
    setTouched(true);
    if (err) return;
    const body: BzChannelAllocationInput = {
      mode,
      channels: channels.v,
      burst: burst.v,
      inboundMax: inb.v,
      outboundMax: outb.v,
      cps: cps.v,
      maxCallDurationSec: dur.v,
      dailyMinutes: daily.v,
      monthlyMinutes: monthly.v,
      // blank = null = no limit of the workstation's own (sent explicitly, so clearing a field on an edit removes the limit)
      aiSessions: ai.v,
      translationSessions: tr.v,
      conferenceLegs: conf.v,
      aiBudgetMinor: budget.v,
      ...(a ? { expectedVersion: a.version } : {}),
    };
    const r = await act.run(() => bzRes.putWorkstationChannels(appId, workstationId, body));
    if (r) onDone();
  }

  return (
    <form
      className="mb-4 rounded-lg border border-slate-300 bg-slate-50 p-4"
      aria-label="Channel allocation"
      data-testid="channel-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="font-medium">
        {a ? 'Edit' : 'Create'} the channel allocation of <span className="font-mono">{workstationId}</span>
      </h3>
      <p className="mt-1 text-sm text-slate-600">
        A dedicated allocation reserves channels for this workstation; a shared one lets it draw from the common pool. Dedicated channels in total cannot pass the application total ({num(ov.entitlements.channelsTotal)}); {num(Math.max(0, room))} remain for this
        workstation.
        {ov.entitlements.channelSelfService ? ' Bizenly may also change allocations itself (channel self-service is on).' : ''}
      </p>
      <div className="mt-3 grid gap-x-4 sm:grid-cols-3">
        <Field label="Mode">
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'dedicated' | 'shared')} data-testid="channel-mode">
            <option value="dedicated">Dedicated</option>
            <option value="shared">Shared pool</option>
          </select>
        </Field>
        <Field label="Channels" hint="Concurrent calls.">
          <input className="input" inputMode="numeric" value={f.channels} onChange={set('channels')} data-testid="channel-channels" />
        </Field>
        <Field label="Burst" hint="Extra calls allowed briefly.">
          <input className="input" inputMode="numeric" value={f.burst} onChange={set('burst')} />
        </Field>
        <Field label="Inbound maximum" hint="Empty = no separate limit.">
          <input className="input" inputMode="numeric" value={f.inboundMax} onChange={set('inboundMax')} />
        </Field>
        <Field label="Outbound maximum" hint="Empty = no separate limit.">
          <input className="input" inputMode="numeric" value={f.outboundMax} onChange={set('outboundMax')} />
        </Field>
        <Field label="Calls per second" hint="1 to 1000. Empty = no limit.">
          <input className="input" inputMode="numeric" value={f.cps} onChange={set('cps')} />
        </Field>
        <Field label="Maximum call duration (seconds)" hint="30 to 86400.">
          <input className="input" inputMode="numeric" value={f.maxCallDurationSec} onChange={set('maxCallDurationSec')} />
        </Field>
        <Field label="Daily minutes">
          <input className="input" inputMode="numeric" value={f.dailyMinutes} onChange={set('dailyMinutes')} />
        </Field>
        <Field label="Monthly minutes">
          <input className="input" inputMode="numeric" value={f.monthlyMinutes} onChange={set('monthlyMinutes')} />
        </Field>
        <Field label="AI sessions" hint="Allowed at the same time. Blank: no limit of the workstation's own. 0: none.">
          <input className="input" inputMode="numeric" value={f.aiSessions} onChange={set('aiSessions')} />
        </Field>
        <Field label="Translation sessions" hint="Allowed at the same time. Blank: no limit of the workstation's own. 0: none.">
          <input className="input" inputMode="numeric" value={f.translationSessions} onChange={set('translationSessions')} />
        </Field>
        <Field label="Conference legs" hint="Allowed at the same time. Blank: no limit of the workstation's own. 0: none.">
          <input className="input" inputMode="numeric" value={f.conferenceLegs} onChange={set('conferenceLegs')} />
        </Field>
        <Field label="AI budget (minor units)" hint="For example paise or cents.">
          <input className="input" inputMode="numeric" value={f.aiBudgetMinor} onChange={set('aiBudgetMinor')} />
        </Field>
      </div>
      {(touched || capErr) && err && (
        <p className="mb-2 text-sm text-rose-700" role="alert" data-testid="channel-validation">
          {err}
        </p>
      )}
      <ErrorNote error={act.error} />
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={act.busy} data-testid="channel-save">
          {act.busy && <Spinner />}Save allocation
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={act.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Channel allocations per workstation, the application totals against what is committed, and what the enabled trunks can carry. */
export default function Channels({ appId }: SectionProps) {
  const ov = useResource(() => bzRes.channels(appId), [appId]);
  const act = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState('');
  const [releasing, setReleasing] = useState<Alloc | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const workstations = useCursorList((cursor) => bzRes.workstations(appId, `?status=active&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [appId]);

  const rows = ov.data?.allocations ?? [];
  const table = useClientTable<Alloc>(rows, {
    search: (a) => `${a.workstationId ?? ''} ${a.displayName ?? ''} ${a.tenantId}`,
    filters: { mode: (a) => a.mode },
    pageSize: 15,
    initialSort: { id: 'ws', dir: 'asc' },
    sorters: { ws: (a) => (a.workstationId ?? '').toLowerCase(), channels: (a) => a.channels, use: (a) => (a.channels > 0 ? a.inUse / a.channels : 0) },
  });

  const columns: Column<Alloc>[] = [
    {
      id: 'ws',
      header: 'Workstation',
      sort: (a) => a.workstationId ?? '',
      cell: (a) =>
        a.workstationId ? (
          <a className="font-medium text-sky-700 underline" href={bzLink(appId, 'workstations', a.workstationId)}>
            {a.displayName ?? a.workstationId}
            {a.displayName && <span className="ml-2 font-mono text-xs text-slate-500">{a.workstationId}</span>}
          </a>
        ) : (
          <span className="text-slate-500">(application level)</span>
        ),
    },
    { id: 'status', header: 'Status', hideBelow: 'sm', cell: (a) => <WsStatusBadge status={a.workstationStatus} /> },
    { id: 'mode', header: 'Mode', cell: (a) => <Badge tone={a.mode === 'dedicated' ? 'blue' : 'gray'}>{a.mode}</Badge> },
    { id: 'channels', header: 'Channels', sort: (a) => a.channels, cell: (a) => (a.burst ? `${a.channels} (+${a.burst} burst)` : a.channels) },
    {
      id: 'use',
      header: 'In use',
      sort: (a) => (a.channels > 0 ? a.inUse / a.channels : 0),
      cell: (a) => {
        const pct = a.channels > 0 ? Math.round((a.inUse / a.channels) * 100) : 0;
        return (
          <div className="min-w-[8rem]">
            <div className="text-xs">
              {a.inUse} of {a.channels} ({pct}%) <span className="text-slate-400">in {a.inUseInbound} / out {a.inUseOutbound}</span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded bg-slate-100">
              <div className={`h-full ${pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, pct)}%` }} />
            </div>
          </div>
        );
      },
    },
    { id: 'ai', header: 'AI / translation / conf.', hideBelow: 'md', cell: (a) => `${a.aiInUse}/${a.aiSessions ?? 'no limit'} · ${a.translationInUse}/${a.translationSessions ?? 'no limit'} · ${a.conferenceLegs ?? 'no limit'}` },
    { id: 'updated', header: 'Updated', hideBelow: 'md', cell: (a) => <span className="text-xs">{formatTime(a.updatedAt)}</span> },
    {
      id: 'actions',
      header: '',
      cell: (a) =>
        a.workstationId ? (
          <div className="flex gap-2 whitespace-nowrap">
            <button type="button" className="text-sky-700 underline" onClick={() => { setAdding(false); setReleasing(null); setEditing(a.workstationId); }} data-testid={`channel-edit-${a.workstationId}`}>
              Edit
            </button>
            <button type="button" className="text-rose-700 underline" onClick={() => { setEditing(null); act.setError(null); setReleasing(a); }} data-testid={`channel-release-${a.workstationId}`}>
              Release
            </button>
          </div>
        ) : null,
    },
  ];

  const done = (msg: string) => {
    setEditing(null);
    setAdding(false);
    setReleasing(null);
    setFlash(msg);
    void ov.reload(true);
  };

  return (
    <section className="card p-5" data-testid="bizenly-channels">
      <SectionHeader
        title="Channel allocations"
        actions={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => void ov.reload()} disabled={ov.loading} data-testid="channels-refresh">
              Refresh
            </button>
            <button type="button" className="btn btn-primary" onClick={() => { setEditing(null); setReleasing(null); setAdding((x) => !x); }} data-testid="channel-add">
              Allocate channels
            </button>
          </>
        }
        help={
          <>
            <p>
              A channel is one concurrent call. The application has a total (set under Permissions); you divide it between workstations here. A <strong>dedicated</strong> allocation is guaranteed to the workstation, a <strong>shared</strong> one draws from
              the pool left over. Limits are enforced when the call controller handles the call; calls that Asterisk handles directly (not controlled) cannot be limited and are shown as such.
            </p>
            <p>
              <strong>Operator side:</strong> the real capacity is what your SIP trunks carry. The controller warns when the grants to all applications exceed the channels of the enabled trunks, but it cannot buy capacity from the operator.
            </p>
          </>
        }
      />
      {flash && (
        <p className="mb-3 rounded bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800" role="status" data-testid="channels-flash">
          {flash}
        </p>
      )}
      <LoadGate state={ov}>
        {(o: BzChannelsOverview) => {
          const allocatedIds = new Set(o.allocations.map((a) => a.workstationId));
          const candidates = (workstations.items ?? []).filter((w) => !allocatedIds.has(w.workstationId));
          const editInitial = editing ? (o.allocations.find((a) => a.workstationId === editing) ?? null) : null;
          return (
            <>
              <ErrorNote error={ov.error} />
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Application total" value={num(o.entitlements.channelsTotal)} sub="set under Permissions" />
                <Stat label="Dedicated, allocated" value={num(o.allocatedSum)} sub={`${num(o.entitlements.channelsCommitted)} committed by the controller`} tone={o.driftWarning ? 'warning' : undefined} />
                <Stat label="Unallocated" value={num(Math.max(0, o.entitlements.channelsTotal - o.allocatedSum))} />
                <Stat label="In use now" value={o.usage ? num(o.usage.inUse) : '-'} sub={o.usageError ? `unavailable: ${o.usageError.message}` : o.usage ? `read ${formatTime(o.usage.at)}` : undefined} tone={o.usageError ? 'unknown' : undefined} />
              </div>
              {o.driftWarning && (
                <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert" data-testid="channels-drift">
                  {o.driftWarning} Run a reconcile under <a className="underline" href={bzLink(appId, 'sync')}>Synchronization</a>.
                </p>
              )}
              {o.trunkCapacity.warning && (
                <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert" data-testid="channels-trunk-warning">
                  {o.trunkCapacity.warning}
                </p>
              )}
              <Section
                title="Trunk capacity"
                hint="What the enabled operator trunks can carry compared with the channels granted to all applications."
                testId="channels-trunk-capacity"
              >
                <div className="grid gap-3 sm:grid-cols-4">
                  <Stat label="Enabled trunks" value={num(o.trunkCapacity.enabledTrunks)} />
                  <Stat label="Trunk channels" value={num(o.trunkCapacity.trunkChannels)} />
                  <Stat label="Granted to all applications" value={num(o.trunkCapacity.allApplicationsChannelsTotal)} tone={o.trunkCapacity.overcommitted ? 'critical' : undefined} />
                  <Stat label="Headroom" value={num(o.trunkCapacity.headroom)} tone={o.trunkCapacity.headroom < 0 ? 'critical' : undefined} />
                </div>
                {o.trunkCapacity.trunks.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 text-sm">
                    {o.trunkCapacity.trunks.map((t) => (
                      <li key={t.id} className="flex flex-wrap items-center gap-2 py-1">
                        <span>{t.name}</span>
                        <span className="text-xs text-slate-500">{t.operator}</span>
                        <Badge tone={t.enabled ? 'green' : 'gray'}>{t.enabled ? 'enabled' : 'disabled'}</Badge>
                        <span className="text-xs">{num(t.maxChannels)} channels</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              {adding && (
                <div className="my-3" data-testid="channel-add-panel">
                  {candidates.length === 0 ? (
                    <EmptyState>Every active workstation already has an allocation, or there is no active workstation. Provision one under Workstations first.</EmptyState>
                  ) : (
                    <>
                      <Field label="Workstation">
                        <select className="input max-w-sm" value={pick} onChange={(e) => setPick(e.target.value)} data-testid="channel-add-select">
                          <option value="">Choose a workstation</option>
                          {candidates.map((w) => (
                            <option key={w.workstationId} value={w.workstationId}>
                              {w.displayName ?? w.workstationId} ({w.workstationId})
                            </option>
                          ))}
                        </select>
                      </Field>
                      {pick && <Editor key={pick} appId={appId} ov={o} initial={null} workstationId={pick} onCancel={() => setAdding(false)} onDone={() => { setPick(''); done('Allocation saved.'); }} />}
                    </>
                  )}
                </div>
              )}
              {editing && <Editor key={`${editing}-${editInitial?.version ?? 0}`} appId={appId} ov={o} initial={editInitial} workstationId={editing} onCancel={() => setEditing(null)} onDone={() => done('Allocation saved.')} />}
              {releasing?.workstationId && (
                <ConfirmPanel
                  title={`Release the channels of ${releasing.workstationId}`}
                  confirmLabel="Release channels"
                  danger
                  busy={act.busy}
                  error={act.error}
                  testId="channel-release-confirm"
                  onCancel={() => setReleasing(null)}
                  onConfirm={async () => {
                    const r = await act.run(() => bzRes.releaseChannels(appId, { workstationId: releasing.workstationId!, expectedVersion: releasing.version }));
                    if (r) done(`Channels of ${releasing.workstationId} released.`);
                  }}
                >
                  The workstation loses its allocation ({releasing.channels} channels{releasing.inUse > 0 ? `, ${releasing.inUse} in use now` : ''}). Calls in progress are not cut, but new calls follow the shared pool rules until you allocate again.
                </ConfirmPanel>
              )}

              <h3 className="mb-2 mt-4 font-medium">Allocations per workstation</h3>
              {rows.length === 0 ? (
                <EmptyState testId="channels-empty">No workstation has an allocation yet. Use "Allocate channels" to give a workstation its share.</EmptyState>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap items-end gap-3">
                    <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search workstation" testId="channels-search" />
                    <select className="input w-auto" aria-label="Mode" value={table.filters.mode ?? ''} onChange={(e) => table.setFilter('mode', e.target.value)}>
                      <option value="">Mode: all</option>
                      <option value="dedicated">Dedicated</option>
                      <option value="shared">Shared</option>
                    </select>
                  </div>
                  <DataTable rows={table.rows} columns={columns} rowKey={(a) => a.workstationId ?? a.tenantId} testId="bizenly-channels-table" sort={table.sort} onSort={table.setSort} empty="No allocation matches the search or filter." />
                  <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
                </>
              )}
              <p className="mt-3 text-xs text-slate-500">
                AI sessions total {num(o.entitlements.aiSessionsTotal)}, translation sessions total {num(o.entitlements.translationSessionsTotal)}, conference legs total {num(o.entitlements.conferenceLegsTotal)}. Change the totals under{' '}
                <a className="underline" href={bzLink(appId, 'overview')}>Overview</a> or Permissions.
              </p>
            </>
          );
        }}
      </LoadGate>
    </section>
  );
}

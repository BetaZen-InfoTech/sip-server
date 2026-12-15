import { useState } from 'react';
import type { BzApiLog } from '../../../api-bizenly';
import { DataTable, FilterSelect } from '../../../table';
import { Badge, ErrorNote, formatTime } from '../../../ui';
import { LoadMore, Section, usePaged } from '../../ops-common';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const tone = (s: number) => (s >= 500 ? 'red' : s >= 400 ? 'amber' : 'green');
const localToIso = (v: string) => (v ? new Date(v).toISOString() : '');

/** Requests Bizenly made to the public API: status, route, duration, workstation. No bodies or headers are stored. */
export default function ApiLogs({ appId }: SectionProps) {
  const [statusClass, setStatusClass] = useState('');
  const [route, setRoute] = useState('');
  const [workstationId, setWorkstationId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const bad = from && to && new Date(from) > new Date(to);
  const logs = usePaged<BzApiLog>(`/bizenly/${appId}/api-logs`, {
    statusClass,
    route: route.trim(),
    workstationId: workstationId.trim(),
    from: bad ? '' : localToIso(from),
    to: bad ? '' : localToIso(to),
    limit: 50,
  });

  return (
    <div className="space-y-4" data-testid="bizenly-api-logs">
      <SectionHeader
        title="API logs"
        help={
          <>
            <p>One row per request Bizenly sent to the public API: when, which route (operation ID), the HTTP status, how long it took, and which workstation it concerned. Request bodies, query strings and headers are never stored.</p>
            <p>Use the status class to find failures (4xx are Bizenly's mistakes or missing permissions, 5xx are server faults). The error code explains a refusal; the request ID can be given to support. Logs are kept for a limited time.</p>
          </>
        }
      />
      <Section title="Requests" testId="api-logs-section">
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <FilterSelect label="Status" value={statusClass} onChange={setStatusClass} options={['2xx', '3xx', '4xx', '5xx'].map((v) => ({ value: v, label: v }))} />
          <input className="input w-44" placeholder="Route (operation ID)" aria-label="Route" value={route} onChange={(e) => setRoute(e.target.value)} data-testid="api-logs-route" />
          <input className="input w-40" placeholder="Workstation ID" aria-label="Workstation ID" value={workstationId} onChange={(e) => setWorkstationId(e.target.value)} data-testid="api-logs-workstation" />
          <label className="text-xs text-slate-500">
            From
            <input type="datetime-local" className="input" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="api-logs-from" />
          </label>
          <label className="text-xs text-slate-500">
            To
            <input type="datetime-local" className="input" value={to} onChange={(e) => setTo(e.target.value)} data-testid="api-logs-to" />
          </label>
          <button type="button" className="btn btn-secondary" onClick={() => void logs.reload()} data-testid="api-logs-refresh">
            Refresh
          </button>
        </div>
        {bad && <p className="mb-2 text-sm text-rose-700">"From" is later than "To"; the date range is ignored until you fix it.</p>}
        {logs.error && !logs.items ? (
          <ErrorNote error={logs.error} />
        ) : logs.loading && !logs.items ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <>
            <DataTable
              testId="bizenly-api-logs-table"
              rows={logs.items ?? []}
              rowKey={(r) => r.id}
              empty="No API requests match these filters. Requests appear here as soon as Bizenly calls the API."
              columns={[
                { id: 'at', header: 'Time', cell: (r) => formatTime(r.at) },
                { id: 'status', header: 'Status', cell: (r) => <Badge tone={tone(r.status)}>{r.status}</Badge> },
                { id: 'route', header: 'Route', cell: (r) => <span><span className="font-mono text-xs">{r.method} {r.pathTemplate ?? '-'}</span>{r.route && <span className="block text-xs text-slate-500">{r.route}</span>}</span> },
                { id: 'err', header: 'Error', cell: (r) => (r.errorCode ? <span className="font-mono text-xs">{r.errorCode}</span> : '-') },
                { id: 'dur', header: 'ms', cell: (r) => r.durationMs },
                { id: 'ws', header: 'Workstation', cell: (r) => r.workstationId ?? '-', hideBelow: 'sm' },
                { id: 'ip', header: 'IP', cell: (r) => r.ip ?? '-', hideBelow: 'md' },
                { id: 'req', header: 'Request ID', cell: (r) => <span className="font-mono text-xs">{r.requestId ?? '-'}</span>, hideBelow: 'md' },
              ]}
            />
            <LoadMore hasMore={logs.hasMore} onMore={() => void logs.loadMore()} busy={logs.more.busy} error={logs.more.error} />
          </>
        )}
      </Section>
    </div>
  );
}

import { type SshView } from '../../api-p15';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../table';
import { Badge, formatTime } from '../../ui';
import { Blocked, Section, Stat } from '../ops-common';

type Row = NonNullable<SshView['access']>['accepted'][number];

export function AccessLog({ view }: { view: SshView }) {
  const a = view.access;
  if (!a) return <Blocked title="The SSH log needs the privileged agent" testId="ssh-access-blocked">Press Refresh on the Keys tab. Without a snapshot the log cannot be read.</Blocked>;
  return <Inner a={a} />;
}

function Inner({ a }: { a: NonNullable<SshView['access']> }) {
  const t = useClientTable(a.accepted, {
    search: (r) => `${r.user} ${r.ip} ${r.fingerprint ?? ''}`,
    filters: { method: (r) => r.method, user: (r) => r.user },
    pageSize: 15,
  });
  const cols: Column<Row>[] = [
    { id: 'at', header: 'When', cell: (r) => formatTime(r.at) },
    { id: 'user', header: 'User', cell: (r) => r.user },
    { id: 'method', header: 'Method', cell: (r) => <Badge tone={r.method === 'publickey' ? 'green' : 'amber'}>{r.method}</Badge> },
    { id: 'ip', header: 'From', cell: (r) => <span className="font-mono text-xs">{r.ip}</span> },
    { id: 'fp', header: 'Key', hideBelow: 'md', cell: (r) => <span className="break-all font-mono text-xs">{r.fingerprint ?? '—'}</span> },
  ];
  const methods = [...new Set(a.accepted.map((r) => r.method))].map((v) => ({ value: v, label: v }));
  const users = [...new Set(a.accepted.map((r) => r.user))].map((v) => ({ value: v, label: v }));
  return (
    <div data-testid="ssh-access">
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Failed logins" value={a.failedCount} sub={`since ${formatTime(a.since)}`} tone={a.failedCount > 50 ? 'warning' : 'ok'} />
        <Stat label="Accepted logins" value={Object.values(a.acceptedCount).reduce((x, y) => x + y, 0)} />
        <Stat label="fail2ban" value={a.fail2ban.active ? 'active' : 'not active'} sub={a.fail2ban.banned === null ? undefined : `${a.fail2ban.banned} banned now`} tone={a.fail2ban.active ? 'ok' : 'warning'} />
      </div>
      <Section title="Recent accepted logins (last 50)">
        <div className="mb-3 flex flex-wrap gap-2">
          <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search user or address" />
          <FilterSelect label="Method" value={t.filters.method ?? ''} options={methods} onChange={(v) => t.setFilter('method', v)} />
          <FilterSelect label="User" value={t.filters.user ?? ''} options={users} onChange={(v) => t.setFilter('user', v)} />
        </div>
        <DataTable rows={t.rows} columns={cols} rowKey={(r) => `${r.at}-${r.ip}-${r.user}`} empty="No accepted logins in the log." testId="ssh-accepted" />
        <Pagination page={t.page} pageCount={t.pageCount} onPage={t.setPage} />
      </Section>
      <Section title="Most frequent failed addresses">
        {a.topFailedIps.length === 0 ? <p className="text-sm text-slate-600">No failed logins.</p> : (
          <ul className="space-y-1 text-sm">{a.topFailedIps.map((x) => <li key={x.ip}><span className="font-mono text-xs">{x.ip}</span>: {x.count}</li>)}</ul>
        )}
      </Section>
    </div>
  );
}

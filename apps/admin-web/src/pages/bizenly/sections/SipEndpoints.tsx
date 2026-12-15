import { useMemo } from 'react';
import { listOf, type SipEndpoint, type SipOverview, type SipStatus, type VoiceAccount } from '../../../api';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, EmptyState, formatTime } from '../../../ui';
import { useLoad } from '../../ops-common';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

type Row = { ep: SipEndpoint; account: VoiceAccount | null; reg: 'registered' | 'offline' | 'unknown'; channels: number };

/** SIP endpoints that belong to the application (its voice accounts), with live registration state from Asterisk. */
export default function SipEndpoints({ appId }: SectionProps) {
  const overview = useLoad<SipOverview>('/sip/overview', 30_000);
  const status = useLoad<SipStatus>('/sip/status', 15_000);
  const accounts = useLoad<unknown>(`/applications/${encodeURIComponent(appId)}/voice-accounts`, 30_000);

  const rows: Row[] = useMemo(() => {
    const mine = (overview.data?.endpoints ?? []).filter((e) => e.appId === appId);
    const byUser = new Map(listOf<VoiceAccount>(accounts.data, 'voiceAccounts').map((a) => [a.sip.username, a]));
    const live = new Map((status.data?.endpoints ?? []).map((e) => [e.resource, e]));
    const reachable = status.data?.reachable === true;
    return mine.map((ep) => {
      const l = live.get(ep.username);
      const reg: Row['reg'] = !reachable ? 'unknown' : l && l.state.toLowerCase() === 'online' ? 'registered' : 'offline';
      return { ep, account: byUser.get(ep.username) ?? null, reg, channels: l?.channelCount ?? 0 };
    });
  }, [overview.data, status.data, accounts.data, appId]);

  const table = useClientTable<Row>(rows, {
    search: (r) => `${r.ep.username} ${r.ep.extension} ${r.ep.displayName} ${r.account?.displayName ?? ''}`,
    filters: { reg: (r) => r.reg, enabled: (r) => (r.ep.enabled ? 'enabled' : 'disabled') },
    pageSize: 15,
    initialSort: { id: 'username', dir: 'asc' },
    sorters: { username: (r) => r.ep.username, ext: (r) => Number(r.ep.extension) || 0 },
  });

  const columns: Column<Row>[] = [
    { id: 'username', header: 'SIP username', cell: (r) => <span className="font-mono text-xs">{r.ep.username}</span>, sort: (r) => r.ep.username },
    { id: 'name', header: 'Name', cell: (r) => r.account?.displayName ?? r.ep.displayName, hideBelow: 'sm' },
    { id: 'ext', header: 'Ext.', cell: (r) => <span className="font-mono text-xs">{r.ep.extension}</span>, sort: (r) => Number(r.ep.extension) || 0 },
    {
      id: 'reg',
      header: 'Registration',
      cell: (r) =>
        r.reg === 'registered' ? <Badge tone="green">registered</Badge> : r.reg === 'offline' ? <Badge tone="gray">not registered</Badge> : <Badge tone="amber">unknown</Badge>,
    },
    { id: 'ch', header: 'Calls now', cell: (r) => r.channels, hideBelow: 'md' },
    { id: 'enabled', header: 'State', cell: (r) => (r.ep.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">disabled</Badge>) },
    {
      id: 'mode',
      header: 'Mode',
      hideBelow: 'md',
      cell: (r) => (
        <span className="text-xs text-slate-600">
          {r.ep.webrtc ? 'WebRTC' : 'SIP'}
          {`, DTMF ${r.ep.dtmfMode ?? 'rfc4733'}`}
          {r.account?.incomingMode === 'claim' ? ', claim' : ''}, max {r.ep.maxContacts} device{r.ep.maxContacts === 1 ? '' : 's'}
        </span>
      ),
    },
    { id: 'rot', header: 'Password changed', hideBelow: 'md', cell: (r) => <span className="text-xs">{r.ep.secretRotatedAt ? formatTime(r.ep.secretRotatedAt) : 'never'}</span> },
  ];

  const loading = overview.loading && !overview.data;
  return (
    <section className="card p-5" data-testid="bizenly-sip-endpoints">
      <SectionHeader
        title="SIP endpoints"
        help={
          <>
            <p>
              The SIP endpoints behind this application's voice accounts. "Registered" means Asterisk currently sees at least one device (phone, softphone or browser) registered for the endpoint; the state is read live every 15 seconds. It
              says nothing about whether the credentials the application stores are correct.
            </p>
            <p>
              Create, disable, rotate and delete accounts under <a className="underline" href="#/integrations/bizenly/voice-accounts">Voice Accounts</a>; endpoints that belong to an application are managed through their voice account. Trunk details are never shown here.
            </p>
          </>
        }
      />
      {status.data && !status.data.reachable && (
        <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="sip-status-unreachable">
          Asterisk cannot be reached{status.data.error ? ` (${status.data.error})` : ''}, so live registration is unknown.
        </p>
      )}
      {status.error != null && !status.data && <p className="mb-3 text-sm text-amber-800">Live registration could not be read; showing configuration only.</p>}
      {loading ? (
        <p className="text-sm text-slate-500">Loading...</p>
      ) : overview.error && !overview.data ? (
        <div>
          <p className="text-sm text-rose-700">The SIP configuration could not be read.</p>
          <button type="button" className="btn btn-secondary mt-2" onClick={() => void overview.reload()}>
            Retry
          </button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState testId="sip-endpoints-empty">This application has no SIP endpoint yet. Endpoints are created together with voice accounts.</EmptyState>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search username, extension or name" testId="sip-endpoints-search" />
            <FilterSelect
              label="Registration"
              value={table.filters.reg ?? ''}
              options={[
                { value: 'registered', label: 'Registered' },
                { value: 'offline', label: 'Not registered' },
                { value: 'unknown', label: 'Unknown' },
              ]}
              onChange={(v) => table.setFilter('reg', v)}
            />
            <FilterSelect label="State" value={table.filters.enabled ?? ''} options={[{ value: 'enabled', label: 'Enabled' }, { value: 'disabled', label: 'Disabled' }]} onChange={(v) => table.setFilter('enabled', v)} />
            <span className="pb-2 text-xs text-slate-500">
              {rows.filter((r) => r.reg === 'registered').length} of {rows.length} registered
            </span>
          </div>
          <DataTable rows={table.rows} columns={columns} rowKey={(r) => r.ep.id} testId="bizenly-sip-endpoints-table" sort={table.sort} onSort={table.setSort} empty="No endpoint matches the search or filter." />
          <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
        </>
      )}
      <p className="mt-3 text-xs text-slate-500">Last read: {status.data ? 'live' : 'pending'}. Calls now counts the active channels of the endpoint.</p>
    </section>
  );
}

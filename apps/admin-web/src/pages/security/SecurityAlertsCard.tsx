import { useEffect, useState } from 'react';
import { api } from '../../api';
import { type SecurityAlertSettings, type SecurityAlertSettingsView, type SecurityAlertView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { DataTable, FilterSelect, SearchBox, useClientTable, type Column } from '../../table';
import { ErrorNote, Field, LoadFailed, Loading, Spinner, formatTime } from '../../ui';
import { Blocked, LoadMore, StatusBadge, useAction, useLoad, usePaged } from '../ops-common';

const TOGGLES: { key: 'newLogin' | 'failedMfa' | 'configChange'; label: string }[] = [
  { key: 'newLogin', label: 'Every new sign-in' },
  { key: 'failedMfa', label: 'Failed verification (at most one mail per 15 minutes)' },
  { key: 'configChange', label: 'Security-relevant configuration changes' },
];

/** Security alert emails: settings, history and a real test mail. */
export function SecurityAlertsCard() {
  const settings = useLoad<SecurityAlertSettingsView>('/security/alerts/settings');
  const list = usePaged<SecurityAlertView>('/security/alerts', { limit: 20 });
  const withStepUp = useStepUp();
  const save = useAction();
  const test = useAction();
  const [form, setForm] = useState<SecurityAlertSettings | null>(null);
  useEffect(() => {
    if (settings.data) setForm({ enabled: settings.data.enabled, newLogin: settings.data.newLogin, failedMfa: settings.data.failedMfa, configChange: settings.data.configChange, to: settings.data.to });
  }, [settings.data]);

  const t = useClientTable(list.items ?? [], { search: (r) => `${r.kind} ${r.subject}`, filters: { state: (r) => r.state }, pageSize: 10 });
  const cols: Column<SecurityAlertView>[] = [
    { id: 'at', header: 'When', cell: (r) => formatTime(r.createdAt) },
    { id: 'kind', header: 'Kind', cell: (r) => r.kind.replace(/_/g, ' ') },
    { id: 'subject', header: 'Subject', hideBelow: 'sm', cell: (r) => <span className="break-words">{r.subject}</span> },
    { id: 'state', header: 'State', cell: (r) => <StatusBadge status={r.state} /> },
  ];

  return (
    <section className="card p-5 lg:col-span-2" data-testid="security-alerts-card">
      <h2 className="font-medium">Security alert emails</h2>
      <p className="mt-1 text-sm text-slate-600">Mails never contain codes, tokens, passwords or call content.</p>
      {settings.loading && !settings.data && <Loading />}
      {!!settings.error && !settings.data && <LoadFailed error={settings.error} onRetry={() => void settings.reload()} />}
      {settings.data && form && (
        <>
          {!settings.data.smtpConfigured && (
            <Blocked title="An SMTP account is needed to send alert mails" testId="alerts-smtp-blocked">
              Alerts are recorded as "blocked smtp" until SMTP is configured. <a className="underline" href="#/alerts">Open the SMTP form (Alerts page)</a>.
            </Blocked>
          )}
          <form
            className="mt-3 space-y-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const r = await save.run(() => withStepUp(() => api<SecurityAlertSettings>('PUT', '/security/alerts/settings', form)), 'Saved.');
              if (r) void settings.reload();
            }}
          >
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />Send security alerts</label>
            {TOGGLES.map((x) => (
              <label key={x.key} className="ml-6 flex items-center gap-2 text-sm"><input type="checkbox" disabled={!form.enabled} checked={form[x.key]} onChange={(e) => setForm({ ...form, [x.key]: e.target.checked })} />{x.label}</label>
            ))}
            <Field label="Send to" hint={`Empty means the owner email${settings.data.effectiveTo ? ` (${settings.data.effectiveTo})` : ''}.`}>
              <input className="input max-w-sm" type="email" value={form.to ?? ''} onChange={(e) => setForm({ ...form, to: e.target.value.trim() || null })} />
            </Field>
            <ErrorNote error={save.error} />
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn btn-primary" disabled={save.busy}>{save.busy && <Spinner />}Save</button>
              <button type="button" className="btn btn-secondary" disabled={test.busy} onClick={async () => { const r = await test.run(() => api<SecurityAlertView>('POST', '/security/alerts/test', {}), 'Test alert recorded; see the history below.'); if (r) void list.reload(); }}>
                {test.busy && <Spinner />}Send test alert
              </button>
            </div>
            {save.done && <p className="text-sm text-emerald-700" role="status">{save.done}</p>}
            <ErrorNote error={test.error} />
            {test.done && <p className="text-sm text-emerald-700" role="status">{test.done}</p>}
          </form>
        </>
      )}
      <h3 className="mb-2 mt-5 text-sm font-medium">History</h3>
      {list.items === null ? (list.error ? <LoadFailed error={list.error} onRetry={() => void list.reload()} /> : <Loading />) : (
        <>
          <div className="mb-2 flex flex-wrap gap-2">
            <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search alerts" />
            <FilterSelect label="State" value={t.filters.state ?? ''} options={['pending', 'sent', 'blocked_smtp', 'failed', 'suppressed'].map((v) => ({ value: v, label: v.replace(/_/g, ' ') }))} onChange={(v) => t.setFilter('state', v)} />
          </div>
          <DataTable rows={t.rows} columns={cols} rowKey={(r) => r.id} empty="No security alerts yet." testId="security-alert-history" sort={t.sort} onSort={t.setSort} />
          <LoadMore hasMore={list.hasMore} onMore={() => void list.loadMore()} busy={list.more.busy} error={list.more.error} />
        </>
      )}
    </section>
  );
}

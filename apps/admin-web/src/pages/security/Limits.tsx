import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import type { FraudEvent, FraudLimit, Paged } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { EmptyState, ErrorNote, Field, Loading, LoadFailed, Spinner, TableWrap, formatTime } from '../../ui';
import { useAction, useAppNames } from '../applications/hooks';
import { Help, microsToText, savePolicy, textToMicros, usePolicy } from './common';

function Defaults() {
  const { data, error, loading, reload } = usePolicy();
  const withStepUp = useStepUp();
  const action = useAction();
  const [cps, setCps] = useState('');
  const [conc, setConc] = useState('');
  const [appConc, setAppConc] = useState('');
  const [inb, setInb] = useState('');
  useEffect(() => {
    if (!data) return;
    setCps(String(data.endpointDefaults.cps));
    setConc(String(data.endpointDefaults.maxConcurrent));
    setAppConc(data.appDefaults.maxConcurrent === null ? '' : String(data.appDefaults.maxConcurrent));
    setInb(String(data.trunkInboundCps));
  }, [data]);
  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const n = (s: string, min: number, max: number) => /^[0-9]{1,6}$/.test(s) && Number(s) >= min && Number(s) <= max;
  const ok = n(cps, 1, 100) && n(conc, 1, 1000) && (appConc === '' || n(appConc, 1, 100000)) && n(inb, 1, 500);
  async function save() {
    if (!ok || !data) return;
    if (!window.confirm('Save the default call limits? They apply to every desk phone, application and trunk without its own override.')) return;
    await action.run(async () => {
      await withStepUp(() => savePolicy({ ...data, endpointDefaults: { cps: Number(cps), maxConcurrent: Number(conc) }, appDefaults: { maxConcurrent: appConc === '' ? null : Number(appConc) }, trunkInboundCps: Number(inb) }));
      await reload(true);
    });
  }
  return (
    <div className="mt-4">
      <h3 className="text-sm font-medium">Defaults</h3>
      <ErrorNote error={action.error} />
      <div className="mt-2 grid gap-3 sm:grid-cols-4">
        <Field label="Calls per second (per desk phone)">
          <input className="input" value={cps} onChange={(e) => setCps(e.target.value)} aria-label="Calls per second" />
        </Field>
        <Field label="Concurrent calls (per desk phone)">
          <input className="input" value={conc} onChange={(e) => setConc(e.target.value)} aria-label="Concurrent calls per endpoint" />
        </Field>
        <Field label="Concurrent calls (per application)" hint="Empty = only the application's own policy.">
          <input className="input" value={appConc} onChange={(e) => setAppConc(e.target.value)} aria-label="Concurrent calls per application" />
        </Field>
        <Field label="Inbound calls per second (per trunk)">
          <input className="input" value={inb} onChange={(e) => setInb(e.target.value)} aria-label="Inbound calls per second" />
        </Field>
      </div>
      <button className="btn btn-primary mt-3" disabled={!ok || action.busy} onClick={() => void save()}>
        Save defaults
      </button>
    </div>
  );
}

export function Limits() {
  const names = useAppNames();
  const withStepUp = useStepUp();
  const action = useAction();
  const [kind, setKind] = useState<'' | 'endpoint' | 'app' | 'trunk'>('');
  const [items, setItems] = useState<FraudLimit[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  // A list request that finished after a newer one (a filter change during "load more") is dropped.
  const listSeq = useRef(0);
  const [error, setError] = useState<unknown>(null);
  const [key, setKey] = useState('');
  const [cps, setCps] = useState('');
  const [conc, setConc] = useState('');
  const [spend, setSpend] = useState('');
  const [inb, setInb] = useState('');
  const [events, setEvents] = useState<FraudEvent[] | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      setError(null);
      const seq = ++listSeq.current;
      const q = new URLSearchParams({ limit: '100' });
      if (kind) q.set('kind', kind);
      const page = await api<Paged<FraudLimit>>('GET', `/security/fraud-limits?${q}`);
      if (seq !== listSeq.current) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      const eq = new URLSearchParams({ limit: '50' });
      if (reason) eq.set('reason', reason);
      setEvents((await api<Paged<FraudEvent>>('GET', `/security/fraud-events?${eq}`)).items);
    } catch (e) {
      setError(e);
    }
  }, [kind, reason]);
  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    if (!nextCursor) return;
    setMoreBusy(true);
    const seq = ++listSeq.current;
    try {
      const q = new URLSearchParams({ limit: '100', cursor: nextCursor });
      if (kind) q.set('kind', kind);
      const page = await api<Paged<FraudLimit>>('GET', `/security/fraud-limits?${q}`);
      if (seq !== listSeq.current) return;
      setItems((prev) => [...(prev ?? []), ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(e);
    } finally {
      setMoreBusy(false);
    }
  }

  const keyKind = key.split(':', 1)[0];
  const spendM = textToMicros(spend);
  const num = (s: string) => (s.trim() === '' ? null : /^[0-9]{1,6}$/.test(s.trim()) ? Number(s) : undefined);
  const valid = /^(endpoint:[a-z0-9][a-z0-9_.-]{2,31}|app:[0-9a-f-]{36}|trunk:[a-z0-9][a-z0-9-]{1,30})$/.test(key) && num(cps) !== undefined && num(conc) !== undefined && num(inb) !== undefined && spendM !== undefined;

  async function save() {
    if (!valid) return;
    if (!window.confirm(`Save the limits for ${key}? They replace the defaults for this subject right away.`)) return;
    await action.run(async () => {
      const body: Record<string, unknown> = {};
      if (keyKind === 'endpoint') body.cps = num(cps);
      body.maxConcurrent = keyKind === 'trunk' ? null : num(conc);
      if (keyKind !== 'trunk') body.dailySpend = spend.trim() === '' ? null : spend.trim();
      if (keyKind === 'trunk') body.inboundCps = num(inb);
      await withStepUp(() => api('PUT', `/security/fraud-limits/${encodeURIComponent(key)}`, body));
      await load();
    });
  }
  async function remove(l: FraudLimit) {
    if (!window.confirm(`Remove the override for ${l.key}? The defaults apply again.`)) return;
    await action.run(async () => {
      await withStepUp(() => api('DELETE', `/security/fraud-limits/${encodeURIComponent(l.key)}`));
      await load();
    });
  }
  const label = (k: string) => (k.startsWith('app:') ? `app: ${names[k.slice(4)] ?? k.slice(4)}` : k);

  return (
    <section className="card p-5" data-testid="sipsec-limits">
      <h2 className="font-medium">Call limits</h2>
      <Help>Calls per second, concurrent calls and daily spend, as defaults and as overrides per desk phone, application or trunk. A call over a limit is refused before it reaches the carrier and is listed under recent refusals.</Help>
      <Defaults />
      <h3 className="mt-6 text-sm font-medium">Overrides</h3>
      <ErrorNote error={action.error ?? error} />
      <div className="mt-2 grid gap-3 sm:grid-cols-5">
        <Field label="Subject" hint="endpoint:1001, app:<application id> or trunk:<name>">
          <input className="input" value={key} onChange={(e) => setKey(e.target.value.trim())} aria-label="Override subject" list="sipsec-apps" />
          <datalist id="sipsec-apps">
            {Object.entries(names).map(([id, n]) => (
              <option key={id} value={`app:${id}`}>
                {n}
              </option>
            ))}
          </datalist>
        </Field>
        <Field label="Calls/second (desk phone)">
          <input className="input" value={cps} onChange={(e) => setCps(e.target.value)} disabled={keyKind !== 'endpoint'} aria-label="Override calls per second" />
        </Field>
        <Field label="Concurrent calls">
          <input className="input" value={conc} onChange={(e) => setConc(e.target.value)} disabled={keyKind === 'trunk'} aria-label="Override concurrent calls" />
        </Field>
        <Field label="Daily spend cap" hint="In the billing currency. Needs a cost rate card.">
          <input className="input" value={spend} onChange={(e) => setSpend(e.target.value)} disabled={keyKind === 'trunk'} aria-label="Override daily spend" />
        </Field>
        <Field label="Inbound calls/second (trunk)">
          <input className="input" value={inb} onChange={(e) => setInb(e.target.value)} disabled={keyKind !== 'trunk'} aria-label="Override inbound calls per second" />
        </Field>
      </div>
      <button className="btn btn-primary mt-3" disabled={!valid || action.busy} onClick={() => void save()}>
        Save override
      </button>
      <div className="mt-4 flex gap-2">
        <select className="input max-w-[10rem]" aria-label="Filter overrides" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="">All</option>
          <option value="endpoint">Desk phones</option>
          <option value="app">Applications</option>
          <option value="trunk">Trunks</option>
        </select>
      </div>
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="mt-3">
          <EmptyState>No overrides: the defaults apply everywhere.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Subject</th>
                <th>Calls/s</th>
                <th>Concurrent</th>
                <th>Daily spend</th>
                <th>Inbound/s</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.key} className="border-t border-slate-100">
                  <td className="py-1">{label(l.key)}</td>
                  <td>{l.cps ?? '-'}</td>
                  <td>{l.maxConcurrent ?? '-'}</td>
                  <td>{l.dailySpendMicros === null ? '-' : microsToText(l.dailySpendMicros)}</td>
                  <td>{l.inboundCps ?? '-'}</td>
                  <td>{formatTime(l.updatedAt)}</td>
                  <td>
                    <button className="btn btn-secondary" onClick={() => void remove(l)} disabled={action.busy}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {nextCursor && (
        <button type="button" className="btn btn-secondary mt-3" onClick={() => void loadMore()} disabled={moreBusy} data-testid="limits-load-more">
          {moreBusy && <Spinner />}Load more
        </button>
      )}
      <h3 className="mt-6 text-sm font-medium">Recent refusals and cut calls</h3>
      <select className="input mt-2 max-w-xs" aria-label="Filter by reason" value={reason} onChange={(e) => setReason(e.target.value)}>
        <option value="">Any reason</option>
        {['destination_blocked', 'international_blocked', 'endpoint_cps', 'endpoint_concurrency', 'app_concurrency', 'trunk_inbound_cps', 'spend_cap_endpoint', 'spend_cap_app', 'spend_cap_global', 'spend_unrated', 'guard_error'].map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      {!events ? (
        <Loading />
      ) : events.length === 0 ? (
        <div className="mt-3">
          <EmptyState>No refusals recorded.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Time</th>
                <th>What</th>
                <th>Reason</th>
                <th>Where</th>
                <th>Number</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id} className="border-t border-slate-100">
                  <td className="py-1">{formatTime(e.at)}</td>
                  <td>{e.kind}</td>
                  <td>
                    <code>{e.reason}</code>
                  </td>
                  <td>{[e.path, e.endpoint, e.trunk, e.appId ? (names[e.appId] ?? e.appId) : null].filter(Boolean).join(' / ')}</td>
                  <td>{e.numberPrefix ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

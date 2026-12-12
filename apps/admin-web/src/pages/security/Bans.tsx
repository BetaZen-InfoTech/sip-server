import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import type { BanRow, BanSettings, Paged } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, TableWrap, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { Help } from './common';

const IPV4 = /^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])$/;
const CIDR = /^((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\/(3[0-2]|[12]?[0-9]))?$/;

function Settings() {
  const { data, error, loading, reload } = useResource(() => api<BanSettings>('GET', '/security/ban-settings'), []);
  const withStepUp = useStepUp();
  const action = useAction();
  const [retry, setRetry] = useState('');
  const [find, setFind] = useState('');
  const [ban, setBan] = useState('');
  const [ignore, setIgnore] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return;
    setRetry(String(data.maxRetry));
    setFind(String(data.findTimeMin));
    setBan(String(data.banTimeMin));
    setIgnore(data.ignoreCidrs.join('\n'));
  }, [data]);
  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const list = ignore.split(/[\s,]+/).filter(Boolean);
  const bad = list.filter((c) => !CIDR.test(c));
  const inRange = (s: string, lo: number, hi: number) => /^[0-9]{1,6}$/.test(s) && Number(s) >= lo && Number(s) <= hi;
  const problem = !inRange(retry, 3, 50) ? 'Failures before a ban: 3 to 50.' : !inRange(find, 1, 1440) ? 'Window: 1 to 1440 minutes.' : !inRange(ban, 5, 10080) ? 'Ban time: 5 to 10080 minutes.' : bad.length ? `Not an IPv4 address or range: ${bad.join(', ')}` : null;
  async function save() {
    if (problem) return;
    if (!window.confirm('Save the ban settings? The fail2ban rules are rewritten on the server and reloaded. Your carrier addresses and 127.0.0.0/8 are always ignored.')) return;
    await action.run(async () => {
      await withStepUp(() => api('PUT', '/security/ban-settings', { maxRetry: Number(retry), findTimeMin: Number(find), banTimeMin: Number(ban), ignoreCidrs: list }));
      setMsg('Saved. The change is applied by a background job; see Jobs for its log.');
      await reload(true);
    });
  }
  return (
    <div className="mt-2">
      <h3 className="text-sm font-medium">Ban rules</h3>
      <ErrorNote error={action.error} />
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Field label="Failed attempts before a ban">
          <input className="input" value={retry} onChange={(e) => setRetry(e.target.value)} aria-label="Failed attempts" />
        </Field>
        <Field label="Within (minutes)">
          <input className="input" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Window minutes" />
        </Field>
        <Field label="Ban for (minutes)">
          <input className="input" value={ban} onChange={(e) => setBan(e.target.value)} aria-label="Ban minutes" />
        </Field>
      </div>
      <Field label="Never ban these addresses" hint={`One per line. Carrier addresses are added automatically (now ${data.effectiveIgnore.length} in total). Add your office or VPN address here.`}>
        <textarea className="input h-20" value={ignore} onChange={(e) => setIgnore(e.target.value)} aria-label="Ignore list" />
      </Field>
      {problem && <p className="mt-2 text-sm text-rose-700">{problem}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <button className="btn btn-primary mt-3" disabled={!!problem || action.busy} onClick={() => void save()}>
        Save ban rules
      </button>
    </div>
  );
}

export function Bans() {
  const withStepUp = useStepUp();
  const action = useAction();
  const [state, setState] = useState<'' | 'active' | 'released'>('active');
  const [items, setItems] = useState<BanRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [ip, setIp] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      try {
        setError(null);
        const q = new URLSearchParams({ limit: '25' });
        if (state) q.set('state', state);
        if (cursor) q.set('cursor', cursor);
        const r = await api<Paged<BanRow>>('GET', `/security/bans?${q}`);
        setItems((prev) => (cursor && prev ? [...prev, ...r.items] : r.items));
        setNext(r.nextCursor);
      } catch (e) {
        setError(e);
      }
    },
    [state],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  async function add() {
    if (!IPV4.test(ip) || !reason.trim()) return;
    if (!window.confirm(`Ban ${ip}? It can no longer reach the SIP ports of this server until you remove the ban.`)) return;
    await action.run(async () => {
      await withStepUp(() => api('POST', '/security/bans', { ip, reason: reason.trim() }));
      setMsg(`Ban of ${ip} requested; it is applied by a background job.`);
      setIp('');
      setReason('');
      await load(null);
    });
  }
  async function lift(b: BanRow) {
    if (!window.confirm(`Remove the ban of ${b.ip}?`)) return;
    await action.run(async () => {
      await withStepUp(() => api('DELETE', `/security/bans/${encodeURIComponent(b.ip)}`));
      await load(null);
    });
  }

  return (
    <section className="card p-5" data-testid="sipsec-bans">
      <h2 className="font-medium">SIP address bans</h2>
      <Help>Addresses that fail SIP registration or call attempts repeatedly are banned automatically by fail2ban, which watches the Asterisk security log. Only the SIP ports are blocked, not the admin panel. You can also ban or release an address by hand.</Help>
      <Settings />
      <h3 className="mt-6 text-sm font-medium">Bans</h3>
      <ErrorNote error={action.error ?? error} />
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Field label="IPv4 address">
          <input className="input" value={ip} onChange={(e) => setIp(e.target.value.trim())} aria-label="Address to ban" />
        </Field>
        <Field label="Reason">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} aria-label="Ban reason" />
        </Field>
        <div className="flex items-end">
          <button className="btn btn-primary" disabled={!IPV4.test(ip) || !reason.trim() || action.busy} onClick={() => void add()}>
            Ban address
          </button>
        </div>
      </div>
      {ip !== '' && !IPV4.test(ip) && <p className="mt-1 text-sm text-rose-700">Enter an IPv4 address like 203.0.113.9.</p>}
      {msg && <p className="mt-1 text-sm text-emerald-700">{msg}</p>}
      <select className="input mt-4 max-w-[10rem]" aria-label="Filter bans" value={state} onChange={(e) => setState(e.target.value as typeof state)}>
        <option value="active">Active</option>
        <option value="released">Released</option>
        <option value="">All</option>
      </select>
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <div className="mt-3">
          <EmptyState>No bans in this view.</EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1">Address</th>
                <th>Source</th>
                <th>State</th>
                <th>Since</th>
                <th>Until</th>
                <th>Reason</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="py-1 font-mono">{b.ip}</td>
                  <td>{b.source}</td>
                  <td>
                    <Badge tone={b.state === 'active' ? 'red' : 'gray'}>{b.state}</Badge>
                  </td>
                  <td>{formatTime(b.bannedAt)}</td>
                  <td>{b.until ? formatTime(b.until) : b.releasedAt ? formatTime(b.releasedAt) : 'until removed'}</td>
                  <td>{b.reason}</td>
                  <td>
                    {b.state === 'active' && b.source !== 'ws_auth' && (
                      <button className="btn btn-secondary" disabled={action.busy} onClick={() => void lift(b)}>
                        Remove ban
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {next && (
        <button className="btn btn-secondary mt-3" onClick={() => void load(next)}>
          Load more
        </button>
      )}
    </section>
  );
}

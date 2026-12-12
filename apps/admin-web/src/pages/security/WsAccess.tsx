import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { WsTicketSettings } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Loading, LoadFailed } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { Help } from './common';

export function WsAccess() {
  const { data, error, loading, reload } = useResource(() => api<WsTicketSettings>('GET', '/rtc/ws-ticket/settings'), []);
  const withStepUp = useStepUp();
  const action = useAction();
  const [mode, setMode] = useState<'enforce' | 'monitor'>('enforce');
  const [hours, setHours] = useState('24');
  const [ttl, setTtl] = useState('60');
  const [app, setApp] = useState('600');
  const [owner, setOwner] = useState('300');
  useEffect(() => {
    if (!data) return;
    setMode(data.mode);
    setTtl(String(data.ttlSeconds));
    setApp(String(data.perAppPerHour));
    setOwner(String(data.ownerPerHour));
  }, [data]);
  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const rng = (s: string, lo: number, hi: number) => /^[0-9]{1,6}$/.test(s) && Number(s) >= lo && Number(s) <= hi;
  const problem = !rng(ttl, 30, 300) ? 'Ticket lifetime: 30 to 300 seconds.' : !rng(app, 10, 100000) || !rng(owner, 10, 100000) ? 'Tickets per hour: 10 to 100000.' : mode === 'monitor' && !rng(hours, 1, 168) ? 'Monitor mode ends by itself: 1 to 168 hours.' : null;

  async function save() {
    if (problem) return;
    const warn = mode === 'monitor' ? 'MONITOR mode lets WebSocket connections without a valid ticket through (they are only counted) until it ends. Use it only while updating old apps.' : 'ENFORCE mode refuses every WebSocket connection without a valid single-use ticket. Apps that do not request a ticket will fail to register.';
    if (!window.confirm(`Save WebSocket access settings?\n\n${warn}`)) return;
    await action.run(async () => {
      await withStepUp(() => api('PUT', '/rtc/ws-ticket/settings', { mode, ...(mode === 'monitor' ? { monitorHours: Number(hours) } : {}), ttlSeconds: Number(ttl), perAppPerHour: Number(app), ownerPerHour: Number(owner) }));
      await reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="sipsec-ws">
      <h2 className="font-medium">WebSocket access (tickets)</h2>
      <Help>
        Browser and mobile phones connect to the SIP WebSocket only with a single-use ticket that the application (or this panel) requests first. The check runs in nginx before the connection reaches Asterisk, so scanners without a ticket never reach the SIP stack.
      </Help>
      <p className="mt-2 text-sm">
        Now: <Badge tone={data.effectiveMode === 'enforce' ? 'green' : 'amber'}>{data.effectiveMode}</Badge>
        {data.monitorUntil && data.effectiveMode === 'monitor' && <span className="text-slate-500"> until {new Date(data.monitorUntil).toLocaleString()}</span>} | accepted {data.counters.ok}, refused {data.counters.denied401 + data.counters.denied403}, without ticket in monitor mode{' '}
        {data.counters.unticketed}, addresses locked {data.counters.lockedIps}
      </p>
      <ErrorNote error={action.error} />
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label="Mode">
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} aria-label="Ticket mode">
            <option value="enforce">Enforce (recommended)</option>
            <option value="monitor">Monitor (temporary)</option>
          </select>
        </Field>
        <Field label="Monitor lasts (hours)">
          <input className="input" value={hours} onChange={(e) => setHours(e.target.value)} disabled={mode !== 'monitor'} aria-label="Monitor hours" />
        </Field>
        <Field label="Ticket lifetime (seconds)">
          <input className="input" value={ttl} onChange={(e) => setTtl(e.target.value)} aria-label="Ticket lifetime" />
        </Field>
        <Field label="Tickets per application per hour">
          <input className="input" value={app} onChange={(e) => setApp(e.target.value)} aria-label="Tickets per application" />
        </Field>
        <Field label="Tickets for the panel softphone per hour">
          <input className="input" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Tickets for the panel" />
        </Field>
      </div>
      {problem && <p className="mt-2 text-sm text-rose-700">{problem}</p>}
      <button className="btn btn-primary mt-3" disabled={!!problem || action.busy} onClick={() => void save()}>
        Save WebSocket access
      </button>
    </section>
  );
}

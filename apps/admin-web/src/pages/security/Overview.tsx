import { api } from '../../api';
import type { SipSecurityOverview } from '../../api-security';
import { Badge, ErrorNote, Loading, LoadFailed } from '../../ui';
import { useResource } from '../applications/hooks';
import { Help } from './common';

export function Overview() {
  const { data, error, loading, reload } = useResource(() => api<SipSecurityOverview>('GET', '/security/sip'), []);
  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const refusals = Object.entries(data.fraud.refusalsToday);
  return (
    <section className="card p-5" data-testid="sipsec-overview">
      <h2 className="font-medium">Protection status</h2>
      <Help>What the controller is doing right now to stop toll fraud and SIP scanning on this server.</Help>
      <ErrorNote error={error} />
      <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs uppercase text-slate-500">International calls</dt>
          <dd className="mt-1">
            <Badge tone={data.fraud.international === 'block' ? 'green' : 'amber'}>{data.fraud.international === 'block' ? `Blocked outside ${data.fraud.homeCountryCode}` : 'Allow-listed countries only'}</Badge>
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">Blocked prefixes</dt>
          <dd className="mt-1 text-lg">{data.fraud.blockedPrefixes}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">SIP address bans</dt>
          <dd className="mt-1 text-lg">
            {data.bans.active} active{' '}
            {data.bans.jail ? <Badge tone={data.bans.jail.on ? 'green' : 'red'}>{data.bans.jail.on ? 'fail2ban on' : 'fail2ban off'}</Badge> : <Badge tone="gray">jail status unknown</Badge>}
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">Orphan endpoints</dt>
          <dd className="mt-1 text-lg">{data.orphans}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">Endpoints suspended with their application</dt>
          <dd className="mt-1 text-lg">{data.suspendedEndpoints}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase text-slate-500">WebSocket connections refused (since start)</dt>
          <dd className="mt-1 text-lg">
            {data.wsAuth.denied401 + data.wsAuth.denied403} <span className="text-sm text-slate-500">({data.wsAuth.lockedIps} addresses locked)</span>
          </dd>
        </div>
      </dl>
      <h3 className="mt-6 text-sm font-medium">Refused or cut today (UTC)</h3>
      {refusals.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500">Nothing refused today.</p>
      ) : (
        <ul className="mt-1 text-sm">
          {refusals.map(([reason, n]) => (
            <li key={reason}>
              <code>{reason}</code>: {n}
            </li>
          ))}
        </ul>
      )}
      <button className="btn btn-secondary mt-4" onClick={() => void reload()}>
        Refresh
      </button>
    </section>
  );
}

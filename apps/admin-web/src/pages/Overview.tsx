import { useCallback, useEffect, useState } from 'react';
import { api, type Overview as OverviewData } from '../api';
import { Badge, ErrorNote, PageHeader, Spinner, formatBytes, formatDuration, formatTime } from '../ui';

const SERVICE_LABELS: Record<string, string> = {
  asterisk: 'Asterisk (call engine)',
  mongod: 'MongoDB',
  'redis-server': 'Redis',
  nginx: 'Nginx (HTTPS)',
  fail2ban: 'Fail2ban',
  'betazen-api': 'Controller API',
};

function serviceTone(s: string) {
  return s === 'active' ? 'green' : s === 'failed' ? 'red' : s === 'unknown' ? 'gray' : 'amber';
}

function Meter({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const tone = pct >= 90 ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-500' : 'bg-sky-500';
  return (
    <div className="mt-3">
      <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Usage">
        <div className={`h-full ${tone} transition-all`} style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 text-xs text-slate-500">
        {pct}% used · {formatBytes(used)} of {formatBytes(total)}
      </div>
    </div>
  );
}

export function Overview() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (background = false) => {
    setBusy(true);
    try {
      setData(await api<OverviewData>('GET', '/system/overview', undefined, { background }));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Background refresh does not count as owner activity (idle timeout still applies).
    const t = setInterval(() => void load(true), 30_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <>
      <PageHeader
        title="Overview"
        description={data ? `Live status of ${data.host.hostname} · updated ${formatTime(data.generatedAt)}` : 'Live status of this server'}
        actions={
          <button className="btn btn-secondary" onClick={() => void load()} disabled={busy}>
            {busy && <Spinner />}Refresh
          </button>
        }
      />
      <ErrorNote error={error} />
      {!data ? (
        !error && <div className="flex justify-center py-20 text-slate-400"><Spinner className="h-8 w-8" /></div>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="card p-5">
              <div className="text-sm text-slate-500">Call engine</div>
              <div className="mt-1 text-lg font-semibold">{data.asterisk.reachable ? `Asterisk ${data.asterisk.version ?? ''}` : 'Unreachable'}</div>
              <div className="mt-2">
                {data.asterisk.reachable ? (
                  <Badge tone="green">{data.asterisk.activeChannels ?? 0} active channels</Badge>
                ) : (
                  <Badge tone="red">{data.asterisk.error ?? 'not reachable'}</Badge>
                )}
              </div>
            </div>
            <div className="card p-5">
              <div className="text-sm text-slate-500">Memory</div>
              <div className="mt-1 text-lg font-semibold">{formatBytes(data.host.memory.totalBytes)}</div>
              <Meter used={data.host.memory.totalBytes - data.host.memory.freeBytes} total={data.host.memory.totalBytes} />
            </div>
            <div className="card p-5">
              <div className="text-sm text-slate-500">Disk ({data.disk?.path ?? '/'})</div>
              {data.disk ? (
                <>
                  <div className="mt-1 text-lg font-semibold">{formatBytes(data.disk.totalBytes)}</div>
                  <Meter used={data.disk.totalBytes - data.disk.freeBytes} total={data.disk.totalBytes} />
                </>
              ) : (
                <div className="mt-1 text-sm text-slate-500">not measurable</div>
              )}
            </div>
            <div className="card p-5">
              <div className="text-sm text-slate-500">CPU load (1 / 5 / 15 min)</div>
              <div className="mt-1 text-lg font-semibold">{data.host.loadAverage.map((l) => l.toFixed(2)).join(' / ')}</div>
              <div className="mt-2 text-xs text-slate-500">
                {data.host.cpuCount} cores · up {formatDuration(data.host.uptimeSeconds)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="card">
              <div className="border-b border-slate-200 px-5 py-3 font-medium">Services</div>
              <ul className="divide-y divide-slate-100">
                {Object.entries(data.services).map(([name, state]) => (
                  <li key={name} className="flex items-center justify-between px-5 py-3 text-sm">
                    <span>{SERVICE_LABELS[name] ?? name}</span>
                    <Badge tone={serviceTone(state)}>{state}</Badge>
                  </li>
                ))}
              </ul>
            </div>
            <div className="card">
              <div className="border-b border-slate-200 px-5 py-3 font-medium">System</div>
              <dl className="divide-y divide-slate-100 text-sm">
                {[
                  ['Operating system', data.host.os],
                  ['Kernel / arch', `${data.host.kernel} · ${data.host.arch}`],
                  [
                    'Database',
                    data.database.reachable
                      ? `${data.database.version ?? 'MongoDB'} · ${data.database.mode}${data.database.replicaSet ? ` · replica set ${data.database.replicaSet}` : ''}`
                      : `MongoDB unreachable (${data.database.mode})`,
                  ],
                  ['Runtime', `Node.js ${data.host.nodeVersion}`],
                  ['Controller', `v${data.controller.version} · node ${data.controller.nodeId}`],
                  [
                    'HTTPS certificate',
                    !data.tls.present
                      ? 'none found'
                      : data.tls.error ?? `${data.tls.selfSigned ? 'self-signed' : 'trusted'} · ${data.tls.daysLeft} days left`,
                  ],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 px-5 py-3">
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="text-right font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

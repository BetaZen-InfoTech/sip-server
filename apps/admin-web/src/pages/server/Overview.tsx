import { useState } from 'react';
import { api, type Job } from '../../api';
import { type ServerOverview } from '../../api-p15';
import { Badge, ErrorNote, Spinner, formatBytes, formatDuration, formatTime } from '../../ui';
import { Blocked, Gate, Section, Stat, useAction, useLoad } from '../ops-common';
import { JobLog } from '../Jobs';

export function useServerOverview() {
  return useLoad<ServerOverview>('/server/overview', 30_000);
}

/** Hardware, disks, time and the age of the privileged snapshot, with a refresh job. */
export function Overview() {
  const state = useServerOverview();
  const refresh = useAction();
  const [jobId, setJobId] = useState<string | null>(null);

  async function discover() {
    const r = await refresh.run(() => api<{ job: Job }>('POST', '/server/discover', {}));
    if (r) setJobId(r.job.id);
  }

  return (
    <Gate state={state}>
      {(o) => (
        <div data-testid="server-overview">
          <Section
            title="Host"
            actions={
              <button type="button" className="btn btn-secondary" onClick={() => void discover()} disabled={refresh.busy}>
                {refresh.busy && <Spinner />}Refresh (privileged)
              </button>
            }
            hint={
              o.snapshot ? (
                <>Privileged snapshot taken {formatTime(o.snapshot.at)} ({formatDuration(o.snapshot.ageSeconds)} ago). The rest is read live without privileges.</>
              ) : (
                'No privileged snapshot yet: only facts readable without root are shown.'
              )
            }
          >
            <ErrorNote error={refresh.error} />
            {!o.snapshot && (
              <Blocked title="Privileged snapshot missing" testId="snapshot-missing">
                Open ports, package versions and the firewall state need the restricted agent. Press "Refresh (privileged)". If it fails, the agent is not running: see the Troubleshooting document.
              </Blocked>
            )}
            {jobId && <JobLog id={jobId} onFinished={() => void state.reload()} />}
            <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Hostname" value={o.host.hostname} sub={o.host.os} />
              <Stat label="CPU" value={`${o.host.cpuCount} cores`} sub={o.host.cpuModel ?? undefined} />
              <Stat label="Load (1/5/15 min)" value={o.host.loadAverage.map((x) => x.toFixed(2)).join(' / ')} />
              <Stat label="Uptime" value={formatDuration(o.host.uptimeSeconds)} sub={`kernel ${o.host.kernel}`} />
              <Stat label="Memory available" value={`${formatBytes(o.host.memory.availableBytes)} of ${formatBytes(o.host.memory.totalBytes)}`} tone={o.host.memory.availableBytes / o.host.memory.totalBytes < 0.1 ? 'warning' : 'ok'} />
              <Stat label="Swap" value={o.host.swap ? `${formatBytes(o.host.swap.freeBytes)} free of ${formatBytes(o.host.swap.totalBytes)}` : 'not measured'} />
              <Stat
                label="Clock"
                value={o.time.ntpSynchronized === null ? 'not measured' : o.time.ntpSynchronized ? 'synchronized' : 'NOT synchronized'}
                sub={`${o.time.timezone ?? 'unknown timezone'}${o.time.ntpService ? `, ${o.time.ntpService}` : ''}`}
                tone={o.time.ntpSynchronized === false ? 'critical' : 'ok'}
              />
              <Stat
                label="Updates"
                value={o.rebootRequired ? 'reboot required' : o.pendingUpdates === null ? 'not measured' : `${o.pendingUpdates} pending`}
                tone={o.rebootRequired ? 'warning' : 'ok'}
              />
            </div>
          </Section>

          <Section title="Disks">
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="disks">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Mount</th>
                    <th className="pr-3">Size</th>
                    <th className="pr-3">Free</th>
                    <th className="pr-3">Used</th>
                    <th>Inodes free</th>
                  </tr>
                </thead>
                <tbody>
                  {o.disks.map((d) => (
                    <tr key={d.mount} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 font-mono text-xs">{d.mount}</td>
                      <td className="pr-3">{formatBytes(d.totalBytes)}</td>
                      <td className="pr-3">{formatBytes(d.freeBytes)}</td>
                      <td className="pr-3">{d.usedPercent >= 90 ? <Badge tone="red">{d.usedPercent}%</Badge> : d.usedPercent >= 80 ? <Badge tone="amber">{d.usedPercent}%</Badge> : `${d.usedPercent}%`}</td>
                      <td>{d.inodesFreePercent === null ? '—' : `${d.inodesFreePercent}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          {o.versions && (
            <Section title="Installed versions" hint="From the privileged snapshot.">
              <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid="versions">
                {Object.entries(o.versions).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="break-all font-mono text-xs">{v ?? 'not installed'}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          )}
          <p className="text-xs text-slate-400">Node {o.nodeId} · generated {formatTime(o.generatedAt)}</p>
        </div>
      )}
    </Gate>
  );
}

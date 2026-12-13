import { useRef, useEffect, useState } from 'react';
import type { Job } from '../api';
import { Badge, ErrorNote, PageHeader, Spinner, Tabs } from '../ui';
import { JobsTab } from './command/JobsTab';
import { ManualCommandsTab } from './command/ManualCommandsTab';
import { RunsTab } from './command/RunsTab';
import { useJobStream } from './command/useJobStream';

export function JobStatusBadge({ status }: { status: Job['status'] }) {
  const tone = status === 'succeeded' ? 'green' : status === 'failed' ? 'red' : 'blue';
  return <Badge tone={tone}>{status}</Badge>;
}

/** Live log of one privileged job: server-sent events, with polling as the fallback. */
export function JobLog({ id, onFinished }: { id: string; onFinished?: (j: Job) => void }) {
  const { job, lines, error, mode } = useJobStream(id, onFinished);
  const bottom = useRef<HTMLDivElement>(null);
  const shown = lines ?? (job?.output ?? []).map((o, i) => ({ seq: i, ...o }));

  // Braces matter: Chrome's scrollIntoView() now returns a Promise, and an effect's return value is
  // called by React as the cleanup function ("is not a function" → the whole panel unmounts).
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [shown.length]);

  return (
    <div className="mt-3" data-testid="job-log">
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{job?.label ?? job?.op ?? 'Job'}</span>
        {job && <JobStatusBadge status={job.status} />}
        {job && (job.status === 'queued' || job.status === 'running') && <Spinner className="h-4 w-4 text-slate-400" />}
        {mode === 'live' && (
          <span className="text-xs text-slate-500" data-testid="job-stream-mode">
            live
          </span>
        )}
        {mode === 'polling' && (
          <span className="text-xs text-slate-500" data-testid="job-stream-mode">
            refreshing every few seconds
          </span>
        )}
      </div>
      {job?.error && <p className="mt-2 text-sm text-rose-700">{job.error}</p>}
      <div className="mt-2 max-h-80 overflow-y-auto rounded-lg bg-slate-900 p-3 font-mono text-xs break-words leading-relaxed">
        {shown.map((o) => (
          <div key={o.seq} className={`whitespace-pre-wrap break-words ${o.s === 'stderr' ? 'text-amber-300' : o.s === 'info' ? 'text-sky-300' : 'text-slate-100'}`}>
            {o.l || ' '}
          </div>
        ))}
        {shown.length === 0 && <div className="text-slate-400">Waiting for output…</div>}
        <div ref={bottom} />
      </div>
    </div>
  );
}

type Tab = 'jobs' | 'runs' | 'commands';

/** Command Center: privileged jobs, detached runs, and the manual command catalog. */
export function Jobs() {
  const [tab, setTab] = useState<Tab>('jobs');
  return (
    <>
      <PageHeader
        title="Command Center"
        description="Server changes that need root run through the restricted agent. Each job, its exact parameters and its redacted output are recorded here and in the audit log."
      />
      <Tabs
        label="Command Center"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'jobs', label: 'Privileged jobs' },
          { id: 'runs', label: 'Upgrades, restores and changes' },
          { id: 'commands', label: 'Manual commands' },
        ]}
      />
      {tab === 'jobs' && <JobsTab />}
      {tab === 'runs' && <RunsTab />}
      {tab === 'commands' && <ManualCommandsTab />}
    </>
  );
}

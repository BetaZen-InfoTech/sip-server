import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure, type Job } from '../api';
import { Badge, ErrorNote, PageHeader, Spinner, formatTime } from '../ui';
import { FilterSelect, Pagination, SearchBox, useClientTable } from '../table';

const OP_LABEL: Record<string, string> = {
  'domains.activate': 'Issue certificate & serve hostnames',
  'domains.deactivate': 'Remove hostname sites',
  'tls.status': 'Certificate inventory',
  'asterisk.apply': 'Apply SIP configuration',
  'asterisk.status': 'Inspect Asterisk',
};

export function JobStatusBadge({ status }: { status: Job['status'] }) {
  const tone = status === 'succeeded' ? 'green' : status === 'failed' ? 'red' : 'blue';
  return <Badge tone={tone}>{status}</Badge>;
}

/** Live log of one privileged job (polls until it finishes). */
export function JobLog({ id, onFinished }: { id: string; onFinished?: (j: Job) => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<unknown>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const j = await api<Job>('GET', `/jobs/${id}`, undefined, { background: true });
        if (stop) return;
        setJob(j);
        setError(null);
        if (j.status === 'succeeded' || j.status === 'failed') {
          finished.current?.(j);
          return;
        }
      } catch (e) {
        if (stop) return;
        setError(e);
        // A vanished job or a refused request will not fix itself: stop instead of hammering the API.
        if (e instanceof ApiFailure && e.status >= 400 && e.status < 500 && e.status !== 429) return;
        failures++;
      }
      timer = setTimeout(poll, Math.min(15_000, 1000 * 2 ** Math.min(failures, 4)));
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);

  // Braces matter: Chrome's scrollIntoView() now returns a Promise, and an effect's return value is
  // called by React as the cleanup function ("is not a function" → the whole panel unmounts).
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [job?.output?.length]);

  return (
    <div className="mt-3" data-testid="job-log">
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{OP_LABEL[job?.op ?? ''] ?? job?.op ?? 'Job'}</span>
        {job && <JobStatusBadge status={job.status} />}
        {job && (job.status === 'queued' || job.status === 'running') && <Spinner className="h-4 w-4 text-slate-400" />}
      </div>
      {job?.error && <p className="mt-2 text-sm text-rose-700">{job.error}</p>}
      <div className="mt-2 max-h-80 overflow-y-auto rounded-lg bg-slate-900 p-3 font-mono text-xs break-words leading-relaxed">
        {(job?.output ?? []).map((o, i) => (
          <div key={i} className={`whitespace-pre-wrap break-words ${o.s === 'stderr' ? 'text-amber-300' : o.s === 'info' ? 'text-sky-300' : 'text-slate-100'}`}>
            {o.l || ' '}
          </div>
        ))}
        {!job?.output?.length && <div className="text-slate-400">Waiting for output…</div>}
        <div ref={bottom} />
      </div>
    </div>
  );
}

export function Jobs() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    try {
      setJobs((await api<{ jobs: Job[] }>('GET', '/jobs')).jobs);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  const table = useClientTable(jobs ?? [], {
    search: (j) => `${j.op} ${OP_LABEL[j.op] ?? ''}`,
    filters: { status: (j) => j.status },
    pageSize: 20,
  });

  return (
    <>
      <PageHeader
        title="Privileged jobs"
        description="Server changes that need root run through the restricted agent. Each job, its exact parameters and its full output are recorded here and in the audit log."
        actions={
          <button className="btn btn-secondary" onClick={() => void load()}>
            Refresh
          </button>
        }
      />
      <ErrorNote error={error} />
      {!jobs && (error ? (
        <button className="btn btn-secondary" onClick={() => void load()}>
          Retry
        </button>
      ) : (
        <Spinner className="h-6 w-6 text-slate-400" />
      ))}
      {jobs && jobs.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2">
          <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search by operation" testId="jobs-search" />
          <FilterSelect label="Status" value={table.filters.status ?? ''} options={['queued', 'running', 'succeeded', 'failed'].map((v) => ({ value: v, label: v }))} onChange={(v) => table.setFilter('status', v)} />
        </div>
      )}
      <div className="card divide-y divide-slate-100">
        {jobs && jobs.length > 0 && table.total === 0 && <p className="p-5 text-sm text-slate-600">No job matches these filters.</p>}
        {jobs?.length === 0 && <p className="p-5 text-sm text-slate-600">No jobs yet. They appear when you issue a certificate or change the web configuration.</p>}
        {table.rows.map((j) => (
          <div key={j.id} className="p-4">
            <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(open === j.id ? null : j.id)} aria-expanded={open === j.id}>
              <span>
                <span className="font-medium">{OP_LABEL[j.op] ?? j.op}</span>
                <span className="ml-2 text-xs text-slate-500">{formatTime(j.createdAt)}</span>
              </span>
              <JobStatusBadge status={j.status} />
            </button>
            <p className="mt-1 break-all font-mono text-xs text-slate-500">{JSON.stringify(j.params)}</p>
            {j.error && open !== j.id && <p className="mt-1 text-sm text-rose-700">{j.error}</p>}
            {open === j.id && <JobLog id={j.id} onFinished={() => void load()} />}
          </div>
        ))}
      </div>
      <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Job } from '../../api';
import { Badge, EmptyState, ErrorNote, Loading, formatTime } from '../../ui';
import { JobLog, JobStatusBadge } from '../Jobs';
import type { JobAuditEntry, JobsPage, OpCatalogEntry } from './types';

const STATUSES = ['queued', 'running', 'succeeded', 'failed'];

function JobAudit({ id }: { id: string }) {
  const [rows, setRows] = useState<JobAuditEntry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let stop = false;
    api<{ entries: JobAuditEntry[] }>('GET', `/jobs/${id}/audit`, undefined, { background: true })
      .then((r) => !stop && setRows(r.entries))
      .catch((e) => !stop && setError(e));
    return () => {
      stop = true;
    };
  }, [id]);
  return (
    <div className="mt-3 rounded-lg border border-slate-200 p-3 text-xs" data-testid="job-audit">
      <div className="mb-1 flex items-center justify-between">
        <span className="font-medium text-slate-700">Audit entries for this job</span>
        <a className="text-sky-700 underline" href="#/audit">
          Open the audit log
        </a>
      </div>
      <ErrorNote error={error} />
      {!rows && !error && <span className="text-slate-500">Loading…</span>}
      {rows?.length === 0 && <span className="text-slate-500">No audit entry found.</span>}
      {rows?.map((r) => (
        <div key={r.id} className="flex flex-wrap gap-2 py-0.5 text-slate-600">
          <span>#{r.id}</span>
          <span className="font-mono">{r.action}</span>
          <Badge tone={r.result === 'success' ? 'green' : 'red'}>{r.result}</Badge>
          <span>{formatTime(r.occurredAt)}</span>
          {r.requestId && <span className="font-mono text-slate-400">{r.requestId}</span>}
        </div>
      ))}
    </div>
  );
}

export function JobsTab() {
  const [catalog, setCatalog] = useState<OpCatalogEntry[]>([]);
  const [op, setOp] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const seq = useRef(0); // a slow older response must never overwrite a newer filter's result

  useEffect(() => {
    api<{ operations: OpCatalogEntry[] }>('GET', '/operations/catalog', undefined, { background: true })
      .then((r) => setCatalog(r.operations))
      .catch(() => undefined); // labels come with every job too; the filter just stays empty
  }, []);

  const load = useCallback(
    async (cursor?: string) => {
      const mine = ++seq.current;
      setBusy(true);
      try {
        const q = new URLSearchParams({ limit: '25' });
        if (op) q.set('op', op);
        if (status) q.set('status', status);
        if (from) q.set('from', new Date(`${from}T00:00:00`).toISOString());
        if (to) q.set('to', new Date(`${to}T23:59:59.999`).toISOString());
        if (cursor) q.set('cursor', cursor);
        const page = await api<JobsPage>('GET', `/jobs?${q.toString()}`);
        if (mine !== seq.current) return;
        setJobs((prev) => (cursor && prev ? [...prev, ...page.jobs] : page.jobs));
        setNext(page.nextCursor);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(e);
      } finally {
        if (mine === seq.current) setBusy(false);
      }
    },
    [op, status, from, to],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-2" data-testid="jobs-filters">
        <label className="max-w-full text-xs text-slate-600">
          Operation
          <select className="input mt-1 block w-auto max-w-full" value={op} onChange={(e) => setOp(e.target.value)} aria-label="Operation">
            <option value="">All operations</option>
            {catalog.map((c) => (
              <option key={c.op} value={c.op}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          Status
          <select className="input mt-1 block w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          From
          <input type="date" className="input mt-1 block w-auto" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
        </label>
        <label className="text-xs text-slate-600">
          To
          <input type="date" className="input mt-1 block w-auto" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => void load()}>
          Refresh
        </button>
      </div>
      <ErrorNote error={error} />
      {!jobs && !error && <Loading />}
      {jobs?.length === 0 && (
        <EmptyState testId="jobs-empty">{op || status || from || to ? 'No job matches these filters.' : 'No jobs yet. They appear when you issue a certificate or change the server configuration.'}</EmptyState>
      )}
      {jobs && jobs.length > 0 && (
        <div className="card divide-y divide-slate-100" data-testid="jobs-list">
          {jobs.map((j) => (
            <div key={j.id} className="p-4">
              <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(open === j.id ? null : j.id)} aria-expanded={open === j.id}>
                <span>
                  <span className="font-medium">{j.label ?? j.op}</span>
                  <span className="ml-2 text-xs text-slate-500">{formatTime(j.createdAt)}</span>
                </span>
                <JobStatusBadge status={j.status} />
              </button>
              <p className="mt-1 break-all font-mono text-xs text-slate-500">{JSON.stringify(j.params)}</p>
              {j.error && open !== j.id && <p className="mt-1 text-sm text-rose-700">{j.error}</p>}
              {open === j.id && (
                <>
                  <JobLog id={j.id} onFinished={() => void load()} />
                  <JobAudit id={j.id} />
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {next && (
        <button type="button" className="btn btn-secondary mt-3" disabled={busy} onClick={() => void load(next)} data-testid="jobs-more">
          {busy ? 'Loading…' : 'Load more'}
        </button>
      )}
    </>
  );
}

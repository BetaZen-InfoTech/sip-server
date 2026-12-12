import { useState } from 'react';
import { api, type Job } from '../../api';
import { type DriftFileView, type DriftView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../table';
import { Badge, CodeBlock, ErrorNote, Field, Spinner, formatTime } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, StatusBadge, useAction, useLoad } from '../ops-common';
import { JobLog } from '../Jobs';

const STATES = ['in_sync', 'drifted', 'missing', 'unmanaged_extra', 'unknown_baseline', 'unreadable'];

export function Drift() {
  const state = useLoad<DriftView>('/config/drift');
  return <Gate state={state}>{(d) => <DriftInner d={d} reload={() => void state.reload()} />}</Gate>;
}

function DriftInner({ d, reload }: { d: DriftView; reload: () => void }) {
  const withStepUp = useStepUp();
  const scan = useAction();
  const accept = useAction();
  const reconcile = useAction();
  const [jobId, setJobId] = useState<string | null>(null);
  const [acceptFor, setAcceptFor] = useState<DriftFileView | null>(null);
  const [note, setNote] = useState('');
  const [manual, setManual] = useState<{ command: string; explanation: string; where: string } | null>(null);
  const [selected, setSelected] = useState<DriftFileView | null>(null);

  const t = useClientTable(d.files, { search: (r) => `${r.id} ${r.path}`, filters: { state: (r) => r.state, set: (r) => r.setId }, pageSize: 15 });
  const sets = [...new Set(d.files.map((f) => f.setId))].map((v) => ({ value: v, label: v }));
  const cols: Column<DriftFileView>[] = [
    { id: 'path', header: 'File', cell: (r) => (<button type="button" className="text-left font-mono text-xs break-all hover:underline" onClick={() => setSelected(r)}>{r.path}</button>) },
    { id: 'set', header: 'Set', hideBelow: 'md', cell: (r) => r.setId },
    { id: 'state', header: 'State', cell: (r) => <StatusBadge status={r.state === 'in_sync' ? 'ok' : r.state === 'unknown_baseline' ? 'unknown' : 'warning'} /> },
    { id: 'detail', header: '', hideBelow: 'sm', cell: (r) => <span className="text-xs text-slate-500">{r.state.replace(/_/g, ' ')}{r.secret ? ' · hash only' : ''}</span> },
    {
      id: 'act', header: '',
      cell: (r) => r.state === 'in_sync' ? null : (
        <div className="flex gap-1">
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => { accept.clear(); setNote(''); setAcceptFor(r); }} aria-label={`Accept ${r.id}`}>Accept</button>
          {r.state !== 'unknown_baseline' && (
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={reconcile.busy} aria-label={`Reconcile ${r.id}`}
              onClick={async () => {
                setManual(null);
                const res = await reconcile.run(() => withStepUp(() => api<{ job?: Job; manual?: { where: string; command: string; explanation: string } }>('POST', `/config/drift/${encodeURIComponent(r.id)}/reconcile`, {})));
                if (res?.job) setJobId(res.job.id);
                if (res?.manual) setManual(res.manual);
              }}>Reconcile</button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div data-testid="config-drift">
      <Section
        title="Drift against baselines"
        hint="A baseline is the applied revision, the state after the last installer run, or a file you accepted. Files are scanned every hour."
        actions={
          <button type="button" className="btn btn-secondary" disabled={scan.busy} onClick={async () => { const r = await scan.run(() => api<{ job: Job }>('POST', '/config/drift/scan', {})); if (r) setJobId(r.job.id); }}>
            {scan.busy && <Spinner />}Scan now
          </button>
        }
      >
        <ErrorNote error={scan.error} />
        {d.scannedAt === null ? (
          <Info tone="warn" testId="drift-never">No scan has run yet. Press "Scan now" (needs the privileged agent).</Info>
        ) : (
          <p className="text-sm text-slate-600">Last scan {formatTime(d.scannedAt)}{d.stale ? ' (older than a day: the timer may not be running)' : ''}.</p>
        )}
        <div className="mt-3 flex flex-wrap gap-2" data-testid="drift-counts">
          {STATES.map((s) => <Badge key={s} tone={s === 'in_sync' ? 'green' : s === 'unknown_baseline' ? 'gray' : d.counts[s as keyof typeof d.counts] ? 'amber' : 'gray'}>{s.replace(/_/g, ' ')}: {d.counts[s as keyof typeof d.counts] ?? 0}</Badge>)}
        </div>
        {jobId && <JobLog id={jobId} onFinished={reload} />}
        {manual && (
          <Info tone="warn" testId="drift-manual">
            <div className="font-medium">This cannot be done from the panel. Where: {manual.where}</div>
            <p>{manual.explanation}</p>
            <CodeBlock code={manual.command} />
          </Info>
        )}
        <ErrorNote error={reconcile.error} />
      </Section>

      <Section title="Files">
        <div className="mb-3 flex flex-wrap gap-2">
          <SearchBox value={t.query} onChange={t.setQuery} placeholder="Search files" />
          <FilterSelect label="State" value={t.filters.state ?? ''} options={STATES.map((v) => ({ value: v, label: v.replace(/_/g, ' ') }))} onChange={(v) => t.setFilter('state', v)} />
          <FilterSelect label="Set" value={t.filters.set ?? ''} options={sets} onChange={(v) => t.setFilter('set', v)} />
        </div>
        <DataTable rows={t.rows} columns={cols} rowKey={(r) => r.id} empty="No files match. Run a scan first." testId="drift-table" />
        <Pagination page={t.page} pageCount={t.pageCount} onPage={t.setPage} />
      </Section>

      {acceptFor && (
        <ConfirmPanel title={`Accept the current ${acceptFor.id} as the new baseline`} phrase={`ACCEPT ${acceptFor.id}`} confirmLabel="Accept" busy={accept.busy} error={accept.error} onCancel={() => setAcceptFor(null)} testId="drift-accept-confirm"
          onConfirm={async (typed) => {
            const r = await accept.run(() => withStepUp(() => api<{ job: Job }>('POST', `/config/drift/${encodeURIComponent(acceptFor.id)}/accept`, { confirm: typed, note: note.trim() })));
            if (r) { setJobId(r.job.id); setAcceptFor(null); }
          }}>
          Use this when you changed the file on purpose. Later changes are compared with this version.
          <Field label="Note (what did you change and why?)"><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </ConfirmPanel>
      )}

      {selected && (
        <Section title={selected.path} actions={<button type="button" className="btn btn-secondary" onClick={() => setSelected(null)}>Close</button>} testId="drift-detail">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-slate-500">State</dt><dd>{selected.state.replace(/_/g, ' ')}</dd>
            <dt className="text-slate-500">SHA-256 now</dt><dd className="break-all font-mono text-xs">{selected.sha256 ?? '—'}</dd>
            <dt className="text-slate-500">SHA-256 baseline</dt><dd className="break-all font-mono text-xs">{selected.baseline?.sha256 ?? 'none'}{selected.baseline ? ` (${selected.baseline.source})` : ''}</dd>
            <dt className="text-slate-500">Owner / mode</dt><dd>{selected.owner ?? '—'} {selected.mode ?? ''}</dd>
            <dt className="text-slate-500">Modified</dt><dd>{selected.mtime ? formatTime(selected.mtime) : '—'}</dd>
            {selected.acceptedAt && (<><dt className="text-slate-500">Accepted</dt><dd>{formatTime(selected.acceptedAt)} by {selected.acceptedBy}</dd></>)}
          </dl>
          {selected.secret ? <Info>This file holds secrets. Only hashes are shown, never its content.</Info> : selected.preview && selected.preview.lines.length > 0 && (
            <pre className="mt-3 max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100" data-testid="drift-preview">{selected.preview.lines.join('\n')}{selected.preview.truncated ? '\n… (cut)' : ''}</pre>
          )}
          {selected.extra && selected.extra.length > 0 && (
            <div className="mt-3 text-sm"><div className="font-medium">Extra files nobody generated</div><ul className="list-disc pl-5 font-mono text-xs">{selected.extra.map((x) => <li key={x.path} className="break-all">{x.path}</li>)}</ul></div>
          )}
          {selected.history.length > 0 && <ul className="mt-3 text-xs text-slate-500">{selected.history.map((h) => <li key={h.at}>{formatTime(h.at)}: {h.state.replace(/_/g, ' ')}</li>)}</ul>}
        </Section>
      )}
    </div>
  );
}

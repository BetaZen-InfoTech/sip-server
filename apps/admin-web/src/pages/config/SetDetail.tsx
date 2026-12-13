import { useState } from 'react';
import { api, type Job } from '../../api';
import { type ConfigSetDetail, type DiffView as Diff, type ValidateResult } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Loading, Spinner, formatTime } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, StatusBadge, downloadFile, useAction, useLoad } from '../ops-common';
import { JobLog } from '../Jobs';
import { DiffView } from './DiffView';

export function SetDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const state = useLoad<ConfigSetDetail>(`/config/sets/${encodeURIComponent(id)}`);
  const withStepUp = useStepUp();
  const validate = useAction();
  const apply = useAction();
  const rb = useAction();
  const diffAct = useAction();
  const [check, setCheck] = useState<ValidateResult | null>(null);
  const dl = useAction();
  const [applyOpen, setApplyOpen] = useState(false);
  const [rollback, setRollback] = useState<number | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  async function showDiff(from: string, to: string) {
    setDiffBusy(true);
    const r = await diffAct.run(() => api<Diff>('GET', `/config/sets/${encodeURIComponent(id)}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    setDiffBusy(false);
    if (r) setDiff(r);
  }

  return (
    <div data-testid="config-set">
      <button type="button" className="btn btn-secondary mb-4" onClick={onBack}>Back to sets</button>
      <Gate state={state}>
        {(s) => (
          <>
            <Section
              title={s.title}
              hint={s.description}
              actions={
                <>
                  {s.actions.validate && (
                    <button type="button" className="btn btn-secondary" disabled={validate.busy} onClick={async () => { const r = await validate.run(() => api<ValidateResult>('POST', `/config/sets/${encodeURIComponent(id)}/validate`, {})); if (r) setCheck(r); }}>
                      {validate.busy && <Spinner />}Validate
                    </button>
                  )}
                  {s.actions.apply && <button type="button" className="btn btn-primary" onClick={() => { apply.clear(); setApplyOpen(true); }}>Apply…</button>}
                  {s.actions.page && !s.actions.apply && <a className="btn btn-secondary" href={s.actions.page}>Open the page that manages this set</a>}
                </>
              }
            >
              <ErrorNote error={validate.error} />
              {check && (
                <div className={`rounded-lg p-3 text-sm ${check.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'}`} role="status" data-testid="validate-result">
                  {check.ok ? (check.helperCheck?.state === 'started' ? 'The configuration rendered without problems. The server-side check is still running: read its log below before applying.' : 'The configuration is valid.') : 'The configuration has problems:'}
                  {!check.ok && <ul className="list-disc pl-5">{check.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                  <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[10rem_1fr]" data-testid="validate-impact">
                    <dt className="font-medium">Services affected</dt>
                    <dd>{check.affectedServices.length ? check.affectedServices.join(', ') : 'none'}</dd>
                    <dt className="font-medium">Calls in progress</dt>
                    <dd>{check.activeCalls === null ? 'unknown' : check.activeCalls}. {check.callImpact}</dd>
                    {check.helperCheck && (<><dt className="font-medium">Server-side check</dt><dd>{check.helperCheck.state === 'started' ? 'started on the server (nothing is installed or reloaded); its log is below' : `not run: ${check.helperCheck.reason}`}</dd></>)}
                  </dl>
                </div>
              )}
              {check?.helperCheck?.state === 'started' && <JobLog id={check.helperCheck.jobId} />}
              {!s.actions.apply && !s.actions.page && <Info>This set is installed by the installer. To change it, re-run the installer on the server console (Where: VPS SSH (root)).</Info>}
              {applyOpen && (
                <ConfirmPanel title={`Apply ${s.title}`} confirmLabel="Apply" busy={apply.busy} error={apply.error} onCancel={() => setApplyOpen(false)} testId="config-apply-confirm"
                  onConfirm={async () => {
                    const r = await apply.run(() => withStepUp(() => api<{ job: Job }>('POST', `/config/sets/${encodeURIComponent(id)}/apply`, {})));
                    if (r) { setJobId(r.job.id); setApplyOpen(false); }
                  }}>
                  The generated files are written, checked by the real service, and reloaded. If the check fails the previous revision stays active.
                </ConfirmPanel>
              )}
              {jobId && <JobLog id={jobId} onFinished={() => void state.reload()} />}
            </Section>

            <Section title="Files">
              <ErrorNote error={dl.error} />
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="config-files">
                  <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 pr-3">File</th><th className="pr-3">State</th><th className="pr-3">Scanned</th><th className="pr-3">Export</th></tr></thead>
                  <tbody>
                    {s.files.map((f) => (
                      <tr key={f.id} className="border-t border-slate-100">
                        <td className="py-1.5 pr-3"><span className="font-mono text-xs break-all">{f.path}</span> {f.secret && <Badge tone="amber">secret: hash only</Badge>}</td>
                        <td className="pr-3"><StatusBadge status={f.drift === 'in_sync' ? 'ok' : f.drift === 'unknown_baseline' ? 'unknown' : 'warning'} /> <span className="text-xs text-slate-500">{f.drift.replace(/_/g, ' ')}</span></td>
                        <td className="pr-3 text-xs">{f.scannedAt ? formatTime(f.scannedAt) : 'not scanned'}</td>
                        <td className="pr-3">
                          {f.id !== 'asterisk.betazen_dir' && (
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={dl.busy} aria-label={`Download ${f.id}`} title={f.secret ? 'Hash and metadata only: the file holds secrets' : 'Secret-looking lines are removed'}
                              onClick={() => void dl.run(() => downloadFile(`/config/sets/${encodeURIComponent(id)}/files/${encodeURIComponent(f.id)}/download`, `${f.id}.txt`))}>
                              {f.secret ? 'Hash' : 'Download'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            {s.revisions.length > 0 && (
              <Section title="Revisions" hint="Compare a revision with the one before it, or restore it.">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm" data-testid="config-revisions">
                    <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 pr-3">Revision</th><th className="pr-3">Status</th><th className="pr-3">Created</th><th /></tr></thead>
                    <tbody>
                      {s.revisions.map((r, i) => {
                        const prev = s.revisions[i + 1];
                        return (
                          <tr key={r.revision} className="border-t border-slate-100">
                            <td className="py-1.5 pr-3">#{r.revision}</td>
                            <td className="pr-3"><StatusBadge status={r.status} /></td>
                            <td className="pr-3 text-xs">{formatTime(r.createdAt)}</td>
                            <td className="space-x-1 whitespace-nowrap">
                              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={diffBusy} onClick={() => void showDiff(prev ? String(prev.revision) : 'current', String(r.revision))}>Diff</button>
                              {s.actions.rollback && <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => { rb.clear(); setRollback(r.revision); }}>Roll back to #{r.revision}</button>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <ErrorNote error={diffAct.error} />
                {diffBusy && <Loading label="Computing the diff…" />}
                {diff && <div className="mt-3"><DiffView diff={diff} /></div>}
                {rollback !== null && (
                  <ConfirmPanel title={`Roll back to revision #${rollback}`} phrase={`ROLLBACK ${rollback}`} confirmLabel="Roll back" danger busy={rb.busy} error={rb.error} onCancel={() => setRollback(null)} testId="config-rollback-confirm"
                    onConfirm={async (typed) => {
                      const r = await rb.run(() => withStepUp(() => api<{ job: Job }>('POST', `/config/sets/${encodeURIComponent(id)}/rollback`, { revision: rollback, confirm: typed })));
                      if (r) { setJobId(r.job.id); setRollback(null); }
                    }}>
                    The configuration of that revision becomes active again. Calls in progress are not interrupted by a reload.
                  </ConfirmPanel>
                )}
              </Section>
            )}

            <Section title="History">
              {s.history.length === 0 ? <p className="text-sm text-slate-600">No changes recorded yet.</p> : (
                <ul className="divide-y divide-slate-100 text-sm" data-testid="config-history">
                  {s.history.map((h, i) => (
                    <li key={`${h.at}-${i}`} className="py-2">
                      <span className="text-xs text-slate-500">{formatTime(h.at)}</span> <Badge tone="gray">{h.kind.replace(/_/g, ' ')}</Badge> <StatusBadge status={h.status} /> {h.actor && <span className="text-xs text-slate-500">by {h.actor}</span>}
                      <div className="text-slate-700">{h.summary}</div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </>
        )}
      </Gate>
    </div>
  );
}

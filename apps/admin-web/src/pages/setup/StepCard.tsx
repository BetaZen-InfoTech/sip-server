import { useState } from 'react';
import { api } from '../../api';
import { STEP_STATUS, type WizardStepView } from '../../api-p15';
import { pageExists } from '../../nav';
import { Badge, ErrorNote, Spinner } from '../../ui';
import { useAction } from '../ops-common';

const SOURCE: Record<string, string> = { check: 'checked now', snapshot: 'from snapshot', owner_attestation: 'confirmed by you' };
const WHO: Record<string, string> = { owner: 'You', provider: 'Your hosting provider', operator: 'The telecom operator', physical: 'Physical connection' };

function Evidence({ step }: { step: WizardStepView }) {
  if (step.evidence.length === 0) return <p className="text-sm text-slate-500">No evidence yet. Press "Check again".</p>;
  return (
    <ul className="space-y-1 text-sm" data-testid={`evidence-${step.id}`}>
      {step.evidence.map((e) => (
        <li key={e.id} className="flex gap-2">
          <span aria-label={e.ok === true ? 'passed' : e.ok === false ? 'failed' : 'unknown'} className={e.ok === true ? 'text-emerald-600' : e.ok === false ? 'text-rose-600' : 'text-slate-400'}>
            {e.ok === true ? '✔' : e.ok === false ? '✖' : '•'}
          </span>
          <span className="min-w-0 break-words">
            <span className="font-medium">{e.label}</span>
            {e.detail && <span className="text-slate-600">: {e.detail}</span>}
            <span className="ml-2 text-xs text-slate-400">{SOURCE[e.source] ?? e.source}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One wizard step: status, evidence from real checks, what the server does and what only you or a provider can do. */
export function StepCard({ step, current, onChanged }: { step: WizardStepView; current: boolean; onChanged: (s: WizardStepView) => void }) {
  const [open, setOpen] = useState(current);
  const [reason, setReason] = useState('');
  const [deferring, setDeferring] = useState(false);
  const act = useAction();
  const st = STEP_STATUS[step.status];

  const post = (path: string, body: unknown) => act.run(async () => onChanged(await api<WizardStepView>('POST', `/setup/steps/${step.id}/${path}`, body)));

  return (
    <li className={`card p-4 ${current ? 'ring-2 ring-sky-400' : ''}`} data-testid={`step-${step.id}`}>
      <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="min-w-0">
          <span className="mr-2 text-xs text-slate-400">{step.number}</span>
          <span className="font-medium">{step.title}</span>
          {!step.required && <span className="ml-2 text-xs text-slate-400">optional for production</span>}
          {current && <span className="ml-2 text-xs font-medium text-sky-700">next step</span>}
        </span>
        <Badge tone={st.tone}>{st.label}</Badge>
      </button>
      <p className="mt-1 text-sm text-slate-600">{step.summary || step.purpose}</p>

      {open && (
        <div className="mt-3 space-y-4">
          <p className="text-sm text-slate-500">{step.purpose}</p>
          <Evidence step={step} />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <h4 className="text-sm font-medium">Done by the server</h4>
              {step.automatic.length ? (
                <ul className="mt-1 list-disc pl-5 text-sm text-slate-600">
                  {step.automatic.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm text-slate-500">Nothing is done automatically in this step.</p>
              )}
            </div>
            <div>
              <h4 className="text-sm font-medium">You or your provider</h4>
              {step.external.length ? (
                <ul className="mt-1 space-y-1 text-sm">
                  {step.external.map((x) => (
                    <li key={x.id}>
                      <label className="flex items-start gap-2">
                        {x.attestable ? (
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={x.attestedAt !== null}
                            disabled={act.busy}
                            onChange={(e) => void post('attest', { itemId: x.id, confirmed: e.target.checked })}
                            aria-label={x.label}
                          />
                        ) : (
                          <span className="mt-0.5">☐</span>
                        )}
                        <span>
                          {x.label} <span className="text-xs text-slate-400">({WHO[x.who] ?? x.who})</span>
                          {x.attestedAt && <span className="ml-1 text-xs text-slate-400">confirmed by you; this does not replace the checks above</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-sm text-slate-500">Nothing is needed from you in this step.</p>
              )}
            </div>
          </div>

          {step.fix && step.status !== 'ready' && (
            <div className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900" data-testid={`fix-${step.id}`}>
              <span className="font-medium">What to do: </span>
              {step.fix.text}
              {step.fix.page && pageExists(step.fix.page.replace(/^#\//, '').split('/')[0] ?? '') && (
                <a className="ml-2 underline" href={step.fix.page}>
                  Open the page
                </a>
              )}
              {step.fix.runbook && (
                <a className="ml-2 underline" href={`#/docs/${step.fix.runbook}`}>
                  Open the runbook
                </a>
              )}
            </div>
          )}

          {step.blockedBy.length > 0 && <p className="text-sm text-amber-800">Waiting for earlier steps: {step.blockedBy.join(', ')}.</p>}

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {step.links.map((l) =>
              pageExists(l.page.replace(/^#\//, '').split('/')[0] ?? '') ? (
                <a key={l.page} className="btn btn-secondary px-3 py-1" href={l.page}>
                  {l.label}
                </a>
              ) : (
                <span key={l.page} className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-500" data-testid={`notinstalled-${step.id}`}>
                  {l.label}: not installed yet
                </span>
              ),
            )}
            <button type="button" className="btn btn-secondary px-3 py-1" disabled={act.busy} onClick={() => void post('check', {})}>
              {act.busy && <Spinner />}Check again
            </button>
            {step.deferrable && step.status !== 'deferred' && (
              <button type="button" className="btn btn-secondary px-3 py-1" onClick={() => setDeferring(!deferring)}>
                Defer this step
              </button>
            )}
            {step.status === 'deferred' && (
              <button type="button" className="btn btn-secondary px-3 py-1" disabled={act.busy} onClick={() => void post('resume', {})}>
                Resume
              </button>
            )}
          </div>
          {step.deferred && <p className="text-sm text-slate-500">Deferred: {step.deferred.reason}</p>}
          {deferring && (
            <form
              className="space-y-2 rounded-lg border border-slate-300 bg-slate-50 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (reason.trim()) void post('defer', { reason: reason.trim() }).then(() => setDeferring(false));
              }}
            >
              <label className="label" htmlFor={`defer-${step.id}`}>
                Why are you deferring this step? (required, 300 characters at most)
              </label>
              <input id={`defer-${step.id}`} className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              <button type="submit" className="btn btn-primary" disabled={!reason.trim() || act.busy}>
                Defer
              </button>
            </form>
          )}
          <ErrorNote error={act.error} />
          {step.checkedAt && <p className="text-xs text-slate-400">Last checked {new Date(step.checkedAt).toLocaleString()}</p>}
        </div>
      )}
    </li>
  );
}

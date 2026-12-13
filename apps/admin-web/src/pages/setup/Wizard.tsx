import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../../api';
import { type WizardStepView, type WizardView } from '../../api-p15';
import { ErrorNote, Loading, LoadFailed, Spinner } from '../../ui';
import { Info } from '../ops-common';
import { StepCard } from './StepCard';

/** The 14-step setup wizard. State comes from stored probe results; "Check all" runs real checks. */
export function Wizard() {
  const [view, setView] = useState<WizardView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const started = useRef(false);

  async function load() {
    try {
      setView(await api<WizardView>('GET', '/setup/wizard'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }
  /** `auto`: the check that runs when the page opens. If checks ran moments ago, their stored results are simply shown. */
  async function checkAll(auto = false) {
    setChecking(true);
    setCheckError(null);
    try {
      setView(await api<WizardView>('POST', '/setup/wizard/check', {}));
    } catch (e) {
      const throttled = e instanceof ApiFailure && e.code === 'check_rate_limited';
      if (throttled && auto) return; // the stored state is current: not an error for someone who only opened the page
      // 429 check_rate_limited: the stored state is still shown.
      setCheckError(throttled ? new ApiFailure(429, 'check_rate_limited', 'Checks just ran. Wait a few seconds before running them all again.') : e);
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load().then(() => checkAll(true));
  }, []);

  function replace(s: WizardStepView) {
    setView((v) => (v ? { ...v, steps: v.steps.map((x) => (x.id === s.id ? { ...x, ...s } : x)) } : v));
    void load();
  }

  if (!view) return error ? <LoadFailed error={error} onRetry={() => void load()} /> : <Loading label="Loading the setup wizard…" />;
  const p = view.progress;
  const pct = p.total ? Math.round((p.ready / p.total) * 100) : 0;
  return (
    <div data-testid="wizard">
      <div className="card mb-4 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">{view.productionReady ? 'Ready for production' : 'Not ready for production yet'}</span>
          <span className="text-sm text-slate-600" data-testid="wizard-progress">
            {p.ready} of {p.total} steps ready, {p.requiredReady} of {p.required} required
            {p.deferred > 0 && `, ${p.deferred} deferred`}
            {p.notInstalled > 0 && `, ${p.notInstalled} not installed yet`}
          </span>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Wizard steps ready">
          <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary" onClick={() => void checkAll()} disabled={checking}>
            {checking && <Spinner />}Check all
          </button>
          <span className="text-xs text-slate-500">{view.checkedAt ? `Last checked ${new Date(view.checkedAt).toLocaleString()}` : 'Not checked yet'} · node {view.nodeId}</span>
        </div>
        <ErrorNote error={checkError} />
      </div>
      <Info>
        A step turns green only when a check on this server proves it. Items you confirm yourself are listed as "confirmed by you" and never turn a check green.
      </Info>
      <ol className="space-y-3">
        {view.steps.map((s) => (
          <StepCard key={s.id} step={s} current={s.id === view.currentStep} onChanged={replace} />
        ))}
      </ol>
    </div>
  );
}

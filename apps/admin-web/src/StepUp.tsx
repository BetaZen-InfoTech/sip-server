import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiFailure, type Challenge } from './api';
import { ChallengeSteps } from './auth/ChallengeSteps';
import { ErrorNote, Spinner } from './ui';

/**
 * Critical actions need MFA within the last 5 minutes (SEC-09). `withStepUp(fn)` runs fn and, if
 * the API answers step_up_required, asks the owner to verify again and then retries once.
 */
type Run = <T>(fn: () => Promise<T>) => Promise<T>;
const StepUpCtx = createContext<Run>((fn) => fn());
export const useStepUp = () => useContext(StepUpCtx);

export function StepUpProvider({ children }: { children: ReactNode }) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // One shared in-flight verification: concurrent callers wait on the same dialog.
  const pending = useRef<{ promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } | null>(null);

  const verify = useCallback((): Promise<void> => {
    if (pending.current) return pending.current.promise;
    // Create and register the promise before any await, so Cancel can settle it at any time.
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry = { promise, resolve, reject };
    pending.current = entry;
    setOpen(true);
    setError(null);
    setChallenge(null);
    api<Challenge>('POST', '/auth/step-up/start')
      .then((c) => {
        if (pending.current === entry) setChallenge(c);
      })
      .catch((e: unknown) => {
        if (pending.current === entry) setError(e);
      });
    return promise;
  }, []);

  const run: Run = useCallback(
    async (fn) => {
      try {
        return await fn();
      } catch (e) {
        if (!(e instanceof ApiFailure) || e.code !== 'step_up_required') throw e;
        await verify();
        return fn();
      }
    },
    [verify],
  );

  const close = (ok: boolean) => {
    setOpen(false);
    setChallenge(null);
    const p = pending.current;
    pending.current = null;
    if (ok) p?.resolve();
    else p?.reject(new ApiFailure(403, 'step_up_cancelled', 'Verification was cancelled'));
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <StepUpCtx.Provider value={run}>
      {children}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="stepup-title">
          <div className="card w-full max-w-md p-6">
            <h2 id="stepup-title" className="text-lg font-semibold">
              Confirm it's you
            </h2>
            <p className="mb-5 mt-1 text-sm text-slate-600">This action is sensitive. Verify again to continue.</p>
            <ErrorNote error={error} />
            {challenge ? (
              <ChallengeSteps challenge={challenge} onComplete={() => close(true)} onRestart={() => close(false)} />
            ) : (
              !error && (
                <div className="flex justify-center py-6 text-slate-500">
                  <Spinner className="h-6 w-6" />
                </div>
              )
            )}
            <button type="button" className="btn btn-secondary mt-3 w-full" onClick={() => close(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </StepUpCtx.Provider>
  );
}

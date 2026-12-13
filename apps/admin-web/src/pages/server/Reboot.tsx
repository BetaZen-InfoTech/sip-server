import { useState } from 'react';
import { api, type Job } from '../../api';
import { useStepUp } from '../../StepUp';
import { ErrorNote, formatTime, useTick } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, useAction } from '../ops-common';
import { JobLog } from '../Jobs';
import { useServerOverview } from './Overview';
import { errCode } from './util';

/** Delayed reboot with a cancel button. A reboot ends every call. */
export function Reboot() {
  const state = useServerOverview();
  const withStepUp = useStepUp();
  const act = useAction();
  const cancel = useAction();
  const [delay, setDelay] = useState(120);
  const [open, setOpen] = useState(false);
  const [force, setForce] = useState(false);
  const [callsActive, setCallsActive] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  useTick(1000);

  return (
    <Gate state={state}>
      {(o) => {
        const phrase = `REBOOT ${o.host.hostname}`;
        const at = o.reboot.scheduledFor ? new Date(o.reboot.scheduledFor) : null;
        const left = at ? Math.max(0, Math.round((at.getTime() - Date.now()) / 1000)) : 0;
        const needForce = force;
        return (
          <Section title="Reboot" hint="Schedules a reboot with a delay so you can still cancel. Services start again by themselves." testId="reboot">
            {at ? (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="reboot-scheduled">
                {left === 0 ? `The reboot scheduled for ${formatTime(o.reboot.scheduledFor!)} is in progress or finished. Reconnecting.` : `A reboot is scheduled for ${formatTime(o.reboot.scheduledFor!)} (${left} s left).`}
                <div className="mt-2">
                  <button type="button" className="btn btn-secondary" disabled={cancel.busy || left === 0} onClick={async () => { await cancel.run(() => api('POST', '/server/reboot/cancel', {}), 'Reboot canceled.'); void state.reload(); }}>
                    Cancel the reboot
                  </button>
                </div>
                <ErrorNote error={cancel.error} />
              </div>
            ) : (
              <>
                {o.rebootRequired && <Info tone="warn">A reboot is required to finish installed updates.</Info>}
                <label className="label" htmlFor="reboot-delay">Delay before the reboot (60 to 600 seconds)</label>
                <input id="reboot-delay" className="input max-w-[10rem]" type="number" min={60} max={600} value={delay} onChange={(e) => setDelay(Number(e.target.value))} />
                {!open && (
                  <button type="button" className="btn btn-danger mt-3" disabled={!(delay >= 60 && delay <= 600)} onClick={() => { act.clear(); setForce(false); setCallsActive(false); setOpen(true); }}>
                    Schedule reboot…
                  </button>
                )}
                {open && (
                  <ConfirmPanel
                    title="Schedule a reboot"
                    phrase={phrase}
                    confirmLabel="Schedule reboot"
                    danger
                    busy={act.busy}
                    error={act.error}
                    onCancel={() => { setOpen(false); act.clear(); }}
                    onConfirm={async (typed) => {
                      const r = await act.run(async () => {
                        try {
                          return await withStepUp(() => api<{ job: Job }>('POST', '/server/reboot', { delaySeconds: delay, confirm: typed, ...(needForce ? { force: true } : {}) }));
                        } catch (e) {
                          if (errCode(e) === 'active_calls') setCallsActive(true);
                          throw e;
                        }
                      });
                      if (r) { setJobId(r.job.id); setOpen(false); void state.reload(); }
                    }}
                  >
                    The server restarts in {delay} seconds. All calls end and the panel is unavailable for a few minutes.
                    {callsActive && (
                      <label className="mt-2 flex items-start gap-2">
                        <input type="checkbox" className="mt-1" checked={force} onChange={(e) => setForce(e.target.checked)} />
                        <span>Calls are connected right now. I understand they will be cut.</span>
                      </label>
                    )}
                  </ConfirmPanel>
                )}
              </>
            )}
            {jobId && <JobLog id={jobId} onFinished={() => void state.reload()} />}
          </Section>
        );
      }}
    </Gate>
  );
}

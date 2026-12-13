import { useState } from 'react';
import { api, type CallSessionView, type SipOverview } from '../../api';
import { type SupervisionMode, type SupervisionPolicy, type SupervisionSessionView } from '../../api-p15';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';
import { Gate, Info, useAction, useLoad, usePaged } from '../ops-common';

const MODES: { id: SupervisionMode; label: string; help: string }[] = [
  { id: 'listen', label: 'Listen', help: 'You hear the call. Nobody hears you.' },
  { id: 'whisper', label: 'Whisper', help: 'You talk to the selected leg only. The other party does not hear you.' },
  { id: 'barge', label: 'Barge', help: 'You join the call. Everyone hears you, and the recording includes you.' },
];

/** Listen, whisper and barge on a live call. Hidden while the policy is disabled. */
export function SupervisorControls({ session }: { session: CallSessionView }) {
  const policy = useLoad<SupervisionPolicy>('/supervision/policy');
  const live = ['answered', 'active', 'held', 'conference'].includes(session.state);
  if (!live) return null;
  return (
    <Gate state={policy}>
      {(p) =>
        !p.enabled ? (
          <p className="text-sm text-slate-500" data-testid="supervision-disabled">
            Call supervision is off. Turn it on in the Calls settings after reading the notice there.
          </p>
        ) : (
          <Inner session={session} policy={p} />
        )
      }
    </Gate>
  );
}

function Inner({ session, policy }: { session: CallSessionView; policy: SupervisionPolicy }) {
  const withStepUp = useStepUp();
  const act = useAction();
  const sip = useLoad<SipOverview>('/sip/overview');
  const sessions = usePaged<SupervisionSessionView>('/supervision/sessions', { callId: session.id, limit: 5 }, 5000);
  const [endpoint, setEndpoint] = useState('');
  const [leg, setLeg] = useState('');
  const current = sessions.items?.find((s) => s.state === 'dialing' || s.state === 'active') ?? null;
  const eps = (sip.data?.endpoints ?? []).filter((e) => policy.supervisorEndpointIds.includes(e.id));
  const chosen = endpoint || eps[0]?.id || '';
  const prompt = policy.notice === 'prompt';
  const legs = session.legs.filter((l) => l.state === 'up');

  const confirmBarge = (mode: SupervisionMode) => mode !== 'barge' || window.confirm('Barge joins the call. Everyone on the call will hear you and the recording will include your voice. Continue?');
  async function start(mode: SupervisionMode) {
    if (!confirmBarge(mode)) return;
    await act.run(() => withStepUp(() => api('POST', `/supervision/calls/${session.id}/start`, { mode, supervisorEndpointId: chosen, ...(leg ? { targetLegId: leg } : {}) })));
    void sessions.reload();
  }
  async function change(mode: SupervisionMode) {
    if (!current || !confirmBarge(mode)) return;
    await act.run(() => withStepUp(() => api('POST', `/supervision/sessions/${current.id}/mode`, { mode })));
    void sessions.reload();
  }
  async function stop() {
    if (!current) return;
    await act.run(() => api('POST', `/supervision/sessions/${current.id}/stop`, {}));
    void sessions.reload();
  }

  return (
    <div data-testid="supervisor-controls">
      <h3 className="font-medium">Supervise this call</h3>
      {session.mode && session.mode !== 'human' && <Info tone="warn">This call is controlled by {session.mode}. Supervision works on human calls only.</Info>}
      {session.applicationId && !policy.allowApplicationCalls && <Info tone="warn">This call belongs to an application. Supervising application calls is switched off in the settings.</Info>}
      {prompt && <p className="mt-1 text-xs text-slate-500">A notice prompt is played to the call when supervision starts, so the parties know it is monitored.</p>}
      <ErrorNote error={act.error} />
      {current ? (
        <div className="mt-2 space-y-2" data-testid="supervision-active">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={current.state === 'active' ? 'green' : 'blue'}>{current.state}</Badge>
            <span>mode {current.mode}</span>
            {current.state === 'dialing' && <span className="flex items-center gap-1 text-slate-500"><Spinner /> Calling your phone…</span>}
            <Badge tone={current.noticePlayed ? 'green' : 'gray'}>{current.noticePlayed ? 'notice played' : 'notice not played'}</Badge>
          </div>
          <div className="flex flex-wrap gap-2">
            {MODES.filter((m) => m.id !== current.mode && policy.allowedModes.includes(m.id)).map((m) => (
              <button key={m.id} type="button" className="btn btn-secondary" disabled={act.busy} onClick={() => void change(m.id)} title={m.help}>Switch to {m.label.toLowerCase()}</button>
            ))}
            <button type="button" className="btn btn-danger" disabled={act.busy} onClick={() => void stop()}>Stop</button>
          </div>
        </div>
      ) : (
        <div className="mt-2 space-y-3">
          {eps.length === 0 ? (
            <Info tone="warn">No supervisor phone is selected in the settings.</Info>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Your phone (it will ring)">
                <select className="input" value={chosen} onChange={(e) => setEndpoint(e.target.value)}>
                  {eps.map((e) => <option key={e.id} value={e.id}>{e.displayName || e.username} ({e.extension})</option>)}
                </select>
              </Field>
              {legs.length > 1 && (
                <Field label="Target leg (whisper)">
                  <select className="input" value={leg} onChange={(e) => setLeg(e.target.value)}>
                    <option value="">Default (the agent)</option>
                    {legs.map((l) => <option key={l.id} value={l.id}>{l.role} {l.endpoint ?? ''}</option>)}
                  </select>
                </Field>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {MODES.filter((m) => policy.allowedModes.includes(m.id)).map((m) => (
              <button key={m.id} type="button" className="btn btn-primary" disabled={act.busy || !chosen} onClick={() => void start(m.id)} title={m.help}>
                {act.busy && <Spinner />}{m.label}
              </button>
            ))}
          </div>
          <ul className="list-disc pl-5 text-xs text-slate-500">{MODES.map((m) => <li key={m.id}>{m.label}: {m.help}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

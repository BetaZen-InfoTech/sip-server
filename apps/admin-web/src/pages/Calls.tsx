import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  type ActiveCallsResponse,
  type CallDetailResponse,
  type CallHistoryResponse,
  type CallLegView,
  type CallSessionView,
  type CallState,
  type CdrStatusView,
  type CdrView,
  type PlaybackGrant,
  type RecordingPolicyView,
  type RecordingView,
  type RuntimeStatusView,
  type SipEndpoint,
  type SipOverview,
} from '../api';
import { useStepUp } from '../StepUp';
import { useAppNames } from './applications/hooks';
import { CallAiControls } from './voice/CallAiControls';
import { RecordingEncryptionCard, StoredBadge } from './calls/RecordingEncryption';
import { SupervisionPolicy } from './calls/SupervisionPolicy';
import { SupervisorControls } from './calls/SupervisorControls';
import { Badge, ErrorNote, Field, PageHeader, Spinner, SubmitButton, formatBytes, formatTime } from '../ui';

type Tab = 'live' | 'history' | 'recordings' | 'cdr' | 'settings';
const TABS: { id: Tab; label: string }[] = [
  { id: 'live', label: 'Live' },
  { id: 'history', label: 'History' },
  { id: 'recordings', label: 'Recordings' },
  { id: 'cdr', label: 'CDR' },
  { id: 'settings', label: 'Settings' },
];
const POLL_MS = 2000;

const STATE_TONE: Record<CallState, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = {
  created: 'gray',
  routing: 'blue',
  ringing: 'blue',
  answered: 'green',
  active: 'green',
  held: 'amber',
  transferring: 'amber',
  conference: 'green',
  completed: 'gray',
  failed: 'red',
  canceled: 'gray',
};
const FINAL: CallState[] = ['completed', 'failed', 'canceled'];

function Empty({ children }: { children: string }) {
  return <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">{children}</p>;
}

function Loading() {
  return <Spinner className="h-6 w-6 text-slate-400" />;
}

function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div>
      <ErrorNote error={error} />
      <button className="btn btn-secondary" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function seconds(n: number | null): string {
  if (n == null) return '-';
  const m = Math.floor(n / 60);
  return m > 0 ? `${m}m ${Math.round(n % 60)}s` : `${Math.round(n)}s`;
}

function legLabel(l: CallLegView): string {
  return l.endpoint ?? l.number ?? l.trunk ?? l.id;
}

/** Application and tenant of a call that belongs to an application (Phase 8). */
function AppCell({ s, names }: { s: CallSessionView; names: Record<string, string> }) {
  return (
    <td className="pr-3 text-xs" data-testid="call-application">
      {s.applicationId ? (
        <>
          {names[s.applicationId] ?? 'application'}
          {s.tenantId && <div className="font-mono text-slate-500">{s.tenantId.slice(0, 8)}</div>}
        </>
      ) : (
        <span className="text-slate-400">owner</span>
      )}
    </td>
  );
}

function StateBadge({ state }: { state: CallState }) {
  return <Badge tone={STATE_TONE[state]}>{state}</Badge>;
}

// ------------------------------------------------------------------ page

export function Calls() {
  const initial = (): Tab => {
    const t = window.location.hash.replace(/^#\/?/, '').split('/')[1];
    return (TABS.find((x) => x.id === t)?.id ?? 'live') as Tab;
  };
  const [tab, setTab] = useState<Tab>(initial);
  const [detailId, setDetailId] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="Calls" description="Live calls and call control, history, recordings, call detail records and the call runtime settings." />
      <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Calls sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`btn ${tab === t.id ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => {
              setTab(t.id);
              setDetailId(null);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      {detailId ? (
        <CallDetail id={detailId} onBack={() => setDetailId(null)} />
      ) : (
        <>
          {tab === 'live' && <LiveTab onOpen={setDetailId} />}
          {tab === 'history' && <HistoryTab onOpen={setDetailId} />}
          {tab === 'recordings' && <RecordingsTab onOpen={setDetailId} />}
          {tab === 'cdr' && <CdrTab onOpen={setDetailId} />}
          {tab === 'settings' && <SettingsTab />}
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ runtime banner

function RuntimeBanner({ rt }: { rt: RuntimeStatusView }) {
  return (
    <div className="card mb-5 p-4" data-testid="runtime-status">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">Call runtime</h2>
        {!rt.configured ? <Badge tone="gray">ARI not configured</Badge> : rt.connected ? <Badge tone="green">connected</Badge> : <Badge tone="red">disconnected</Badge>}
        <Badge tone="blue">{rt.mode} mode</Badge>
        {rt.outboundBlocked && <Badge tone="red">outbound blocked</Badge>}
        {rt.appliedMode !== 'controlled' && <Badge tone="amber">installed dialplan is direct</Badge>}
        <span className="text-xs text-slate-500">
          {rt.activeCalls} active / max {rt.maxActiveCalls}
        </span>
      </div>
      {rt.appliedMode !== 'controlled' && (
        <p className="mt-2 text-sm text-amber-800" data-testid="kill-switch-warning">
          The dialplan installed in Asterisk is in direct mode, so the outbound block, the calls-per-second limit and the active-call limit are NOT enforced on calls dialed from phones. Choose controlled mode and apply the SIP configuration (SIP, Apply) to enforce them.
        </p>
      )}
      {!rt.configured && <p className="mt-2 text-sm text-slate-600">The Asterisk call interface (ARI) is not configured on this server, so live control is unavailable. Calls still work in direct mode once SIP is applied.</p>}
      {rt.configured && !rt.connected && (
        <p className="mt-2 text-sm text-amber-800">
          The runtime is not connected{rt.lastError ? `: ${rt.lastError}` : ''}. In controlled mode, outbound calls are refused until it reconnects; internal and inbound calls fall back to direct dialing.
        </p>
      )}
      {rt.connected && rt.connectedSince && <p className="mt-1 text-xs text-slate-500">Connected since {formatTime(rt.connectedSince)}.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ live

function LiveTab({ onOpen }: { onOpen: (id: string) => void }) {
  const withStepUp = useStepUp();
  const [data, setData] = useState<ActiveCallsResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [endpoints, setEndpoints] = useState<SipEndpoint[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const alive = useRef(true);
  const appNames = useAppNames();

  const load = useCallback(async (background: boolean) => {
    try {
      const r = await api<ActiveCallsResponse>('GET', '/calls/active', undefined, { background });
      if (!alive.current) return;
      setData(r);
      setError(null);
    } catch (e) {
      if (alive.current) setError(e);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load(false);
    api<SipOverview>('GET', '/sip/overview', undefined, { background: true })
      .then((o) => alive.current && setEndpoints(o.endpoints.filter((e) => e.enabled)))
      .catch(() => undefined);
    const t = setInterval(() => {
      if (!document.hidden) void load(true);
    }, POLL_MS);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setActionError(null);
    try {
      await withStepUp(fn);
      await load(false);
    } catch (e) {
      setActionError(e);
    }
  }

  if (!data) return error ? <Failed error={error} onRetry={() => void load(false)} /> : <Loading />;
  const sessions = data.sessions;
  const showApp = sessions.some((s) => s.applicationId);
  const openSession = sessions.find((s) => s.id === openId) ?? null;

  return (
    <div className="space-y-5" data-testid="calls-live">
      <RuntimeBanner rt={data.runtime} />
      {error != null && <ErrorNote error={error} />}
      <ErrorNote error={actionError} />

      <section className="card p-5">
        <h2 className="font-medium">Active calls</h2>
        {sessions.length === 0 ? (
          <div className="mt-3">
            <Empty>No calls right now. This list refreshes every 2 seconds.</Empty>
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm" data-testid="active-table">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">From</th>
                  <th className="pr-3">To</th>
                  <th className="pr-3">Direction</th>
                  {showApp && <th className="pr-3">Application</th>}
                  <th className="pr-3">State</th>
                  <th className="pr-3">Started</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 font-mono text-xs">{s.from}</td>
                    <td className="pr-3 font-mono text-xs">{s.to}</td>
                    <td className="pr-3">{s.direction}</td>
                    {showApp && <AppCell s={s} names={appNames} />}
                    <td className="pr-3">
                      <StateBadge state={s.state} /> {s.park && <Badge tone="amber">parked</Badge>} {s.consultation && <Badge tone="blue">consulting</Badge>} {s.recording && <Badge tone="red">{s.recording.state}</Badge>}
                    </td>
                    <td className="pr-3 text-xs">{formatTime(s.createdAt)}</td>
                    <td className="whitespace-nowrap text-right">
                      <button className="btn btn-secondary px-2 py-1" onClick={() => setOpenId(openId === s.id ? null : s.id)}>
                        Control
                      </button>{' '}
                      <button className="btn btn-secondary px-2 py-1" onClick={() => onOpen(s.id)}>
                        Detail
                      </button>{' '}
                      <button className="btn btn-danger px-2 py-1" onClick={() => void act(() => api('POST', `/calls/${encodeURIComponent(s.id)}/hangup`, { reason: 'normal' }))}>
                        Hang up
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {openSession && <ControlPanel session={openSession} others={sessions.filter((s) => s.id !== openSession.id)} endpoints={endpoints} act={act} />}
      </section>

      {sessions.some((s) => s.park) && (
        <section className="card p-5" data-testid="parked-calls">
          <h2 className="font-medium">Parked calls</h2>
          <p className="mt-1 text-xs text-slate-500">These callers wait on hold music. Open Control on the call to retrieve it to a phone; when the time is up the parking phone is rung back.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">From</th>
                  <th className="pr-3">To</th>
                  <th className="pr-3">Parked by</th>
                  <th className="pr-3">Parked at</th>
                  <th className="pr-3">Rings back at</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sessions
                  .filter((s) => s.park)
                  .map((s) => (
                    <tr key={s.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 font-mono text-xs">{s.from}</td>
                      <td className="pr-3 font-mono text-xs">{s.to}</td>
                      <td className="pr-3 font-mono text-xs">{s.park!.parkerEndpoint}</td>
                      <td className="pr-3 text-xs">{formatTime(s.park!.parkedAt)}</td>
                      <td className="pr-3 text-xs">{s.park!.retrieving ? (s.park!.retrieving.kind === 'ringback' ? 'ringing the parker' : 'ringing a phone') : formatTime(s.park!.expiresAt)}</td>
                      <td className="text-right">
                        <button className="btn btn-secondary px-2 py-1" onClick={() => setOpenId(s.id)}>
                          Control
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Originate endpoints={endpoints} act={act} disabled={!data.runtime.connected} />

      {data.uncontrolled.length > 0 && (
        <section className="card p-5" data-testid="uncontrolled">
          <h2 className="font-medium">Uncontrolled channels</h2>
          <p className="mt-1 text-xs text-slate-500">Channels that exist in Asterisk but are not managed by the runtime. They can only be hung up.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Channel</th>
                  <th className="pr-3">State</th>
                  <th className="pr-3">Caller</th>
                  <th className="pr-3">Context</th>
                </tr>
              </thead>
              <tbody>
                {data.uncontrolled.map((c) => (
                  <tr key={c.id} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3 font-mono text-xs">{c.name}</td>
                    <td className="pr-3">{c.state}</td>
                    <td className="pr-3 font-mono text-xs">{c.caller}</td>
                    <td className="pr-3 font-mono text-xs">{c.context ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="card p-5" data-testid="trunk-channels">
        <h2 className="font-medium">Channels per trunk</h2>
        {data.runtime.trunks.length === 0 ? (
          <div className="mt-3">
            <Empty>No trunks are configured.</Empty>
          </div>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Trunk</th>
                  <th className="pr-3">Active</th>
                  <th className="pr-3">Maximum</th>
                  <th>Use</th>
                </tr>
              </thead>
              <tbody>
                {data.runtime.trunks.map((t) => (
                  <tr key={t.name} className="border-t border-slate-100" data-testid={`trunk-channels-${t.name}`}>
                    <td className="py-1.5 pr-3 font-mono text-xs">{t.name}</td>
                    <td className="pr-3">{t.active}</td>
                    <td className="pr-3">{t.maxChannels}</td>
                    <td>
                      <Badge tone={t.active >= t.maxChannels ? 'red' : t.active / Math.max(1, t.maxChannels) > 0.8 ? 'amber' : 'green'}>{Math.round((t.active / Math.max(1, t.maxChannels)) * 100)}%</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Originate({ endpoints, act, disabled }: { endpoints: SipEndpoint[]; act: (fn: () => Promise<unknown>) => Promise<void>; disabled: boolean }) {
  const [endpointId, setEndpointId] = useState('');
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    await act(() => api('POST', '/calls/originate', { endpointId, destination: destination.trim() }));
    setBusy(false);
  }

  return (
    <section className="card p-5" data-testid="originate">
      <h2 className="font-medium">Place a call</h2>
      <p className="mt-1 text-xs text-slate-500">Rings the chosen phone first, then connects it to the destination. An external number needs a fresh verification.</p>
      <form onSubmit={submit} className="mt-3 grid grid-cols-1 gap-x-4 md:grid-cols-3 md:items-end">
        <Field label="Call from endpoint">
          <select className="input" value={endpointId} onChange={(e) => setEndpointId(e.target.value)} required>
            <option value="">Select an endpoint</option>
            {endpoints.map((ep) => (
              <option key={ep.id} value={ep.id}>
                {ep.extension} ({ep.username})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Destination">
          <input className="input font-mono" value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="1002 or +919876543210" required />
        </Field>
        <div className="mb-4">
          <SubmitButton busy={busy || disabled} className="btn btn-primary">
            Place call
          </SubmitButton>
        </div>
      </form>
      {disabled && <p className="text-xs text-amber-800">The runtime is not connected, so calls cannot be placed from the panel.</p>}
    </section>
  );
}

function ControlPanel({
  session,
  others,
  endpoints,
  act,
}: {
  session: CallSessionView;
  others: CallSessionView[];
  endpoints: SipEndpoint[];
  act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [dtmf, setDtmf] = useState('');
  const [targetEp, setTargetEp] = useState('');
  const [mergeWith, setMergeWith] = useState('');
  const [transferLeg, setTransferLeg] = useState('');
  const [parkSeconds, setParkSeconds] = useState('180');
  const [busy, setBusy] = useState(false);
  const base = `/calls/${encodeURIComponent(session.id)}`;
  // CALL-03: a consultation or a park owns the legs; the other controls wait until it is over.
  const consult = session.consultation ?? null;
  const park = session.park ?? null;
  const side = consult !== null || park !== null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await act(fn);
    } finally {
      setBusy(false);
    }
  };
  const legPost = (leg: CallLegView, what: string, body?: unknown) => act(() => api('POST', `${base}/legs/${encodeURIComponent(leg.id)}/${what}`, body));
  const live = session.legs.filter((l) => l.state !== 'gone');
  const rec = session.recording;

  return (
    <div className="mt-4 space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4" data-testid="control-panel">
      <h3 className="text-sm font-medium">Control: {session.from} to {session.to}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1 pr-3">Leg</th>
              <th className="pr-3">Role</th>
              <th className="pr-3">State</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {live.map((l) => (
              <tr key={l.id} className="border-t border-slate-200">
                <td className="py-1.5 pr-3 font-mono text-xs">{legLabel(l)}</td>
                <td className="pr-3 text-xs">{l.role}</td>
                <td className="pr-3">
                  <Badge tone={l.state === 'up' ? 'green' : l.state === 'held' ? 'amber' : 'blue'}>{l.state}</Badge> {l.muted && <Badge tone="amber">muted</Badge>}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button className="btn btn-secondary px-2 py-1" disabled={side || busy} title={side ? 'Not available during an attended transfer or while parked' : undefined} onClick={() => void legPost(l, l.held ? 'unhold' : 'hold')}>
                    {l.held ? 'Resume' : 'Hold'}
                  </button>{' '}
                  <button className="btn btn-secondary px-2 py-1" onClick={() => void legPost(l, l.muted ? 'unmute' : 'mute')}>
                    {l.muted ? 'Unmute' : 'Mute'}
                  </button>{' '}
                  <button className="btn btn-danger px-2 py-1" onClick={() => void act(() => api('POST', `${base}/hangup`, { legId: l.id }))}>
                    Drop
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        <div>
          <span className="label">Selected leg (for DTMF and transfer), digits</span>
          <div className="flex gap-2">
            <select className="input" aria-label="DTMF leg" value={transferLeg} onChange={(e) => setTransferLeg(e.target.value)}>
              <option value="">Select a leg</option>
              {live.map((l) => (
                <option key={l.id} value={l.id}>
                  {legLabel(l)}
                </option>
              ))}
            </select>
            <input className="input font-mono" aria-label="DTMF digits" value={dtmf} onChange={(e) => setDtmf(e.target.value)} placeholder="1234#" maxLength={32} />
            <button
              className="btn btn-secondary"
              disabled={!transferLeg || !/^[0-9*#A-D]{1,32}$/.test(dtmf)}
              onClick={() => void act(() => api('POST', `${base}/legs/${encodeURIComponent(transferLeg)}/dtmf`, { digits: dtmf })).then(() => setDtmf(''))}
            >
              Send
            </button>
          </div>
        </div>
        <div>
          <span className="label">Recording</span>
          <div className="flex flex-wrap gap-2">
            {!rec ? (
              <button className="btn btn-secondary" onClick={() => void act(() => api('POST', `${base}/recording/start`))}>
                Start recording
              </button>
            ) : (
              <>
                <button className="btn btn-secondary" onClick={() => void act(() => api('POST', `${base}/recording/${rec.state === 'paused' ? 'resume' : 'pause'}`))}>
                  {rec.state === 'paused' ? 'Resume recording' : 'Pause recording'}
                </button>
                <button className="btn btn-secondary" onClick={() => void act(() => api('POST', `${base}/recording/stop`))}>
                  Stop recording
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        <div>
          <span className="label">Transfer the other party, or add a participant (internal phones only)</span>
          <div className="flex gap-2">
            <select className="input" aria-label="Internal endpoint" value={targetEp} onChange={(e) => setTargetEp(e.target.value)}>
              <option value="">Select an endpoint</option>
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.extension} ({ep.username})
                </option>
              ))}
            </select>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              className="btn btn-secondary"
              disabled={!targetEp || !transferLeg || side || busy}
              title="Choose the leg to move in the leg selector"
              onClick={() => {
                if (window.confirm('Transfer the selected leg to this endpoint? The selected leg is disconnected once the new one answers.')) void act(() => api('POST', `${base}/transfer`, { legId: transferLeg, targetEndpointId: targetEp }));
              }}
            >
              Transfer selected leg
            </button>
            <button className="btn btn-secondary" disabled={!targetEp || side || busy} onClick={() => void act(() => api('POST', `${base}/participants`, { endpointId: targetEp }))}>
              Add participant
            </button>
          </div>
        </div>
        <div>
          <span className="label">Merge with another active call</span>
          <div className="flex gap-2">
            <select className="input" aria-label="Other call" value={mergeWith} onChange={(e) => setMergeWith(e.target.value)}>
              <option value="">Select a call</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.from} to {o.to}
                </option>
              ))}
            </select>
            <button
              className="btn btn-secondary"
              disabled={!mergeWith || side || busy}
              onClick={() => {
                if (window.confirm('Merge the two calls into one conference? At most 10 parties fit in one call.')) void act(() => api('POST', `${base}/merge`, { otherSessionId: mergeWith }));
              }}
            >
              Merge
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-3" data-testid="attended-park">
        <span className="label">Attended transfer and park (internal phones only)</span>
        {consult && (
          <div className="mt-2 space-y-2" data-testid="consultation">
            <p className="text-sm">
              <Badge tone={consult.targetAnswered ? 'green' : 'blue'}>{consult.targetAnswered ? 'target on the line' : 'ringing the target'}</Badge> The other party is on hold while{' '}
              <span className="font-mono">{live.find((l) => l.id === consult.agentLegId) ? legLabel(live.find((l) => l.id === consult.agentLegId)!) : consult.agentLegId}</span> talks to <span className="font-mono">{consult.targetEndpoint ?? 'the target'}</span>.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-primary"
                disabled={!consult.targetAnswered || busy}
                title={consult.targetAnswered ? undefined : 'Wait until the target answers'}
                onClick={() => {
                  if (window.confirm('Complete the transfer? The held party is connected to the target and the agent leaves the call.')) void run(() => api('POST', `${base}/transfer/complete`));
                }}
              >
                Complete transfer
              </button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => void run(() => api('POST', `${base}/transfer/cancel`))}>
                Cancel transfer
              </button>
            </div>
          </div>
        )}
        {park && (
          <div className="mt-2 space-y-2" data-testid="park-state">
            <p className="text-sm">
              <Badge tone="amber">parked</Badge> The other party waits on hold music since {formatTime(park.parkedAt)}. If nobody takes the call by {formatTime(park.expiresAt)}, <span className="font-mono">{park.parkerEndpoint}</span> is rung back and the call ends if that fails.
              {park.retrieving && <> {park.retrieving.kind === 'ringback' ? 'Ringing the parking phone now.' : 'Ringing a phone to take the call now.'}</>}
            </p>
            <button
              className="btn btn-primary"
              disabled={!targetEp || busy || park.retrieving !== null}
              title="Choose the phone in the endpoint selector above"
              onClick={() => {
                if (window.confirm('Ring this endpoint to take the parked call? The caller stays on hold until it answers.')) void run(() => api('POST', `${base}/retrieve`, { targetEndpointId: targetEp }));
              }}
            >
              Retrieve to selected endpoint
            </button>
          </div>
        )}
        {!side && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <button
              className="btn btn-secondary"
              disabled={!targetEp || !transferLeg || session.state !== 'active' || busy}
              title="Choose the transferring leg and the target endpoint above. The other party is put on hold while you talk to the target."
              onClick={() => {
                if (window.confirm('Start an attended transfer? The other party is put on hold while the selected leg talks to the target. You then complete or cancel the transfer.')) void run(() => api('POST', `${base}/transfer/attended`, { legId: transferLeg, targetEndpointId: targetEp }));
              }}
            >
              Consult first (attended transfer)
            </button>
            <label className="text-xs text-slate-500">
              Park time (s)
              <input className="input ml-2 w-24 font-mono" aria-label="Park seconds" inputMode="numeric" value={parkSeconds} onChange={(e) => setParkSeconds(e.target.value.replace(/[^0-9]/g, ''))} />
            </label>
            <button
              className="btn btn-secondary"
              disabled={!transferLeg || session.state !== 'active' || busy || !/^[0-9]{1,4}$/.test(parkSeconds) || Number(parkSeconds) < 1}
              title="Choose the parking leg above. That phone leaves the call; the other party waits on hold music."
              onClick={() => {
                if (window.confirm('Park this call? The selected leg is disconnected and the other party waits on hold music until someone retrieves the call.')) void run(() => api('POST', `${base}/park`, { legId: transferLeg, timeoutSeconds: Number(parkSeconds) }));
              }}
            >
              Park call
            </button>
          </div>
        )}
        {busy && <p className="mt-2 text-xs text-slate-500">Working...</p>}
      </div>
      <CallAiControls session={session} />
    </div>
  );
}

// ------------------------------------------------------------------ history

function HistoryTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<CallSessionView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState('');
  const [direction, setDirection] = useState('');
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState({ state: '', direction: '', q: '' });
  const appNames = useAppNames();
  const showApp = (rows ?? []).some((s) => s.applicationId);

  const load = useCallback(
    async (after: string | null) => {
      setBusy(true);
      const p = new URLSearchParams({ limit: '25' });
      if (after) p.set('cursor', after);
      if (applied.state) p.set('state', applied.state);
      if (applied.direction) p.set('direction', applied.direction);
      if (applied.q) p.set('q', applied.q);
      try {
        const r = await api<CallHistoryResponse>('GET', `/calls/history?${p}`);
        setRows((prev) => (after && prev ? [...prev, ...r.sessions] : r.sessions));
        setCursor(r.nextCursor);
        setError(null);
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    },
    [applied],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <section className="card p-5" data-testid="calls-history">
      <h2 className="font-medium">Call history</h2>
      <form
        className="mt-3 grid grid-cols-1 gap-x-4 md:grid-cols-4 md:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ state, direction, q: q.trim() });
        }}
      >
        <Field label="Search number">
          <input className="input font-mono" value={q} onChange={(e) => setQ(e.target.value)} placeholder="number or endpoint" />
        </Field>
        <Field label="State">
          <select className="input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Any</option>
            {(['completed', 'failed', 'canceled'] as const).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Direction">
          <select className="input" value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="">Any</option>
            <option value="inbound">inbound</option>
            <option value="outbound">outbound</option>
            <option value="internal">internal</option>
          </select>
        </Field>
        <div className="mb-4">
          <SubmitButton busy={busy} className="btn btn-primary">
            Apply filters
          </SubmitButton>
        </div>
      </form>
      {error != null && rows === null ? (
        <Failed error={error} onRetry={() => void load(null)} />
      ) : rows === null ? (
        <Loading />
      ) : (
        <>
          {error != null && <Failed error={error} onRetry={() => void load(cursor)} />}
          {rows.length === 0 ? (
            <Empty>No calls match.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="history-table">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Started</th>
                    <th className="pr-3">From</th>
                    <th className="pr-3">To</th>
                    <th className="pr-3">Direction</th>
                  {showApp && <th className="pr-3">Application</th>}
                    <th className="pr-3">Result</th>
                    <th className="pr-3">Talk time</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => (
                    <tr key={s.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 text-xs">{formatTime(s.createdAt)}</td>
                      <td className="pr-3 font-mono text-xs">{s.from}</td>
                      <td className="pr-3 font-mono text-xs">{s.to}</td>
                      <td className="pr-3">{s.direction}</td>
                    {showApp && <AppCell s={s} names={appNames} />}
                      <td className="pr-3">
                        <StateBadge state={s.state} /> {s.endReason && <span className="text-xs text-slate-500">{s.endReason}</span>}
                      </td>
                      <td className="pr-3">{seconds(s.talkSeconds)}</td>
                      <td className="text-right">
                        <button className="btn btn-secondary px-2 py-1" onClick={() => onOpen(s.id)}>
                          Detail
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {cursor && (
            <button className="btn btn-secondary mt-3" disabled={busy} onClick={() => void load(cursor)}>
              {busy && <Spinner />}Load more
            </button>
          )}
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ call detail

function CallDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [data, setData] = useState<CallDetailResponse | null>(null);
  const appNames = useAppNames();
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<CallDetailResponse>('GET', `/calls/${encodeURIComponent(id)}`));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-5" data-testid="call-detail">
      <button className="btn btn-secondary" onClick={onBack}>
        Back
      </button>
      {!data ? (
        error ? (
          <Failed error={error} onRetry={() => void load()} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <section className="card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">
                {data.session.from} to {data.session.to}
              </h2>
              <StateBadge state={data.session.state} />
              {data.session.endReason && <Badge tone="gray">{data.session.endReason}</Badge>}
              {!data.session.controlled && <Badge tone="amber">direct (not controlled)</Badge>}
            </div>
            <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-slate-500">Direction</dt>
              <dd>{data.session.direction}</dd>
              {data.session.applicationId && (
                <>
                  <dt className="text-slate-500">Application</dt>
                  <dd data-testid="detail-application">
                    {appNames[data.session.applicationId] ?? 'application'}
                    {data.session.tenantId && <span className="ml-2 font-mono text-xs text-slate-500">tenant {data.session.tenantId}</span>}
                  </dd>
                </>
              )}
              <dt className="text-slate-500">Trunk / DID</dt>
              <dd className="font-mono text-xs">
                {data.session.trunk ?? '-'} / {data.session.did ?? '-'}
              </dd>
              <dt className="text-slate-500">Caller ID presented</dt>
              <dd className="font-mono text-xs">{data.session.callerIdPresented ?? '-'}</dd>
              <dt className="text-slate-500">SIP Call-ID</dt>
              <dd className="break-all font-mono text-xs">{data.session.sipCallId ?? '-'}</dd>
              <dt className="text-slate-500">Started</dt>
              <dd>{formatTime(data.session.createdAt)}</dd>
              <dt className="text-slate-500">Answered</dt>
              <dd>{data.session.answeredAt ? formatTime(data.session.answeredAt) : '-'}</dd>
              <dt className="text-slate-500">Ended</dt>
              <dd>{data.session.endedAt ? formatTime(data.session.endedAt) : FINAL.includes(data.session.state) ? '-' : 'still in progress'}</dd>
              <dt className="text-slate-500">Talk time</dt>
              <dd>{seconds(data.session.talkSeconds)}</dd>
              <dt className="text-slate-500">Hangup cause</dt>
              <dd>{data.session.hangupCause != null ? `${data.session.hangupCause} ${data.session.hangupText ?? ''}` : '-'}</dd>
            </dl>
          </section>

          <section className="card p-5" data-testid="detail-ai">
            <CallAiControls session={data.session} onChanged={() => void load()} />
          </section>

          <section className="card p-5" data-testid="detail-supervision">
            <SupervisorControls session={data.session} />
          </section>

          <section className="card p-5">
            <h2 className="font-medium">Legs</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Leg</th>
                    <th className="pr-3">Role</th>
                    <th className="pr-3">State</th>
                    <th className="pr-3">Joined</th>
                    <th className="pr-3">Left</th>
                    <th>Cause</th>
                  </tr>
                </thead>
                <tbody>
                  {data.session.legs.map((l) => (
                    <tr key={l.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 font-mono text-xs">{legLabel(l)}</td>
                      <td className="pr-3">{l.role}</td>
                      <td className="pr-3">{l.state}</td>
                      <td className="pr-3 text-xs">{l.joinedAt ? formatTime(l.joinedAt) : '-'}</td>
                      <td className="pr-3 text-xs">{l.leftAt ? formatTime(l.leftAt) : '-'}</td>
                      <td className="text-xs">{l.hangupCause != null ? `${l.hangupCause} ${l.hangupText ?? ''}` : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card p-5" data-testid="detail-events">
            <h2 className="font-medium">Events</h2>
            {data.events.length === 0 ? (
              <div className="mt-3">
                <Empty>No events were recorded for this call.</Empty>
              </div>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">#</th>
                      <th className="pr-3">Time</th>
                      <th className="pr-3">Event</th>
                      <th>Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.events.map((ev) => (
                      <tr key={ev.seq} className="border-t border-slate-100 align-top">
                        <td className="py-1.5 pr-3 font-mono text-xs">{ev.seq}</td>
                        <td className="pr-3 text-xs">{formatTime(ev.at)}</td>
                        <td className="pr-3 font-mono text-xs">{ev.type}</td>
                        <td className="break-all font-mono text-xs text-slate-600">{Object.entries(ev.data).map(([k, v]) => `${k}=${String(v)}`).join(' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card p-5" data-testid="detail-recordings">
            <h2 className="font-medium">Recordings</h2>
            {data.recordings.length === 0 ? (
              <div className="mt-3">
                <Empty>This call has no recording.</Empty>
              </div>
            ) : (
              <RecordingTable rows={data.recordings} onChanged={() => void load()} showSession={false} onOpen={() => undefined} />
            )}
          </section>

          <section className="card p-5" data-testid="detail-cdr">
            <h2 className="font-medium">Call detail records</h2>
            {data.cdr.length === 0 ? (
              <div className="mt-3">
                <Empty>No CDR rows are linked to this call yet. They appear within about 30 seconds after the call ends.</Empty>
              </div>
            ) : (
              <CdrTable rows={data.cdr} />
            )}
          </section>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ recordings

function RecordingTable({ rows, onChanged, onOpen, showSession }: { rows: RecordingView[]; onChanged: () => void; onOpen: (sessionId: string) => void; showSession: boolean }) {
  const withStepUp = useStepUp();
  const [error, setError] = useState<unknown>(null);
  const [playing, setPlaying] = useState<{ id: string; grant: PlaybackGrant } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function play(r: RecordingView) {
    setError(null);
    setBusyId(r.id);
    try {
      const grant = await withStepUp(() => api<PlaybackGrant>('POST', `/recordings/${encodeURIComponent(r.id)}/playback`));
      setPlaying({ id: r.id, grant });
    } catch (e) {
      setError(e);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(r: RecordingView) {
    if (!window.confirm('Delete this recording permanently? The audio file is removed from the server and cannot be restored.')) return;
    setError(null);
    setBusyId(r.id);
    try {
      await withStepUp(() => api('DELETE', `/recordings/${encodeURIComponent(r.id)}`));
      if (playing?.id === r.id) setPlaying(null);
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-3">
      <ErrorNote error={error} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="recording-table">
          <thead className="text-left text-xs text-slate-500">
            <tr>
              <th className="py-1 pr-3">Started</th>
              <th className="pr-3">State</th>
              <th className="pr-3">Duration</th>
              <th className="pr-3">Size</th>
              <th className="pr-3">Consent</th>
              <th className="pr-3">Keep until</th>
              <th className="pr-3">Stored</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-slate-100 align-top" data-testid={`recording-${r.id}`}>
                <td className="py-1.5 pr-3 text-xs">{formatTime(r.startedAt)}</td>
                <td className="pr-3">
                  <Badge tone={r.state === 'completed' ? 'green' : r.state === 'failed' ? 'red' : r.state === 'deleted' ? 'gray' : 'blue'}>{r.state}</Badge>
                  {r.track && (
                    <div className="mt-1 text-xs text-slate-600" data-testid={`recording-track-${r.id}`}>
                      {r.track.role === 'original' ? 'Original audio' : 'Translated audio'}, {r.track.party === 'party' ? 'other party' : 'agent'}{r.track.lang ? ` (${r.track.lang})` : ''}
                    </div>
                  )}
                  {r.error && <div className="mt-1 max-w-xs text-xs text-red-600">{r.error}</div>}
                </td>
                <td className="pr-3">{seconds(r.durationSeconds)}</td>
                <td className="pr-3">{r.sizeBytes != null ? formatBytes(r.sizeBytes) : '-'}</td>
                <td className="pr-3 text-xs">{r.consent.required ? (r.consent.announced ? 'announced' : 'required, not announced') : 'not required'}</td>
                <td className="pr-3 text-xs">{r.retentionUntil ? formatTime(r.retentionUntil) : '-'}</td>
                <td className="pr-3 text-xs">
                  <StoredBadge recording={r} />
                </td>
                <td className="whitespace-nowrap text-right">
                  {showSession && (
                    <>
                      <button className="btn btn-secondary px-2 py-1" onClick={() => onOpen(r.sessionId)}>
                        Call
                      </button>{' '}
                    </>
                  )}
                  {r.state === 'completed' && (
                    <>
                      <button className="btn btn-secondary px-2 py-1" disabled={busyId === r.id} onClick={() => void play(r)}>
                        Play
                      </button>{' '}
                    </>
                  )}
                  {r.state !== 'recording' && r.state !== 'paused' && r.state !== 'deleted' && (
                    <button className="btn btn-danger px-2 py-1" disabled={busyId === r.id} onClick={() => void remove(r)}>
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {playing && (
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="recording-player">
          <p className="mb-2 text-xs text-slate-500">Start playing before {formatTime(playing.grant.expiresAt)}; the link then works for the length of the recording. Press Play again after that.</p>
          <audio controls preload="none" src={playing.grant.url} className="w-full">
            Your browser cannot play this recording.
          </audio>
        </div>
      )}
      {rows.some((r) => r.sha256) && <p className="mt-2 text-xs text-slate-500">Each completed recording has a SHA-256 checksum stored for integrity checks.</p>}
    </div>
  );
}

function RecordingsTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [rows, setRows] = useState<RecordingView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (after: string | null) => {
    setBusy(true);
    const p = new URLSearchParams({ limit: '25' });
    if (after) p.set('cursor', after);
    try {
      const r = await api<{ recordings: RecordingView[]; nextCursor: string | null }>('GET', `/recordings?${p}`);
      setRows((prev) => (after && prev ? [...prev, ...r.recordings] : r.recordings));
      setCursor(r.nextCursor);
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="space-y-5">
    <section className="card p-5" data-testid="calls-recordings">
      <h2 className="font-medium">Recordings</h2>
      <p className="mt-1 text-xs text-slate-500">Playing or deleting a recording asks for a fresh verification and is written to the audit log.</p>
      {error != null && rows === null ? (
        <Failed error={error} onRetry={() => void load(null)} />
      ) : rows === null ? (
        <Loading />
      ) : rows.length === 0 ? (
        <div className="mt-3">
          <Empty>No recordings yet. Set the recording policy in Settings, or start a recording during a live call.</Empty>
        </div>
      ) : (
        <>
          {error != null && <Failed error={error} onRetry={() => void load(cursor)} />}
          <RecordingTable rows={rows} showSession onOpen={onOpen} onChanged={() => void load(null)} />
          {cursor && (
            <button className="btn btn-secondary mt-3" disabled={busy} onClick={() => void load(cursor)}>
              {busy && <Spinner />}Load more
            </button>
          )}
        </>
      )}
    </section>
    <RecordingEncryptionCard onChanged={() => void load(null)} />
    </div>
  );
}

// ------------------------------------------------------------------ CDR

function CdrTable({ rows, onOpen }: { rows: CdrView[]; onOpen?: (id: string) => void }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-sm" data-testid="cdr-table">
        <thead className="text-left text-xs text-slate-500">
          <tr>
            <th className="py-1 pr-3">Start</th>
            <th className="pr-3">From</th>
            <th className="pr-3">To</th>
            <th className="pr-3">Disposition</th>
            <th className="pr-3">Duration</th>
            <th className="pr-3">Billed</th>
            <th className="pr-3">Channel</th>
            {onOpen && <th />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100">
              <td className="py-1.5 pr-3 text-xs">{formatTime(r.start)}</td>
              <td className="pr-3 font-mono text-xs">{r.src}</td>
              <td className="pr-3 font-mono text-xs">{r.dst}</td>
              <td className="pr-3">
                <Badge tone={r.disposition === 'ANSWERED' ? 'green' : r.disposition === 'BUSY' || r.disposition === 'NO ANSWER' ? 'amber' : 'gray'}>{r.disposition}</Badge>
              </td>
              <td className="pr-3">{seconds(r.durationSeconds)}</td>
              <td className="pr-3">{seconds(r.billSeconds)}</td>
              <td className="break-all pr-3 font-mono text-xs">{r.channel}</td>
              {onOpen && (
                <td className="text-right">
                  {r.sessionId && (
                    <button className="btn btn-secondary px-2 py-1" onClick={() => onOpen(r.sessionId!)}>
                      Call
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CdrTab({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState<CdrStatusView | null>(null);
  const [statusError, setStatusError] = useState<unknown>(null);
  const [rows, setRows] = useState<CdrView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [disposition, setDisposition] = useState('');
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState({ from: '', to: '', disposition: '', q: '' });

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api<CdrStatusView>('GET', '/cdr/status'));
      setStatusError(null);
    } catch (e) {
      setStatusError(e);
    }
  }, []);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const load = useCallback(
    async (after: string | null) => {
      setBusy(true);
      const p = new URLSearchParams({ limit: '50' });
      if (after) p.set('cursor', after);
      if (applied.from) p.set('from', new Date(applied.from).toISOString());
      if (applied.to) p.set('to', new Date(applied.to).toISOString());
      if (applied.disposition) p.set('disposition', applied.disposition);
      if (applied.q) p.set('q', applied.q);
      try {
        const r = await api<{ records: CdrView[]; nextCursor: string | null }>('GET', `/cdr?${p}`);
        setRows((prev) => (after && prev ? [...prev, ...r.records] : r.records));
        setCursor(r.nextCursor);
        setError(null);
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    },
    [applied],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="space-y-5" data-testid="calls-cdr">
      <section className="card p-5" data-testid="cdr-status">
        <h2 className="font-medium">CDR ingestion</h2>
        {statusError != null ? (
          <Failed error={statusError} onRetry={() => void loadStatus()} />
        ) : !status ? (
          <Loading />
        ) : (
          <>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {status.configured ? <Badge tone="green">configured</Badge> : <Badge tone="gray">not configured</Badge>}
              <span className="text-xs text-slate-500">{status.total} stored</span>
              {status.rejectedLines > 0 && <Badge tone="amber">{status.rejectedLines} rejected line(s)</Badge>}
            </div>
            {!status.configured && <p className="mt-2 text-sm text-slate-600">No CDR file is being read on this server. Call records appear after the installer has set up the CDR file and the API can read it.</p>}
            <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
              <dt className="text-slate-500">File</dt>
              <dd className="break-all font-mono text-xs">{status.file}</dd>
              <dt className="text-slate-500">Last ingest</dt>
              <dd>{status.lastIngestAt ? formatTime(status.lastIngestAt) : 'never'}</dd>
              <dt className="text-slate-500">Pending</dt>
              <dd>{status.pendingBytes != null ? formatBytes(status.pendingBytes) : '-'}</dd>
              {status.lastError && (
                <>
                  <dt className="text-slate-500">Last error</dt>
                  <dd className="text-rose-700">{status.lastError}</dd>
                </>
              )}
            </dl>
          </>
        )}
      </section>

      <section className="card p-5">
        <h2 className="font-medium">Records</h2>
        <form
          className="mt-3 grid grid-cols-1 gap-x-4 md:grid-cols-5 md:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied({ from, to, disposition, q: q.trim() });
          }}
        >
          <Field label="From">
            <input className="input" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <input className="input" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Disposition">
            <select className="input" value={disposition} onChange={(e) => setDisposition(e.target.value)}>
              <option value="">Any</option>
              {['ANSWERED', 'NO ANSWER', 'BUSY', 'FAILED', 'CONGESTION'].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Search number">
            <input className="input font-mono" value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
          <div className="mb-4">
            <SubmitButton busy={busy} className="btn btn-primary">
              Apply filters
            </SubmitButton>
          </div>
        </form>
        {error != null && rows === null ? (
          <Failed error={error} onRetry={() => void load(null)} />
        ) : rows === null ? (
          <Loading />
        ) : (
          <>
            {error != null && <Failed error={error} onRetry={() => void load(cursor)} />}
            {rows.length === 0 ? <Empty>No call detail records match.</Empty> : <CdrTable rows={rows} onOpen={onOpen} />}
            {cursor && (
              <button className="btn btn-secondary mt-3" disabled={busy} onClick={() => void load(cursor)}>
                {busy && <Spinner />}Load more
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ settings

function SettingsTab() {
  const withStepUp = useStepUp();
  const [active, setActive] = useState<ActiveCallsResponse | null>(null);
  const [policy, setPolicy] = useState<RecordingPolicyView | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const [a, p] = await Promise.all([api<ActiveCallsResponse>('GET', '/calls/active'), api<RecordingPolicyView>('GET', '/recordings/policy')]);
      setActive(a);
      setPolicy(p);
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!active || !policy) return error ? <Failed error={error} onRetry={() => void load()} /> : <Loading />;
  return (
    <div className="space-y-5" data-testid="calls-settings">
      <RuntimeBanner rt={active.runtime} />
      <KillSwitch rt={active.runtime} reload={load} withStepUp={withStepUp} />
      <RuntimeForm rt={active.runtime} reload={load} withStepUp={withStepUp} />
      <PolicyForm policy={policy} reload={load} withStepUp={withStepUp} />
      <SupervisionPolicy />
    </div>
  );
}

type StepUp = ReturnType<typeof useStepUp>;

function KillSwitch({ rt, reload, withStepUp }: { rt: RuntimeStatusView; reload: () => Promise<void>; withStepUp: StepUp }) {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setError(null);
    const blocking = !rt.outboundBlocked;
    if (blocking && !window.confirm('Block all outbound calls now? Calls to external numbers are refused immediately. Internal calls and calls already connected are not affected.')) return;
    setBusy(true);
    try {
      // Blocking is an emergency action and needs no re-verification; unblocking does.
      if (blocking) await api('POST', '/calls/outbound/block');
      else await withStepUp(() => api('POST', '/calls/outbound/unblock'));
      await reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-5" data-testid="kill-switch">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">Outbound kill switch</h2>
        {rt.outboundBlocked ? <Badge tone="red">outbound blocked</Badge> : <Badge tone="green">outbound allowed</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">Use this if you suspect toll fraud. Blocking takes effect immediately and needs no verification. Unblocking asks for a fresh verification.</p>
      <ErrorNote error={error} />
      <button className={`btn mt-3 ${rt.outboundBlocked ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={() => void toggle()}>
        {busy && <Spinner />}
        {rt.outboundBlocked ? 'Unblock outbound calls' : 'Block all outbound calls'}
      </button>
    </section>
  );
}

function RuntimeForm({ rt, reload, withStepUp }: { rt: RuntimeStatusView; reload: () => Promise<void>; withStepUp: StepUp }) {
  const [mode, setMode] = useState(rt.mode);
  const [cps, setCps] = useState(rt.cpsPerTrunk);
  const [max, setMax] = useState(rt.maxActiveCalls);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await withStepUp(() => api('PUT', '/calls/settings', { runtimeMode: mode, cpsPerTrunk: cps, maxActiveCalls: max }));
      setSaved(true);
      await reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card p-5" data-testid="runtime-settings">
      <h2 className="font-medium">Runtime mode and limits</h2>
      <ErrorNote error={error} />
      <form onSubmit={save} className="mt-3">
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field
            label="Runtime mode"
            hint="Controlled: calls are routed through the runtime so you can hold, transfer, record and monitor them. Direct: plain Asterisk dialing without panel control. A mode change takes effect when the SIP configuration is applied."
          >
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'controlled' | 'direct')}>
              <option value="controlled">Controlled</option>
              <option value="direct">Direct</option>
            </select>
          </Field>
          <Field label="New calls per second, per trunk" hint="1 to 100. Calls above this rate are refused.">
            <input className="input" type="number" min={1} max={100} value={cps} onChange={(e) => setCps(Number(e.target.value))} required />
          </Field>
          <Field label="Maximum active calls" hint="1 to 10000, across all trunks.">
            <input className="input" type="number" min={1} max={10000} value={max} onChange={(e) => setMax(Number(e.target.value))} required />
          </Field>
        </div>
        <div className="flex items-center gap-3">
          <SubmitButton busy={busy} className="btn btn-primary">
            Save runtime settings
          </SubmitButton>
          {saved && <span className="text-sm text-emerald-700">Saved.</span>}
        </div>
      </form>
    </section>
  );
}

function PolicyForm({ policy, reload, withStepUp }: { policy: RecordingPolicyView; reload: () => Promise<void>; withStepUp: StepUp }) {
  const [mode, setMode] = useState(policy.mode);
  const [announce, setAnnounce] = useState(policy.announce);
  const [days, setDays] = useState(policy.retentionDays);
  const [free, setFree] = useState(policy.minFreeGb);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [sweep, setSweep] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await withStepUp(() => api('PUT', '/recordings/policy', { mode, announce, retentionDays: days, minFreeGb: free }));
      setSaved(true);
      await reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function runRetention() {
    setError(null);
    setSweep(null);
    try {
      await api('POST', '/recordings/retention/run');
      setSweep('Retention check started. Expired recordings are removed.');
    } catch (err) {
      setError(err);
    }
  }

  return (
    <section className="card p-5" data-testid="recording-policy">
      <h2 className="font-medium">Recording policy</h2>
      <p className="mt-1 text-sm text-slate-600">Recording a call can require the consent of the people on it. Check the rules that apply to you before turning it on.</p>
      <ErrorNote error={error} />
      {!policy.promptAvailable && policy.announce && <p className="mb-3 text-sm text-amber-800">The recording announcement sound is missing on the server, so recording is refused while the announcement is required.</p>}
      <form onSubmit={save} className="mt-3">
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-3">
          <Field label="Recording mode" hint="Off: nothing is recorded. On demand: you start recordings from a live call. Always: every connected call is recorded.">
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value as RecordingPolicyView['mode'])}>
              <option value="off">Off</option>
              <option value="on_demand">On demand</option>
              <option value="always">Always</option>
            </select>
          </Field>
          <Field label="Keep recordings (days)" hint="1 to 3650. Older recordings are deleted automatically.">
            <input className="input" type="number" min={1} max={3650} value={days} onChange={(e) => setDays(Number(e.target.value))} required />
          </Field>
          <Field label="Minimum free disk (GB)" hint={policy.disk ? `1 to 1000. Free now: ${formatBytes(policy.disk.freeBytes)} of ${formatBytes(policy.disk.totalBytes)}.` : '1 to 1000. Recording stops below this.'}>
            <input className="input" type="number" min={1} max={1000} value={free} onChange={(e) => setFree(Number(e.target.value))} required />
          </Field>
        </div>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={announce} onChange={(e) => setAnnounce(e.target.checked)} />
          Play a recording announcement into the call (consent evidence)
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton busy={busy} className="btn btn-primary">
            Save recording policy
          </SubmitButton>
          <button type="button" className="btn btn-secondary" onClick={() => void runRetention()}>
            Run retention now
          </button>
          {saved && <span className="text-sm text-emerald-700">Saved.</span>}
          {sweep && <span className="text-sm text-slate-600">{sweep}</span>}
        </div>
      </form>
    </section>
  );
}

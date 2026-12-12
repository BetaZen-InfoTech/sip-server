import { useEffect, useRef, useState } from 'react';
import { api, type RtcIceGrant, type RtcStatusView, type SipOverview } from '../../api';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, describeError, formatBytes } from '../../ui';
import { useResource } from '../applications/hooks';
import { explainError, Softphone as Phone, type CallPhase, type MediaStats, type RegState } from './sip-client';

const DIGITS = /^\d{3,6}$/;
const PHASE_LABEL: Record<CallPhase, string> = {
  idle: 'No call',
  ringing_in: 'Incoming call',
  calling: 'Calling…',
  connecting: 'Connecting media…',
  active: 'In call',
  ending: 'Ending…',
};

export function Softphone() {
  const data = useResource(async () => {
    const [overview, status] = await Promise.all([api<SipOverview>('GET', '/sip/overview'), api<RtcStatusView>('GET', '/rtc/status')]);
    return { endpoints: overview.endpoints.filter((e) => e.webrtc === true && e.enabled), status };
  }, []);
  const [endpointId, setEndpointId] = useState('');
  const [password, setPassword] = useState('');
  const [forceRelay, setForceRelay] = useState(false);
  const [reg, setReg] = useState<{ state: RegState; detail?: string }>({ state: 'disconnected' });
  const [phase, setPhase] = useState<{ phase: CallPhase; peer?: string }>({ phase: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [number, setNumber] = useState('');
  const [numberTouched, setNumberTouched] = useState(false);
  const [muted, setMuted] = useState(false);
  const [stats, setStats] = useState<MediaStats | null>(null);
  const [connecting, setConnecting] = useState(false);
  const phone = useRef<Phone | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  // Never keep the password or the connection after leaving the page.
  useEffect(
    () => () => {
      void phone.current?.disconnect();
      phone.current = null;
    },
    [],
  );

  useEffect(() => {
    if (phase.phase !== 'active') {
      setStats(null);
      return;
    }
    const t = setInterval(() => void phone.current?.stats().then((s) => s && setStats(s)).catch(() => undefined), 2000);
    void phone.current?.stats().then((s) => s && setStats(s)).catch(() => undefined);
    return () => clearInterval(t);
  }, [phase.phase]);

  if (data.loading && !data.data) return <Loading />;
  if (data.error && !data.data) return <LoadFailed error={data.error} onRetry={() => void data.reload()} />;
  const d = data.data;
  if (!d) return <Loading />;

  if (!d.status.installed || !d.status.enabled) {
    return (
      <EmptyState testId="softphone-unavailable">
        The test softphone needs WebRTC to be installed and enabled on this server. Status: {d.status.installed ? 'installed but disabled (Status tab, Settings)' : 'not installed'}.
      </EmptyState>
    );
  }
  if (d.endpoints.length === 0) {
    return (
      <EmptyState testId="softphone-no-endpoint">
        No WebRTC endpoint exists yet. On the SIP page create an endpoint with "WebRTC (browser/app)" ticked, apply the configuration, then come back here.
      </EmptyState>
    );
  }

  const connected = reg.state === 'registered';
  const numberOk = DIGITS.test(number);

  async function connect() {
    setError(null);
    if (!endpointId || !password) {
      setError('Choose an endpoint and enter its password.');
      return;
    }
    setConnecting(true);
    try {
      const grant = await api<RtcIceGrant>('POST', '/rtc/ice-servers', { endpointId });
      if (!grant.wsTicket?.url) throw new Error('The server did not issue a WebSocket ticket, so the softphone cannot connect. Reload the page and try again; if it persists, check the WebSocket ticket mode on the Security page.');
      const p = new Phone({
        onRegistration: (state, detail) => {
          setReg({ state, detail });
          if (state === 'failed') {
            // A SIP refusal (wrong password, disabled endpoint) is not a ticket problem: the ticket hint is for dropped or refused upgrades only.
            const refused = detail?.startsWith('Registration refused');
            setError(refused ? `${detail} Check the endpoint password and that the endpoint is enabled.` : `${detail ?? 'The connection was refused or dropped.'} WebSocket tickets work once and last about a minute: press Reconnect to get a new one. A 401 or 403 on the upgrade means the ticket was missing, spent or expired.`);
          }
        },
        onPhase: (ph, peer) => {
          setPhase({ phase: ph, peer });
          if (ph === 'idle') setMuted(false);
        },
        onError: (m) => setError(m),
      });
      p.attachAudio(audio.current);
      phone.current = p;
      await p.connect({
        wssUrl: grant.wsTicket.url, // the ticket is fetched fresh for every connect (single use)
        domain: grant.sip.domain,
        username: grant.sip.username,
        password,
        iceServers: grant.iceServers,
        forceRelay: forceRelay || grant.iceTransportPolicy === 'relay',
      });
    } catch (e) {
      setError(e instanceof Error && !(e as { status?: number }).status ? explainError(e) : describeError(e));
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    await phone.current?.disconnect();
    phone.current = null;
    setReg({ state: 'disconnected' });
    setPhase({ phase: 'idle' });
    setPassword('');
  }

  async function dial(digits: string) {
    setError(null);
    try {
      await phone.current?.call(digits);
    } catch (e) {
      setError(explainError(e));
    }
  }

  const regTone = { disconnected: 'gray', connecting: 'amber', registered: 'green', failed: 'red' } as const;

  return (
    <div className="space-y-6" data-testid="rtc-softphone">
      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Browser test softphone</h2>
          <Badge tone={regTone[reg.state]}>{reg.state}</Badge>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Registers one of your WebRTC endpoints from this browser to test signalling, the relay and two-way audio. The password is used for this connection only: it is never stored and
          is cleared when you disconnect or leave the page.
        </p>
        <div className="mt-3">
          <ErrorNote error={error ? new Error(error) : null} />
          {reg.detail && reg.state === 'failed' && <ErrorNote error={new Error(reg.detail)} />}
        </div>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="WebRTC endpoint">
            <select className="input" value={endpointId} onChange={(e) => setEndpointId(e.target.value)} disabled={connected || connecting}>
              <option value="">Choose an endpoint…</option>
              {d.endpoints.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.extension} ({e.username})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Endpoint password" hint="The secret shown once when the endpoint was created. Rotate it on the SIP page if lost.">
            <input className="input font-mono" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} disabled={connected || connecting} />
          </Field>
        </div>
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={forceRelay} onChange={(e) => setForceRelay(e.target.checked)} disabled={connected || connecting} />
          Force TURN relay
        </label>
        {connected ? (
          <button className="btn btn-secondary" onClick={() => void disconnect()}>
            Disconnect
          </button>
        ) : (
          <button className="btn btn-primary" disabled={connecting} onClick={() => void connect()}>
            {connecting ? 'Connecting…' : reg.state === 'failed' ? 'Reconnect' : 'Connect & register'}
          </button>
        )}
      </section>

      {connected && (
        <section className="card p-5" data-testid="softphone-call">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Call</h3>
            <Badge tone={phase.phase === 'active' ? 'green' : phase.phase === 'idle' ? 'gray' : 'amber'}>
              {PHASE_LABEL[phase.phase]}
              {phase.peer ? ` · ${phase.peer}` : ''}
            </Badge>
          </div>
          {phase.phase === 'ringing_in' && (
            <div className="my-3 flex flex-wrap items-center gap-2 rounded-lg bg-sky-50 p-3 text-sm" role="alert" data-testid="softphone-incoming">
              <span className="flex-1">Incoming call from {phase.peer}</span>
              <button className="btn btn-primary" onClick={() => void phone.current?.answer()}>
                Answer
              </button>
              <button className="btn btn-danger" onClick={() => void phone.current?.decline()}>
                Decline
              </button>
            </div>
          )}
          {phase.phase === 'idle' && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <button className="btn btn-secondary" onClick={() => void dial('600')}>
                Call echo test (600)
              </button>
              <div>
                <label className="label" htmlFor="softphone-number">
                  Internal extension
                </label>
                <input
                  id="softphone-number"
                  className="input w-36 font-mono"
                  inputMode="numeric"
                  maxLength={6}
                  value={number}
                  onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))}
                  onBlur={() => setNumberTouched(true)}
                />
              </div>
              <button className="btn btn-primary" onClick={() => (numberOk ? void dial(number) : setNumberTouched(true))}>
                Call
              </button>
              {numberTouched && !numberOk && <span className="text-xs text-rose-700">Enter 3 to 6 digits. External numbers are not dialled from here.</span>}
            </div>
          )}
          {(phase.phase === 'active' || phase.phase === 'calling' || phase.phase === 'connecting') && (
            <div className="mt-3 flex gap-2">
              <button
                className="btn btn-secondary"
                onClick={() => {
                  phone.current?.setMuted(!muted);
                  setMuted(!muted);
                }}
                disabled={phase.phase !== 'active'}
              >
                {muted ? 'Unmute' : 'Mute'}
              </button>
              <button className="btn btn-danger" onClick={() => void phone.current?.hangup()}>
                Hang up
              </button>
            </div>
          )}
          {stats && (
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3" data-testid="softphone-stats">
              <S k="Path (local → remote)" v={`${stats.localCandidate} → ${stats.remoteCandidate}`} />
              <S k="Sent" v={formatBytes(stats.bytesSent)} />
              <S k="Received" v={formatBytes(stats.bytesReceived)} />
              <S k="Round trip" v={stats.rttMs === null ? '—' : `${stats.rttMs} ms`} />
              <S k="Packets lost" v={String(stats.packetsLost)} />
            </dl>
          )}
        </section>
      )}
      <audio ref={audio} autoPlay />
    </div>
  );
}

function S({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{k}</dt>
      <dd className="font-mono text-xs">{v}</dd>
    </div>
  );
}

import { useState } from 'react';
import { api } from '../../api';
import type { AiOverview, MediaSelfTestResult } from '../../api-voice';
import { Badge, formatTime } from '../../ui';
import { useAction } from '../applications/hooks';
import { VoiceError } from '../voice/common';

/** Checks the audio path between Asterisk and the AI media engine on this server. No provider and no real call is involved. */
export function MediaSelfTestCard({ overview, onChanged }: { overview: AiOverview; onChanged: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [result, setResult] = useState<MediaSelfTestResult | null>(null);
  const m = overview.media;
  const last = result ?? m.lastSelfTest;
  const tone = { stopped: 'gray', starting: 'amber', ready: 'green', degraded: 'red', unavailable: 'red' } as const;

  return (
    <section className="card p-5" data-testid="ai-media">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">Audio engine</h2>
        <Badge tone={tone[m.state]}>{m.state}</Badge>
        <span className="text-xs text-slate-500">
          {m.mode === 'worker' ? 'separate worker thread' : 'inline mode'}, ports {m.portRange[0]} to {m.portRange[1]} on this server only
        </span>
      </div>
      <p className="mt-2 text-sm text-slate-600">
        The engine exchanges audio with Asterisk over the loopback network. The self-test sends a tone through Asterisk and back, detects the byte order and measures the delay. It uses no provider and
        costs nothing.
      </p>
      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
        <dt className="text-slate-500">Active AI sessions</dt>
        <dd>{m.activeSessions}</dd>
        <dt className="text-slate-500">Worst event-loop delay</dt>
        <dd>{m.loopLagMaxMs != null ? `${m.loopLagMaxMs} ms` : 'not measured'}</dd>
        <dt className="text-slate-500">Last self-test</dt>
        <dd data-testid="selftest-last">
          {last ? (
            <>
              {last.ok ? <Badge tone="green">passed</Badge> : <Badge tone="red">failed</Badge>} {formatTime(last.at)}
              {last.ok && (
                <span className="ml-2 text-xs text-slate-600">
                  byte order {last.byteOrder}, delay {last.latencyMs ?? '?'} ms, tone ratio {last.toneRatio ?? '?'}
                </span>
              )}
              {last.error && <div className="mt-1 text-xs text-rose-700">{last.error}</div>}
            </>
          ) : (
            'never run'
          )}
        </dd>
      </dl>
      <VoiceError error={error} />
      <button
        className="btn btn-secondary mt-3"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setResult(await api<MediaSelfTestResult>('POST', '/ai/media/self-test'));
            await onChanged();
          })
        }
      >
        Run self-test
      </button>
      <p className="mt-2 text-xs text-slate-500">Needs Asterisk to be connected. At most once a minute.</p>
    </section>
  );
}

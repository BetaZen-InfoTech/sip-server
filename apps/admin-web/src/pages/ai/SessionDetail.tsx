import { useState } from 'react';
import { api, listOf } from '../../api';
import type { AiSessionView, TranscriptView as Transcript } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, VoiceError } from '../voice/common';
import { LatencyBars } from './LatencyBars';
import { TranscriptBody } from './TranscriptView';

const n = (v: number | null | undefined, unit = '') => (v == null ? '-' : `${v}${unit}`);

export function SessionDetail({ s, warnMs = 1500, onClose }: { s: AiSessionView; warnMs?: number; onClose: () => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [ts, setTs] = useState<Transcript[] | null>(null);
  const [removing, setRemoving] = useState<Transcript | null>(null);
  const m = s.metrics;
  const bars = ts?.flatMap((t) => t.segments.filter((x) => x.latencyMs != null).map((x) => ({ label: String(x.seq), ms: x.latencyMs! }))) ?? [];

  // Reading a transcript is sensitive: it needs a fresh verification and is audited.
  const showTranscript = () =>
    run(async () => {
      const list = await withStepUp(async () => {
        const heads = listOf<Transcript>(await api('GET', `/calls/${encodeURIComponent(s.callId)}/transcripts`), 'transcripts');
        return Promise.all(heads.map((h) => api<Transcript>('GET', `/ai/transcripts/${h.id}`)));
      });
      setTs(list);
    });

  return (
    <section className="card p-5" data-testid="session-detail">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="font-medium">
          {s.agentName} <span className="text-sm text-slate-500">v{s.version}</span>
        </h2>
        <Badge tone={s.state === 'failed' ? 'red' : s.state === 'active' ? 'green' : 'gray'}>{s.state.replace('_', ' ')}</Badge>
        <Badge tone="blue">{s.pipeline}</Badge>
        <button className="btn btn-secondary ml-auto px-2 py-1 text-xs" onClick={onClose}>
          Close
        </button>
      </div>
      {s.error && (
        <div role="alert" className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {s.error.code}: {s.error.message}
        </div>
      )}
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-slate-500">Turns</dt>
          <dd className="font-semibold">{m.turns}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Interruptions</dt>
          <dd className="font-semibold">{m.bargeIns}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Delay p50 / p95 / max</dt>
          <dd className="font-semibold">
            {n(m.latencyP50Ms)} / {n(m.latencyP95Ms)} / {n(m.latencyMaxMs)} ms
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Event-loop delay (max)</dt>
          <dd className="font-semibold">{n(m.loopLagMaxMs, ' ms')}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Audio packets lost</dt>
          <dd className="font-semibold">
            {m.rxLost} of {m.rxPackets + m.rxLost}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Audio underruns</dt>
          <dd className="font-semibold">{m.txUnderruns}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Languages</dt>
          <dd className="font-semibold">
            {s.languages.agent ?? '-'} / {s.languages.party ?? '-'}
            {s.languages.detectedConfidence != null && <span className="text-xs font-normal text-slate-500"> ({Math.round(s.languages.detectedConfidence * 100)}%)</span>}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Handover</dt>
          <dd className="font-semibold">{s.handover ? `${s.handover.targetKind}: ${s.handover.result}` : '-'}</dd>
        </div>
      </dl>
      <h3 className="mb-2 mt-5 text-sm font-medium">Usage</h3>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-slate-500">Audio in / out</dt>
          <dd>
            {Math.round(s.usage.audioInMs / 1000)} s / {Math.round(s.usage.audioOutMs / 1000)} s
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Tokens in / out</dt>
          <dd>
            {s.usage.inputTokens} / {s.usage.outputTokens}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Speech characters</dt>
          <dd>{s.usage.ttsChars}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Translated characters</dt>
          <dd>{s.usage.translateChars}</dd>
        </div>
      </dl>
      {m.directions && m.directions.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-sm font-medium">Translation directions</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Direction</th>
                  <th className="pr-3">Utterances</th>
                  <th className="pr-3">Dropped</th>
                  <th>Delay p50 / p95</th>
                </tr>
              </thead>
              <tbody>
                {m.directions.map((d) => (
                  <tr key={d.dir} className="border-t border-slate-100">
                    <td className="py-1.5 pr-3">{d.dir === 'party_to_agent' ? 'Other party to you' : 'You to the other party'}</td>
                    <td className="pr-3">{d.utterances}</td>
                    <td className="pr-3">{d.dropped}</td>
                    <td>
                      {n(d.latencyP50Ms)} / {n(d.latencyP95Ms)} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h3 className="mb-2 mt-5 text-sm font-medium">Delay per turn</h3>
      <LatencyBars
        title={ts ? 'Reply delay of each spoken turn, by transcript segment number' : 'Delay summary: p50, p95, max (load the transcript for each turn)'}
        warnMs={warnMs}
        values={
          bars.length
            ? bars
            : [
                ...(m.latencyP50Ms != null ? [{ label: 'p50', ms: m.latencyP50Ms }] : []),
                ...(m.latencyP95Ms != null ? [{ label: 'p95', ms: m.latencyP95Ms }] : []),
                ...(m.latencyMaxMs != null ? [{ label: 'max', ms: m.latencyMaxMs }] : []),
              ]
        }
      />
      <h3 className="mb-2 mt-5 text-sm font-medium">Transcript</h3>
      <VoiceError error={error} />
      {ts === null ? (
        <div>
          <p className="mb-2 text-sm text-slate-600">Transcripts contain what people said. Opening one needs a fresh verification and is recorded in the audit log.</p>
          <button className="btn btn-secondary" disabled={busy} onClick={() => void showTranscript()}>
            Show transcript
          </button>
        </div>
      ) : ts.length === 0 ? (
        <EmptyState>No transcript exists for this call.</EmptyState>
      ) : (
        <div className="space-y-4">
          {ts.map((t) => (
            <TranscriptBody key={t.id} t={t} busy={busy} onDelete={() => setRemoving(t)} />
          ))}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title="Delete this transcript?"
          confirmLabel="Delete transcript"
          danger
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const t = removing;
            setRemoving(null);
            void run(async () => {
              await withStepUp(() => api('DELETE', `/ai/transcripts/${t.id}`));
              setTs((list) => (list ?? []).filter((x) => x.id !== t.id));
            });
          }}
        >
          The transcript, its segments and summary are removed permanently. This is recorded in the audit log.
        </ConfirmDialog>
      )}
    </section>
  );
}

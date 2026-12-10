import type { TranscriptView as Transcript } from '../../api-voice';
import { Badge, EmptyState, formatTime } from '../../ui';

const WHO: Record<string, string> = { caller: 'Caller', agent: 'Agent (person)', ai: 'AI', mixed: 'Speaker' };

/** A transcript with its AI-generated markers. Text is machine output and may contain errors. */
export function TranscriptBody({ t, onDelete, busy }: { t: Transcript; onDelete?: () => void; busy?: boolean }) {
  return (
    <section className="rounded-lg border border-slate-200 p-4" data-testid="transcript">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Badge tone="blue">AI-generated</Badge>
        <span className="text-sm font-medium">{t.source === 'ai_agent' ? 'AI agent call' : t.source === 'translation' ? 'Translated call' : 'Recording transcript'}</span>
        <Badge tone={t.state === 'complete' ? 'green' : t.state === 'live' ? 'amber' : 'red'}>{t.state}</Badge>
        <span className="text-xs text-slate-500">
          {t.languages.join(', ')}
          {t.providerName ? ` · ${t.providerName}` : ''}
          {t.model ? ` · ${t.model}` : ''}
        </span>
        {onDelete && (
          <button className="btn btn-secondary ml-auto px-2 py-1 text-xs" disabled={busy} onClick={onDelete}>
            Delete transcript
          </button>
        )}
      </div>
      <p className="mb-3 text-xs text-slate-500">
        Created {formatTime(t.createdAt)}
        {t.retentionUntil ? `, deleted automatically after ${formatTime(t.retentionUntil)}` : ''}. Speech to text and translations are machine output and may contain errors.
      </p>
      {t.summary && (
        <div className="mb-4 rounded-lg bg-sky-50 p-3 text-sm" data-testid="transcript-summary">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Badge tone="blue">AI-generated summary</Badge>
            <span className="text-xs text-slate-600">{t.summary.label}</span>
          </div>
          <div className="whitespace-pre-wrap">{t.summary.text}</div>
          <div className="mt-1 text-xs text-slate-500">
            {t.summary.providerName} · {t.summary.model} · {t.summary.language}
          </div>
        </div>
      )}
      {t.segments.length === 0 ? (
        <EmptyState>No speech was captured.</EmptyState>
      ) : (
        <ol className="space-y-2 text-sm">
          {t.segments.map((s) => (
            <li key={s.seq} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
              <div className="text-xs text-slate-500">
                <div className="font-medium text-slate-700">{WHO[s.speaker] ?? s.speaker}</div>
                {(s.startMs / 1000).toFixed(1)} s
              </div>
              <div className="min-w-0 break-words">
                {s.text}
                {s.interrupted && <span className="ml-1 text-xs text-amber-700">(interrupted)</span>}
                {s.translation && (
                  <div className="text-slate-600">
                    <Badge tone="blue">AI translation {s.translation.lang}</Badge> {s.translation.text}
                  </div>
                )}
                <div className="text-xs text-slate-400">
                  {s.lang ?? ''}
                  {s.confidence != null ? ` · confidence ${Math.round(s.confidence * 100)}%` : ''}
                  {s.latencyMs != null ? ` · ${s.latencyMs} ms` : ''}
                  {s.aiGenerated ? ' · AI-generated' : ''}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

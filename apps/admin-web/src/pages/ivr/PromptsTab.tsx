import { useMemo, useRef, useState } from 'react';
import { api, listOf } from '../../api';
import { uploadAudio, type AiProviderView, type IvrGraph, type PromptView } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Loading, LoadFailed } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { Blocked, StatusChip, useList, VoiceError } from '../voice/common';
import { allPromptKeys } from './graph';

/** Key by language matrix of prompts: upload a WAV or generate speech from the text. */
export function PromptsTab({ flowId, graph }: { flowId: string; graph: IvrGraph }) {
  const withStepUp = useStepUp();
  const prompts = useResource(async () => listOf<PromptView>(await api('GET', `/voice-prompts?ownerKind=ivr_flow&ownerId=${encodeURIComponent(flowId)}`), 'prompts'), [flowId]);
  const providers = useList<AiProviderView>('/ai/providers', ['providers']);
  const { busy, error, run } = useAction();
  const [ttsId, setTtsId] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  const keys = useMemo(() => {
    const set = new Set(allPromptKeys(graph));
    for (const p of prompts.data ?? []) set.add(p.key);
    return [...set].sort();
  }, [graph, prompts.data]);
  const byCell = useMemo(() => new Map((prompts.data ?? []).map((p) => [`${p.key}|${p.lang}`, p])), [prompts.data]);
  const ttsProviders = (providers.data ?? []).filter((p) => p.enabled && p.capabilities.includes('tts'));
  const ttsReady = ttsProviders.filter((p) => p.keySet);
  const provider = ttsProviders.find((p) => p.id === ttsId) ?? ttsReady[0] ?? ttsProviders[0];

  async function ensure(key: string, lang: string, text?: string): Promise<PromptView> {
    const existing = byCell.get(`${key}|${lang}`);
    if (existing) return existing;
    return api<PromptView>('POST', '/voice-prompts', { ownerKind: 'ivr_flow', ownerId: flowId, key, lang, ...(text ? { text } : {}) });
  }

  function play(p: PromptView) {
    audio.current?.pause();
    const a = new Audio(`/admin/v1/voice-prompts/${encodeURIComponent(p.id)}/audio?v=${p.sha256?.slice(0, 12) ?? ''}`);
    audio.current = a;
    setPlaying(p.id);
    a.onended = () => setPlaying(null);
    a.onerror = () => setPlaying(null);
    void a.play().catch(() => setPlaying(null));
  }

  if (prompts.loading && !prompts.data) return <Loading />;
  if (prompts.error && !prompts.data) return <LoadFailed error={prompts.error} onRetry={() => void prompts.reload()} />;

  return (
    <div data-testid="ivr-prompts">
      <p className="mb-3 text-sm text-slate-600">
        Every message the flow plays is a prompt: one audio file per language. Upload a WAV file (PCM, at most 120 seconds and 6 MB; it is converted to 16 kHz) or generate speech from the text with an AI voice
        provider. A language without audio plays the default language ({graph.defaultLanguage}) instead.
      </p>
      <VoiceError error={error} />
      {ttsReady.length === 0 && (
        <Blocked testId="tts-blocked">
          Generating speech needs an AI provider with a working key and the speech (TTS) function. Add one on the AI providers page. Uploading WAV files works without any key.
        </Blocked>
      )}
      {ttsProviders.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label className="text-sm font-medium" htmlFor="tts-provider">
            Speech provider
          </label>
          <select id="tts-provider" className="input max-w-xs" value={provider?.id ?? ''} onChange={(e) => setTtsId(e.target.value)}>
            {ttsProviders.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {provider && <StatusChip status={provider.status} />}
        </div>
      )}
      {keys.length === 0 ? (
        <EmptyState>No node uses a prompt yet. Give a node a prompt key on the Design tab and it appears here.</EmptyState>
      ) : (
        <div className="space-y-4">
          {keys.map((key) => (
            <section key={key} className="rounded-lg border border-slate-200 p-3" data-testid={`prompt-${key}`}>
              <h3 className="mb-2 font-mono text-sm font-medium">{key}</h3>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {graph.languages.map((lang) => (
                  <PromptCell
                    key={lang}
                    k={key}
                    lang={lang}
                    row={byCell.get(`${key}|${lang}`)}
                    busy={busy}
                    playing={playing}
                    canTts={!!provider && provider.keySet}
                    onPlay={play}
                    onSaveText={(text) =>
                      run(async () => {
                        const row = byCell.get(`${key}|${lang}`);
                        if (row) await api('PATCH', `/voice-prompts/${row.id}`, { text });
                        else await ensure(key, lang, text);
                        await prompts.reload(true);
                      })
                    }
                    onUpload={(file) =>
                      run(async () => {
                        const row = await ensure(key, lang);
                        await uploadAudio(`/voice-prompts/${row.id}/audio`, file);
                        await prompts.reload(true);
                      })
                    }
                    onSynthesize={(text) =>
                      run(async () => {
                        let row = byCell.get(`${key}|${lang}`);
                        if (!row) row = await ensure(key, lang, text);
                        else if (row.text !== text) await api('PATCH', `/voice-prompts/${row.id}`, { text });
                        await withStepUp(() => api('POST', `/voice-prompts/${row.id}/synthesize`, { providerId: provider!.id }));
                        await prompts.reload(true);
                      })
                    }
                    onDelete={(row) => {
                      if (window.confirm(`Delete the ${lang} prompt "${key}"? Published versions keep their audio.`))
                        void run(async () => {
                          await api('DELETE', `/voice-prompts/${row.id}`);
                          await prompts.reload(true);
                        });
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function PromptCell({
  k,
  lang,
  row,
  busy,
  playing,
  canTts,
  onPlay,
  onSaveText,
  onUpload,
  onSynthesize,
  onDelete,
}: {
  k: string;
  lang: string;
  row: PromptView | undefined;
  busy: boolean;
  playing: string | null;
  canTts: boolean;
  onPlay: (p: PromptView) => void;
  onSaveText: (t: string) => Promise<unknown>;
  onUpload: (f: File) => Promise<unknown>;
  onSynthesize: (t: string) => Promise<unknown>;
  onDelete: (p: PromptView) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const shown = text ?? row?.text ?? '';
  const dirty = text !== null && text !== (row?.text ?? '');
  return (
    <div className="rounded-lg bg-slate-50 p-3" data-testid={`prompt-cell-${k}-${lang}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-medium">{lang}</span>
        {row?.hasAudio ? (
          <Badge tone="green">
            audio{row.source ? ` (${row.source === 'tts' ? 'generated' : 'uploaded'})` : ''}
            {row.durationMs != null ? `, ${(row.durationMs / 1000).toFixed(1)} s` : ''}
          </Badge>
        ) : (
          <Badge tone="amber">no audio</Badge>
        )}
      </div>
      <label className="sr-only" htmlFor={`pt-${k}-${lang}`}>
        Text of {k} in {lang}
      </label>
      <textarea id={`pt-${k}-${lang}`} className="input" rows={2} maxLength={1000} placeholder="Text (used for speech generation and as a script)" value={shown} onChange={(e) => setText(e.target.value)} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy || !dirty} onClick={() => void onSaveText(shown).then(() => setText(null))}>
          Save text
        </button>
        <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={() => file.current?.click()}>
          Upload WAV
        </button>
        <input
          ref={file}
          type="file"
          accept="audio/wav,audio/x-wav,.wav"
          className="hidden"
          aria-label={`WAV file for ${k} ${lang}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void onUpload(f);
          }}
        />
        <button
          className="btn btn-secondary px-2 py-1 text-xs"
          disabled={busy || !canTts || !shown.trim()}
          title={canTts ? '' : 'BLOCKED: no speech provider with a key'}
          onClick={() => void onSynthesize(shown.trim()).then(() => setText(null))}
        >
          Generate speech
        </button>
        {row?.hasAudio && (
          <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onPlay(row)}>
            {playing === row.id ? 'Playing…' : 'Play'}
          </button>
        )}
        {row && (
          <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={() => onDelete(row)}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

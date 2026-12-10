import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { AiProviderView, AiSettings } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { SubmitButton } from '../../ui';
import { useAction } from '../applications/hooks';
import { VoiceError } from '../voice/common';
import { Check, Num, Pick, Text } from './form';

export function SettingsCard({ settings, providers, onSaved }: { settings: AiSettings; providers: AiProviderView[]; onSaved: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [s, setS] = useState<AiSettings>(settings);
  const [saved, setSaved] = useState(false);
  useEffect(() => setS(settings), [settings]);
  const set = (fn: (x: AiSettings) => AiSettings) => {
    setSaved(false);
    setS(fn(s));
  };
  const sttProviders = providers.filter((p) => p.capabilities.includes('stt'));
  const llmProviders = providers.filter((p) => p.capabilities.includes('llm'));

  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await withStepUp(() => api('PUT', '/ai/settings', s));
      setSaved(true);
      await onSaved();
    });
  }

  return (
    <section className="card p-5" data-testid="ai-settings">
      <h2 className="font-medium">Limits, audio ports and transcription</h2>
      <p className="mt-1 text-sm text-slate-600">Saving needs a fresh verification when it enables AI, raises a limit or changes transcription.</p>
      <form onSubmit={submit} className="mt-4">
        <VoiceError error={error} />
        <Check label="AI calling enabled" checked={s.enabled} onChange={(v) => set((x) => ({ ...x, enabled: v }))} hint="Master switch. When off, agents and translation refuse to start and IVR transfers to agents use their failure path." />
        <h3 className="mb-2 text-sm font-medium">Concurrency</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
          <Num label="AI sessions at once" value={s.limits.maxConcurrentSessions} min={1} max={100} onChange={(v) => set((x) => ({ ...x, limits: { ...x.limits, maxConcurrentSessions: v ?? 1 } }))} />
          <Num label="Translations at once" value={s.limits.maxConcurrentTranslations} min={1} max={100} onChange={(v) => set((x) => ({ ...x, limits: { ...x.limits, maxConcurrentTranslations: v ?? 1 } }))} />
          <Num label="Warn when a reply takes longer than (ms)" value={s.limits.latencyWarnMs} min={200} max={10000} onChange={(v) => set((x) => ({ ...x, limits: { ...x.limits, latencyWarnMs: v ?? 1500 } }))} />
        </div>
        <h3 className="mb-2 text-sm font-medium">Audio engine</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-4">
          <Num label="First port" value={s.media.portMin} min={1024} max={65000} onChange={(v) => set((x) => ({ ...x, media: { ...x.media, portMin: v ?? 40000 } }))} hint="Loopback only, no firewall rule needed." />
          <Num label="Last port" value={s.media.portMax} min={1024} max={65535} onChange={(v) => set((x) => ({ ...x, media: { ...x.media, portMax: v ?? 40999 } }))} />
          <Pick
            label="Byte order"
            value={s.media.byteOrder}
            onChange={(v) => set((x) => ({ ...x, media: { ...x.media, byteOrder: v as AiSettings['media']['byteOrder'] } }))}
            options={[
              { value: 'be', label: 'Network (big endian)' },
              { value: 'le', label: 'Little endian' },
              { value: 'auto', label: 'Use the self-test result' },
            ]}
          />
          <Num label="Send ahead (ms)" value={s.media.leadMs} min={20} max={200} onChange={(v) => set((x) => ({ ...x, media: { ...x.media, leadMs: v ?? 60 } }))} />
        </div>
        <h3 className="mb-2 text-sm font-medium">Call transcription</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
          <Pick
            label="Transcribe recordings"
            value={s.transcription.mode}
            onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, mode: v as AiSettings['transcription']['mode'] } }))}
            options={[
              { value: 'off', label: 'Off' },
              { value: 'on_demand', label: 'Only when I ask' },
              { value: 'auto', label: 'Every recording' },
            ]}
            hint="Only recordings with the required consent announcement are sent."
          />
          <Pick
            label="Transcription provider"
            value={s.transcription.providerId ?? ''}
            onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, providerId: v || null } }))}
            options={[{ value: '', label: 'Not chosen' }, ...sttProviders.map((p) => ({ value: p.id, label: p.name }))]}
          />
          <Text label="Model (optional)" value={s.transcription.model ?? ''} mono onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, model: v || null } }))} hint="Leave empty for the provider default." />
          <Check label="Write AI summaries" checked={s.transcription.summaries} onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, summaries: v } }))} hint="Summaries are labelled AI-generated and may contain errors." />
          <Pick
            label="Summary provider"
            value={s.transcription.summaryProviderId ?? ''}
            onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, summaryProviderId: v || null } }))}
            options={[{ value: '', label: 'Not chosen' }, ...llmProviders.map((p) => ({ value: p.id, label: p.name }))]}
          />
          <Num label="Keep transcripts (days)" value={s.transcription.retentionDays} min={1} max={3650} onChange={(v) => set((x) => ({ ...x, transcription: { ...x.transcription, retentionDays: v ?? 90 } }))} hint="Never longer than the recording retention." />
        </div>
        {saved && <div className="mb-3 text-sm text-emerald-700">Saved.</div>}
        <SubmitButton busy={busy} className="btn btn-primary">
          Save settings
        </SubmitButton>
      </form>
    </section>
  );
}

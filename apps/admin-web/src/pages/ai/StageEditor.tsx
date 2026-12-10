import type { AiCapability, AiProviderView, ProviderKindInfo, StageRef } from '../../api-voice';
import { Field } from '../../ui';

export interface AiLookupData {
  providers: AiProviderView[];
  kinds: ProviderKindInfo[];
}

function optionsFor(providers: AiProviderView[], cap: AiCapability) {
  return providers
    .filter((p) => p.capabilities.includes(cap))
    .map((p) => ({ value: p.id, label: `${p.name}${p.keySet ? '' : ' (BLOCKED: no key)'}${p.enabled ? '' : ' (disabled)'}` }));
}

/** One pipeline stage: provider, model and an optional fallback provider. */
export function StageEditor({
  title,
  cap,
  value,
  onChange,
  data,
  voice,
  onVoice,
  noFallback,
}: {
  title: string;
  cap: AiCapability;
  value: StageRef & { voice?: string };
  onChange: (v: StageRef) => void;
  data: AiLookupData;
  voice?: boolean;
  onVoice?: (v: string) => void;
  noFallback?: boolean;
}) {
  const opts = optionsFor(data.providers, cap);
  const provider = data.providers.find((p) => p.id === value.providerId);
  const suggestions = data.kinds.find((k) => k.kind === provider?.kind)?.models[cap] ?? [];
  const voices = data.kinds.find((k) => k.kind === provider?.kind)?.voices ?? [];
  const listId = `m-${title.replace(/\W/g, '')}`;
  return (
    <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {opts.length === 0 && <div className="mb-2 text-sm text-amber-800">No provider with the "{cap}" function exists yet. Add one on the AI providers page.</div>}
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
        <Field label={`${title} provider`}>
          <select className="input" value={value.providerId} onChange={(e) => onChange({ ...value, providerId: e.target.value })}>
            <option value="">Choose…</option>
            {opts.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`${title} model`} hint="Empty uses the provider's default.">
          <input className="input font-mono" list={listId} value={value.model ?? ''} maxLength={80} onChange={(e) => onChange({ ...value, model: e.target.value.trim() || undefined })} />
          <datalist id={listId}>
            {suggestions.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </Field>
        {voice && (
          <Field label={`${title} voice`}>
            <input className="input font-mono" list={`${listId}-v`} value={value.voice ?? ''} maxLength={80} onChange={(e) => onVoice?.(e.target.value.trim())} required />
            <datalist id={`${listId}-v`}>
              {voices.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </Field>
        )}
      </div>
      {!noFallback && (
        <Field label={`${title} fallback provider`} hint="Used when the main provider fails or is rate limited.">
          <select
            className="input"
            value={value.fallback?.providerId ?? ''}
            onChange={(e) => onChange({ ...value, fallback: e.target.value ? { providerId: e.target.value, model: value.fallback?.model } : null })}
          >
            <option value="">No fallback</option>
            {opts
              .filter((o) => o.value !== value.providerId)
              .map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
          </select>
        </Field>
      )}
    </fieldset>
  );
}

export { optionsFor };

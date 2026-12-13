import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { AiCapability, AiProviderView, ProviderKind, ProviderKindInfo, ProviderRates } from '../../api-voice';
import { Field, SubmitButton } from '../../ui';
import { useAction, useAppNames } from '../applications/hooks';
import { Modal, VoiceError } from '../voice/common';
import { Check, toggleIn } from './form';

const CAP_LABEL: Record<AiCapability, string> = { realtime: 'Realtime voice model', stt: 'Speech to text model', tts: 'Text to speech model', llm: 'Language model', translate: 'Translation model' };
const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const RATE_FIELDS: { key: keyof Omit<ProviderRates, 'currency'>; label: string }[] = [
  { key: 'audioInPerMinute', label: 'Audio in, per minute' },
  { key: 'audioOutPerMinute', label: 'Audio out, per minute' },
  { key: 'inputTokensPerMillion', label: 'Input tokens, per million' },
  { key: 'outputTokensPerMillion', label: 'Output tokens, per million' },
  { key: 'ttsPerMillionChars', label: 'Speech characters, per million' },
  { key: 'sttPerMinute', label: 'Transcription, per minute' },
  { key: 'translatePerMillionChars', label: 'Translated characters, per million' },
];

export function ProviderForm({ kinds, existing, onClose, onSaved }: { kinds: ProviderKindInfo[]; existing: AiProviderView | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const apps = useAppNames();
  const [name, setName] = useState(existing?.name ?? '');
  const [kind, setKind] = useState<ProviderKind>(existing?.kind ?? kinds[0]?.kind ?? 'openai');
  const info = kinds.find((k) => k.kind === kind);
  const [models, setModels] = useState<Partial<Record<AiCapability, string>>>(existing?.models ?? {});
  const [voice, setVoice] = useState(existing?.defaultVoice ?? '');
  const [host, setHost] = useState(existing?.endpointHost ?? '');
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [rates, setRates] = useState<ProviderRates>(existing?.rates ?? { currency: 'USD' });
  const [allowed, setAllowed] = useState<string[]>(existing?.allowedAppIds ?? []);
  const badModel = Object.values(models).some((m) => m && !MODEL_RE.test(m));

  function changeKind(k: ProviderKind) {
    setKind(k);
    setModels({});
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const cleanModels = Object.fromEntries(Object.entries(models).filter(([, v]) => v)) as Partial<Record<AiCapability, string>>;
      const cleanRates: ProviderRates | undefined = Object.entries(rates).some(([k, v]) => k !== 'currency' && v) ? { ...rates, currency: rates.currency.toUpperCase() } : undefined;
      const body = { name: name.trim(), models: cleanModels, defaultVoice: voice.trim() || undefined, ...(info?.endpointHostExample ? { endpointHost: host.trim().toLowerCase() } : {}), rates: cleanRates, allowedAppIds: allowed };
      if (existing) await api('PATCH', `/ai/providers/${existing.id}`, { ...body, enabled });
      else await api('POST', '/ai/providers', { ...body, kind });
      await onSaved();
    });
  }

  return (
    <Modal title={existing ? `Edit ${existing.name}` : 'Add an AI provider'} onClose={onClose} wide>
      <form onSubmit={submit}>
        <VoiceError error={error} />
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Field label="Name" hint="Shown in lists. Example: OpenAI main">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={60} required />
          </Field>
          <Field label="Provider" hint={existing ? 'The kind cannot be changed.' : undefined}>
            <select className="input" value={kind} onChange={(e) => changeKind(e.target.value as ProviderKind)} disabled={!!existing}>
              {kinds.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {info && (
          <div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
            <div>
              Functions: <strong>{info.capabilities.join(', ')}</strong>. Verified against the provider documentation on {info.verifiedAt}.
            </div>
            <div className="mt-1">{info.keyHelp}</div>
            {info.notes && <div className="mt-1 text-xs" data-testid="provider-kind-notes">{info.notes}</div>}
            <div className="mt-1 text-xs">
              Get a key in the provider console:{' '}
              <span className="font-mono">{info.consoleUrl}</span>. Documentation: <span className="font-mono">{info.docsUrl}</span>
            </div>
          </div>
        )}
        {info?.endpointHostExample && (
          <Field label="Resource host" hint={`Only the host name, for example ${info.endpointHostExample}. Other hosts are refused.`}>
            <input className="input font-mono" value={host} onChange={(e) => setHost(e.target.value)} maxLength={120} required data-testid="provider-endpoint-host" />
          </Field>
        )}
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          {(info?.capabilities ?? []).map((c) => (
            <Field key={c} label={CAP_LABEL[c]} hint={models[c] && !MODEL_RE.test(models[c]!) ? <span className="text-rose-700">Letters, digits and . _ : - only.</span> : 'Pick a suggestion or type a model name.'}>
              <input className="input font-mono" list={`models-${c}`} value={models[c] ?? ''} onChange={(e) => setModels({ ...models, [c]: e.target.value.trim() })} maxLength={80} />
              <datalist id={`models-${c}`}>
                {(info?.models[c] ?? []).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
          ))}
          {(info?.voices.length ?? 0) > 0 && (
            <Field label="Default voice">
              <input className="input font-mono" list="voices" value={voice} onChange={(e) => setVoice(e.target.value)} maxLength={80} />
              <datalist id="voices">
                {info!.voices.map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
            </Field>
          )}
        </div>
        {existing && <Check label="Enabled" checked={enabled} onChange={setEnabled} hint="A disabled provider is never used, even by published agents (they then fail over or hand over)." />}

        <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Rates (optional, owner-entered)</legend>
          <p className="mb-2 text-xs text-slate-500">Used only to show cost estimates labelled "estimate from owner-entered rates". No provider prices are built in. Decimal numbers.</p>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
            <Field label="Currency">
              <input className="input font-mono" value={rates.currency} maxLength={3} onChange={(e) => setRates({ ...rates, currency: e.target.value.toUpperCase() })} />
            </Field>
            {RATE_FIELDS.map((f) => (
              <Field key={f.key} label={f.label}>
                <input className="input font-mono" inputMode="decimal" value={rates[f.key] ?? ''} onChange={(e) => setRates({ ...rates, [f.key]: e.target.value.trim() || undefined })} />
              </Field>
            ))}
          </div>
        </fieldset>

        <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Applications that may use this provider</legend>
          <p className="mb-2 text-xs text-slate-500">The owner can always use it. An application also needs this provider in its own AI policy. Leave all unchecked to keep it owner-only.</p>
          {Object.keys(apps).length === 0 ? (
            <div className="text-sm text-slate-500">No applications exist.</div>
          ) : (
            Object.entries(apps).map(([id, n]) => <Check key={id} label={n} checked={allowed.includes(id)} onChange={() => setAllowed(toggleIn(allowed, id))} />)
          )}
        </fieldset>
        <SubmitButton busy={busy}>{existing ? 'Save changes' : 'Add provider'}</SubmitButton>
        {badModel && <div className="mt-2 text-xs text-rose-700">A model name is not valid.</div>}
        {!existing && <p className="mt-3 text-xs text-slate-500">After adding, enter the API key. The provider stays BLOCKED until a key is set.</p>}
      </form>
    </Modal>
  );
}

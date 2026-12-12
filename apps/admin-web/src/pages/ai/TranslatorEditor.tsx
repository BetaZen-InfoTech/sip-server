import type { TranslatorConfig } from '../../api-voice';
import { TemplatePicker } from './TemplatePicker';
import { Field } from '../../ui';
import { LANG_RE } from '../voice/common';
import { Check, LangTexts, Num, Pick, Text } from './form';
import { StageEditor, type AiLookupData } from './StageEditor';

export function TranslatorEditor({ config, onChange, data }: { config: TranslatorConfig; onChange: (c: TranslatorConfig) => void; data: AiLookupData }) {
  const c = config;
  const set = (patch: Partial<TranslatorConfig>) => onChange({ ...c, ...patch });
  const party = c.partyLanguage;
  const langs = [...new Set([c.agentLanguage, ...(party.mode === 'fixed' ? [party.lang] : [...party.candidates, party.default])].filter((l) => LANG_RE.test(l)))];
  const llmTranslate = data.providers.find((p) => p.id === c.translate.providerId)?.kind !== 'google_translate';

  return (
    <div data-testid="translator-editor">
      <section className="mb-6">
        <h3 className="mb-2 font-medium">Languages</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
          <Text label="Your side speaks (agent language)" mono value={c.agentLanguage} onChange={(v) => set({ agentLanguage: v.trim() })} max={8} hint="The person who answers, for example en" />
          <Pick
            label="The other party's language"
            value={party.mode}
            onChange={(v) => set({ partyLanguage: v === 'fixed' ? { mode: 'fixed', lang: party.mode === 'fixed' ? party.lang : 'hi' } : { mode: 'auto', candidates: ['hi', 'bn'], default: 'hi', minConfidence: 0.6 } })}
            options={[
              { value: 'fixed', label: 'Always the same language' },
              { value: 'auto', label: 'Detect from a list' },
            ]}
          />
          {party.mode === 'fixed' ? (
            <Text label="Other party language" mono value={party.lang} onChange={(v) => set({ partyLanguage: { mode: 'fixed', lang: v.trim() } })} max={8} />
          ) : (
            <Text label="Default if unsure" mono value={party.default} onChange={(v) => set({ partyLanguage: { ...party, default: v.trim() } })} max={8} />
          )}
        </div>
        {party.mode === 'auto' && (
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
            <Text
              label="Languages to detect (comma separated)"
              mono
              value={party.candidates.join(', ')}
              onChange={(v) => set({ partyLanguage: { ...party, candidates: v.split(',').map((s) => s.trim()).filter(Boolean) } })}
              hint="1 to 10 codes. The language is locked after the first confident detection."
            />
            <Num label="Confidence needed (0 to 1)" value={party.minConfidence} min={0} max={1} step={0.05} onChange={(v) => set({ partyLanguage: { ...party, minConfidence: v ?? 0.6 } })} />
          </div>
        )}
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Pipeline</h3>
        <p className="mb-2 text-sm text-slate-600">Each direction works as: speech to text, translation, then text to speech. The two directions are kept apart so the translated voice is never heard by the wrong party.</p>
        <StageEditor title="Speech to text" cap="stt" value={c.stt} data={data} onChange={(s) => set({ stt: s })} />
        <StageEditor title="Translation" cap="translate" value={c.translate} data={data} onChange={(s) => set({ translate: s })} />
        <StageEditor title="Text to speech" cap="tts" value={c.tts} data={data} voice onVoice={(v) => set({ tts: { ...c.tts, voice: v } })} onChange={(s) => set({ tts: { ...c.tts, ...s } })} />
        <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Voice per language (optional)</legend>
          <p className="mb-2 text-xs text-slate-500">Overrides the voice above for a language.</p>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
            {langs.map((l) => (
              <Text
                key={l}
                label={`Voice for ${l}`}
                mono
                value={c.tts.voiceByLang?.[l] ?? ''}
                onChange={(v) => {
                  const m = { ...(c.tts.voiceByLang ?? {}) };
                  if (v.trim()) m[l] = v.trim();
                  else delete m[l];
                  set({ tts: { ...c.tts, voiceByLang: Object.keys(m).length ? m : undefined } });
                }}
                max={80}
              />
            ))}
          </div>
        </fieldset>
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Glossary</h3>
        <p className="mb-2 text-sm text-slate-600">Fixed translations for names and terms. Used by language-model translators; Google Translate ignores it{!llmTranslate && ' (the chosen translation provider ignores the glossary)'}.</p>
        {c.glossary.map((g, i) => (
          <div key={i} className="mb-2 grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <Field label={`Term ${i + 1}`}>
              <input className="input" value={g.source} maxLength={80} onChange={(e) => set({ glossary: c.glossary.map((x, j) => (j === i ? { ...x, source: e.target.value } : x)) })} />
            </Field>
            <Field label={`Translation ${i + 1}`}>
              <input className="input" value={g.target} maxLength={80} onChange={(e) => set({ glossary: c.glossary.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)) })} />
            </Field>
            <div className="mb-4">
              <button type="button" className="btn btn-secondary px-2 py-2 text-xs" onClick={() => set({ glossary: c.glossary.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          </div>
        ))}
        <button type="button" className="btn btn-secondary px-3 py-1 text-xs" disabled={c.glossary.length >= 200} onClick={() => set({ glossary: [...c.glossary, { source: '', target: '' }] })}>
          Add term
        </button>
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Original voice</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Num label="Original voice volume (dB)" value={c.originalAudio.gainDb} min={-60} max={0} onChange={(v) => set({ originalAudio: { ...c.originalAudio, gainDb: v ?? -15 } })} hint="-60 is silent, 0 is full. -15 lets each side hear a quiet original under the translation." />
          <div className="pt-6">
            <Check label="Lower the original while the translation speaks" checked={c.originalAudio.duckWhileSpeaking} onChange={(v) => set({ originalAudio: { ...c.originalAudio, duckWhileSpeaking: v } })} />
          </div>
        </div>
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Disclosure and limits</h3>
        <TemplatePicker value={c.disclosureTemplateId} onChange={(v) => set({ disclosureTemplateId: v })} />
        <LangTexts title="AI disclosure" languages={langs} required value={c.disclosure} onChange={(v) => set({ disclosure: v })} hint="Played to each party in their language when translation starts. It cannot be switched off. Speech is generated when you publish." />
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
          <Num label="Longest translated call (seconds)" value={c.limits.maxSessionSec} min={30} max={3600} onChange={(v) => set({ limits: { ...c.limits, maxSessionSec: v ?? 600 } })} />
          <Num label="Translations at once (this translator)" value={c.limits.maxConcurrent} min={1} max={100} onChange={(v) => set({ limits: { ...c.limits, maxConcurrent: v ?? 5 } })} />
          <Num label="Sessions per day" value={c.limits.daily?.sessions} min={1} max={1000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, sessions: v } } })} />
          <Num label="Audio minutes per day" value={c.limits.daily?.audioMinutes} min={1} max={1000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, audioMinutes: v } } })} />
          <Num label="Translated characters per day" value={c.limits.daily?.translateChars} min={1} max={1000000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, translateChars: v } } })} />
        </div>
      </section>
    </div>
  );
}

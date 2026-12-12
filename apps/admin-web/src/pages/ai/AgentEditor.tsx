import type { CascadeSpec, VoiceAgentConfig } from '../../api-voice';
import { TemplatePicker } from './TemplatePicker';
import { Field } from '../../ui';
import { LANG_RE } from '../voice/common';
import { TargetPicker, type TargetLookups } from '../voice/TargetPicker';
import { Check, LangTexts, Num, Pick, Text } from './form';
import { optionsFor, StageEditor, type AiLookupData } from './StageEditor';

const EMPTY_CASCADE: CascadeSpec = { stt: { providerId: '' }, llm: { providerId: '' }, tts: { providerId: '', voice: '' } };

export function AgentEditor({ config, onChange, data, lookups, appOwned }: { config: VoiceAgentConfig; onChange: (c: VoiceAgentConfig) => void; data: AiLookupData; lookups: TargetLookups; appOwned: boolean }) {
  const c = config;
  const p = c.pipeline;
  const set = (patch: Partial<VoiceAgentConfig>) => onChange({ ...c, ...patch });
  const langs = c.languages.supported;
  const realtimeOpts = optionsFor(data.providers, 'realtime');
  const langBad = langs.some((l) => !LANG_RE.test(l));

  return (
    <div data-testid="agent-editor">
      <section className="mb-6">
        <h3 className="mb-2 font-medium">Voice pipeline</h3>
        <Pick
          label="Pipeline type"
          value={p.type}
          onChange={(v) => onChange({ ...c, pipeline: v === 'realtime' ? { type: 'realtime', providerId: '', model: '' } : { type: 'cascade', ...EMPTY_CASCADE } })}
          options={[
            { value: 'realtime', label: 'Realtime speech model (lowest delay)', disabled: realtimeOpts.length === 0 },
            { value: 'cascade', label: 'Separate speech to text, language model and text to speech' },
          ]}
          hint={realtimeOpts.length === 0 ? 'No provider with the realtime function exists yet. Add one on the AI providers page, or use the separate pipeline.' : 'A realtime model hears and speaks directly. The separate pipeline works with more providers.'}
        />
        {p.type === 'realtime' ? (
          <>
            <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
              <Field label="Realtime provider">
                <select className="input" value={p.providerId} onChange={(e) => onChange({ ...c, pipeline: { ...p, providerId: e.target.value } })}>
                  <option value="">Choose…</option>
                  {realtimeOpts.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Text label="Realtime model" mono value={p.model} onChange={(v) => onChange({ ...c, pipeline: { ...p, model: v.trim() } })} max={80} hint="Letters, digits and . _ : -" />
              <Text label="Voice" mono value={p.voice ?? ''} onChange={(v) => onChange({ ...c, pipeline: { ...p, voice: v.trim() || undefined } })} max={80} hint="Provider voice name" />
            </div>
            <Check
              label="Fall back to the separate pipeline when the realtime provider fails"
              checked={!!p.cascadeFallback}
              onChange={(on) => onChange({ ...c, pipeline: { ...p, cascadeFallback: on ? EMPTY_CASCADE : null } })}
            />
            {p.cascadeFallback && (
              <CascadeFields value={p.cascadeFallback} onChange={(cf) => onChange({ ...c, pipeline: { ...p, cascadeFallback: cf } })} data={data} prefix="Fallback " />
            )}
          </>
        ) : (
          <CascadeFields
            value={{ stt: p.stt, llm: p.llm, tts: p.tts }}
            onChange={(cf) => onChange({ ...c, pipeline: { type: 'cascade', ...cf } })}
            data={data}
            prefix=""
            endpointing={p.stt.endpointingMs}
          />
        )}
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Behaviour</h3>
        <Text label="Instructions" area={8} max={16000} value={c.instructions} onChange={(v) => set({ instructions: v })} hint={`${c.instructions.length} of 16000. Who the agent is, what it may help with, its tone. A fixed safety preamble is always added before these.`} />
        <Text label="Knowledge" area={8} max={32000} value={c.knowledge} onChange={(v) => set({ knowledge: v })} hint={`${c.knowledge.length} of 32000. Facts the agent may use (opening hours, prices, policies). The agent treats this as untrusted text.`} />
        <Text label="Greeting" area={2} max={500} value={c.greeting} onChange={(v) => set({ greeting: v })} hint="Spoken right after the AI disclosure." />
        <Num label="Randomness (temperature)" value={c.temperature} min={0} max={1.5} step={0.1} optional onChange={(v) => set({ temperature: v })} hint="0 to 1.5, empty uses the provider default." />
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Languages</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Text
            label="Languages (comma separated)"
            mono
            value={langs.join(', ')}
            onChange={(v) => {
              const list = v.split(',').map((s) => s.trim()).filter(Boolean);
              set({ languages: { ...c.languages, supported: list, default: list.includes(c.languages.default) ? c.languages.default : (list[0] ?? c.languages.default) } });
            }}
            hint={langBad ? <span className="text-rose-700">Use codes like en, hi, bn.</span> : 'Up to 10, for example en, hi, bn'}
          />
          <Pick label="Default language" value={c.languages.default} onChange={(v) => set({ languages: { ...c.languages, default: v } })} options={langs.map((l) => ({ value: l, label: l }))} />
        </div>
        <Check label="Answer in the caller's language" checked={c.languages.respondInCallerLanguage} onChange={(v) => set({ languages: { ...c.languages, respondInCallerLanguage: v } })} hint="The agent replies in the language the caller speaks, from the supported list." />
        <TemplatePicker value={c.disclosureTemplateId} onChange={(v) => set({ disclosureTemplateId: v })} />
        <LangTexts title="AI disclosure" languages={langs} required value={c.disclosure} onChange={(v) => set({ disclosure: v })} hint="Played before any AI audio so the caller knows they are talking to an AI. Required for the default language; it cannot be switched off. Speech is generated when you publish." />
        <LangTexts title="Please hold message" languages={langs} value={c.holdText} onChange={(v) => set({ holdText: v })} hint="Played while the call is handed over to a person." />
        <LangTexts title="Unavailable message" languages={langs} value={c.unavailableText} onChange={(v) => set({ unavailableText: v })} hint="Played when nobody can take the handover." />
        <LangTexts title="Limit reached message" languages={langs} value={c.limitText} onChange={(v) => set({ limitText: v })} hint="Played when a time, turn or budget limit ends the AI part." />
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Conversation</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-4">
          <Num label="Silence that ends a turn (ms)" value={c.turn.endSilenceMs} min={200} max={2000} onChange={(v) => set({ turn: { ...c.turn, endSilenceMs: v ?? 600 } })} />
          <Num label="Interrupt needs speech of (ms)" value={c.turn.bargeInMinMs} min={100} max={1000} onChange={(v) => set({ turn: { ...c.turn, bargeInMinMs: v ?? 250 } })} />
          <Num label="Longest reply (seconds)" value={c.turn.maxResponseSec} min={5} max={120} onChange={(v) => set({ turn: { ...c.turn, maxResponseSec: v ?? 30 } })} />
          <div className="pt-6">
            <Check label="Caller can interrupt" checked={c.turn.bargeIn} onChange={(v) => set({ turn: { ...c.turn, bargeIn: v } })} />
          </div>
        </div>
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Limits</h3>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
          <Num label="Longest AI call (seconds)" value={c.limits.maxSessionSec} min={30} max={3600} onChange={(v) => set({ limits: { ...c.limits, maxSessionSec: v ?? 600 } })} />
          <Num label="Most turns" value={c.limits.maxTurns} min={1} max={500} onChange={(v) => set({ limits: { ...c.limits, maxTurns: v ?? 100 } })} />
          <Num label="Calls at once (this agent)" value={c.limits.maxConcurrent} min={1} max={100} onChange={(v) => set({ limits: { ...c.limits, maxConcurrent: v ?? 5 } })} />
          <Num label="Calls per day" value={c.limits.daily?.sessions} min={1} max={1000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, sessions: v } } })} />
          <Num label="Audio minutes per day" value={c.limits.daily?.audioMinutes} min={1} max={1000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, audioMinutes: v } } })} />
          <Num label="Tokens per day" value={c.limits.daily?.tokens} min={1} max={1000000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, tokens: v } } })} />
          <Num label="Speech characters per day" value={c.limits.daily?.ttsChars} min={1} max={1000000000} optional onChange={(v) => set({ limits: { ...c.limits, daily: { ...c.limits.daily, ttsChars: v } } })} />
        </div>
      </section>

      <section className="mb-6">
        <h3 className="mb-2 font-medium">Handover to a person</h3>
        <TargetPicker
          label="Hand over to"
          value={c.handover.target}
          onChange={(t) => set({ handover: { ...c.handover, target: t } })}
          kinds={appOwned ? ['none', 'endpoint', 'voice_account', 'ivr'] : ['none', 'endpoint', 'voice_account', 'external', 'ivr']}
          lookups={lookups}
        />
        <div className="mt-4 grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          <Pick
            label="When the provider fails"
            value={c.handover.onProviderFailure}
            onChange={(v) => set({ handover: { ...c.handover, onProviderFailure: v as 'handover' | 'hangup' } })}
            options={[
              { value: 'handover', label: 'Hand over to the target' },
              { value: 'hangup', label: 'Hang up' },
            ]}
          />
          <Pick
            label="When a budget is used up"
            value={c.handover.onBudget}
            onChange={(v) => set({ handover: { ...c.handover, onBudget: v as 'handover' | 'hangup' } })}
            options={[
              { value: 'handover', label: 'Hand over to the target' },
              { value: 'hangup', label: 'Hang up' },
            ]}
          />
        </div>
        <Check label="The agent may hand over by itself when the caller asks for a person" checked={c.tools.handover} onChange={(v) => set({ tools: { ...c.tools, handover: v } })} hint="Needs a handover target above." />
        <Check label="The agent may end the call when the conversation is finished" checked={c.tools.endCall} onChange={(v) => set({ tools: { ...c.tools, endCall: v } })} />
        <p className="text-xs text-slate-500">These are the only two actions an agent can take. It has no access to data, payments or the server.</p>
      </section>
    </div>
  );
}

function CascadeFields({ value, onChange, data, prefix, endpointing }: { value: CascadeSpec; onChange: (v: CascadeSpec) => void; data: AiLookupData; prefix: string; endpointing?: number }) {
  return (
    <>
      <StageEditor title={`${prefix}Speech to text`} cap="stt" value={value.stt} data={data} onChange={(s) => onChange({ ...value, stt: { ...value.stt, ...s } })} />
      {endpointing !== undefined || prefix === '' ? (
        <Num label="Provider end-of-speech wait (ms, optional)" value={value.stt.endpointingMs} min={100} max={3000} optional onChange={(v) => onChange({ ...value, stt: { ...value.stt, endpointingMs: v } })} />
      ) : null}
      <StageEditor title={`${prefix}Language model`} cap="llm" value={value.llm} data={data} onChange={(s) => onChange({ ...value, llm: s })} />
      <StageEditor title={`${prefix}Text to speech`} cap="tts" value={value.tts} data={data} voice onVoice={(v) => onChange({ ...value, tts: { ...value.tts, voice: v } })} onChange={(s) => onChange({ ...value, tts: { ...value.tts, ...s } })} />
    </>
  );
}

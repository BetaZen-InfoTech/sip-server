import type { ReactNode } from 'react';
import type { AiAgentView, Digit, DialTarget, IvrCondition, IvrGraph, IvrNode } from '../../api-voice';
import { DIGITS } from '../../api-voice';
import { Field } from '../../ui';
import { KEY_RE } from '../voice/common';
import { TargetPicker, type TargetLookups } from '../voice/TargetPicker';
import { NODE_TYPES } from './graph';

export interface NodeCtx {
  graph: IvrGraph;
  lookups: TargetLookups;
  agents: AiAgentView[];
  translators: AiAgentView[];
  promptKeys: string[];
  /** App flows may not use external numbers. */
  appFlow: boolean;
  /** Webhook endpoints of the flow's application (the endpoints an API tool node may call). */
  webhooks: { id: string; url: string; enabled: boolean }[];
}

function NodeSelect({ label, value, onChange, graph, self, optional }: { label: string; value: string | undefined; onChange: (v: string) => void; graph: IvrGraph; self: string; optional?: boolean }) {
  return (
    <Field label={label}>
      <select className="input font-mono" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        {optional && <option value="">(none)</option>}
        {!optional && !value && <option value="">Choose a node…</option>}
        {value && !graph.nodes[value] && <option value={value}>{value} (missing)</option>}
        {Object.keys(graph.nodes).map((id) => (
          <option key={id} value={id}>
            {id}
            {id === self ? ' (this node)' : ''}
          </option>
        ))}
      </select>
    </Field>
  );
}

function PromptInput({ label, value, onChange, keys, optional }: { label: string; value: string | undefined; onChange: (v: string | undefined) => void; keys: string[]; optional?: boolean }) {
  const bad = !!value && !KEY_RE.test(value);
  return (
    <Field label={label} hint={bad ? <span className="text-rose-700">Use lowercase letters, digits and _ (start with a letter).</span> : 'A prompt is text and audio per language. Add its audio on the Prompts tab.'}>
      <input
        className="input font-mono"
        list="ivr-prompt-keys"
        value={value ?? ''}
        placeholder={optional ? '(none)' : 'welcome'}
        onChange={(e) => onChange(e.target.value ? e.target.value : optional ? undefined : '')}
        maxLength={40}
      />
      <datalist id="ivr-prompt-keys">
        {keys.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
    </Field>
  );
}

function NumField({ label, value, onChange, min, max, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; min: number; max: number; hint?: string }) {
  return (
    <Field label={label} hint={hint ?? `${min} to ${max}`}>
      <input className="input" type="number" min={min} max={max} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
    </Field>
  );
}

function DigitMap({ label, value, onChange, render }: { label: string; value: Partial<Record<Digit, string>>; onChange: (v: Partial<Record<Digit, string>>) => void; render: (digit: Digit, v: string, set: (x: string) => void) => ReactNode }) {
  const used = Object.keys(value) as Digit[];
  const free = DIGITS.filter((d) => !used.includes(d));
  return (
    <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <div className="space-y-2">
        {DIGITS.filter((d) => used.includes(d)).map((d) => (
          <div key={d} className="flex items-end gap-2">
            <span className="w-8 shrink-0 pb-2 text-center font-mono text-lg">{d}</span>
            <div className="min-w-0 flex-1 [&>div]:mb-0">{render(d, value[d] ?? '', (x) => onChange({ ...value, [d]: x }))}</div>
            <button
              type="button"
              className="btn btn-secondary px-2 py-2 text-xs"
              aria-label={`Remove key ${d}`}
              onClick={() => {
                const next = { ...value };
                delete next[d];
                onChange(next);
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      {free.length > 0 && used.length < 12 && (
        <button type="button" className="btn btn-secondary mt-3 px-3 py-1 text-xs" onClick={() => onChange({ ...value, [free[0]!]: '' })}>
          Add key {free[0]}
        </button>
      )}
    </fieldset>
  );
}

function ConditionForm({ value, onChange, flowLangs }: { value: IvrCondition; onChange: (v: IvrCondition) => void; flowLangs: string[] }) {
  const listValue = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(', ') : (v ?? ''));
  const parse = (text: string, op: string) => (op === 'in' ? text.split(',').map((s) => s.trim()).filter(Boolean) : text);
  const ops = value.source === 'language' ? ['equals', 'in'] : value.source === 'variable' ? ['equals', 'prefix', 'in', 'exists'] : ['equals', 'prefix', 'in'];
  return (
    <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-4">
      <Field label="Source">
        <select
          className="input"
          value={value.source}
          onChange={(e) => {
            const s = e.target.value as IvrCondition['source'];
            onChange(s === 'variable' ? { source: 'variable', variable: 'digits', op: 'equals', value: '' } : s === 'language' ? { source: 'language', op: 'equals', value: flowLangs[0] ?? 'en' } : { source: s, op: 'prefix', value: '' });
          }}
        >
          <option value="caller">Caller number</option>
          <option value="did">Dialed number</option>
          <option value="language">Call language</option>
          <option value="variable">Collected value</option>
        </select>
      </Field>
      {value.source === 'variable' && (
        <Field label="Variable">
          <input className="input font-mono" value={value.variable} onChange={(e) => onChange({ ...value, variable: e.target.value })} />
        </Field>
      )}
      <Field label="Test">
        <select className="input" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value } as IvrCondition)}>
          {ops.map((o) => (
            <option key={o} value={o}>
              {o === 'in' ? 'is one of' : o === 'prefix' ? 'starts with' : o === 'equals' ? 'equals' : 'exists'}
            </option>
          ))}
        </select>
      </Field>
      {value.op !== 'exists' && (
        <Field label={value.op === 'in' ? 'Values (comma separated)' : 'Value'}>
          <input className="input font-mono" value={listValue(value.value)} onChange={(e) => onChange({ ...value, value: parse(e.target.value, value.op) } as IvrCondition)} />
        </Field>
      )}
    </div>
  );
}

function TranslatorSelect({ value, onChange, translators }: { value: string; onChange: (v: string) => void; translators: AiAgentView[] }) {
  return (
    <Field label="Translator">
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {translators.map((t) => (
          <option key={t.id} value={t.id} disabled={t.publishedVersion == null}>
            {t.name}
            {t.publishedVersion == null ? ' (not published)' : ''}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** Ring time, ring sound and announcement: shared by every node that dials. */
function RingFields({ node, up, ctx }: { node: { ringTimeoutSec?: number; ringback?: 'tone' | 'moh'; announcePrompt?: string }; up: (p: { ringTimeoutSec?: number; ringback?: 'tone' | 'moh'; announcePrompt?: string }) => void; ctx: NodeCtx }) {
  return (
    <div className="mt-4 grid grid-cols-1 gap-x-3 sm:grid-cols-2">
      <NumField label="Ring for (seconds)" value={node.ringTimeoutSec} onChange={(v) => up({ ringTimeoutSec: v })} min={5} max={120} hint="5 to 120, default 30" />
      <Field label="Caller hears while ringing">
        <select className="input" value={node.ringback ?? 'tone'} onChange={(e) => up({ ringback: e.target.value as 'tone' | 'moh' })}>
          <option value="tone">Ring tone</option>
          <option value="moh">Music on hold</option>
        </select>
      </Field>
      <PromptInput label="Message before ringing (optional)" value={node.announcePrompt} onChange={(v) => up({ announcePrompt: v })} keys={ctx.promptKeys} optional />
    </div>
  );
}

/** Several dial targets (conference and queue). */
function TargetList({ label, targets, max, onChange, ctx }: { label: string; targets: DialTarget[]; max: number; onChange: (t: DialTarget[]) => void; ctx: NodeCtx }) {
  const kinds: ('endpoint' | 'voice_account' | 'external')[] = ctx.appFlow ? ['endpoint', 'voice_account'] : ['endpoint', 'voice_account', 'external'];
  return (
    <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <div className="space-y-3">
        {targets.map((t, i) => (
          <div key={i} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <TargetPicker label={`Person ${i + 1}`} value={t} onChange={(v) => v && v.kind !== 'ivr' && onChange(targets.map((x, j) => (j === i ? v : x)))} kinds={kinds} lookups={ctx.lookups} />
            </div>
            <button type="button" className="btn btn-secondary mt-6 px-2 py-2 text-xs" disabled={targets.length <= 1} aria-label={`Remove person ${i + 1}`} onClick={() => onChange(targets.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
      </div>
      {targets.length < max && (
        <button type="button" className="btn btn-secondary mt-3 px-3 py-1 text-xs" onClick={() => onChange([...targets, { kind: 'endpoint', endpointId: '' }])}>
          Add person
        </button>
      )}
    </fieldset>
  );
}

/** Request parameter name to flow variable (api_tool). */
function ParamList({ value, onChange }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const rows = Object.entries(value);
  return (
    <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium">Values sent to your application</legend>
      <p className="mb-2 text-xs text-slate-600">Each row sends the value of a flow variable under a parameter name. A variable collected as sensitive is never sent. The caller number, dialed number and language are always included.</p>
      {rows.map(([k, v], i) => (
        <div key={i} className="mb-2 flex items-end gap-2">
          <Field label="Parameter">
            <input className="input font-mono" value={k} onChange={(e) => onChange(Object.fromEntries(rows.map(([a, b], j) => (j === i ? [e.target.value, b] : [a, b]))))} />
          </Field>
          <Field label="Variable">
            <input className="input font-mono" value={v} onChange={(e) => onChange(Object.fromEntries(rows.map(([a, b], j) => (j === i ? [a, e.target.value] : [a, b]))))} />
          </Field>
          <button type="button" className="btn btn-secondary mb-4 px-2 py-2 text-xs" onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))}>
            Remove
          </button>
        </div>
      ))}
      {rows.length < 8 && (
        <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => onChange({ ...value, [`param${rows.length + 1}`]: '' })}>
          Add value
        </button>
      )}
    </fieldset>
  );
}

const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [7, 'Sun'],
] as const;

export function NodeForm({ id, node, ctx, onChange }: { id: string; node: IvrNode; ctx: NodeCtx; onChange: (n: IvrNode) => void }) {
  const g = ctx.graph;
  const help = NODE_TYPES.find((t) => t.type === node.type)?.help;
  const label = (
    <Field label="Label (optional)" hint="Shown in the editor only.">
      <input className="input" value={node.label ?? ''} maxLength={60} onChange={(e) => onChange({ ...node, label: e.target.value || undefined } as IvrNode)} />
    </Field>
  );
  const up = <T extends IvrNode>(patch: Partial<T>) => onChange({ ...node, ...patch } as IvrNode);

  return (
    <div data-testid={`node-form-${id}`}>
      {help && <p className="mb-3 text-sm text-slate-600">{help}</p>}
      {node.type === 'play' && (
        <>
          <PromptInput label="Prompt" value={node.prompt} onChange={(v) => up({ prompt: v ?? '' })} keys={ctx.promptKeys} />
          <label className="mb-4 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!!node.interruptible} onChange={(e) => up({ interruptible: e.target.checked })} /> The caller can interrupt by pressing a key (the key is kept for the next menu)
          </label>
          <NodeSelect label="Then go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'menu' && (
        <>
          <PromptInput label="Prompt" value={node.prompt} onChange={(v) => up({ prompt: v ?? '' })} keys={ctx.promptKeys} />
          <DigitMap
            label="Keys"
            value={node.options}
            onChange={(o) => up({ options: o })}
            render={(d, v, set) => (
              <NodeSelect label={`Key ${d} goes to`} value={v} onChange={set} graph={g} self={id} />
            )}
          />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NumField label="Wait for a key (seconds)" value={node.timeoutSec} onChange={(v) => up({ timeoutSec: v })} min={1} max={60} hint="1 to 60, default 5" />
            <NumField label="Repeat attempts" value={node.retries} onChange={(v) => up({ retries: v })} min={0} max={5} hint="0 to 5, default 2" />
            <PromptInput label="Invalid key prompt (optional)" value={node.invalidPrompt} onChange={(v) => up({ invalidPrompt: v })} keys={ctx.promptKeys} optional />
            <PromptInput label="No key prompt (optional)" value={node.timeoutPrompt} onChange={(v) => up({ timeoutPrompt: v })} keys={ctx.promptKeys} optional />
          </div>
          <NodeSelect label="After the last failed attempt go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'collect' && (
        <>
          <PromptInput label="Prompt" value={node.prompt} onChange={(v) => up({ prompt: v ?? '' })} keys={ctx.promptKeys} />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
            <Field label="Variable name" hint="Lowercase, used by Condition nodes. Never stored or logged.">
              <input className="input font-mono" value={node.variable} onChange={(e) => up({ variable: e.target.value })} />
            </Field>
            <NumField label="Minimum digits" value={node.minDigits} onChange={(v) => up({ minDigits: v ?? 1 })} min={1} max={32} />
            <NumField label="Maximum digits" value={node.maxDigits} onChange={(v) => up({ maxDigits: v ?? 1 })} min={1} max={32} />
            <Field label="Ends with">
              <select className="input" value={node.terminator ?? ''} onChange={(e) => up({ terminator: (e.target.value || null) as '#' | '*' | null })}>
                <option value="">Maximum digits only</option>
                <option value="#">#</option>
                <option value="*">*</option>
              </select>
            </Field>
            <NumField label="First digit wait (s)" value={node.firstDigitTimeoutSec} onChange={(v) => up({ firstDigitTimeoutSec: v })} min={1} max={60} />
            <NumField label="Between digits wait (s)" value={node.interDigitTimeoutSec} onChange={(v) => up({ interDigitTimeoutSec: v })} min={1} max={20} />
            <NumField label="Repeat attempts" value={node.retries} onChange={(v) => up({ retries: v })} min={0} max={5} />
            <Field label="Allowed starting digits (comma separated, optional)">
              <input
                className="input font-mono"
                value={(node.allowedPrefixes ?? []).join(', ')}
                onChange={(e) => up({ allowedPrefixes: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
              />
            </Field>
            <PromptInput label="Invalid input prompt (optional)" value={node.invalidPrompt} onChange={(v) => up({ invalidPrompt: v })} keys={ctx.promptKeys} optional />
          </div>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="Then go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
            <NodeSelect label="On failure go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'language' && (
        <>
          <PromptInput label="Prompt (played in every flow language, in order)" value={node.prompt} onChange={(v) => up({ prompt: v ?? '' })} keys={ctx.promptKeys} />
          <DigitMap
            label="Keys"
            value={node.options}
            onChange={(o) => up({ options: o })}
            render={(d, v, set) => (
              <Field label={`Key ${d} selects`}>
                <select className="input" value={v} onChange={(e) => set(e.target.value)}>
                  <option value="">Choose…</option>
                  {g.languages.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
            <NumField label="Wait for a key (s)" value={node.timeoutSec} onChange={(v) => up({ timeoutSec: v })} min={1} max={60} />
            <NumField label="Repeat attempts" value={node.retries} onChange={(v) => up({ retries: v })} min={0} max={5} />
            <Field label="Language when nothing is pressed">
              <select className="input" value={node.default} onChange={(e) => up({ default: e.target.value })}>
                {g.languages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <NodeSelect label="Then go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'set_language' && (
        <>
          <Field label="Language">
            <select className="input" value={node.language} onChange={(e) => up({ language: e.target.value })}>
              {g.languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <NodeSelect label="Then go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'condition' && (
        <>
          {node.rules.map((r, i) => (
            <fieldset key={i} className="mb-4 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-medium">Rule {i + 1} (first match wins)</legend>
              <ConditionForm
                value={r.when}
                flowLangs={g.languages}
                onChange={(when) => up({ rules: node.rules.map((x, j) => (j === i ? { ...x, when } : x)) })}
              />
              <NodeSelect label="Then go to" value={r.next} onChange={(v) => up({ rules: node.rules.map((x, j) => (j === i ? { ...x, next: v } : x)) })} graph={g} self={id} />
              {node.rules.length > 1 && (
                <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => up({ rules: node.rules.filter((_, j) => j !== i) })}>
                  Remove rule
                </button>
              )}
            </fieldset>
          ))}
          {node.rules.length < 10 && (
            <button
              type="button"
              className="btn btn-secondary mb-4 px-3 py-1 text-xs"
              onClick={() => up({ rules: [...node.rules, { when: { source: 'caller', op: 'prefix', value: '' }, next: node.else }] })}
            >
              Add rule
            </button>
          )}
          <NodeSelect label="Otherwise go to" value={node.else} onChange={(v) => up({ else: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'hours' && (
        <>
          <Field label="Time zone (IANA name)" hint="Example: Asia/Kolkata">
            <input className="input font-mono" value={node.timezone} onChange={(e) => up({ timezone: e.target.value.trim() })} />
          </Field>
          {node.weekly.map((w, i) => (
            <fieldset key={i} className="mb-3 rounded-lg border border-slate-200 p-3">
              <legend className="px-1 text-sm font-medium">Open period {i + 1}</legend>
              <div className="mb-2 flex flex-wrap gap-3">
                {DAYS.map(([n, name]) => (
                  <label key={n} className="flex items-center gap-1 text-sm">
                    <input
                      type="checkbox"
                      checked={w.days.includes(n)}
                      onChange={(e) =>
                        up({ weekly: node.weekly.map((x, j) => (j === i ? { ...x, days: e.target.checked ? [...x.days, n].sort() : x.days.filter((d) => d !== n) } : x)) as typeof node.weekly })
                      }
                    />
                    {name}
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="From (HH:MM)">
                  <input className="input font-mono" value={w.from} onChange={(e) => up({ weekly: node.weekly.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)) })} />
                </Field>
                <Field label="Until (HH:MM)">
                  <input className="input font-mono" value={w.to} onChange={(e) => up({ weekly: node.weekly.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)) })} />
                </Field>
              </div>
              <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => up({ weekly: node.weekly.filter((_, j) => j !== i) })}>
                Remove period
              </button>
            </fieldset>
          ))}
          {node.weekly.length < 14 && (
            <button type="button" className="btn btn-secondary mb-4 px-3 py-1 text-xs" onClick={() => up({ weekly: [...node.weekly, { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] })}>
              Add open period
            </button>
          )}
          <Field label="Holidays (YYYY-MM-DD, comma separated; always closed)">
            <input className="input font-mono" value={(node.holidays ?? []).join(', ')} onChange={(e) => up({ holidays: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
          </Field>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="When open go to" value={node.open} onChange={(v) => up({ open: v })} graph={g} self={id} />
            <NodeSelect label="When closed go to" value={node.closed} onChange={(v) => up({ closed: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'transfer' && (
        <>
          <TargetPicker
            label="Transfer to"
            value={node.target}
            onChange={(t) => t && t.kind !== 'ivr' && up({ target: t })}
            kinds={ctx.appFlow ? ['endpoint', 'voice_account'] : ['endpoint', 'voice_account', 'external']}
            lookups={ctx.lookups}
          />
          <div className="mt-4 grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NumField label="Ring for (seconds)" value={node.ringTimeoutSec} onChange={(v) => up({ ringTimeoutSec: v })} min={5} max={120} hint="5 to 120, default 30" />
            <Field label="Caller hears while ringing">
              <select className="input" value={node.ringback ?? 'tone'} onChange={(e) => up({ ringback: e.target.value as 'tone' | 'moh' })}>
                <option value="tone">Ring tone</option>
                <option value="moh">Music on hold</option>
              </select>
            </Field>
            <PromptInput label="Message before ringing (optional)" value={node.announcePrompt} onChange={(v) => up({ announcePrompt: v })} keys={ctx.promptKeys} optional />
            <Field label="Live translation after answer (optional)">
              <select className="input" value={node.translation?.translatorId ?? ''} onChange={(e) => up({ translation: e.target.value ? { translatorId: e.target.value } : null })}>
                <option value="">No translation</option>
                {ctx.translators.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.publishedVersion == null}>
                    {t.name}
                    {t.publishedVersion == null ? ' (not published)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <NodeSelect label="If nobody answers go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'translation' && (
        <>
          <TargetPicker
            label="Ring"
            value={node.target}
            onChange={(t) => t && t.kind !== 'ivr' && up({ target: t })}
            kinds={ctx.appFlow ? ['endpoint', 'voice_account'] : ['endpoint', 'voice_account', 'external']}
            lookups={ctx.lookups}
          />
          <div className="mt-4">
            <TranslatorSelect value={node.translatorId} onChange={(v) => up({ translatorId: v })} translators={ctx.translators} />
          </div>
          <RingFields node={node} up={up} ctx={ctx} />
          <NodeSelect label="If nobody answers go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
        </>
      )}
      {(node.type === 'conference' || node.type === 'queue') && (
        <>
          <TargetList label={node.type === 'conference' ? 'Conference members (all are rung at once)' : 'Ring group (all are rung at once, the first to answer wins)'} targets={node.targets} max={node.type === 'conference' ? 8 : 10} onChange={(t) => up({ targets: t })} ctx={ctx} />
          <RingFields node={node} up={up} ctx={ctx} />
          <NodeSelect label="If nobody answers go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
        </>
      )}
      {node.type === 'api_tool' && (
        <>
          {!ctx.appFlow && <div className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">An API tool calls a webhook endpoint of an application. Use it in an application flow; in an owner flow this node cannot be published.</div>}
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <Field label="Webhook endpoint" hint="The request is signed with this endpoint's signing secret, like a webhook.">
              <select className="input" value={node.endpointId} onChange={(e) => up({ endpointId: e.target.value })}>
                <option value="">Choose…</option>
                {ctx.webhooks.map((w) => (
                  <option key={w.id} value={w.id} disabled={!w.enabled}>
                    {w.url}
                    {w.enabled ? '' : ' (disabled)'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Tool name" hint="Sent as `tool`; lowercase letters, digits, . - _">
              <input className="input font-mono" value={node.tool} maxLength={40} onChange={(e) => up({ tool: e.target.value })} />
            </Field>
            <NumField label="Wait for the answer (seconds)" value={node.timeoutSec} onChange={(v) => up({ timeoutSec: v })} min={1} max={10} hint="1 to 10, default 5" />
            <Field label="Variables the answer must return (comma separated)" hint='Answer shape: {"variables": {"name": "value"}}, plain text up to 64 characters each, whole answer under 512 characters.'>
              <input className="input font-mono" value={(node.outputs ?? []).join(', ')} onChange={(e) => up({ outputs: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
            </Field>
          </div>
          <ParamList value={node.params ?? {}} onChange={(p) => up({ params: p })} />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="After a good answer go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
            <NodeSelect label="If the call fails or the answer is wrong go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'voicemail' && (
        <>
          <PromptInput label="Greeting (optional, also tells the caller they are being recorded)" value={node.greetingPrompt} onChange={(v) => up({ greetingPrompt: v })} keys={ctx.promptKeys} optional />
          <NumField label="Longest message (seconds)" value={node.maxSeconds} onChange={(v) => up({ maxSeconds: v })} min={5} max={300} hint="5 to 300, default 120. The caller can end it with #; 10 seconds of silence also ends it." />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="After the message go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
            <NodeSelect label="If recording is not possible go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'callback' && (
        <>
          <NumField label="Call back in (minutes)" value={node.delayMinutes} onChange={(v) => up({ delayMinutes: v })} min={0} max={1440} hint="0 to 1440, default 15. The request is for the number the caller is calling from." />
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="After the request is stored go to" value={node.next} onChange={(v) => up({ next: v })} graph={g} self={id} />
            <NodeSelect label="If it cannot be stored (hidden or internal number) go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'ai_agent' && (
        <>
          <Field label="AI voice agent">
            <select className="input" value={node.agentId} onChange={(e) => up({ agentId: e.target.value })}>
              <option value="">Choose…</option>
              {ctx.agents.map((a) => (
                <option key={a.id} value={a.id} disabled={a.publishedVersion == null || a.archived}>
                  {a.name}
                  {a.publishedVersion == null ? ' (not published)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
            <NodeSelect label="After a handover go to (optional)" value={node.onHandover} onChange={(v) => up({ onHandover: v || undefined })} graph={g} self={id} optional />
            <NodeSelect label="If the agent cannot start go to" value={node.onFailure} onChange={(v) => up({ onFailure: v })} graph={g} self={id} />
          </div>
        </>
      )}
      {node.type === 'hangup' && <PromptInput label="Last message (optional)" value={node.prompt} onChange={(v) => up({ prompt: v })} keys={ctx.promptKeys} optional />}
      {node.type === 'hangup' && (
        <Field label="Hang up as">
          <select className="input" value={node.cause ?? 'normal'} onChange={(e) => up({ cause: e.target.value as 'normal' | 'busy' | 'rejected' })}>
            <option value="normal">Normal</option>
            <option value="busy">Busy</option>
            <option value="rejected">Rejected</option>
          </select>
        </Field>
      )}
      {label}
    </div>
  );
}

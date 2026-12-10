import type { ReactNode } from 'react';
import { Field } from '../../ui';

export function Num({ label, value, onChange, min, max, step, hint, optional }: { label: string; value: number | undefined | null; onChange: (v: number | undefined) => void; min: number; max: number; step?: number; hint?: ReactNode; optional?: boolean }) {
  return (
    <Field label={label} hint={hint ?? `${min} to ${max}${optional ? ', empty = no limit' : ''}`}>
      <input
        className="input"
        type="number"
        min={min}
        max={max}
        step={step}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        required={!optional}
      />
    </Field>
  );
}

export function Text({ label, value, onChange, max, hint, mono, area, required }: { label: string; value: string; onChange: (v: string) => void; max?: number; hint?: ReactNode; mono?: boolean; area?: number; required?: boolean }) {
  return (
    <Field label={label} hint={hint ?? (max ? `${value.length} of ${max} characters` : undefined)}>
      {area ? (
        <textarea className={`input ${mono ? 'font-mono' : ''}`} rows={area} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} required={required} />
      ) : (
        <input className={`input ${mono ? 'font-mono' : ''}`} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} required={required} />
      )}
    </Field>
  );
}

export function Check({ label, checked, onChange, hint, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: ReactNode; disabled?: boolean }) {
  return (
    <div className="mb-4">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}
      </label>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function Pick({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string; disabled?: boolean }[]; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** One text per language (disclosure, hold, unavailable, limit). */
export function LangTexts({ title, languages, value, onChange, max = 300, required, hint }: { title: string; languages: string[]; value: Record<string, string> | undefined; onChange: (v: Record<string, string>) => void; max?: number; required?: boolean; hint?: ReactNode }) {
  const v = value ?? {};
  return (
    <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium">
        {title}
        {required ? ' (required)' : ''}
      </legend>
      {hint && <div className="mb-2 text-xs text-slate-500">{hint}</div>}
      {languages.map((l) => (
        <Text
          key={l}
          label={`${title} in ${l}`}
          value={v[l] ?? ''}
          max={max}
          area={2}
          onChange={(t) => {
            const next = { ...v };
            if (t) next[l] = t;
            else delete next[l];
            onChange(next);
          }}
        />
      ))}
    </fieldset>
  );
}

export function toggleIn<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

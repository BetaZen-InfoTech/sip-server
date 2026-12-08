import { useEffect, useState, type ReactNode } from 'react';
import { ApiFailure } from './api';

export function Logo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#0f172a" />
      <path d="M9 8h8.5a4.5 4.5 0 0 1 1.9 8.6A4.75 4.75 0 0 1 17.75 26H9z" fill="none" stroke="#38bdf8" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M9 16.5h8.5" stroke="#38bdf8" strokeWidth="2.6" />
    </svg>
  );
}

export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-slate-100 to-slate-200 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <Logo className="h-10 w-10" />
          <div>
            <div className="text-lg font-semibold leading-tight">BetaZen SIP Controller</div>
            <div className="text-xs text-slate-500">Owner console</div>
          </div>
        </div>
        <div className="card p-6 sm:p-8">
          <h1 className="text-xl font-semibold">{title}</h1>
          {subtitle && <div className="mt-1 text-sm text-slate-600">{subtitle}</div>}
          <div className="mt-6">{children}</div>
        </div>
        <p className="mt-6 text-center text-xs text-slate-500">Protected by password, one-time code and authenticator. All actions are audited.</p>
      </div>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = describeError(error);
  return (
    <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
      {msg}
    </div>
  );
}

export function describeError(error: unknown): string {
  if (error instanceof ApiFailure) {
    const retry = error.retryAfter;
    const fields = Array.isArray(error.body.fields) ? (error.body.fields as { path: string; message: string }[]) : [];
    const problems = Array.isArray(error.body.problems) ? (error.body.problems as string[]) : [];
    if (problems.length) return `Password does not meet the policy: ${problems.map(problemText).join('; ')}.`;
    if (fields.length) return `Please check: ${fields.map((f) => `${f.path || 'request'} (${f.message})`).join(', ')}.`;
    const base = capitalize(error.message);
    return retry ? `${base}. Try again after ${retry.toLocaleTimeString()}.` : base.endsWith('.') ? base : `${base}.`;
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function problemText(p: string): string {
  return (
    {
      too_short: 'at least 14 characters',
      too_long: 'at most 256 characters',
      contains_email: 'must not contain your email',
      low_variety: 'use more distinct characters',
    }[p] ?? p
  );
}

function capitalize(s: string) {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** Label wraps only the control, so its accessible name is exactly `label`; the hint sits outside. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-4">
      <label className="block">
        <span className="label">{label}</span>
        {children}
      </label>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return <span className={`${className} inline-block animate-spin rounded-full border-2 border-current border-r-transparent`} aria-hidden="true" />;
}

export function SubmitButton({ busy, children, className = 'btn btn-primary w-full' }: { busy: boolean; children: ReactNode; className?: string }) {
  return (
    <button type="submit" className={className} disabled={busy}>
      {busy && <Spinner />}
      {children}
    </button>
  );
}

const BADGE: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  red: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  gray: 'bg-slate-100 text-slate-600 ring-slate-500/20',
  blue: 'bg-sky-50 text-sky-700 ring-sky-600/20',
};

export function Badge({ tone, children }: { tone: keyof typeof BADGE; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${BADGE[tone]}`}>{children}</span>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i >= 3 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

/** Re-renders every `ms` (for countdowns). */
export function useTick(ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function CodeInput(props: { value: string; onChange: (v: string) => void; autoFocus?: boolean; placeholder?: string; mode?: 'digits' | 'text' }) {
  const digits = props.mode !== 'text';
  return (
    <input
      className={`input ${digits ? 'text-center font-mono text-lg tracking-[0.4em]' : 'font-mono'}`}
      inputMode={digits ? 'numeric' : 'text'}
      autoComplete="one-time-code"
      autoFocus={props.autoFocus}
      maxLength={digits ? 6 : 200}
      placeholder={props.placeholder ?? (digits ? '000000' : '')}
      value={props.value}
      spellCheck={false}
      onChange={(e) => props.onChange(digits ? e.target.value.replace(/\D/g, '') : e.target.value.trim())}
      required
    />
  );
}

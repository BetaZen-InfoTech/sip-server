import { useState, type ReactNode } from 'react';
import { RUNS_ON_LABEL, type NetPreview, type RunsOn } from '../../api-network';
import { Badge } from '../../ui';

/** Shared bits of the Phase 5 pages: "where this runs" chips, the status vocabulary, help blocks, previews. */

export function RunsOnChip({ runsOn }: { runsOn: RunsOn }) {
  return (
    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-inset ring-slate-400/30" data-testid="runs-on">
      Runs on: {RUNS_ON_LABEL[runsOn]}
    </span>
  );
}

/** Who does it: keeps automatic work apart from physical, carrier and manual steps (blueprint section 33). */
export type Actor = 'automatic' | 'physical' | 'carrier' | 'manual';
const ACTOR: Record<Actor, { label: string; tone: 'green' | 'amber' | 'blue' | 'gray' }> = {
  automatic: { label: 'Automatic', tone: 'green' },
  physical: { label: 'Physical connection', tone: 'amber' },
  carrier: { label: 'Operator side', tone: 'blue' },
  manual: { label: 'Manual on the device', tone: 'gray' },
};
export function ActorChip({ actor }: { actor: Actor }) {
  return <Badge tone={ACTOR[actor].tone}>{ACTOR[actor].label}</Badge>;
}

/** Panel status vocabulary: not configured, awaiting external action, validating, ready, degraded, failed, rolled back. */
const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  not_configured: 'gray', awaiting_external: 'amber', validating: 'blue', ready: 'blue', active: 'green', verified: 'green', committed: 'green',
  degraded: 'amber', failed: 'red', rolled_back: 'amber', staging: 'blue', awaiting_confirmation: 'amber', pending_apply: 'amber', pending_revoke: 'amber',
  revoked: 'gray', disabled: 'gray', blocked_overlap: 'red', blocked_permission: 'red', blocked: 'amber', pin_pending: 'amber', mismatch: 'red',
  generated: 'blue', downloaded: 'blue', owner_reported: 'amber', released: 'gray',
};
export function NetStatus({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'gray'}>{status.replace(/_/g, ' ')}</Badge>;
}

/** Contextual help that stays out of the way. */
export function Help({ title = 'Help', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
      <summary className="cursor-pointer font-medium text-slate-800">{title}</summary>
      <div className="mt-2 space-y-2">{children}</div>
    </details>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className="break-all font-mono text-xs">{children}</span>;
}

/** A change preview: + added, - removed, ~ changed, with warnings and blocks. */
export function PreviewView({ preview }: { preview: NetPreview }) {
  const tone = { '+': 'text-emerald-300', '-': 'text-rose-300', '~': 'text-amber-300', '=': 'text-slate-400' } as const;
  return (
    <div data-testid="change-preview">
      {preview.blocks.length > 0 && (
        <div role="alert" className="mb-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" data-testid="preview-blocks">
          <div className="font-medium">This cannot be applied:</div>
          <ul className="list-disc pl-5">{preview.blocks.map((b, i) => <li key={i}>{b}</li>)}</ul>
        </div>
      )}
      {preview.warnings.length > 0 && (
        <div className="mb-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <ul className="list-disc pl-5">{preview.warnings.map((b, i) => <li key={i}>{b}</li>)}</ul>
        </div>
      )}
      {preview.lines.length === 0 ? (
        <p className="text-sm text-slate-600">No differences: the host already matches.</p>
      ) : (
        <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed">
          {preview.lines.map((l, i) => (
            <div key={i} className={tone[l.op]}>
              {l.op} {l.text}
            </div>
          ))}
        </pre>
      )}
      {preview.affects.length > 0 && <p className="mt-2 text-xs text-slate-600">Effects: {preview.affects.join('; ')}</p>}
    </div>
  );
}

/** Rollback window chooser: 60 to 1800 seconds. */
export function WindowInput({ value, onChange, allowZero }: { value: number; onChange: (n: number) => void; allowZero?: boolean }) {
  return (
    <label className="block">
      <span className="label">Rollback window (seconds)</span>
      <input
        className="input w-40"
        type="number"
        min={allowZero ? 0 : 60}
        max={1800}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Rollback window (seconds)"
      />
      <span className="mt-1 block text-xs text-slate-500">
        If you do not confirm within this time the server undoes the change by itself (60 to 1800{allowZero ? '; 0 only for peer-only VPN changes' : ''}).
      </span>
    </label>
  );
}

export function validWindow(n: number, allowZero?: boolean): string | null {
  if (!Number.isInteger(n)) return 'The rollback window must be a whole number of seconds.';
  if (allowZero && n === 0) return null;
  if (n < 60 || n > 1800) return 'The rollback window must be between 60 and 1800 seconds.';
  return null;
}

const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
export const isCidr = (s: string) => CIDR_RE.test(s) && s.split('/')[0]!.split('.').every((o) => Number(o) <= 255) && Number(s.split('/')[1]) <= 32;
export const isIpv4 = (s: string) => IPV4_RE.test(s) && s.split('.').every((o) => Number(o) <= 255);

/** Controlled text input for a CIDR or IPv4 with inline validation (the server validates again). */
export function CidrInput({ label, value, onChange, hostOk, placeholder }: { label: string; value: string; onChange: (v: string) => void; hostOk?: boolean; placeholder?: string }) {
  const v = value.trim();
  const bad = v !== '' && !(isCidr(v) || (hostOk && isIpv4(v)));
  return (
    <div className="mb-3">
      <label className="block">
        <span className="label">{label}</span>
        <input className="input font-mono" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? '10.240.10.0/24'} spellCheck={false} autoComplete="off" aria-invalid={bad} />
      </label>
      {bad && <div className="mt-1 text-xs text-rose-700">Enter an IPv4 {hostOk ? 'address or ' : ''}network such as 10.240.10.0/24.</div>}
    </div>
  );
}

export function fmtAge(s: number | null | undefined): string {
  if (s === null || s === undefined) return 'never';
  if (s < 120) return `${s}s ago`;
  if (s < 7200) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** Tiny inline "Copy / show" disclosure for long values. */
export function Reveal({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" className="text-xs text-sky-700 underline" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? 'Hide' : 'Show'} {label}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

export function PageNav({ current }: { current: string }) {
  const items = [
    ['network', 'Network & VPN'], ['network-planner', 'Planner'], ['vpn', 'VPN'], ['firewall', 'Firewall'],
    ['hardware', 'Hardware'], ['mikrotik', 'MikroTik'], ['downloads', 'Downloads'],
  ] as const;
  return (
    <nav aria-label="Network pages" className="mb-4 flex flex-wrap gap-2 text-sm">
      {items.map(([id, label]) => (
        <a key={id} href={`#/${id}`} className={`rounded-full px-3 py-1 ${current === id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`} aria-current={current === id ? 'page' : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

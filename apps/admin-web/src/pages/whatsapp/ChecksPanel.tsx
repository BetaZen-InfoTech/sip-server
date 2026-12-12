import type { MetaBlocker, MetaCheck } from '../../api-meta';
import { Badge } from '../../ui';
import { KIND_LABEL, blockerInfo } from './blockers';

const TONE: Record<MetaCheck['status'], 'green' | 'amber' | 'red' | 'gray'> = { ok: 'green', warning: 'amber', failed: 'red', blocked: 'red', skipped: 'gray' };
const WORD: Record<MetaCheck['status'], string> = { ok: 'OK', warning: 'WARNING', failed: 'FAILED', blocked: 'BLOCKED', skipped: 'skipped' };

/** Result of POST check: every row shows its status, what was found and the fix. */
export function ChecksPanel({ checks }: { checks: MetaCheck[] }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200" data-testid="meta-checks">
      {checks.map((c) => (
        <li key={c.id} className="p-3 text-sm" data-testid={`meta-check-${c.id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{c.label}</span>
            <Badge tone={TONE[c.status]}>{WORD[c.status]}</Badge>
          </div>
          {c.detail && <p className="mt-1 break-words text-slate-600">{c.detail}</p>}
          {c.fix && c.status !== 'ok' && <p className="mt-1 text-amber-900">What to do: {c.fix}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Blockers computed by the server from stored facts; each is shown as BLOCKED (or a warning) with its fix. */
export function BlockerList({ blockers }: { blockers: MetaBlocker[] }) {
  if (blockers.length === 0) return <p className="text-sm text-emerald-700">No blockers recorded.</p>;
  return (
    <ul className="space-y-2" data-testid="meta-blockers">
      {blockers.map((b) => {
        const info = blockerInfo(b);
        return (
          <li key={b} className={`rounded-lg border p-3 text-sm ${info.warning ? 'border-amber-200 bg-amber-50' : 'border-rose-200 bg-rose-50'}`} data-testid={`blocker-${b}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={info.warning ? 'amber' : 'red'}>{info.warning ? 'ATTENTION' : 'BLOCKED'}</Badge>
              <span className="font-medium">{info.title}</span>
              <span className="text-xs text-slate-600">({KIND_LABEL[info.kind]})</span>
            </div>
            <p className="mt-1 text-slate-700">{info.fix}</p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">{b}</p>
          </li>
        );
      })}
    </ul>
  );
}

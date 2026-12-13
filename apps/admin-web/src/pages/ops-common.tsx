import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiFailure } from '../api';
import { Badge, ErrorNote, Loading, LoadFailed, Spinner } from '../ui';

/** Shared helpers of the Phase 12 pages (monitoring, billing, backups, updates, recovery, compliance). */

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/**
 * GET with optional background polling. `path === null` pauses. A failed poll keeps the last data and
 * reports the error; the first failed load shows a Retry.
 */
export function useLoad<T>(path: string | null, every?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(path !== null);
  const seq = useRef(0);
  const load = useCallback(
    async (background = false) => {
      if (path === null) return;
      const my = ++seq.current;
      if (!background) setLoading(true);
      try {
        const r = await api<T>('GET', path, undefined, { background });
        if (my === seq.current) {
          setData(r);
          setError(null);
        }
      } catch (e) {
        if (my === seq.current) setError(e);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [path],
  );
  useEffect(() => {
    setData(null);
    setError(null);
    void load();
    return () => {
      seq.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!every || path === null) return;
    const t = setInterval(() => void load(true), every);
    return () => clearInterval(t);
  }, [load, every, path]);
  return { data, error, loading, reload: () => load(false), refresh: () => load(true) };
}

/** Renders loading / Retry / content for a useLoad result. */
export function Gate<T>({ state, children }: { state: { data: T | null; error: unknown; loading: boolean; reload: () => Promise<void> }; children: (data: T) => ReactNode }) {
  if (state.data) {
    return (
      <>
        {state.error ? (
          <div data-testid="stale-data">
            <ErrorNote error={state.error} />
            <p className="mb-2 text-xs text-slate-500">
              Could not refresh, showing data from the last successful read.{' '}
              <button type="button" className="underline" onClick={() => void state.reload()}>Retry</button>
            </p>
          </div>
        ) : null}
        {children(state.data)}
      </>
    );
  }
  if (state.error) return <LoadFailed error={state.error} onRetry={() => void state.reload()} />;
  return <Loading />;
}

/** Runs a mutation with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>, doneText?: string): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (doneText) setDone(doneText);
      return r;
    } catch (e) {
      if (!(e instanceof ApiFailure && e.code === 'step_up_cancelled')) setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, done, run, clear: () => { setError(null); setDone(null); } };
}

/** An external dependency or missing input: shown as an explicit state, never as an error. */
export function Blocked({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <div className="my-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status" data-testid={testId}>
      <div className="mb-1 flex items-center gap-2">
        <Badge tone="amber">BLOCKED</Badge>
        <span className="font-medium">{title}</span>
      </div>
      {children}
    </div>
  );
}

export function Info({ tone = 'info', children, testId }: { tone?: 'info' | 'warn'; children: ReactNode; testId?: string }) {
  return (
    <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`} data-testid={testId}>
      {children}
    </div>
  );
}

export function Section({ title, hint, actions, children, testId }: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="card mb-6 p-5" data-testid={testId}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {hint && <p className="mt-0.5 text-sm text-slate-600">{hint}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'warning' | 'critical' | 'unknown' }) {
  const ring = tone === 'critical' ? 'border-rose-300' : tone === 'warning' ? 'border-amber-300' : 'border-slate-200';
  return (
    <div className={`rounded-xl border ${ring} bg-white p-4 shadow-sm`}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 break-words text-lg font-semibold">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone = (
    {
      ok: 'green', up: 'green', succeeded: 'green', local_ok: 'green', uploaded: 'green', active: 'green', matched: 'green', issued: 'green', final: 'green', resolved: 'green', completed: 'green',
      warning: 'amber', warn: 'amber', provisional: 'amber', running: 'blue', pending: 'amber', uploading: 'blue', draft: 'gray', retired: 'gray', void: 'gray', open: 'gray', unknown: 'gray', never: 'gray', disabled: 'gray', pruned: 'gray', deleted: 'gray',
      critical: 'red', fail: 'red', failed: 'red', down: 'red', variance: 'amber', unrated: 'red', missing: 'red', firing: 'red', rolled_back: 'amber', rolling_back: 'amber', rollback_failed: 'red', apply_failed: 'red', blocked: 'amber', blocked_smtp: 'amber', partial: 'amber',
    } as Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'>
  )[status] ?? 'gray';
  return <Badge tone={tone}>{status.replace(/_/g, ' ')}</Badge>;
}

/** A typed confirmation panel (inline, not a modal, so it never competes with the step-up dialog). */
export function ConfirmPanel({ title, children, phrase, confirmLabel, danger, busy, error, onConfirm, onCancel, testId }: {
  title: string; children?: ReactNode; phrase?: string; confirmLabel: string; danger?: boolean; busy: boolean; error: unknown; onConfirm: (typed: string) => void; onCancel: () => void; testId?: string;
}) {
  const [typed, setTyped] = useState('');
  const ok = !phrase || typed === phrase;
  return (
    <form
      className={`my-3 rounded-lg border p-4 ${danger ? 'border-rose-300 bg-rose-50' : 'border-slate-300 bg-slate-50'}`}
      aria-label={title}
      data-testid={testId}
      onSubmit={(e) => {
        e.preventDefault();
        if (ok && !busy) onConfirm(typed);
      }}
    >
      <h3 className="font-medium">{title}</h3>
      <div className="mt-1 text-sm text-slate-700">{children}</div>
      {phrase && (
        <label className="mt-3 block">
          <span className="label">
            Type <code className="rounded bg-white px-1">{phrase}</code> to confirm
          </span>
          <input className="input font-mono" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Confirmation phrase" />
        </label>
      )}
      <div className="mt-3"><ErrorNote error={error} /></div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={!ok || busy}>
          {busy && <Spinner />}
          {confirmLabel}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** "Load more" for cursor-paged lists. */
export function usePaged<T>(path: string, params: Record<string, string | number | boolean | null | undefined>, every?: number) {
  const key = qs(params);
  const first = useLoad<{ items: T[]; nextCursor: string | null }>(`${path}${key}`, every);
  const [extra, setExtra] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [more, setMore] = useState<{ busy: boolean; error: unknown }>({ busy: false, error: null });
  useEffect(() => {
    setExtra([]);
    setCursor(undefined);
  }, [key]);
  const next = cursor === undefined ? (first.data?.nextCursor ?? null) : cursor;
  async function loadMore() {
    if (!next) return;
    setMore({ busy: true, error: null });
    try {
      const r = await api<{ items: T[]; nextCursor: string | null }>('GET', `${path}${qs({ ...params, cursor: next })}`);
      setExtra((x) => [...x, ...r.items]);
      setCursor(r.nextCursor);
      setMore({ busy: false, error: null });
    } catch (e) {
      setMore({ busy: false, error: e });
    }
  }
  return { ...first, items: first.data ? [...first.data.items, ...extra] : null, hasMore: !!next, loadMore, more };
}

export function LoadMore({ hasMore, onMore, busy, error }: { hasMore: boolean; onMore: () => void; busy: boolean; error: unknown }) {
  return (
    <div className="mt-3">
      <ErrorNote error={error} />
      {hasMore && (
        <button type="button" className="btn btn-secondary" onClick={onMore} disabled={busy}>
          {busy && <Spinner />}Load more
        </button>
      )}
    </div>
  );
}

export const DECIMAL_RE = /^\d+(\.\d{1,6})?$/;
export const SIGNED_DECIMAL_RE = /^-?\d+(\.\d{1,6})?$/;
export const E164_RE = /^\+[1-9][0-9]{6,14}$/;
export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function fmtNum(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function fmtTime(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export function currentPeriod(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Saves a blob response (CSV/JSON download) through the authenticated cookie session. */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const res = await fetch(`/admin/v1${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!res.ok) {
    let msg = 'Download failed.';
    let code = `http_${res.status}`;
    try {
      const j = (await res.json()) as { error?: { code?: string; message?: string } };
      msg = j.error?.message ?? msg;
      code = j.error?.code ?? code;
    } catch {
      /* not JSON */
    }
    throw new ApiFailure(res.status, code, msg);
  }
  const cd = res.headers.get('content-disposition') ?? '';
  const m = /filename="?([^";]+)"?/.exec(cd);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = m?.[1] ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Applications and trunks for select boxes (price cards and invoices are per application, cost cards per trunk). */
export function useRefs() {
  const apps = useLoad<{ applications: { id: string; name: string }[] }>('/applications');
  const sip = useLoad<{ trunks: { id: string; name: string }[] }>('/sip/overview');
  return { apps: apps.data?.applications ?? [], trunks: sip.data?.trunks ?? [], loading: apps.loading || sip.loading };
}

export function Pre({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 p-3 text-xs text-slate-100" data-testid={testId}>
      {children}
    </pre>
  );
}

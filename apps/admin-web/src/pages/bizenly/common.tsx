import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import type { ApplicationDetail, AppKind } from '../../api';
import { appsApi } from '../../api-bizenly';
import { Badge, EmptyState, Loading, LoadFailed } from '../../ui';
import { useResource } from '../applications/hooks';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  pending: 'gray',
  configured: 'blue',
  tested: 'blue',
  active: 'green',
  disabled: 'amber',
  error: 'red',
};

/** Section title with contextual help (collapsed by default so tables stay on screen). */
export function SectionHeader({ title, help, actions, testId }: { title: string; help: ReactNode; actions?: ReactNode; testId?: string }) {
  return (
    <div className="mb-4" data-testid={testId}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      <details className="mt-1 text-sm text-slate-600">
        <summary className="cursor-pointer text-xs font-medium text-sky-700">About this page</summary>
        <div className="mt-2 space-y-2">{help}</div>
      </details>
    </div>
  );
}

/** Applications of the given kinds, newest first by name. Used by the integration pages to pick the application. */
export function useAppsOfKind(kinds: AppKind[]) {
  const key = kinds.join(',');
  const r = useResource(async () => (await appsApi.list()).applications.filter((a) => kinds.includes(a.kind)).sort((a, b) => a.name.localeCompare(b.name)), [key]);
  return r;
}

/** Loads the selected application with credentials and webhooks. */
export function useAppDetail(appId: string | null) {
  const r = useResource(async () => (appId ? appsApi.get(appId) : null), [appId]);
  return r;
}

/** A select that lists the applications of a kind; shown only when there is more than one. */
export function AppSelect({ apps, value, onChange, label = 'Application' }: { apps: { id: string; name: string; status: string }[]; value: string; onChange: (id: string) => void; label?: string }) {
  return (
    <label className="block min-w-[14rem]">
      <span className="label">{label}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)} data-testid="integration-app-select">
        {apps.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.status})
          </option>
        ))}
      </select>
    </label>
  );
}

export function AppStatusBadge({ app }: { app: Pick<ApplicationDetail, 'status'> }) {
  return <Badge tone={STATUS_TONE[app.status] ?? 'gray'}>{app.status}</Badge>;
}

/** Small hook: re-render on hashchange and return the current hash (without the leading "#"). */
export function useHash(): string {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function NoApplication({ kind, label }: { kind: string; label: string }) {
  return (
    <EmptyState testId={`no-${kind}-application`}>
      <p className="font-medium text-slate-800">No {label} application is registered yet.</p>
      <p className="mt-1">
        Register one under <a className="underline" href="#/applications">Applications</a> (choose the kind "{label}"), create a credential, then come back here to manage it.
      </p>
      <a className="btn btn-primary mt-3 inline-block" href="#/applications" data-testid={`register-${kind}-application`}>
        Register a {label} application
      </a>
    </EmptyState>
  );
}

export function LoadGate<T>({ state, children }: { state: { data: T | null; error: unknown; loading: boolean; reload: () => Promise<void> | void }; children: (d: T) => ReactNode }) {
  if (state.data !== null && state.data !== undefined) return <>{children(state.data)}</>;
  if (state.error) return <LoadFailed error={state.error} onRetry={() => void state.reload()} />;
  return <Loading />;
}

/** Keeps a failing section (e.g. a chunk that cannot be loaded) from taking the whole panel down. */
export class SectionBoundary extends Component<{ children: ReactNode; resetKey: string }, { failed: boolean; message: string }> {
  state = { failed: false, message: '' };
  static getDerivedStateFromError(e: unknown) {
    return { failed: true, message: e instanceof Error ? e.message : 'unknown error' };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false, message: '' });
  }
  componentDidCatch(_e: Error, _i: ErrorInfo) {
    /* shown below; the panel keeps working */
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" data-testid="section-failed">
        This section could not be displayed ({this.state.message}). Reload the page; if it keeps failing, the panel build may be out of date.
      </div>
    );
  }
}

import type { Store } from '../database/mongo';

/**
 * Read-only combined view of the long-running work that is not a privileged job: upgrade runs,
 * restore runs, SSH operations, staged network changes and backups. Each keeps its own collection
 * and state machine; this only reads them side by side (UI-14). Nothing here starts or changes a run.
 */

export type RunKind = 'update' | 'restore' | 'ssh' | 'network' | 'backup';

export interface RunRow {
  kind: RunKind;
  id: string;
  title: string;
  state: string;
  active: boolean;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  /** The admin panel page that owns the run. */
  page: string;
}

const iso = (d: unknown): string | null => (d instanceof Date ? d.toISOString() : typeof d === 'string' ? d : null);
const short = (s: unknown, n = 300): string | null => (typeof s === 'string' && s ? s.slice(0, n) : null);

type Doc = Record<string, unknown> & { _id: unknown };

const SOURCES: {
  kind: RunKind;
  collection: string;
  sortField: string;
  active: (d: Doc) => boolean;
  page: string;
  map: (d: Doc) => { title: string; state: string; start: unknown; end: unknown; error: unknown };
}[] = [
  {
    kind: 'update',
    collection: 'update_runs',
    sortField: 'created_at',
    active: (d) => d.active_lock === true,
    page: 'updates',
    map: (d) => ({ title: `${String(d.kind ?? 'upgrade')}: ${String(d.from_version ?? '?')} to ${String(d.to_version ?? '?')}`, state: String(d.state), start: d.created_at, end: d.finished_at, error: d.error }),
  },
  {
    kind: 'restore',
    collection: 'restore_runs',
    sortField: 'created_at',
    active: (d) => d.active_lock === true,
    page: 'backups',
    map: (d) => ({ title: `${String(d.mode ?? 'restore')} of backup ${String(d.backup_id ?? '?')}`, state: String(d.state), start: d.created_at, end: d.finished_at, error: d.error }),
  },
  {
    kind: 'ssh',
    collection: 'ssh_operations',
    sortField: 'started_at',
    active: (d) => d.active === true,
    page: 'ssh',
    map: (d) => ({ title: `SSH ${String(d.kind ?? 'operation').replace(/_/g, ' ')} (${String(d.user ?? '')})`, state: String(d.state), start: d.started_at, end: d.confirmed_at ?? d.rolled_back_at ?? null, error: d.error }),
  },
  {
    kind: 'network',
    collection: 'net_changes',
    sortField: 'created_at',
    active: (d) => d.active_lock === true,
    page: 'network',
    map: (d) => ({ title: `Network change (${String(d.kind ?? '')}): ${String(d.summary ?? '')}`, state: String(d.state), start: d.created_at, end: d.finished_at, error: d.error }),
  },
  {
    kind: 'backup',
    collection: 'backup_jobs',
    sortField: 'started_at',
    active: (d) => d.state === 'running',
    page: 'backups',
    map: (d) => ({ title: `Backup (${String(d.kind ?? 'manual')})`, state: String(d.state), start: d.started_at, end: d.finished_at, error: d.error }),
  },
];

export async function combinedRuns(store: Store, opts: { limit?: number; kinds?: RunKind[] } = {}): Promise<RunRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  const rows: RunRow[] = [];
  await Promise.all(
    SOURCES.filter((s) => !opts.kinds || opts.kinds.includes(s.kind)).map(async (s) => {
      const docs = (await store
        .col<Doc>(s.collection as never)
        .find({} as never, { sort: { [s.sortField]: -1 }, limit, projection: { steps: 0, components: 0, evidence: 0, preview: 0, spec_redacted: 0, checks: 0, result: 0, drain: 0 } })
        .toArray()) as Doc[];
      for (const d of docs) {
        const m = s.map(d);
        const start = iso(m.start);
        if (!start) continue;
        rows.push({
          kind: s.kind,
          id: String(d._id),
          title: m.title,
          state: m.state,
          active: s.active(d),
          startedAt: start,
          finishedAt: iso(m.end),
          error: short(m.error),
          page: s.page,
        });
      }
    }),
  );
  rows.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  return rows.slice(0, limit);
}

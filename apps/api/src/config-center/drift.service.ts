import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { p15col } from '../security/p15-security';
import { DRIFT_STATES, allConfigSets, findFileSet, type DriftState } from './sets';

/**
 * Configuration drift (ADR-80). The privileged helper compares every managed file with its baseline
 * (installer state, applied Asterisk revision, or an owner acceptance) and writes
 * `<opsDir>/p15/drift.json`; this module reads that root-owned file (size capped, schema checked,
 * ids validated) and keeps the latest state per file in `configuration_drift`.
 */

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
const Str = (n: number) => z.string().max(n);

export const DriftFileSchema = z.object({
  v: z.literal(1),
  at: Str(40),
  trigger: z.enum(['timer', 'job', 'installer']),
  asterisk: z.object({ appliedRevision: z.number().int().nullable(), appliedPjsipSha256: Sha.nullable(), appliedDialplanSha256: Sha.nullable() }),
  files: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9_.]{3,60}$/),
        path: Str(300),
        exists: z.boolean(),
        symlink: z.boolean(),
        sha256: Sha.nullable(),
        size: z.number().int().min(0).nullable(),
        mode: Str(8).nullable(),
        owner: Str(80).nullable(),
        mtime: Str(40).nullable(),
        marker: z.boolean(),
        secret: z.boolean(),
        baseline: z.object({ sha256: Sha, source: z.enum(['installer', 'applied_revision', 'owner_accept']), at: Str(40) }).nullable(),
        state: z.enum(DRIFT_STATES as [DriftState, ...DriftState[]]),
        extra: z.array(z.object({ path: Str(300), sha256: Sha })).max(50).optional(),
        preview: z.object({ lines: z.array(z.string().transform((x) => x.slice(0, 400))).max(200), truncated: z.boolean() }).optional(),
      }),
    )
    .max(120),
});
export type DriftFile = z.infer<typeof DriftFileSchema>;

const MAX_BYTES = 2_097_152;

export async function readDriftFile(opsDir: string): Promise<DriftFile | null> {
  const file = join(opsDir, 'p15', 'drift.json');
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const p = DriftFileSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
    return p.success ? p.data : null;
  } catch {
    return null;
  }
}

export interface DriftRow {
  _id: string;
  path: string;
  state: DriftState;
  scanned_at: Date;
  current?: { exists: boolean; sha256: string | null; size: number | null; mode: string | null; owner: string | null; mtime: string | null; symlink: boolean; marker: boolean };
  baseline?: { sha256: string; source: string; at: string; by?: string } | null;
  preview?: { lines: string[]; truncated: boolean } | null;
  history?: { at: Date; state: DriftState; accepted_by?: string; note?: string; sha256?: string | null }[];
  accepted_note?: string;
  extra?: { path: string; sha256: string }[];
  secret?: boolean;
}

export interface DriftView {
  scannedAt: string | null;
  ageSeconds: number | null;
  stale: boolean;
  counts: Record<DriftState, number>;
  files: (DriftFile['files'][number] & { setId: string; acceptedAt: string | null; acceptedBy: string | null; history: { at: string; state: DriftState }[] })[];
}

/** A scan older than this is shown as stale (the timer runs hourly). */
export const DRIFT_STALE_SECONDS = 3 * 3600;

export class DriftService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly opsDir: string,
    private readonly now: () => Date,
    private readonly log: (l: 'warn' | 'error', m: string) => void,
  ) {}

  private col() {
    return p15col<DriftRow>(this.store, 'configuration_drift');
  }

  /** Reads drift.json and stores one row per managed file; audits new drift and cleared drift. */
  async ingest(): Promise<number> {
    const f = await readDriftFile(this.opsDir);
    if (!f) return 0;
    const scannedAt = new Date(f.at);
    if (Number.isNaN(scannedAt.getTime())) return 0;
    const known = new Set(allConfigSets().flatMap((s) => s.fileIds));
    let n = 0;
    for (const file of f.files) {
      if (!known.has(file.id)) continue; // ids come from the registry; anything else is ignored
      const prev = await this.col().findOne({ _id: file.id });
      const history = [...(prev?.history ?? [])];
      if (!prev || prev.state !== file.state) {
        history.push({ at: scannedAt, state: file.state });
        while (history.length > 20) history.shift();
      }
      await this.col().updateOne(
        { _id: file.id },
        {
          $set: {
            path: file.path,
            state: file.state,
            scanned_at: scannedAt,
            current: { exists: file.exists, sha256: file.sha256, size: file.size, mode: file.mode, owner: file.owner, mtime: file.mtime, symlink: file.symlink, marker: file.marker },
            baseline: file.baseline,
            preview: file.secret ? null : (file.preview ?? null),
            history,
            secret: file.secret,
            ...(file.extra ? { extra: file.extra } : {}),
          },
        },
        { upsert: true },
      );
      n++;
      const bad = (s: DriftState | undefined) => s === 'drifted' || s === 'missing' || s === 'unmanaged_extra';
      if (bad(file.state) && !bad(prev?.state)) {
        await this.audit.append({ actorType: 'system', action: 'config.drift.detected', result: 'success', targetType: 'managed_file', targetId: file.id, details: { state: file.state, path: file.path } }).catch((e) => this.log('warn', `audit drift failed: ${String(e)}`));
      } else if (!bad(file.state) && bad(prev?.state)) {
        await this.audit.append({ actorType: 'system', action: 'config.drift.cleared', result: 'success', targetType: 'managed_file', targetId: file.id, details: { state: file.state } }).catch(() => undefined);
      }
    }
    return n;
  }

  async view(): Promise<DriftView> {
    const rows = await this.col().find({}).toArray();
    const f = await readDriftFile(this.opsDir);
    const byId = new Map(f?.files.map((x) => [x.id, x]));
    const counts = Object.fromEntries(DRIFT_STATES.map((s) => [s, 0])) as Record<DriftState, number>;
    const files: DriftView['files'] = [];
    let newest: Date | null = null;
    for (const r of rows) {
      const set = findFileSet(r._id);
      if (!set) continue;
      counts[r.state]++;
      if (!newest || r.scanned_at > newest) newest = new Date(r.scanned_at);
      const live = byId.get(r._id);
      const accepted = [...(r.history ?? [])].reverse().find((h) => h.accepted_by);
      files.push({
        id: r._id,
        path: r.path,
        exists: r.current?.exists ?? false,
        symlink: r.current?.symlink ?? false,
        sha256: r.current?.sha256 ?? null,
        size: r.current?.size ?? null,
        mode: r.current?.mode ?? null,
        owner: r.current?.owner ?? null,
        mtime: r.current?.mtime ?? null,
        marker: r.current?.marker ?? false,
        secret: set.secretIds.includes(r._id),
        baseline: r.baseline && ['installer', 'applied_revision', 'owner_accept'].includes(r.baseline.source) ? (r.baseline as never) : null,
        state: r.state,
        ...(r.extra ? { extra: r.extra } : {}),
        ...(set.secretIds.includes(r._id) ? {} : r.preview ? { preview: r.preview } : live?.preview ? { preview: live.preview } : {}),
        setId: set.id,
        acceptedAt: accepted ? new Date(accepted.at).toISOString() : null,
        acceptedBy: accepted?.accepted_by ?? null,
        history: (r.history ?? []).map((h) => ({ at: new Date(h.at).toISOString(), state: h.state })),
      });
    }
    files.sort((a, b) => a.id.localeCompare(b.id));
    const age = newest ? Math.max(0, Math.round((this.now().getTime() - newest.getTime()) / 1000)) : null;
    return { scannedAt: newest ? newest.toISOString() : null, ageSeconds: age, stale: age === null || age > DRIFT_STALE_SECONDS, counts, files };
  }

  async summary(): Promise<{ drifted: number; missing: number; scannedAt: string | null } | null> {
    const v = await this.view();
    if (!v.scannedAt) return null;
    return { drifted: v.counts.drifted + v.counts.unmanaged_extra, missing: v.counts.missing, scannedAt: v.scannedAt };
  }

  async noteAccepted(fileId: string, by: string, note: string): Promise<void> {
    const row = await this.col().findOne({ _id: fileId });
    if (!row) return;
    const history = [...(row.history ?? []), { at: this.now(), state: 'in_sync' as DriftState, accepted_by: by, note: note.slice(0, 300), sha256: row.current?.sha256 ?? null }];
    while (history.length > 20) history.shift();
    await this.col().updateOne({ _id: fileId }, { $set: { history, accepted_note: note.slice(0, 300) } });
  }

  async row(fileId: string): Promise<DriftRow | null> {
    return this.col().findOne({ _id: fileId });
  }
}

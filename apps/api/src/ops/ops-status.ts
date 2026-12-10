import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { BackupMeta } from './model';

/**
 * Root-written status files (ADR-49). Long operations run as detached systemd units that write
 * JSON progress files in <dir>/status; the API only reads them. The files are untrusted input:
 * ids are validated before a path is built, size is bounded and the content is schema-checked.
 */

export const OpsStatus = z.object({
  v: z.literal(1),
  id: z.string(),
  op: z.enum(['backup', 'verify', 'restore', 'stage', 'upgrade', 'rollback']),
  state: z.enum(['running', 'succeeded', 'failed']),
  step: z.string().max(80).nullable(),
  steps: z.array(z.object({ name: z.string().max(80), state: z.enum(['running', 'ok', 'failed', 'skipped']), at: z.string() })).max(50),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  error: z.string().max(500).nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  seq: z.number().int(),
  /** Ids and scopes written when the run started (never secrets); lets the API rebuild a run whose database was replaced. */
  meta: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type OpsStatusT = z.infer<typeof OpsStatus>;

export interface ReleasesIndex {
  current: string | null;
  previous: string | null;
  available: { dir: string; version: string; deployedAt: string | null }[];
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{3,80}$/;
const MAX_BYTES = 1_048_576;

export class OpsStatusReader {
  constructor(
    readonly dir: string,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private async readJson(file: string): Promise<unknown | null> {
    try {
      const st = await stat(file);
      if (!st.isFile() || st.size > MAX_BYTES) return null;
      return JSON.parse(await readFile(file, 'utf8')) as unknown;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log('warn', `ops status file ${file} is unreadable: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  async read(id: string): Promise<OpsStatusT | null> {
    if (!ID_RE.test(id)) return null;
    const raw = await this.readJson(join(this.dir, 'status', `${id}.json`));
    if (raw === null) return null;
    const p = OpsStatus.safeParse(raw);
    if (!p.success) {
      this.log('warn', `ops status ${id} does not match the schema`);
      return null;
    }
    return p.data;
  }

  /** Backups the helper sees plus the ids it removed (pruned or deleted); null when the index does not exist yet. */
  async backupsIndexFull(): Promise<{ backups: BackupMeta[]; removed: { id: string; reason: 'pruned' | 'deleted'; removedAt: string }[] } | null> {
    const raw = await this.readJson(join(this.dir, 'backups.json'));
    if (raw === null) return null;
    const removedRaw = raw && typeof raw === 'object' && Array.isArray((raw as { removed?: unknown }).removed) ? (raw as { removed: unknown[] }).removed : [];
    const removed: { id: string; reason: 'pruned' | 'deleted'; removedAt: string }[] = [];
    for (const r of removedRaw) {
      const o = r as { id?: unknown; reason?: unknown; removedAt?: unknown };
      if (typeof o?.id === 'string' && /^bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/.test(o.id)) removed.push({ id: o.id, reason: o.reason === 'deleted' ? 'deleted' : 'pruned', removedAt: typeof o.removedAt === 'string' ? o.removedAt : '' });
    }
    return { backups: await this.backupsIndex(), removed };
  }

  async backupsIndex(): Promise<BackupMeta[]> {
    const raw = await this.readJson(join(this.dir, 'backups.json'));
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { backups?: unknown }).backups) ? (raw as { backups: unknown[] }).backups : [];
    const out: BackupMeta[] = [];
    for (const m of list) {
      if (!m || typeof m !== 'object') continue;
      const o = m as Partial<BackupMeta>;
      if (typeof o.id === 'string' && /^bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/.test(o.id) && typeof o.sha256 === 'string' && typeof o.bytes === 'number') out.push(o as BackupMeta);
    }
    return out;
  }

  async releases(): Promise<ReleasesIndex | null> {
    const raw = (await this.readJson(join(this.dir, 'releases.json'))) as Partial<ReleasesIndex> | null;
    if (!raw || typeof raw !== 'object') return null;
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const available = Array.isArray(raw.available) ? raw.available.filter((a) => a && typeof a.dir === 'string' && typeof a.version === 'string').map((a) => ({ dir: a.dir, version: a.version, deployedAt: str(a.deployedAt) })) : [];
    return { current: str(raw.current), previous: str(raw.previous), available };
  }

  /** Status files of the given operations that are running or finished within `withinMs` (newest first). */
  async list(ops: OpsStatusT['op'][], withinMs: number, now = Date.now()): Promise<OpsStatusT[]> {
    let names: string[];
    try {
      names = await readdir(join(this.dir, 'status'));
    } catch {
      return [];
    }
    const out: OpsStatusT[] = [];
    for (const n of names) {
      const m = /^(.+)\.json$/.exec(n);
      if (!m || !ID_RE.test(m[1]!)) continue;
      const st = await this.read(m[1]!);
      if (!st || !ops.includes(st.op)) continue;
      const t = Date.parse(st.finishedAt ?? st.startedAt);
      if (st.state === 'running' || now - t <= withinMs) out.push(st);
    }
    return out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  }

  firewall(): Promise<unknown | null> {
    return this.readJson(join(this.dir, 'firewall.json'));
  }
  backupConfig(): Promise<unknown | null> {
    return this.readJson(join(this.dir, 'backup-config.json'));
  }

  /** Manifests copied from the inbox by the helper after it verified them: [{version, raw, sig}]. */
  async inboxManifests(): Promise<{ version: string; raw: Buffer; sig: string }[]> {
    const dir = join(this.dir, 'releases');
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: { version: string; raw: Buffer; sig: string }[] = [];
    for (const n of names) {
      const m = /^([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})\.manifest\.json$/.exec(n);
      if (!m) continue;
      try {
        const raw = await readFile(join(dir, n));
        const sig = (await readFile(join(dir, `${m[1]}.manifest.json.sig`), 'utf8')).trim();
        if (raw.length <= 262_144 && sig.length <= 200) out.push({ version: m[1]!, raw, sig });
      } catch {
        /* incomplete pair: ignored */
      }
    }
    return out;
  }
}

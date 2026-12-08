import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db';

const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// Arbitrary constant: serializes concurrent migration runs (installer + manual run).
const MIGRATION_LOCK_KEY = 7_340_001;

export interface MigrationFile {
  version: string;
  name: string;
  checksum: string;
  sql: string;
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

export function checksumOf(sql: string): string {
  // Normalize line endings so a Windows checkout cannot change the checksum.
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

export async function loadMigrations(dir: string): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const m = FILE_PATTERN.exec(entry);
    if (!m) throw new MigrationError(`Invalid migration file name: ${entry}`);
    const [, version, name] = m as unknown as [string, string, string];
    if (seen.has(version)) throw new MigrationError(`Duplicate migration version ${version}`);
    seen.add(version);
    const sql = await readFile(join(dir, entry), 'utf8');
    files.push({ version, name, checksum: checksumOf(sql), sql });
  }
  return files;
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Applies pending migrations, each in its own transaction.
 * Refuses to run when an applied migration was edited (checksum mismatch) or when the
 * database contains a migration this release does not know (database is newer than code).
 */
export async function migrate(db: Db, dir: string): Promise<MigrateResult> {
  const files = await loadMigrations(dir);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      name       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);

  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  const known = new Map(files.map((f) => [f.version, f]));
  const existing = await db.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version',
  );
  for (const row of existing.rows) {
    const file = known.get(row.version);
    if (!file) {
      throw new MigrationError(
        `Database has migration ${row.version} which this release does not contain; refusing to run (database is newer than code).`,
      );
    }
    if (file.checksum !== row.checksum) {
      throw new MigrationError(
        `Migration ${row.version}_${file.name} was modified after being applied (checksum mismatch). Applied migrations are immutable; add a new migration instead.`,
      );
    }
  }

  for (const file of files) {
    const done = await db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
      // Re-check inside the lock: another runner may have applied it meanwhile.
      const r = await tx.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file.version]);
      if (r.rowCount > 0) return false;
      await tx.exec(file.sql);
      await tx.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
        file.version,
        file.name,
        file.checksum,
      ]);
      return true;
    });
    (done ? applied : alreadyApplied).push(`${file.version}_${file.name}`);
  }
  return { applied, alreadyApplied };
}

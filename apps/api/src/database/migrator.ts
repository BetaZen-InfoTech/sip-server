import { hostname } from 'node:os';
import type { Store } from './mongo';
import { MIGRATIONS, type Migration } from './migrations';

/**
 * Applies schema migrations once, in order (DB-01).
 *  - A lease document in `schema_migrations` serializes concurrent runners (installer + service).
 *  - A database that already has migrations this code does not know is refused (it is newer than
 *    the code; running would be a downgrade).
 *  - Migrations are idempotent, so one interrupted half-way is simply applied again.
 */
export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

interface MigrationDoc {
  _id: string;
  description?: string;
  applied_at?: Date;
  holder?: string;
  expires_at?: Date;
}

const LOCK_ID = '@lock';
const LEASE_MS = 5 * 60_000;

async function acquireLock(store: Store, holder: string): Promise<void> {
  const col = store.col<MigrationDoc>('schema_migrations');
  const deadline = Date.now() + 60_000;
  for (;;) {
    const now = new Date();
    try {
      const r = await col.findOneAndUpdate(
        { _id: LOCK_ID, $or: [{ expires_at: { $lte: now } }, { holder }] },
        { $set: { holder, expires_at: new Date(now.getTime() + LEASE_MS) } },
        { upsert: true, returnDocument: 'after' },
      );
      if (r?.holder === holder) return;
    } catch (err) {
      // Upsert raced with a live lease held by someone else (duplicate _id): wait and retry.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
    if (Date.now() > deadline) throw new MigrationError('another migration run holds the lock');
    await new Promise((r) => setTimeout(r, 500));
  }
}

export async function migrationState(
  store: Store,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<{ applied: string[]; pending: string[]; unknown: string[] }> {
  const docs = await store
    .col<MigrationDoc>('schema_migrations')
    .find({ _id: { $ne: LOCK_ID } })
    .toArray();
  const applied = docs.map((d) => d._id).sort();
  const known = new Set(migrations.map((m) => m.id));
  return {
    applied,
    pending: migrations.map((m) => m.id).filter((id) => !applied.includes(id)),
    unknown: applied.filter((id) => !known.has(id)),
  };
}

export async function migrate(
  store: Store,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<{ applied: string[]; alreadyApplied: string[] }> {
  const holder = `${hostname()}:${process.pid}:${Math.random().toString(36).slice(2)}`;
  await acquireLock(store, holder);
  try {
    const state = await migrationState(store, migrations);
    if (state.unknown.length) {
      throw new MigrationError(`database has migrations unknown to this release (${state.unknown.join(', ')}); refusing to downgrade`);
    }
    const applied: string[] = [];
    for (const m of migrations) {
      if (state.applied.includes(m.id)) continue;
      try {
        await m.up(store.db);
      } catch (err) {
        throw new MigrationError(`migration ${m.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      await store
        .col<MigrationDoc>('schema_migrations')
        .insertOne({ _id: m.id, description: m.description, applied_at: new Date() });
      applied.push(m.id);
    }
    return { applied, alreadyApplied: state.applied };
  } finally {
    await store.col<MigrationDoc>('schema_migrations').deleteOne({ _id: LOCK_ID, holder });
  }
}

/** Production start-up check: the service never migrates itself; the installer does. */
export async function assertSchemaCurrent(store: Store): Promise<void> {
  const s = await migrationState(store);
  if (s.unknown.length) throw new MigrationError(`database is newer than this release (${s.unknown.join(', ')})`);
  if (s.pending.length) throw new MigrationError(`pending migrations: ${s.pending.join(', ')} (run: betazen-sip migrate)`);
}

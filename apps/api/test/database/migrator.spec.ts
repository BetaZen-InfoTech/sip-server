import { PGlite } from '@electric-sql/pglite';
import { mkdtemp, writeFile, copyFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, MigrationError } from '../../src/database/migrator';
import { MIGRATIONS_DIR, PGliteDb } from '../support/pglite-db';

async function copyMigrations(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bz-mig-'));
  for (const f of await readdir(MIGRATIONS_DIR)) await copyFile(join(MIGRATIONS_DIR, f), join(dir, f));
  return dir;
}

describe('migrator (DB-01)', () => {
  let db: PGliteDb;
  beforeEach(async () => {
    db = new PGliteDb(await PGlite.create());
  });
  afterEach(async () => db.close());

  it('applies all migrations on a fresh database and is idempotent on re-run', async () => {
    const first = await migrate(db, MIGRATIONS_DIR);
    expect(first.applied).toContain('0001_security_foundation');
    const second = await migrate(db, MIGRATIONS_DIR);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toContain('0001_security_foundation');
  });

  it('refuses to run when an applied migration was edited', async () => {
    const dir = await copyMigrations();
    await migrate(db, dir);
    await writeFile(join(dir, '0001_security_foundation.sql'), '-- tampered\nSELECT 1;');
    await expect(migrate(db, dir)).rejects.toThrow(/checksum mismatch/);
  });

  it('refuses to run when the database is newer than the code', async () => {
    const dir = await copyMigrations();
    await writeFile(join(dir, '9999_future.sql'), 'CREATE TABLE future_thing (id int);');
    await migrate(db, dir);
    await expect(migrate(db, MIGRATIONS_DIR)).rejects.toBeInstanceOf(MigrationError);
  });

  it('rolls back a failing migration completely', async () => {
    const dir = await copyMigrations();
    await writeFile(join(dir, '0900_broken.sql'), 'CREATE TABLE half_done (id int); SELECT * FROM no_such_table;');
    await expect(migrate(db, dir)).rejects.toThrow();
    const t = await db.query("SELECT to_regclass('public.half_done') AS t");
    expect(t.rows[0]).toEqual({ t: null });
    const v = await db.query("SELECT 1 FROM schema_migrations WHERE version = '0900'");
    expect(v.rowCount).toBe(0);
  });

  it('enforces the single-owner constraint (SEC-01)', async () => {
    await migrate(db, MIGRATIONS_DIR);
    await db.query("INSERT INTO owner_account (email, password_hash) VALUES ('a@example.com', 'x')");
    await expect(
      db.query("INSERT INTO owner_account (email, password_hash) VALUES ('b@example.com', 'x')"),
    ).rejects.toThrow();
    await expect(
      db.query("INSERT INTO owner_account (singleton, email, password_hash) VALUES (false, 'c@example.com', 'x')"),
    ).rejects.toThrow();
  });

  it('makes audit_logs append-only (SEC-12)', async () => {
    await migrate(db, MIGRATIONS_DIR);
    await db.query(
      "INSERT INTO audit_logs (actor_type, action, result, prev_hash, hash) VALUES ('system', 'test.event', 'success', 'GENESIS', 'h1')",
    );
    await expect(db.query("UPDATE audit_logs SET result = 'failure'")).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
  });
});

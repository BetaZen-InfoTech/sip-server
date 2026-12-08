import { PGlite, type Transaction } from '@electric-sql/pglite';
import { join } from 'node:path';
import type { Db, Queryable, QueryResult } from '../../src/database/db';
import { migrate } from '../../src/database/migrator';

/**
 * Test database: PGlite is the real PostgreSQL engine compiled to WASM, so tests execute the
 * exact production SQL (constraints, triggers, plpgsql) without a local PostgreSQL server.
 * This is test infrastructure only; production uses PgDb.
 */
export class PGliteDb implements Db {
  /** Number of open transactions. PGlite has one connection, so root access during one would hang. */
  private openTx = 0;

  constructor(readonly pg: PGlite) {}

  private assertNotInsideTransaction(sql: string): void {
    if (this.openTx > 0) {
      throw new Error(
        `Root connection used while a transaction is open (would deadlock; pass the transaction instead): ${sql.slice(0, 80)}`,
      );
    }
  }

  async query<T>(sql: string, params: readonly unknown[] = []): Promise<QueryResult<T>> {
    this.assertNotInsideTransaction(sql);
    const r = await this.pg.query<T>(sql, params as unknown[]);
    return { rows: r.rows, rowCount: r.rows.length > 0 ? r.rows.length : (r.affectedRows ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.assertNotInsideTransaction(sql);
    await this.pg.exec(sql);
  }

  async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    this.assertNotInsideTransaction('BEGIN');
    this.openTx++;
    try {
      return await this.runTransaction(fn);
    } finally {
      this.openTx--;
    }
  }

  private async runTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.pg.transaction(async (tx: Transaction) =>
      fn({
        async query<R>(sql: string, params: readonly unknown[] = []) {
          const r = await tx.query<R>(sql, params as unknown[]);
          return { rows: r.rows, rowCount: r.rows.length > 0 ? r.rows.length : (r.affectedRows ?? 0) };
        },
        async exec(sql: string) {
          await tx.exec(sql);
        },
      }),
    );
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}

export const MIGRATIONS_DIR = join(__dirname, '..', '..', '..', '..', 'database', 'migrations');

/** Fresh in-memory database with all migrations applied. */
export async function createTestDb(): Promise<PGliteDb> {
  const db = new PGliteDb(await PGlite.create());
  await migrate(db, MIGRATIONS_DIR);
  return db;
}

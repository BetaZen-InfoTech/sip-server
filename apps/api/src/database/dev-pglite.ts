import type { Db, Queryable, QueryResult } from './db';

/**
 * DEVELOPMENT ONLY: embedded PostgreSQL (PGlite, WASM) persisted in a local directory, so the
 * admin panel can be run and tested live on a workstation without installing PostgreSQL.
 * Refused in production by loadConfig(). PGlite is a devDependency and is not shipped.
 */
export async function openDevPglite(dir: string): Promise<Db> {
  // Indirect import keeps the dependency out of the production bundle's static graph.
  const { PGlite } = (await import('@electric-sql/pglite')) as typeof import('@electric-sql/pglite');
  const pg = await PGlite.create(dir);
  let openTx = 0;
  const map = <T>(r: { rows: T[]; affectedRows?: number }): QueryResult<T> => ({
    rows: r.rows,
    rowCount: r.rows.length > 0 ? r.rows.length : (r.affectedRows ?? 0),
  });
  const guard = (sql: string) => {
    if (openTx > 0) throw new Error(`root connection used inside a transaction: ${sql.slice(0, 60)}`);
  };
  return {
    async query<T>(sql: string, params: readonly unknown[] = []) {
      guard(sql);
      return map(await pg.query<T>(sql, params as unknown[]));
    },
    async exec(sql: string) {
      guard(sql);
      await pg.exec(sql);
    },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      guard('BEGIN');
      openTx++;
      try {
        return await pg.transaction(async (tx) =>
          fn({
            async query<R>(sql: string, params: readonly unknown[] = []) {
              return map(await tx.query<R>(sql, params as unknown[]));
            },
            async exec(sql: string) {
              await tx.exec(sql);
            },
          }),
        );
      } finally {
        openTx--;
      }
    },
    async close() {
      await pg.close();
    },
  };
}

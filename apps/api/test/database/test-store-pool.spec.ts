import type { Db } from 'mongodb';
import { createFullyMigratedTestStore, createTestStore, type TestStore } from '../support/mongo-db';

/**
 * Guard for the database pool in test/support/mongo-db.ts: a reused database must look exactly like
 * one that migrate() has just built, whatever the previous test did to it.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Times, random ids and the migrator's lease holder differ between two real migrations as well. */
function normalise(v: unknown, key = ''): unknown {
  if (v instanceof Date) return '<date>';
  if (key === 'holder') return '<holder>';
  if (typeof v === 'string') return UUID.test(v) ? '<uuid>' : v;
  if (Array.isArray(v)) return v.map((x) => normalise(x));
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normalise(x, k)]));
  return v;
}

async function snapshot(db: Db): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const infos = (await db.listCollections({}, { nameOnly: false }).toArray()).filter((c) => !c.name.startsWith('system.'));
  for (const c of infos.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const indexes = (await db.collection(c.name).indexes()).sort((a, b) => (String(a.name) < String(b.name) ? -1 : 1));
    const docs = (await db.collection(c.name).find({}).toArray()).map((d) => JSON.stringify(normalise(d))).sort();
    out[c.name] = { type: c.type, options: c.options, indexes, docs };
  }
  return out;
}

describe('test database pool', () => {
  let real: TestStore;
  let expected: Record<string, unknown>;
  const open: TestStore[] = [];
  const take = async () => {
    const s = await createTestStore();
    open.push(s);
    return s;
  };
  beforeAll(async () => {
    real = await createFullyMigratedTestStore();
    expected = await snapshot(real.db);
  }, 600_000);
  afterEach(async () => {
    await Promise.all(open.splice(0).map((s) => s.close()));
  }, 120_000);
  afterAll(async () => real?.close(), 120_000);

  it('gives back a used database exactly as migrate() leaves a new one', async () => {
    expect(Object.keys(expected).length).toBeGreaterThan(50);
    // The pool is shared by all jest workers: another one may take the database between close() and take(). Then try again.
    let same = false;
    for (let i = 0; !same && i < 20; i++) {
      const first = await take();
      const name = first.db.databaseName;
      for (const c of Object.keys(expected)) await first.db.collection(c).deleteMany({});
      await first.db.collection('counters').insertOne({ _id: 'left-over' } as never);
      await first.db.collection('audit_logs').insertOne({ _id: 'left-over' } as never, { bypassDocumentValidation: true });
      await first.close();
      const again = await take();
      same = again.db.databaseName === name;
      if (same) expect(await snapshot(again.db)).toEqual(expected);
      else await again.close();
    }
    expect(same).toBe(true);
  }, 600_000);

  it('never hands one database to two open stores', async () => {
    const [a, b] = await Promise.all([take(), take()]);
    expect(a!.db.databaseName).not.toBe(b!.db.databaseName);
  }, 600_000);

  it('drops a database whose collections or indexes a test changed', async () => {
    const s = await take();
    const name = s.db.databaseName;
    await s.db.collection('counters').createIndex({ extra: 1 });
    await s.close();
    const names = (await real.client.db('admin').admin().listDatabases({ nameOnly: true })).databases.map((d) => d.name);
    expect(names).not.toContain(name);
  }, 600_000);
});

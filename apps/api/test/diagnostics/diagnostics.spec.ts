import { ALL_TESTS, DIAG_CATEGORIES, DIAG_STATUSES, emptySummary, type DiagContext, type DiagTestDef } from '../../src/diagnostics/catalog';
import { runTests } from '../../src/diagnostics/runner';

/** Diagnostics catalog invariants and the runner's limits (UI-13 companion spec named by TESTING.md). */
const ctx = {} as DiagContext;
const def = (id: string, run: DiagTestDef['run'], extra: Partial<DiagTestDef> = {}): DiagTestDef => ({ id, category: 'api', title: id, critical: false, explanation: `explains ${id}`, run, ...extra }) as DiagTestDef;
const o = { concurrency: 3, testTimeoutMs: 200, runTimeoutMs: 5_000 };

describe('diagnostics catalog', () => {
  it('has unique ids, valid categories and an explanation and title on every test', () => {
    const ids = ALL_TESTS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ALL_TESTS.length).toBeGreaterThanOrEqual(30);
    for (const t of ALL_TESTS) {
      expect(DIAG_CATEGORIES).toContain(t.category);
      expect(t.id).toMatch(/^[a-z0-9_.]+$/);
      expect(t.title.length).toBeGreaterThan(3);
      expect(t.explanation.length).toBeGreaterThan(10);
      expect(typeof t.run).toBe('function');
    }
    for (const c of DIAG_CATEGORIES) expect(ALL_TESTS.some((t) => t.category === c)).toBe(true);
  });

  it('the empty summary counts every status at zero', () => {
    expect(Object.keys(emptySummary()).sort()).toEqual([...DIAG_STATUSES].sort());
    expect(Object.values(emptySummary()).every((n) => n === 0)).toBe(true);
  });
});

describe('diagnostics runner', () => {
  it('keeps catalog order whatever order the tests finish in', async () => {
    const defs = [
      def('t.a', async () => (await new Promise((r) => setTimeout(r, 60)), { status: 'pass', evidence: 'a' })),
      def('t.b', async () => ({ status: 'warn', evidence: 'b' })),
      def('t.c', async () => ({ status: 'blocked', evidence: 'c' })),
    ];
    const r = await runTests(defs, ctx, o);
    expect(r.map((x) => x.id)).toEqual(['t.a', 't.b', 't.c']);
    expect(r.map((x) => x.status)).toEqual(['pass', 'warn', 'blocked']);
  });

  it('a throwing test fails with the message, a slow test times out, neither stops the others', async () => {
    const defs = [
      def('t.throw', async () => { throw new Error('boom'); }),
      def('t.slow', () => new Promise(() => undefined)),
      def('t.ok', async () => ({ status: 'pass', evidence: 'fine' })),
    ];
    const r = await runTests(defs, ctx, { ...o, testTimeoutMs: 100 });
    expect(r[0]).toMatchObject({ status: 'fail' });
    expect(r[0]!.evidence).toContain('boom');
    expect(r[1]).toMatchObject({ status: 'fail' });
    expect(r[1]!.evidence).toContain('timed out');
    expect(r[2]).toMatchObject({ status: 'pass' });
  });

  it('tests that start after the run limit are skipped, and evidence is capped', async () => {
    const defs = [def('t.long', async () => ({ status: 'pass', evidence: 'x'.repeat(2000) })), def('t.late', async () => ({ status: 'pass', evidence: 'late' }))];
    const r = await runTests(defs, ctx, { concurrency: 1, testTimeoutMs: 100, runTimeoutMs: 0 });
    expect(r.every((x) => x.status === 'skipped')).toBe(true);
    const ok = await runTests(defs, ctx, { ...o, concurrency: 1 });
    expect(ok[0]!.evidence.length).toBeLessThanOrEqual(400);
  });
});

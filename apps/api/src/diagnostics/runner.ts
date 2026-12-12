import type { DiagContext, DiagResult, DiagTestDef } from './catalog';

export interface RunnerOptions {
  concurrency: number;
  testTimeoutMs: number;
  runTimeoutMs: number;
}

/** Runs tests with a small pool; each test and the whole run have hard time limits. Results keep catalog order. */
export async function runTests(defs: readonly DiagTestDef[], ctx: DiagContext, o: RunnerOptions): Promise<DiagResult[]> {
  const results: (DiagResult | undefined)[] = new Array<DiagResult | undefined>(defs.length).fill(undefined);
  const deadline = Date.now() + o.runTimeoutMs;
  let next = 0;
  const meta = (d: DiagTestDef) => ({ id: d.id, category: d.category, title: d.title, critical: d.critical, explanation: d.explanation });
  const one = async (i: number) => {
    const d = defs[i]!;
    const started = Date.now();
    if (started >= deadline) {
      results[i] = { ...meta(d), status: 'skipped', evidence: 'the run time limit was reached before this test started', durationMs: 0 };
      return;
    }
    const limit = Math.min(o.testTimeoutMs, Math.max(100, deadline - started));
    let timer: NodeJS.Timeout | undefined;
    try {
      const out = await Promise.race([
        d.run(ctx),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`timed out after ${limit} ms`)), limit);
        }),
      ]);
      results[i] = { ...meta(d), ...out, evidence: out.evidence.slice(0, 400), durationMs: Date.now() - started };
    } catch (e) {
      results[i] = { ...meta(d), status: 'fail', evidence: `the test could not complete: ${e instanceof Error ? e.message.slice(0, 160) : 'error'}`, durationMs: Date.now() - started };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= defs.length) return;
      await one(i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency, defs.length)) }, worker));
  return results as DiagResult[];
}

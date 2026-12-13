/**
 * Everything a harness build has created and not yet closed. A hook that hits its timeout abandons the
 * build half way (the awaited promise keeps running), so the spec never receives `h` and cannot close it.
 * test/support/leak-guard.ts closes whatever is still registered in afterAll, and a build that finishes
 * after that sweep tears itself down (it compares its generation with `sweepGeneration()`).
 */
export const liveHarnesses = new Set<() => Promise<void>>();
/** Resources shared by all tests of one file (the test database pool connection); closed after the harnesses. */
export const fileCleanups = new Set<() => Promise<void>>();
let generation = 0;
export const sweepGeneration = (): number => generation;

export async function closeLeakedHarnesses(): Promise<void> {
  generation++;
  const fns = [...liveHarnesses];
  liveHarnesses.clear();
  await Promise.allSettled(fns.map((f) => f()));
  const shared = [...fileCleanups];
  fileCleanups.clear();
  await Promise.allSettled(shared.map((f) => f()));
}

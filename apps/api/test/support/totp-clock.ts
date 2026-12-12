import { TOTP_STEP_SECONDS, timeStep, totpAt } from '../../src/security/totp';

/**
 * Deterministic TOTP helpers for tests (Phase 13, TST-05).
 *
 * Root cause of the old flakes: tests moved the clock by a fixed 31 s (or used the real clock + 31 s). The server
 * accepts steps -1..+1 and rejects replays (a step at or below the last used one), so a fixed offset lands two steps
 * ahead when the real second is 29 or 59 of a step. These helpers compute the step, never a time offset.
 */

/** A TOTP code that the server accepts at `now` and that was never used before (replay protection). */
export function freshTotp(secret: string, now: () => Date, used: Set<number>): string {
  const at = now();
  let step = timeStep(at);
  // Prefer the current step; fall forward at most one step (still inside the server window) when it was used.
  while (used.has(step) && step < timeStep(at) + 1) step++;
  if (used.has(step)) throw new Error('no unused TOTP step inside the acceptance window; advance the clock first');
  used.add(step);
  return totpAt(secret, new Date(step * TOTP_STEP_SECONDS * 1000 + 1000));
}

/** Moves a fake clock forward to the start of the next unused 30 s step (+1 s) and returns the code for it. */
export function nextTotp(secret: string, clock: { now: Date }, used: Set<number> = new Set()): string {
  let step = timeStep(clock.now) + 1;
  while (used.has(step)) step++;
  clock.now = new Date(step * TOTP_STEP_SECONDS * 1000 + 1000);
  used.add(step);
  return totpAt(secret, clock.now);
}

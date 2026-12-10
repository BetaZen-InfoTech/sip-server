import type { RequestMeta } from '../jobs/job.service';
import type { CallRuntime } from '../telephony/call-runtime';
import { sleep } from './model';

/**
 * Drain before a restore or upgrade: block new outbound calls (the kill switch, which also blocks
 * /v1 originate), then wait for the active calls to end. Inbound calls are not refused; they
 * survive an API restart (runtime reconciliation) and end only if Asterisk restarts.
 */

export class DrainTimeoutError extends Error {
  override readonly name = 'DrainTimeoutError';
  constructor(
    readonly active: number,
    readonly priorOutboundBlocked: boolean,
  ) {
    super(`${active} call(s) are still active after the drain timeout`);
  }
}

export interface DrainOptions {
  calls: Pick<CallRuntime, 'settings' | 'setOutboundBlocked' | 'status'>;
  timeoutS: number;
  force: boolean;
  actorId: string;
  meta: RequestMeta;
  now: () => Date;
  onProgress: (active: number) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /** Poll interval; 5 s in production. */
  pollMs?: number;
}

export async function drainCalls(o: DrainOptions): Promise<{ priorOutboundBlocked: boolean; activeAtStart: number; forced: boolean }> {
  const wait = o.sleep ?? sleep;
  const poll = o.pollMs ?? 5000;
  const prior = (await o.calls.settings()).outboundBlocked;
  await o.calls.setOutboundBlocked(true, o.actorId, o.meta);
  let active = (await o.calls.status()).activeCalls;
  const activeAtStart = active;
  await o.onProgress(active);
  const deadline = o.now().getTime() + o.timeoutS * 1000;
  let waited = 0;
  while (active > 0) {
    // The clock is injectable; the waited total also bounds the loop when a fake clock does not advance.
    if (o.now().getTime() >= deadline || waited >= o.timeoutS * 1000) {
      if (!o.force) throw new DrainTimeoutError(active, prior);
      return { priorOutboundBlocked: prior, activeAtStart, forced: true };
    }
    await wait(poll);
    waited += poll;
    active = (await o.calls.status()).activeCalls;
    await o.onProgress(active);
  }
  return { priorOutboundBlocked: prior, activeAtStart, forced: false };
}

/** Puts the kill switch back to what it was before the drain (never unblocks what the owner had blocked). */
export async function restoreOutbound(calls: Pick<CallRuntime, 'setOutboundBlocked'>, priorBlocked: boolean, actorId: string, meta: RequestMeta): Promise<void> {
  if (!priorBlocked) await calls.setOutboundBlocked(false, actorId, meta);
}

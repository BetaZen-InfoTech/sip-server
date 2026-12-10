import { DrainTimeoutError, drainCalls, restoreOutbound } from '../../src/ops/drain';

function fakeCalls(active: number[]) {
  const state = { blocked: false, polls: 0 };
  return {
    state,
    calls: {
      settings: async () => ({ outboundBlocked: state.blocked }),
      setOutboundBlocked: async (b: boolean) => {
        state.blocked = b;
      },
      status: async () => ({ activeCalls: active[Math.min(state.polls++, active.length - 1)]! }),
    } as never,
  };
}

describe('drain', () => {
  it('blocks outbound, waits until the calls end and remembers the prior setting', async () => {
    const f = fakeCalls([2, 1, 0]);
    const seen: number[] = [];
    const r = await drainCalls({ calls: f.calls, timeoutS: 60, force: false, actorId: 'o', meta: {}, now: () => new Date(), onProgress: async (n) => void seen.push(n), sleep: async () => undefined });
    expect(r).toEqual({ priorOutboundBlocked: false, activeAtStart: 2, forced: false });
    expect(seen).toEqual([2, 1, 0]);
    expect(f.state.blocked).toBe(true);
  });

  it('times out with the prior setting, or proceeds when forced', async () => {
    const f = fakeCalls([3]);
    await expect(drainCalls({ calls: f.calls, timeoutS: 0, force: false, actorId: 'o', meta: {}, now: () => new Date(), onProgress: async () => undefined, sleep: async () => undefined })).rejects.toBeInstanceOf(DrainTimeoutError);
    const g = fakeCalls([3]);
    const r = await drainCalls({ calls: g.calls, timeoutS: 0, force: true, actorId: 'o', meta: {}, now: () => new Date(), onProgress: async () => undefined, sleep: async () => undefined });
    expect(r.forced).toBe(true);
  });

  it('never unblocks what the owner had blocked', async () => {
    const f = fakeCalls([0]);
    f.state.blocked = true;
    const r = await drainCalls({ calls: f.calls, timeoutS: 5, force: false, actorId: 'o', meta: {}, now: () => new Date(), onProgress: async () => undefined, sleep: async () => undefined });
    expect(r.priorOutboundBlocked).toBe(true);
    await restoreOutbound(f.calls, r.priorOutboundBlocked, 'o', {});
    expect(f.state.blocked).toBe(true);
    await restoreOutbound(f.calls, false, 'o', {});
    expect(f.state.blocked).toBe(false);
  });
});

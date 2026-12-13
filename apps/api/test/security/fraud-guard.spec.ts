import { classifyDestination } from '../../src/security/fraud/destination';
import { FraudGuardService } from '../../src/security/fraud/fraud-guard.service';
import { DEFAULT_FRAUD_POLICY, ITU_BLOCKED_PREFIXES, fraudPolicyOf } from '../../src/security/security-model';
import { makeHarness, type Harness } from '../support/call-harness';

describe('destination classes (pure)', () => {
  const p = { ...DEFAULT_FRAUD_POLICY };
  it('allows the home country and refuses the rest by default', () => {
    expect(classifyDestination('+919812345678', p)).toEqual({ ok: true });
    expect(classifyDestination('+442012345678', p)).toMatchObject({ ok: false, reason: 'international_blocked' });
  });
  it('a blocked prefix always wins, even over the allow list and the home country', () => {
    const q = { ...p, international: 'allow_listed' as const, internationalAllow: ['+8', '+979'], blockedPrefixes: ['+979', '+9199'] };
    expect(classifyDestination('+97912345678', q)).toMatchObject({ ok: false, reason: 'destination_blocked', prefix: '+979' });
    expect(classifyDestination('+919912345678', q)).toMatchObject({ ok: false, reason: 'destination_blocked' });
  });
  it('allow-listed countries pass only in allow_listed mode', () => {
    const q = { ...p, internationalAllow: ['+44'] };
    expect(classifyDestination('+442012345678', q).ok).toBe(false);
    expect(classifyDestination('+442012345678', { ...q, international: 'allow_listed' }).ok).toBe(true);
  });
  it('the seeded block list covers the satellite and premium-rate ranges', () => {
    for (const x of ['+870', '+881', '+882', '+883', '+979', '+808']) expect(ITU_BLOCKED_PREFIXES).toContain(x);
    expect(fraudPolicyOf(undefined).blockedPrefixes).toEqual([...ITU_BLOCKED_PREFIXES]);
    expect(fraudPolicyOf({ international: 'allow_listed' }).endpointDefaults.cps).toBe(1);
  });
});

describe('FraudGuardService', () => {
  let h: Harness;
  let clock = Date.parse('2030-06-01T10:00:00Z');
  let simulate: jest.Mock;
  let guard: FraudGuardService;
  const adm = (over: Partial<Parameters<FraudGuardService['admitOutbound']>[0]> = {}) =>
    guard.admitOutbound({ path: 'managed_dial', sessionId: 's1', endpointUsername: 'alice', appId: null, trunkName: 'jio-main', destination: '+919812345678', ...over });

  beforeEach(async () => {
    h = await makeHarness({ start: false });
    clock = Date.parse('2030-06-01T10:00:00Z');
    simulate = jest.fn(async () => ({ rated: { currency: 'INR', amountMicros: 2_000_000 } }));
    guard = new FraudGuardService({ store: h.db, audit: h.ctx.audit, now: () => new Date(clock), hmacKey: Buffer.alloc(32, 7), simulate, currency: async () => 'INR', log: () => undefined });
  }, 120_000); // the harness build runs every migration on a fresh database; slow under CPU load
  afterEach(async () => {
    await h?.close();
  });

  it('refuses blocked and international destinations and records a refusal without the full number', async () => {
    const d = await adm({ destination: '+97912345678' });
    expect(d).toMatchObject({ ok: false, reason: 'destination_blocked', cause: 21 });
    const i = await adm({ destination: '+442012345678', sessionId: 's2' });
    expect(i).toMatchObject({ ok: false, reason: 'international_blocked' });
    guard.recordRefusal({ path: 'managed_dial', sessionId: 's1', endpointUsername: 'alice', appId: null, trunkName: 'jio-main', destination: '+97912345678' }, 'destination_blocked');
    await guard.flush();
    const rows = await h.db.col('fraud_events').find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'destination_blocked', number_prefix: '+97912' });
    expect(JSON.stringify(rows)).not.toContain('+97912345678');
    expect(String(rows[0]!.number_hmac)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('endpoint calls per second: the second call inside the second is refused, the next second is free', async () => {
    expect((await adm()).ok).toBe(true);
    expect(await adm()).toMatchObject({ ok: false, reason: 'endpoint_cps' });
    clock += 1100;
    expect((await adm()).ok).toBe(true);
  });

  it('per-endpoint overrides replace the defaults', async () => {
    await guard.putLimit('endpoint:alice', { cps: 3, maxConcurrent: 2 }, 'owner-1');
    for (let i = 0; i < 3; i++) expect((await adm()).ok).toBe(true);
    expect(await adm()).toMatchObject({ ok: false, reason: 'endpoint_cps' });
    clock += 1100;
    const ok = await adm();
    expect(ok.ok && ok.limits.endpointMaxConcurrent).toBe(2);
    await guard.deleteLimit('endpoint:alice', 'owner-1');
    await expect(guard.deleteLimit('endpoint:alice', 'owner-1')).rejects.toMatchObject({ status: 404 });
  });

  it('override keys and values are validated and subjects must exist', async () => {
    await expect(guard.putLimit('endpoint:nobody', { cps: 2 }, 'owner-1')).rejects.toMatchObject({ status: 404 });
    await expect(guard.putLimit('bogus', { cps: 2 }, 'owner-1')).rejects.toMatchObject({ status: 404 });
    await expect(guard.putLimit('endpoint:alice', { cps: 0 }, 'owner-1')).rejects.toThrow();
    await expect(guard.putLimit('endpoint:alice', { inboundCps: 5 }, 'owner-1')).rejects.toMatchObject({ status: 422 });
    await expect(guard.putLimit('trunk:jio-main', { cps: 5 }, 'owner-1')).rejects.toMatchObject({ status: 422 });
    await expect(guard.putLimit('endpoint:alice', { dailySpend: 'abc' }, 'owner-1')).rejects.toThrow();
  });

  it('inbound trunk rate limit refuses beyond the per-second rate', () => {
    const results = Array.from({ length: 25 }, () => guard.admitInbound('jio-main').ok);
    expect(results.filter(Boolean)).toHaveLength(20);
    clock += 1100;
    expect(guard.admitInbound('jio-main').ok).toBe(true);
  });

  it('spend caps need a cost rate card: saving a cap without one is refused with the trunk named', async () => {
    simulate.mockResolvedValue({ unrated: true, reason: 'no rate card' });
    await expect(guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, globalDailyMicros: 10_000_000 } }, 'owner-1')).rejects.toMatchObject({ status: 422, code: 'spend_needs_cost_card' });
  });

  it('the rate-card gate also probes the international prefixes the policy allows (a +91-only card is not enough)', async () => {
    await h.db.col('sip_trunks').updateOne({ name: 'jio-main' }, { $set: { enabled: true } });
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, international: 'allow_listed', internationalAllow: ['+44'] }, 'owner-1');
    simulate.mockImplementation(async (q: { number: string }) => (q.number.startsWith('+91') ? { rated: { currency: 'INR', amountMicros: 1 } } : { unrated: true, reason: 'no rate' }));
    expect(await guard.unratedTrunks()).toContain('jio-main');
    simulate.mockResolvedValue({ rated: { currency: 'INR', amountMicros: 1 } });
    expect(await guard.unratedTrunks()).not.toContain('jio-main');
  });

  it('spend cap: refuses once the day total reaches the cap; unrated calls are refused while a cap is set', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 5_000_000 } }, 'owner-1');
    const a = { appId: 'app-1', endpointUsername: null };
    expect((await adm({ ...a, sessionId: 'a' })).ok).toBe(true); // 2
    expect((await adm({ ...a, sessionId: 'b' })).ok).toBe(true); // 4 (pending estimates count at once)
    expect((await adm({ ...a, sessionId: 'c' })).ok).toBe(true); // 6 (check is before the add: 4 < 5)
    expect(await adm({ ...a, sessionId: 'd' })).toMatchObject({ ok: false, reason: 'spend_cap_app' });
    simulate.mockResolvedValue({ unrated: true, reason: 'x' });
    expect(await adm({ appId: 'app-2', endpointUsername: null, sessionId: 'e' })).toMatchObject({ ok: false, reason: 'spend_unrated' });
  });

  it('spend cap: release gives back the estimate of a call that was refused after admission', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 5_000_000 } }, 'owner-1');
    const a = { appId: 'app-1', endpointUsername: null };
    for (const id of ['a', 'b', 'c']) expect((await adm({ ...a, sessionId: id })).ok).toBe(true);
    expect(await adm({ ...a, sessionId: 'd' })).toMatchObject({ ok: false, reason: 'spend_cap_app' });
    guard.release('b');
    guard.release('c');
    expect((await adm({ ...a, sessionId: 'e' })).ok).toBe(true);
  });

  it('spend cap: parallel admissions cannot all pass during the rating await (3 of 20 with a 5 unit cap and 2 unit calls)', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 5_000_000 } }, 'owner-1');
    simulate.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { rated: { currency: 'INR', amountMicros: 2_000_000 } };
    });
    const r = await Promise.all(Array.from({ length: 20 }, (_, i) => adm({ appId: 'app-1', endpointUsername: null, sessionId: `p${i}` })));
    expect(r.filter((x) => x.ok)).toHaveLength(3);
  });

  it('spend cap: a refresh does not forget calls admitted before it (they are not rated yet)', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 5_000_000 } }, 'owner-1');
    const a = { appId: 'app-1', endpointUsername: null };
    for (const id of ['a', 'b', 'c']) expect((await adm({ ...a, sessionId: id })).ok).toBe(true);
    clock += 45_000; // past the 30 s refresh, far inside the time the rater needs
    expect(await adm({ ...a, sessionId: 'd' })).toMatchObject({ ok: false, reason: 'spend_cap_app' });
  });

  it('spend cap: a long call that has ended keeps its running cost counted until the rater books it, and is then counted once', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 5_000_000 } }, 'owner-1');
    const a = { appId: 'app-1', endpointUsername: null };
    expect((await adm({ ...a, sessionId: 'long' })).ok).toBe(true); // reserves the 60 s estimate (2 units)
    guard.spend.noteRunning('long', 'app-1', null, 6_000_000); // the watcher saw it run up to 6 units
    clock += 200_000; // the call ended; the rater has not booked it yet (settle time 120 s + interval)
    expect(await adm({ ...a, sessionId: 'next' })).toMatchObject({ ok: false, reason: 'spend_cap_app' });
    // The rater books the leg: the snapshot has it, the reservation must stop counting.
    await h.db.col('usage_records').insertOne({ _id: 'leg:long:c1', kind: 'call_leg', source: 'runtime', session_id: 'long', app_id: 'app-1', occurred_at: new Date(clock), period: '2026-12', quantity: 200, quantity_unit: 'second', status: 'provisional', rating_rev: 0, flags: [], created_at: new Date(clock), updated_at: new Date(clock), rating: { cost: { amount_micros: 6_000_000, currency: 'INR' } } } as never);
    clock += 31_000;
    await guard.spend.ensureFresh();
    expect(guard.spend.spentApp('app-1')).toBe(6_000_000);
    expect(guard.spend.spentApp('app-1', new Set(['x']))).toBe(6_000_000);
  });

  it('spend cap: the watcher excludes the live sessions it prices itself, so they are not counted twice', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 50_000_000 } }, 'owner-1');
    expect((await adm({ appId: 'app-1', endpointUsername: null, sessionId: 'live' })).ok).toBe(true);
    expect(guard.spend.spentApp('app-1')).toBe(2_000_000);
    expect(guard.spend.spentApp('app-1', new Set(['live']))).toBe(0);
  });

  it('a spend cap already reached also stops unrated destinations when unrated calls are allowed', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, appDailyMicros: 3_000_000, refuseUnrated: false } }, 'owner-1');
    const a = { appId: 'app-1', endpointUsername: null };
    expect((await adm({ ...a, sessionId: 'a' })).ok).toBe(true); // 2
    expect((await adm({ ...a, sessionId: 'b' })).ok).toBe(true); // 4: over the cap now
    simulate.mockResolvedValue({ unrated: true, reason: 'x' });
    expect(await adm({ ...a, sessionId: 'c' })).toMatchObject({ ok: false, reason: 'spend_cap_app' });
    expect((await adm({ appId: 'app-2', endpointUsername: null, sessionId: 'd' })).ok).toBe(true); // another app is not capped
  });

  it('fails closed when a dependency throws', async () => {
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, spend: { ...DEFAULT_FRAUD_POLICY.spend, globalDailyMicros: 1_000_000 } }, 'owner-1');
    simulate.mockRejectedValue(new Error('rating down'));
    expect(await adm()).toMatchObject({ ok: false, reason: 'guard_error' });
  });

  it('checkDestination has no side effects (no rate window, no events)', async () => {
    for (let i = 0; i < 5; i++) expect((await guard.checkDestination('+919812345678')).ok).toBe(true);
    expect((await adm()).ok).toBe(true);
    expect(await guard.checkDestination('+97912345678')).toMatchObject({ ok: false, reason: 'destination_blocked' });
  });

  it('policy updates are validated and audited', async () => {
    await expect(guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, homeCountryCode: '91' }, 'owner-1')).rejects.toThrow();
    await expect(guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, extra: 1 }, 'owner-1')).rejects.toThrow();
    await guard.updatePolicy({ ...DEFAULT_FRAUD_POLICY, international: 'allow_listed', internationalAllow: ['+44'] }, 'owner-1');
    expect(await h.db.col('audit_logs').countDocuments({ action: 'security.fraud_policy.updated' })).toBe(1);
    expect((await guard.checkDestination('+442012345678')).ok).toBe(true);
  });
});

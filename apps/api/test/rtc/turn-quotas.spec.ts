import { appendFileSync } from 'node:fs';
import { DEFAULT_RTC_QUOTAS, RtcQuotaService } from '../../src/rtc/rtc-quotas';
import { IceService } from '../../src/rtc/ice.service';
import { makeHarness, type Harness } from '../support/call-harness';

const ENV = ['RTC_PUBLIC_IPV4=203.0.113.7', `TURN_SECRET=${'cd'.repeat(32)}`, 'TURN_ENABLED=1', 'TURN_RELAY_MIN=49152', 'TURN_RELAY_MAX=49999'];

describe('TURN credential quotas (ADR-61)', () => {
  let h: Harness;
  let q: RtcQuotaService;
  let ice: IceService;
  beforeEach(async () => {
    h = await makeHarness({ start: false });
    appendFileSync(h.envFile, `${ENV.join('\n')}\n`);
    q = new RtcQuotaService({ store: h.db, audit: h.ctx.audit, now: () => new Date() });
    ice = new IceService({ store: h.db, audit: h.ctx.audit, jobs: h.ctx.jobs, now: () => new Date(), runtimeEnvFile: h.envFile }, { cacheMs: 0 });
  });
  afterEach(async () => {
    await h.close();
  });

  it('defaults are seeded and partial updates keep the rest', async () => {
    expect(await q.get()).toEqual(DEFAULT_RTC_QUOTAS);
    const next = await q.update({ perVoiceAccountPerHour: 5 }, 'owner-1');
    expect(next).toEqual({ ...DEFAULT_RTC_QUOTAS, perVoiceAccountPerHour: 5 });
    expect(await h.db.col('audit_logs').countDocuments({ action: 'rtc.quotas.updated' })).toBe(1);
  });

  it('rejects unknown fields and out-of-range values', async () => {
    await expect(q.update({ perAllocationKbps: 8 }, 'owner-1')).rejects.toThrow();
    await expect(q.update({ allocationsPerCredential: 99 }, 'owner-1')).rejects.toThrow();
    await expect(q.update({ nope: 1 }, 'owner-1')).rejects.toThrow();
  });

  it('a voice account over its hourly quota gets 429 rate_limited with retryAfter, others are unaffected', async () => {
    await q.update({ perVoiceAccountPerHour: 3 }, 'owner-1');
    const s = { kind: 'voice_account' as const, id: 'va-1' };
    for (let i = 0; i < 3; i++) await ice.issue(s, { appId: 'app-1' });
    await expect(ice.issue(s, { appId: 'app-1' })).rejects.toMatchObject({ status: 429, code: 'rate_limited', extra: { retryAfter: 60 } });
    await expect(ice.issue({ kind: 'voice_account', id: 'va-2' }, { appId: 'app-1' })).resolves.toMatchObject({ iceTransportPolicy: 'all' });
  });

  it('the per-application hourly quota and the unexpired-credential cap apply per application', async () => {
    await q.update({ perAppPerHour: 10, perVoiceAccountPerHour: 50 }, 'owner-1');
    for (let i = 0; i < 10; i++) await ice.issue({ kind: 'voice_account', id: `va-${i}` }, { appId: 'app-1' });
    await expect(ice.issue({ kind: 'voice_account', id: 'va-x' }, { appId: 'app-1' })).rejects.toMatchObject({ status: 429 });
    await expect(ice.issue({ kind: 'voice_account', id: 'va-9' }, { appId: 'app-2' })).resolves.toBeDefined();
    await q.update({ perAppPerHour: 1000, maxActivePerApp: 11 }, 'owner-1');
    await ice.issue({ kind: 'voice_account', id: 'va-y' }, { appId: 'app-1' });
    await expect(ice.issue({ kind: 'voice_account', id: 'va-z' }, { appId: 'app-1' })).rejects.toMatchObject({ status: 429 });
  });

  it('the panel softphone has its own owner quota and a refused request records no grant', async () => {
    await q.update({ ownerPerHour: 1 }, 'owner-1');
    await ice.issue({ kind: 'owner_endpoint', id: 'ep-1' });
    await expect(ice.issue({ kind: 'owner_endpoint', id: 'ep-1' })).rejects.toMatchObject({ status: 429 });
    expect(await h.db.col('turn_grants').countDocuments({ app_id: null })).toBe(1);
  });

  it('usage lists grants per application for the panel', async () => {
    await ice.issue({ kind: 'voice_account', id: 'va-1' }, { appId: 'app-1' });
    await ice.issue({ kind: 'owner_endpoint', id: 'ep-1' });
    const u = await q.usage(new Map([['app-1', 'Bizenly']]));
    expect(u).toEqual(expect.arrayContaining([{ appId: 'app-1', name: 'Bizenly', lastHour: 1, active: 1 }]));
    expect(u.find((x) => x.appId === null)).toMatchObject({ lastHour: 1 });
  });

  it('issued credentials never appear in the grant records', async () => {
    const g = await ice.issue({ kind: 'voice_account', id: 'va-1' }, { appId: 'app-1' });
    const cred = g.iceServers.find((s) => s.credential)!.credential!;
    expect(JSON.stringify(await h.db.col('turn_grants').find({}).toArray())).not.toContain(cred);
  });
  it('parallel issuance never exceeds the quota (30 concurrent, limit 10)', async () => {
    await q.update({ perAppPerHour: 10, perVoiceAccountPerHour: 50 }, 'owner-1');
    const r = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => ice.issue({ kind: 'voice_account', id: `va-${i}` }, { appId: 'app-1' })));
    const ok = r.filter((x) => x.status === 'fulfilled').length;
    expect(ok).toBeLessThanOrEqual(10);
    expect(ok).toBeGreaterThan(0);
    expect(await h.db.col('turn_grants').countDocuments({ app_id: 'app-1' })).toBe(ok);
  });
});

import { OWNER_ACTOR, POLICY, makeV1Harness, type V1Harness } from '../support/app-harness';

const APP_ACTOR = (id: string) => ({ type: 'application' as const, id });

let h: V1Harness;
beforeEach(async () => {
  h = await makeV1Harness();
});
afterEach(async () => h.closeAll());

describe('voice account quota', () => {
  it('concurrent creates cannot exceed max_voice_accounts', async () => {
    const A = await h.mkApp('App A', { policy: { maxVoiceAccounts: 2 } });
    const t = await h.ctx.tenancy.createTenant(A.app, { name: 'Tenant', externalRef: 't1' }, OWNER_ACTOR);
    const results = await Promise.allSettled([0, 1, 2, 3].map((i) => h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: t.id, displayName: `Agent ${i}` }, OWNER_ACTOR)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason.status === 429)).toBe(true);
    expect(await h.db.col('voice_accounts').countDocuments({ app_id: A.app._id })).toBe(2);
  });
});

describe('owner disable and tenant state', () => {
  async function setup() {
    const A = await h.mkApp('App A');
    const t = await h.ctx.tenancy.createTenant(A.app, { name: 'Tenant', externalRef: 't1' }, OWNER_ACTOR);
    const c = await h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: t.id, displayName: 'Agent' }, OWNER_ACTOR);
    return { A, t, c, id: c.voiceAccount.id, username: c.sip.username };
  }

  it('an application cannot enable an account the owner disabled; the owner can', async () => {
    const { A, id } = await setup();
    await h.ctx.tenancy.setVoiceAccountEnabled(A.app, id, false, OWNER_ACTOR);
    await expect(h.ctx.tenancy.setVoiceAccountEnabled(A.app, id, true, APP_ACTOR(A.app._id))).rejects.toMatchObject({ status: 403, code: 'disabled_by_owner' });
    await h.ctx.tenancy.setVoiceAccountEnabled(A.app, id, true, OWNER_ACTOR);
    // an application may disable and re-enable its own disable
    await h.ctx.tenancy.setVoiceAccountEnabled(A.app, id, false, APP_ACTOR(A.app._id));
    await h.ctx.tenancy.setVoiceAccountEnabled(A.app, id, true, APP_ACTOR(A.app._id));
  });

  it('rotate and update are refused for an application once the tenant is disabled', async () => {
    const { A, t, id } = await setup();
    await h.ctx.tenancy.updateTenant(A.app, t.id, { status: 'disabled' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.rotateVoiceAccount(A.app, id, APP_ACTOR(A.app._id))).rejects.toMatchObject({ status: 403, code: 'tenant_disabled' });
    await expect(h.ctx.tenancy.updateVoiceAccount(A.app, id, { displayName: 'Other' }, APP_ACTOR(A.app._id))).rejects.toMatchObject({ status: 403, code: 'tenant_disabled' });
    await h.ctx.tenancy.rotateVoiceAccount(A.app, id, OWNER_ACTOR); // the owner may still rotate
  });

  it('the runtime check follows application status, tenant state and policy at call time', async () => {
    const { A, t, username } = await setup();
    const ok = () => h.ctx.tenancy.outboundCallAllowed(username, '+911234567890');
    expect(await ok()).toBe(true);
    expect(await h.ctx.tenancy.outboundCallAllowed('alice', '+911234567890')).toBe(true); // owner endpoint
    expect(await h.ctx.tenancy.outboundCallAllowed(username, '+14155550100')).toBe(false); // outside the policy prefixes
    await h.ctx.policies.put(A.app._id, { ...POLICY, allowOutbound: false, extensionRange: { from: 2000, to: 2099 } }, 'owner-1');
    expect(await ok()).toBe(false);
    await h.ctx.policies.put(A.app._id, { ...POLICY, extensionRange: { from: 2000, to: 2099 } }, 'owner-1');
    expect(await ok()).toBe(true);
    await h.ctx.tenancy.updateTenant(A.app, t.id, { status: 'disabled' }, OWNER_ACTOR);
    expect(await ok()).toBe(false);
    await h.ctx.tenancy.updateTenant(A.app, t.id, { status: 'active' }, OWNER_ACTOR);
    expect(await ok()).toBe(true);
    await h.ctx.apps.setStatus(A.app._id, 'disabled', 'owner-1');
    expect(await ok()).toBe(false);
    expect(await h.ctx.tenancy.internalCallAllowed(username, username)).toBe(false);
  });
});

describe('call originate outcomes', () => {
  async function setup(runtime: Record<string, unknown>) {
    const { CallRequestService } = await import('../../src/apps/call-requests.service');
    const { TokenBucketLimiter } = await import('../../src/apps/rate-limit');
    const { CallError } = await import('../../src/telephony/call-model');
    const A = await h.mkApp('App A');
    const t = await h.ctx.tenancy.createTenant(A.app, { name: 'Tenant', externalRef: 't1' }, OWNER_ACTOR);
    const a1 = await h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: t.id, displayName: 'One' }, OWNER_ACTOR);
    const a2 = await h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: t.id, displayName: 'Two' }, OWNER_ACTOR);
    await h.db.col('voice_accounts').updateMany({}, { $set: { state: 'active' } });
    const ext = (await h.db.col<{ extension: string; username: string }>('sip_endpoints').findOne({ username: a2.sip.username }))!.extension;
    const usage = { recordOriginate: jest.fn() };
    const svc = new CallRequestService(h.ctx.store, h.ctx.audit, h.ctx.tenancy, h.ctx.policies, usage, null, () => runtime as never, new TokenBucketLimiter(() => Date.now()), () => new Date());
    return { svc, usage, A, from: a1.voiceAccount.id, ext, CallError };
  }

  it('a runtime failure is counted once, as failed', async () => {
    const { CallError } = await import('../../src/telephony/call-model');
    const { svc, usage, A, from, ext } = await setup({
      originate: async () => {
        throw new CallError('endpoint_offline', 'not registered');
      },
    });
    await expect(svc.originate(A.app, { voiceAccountId: from, destination: ext })).rejects.toMatchObject({ status: 409 });
    expect(usage.recordOriginate.mock.calls.map((c) => c[1])).toEqual(['failed']);
  });

  it('an audit failure after the call was placed does not fail the request', async () => {
    const { svc, usage, A, from, ext } = await setup({ originate: async () => ({ channelId: 'c', sessionId: 's' }) });
    const spy = jest.spyOn(h.ctx.audit, 'append').mockRejectedValue(new Error('db down'));
    await expect(svc.originate(A.app, { voiceAccountId: from, destination: ext })).resolves.toMatchObject({ status: 'originating' });
    spy.mockRestore();
    expect(usage.recordOriginate.mock.calls.map((c) => c[1])).toEqual(['requested']);
  });

  it('is refused with 503 while the runtime is in direct mode', async () => {
    const originate = jest.fn();
    const { svc, A, from, ext } = await setup({ originate, settings: async () => ({ runtimeMode: 'direct' }) });
    await expect(svc.originate(A.app, { voiceAccountId: from, destination: ext })).rejects.toMatchObject({ status: 503, code: 'runtime_unavailable' });
    expect(originate).not.toHaveBeenCalled();
  });
});

import { ProvisioningApplier } from '../../src/apps/provisioning-apply';
import { PolicyError } from '../../src/apps/policy.service';
import { JobError } from '../../src/jobs/job.service';
import { OWNER_ACTOR, POLICY, makeV1Harness, type V1Harness } from '../support/app-harness';

let h: V1Harness;
beforeEach(async () => {
  h = await makeV1Harness();
});
afterEach(async () => h.closeAll());

const query = (o: Partial<{ sessionId: string; direction: 'inbound' | 'outbound' | 'internal'; did: string | null; callerUsername: string | null; calleeUsername: string | null }> = {}) => ({
  sessionId: 'sess-' + Math.random().toString(36).slice(2),
  direction: 'internal' as const,
  did: null,
  callerUsername: null,
  calleeUsername: null,
  ...o,
});

async function account(appIdx: Awaited<ReturnType<V1Harness['mkApp']>>, ref: string, name: string) {
  const t = await h.ctx.tenancy.createTenant(appIdx.app, { name: `T ${ref}`, externalRef: ref }, OWNER_ACTOR);
  const c = await h.ctx.tenancy.createVoiceAccount(appIdx.app, { tenantId: t.id, displayName: name }, OWNER_ACTOR);
  return { tenant: t, username: c.sip.username, id: c.voiceAccount.id };
}

describe('call ownership resolver', () => {
  it('resolves in order: request, allocated DID, caller account, callee account, owner', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    const a1 = await account(A, 'a1', 'Agent A1');
    const b1 = await account(B, 'b1', 'Agent B1');

    // 5. owner only
    expect(await h.ctx.tenancy.resolve(query({ callerUsername: 'alice', calleeUsername: 'bob' }))).toBeNull();
    // 3. the caller is a voice account
    expect(await h.ctx.tenancy.resolve(query({ callerUsername: a1.username, calleeUsername: 'bob' }))).toMatchObject({ appId: A.app._id, voiceAccountId: a1.id, tenantId: a1.tenant.id });
    // 4. the callee is a voice account
    expect(await h.ctx.tenancy.resolve(query({ callerUsername: 'alice', calleeUsername: b1.username }))).toMatchObject({ appId: B.app._id, voiceAccountId: b1.id });
    // 2. inbound to an allocated DID wins over the callee; the tenant comes from the allocation
    await h.ctx.sip.createDid({ number: '+911140000010', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000010', tenantId: a1.tenant.id }, OWNER_ACTOR);
    expect(await h.ctx.tenancy.resolve(query({ direction: 'inbound', did: '+911140000010', calleeUsername: b1.username }))).toMatchObject({ appId: A.app._id, tenantId: a1.tenant.id, voiceAccountId: null });
    // 1. a recorded originate request decides everything
    await h.db.col('call_requests').insertOne({ _id: '66666666-6666-4666-8666-666666666666', app_id: B.app._id, tenant_id: b1.tenant.id, voice_account_id: b1.id, endpoint_id: 'ep', from: '1001', destination: '+911234567890', direction: 'outbound', state: 'originating', metadata: { k: 'v' }, created_at: new Date(), expires_at: new Date(Date.now() + 60000) } as never);
    const own = await h.ctx.tenancy.resolve(query({ sessionId: '66666666-6666-4666-8666-666666666666', callerUsername: a1.username }));
    expect(own).toMatchObject({ appId: B.app._id, voiceAccountId: b1.id, metadata: { k: 'v' } });
    expect(await h.db.col<{ _id: string }>('call_requests').findOne({ _id: '66666666-6666-4666-8666-666666666666' })).toMatchObject({ state: 'linked' });
  });

  it('refuses internal calls between applications, allows owner endpoints and the same application', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    const a1 = await account(A, 'a1', 'Agent A1');
    const a2 = (await h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: a1.tenant.id, displayName: 'Agent A2' }, OWNER_ACTOR)).sip.username;
    const b1 = await account(B, 'b1', 'Agent B1');
    expect(await h.ctx.tenancy.internalCallAllowed(a1.username, a2)).toBe(true);
    expect(await h.ctx.tenancy.internalCallAllowed(a1.username, b1.username)).toBe(false);
    expect(await h.ctx.tenancy.internalCallAllowed(a1.username, 'bob')).toBe(false);
    expect(await h.ctx.tenancy.internalCallAllowed('alice', b1.username)).toBe(true);
  });

  it('a DID allocated to another application never yields that application for a foreign callee', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    const b1 = await account(B, 'b1', 'Agent B1');
    await h.ctx.sip.createDid({ number: '+911140000011', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000011' }, OWNER_ACTOR);
    const own = await h.ctx.tenancy.resolve(query({ direction: 'inbound', did: '+911140000011', calleeUsername: b1.username }));
    expect(own).toMatchObject({ appId: A.app._id, voiceAccountId: null });
  });
});

describe('DID allocation constraints', () => {
  it('refuses unknown numbers, double allocation, a DID routed to an owner endpoint, and deleting an allocated DID', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    await expect(h.ctx.tenancy.allocateDid(A.app, { number: '+919999999999' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    // +911140000001 routes to the owner endpoint bob
    await expect(h.ctx.tenancy.allocateDid(A.app, { number: '+911140000001' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409, code: 'in_use' });
    await h.ctx.sip.createDid({ number: '+911140000012', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000012' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.allocateDid(B.app, { number: '+911140000012' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409 });
    await expect(h.ctx.sip.deleteDid('+911140000012', 'owner-1')).rejects.toBeDefined();
    await h.ctx.tenancy.releaseDid(A.app, '+911140000012', OWNER_ACTOR);
    await h.ctx.tenancy.allocateDid(B.app, { number: '+911140000012' }, OWNER_ACTOR);
  });

  it('an application cannot release a number allocated to another application', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    await h.ctx.sip.createDid({ number: '+911140000013', trunkId: h.ids.trunk }, 'owner-1');
    await h.ctx.tenancy.allocateDid(A.app, { number: '+911140000013' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.releaseDid(B.app, '+911140000013', OWNER_ACTOR)).rejects.toMatchObject({ status: 404 });
    expect(await h.ctx.tenancy.listAllocations(A.app._id)).toHaveLength(1);
  });
});

describe('apply hook', () => {
  it('activates accounts changed before the render started and leaves later ones pending', async () => {
    const A = await h.mkApp('App A');
    const before = await account(A, 'a1', 'Early');
    await h.markApplied();
    expect((await h.ctx.tenancy.getVoiceAccount(A.app._id, before.id)).state).toBe('active');
    // changed after the render began: a version whose render started earlier must not activate it
    const late = await account(A, 'a2', 'Late');
    await h.db.col<{ _id: string }>('voice_accounts').updateOne({ _id: late.id }, { $set: { changed_at: new Date(Date.now() + 3_600_000) } });
    await h.markApplied();
    expect((await h.ctx.tenancy.getVoiceAccount(A.app._id, late.id)).state).toBe('pending_apply');
  });

  it('a disabled account becomes disabled after apply and an enabled one active', async () => {
    const A = await h.mkApp('App A');
    const v = await account(A, 'a1', 'Toggle');
    await h.markApplied();
    await h.ctx.tenancy.setVoiceAccountEnabled(A.app, v.id, false, OWNER_ACTOR);
    expect((await h.ctx.tenancy.getVoiceAccount(A.app._id, v.id)).state).toBe('pending_apply');
    await h.markApplied();
    expect((await h.ctx.tenancy.getVoiceAccount(A.app._id, v.id)).state).toBe('disabled');
  });
});

describe('tenant mapping rules per application kind', () => {
  it('bizenly: workstation and agency must match the mapping', async () => {
    const A = await h.mkApp('Biz', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b', agencyId: 'ag', workstationIds: ['w1', 'w2'] } });
    await h.ctx.tenancy.createTenant(A.app, { name: 'W one', externalRef: 'w1' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.createTenant(A.app, { name: 'W nine', externalRef: 'w9' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    await expect(h.ctx.tenancy.createTenant(A.app, { name: 'W two', externalRef: 'w2', agencyId: 'other' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    await expect(h.ctx.tenancy.createTenant(A.app, { name: 'W one again', externalRef: 'w1' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 409 });
    expect(await h.ctx.tenancy.importFromMapping(A.app, OWNER_ACTOR)).toEqual({ created: 1, skipped: 1 });
  });

  it('waapi and meta: the reference is the phone number id or account id of the mapping; agencyId is refused', async () => {
    const W = await h.mkApp('Waapi', { kind: 'waapi', mapping: { waapiAccountId: 'acc1', connectionType: 'official_cloud_api', wabaId: '12345678', phoneNumberId: '45678901' } });
    await h.ctx.tenancy.createTenant(W.app, { name: 'Official', externalRef: '45678901' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.createTenant(W.app, { name: 'Wrong', externalRef: 'acc1' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    const Q = await h.mkApp('Waapi QR', { kind: 'waapi', mapping: { waapiAccountId: 'acc2', connectionType: 'qr_session' } });
    await h.ctx.tenancy.createTenant(Q.app, { name: 'QR', externalRef: 'acc2' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.createTenant(Q.app, { name: 'QR2', externalRef: 'acc2', agencyId: 'x' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
    const M = await h.mkApp('Meta', { kind: 'meta_whatsapp', mapping: { wabaId: '100000000001', phoneNumberId: '100000000002', businessNumber: '+919800000000', callingDirection: 'both' } });
    await h.ctx.tenancy.createTenant(M.app, { name: 'Meta', externalRef: '100000000002' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.createTenant(M.app, { name: 'Meta bad', externalRef: '100000000003' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 422 });
  });

  it('custom applications accept any reference', async () => {
    const C = await h.mkApp('Custom');
    const t = await h.ctx.tenancy.createTenant(C.app, { name: 'Anything', externalRef: 'whatever:1' }, OWNER_ACTOR);
    expect(t.usable).toBe(true);
  });
});

describe('policies', () => {
  it('refuses overlapping extension ranges between applications', async () => {
    const A = await h.mkApp('App A');
    const B = await h.mkApp('App B');
    const range = (await h.ctx.policies.get(A.app._id)).extensionRange!;
    await expect(h.ctx.policies.put(B.app._id, { ...POLICY, extensionRange: { from: range.from + 10, to: range.to + 10 } }, 'owner-1')).rejects.toBeInstanceOf(PolicyError);
    await h.ctx.policies.put(B.app._id, { ...POLICY, extensionRange: { from: 5000, to: 5050 } }, 'owner-1');
    // its own range may be rewritten
    await h.ctx.policies.put(B.app._id, { ...POLICY, extensionRange: { from: 5000, to: 5060 } }, 'owner-1');
  });

  it('an application without a policy cannot create voice accounts', async () => {
    const A = await h.mkApp('NoPolicy', { policy: null });
    const t = await h.ctx.tenancy.createTenant(A.app, { name: 'Tenant', externalRef: 't' }, OWNER_ACTOR);
    await expect(h.ctx.tenancy.createVoiceAccount(A.app, { tenantId: t.id, displayName: 'X' }, OWNER_ACTOR)).rejects.toMatchObject({ status: 429 });
  });
});

describe('ProvisioningApplier', () => {
  function applier(applyImpl: () => Promise<unknown>, pending: number) {
    let calls = 0;
    const a = new ProvisioningApplier({
      store: h.db,
      audit: h.ctx.audit,
      now: () => new Date(),
      apply: async () => {
        calls++;
        return applyImpl();
      },
      pending: async () => pending,
      debounceMs: 60_000,
      retryMs: 5,
      maxRetries: 2,
    });
    return { a, calls: () => calls };
  }

  it('does nothing while off, applies when on and something is pending, skips when nothing is pending', async () => {
    const off = applier(async () => 'ok', 1);
    expect(await off.a.run()).toBe('off');
    expect(off.calls()).toBe(0);
    await off.a.setSettings(true, 'owner-1');
    off.a.stop();
    expect(await off.a.run()).toBe('applied');
    expect(off.calls()).toBe(1);
    const none = applier(async () => 'ok', 0);
    expect(await none.a.run()).toBe('nothing');
    off.a.stop();
    none.a.stop();
  });

  it('retries while another job runs and gives up after the limit', async () => {
    const busy = applier(async () => {
      throw new JobError('busy', 'another job is running');
    }, 1);
    await busy.a.setSettings(true, 'owner-1');
    busy.a.stop();
    expect(await busy.a.run()).toBe('busy');
    expect(await busy.a.run()).toBe('busy');
    expect(await busy.a.run()).toBe('gave_up');
    busy.a.stop();
  });

  it('reports other failures without throwing', async () => {
    const bad = applier(async () => {
      throw new Error('render failed');
    }, 1);
    await bad.a.setSettings(true, 'owner-1');
    bad.a.stop();
    expect(await bad.a.run()).toBe('failed');
    bad.a.stop();
  });
});

import { randomUUID } from 'node:crypto';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';

describe('orphan endpoint sweeper (ADR-63)', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  });
  afterEach(async () => {
    await h.closeAll();
  });

  const orphanEndpoint = async (age = 30 * 60_000) => {
    const id = randomUUID();
    const old = new Date(Date.now() - age);
    const created = await h.ctx.sip.createEndpoint({ username: `orph${id.slice(0, 6)}`, extension: String(3000 + Math.floor(Math.random() * 900)), displayName: 'Orphan' }, 'owner-1');
    await h.db.col('sip_endpoints').updateOne({ _id: created.endpoint.id as never }, { $set: { app_id: randomUUID(), created_at: old } });
    return created.endpoint.id;
  };

  it('flags and switches off an endpoint whose application is gone, and never deletes it', async () => {
    const id = await orphanEndpoint();
    const r = await h.ctx.orphans.sweep();
    expect(r.flagged).toBe(1);
    const ep = await h.db.col<{ enabled: boolean; orphan?: { reason: string }; suspended_by?: string }>('sip_endpoints').findOne({ _id: id as never });
    expect(ep).toMatchObject({ enabled: false, orphan: { reason: 'app_missing' }, suspended_by: 'orphan' });
    expect(await h.ctx.orphans.count()).toBe(1);
    expect((await h.ctx.orphans.list()).endpoints[0]).toMatchObject({ endpointId: id, reason: 'app_missing', enabled: false });
    // a second pass flags nothing new
    expect((await h.ctx.orphans.sweep()).flagged).toBe(0);
    expect(await h.db.col('fraud_events').countDocuments({ reason: 'orphan_endpoint' })).toBe(1);
    expect(await h.db.col('audit_logs').countDocuments({ action: 'sip.endpoint.orphan_disabled' })).toBe(1);
  });

  it('skips endpoints younger than ten minutes (a voice account is created in two steps)', async () => {
    await orphanEndpoint(60_000);
    expect((await h.ctx.orphans.sweep()).flagged).toBe(0);
  });

  it('desk-phone endpoints without an application and healthy application endpoints are untouched', async () => {
    const app = await h.mkApp('Healthy');
    const tenant = await h.ctx.tenancy.createTenant(app.app, { name: 'ws', externalRef: 'o-1' }, OWNER_ACTOR);
    await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'A', incomingMode: 'claim' }).expect(201);
    await h.db.col('sip_endpoints').updateMany({}, { $set: { created_at: new Date(Date.now() - 3_600_000) } });
    expect((await h.ctx.orphans.sweep()).flagged).toBe(0);
    expect(await h.db.col('sip_endpoints').countDocuments({ enabled: false })).toBe(0);
  });

  it('deleting needs the endpoint to be flagged; a healthy endpoint is refused', async () => {
    const id = await orphanEndpoint();
    await expect(h.ctx.orphans.deleteOrphan(id, 'owner-1')).rejects.toMatchObject({ status: 409 });
    await h.ctx.orphans.sweep();
    await h.ctx.orphans.deleteOrphan(id, 'owner-1');
    expect(await h.db.col('sip_endpoints').countDocuments({ _id: id as never })).toBe(0);
    await expect(h.ctx.orphans.deleteOrphan(id, 'owner-1')).rejects.toMatchObject({ status: 404 });
    expect(await h.db.col('audit_logs').countDocuments({ action: 'security.orphan.deleted' })).toBe(1);
    const alice = h.ids.alice;
    await expect(h.ctx.orphans.deleteOrphan(alice, 'owner-1')).rejects.toMatchObject({ status: 409 });
  });

  it('clears the flag and restores the endpoint when the reference is intact again', async () => {
    const app = await h.mkApp('Back');
    const tenant = await h.ctx.tenancy.createTenant(app.app, { name: 'ws', externalRef: 'o-2' }, OWNER_ACTOR);
    const va = await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: 'A', incomingMode: 'claim' }).expect(201);
    const eid = (await h.db.col<{ endpoint_id: string }>('voice_accounts').findOne({ _id: va.body.voiceAccount.id as never }))!.endpoint_id;
    await h.db.col('sip_endpoints').updateOne({ _id: eid as never }, { $set: { created_at: new Date(Date.now() - 3_600_000), enabled: false, suspended_by: 'orphan', orphan: { detected_at: new Date(), reason: 'account_missing' } } });
    const r = await h.ctx.orphans.sweep();
    expect(r.cleared).toBe(1);
    expect(await h.db.col<{ enabled: boolean; orphan?: unknown }>('sip_endpoints').findOne({ _id: eid as never })).toMatchObject({ enabled: true });
    expect(await h.ctx.orphans.count()).toBe(0);
  });
});

import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { WORLD_MAPPING, bizenlyWorld, type World } from '../support/bizenly-world';

let h: V1Harness;
let w: World;
beforeEach(async () => {
  h = await makeV1Harness();
  w = await bizenlyWorld(h);
});
afterEach(async () => h.closeAll());

const invalidTarget = (r: { status: number; body: Record<string, any> }, text?: RegExp) => {
  expect(r.status).toBe(400);
  expect(r.body.error).toBe('invalid_target');
  if (text) expect(r.body.error_description).toMatch(text);
};

describe('token issuance with a binding', () => {
  it('an unbound token has binding null (token response, /v1/me, authenticate)', async () => {
    const t = await w.token();
    expect(t.status).toBe(200);
    expect(t.body.binding).toBeNull();
    const me = await t.get('/v1/me').expect(200);
    expect(me.body.binding).toBeNull();
    expect(me.body.profile).toEqual({ requireBinding: 'none' });
    expect((await h.ctx.apps.authenticate(t.token)).binding).toBeNull();
  });

  it('workstation_id binds the token to the workstation tenant and its agency', async () => {
    const t = await w.token({ workstation_id: 'wsA2' });
    expect(t.status).toBe(200);
    const expected = { agencyId: 'ag-A', workstationId: 'wsA2', tenantId: w.tenant.wsA2, voiceAccountId: null };
    expect(t.body.binding).toEqual(expected);
    expect((await t.get('/v1/me').expect(200)).body.binding).toEqual(expected);
    // stored on the token, returned by authenticate
    expect((await h.ctx.apps.authenticate(t.token)).binding).toMatchObject(expected);
    // the token hash row carries the binding, not the token
    const row = await h.db.col('app_access_tokens').findOne({ app_id: w.a.app._id, 'binding.workstationId': 'wsA2' });
    expect(row).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(t.token);
  });

  it('agency_id alone binds to the agency; tenant_id and voice_account_id resolve the rest', async () => {
    expect((await w.token({ agency_id: 'ag-B' })).body.binding).toEqual({ agencyId: 'ag-B', workstationId: null, tenantId: null, voiceAccountId: null });
    expect((await w.token({ tenant_id: w.tenant.wsB1 })).body.binding).toEqual({ agencyId: 'ag-B', workstationId: 'wsB1', tenantId: w.tenant.wsB1, voiceAccountId: null });
    expect((await w.token({ voice_account_id: w.va.wsA1 })).body.binding).toEqual({ agencyId: 'ag-A', workstationId: 'wsA1', tenantId: w.tenant.wsA1, voiceAccountId: w.va.wsA1 });
    expect((await w.token({ workstation_id: 'wsA1', agency_id: 'ag-A', voice_account_id: w.va.wsA1 })).status).toBe(200);
  });

  it('storefront_host resolves to its workstation, case-insensitively', async () => {
    const t = await w.token({ storefront_host: 'SHOP.A1.example.com' });
    expect(t.body.binding).toMatchObject({ workstationId: 'wsA1', agencyId: 'ag-A', tenantId: w.tenant.wsA1 });
    invalidTarget(await w.token({ storefront_host: 'unknown.example.com' }), /storefront/);
    invalidTarget(await w.token({ storefront_host: 'shop.a1.example.com', workstation_id: 'wsB1' }), /another workstation/);
  });

  it('refuses unmapped, mismatching and unknown targets with invalid_target and creates no token', async () => {
    const before = await h.db.col('app_access_tokens').countDocuments({});
    invalidTarget(await w.token({ workstation_id: 'wsZ' }), /not in the application mapping/);
    invalidTarget(await w.token({ agency_id: 'ag-Z' }), /agency/);
    invalidTarget(await w.token({ workstation_id: 'wsA1', agency_id: 'ag-B' }), /another agency/);
    invalidTarget(await w.token({ workstation_id: 'wsA1', tenant_id: w.tenant.wsA2 }), /not the one of the workstation/);
    invalidTarget(await w.token({ voice_account_id: w.va.wsA1, tenant_id: w.tenant.wsA2 }), /another tenant/);
    invalidTarget(await w.token({ voice_account_id: '11111111-1111-4111-8111-111111111111' }), /voice account not found/);
    invalidTarget(await w.token({ tenant_id: '11111111-1111-4111-8111-111111111111' }), /not found/);
    expect(await h.db.col('app_access_tokens').countDocuments({})).toBe(before);
    const denied = await h.db.col('audit_logs').find({ action: 'api.token_denied', 'details.reason': { $exists: true } }).toArray();
    expect(denied.map((d) => d.details.reason)).toContain('workstation_not_mapped');
  });

  it('malformed binding parameters answer invalid_target', async () => {
    invalidTarget(await w.token({ tenant_id: 'not-a-uuid' }));
    invalidTarget(await w.token({ voice_account_id: 'x' }));
    invalidTarget(await w.token({ workstation_id: 'bad id!' }));
    invalidTarget(await w.token({ storefront_host: 'localhost' }));
  });

  it('a workstation without a tenant cannot be bound, a disabled tenant neither', async () => {
    const bare = await h.mkApp('No tenants', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b2', workstationIds: ['w1'], agencyId: 'a1' } });
    const cred = await h.ctx.apps.createCredential(bare.app._id, 'c', 'owner-1');
    const ask = (p: object) => h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...p });
    const r = await ask({ workstation_id: 'w1' });
    invalidTarget(r, /no tenant yet/);
    await h.db.col('tenants').updateOne({ _id: w.tenant.wsA1 as never }, { $set: { status: 'disabled' } });
    invalidTarget(await w.token({ workstation_id: 'wsA1' }), /disabled/);
  });

  it('only Bizenly applications bind to workstations, agencies and storefronts; others bind to tenants and voice accounts', async () => {
    const c = await h.mkApp('Custom', { kind: 'custom' });
    const cred = await h.ctx.apps.createCredential(c.app._id, 'c', 'owner-1');
    const ask = (p: object) => h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...p });
    invalidTarget(await ask({ workstation_id: 'x' }), /Bizenly/);
    invalidTarget(await ask({ agency_id: 'x' }), /Bizenly/);
    const t = await h.ctx.tenancy.createTenant(c.app, { name: 'Tenant', externalRef: 'any' }, { type: 'owner', id: 'owner-1' });
    const ok = await ask({ tenant_id: t.id });
    expect(ok.status).toBe(200);
    expect(ok.body.binding).toEqual({ agencyId: null, workstationId: null, tenantId: t.id, voiceAccountId: null });
  });

  it('accepts the binding in an urlencoded form body and with HTTP Basic client authentication', async () => {
    const form = await h
      .v1()
      .post('/v1/auth/token')
      .type('form')
      .send({ grant_type: 'client_credentials', client_id: w.clientId, client_secret: w.clientSecret, workstation_id: 'wsB1' });
    expect(form.status).toBe(200);
    expect(form.body.binding).toMatchObject({ workstationId: 'wsB1' });
    const basic = await h.v1().post('/v1/auth/token').auth(w.clientId, w.clientSecret).send({ grant_type: 'client_credentials', agency_id: 'ag-A' });
    expect(basic.body.binding).toMatchObject({ agencyId: 'ag-A' });
  });

  it('the issued binding is audited without the token', async () => {
    const t = await w.token({ workstation_id: 'wsA1' });
    const issued = await h.db.col('audit_logs').find({ action: 'api.token_issued' }).toArray();
    const mine = issued.find((a) => a.details.workstationId === 'wsA1');
    expect(mine?.details).toMatchObject({ bound: true, agencyId: 'ag-A', tenantId: w.tenant.wsA1 });
    expect(JSON.stringify(issued)).not.toContain(t.token);
  });

  it('the mapping is still the one the world was built on', () => {
    expect(WORLD_MAPPING.agencies).toHaveLength(2);
  });
});

describe('bound token behaviour on /v1/me and listings', () => {
  it('a workstation token lists only its tenant; an agency token its agency; an unbound token all', async () => {
    const own = await (await w.token({ workstation_id: 'wsA1' })).get('/v1/tenants').expect(200);
    expect(own.body.items.map((t: { externalRef: string }) => t.externalRef)).toEqual(['wsA1']);
    const agency = await (await w.token({ agency_id: 'ag-A' })).get('/v1/tenants').expect(200);
    expect(agency.body.items.map((t: { externalRef: string }) => t.externalRef).sort()).toEqual(['wsA1', 'wsA2']);
    const all = await (await w.token()).get('/v1/tenants').expect(200);
    expect(all.body.items).toHaveLength(3);
  });
});

describe('event stream binding (streamFilter, the predicate behind the WebSocket)', () => {
  const env = (tenantId: string | null, voiceAccountId?: string) => ({ tenantId, data: voiceAccountId ? { voiceAccountId } : {} });
  const authOf = async (params?: Record<string, unknown>) => {
    const t = await w.token(params);
    return h.ctx.apps.authenticate(t.token);
  };

  it('a workstation token never receives another workstation or agency events, nor events without a tenant', async () => {
    const a = await authOf({ workstation_id: 'wsA1' });
    const f = (await h.ctx.binding.streamFilter({ app: a.app, binding: a.binding ?? null }))!;
    expect(f(env(w.tenant.wsA1))).toBe(true);
    expect(f(env(w.tenant.wsA2))).toBe(false);
    expect(f(env(w.tenant.wsB1))).toBe(false);
    expect(f(env(null))).toBe(false);
  });

  it('an agency token receives its workstations and nothing of the other agency; a voice-account token only its account', async () => {
    const ag = await authOf({ agency_id: 'ag-A' });
    const fa = (await h.ctx.binding.streamFilter({ app: ag.app, binding: ag.binding ?? null }))!;
    expect([w.tenant.wsA1, w.tenant.wsA2].map((t) => fa(env(t)))).toEqual([true, true]);
    expect(fa(env(w.tenant.wsB1))).toBe(false);
    const v = await authOf({ voice_account_id: w.va.wsA1 });
    const fv = (await h.ctx.binding.streamFilter({ app: v.app, binding: v.binding ?? null }))!;
    expect(fv(env(w.tenant.wsA1, w.va.wsA1))).toBe(true);
    expect(fv(env(w.tenant.wsA1, 'another-account'))).toBe(false);
    expect(fv(env(w.tenant.wsA1))).toBe(false);
    expect(fv(env(w.tenant.wsB1, w.va.wsA1))).toBe(false);
  });

  it('an unbound token of an application that requires binding is refused (403 binding_required); with require_binding none it keeps the whole stream', async () => {
    const u = await authOf();
    expect(await h.ctx.binding.streamFilter({ app: u.app, binding: null })).toBeNull();
    await h.ctx.profiles.save(u.app, { bizenly: { requireBinding: 'workstation' } }, { id: 'owner-1' });
    await expect(h.ctx.binding.streamFilter({ app: u.app, binding: null })).rejects.toMatchObject({ status: 403, code: 'binding_required' });
    const bound = await authOf({ workstation_id: 'wsA1' });
    expect(await h.ctx.binding.streamFilter({ app: bound.app, binding: bound.binding ?? null })).not.toBeNull();
  });
});

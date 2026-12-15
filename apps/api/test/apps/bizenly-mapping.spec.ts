import { bizenlyAgencies, bizenlyStorefront, bizenlyStorefrontsOf, bizenlyTenantMapped, bizenlyWorkstations } from '../../src/apps/bizenly';
import { parseMapping } from '../../src/apps/catalog';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';

const legacy = { bizenlyApplicationId: 'biz-1', agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'] };
const multi = {
  bizenlyApplicationId: 'biz-1',
  agencies: [
    { agencyId: 'ag-A', workstationIds: ['wsA1', 'wsA2'] },
    { agencyId: 'ag-B', workstationIds: ['wsB1'] },
  ],
  storefronts: [{ host: 'Shop.A1.Example.com', workstationId: 'wsA1' }],
};
const issues = (raw: unknown): string[] => {
  try {
    parseMapping('bizenly', raw);
    return [];
  } catch (e) {
    return (e as { issues: { message: string }[] }).issues.map((i) => i.message);
  }
};

describe('Bizenly mapping (release 0.7 compatible, Phase 11 agencies and storefronts)', () => {
  it('a mapping saved by release 0.7 still parses and gets empty new lists', () => {
    const m = parseMapping('bizenly', legacy) as Record<string, unknown>;
    expect(m).toMatchObject({ bizenlyApplicationId: 'biz-1', agencyId: 'ag-1', workstationIds: ['ws-1', 'ws-2'], agencies: [], storefronts: [] });
    expect(parseMapping('bizenly', { bizenlyApplicationId: 'b' })).toMatchObject({ workstationIds: [], agencies: [], storefronts: [] });
  });

  it('accepts several agencies and lowercases storefront hosts', () => {
    const m = parseMapping('bizenly', multi) as { storefronts: { host: string }[] };
    expect(m.storefronts[0]!.host).toBe('shop.a1.example.com');
  });

  it('refuses a workstation listed twice, in the legacy list and an agency, or in two agencies', () => {
    expect(issues({ ...legacy, agencies: [{ agencyId: 'ag-2', workstationIds: ['ws-1'] }] }).join()).toMatch(/ws-1 is listed more than once/);
    expect(issues({ bizenlyApplicationId: 'b', agencies: [{ agencyId: 'x', workstationIds: ['w1'] }, { agencyId: 'y', workstationIds: ['w1'] }] }).join()).toMatch(/w1 is listed more than once/);
    expect(issues({ bizenlyApplicationId: 'b', workstationIds: ['w1', 'w1'] }).join()).toMatch(/w1 is listed more than once/);
  });

  it('refuses a repeated agency, including the legacy agency', () => {
    expect(issues({ bizenlyApplicationId: 'b', agencies: [{ agencyId: 'x', workstationIds: [] }, { agencyId: 'x', workstationIds: [] }] }).join()).toMatch(/agency x is listed more than once/);
    expect(issues({ ...legacy, agencies: [{ agencyId: 'ag-1', workstationIds: ['w9'] }] }).join()).toMatch(/agency ag-1 is listed more than once/);
  });

  it('storefronts must point at a mapped workstation, once per host, with a valid hostname', () => {
    expect(issues({ ...multi, storefronts: [{ host: 'a.example.com', workstationId: 'nope' }] }).join()).toMatch(/not mapped/);
    expect(issues({ ...multi, storefronts: [{ host: 'a.example.com', workstationId: 'wsA1' }, { host: 'A.example.com', workstationId: 'wsB1' }] }).join()).toMatch(/listed more than once/);
    expect(issues({ ...multi, storefronts: [{ host: 'not a host', workstationId: 'wsA1' }] }).join()).toMatch(/fully qualified hostname/);
    expect(issues({ ...multi, storefronts: [{ host: 'localhost', workstationId: 'wsA1' }] }).join()).toMatch(/fully qualified hostname/);
  });

  it('limits: 1000 agencies, 500 workstations per list, 5000 in total, 2000 storefronts', () => {
    const ws = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    expect(issues({ bizenlyApplicationId: 'b', workstationIds: ws('w', 501) }).length).toBeGreaterThan(0);
    const many = Array.from({ length: 11 }, (_, i) => ({ agencyId: `a${i}`, workstationIds: ws(`a${i}w`, 500) }));
    expect(issues({ bizenlyApplicationId: 'b', agencies: many }).join()).toMatch(/at most 5000/);
    expect(issues({ bizenlyApplicationId: 'b', agencies: Array.from({ length: 1000 }, (_, i) => ({ agencyId: `a${i}`, workstationIds: [] })) })).toEqual([]); // 0.9.0: 1000 is allowed
    expect(issues({ bizenlyApplicationId: 'b', agencies: Array.from({ length: 1001 }, (_, i) => ({ agencyId: `a${i}`, workstationIds: [] })) }).length).toBeGreaterThan(0);
  });

  it('keeps rejecting unknown fields', () => {
    expect(issues({ ...legacy, extra: 1 }).length).toBeGreaterThan(0);
  });
});

describe('mapping helpers', () => {
  const m = parseMapping('bizenly', { ...legacy, agencies: [{ agencyId: 'ag-2', workstationIds: ['ws-9'] }], storefronts: [{ host: 'shop.example.com', workstationId: 'ws-9' }] }) as Record<string, unknown>;

  it('workstation -> agency across the legacy list and agencies', () => {
    expect([...bizenlyWorkstations(m)].sort()).toEqual([['ws-1', 'ag-1'], ['ws-2', 'ag-1'], ['ws-9', 'ag-2']]);
    expect([...bizenlyAgencies(m)].sort()).toEqual(['ag-1', 'ag-2']);
    expect(bizenlyWorkstations({ workstationIds: ['x'] }).get('x')).toBeNull();
  });

  it('storefronts resolve case-insensitively and die with their workstation', () => {
    expect(bizenlyStorefront(m, 'SHOP.example.com')).toEqual({ workstationId: 'ws-9', agencyId: 'ag-2' });
    expect(bizenlyStorefront(m, 'other.example.com')).toBeNull();
    expect(bizenlyStorefront({ ...m, agencies: [] }, 'shop.example.com')).toBeNull(); // ws-9 left the mapping
    expect(bizenlyStorefrontsOf(m, 'ws-9')).toEqual(['shop.example.com']);
    expect(bizenlyStorefrontsOf(m, 'ws-1')).toEqual([]);
  });

  it('tenant validity truth table (every release 0.7 tenant stays valid)', () => {
    // mapped agency set: tenant must carry that agency
    expect(bizenlyTenantMapped(m, 'ws-1', 'ag-1')).toBe(true);
    expect(bizenlyTenantMapped(m, 'ws-1', 'ag-2')).toBe(false);
    expect(bizenlyTenantMapped(m, 'ws-1', null)).toBe(false);
    expect(bizenlyTenantMapped(m, 'ws-9', 'ag-2')).toBe(true);
    expect(bizenlyTenantMapped(m, 'ws-9', 'ag-1')).toBe(false);
    // unmapped workstation
    expect(bizenlyTenantMapped(m, 'ws-404', 'ag-1')).toBe(false);
    // 0.7 mapping without an agency accepted any tenant agency
    const noAgency = { workstationIds: ['w1'] };
    expect(bizenlyTenantMapped(noAgency, 'w1', null)).toBe(true);
    expect(bizenlyTenantMapped(noAgency, 'w1', 'whatever')).toBe(true);
  });
});

describe('tenants under the new mapping', () => {
  let h: V1Harness;
  beforeEach(async () => {
    h = await makeV1Harness();
  });
  afterEach(async () => h.closeAll());

  it('a tenant created under a 0.7 mapping (no workstation_id stored) is still usable', async () => {
    const a = await h.mkApp('Legacy', { kind: 'bizenly', mapping: legacy });
    await h.db.col('tenants').insertOne({ _id: '11111111-1111-4111-8111-111111111111', app_id: a.app._id, name: 'Old tenant', external_ref: 'ws-1', agency_id: 'ag-1', status: 'active', created_at: new Date(), updated_at: new Date() } as never);
    const r = await a.get('/v1/tenants/11111111-1111-4111-8111-111111111111').expect(200);
    expect(r.body).toMatchObject({ externalRef: 'ws-1', agencyId: 'ag-1', usable: true });
  });

  it('createTenant takes the agency from the mapping and refuses a conflicting one', async () => {
    const a = await h.mkApp('Multi', { kind: 'bizenly', mapping: multi });
    const t = await h.ctx.tenancy.createTenant(a.app, { name: 'A1', externalRef: 'wsA1' }, OWNER_ACTOR);
    expect(t.agencyId).toBe('ag-A');
    await expect(h.ctx.tenancy.createTenant(a.app, { name: 'B1', externalRef: 'wsB1', agencyId: 'ag-A' }, OWNER_ACTOR)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.ctx.tenancy.createTenant(a.app, { name: 'Unmapped', externalRef: 'wsX' }, OWNER_ACTOR)).rejects.toMatchObject({ code: 'validation_failed' });
    const doc = await h.db.col('tenants').findOne({ _id: t.id as never });
    expect(doc).toMatchObject({ workstation_id: 'wsA1', agency_id: 'ag-A' });
  });

  it('importFromMapping creates one tenant per workstation of every agency; a second import skips them', async () => {
    const a = await h.mkApp('Import', { kind: 'bizenly', mapping: multi });
    expect(await h.ctx.tenancy.importFromMapping(a.app, OWNER_ACTOR)).toEqual({ created: 3, skipped: 0 });
    expect(await h.ctx.tenancy.importFromMapping(a.app, OWNER_ACTOR)).toEqual({ created: 0, skipped: 3 });
    const rows = (await h.db.col('tenants').find({ app_id: a.app._id }).toArray()).map((t) => [t.external_ref, t.agency_id, t.workstation_id]).sort();
    expect(rows).toEqual([['wsA1', 'ag-A', 'wsA1'], ['wsA2', 'ag-A', 'wsA2'], ['wsB1', 'ag-B', 'wsB1']]);
  });

  it('removing a workstation from the mapping makes its tenant unusable at once', async () => {
    const a = await h.mkApp('Shrink', { kind: 'bizenly', mapping: multi });
    await h.ctx.tenancy.importFromMapping(a.app, OWNER_ACTOR);
    const wsA2 = (await h.db.col('tenants').findOne({ app_id: a.app._id, external_ref: 'wsA2' }))!;
    expect((await a.get(`/v1/tenants/${wsA2._id}`).expect(200)).body.usable).toBe(true);
    await h.ctx.apps.update(a.app._id, { mapping: { ...multi, agencies: [{ agencyId: 'ag-A', workstationIds: ['wsA1'] }, multi.agencies[1]] } }, 'owner-1');
    expect((await a.get(`/v1/tenants/${wsA2._id}`).expect(200)).body.usable).toBe(false);
  });
});

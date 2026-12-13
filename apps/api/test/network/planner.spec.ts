import { NetError } from '../../src/network/contracts';
import { makeNetHarness, type NetHarness } from '../support/net-harness';

describe('CIDR planner', () => {
  let h: NetHarness;
  beforeEach(async () => (h = await makeNetHarness()));
  afterEach(async () => h.close());

  const alloc = (purpose: 'mgmt_vpn' | 'office_vpn' | 'vps_private' | 'office_lan' | 'mgmt_lan' | 'reserved', extra: { cidr?: string; prefixLength?: number; label?: string } = {}) =>
    h.planner.allocate({ purpose, label: extra.label ?? purpose, cidr: extra.cidr, prefixLength: extra.prefixLength, ownerRef: null }, h.actor());

  it('allocates the preferred default ranges and stays disjoint afterwards', async () => {
    expect((await alloc('mgmt_vpn')).cidr).toBe('10.240.10.0/24');
    expect((await alloc('office_vpn')).cidr).toBe('10.240.20.0/30');
    const next = await alloc('vps_private', { prefixLength: 24 });
    expect(next.cidr).toBe('10.240.0.0/24');
    expect(next).toMatchObject({ network: '10.240.0.0', mask: '255.255.255.0', firstHost: '10.240.0.1', lastHost: '10.240.0.254', usable: 254, source: 'planned' });
    // the preferred block is taken: another mgmt range comes from the pool
    expect((await alloc('mgmt_vpn')).cidr).toBe('10.240.1.0/24');
  });

  it('refuses overlapping, special and public ranges with findings', async () => {
    await alloc('mgmt_vpn');
    const err = await alloc('reserved', { cidr: '10.240.10.128/25' }).catch((e) => e);
    expect(err).toBeInstanceOf(NetError);
    expect(err.code).toBe('cidr_overlap');
    expect(err.extra.findings[0]).toMatchObject({ severity: 'block', relation: 'inside' });
    await expect(alloc('reserved', { cidr: '127.0.0.0/8' })).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(alloc('vps_private', { cidr: '8.8.8.0/24' })).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(alloc('vps_private', { cidr: '10.1.2.3/24' })).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(alloc('office_lan')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(alloc('vps_private', { prefixLength: 24, label: '' })).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('ten concurrent allocations never overlap', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => alloc('vps_private', { prefixLength: 24, label: `n${i}` })));
    const cidrs = results.map((r) => r.cidr);
    expect(new Set(cidrs).size).toBe(10);
    expect((await h.planner.conflicts()).length).toBe(0);
    expect(await h.planner.conflictCount()).toBe(0);
  });

  it('records overlapping facts as conflicts instead of refusing them', async () => {
    await alloc('mgmt_vpn');
    const a = { kind: 'carrier_handoff' as const, id: 'jio' };
    const b = { kind: 'carrier_handoff' as const, id: 'airtel' };
    await h.planner.setFacts(a, [{ cidr: '203.0.113.0/24', label: 'Jio signalling', purpose: 'carrier' }], h.actor());
    await h.planner.setFacts(b, [{ cidr: '203.0.113.128/25', label: 'Airtel signalling', purpose: 'carrier' }], h.actor());
    const groups = await h.planner.conflicts();
    expect(groups).toHaveLength(2);
    expect(groups[0]!.findings[0]).toMatchObject({ severity: 'block' });
    expect(await h.planner.conflictCount()).toBe(1);
    // the check used by handoff readiness ignores the handoff itself but sees the other carrier
    const f = await h.planner.check(['203.0.113.0/24'], { ignoreOwner: a });
    expect(f.map((x) => x.other.label)).toEqual(['Airtel signalling']);
    expect(f[0]!.severity).toBe('block');
    // a carrier range that overlaps a VPS range blocks too
    const vps = await h.planner.check(['10.240.10.0/25'], { ignoreOwner: a });
    expect(vps[0]).toMatchObject({ severity: 'block' });
    // replacing the facts of one owner removes the old ones
    await h.planner.setFacts(b, [{ cidr: '198.18.0.0/24', label: 'Airtel moved', purpose: 'carrier' }], h.actor());
    expect(await h.planner.conflictCount()).toBe(0);
    expect((await h.planner.list({ purpose: 'carrier' })).map((x) => x.cidr).sort()).toEqual(['198.18.0.0/24', '203.0.113.0/24']);
  });

  it('observed networks only warn against each other but block planned ranges', async () => {
    await h.planner.setObserved([{ cidr: '172.17.0.0/16', label: 'docker0' }], 'owner-1');
    await h.planner.setFacts({ kind: 'owner', id: 'lan' }, [{ cidr: '172.17.5.0/24', label: 'declared LAN', purpose: 'office_lan' }], h.actor());
    const findings = (await h.planner.conflicts()).flatMap((x) => x.findings);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.severity === 'warn')).toBe(true);
    await expect(alloc('vps_private', { cidr: '172.17.8.0/24' })).rejects.toMatchObject({ code: 'cidr_overlap' });
    // automatic allocation avoids observed networks
    await h.store.col('server_settings').updateOne({ _id: 'network.settings' as never }, { $set: { 'value.poolCidr': '172.17.0.0/16' } });
    await expect(alloc('vps_private', { prefixLength: 24 })).rejects.toMatchObject({ code: 'pool_exhausted' });
  });

  it('an office LAN may be declared over an observed network (recorded) but not over a planned one', async () => {
    await h.planner.setObserved([{ cidr: '192.168.1.0/24', label: 'eth1' }], 'owner-1');
    const lan = await alloc('office_lan', { cidr: '192.168.1.0/24' });
    expect(lan.source).toBe('owner_declared');
    expect(await h.planner.conflictCount()).toBe(1);
    await alloc('vps_private', { cidr: '192.168.50.0/24' });
    await expect(alloc('office_lan', { cidr: '192.168.50.0/25' })).rejects.toMatchObject({ code: 'cidr_overlap' });
    // a second declared LAN inside the first declared one is refused too
    await expect(alloc('office_lan', { cidr: '192.168.1.0/25' })).rejects.toMatchObject({ code: 'cidr_overlap' });
  });

  it('releases an allocation and frees the range; the unique index covers planned ranges', async () => {
    const a = await alloc('mgmt_vpn');
    await h.planner.release(a.id, h.actor());
    expect((await h.planner.get(a.id))!.state).toBe('released');
    expect((await alloc('mgmt_vpn')).cidr).toBe('10.240.10.0/24');
    await expect(h.planner.release(a.id, h.actor())).rejects.toMatchObject({ code: 'not_found' });
    const dup = { _id: '11111111-1111-4111-8111-111111111111', cidr: '10.240.10.0/24', start: 1, end: 2, prefix: 24, purpose: 'reserved', source: 'planned', label: 'x', state: 'active', created_at: new Date(), updated_at: new Date(), created_by: 'o' };
    await expect(h.store.col('ip_allocations').insertOne(dup as never)).rejects.toMatchObject({ code: 11000 });
  });

  it('refuses to release a range used by an enabled VPN interface or a carrier handoff', async () => {
    const a = await alloc('mgmt_vpn');
    await h.store.col('vpn_interfaces').updateOne({ _id: 'mgmt' as never }, { $set: { enabled: true, allocation_id: a.id } });
    await expect(h.planner.release(a.id, h.actor())).rejects.toMatchObject({ code: 'allocation_in_use' });
    await h.store.col('vpn_interfaces').updateOne({ _id: 'mgmt' as never }, { $set: { enabled: false } });
    await h.planner.release(a.id, h.actor());
    const [c] = await h.planner.setFacts({ kind: 'carrier_handoff', id: 'h1' }, [{ cidr: '203.0.113.0/24', label: 'x', purpose: 'carrier' }], h.actor());
    await expect(h.planner.release(c!.id, h.actor())).rejects.toMatchObject({ code: 'allocation_in_use' });
  });

  it('enforces the 512 allocation limit', async () => {
    await h.planner.setObserved(
      Array.from({ length: 512 }, (_, i) => ({ cidr: `100.${64 + (i >> 8)}.${i & 255}.0/24`, label: `n${i}` })),
      'owner-1',
    );
    await expect(alloc('mgmt_vpn')).rejects.toMatchObject({ code: 'limit_reached' });
  });
});

import { makeInfraHarness, seedActiveOffice, type InfraHarness } from '../support/infra-harness';

const COMPLETE = {
  customerIp: '198.51.100.2',
  prefix: 30,
  gateway: '198.51.100.1',
  signallingCidrs: ['203.0.113.0/28'],
  mediaCidrs: ['203.0.113.64/26'],
  authType: 'ip',
  vpnPermission: 'approved',
};

describe('operator handoffs', () => {
  let h: InfraHarness;
  let sw: string;
  let router: string;
  beforeEach(async () => {
    h = await makeInfraHarness();
    sw = (await h.infra.hardware.createDevice({ kind: 'switch', model: 'crs326-24g-2s+rm', label: 'CRS326', os: 'routeros', rosVersion: '7.14.1' }, h.actor))._id;
    router = (await h.infra.hardware.createDevice({ kind: 'router', model: 'ccr2004-16g-2s+', label: 'CCR2004', os: 'routeros', rosVersion: '7.14.1' }, h.actor))._id;
  });
  afterEach(() => h.close());

  const create = (over: Record<string, unknown> = {}) =>
    h.infra.handoffs.create({ operator: 'jio', label: 'JIO-1', handoffType: 'ethernet_untagged', localVlan: 101, switch: { deviceId: sw, port: 'ether1' }, router: { deviceId: router, port: 'sfp-sfpplus1' }, carrier: COMPLETE, ...over }, h.actor);

  it('a new handoff has every carrier field empty: nothing is prefilled from the operator name', async () => {
    const v = await h.infra.handoffs.create({ operator: 'airtel', label: 'AIRTEL-1', handoffType: 'ethernet_untagged' }, h.actor);
    expect(v.status).toBe('not_configured');
    expect(v.carrier).toMatchObject({ customerIp: null, prefix: null, gateway: null, sipProxy: null, authType: null, vpnPermission: null, channels: null, codecs: [], signallingCidrs: [], mediaCidrs: [] });
    expect(Object.values(v.carrier).every((x) => x === null || (Array.isArray(x) && x.length === 0))).toBe(true);
  });

  it('reports exactly what is missing and who has to supply it', async () => {
    const v = await h.infra.handoffs.create({ operator: 'jio', label: 'JIO-X', handoffType: 'ethernet_untagged', carrier: { customerIp: '198.51.100.2' } }, h.actor);
    expect(v.status).toBe('awaiting_external');
    const r = await h.infra.handoffs.readiness(await h.infra.handoffs.get(v.id));
    const missing = Object.fromEntries(r.missing.map((m) => [m.field, m.suppliedBy]));
    expect(missing).toMatchObject({ prefix: 'carrier', gateway: 'carrier', signallingCidrs: 'carrier', mediaCidrs: 'carrier', authType: 'carrier', localVlan: 'owner', router: 'owner', switch: 'owner' });
    expect(missing).not.toHaveProperty('customerIp');
    expect(r.nextSteps.join(' ')).toMatch(/Ask the carrier/);
  });

  it('is ready once carrier and owner data are complete and the permission is approved', async () => {
    const v = await create();
    expect(v.status).toBe('ready');
    const r = await h.infra.handoffs.readiness(await h.infra.handoffs.get(v.id));
    expect(r.missing).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(r.nextSteps.join(' ')).toMatch(/Activate the handoff/);
  });

  it('stays awaiting while the VPN permission is unknown and is blocked when forbidden', async () => {
    expect((await create({ carrier: { ...COMPLETE, vpnPermission: 'unknown' } })).status).toBe('awaiting_external');
    const forbidden = await create({ label: 'JIO-2', localVlan: 102, carrier: { ...COMPLETE, vpnPermission: 'forbidden', customerIp: '198.51.100.6', signallingCidrs: ['203.0.113.16/28'], mediaCidrs: ['203.0.113.128/26'] }, switch: { deviceId: sw, port: 'ether2' } });
    expect(forbidden.status).toBe('blocked_permission');
    const r = await h.infra.handoffs.readiness(await h.infra.handoffs.get(forbidden.id));
    expect(r.nextSteps.join(' ')).toMatch(/direct carrier cloud SIP|carrier-approved local termination/);
    await expect(h.infra.handoffs.activate(forbidden.id, h.actor)).rejects.toMatchObject({ code: 'carrier_permission_missing' });
  });

  it('overlapping carrier networks block activation', async () => {
    await h.core.planner.allocate({ purpose: 'office_lan', cidr: '203.0.113.0/24', label: 'Office LAN', ownerRef: null }, h.actor);
    const v = await create();
    expect(v.status).toBe('blocked_overlap');
    await seedActiveOffice(h);
    await expect(h.infra.handoffs.activate(v.id, h.actor)).rejects.toMatchObject({ code: 'carrier_overlap' });
  });

  it('the carrier networks are recorded as facts of the handoff in the planner and released with it', async () => {
    const v = await create();
    const facts = h.core.allocs.filter((a) => a.state === 'active' && a.owner?.id === v.id);
    expect(facts.map((a) => a.cidr).sort()).toEqual(['198.51.100.0/30', '203.0.113.0/28', '203.0.113.64/26']);
    await h.infra.handoffs.delete(v.id, h.actor);
    expect(h.core.allocs.filter((a) => a.state === 'active' && a.owner?.id === v.id)).toHaveLength(0);
  });

  it('two handoffs cannot use the same VLAN on one switch', async () => {
    await create();
    await expect(create({ label: 'AIRTEL-1', operator: 'airtel', switch: { deviceId: sw, port: 'ether3' } })).rejects.toMatchObject({ code: 'vlan_collision' });
  });

  it('refuses ports that do not exist and keeps the port link in the device', async () => {
    await expect(create({ switch: { deviceId: sw, port: 'ether99' } })).rejects.toMatchObject({ code: 'validation_failed' });
    const v = await create();
    const dev = await h.infra.hardware.getDevice(sw);
    expect(dev.ports.find((p) => p.name === 'ether1')!.handoffId).toBe(v.id);
  });

  it('activation needs the office VPN and its router peer', async () => {
    const v = await create();
    await expect(h.infra.handoffs.activate(v.id, h.actor)).rejects.toMatchObject({ code: 'vpn_not_configured' });
  });

  it('activation allocates a transport port, marks the VPN for apply and lists the next steps', async () => {
    await seedActiveOffice(h);
    const v = await create();
    const a = await h.infra.handoffs.activate(v.id, h.actor);
    expect(a.handoff.activated).toBe(true);
    expect(a.handoff.transportPort).toBe(5071);
    expect(a.handoff.status).toBe('active');
    expect(a.nextSteps.join(' ')).toMatch(/office VPN/);
    expect((await h.infra.vpn.overview()).dirty).toBe(true);
    // the router peer is now allowed the carrier networks
    const peer = (await h.infra.vpn.overview()).peers.find((p) => p.kind === 'office_router')!;
    expect(peer.allowedIps).toEqual(expect.arrayContaining(['10.240.20.2/32', '203.0.113.0/28', '203.0.113.64/26']));
    await expect(h.infra.handoffs.activate(v.id, h.actor)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('concurrent activations never share a transport port', async () => {
    await seedActiveOffice(h);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const v = await create({
        label: `H-${i}`,
        operator: 'other',
        localVlan: 110 + i,
        switch: { deviceId: sw, port: `ether${5 + i}` },
        carrier: { ...COMPLETE, customerIp: `198.51.100.${2 + i * 4}`, gateway: `198.51.100.${1 + i * 4}`, signallingCidrs: [`203.0.113.${16 * (i + 1)}/28`], mediaCidrs: [`203.0.114.${64 * i}/26`] },
      });
      ids.push(v.id);
    }
    const r = await Promise.all(ids.map((id) => h.infra.handoffs.activate(id, h.actor)));
    const ports = r.map((x) => x.handoff.transportPort);
    expect(new Set(ports).size).toBe(3);
    expect(ports.every((p) => p! >= 5071 && p! <= 5079)).toBe(true);
  });

  it('at most nine handoffs (transport ports 5071-5079)', async () => {
    for (let i = 0; i < 9; i++) await h.infra.handoffs.create({ operator: 'other', label: `H${i}`, handoffType: 'carrier_cloud_sip' }, h.actor);
    await expect(h.infra.handoffs.create({ operator: 'other', label: 'H9', handoffType: 'carrier_cloud_sip' }, h.actor)).rejects.toMatchObject({ code: 'limit_reached' });
  });

  it('carrier transports only appear while the office interface is active, with trunks inside the signalling networks', async () => {
    await seedActiveOffice(h);
    const v = await create();
    await h.infra.handoffs.activate(v.id, h.actor);
    expect(await h.infra.handoffs.carrierTransports()).toEqual([]); // the office interface must be applied first
    await h.core.settle((await h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor)).id, 'committed');
    await h.store.col('sip_trunks').insertOne({ _id: 't1', name: 'jio-main', match_cidrs: ['203.0.113.0/28'], enabled: true } as never, { bypassDocumentValidation: true });
    await h.store.col('sip_trunks').insertOne({ _id: 't2', name: 'other', match_cidrs: ['192.0.2.0/24'], enabled: true } as never, { bypassDocumentValidation: true });
    const t = await h.infra.handoffs.carrierTransports();
    expect(t).toEqual([{ name: 'transport-carrier-jio', bind: '10.240.20.1:5071', externalAddress: '198.51.100.2', localNets: ['10.240.20.0/30'], trunkIds: ['jio-main'] }]);
    // the SIP service asks for them
    expect(await (h.carrierTransportsFn as () => Promise<unknown[]>)()).toEqual(t);
    await h.store.col('vpn_interfaces').updateOne({ _id: 'office' as never }, { $set: { state: 'pending_apply' } });
    expect(await h.infra.handoffs.carrierTransports()).toEqual([]);
  });

  it('feeds the address page with the customer IP and transport of each handoff', async () => {
    await seedActiveOffice(h);
    const v = await create();
    await h.infra.handoffs.activate(v.id, h.actor);
    await h.core.settle((await h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor)).id, 'committed');
    const info = await (h.core.carrierInfo as () => Promise<{ customerIp: string; transport: { bind: string } | null; active: boolean }[]>)();
    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({ customerIp: '198.51.100.2', active: true, transport: { bind: '10.240.20.1:5071' } });
  });

  it('SIP probe targets are limited to the signalling networks of an activated handoff', async () => {
    await seedActiveOffice(h);
    const v = await create({ carrier: { ...COMPLETE, sipProxy: '203.0.113.5:5080' } });
    await expect(h.infra.handoffs.probeTarget(v.id)).rejects.toMatchObject({ code: 'conflict' }); // not activated
    await h.infra.handoffs.activate(v.id, h.actor);
    expect(await h.infra.handoffs.probeTarget(v.id)).toEqual({ ip: '203.0.113.5', port: 5080 });
    expect(await h.infra.handoffs.probeTarget(v.id, '203.0.113.9')).toEqual({ ip: '203.0.113.9', port: 5080 });
    await expect(h.infra.handoffs.probeTarget(v.id, '8.8.8.8')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.handoffs.probeTarget(v.id, '127.0.0.1')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.handoffs.probeTarget(v.id, '10.240.10.1')).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('verified needs an answered OPTIONS probe and a recorded test call', async () => {
    await seedActiveOffice(h);
    const v = await create();
    await h.infra.handoffs.activate(v.id, h.actor);
    await expect(h.infra.handoffs.recordTestCall(v.id, 'TEST-1', h.actor)).rejects.toMatchObject({ code: 'conflict' });
    await h.infra.handoffs.recordDiagnostic(v.id, { at: 'now', sip: { status: 200 } });
    expect((await h.infra.handoffs.recordTestCall(v.id, 'TEST-1', h.actor)).status).toBe('verified');
    await h.infra.handoffs.recordDiagnostic(v.id, { at: 'now', sip: { status: null } });
    expect((await h.infra.handoffs.view(await h.infra.handoffs.get(v.id))).status).toBe('degraded');
  });

  it('a handoff sheet marks every blank for the carrier', async () => {
    const v = await h.infra.handoffs.create({ operator: 'bsnl', label: 'BSNL-1', handoffType: 'ethernet_untagged', carrier: { customerIp: '198.51.100.2' } }, h.actor);
    const a = await h.infra.handoffs.handoffSheet(v.id, h.actor);
    const text = (await h.infra.artifacts.preview(a.id)).content;
    expect(text).toContain('| Customer IP (assigned by the carrier)');
    expect(text).toContain('198.51.100.2');
    expect(text).toContain('________________');
    expect(text).toMatch(/permitted/);
  });

  it('deleting an activated handoff is refused', async () => {
    await seedActiveOffice(h);
    const v = await create();
    await h.infra.handoffs.activate(v.id, h.actor);
    await expect(h.infra.handoffs.delete(v.id, h.actor)).rejects.toMatchObject({ code: 'conflict' });
    await h.infra.handoffs.deactivate(v.id, h.actor);
    await h.infra.handoffs.delete(v.id, h.actor);
  });
});

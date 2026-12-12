import { makeInfraHarness, seedActiveOffice, type InfraHarness } from '../support/infra-harness';
import { generateWgKeyPair } from '../../src/network/vpn/wg-keys';

const COMPLETE = { customerIp: '198.51.100.2', prefix: 30, gateway: '198.51.100.1', signallingCidrs: ['203.0.113.0/28'], mediaCidrs: ['203.0.113.64/26'], authType: 'ip', vpnPermission: 'approved' };

describe('MikroTik manager', () => {
  let h: InfraHarness;
  let swId: string;
  let roId: string;
  beforeEach(async () => {
    h = await makeInfraHarness();
    const hw = h.infra.hardware;
    const sw = await hw.createDevice({ kind: 'switch', model: 'crs326-24g-2s+rm', label: 'CRS326', os: 'routeros', rosVersion: '7.14.1', mgmt: { vlanId: 10, port: 'ether2', address: '192.168.10.2/24', gateway: null }, bridgeName: 'bridge' }, h.actor);
    const ro = await hw.createDevice({ kind: 'router', model: 'ccr2004-16g-2s+', label: 'CCR2004', os: 'routeros', rosVersion: '7.14.1' }, h.actor);
    swId = sw._id;
    roId = ro._id;
    const ports = sw.ports.map((p) => (p.name === 'ether1' ? { ...p, role: 'carrier_access' as const } : p.name === 'ether2' ? { ...p, role: 'mgmt' as const } : p.name === 'sfp-sfpplus1' ? { ...p, role: 'trunk' as const, vlan: { mode: 'trunk' as const, pvid: null, tagged: [] } } : p));
    await hw.setPorts(swId, { ports }, h.actor);
    await seedActiveOffice(h);
    const v = await h.infra.handoffs.create({ operator: 'jio', label: 'JIO-1', handoffType: 'ethernet_untagged', localVlan: 101, switch: { deviceId: swId, port: 'ether1' }, router: { deviceId: roId, port: 'sfp-sfpplus1' }, carrier: COMPLETE }, h.actor);
    await h.infra.handoffs.activate(v.id, h.actor);
  });
  afterEach(() => h.close());

  it('generates the switch profiles, never marks them downloaded or verified, and re-generating is identical', async () => {
    const r1 = await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans', 'crs326-enable-filtering', 'rollback'] }, h.actor);
    expect(r1.artifacts).toHaveLength(3);
    expect(r1.artifacts.every((a) => a.runsOn === 'mikrotik_terminal' && a.format === 'rsc')).toBe(true);
    const text1 = (await h.infra.artifacts.preview(r1.artifacts[0]!.id)).content;
    expect(text1).toContain('vlan-ids=101 tagged=sfp-sfpplus1 untagged=ether1');
    const r2 = await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor);
    expect((await h.infra.artifacts.preview(r2.artifacts[0]!.id)).content).toBe(text1);
    expect(r2.artifacts[0]!.profile.version).toBe(r1.artifacts[0]!.profile.version);
    expect(r2.diffs[0]!.lines).toEqual([]); // dry run against the previous file: nothing changes
    const ov = await h.infra.routeros.overview();
    const swItem = ov.items.find((i) => i.device.id === swId)!;
    expect(swItem.profiles.map((p) => p.state)).toEqual(['generated', 'generated', 'generated']);
    expect(swItem.profiles.every((p) => !p.outdated)).toBe(true);
    expect(swItem.api.state).toBe('blocked');
  });

  it('a changed input produces a new revision, a diff, and marks the old state outdated', async () => {
    await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor);
    const dev = await h.infra.hardware.getDevice(swId);
    await h.infra.hardware.setPorts(swId, { ports: dev.ports.map((p) => (p.name === 'ether5' ? { ...p, role: 'lan' as const, vlan: { mode: 'access' as const, pvid: 20, tagged: [] } } : p)) }, h.actor);
    const ov = await h.infra.routeros.overview();
    expect(ov.items.find((i) => i.device.id === swId)!.profiles[0]!.outdated).toBe(true);
    const r = await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor);
    expect(r.artifacts[0]!.profile.version).toBe(2);
    expect(r.diffs[0]!.lines.some((l) => l.op === '+' && l.text.includes('ether5'))).toBe(true);
  });

  it('generates the router files from the real handoff and VPN data', async () => {
    const kp = h.core.wg!.interfaces[0]!.publicKey!;
    const r = await h.infra.routeros.generate(roId, { profiles: ['ccr2004-base', 'ccr2004-wireguard', 'ccr2004-firewall', 'rollback'] }, h.actor);
    const texts = await Promise.all(r.artifacts.map(async (a) => (await h.infra.artifacts.preview(a.id)).content));
    expect(texts[0]).toContain('to-addresses=10.240.20.1 to-ports=5071');
    expect(texts[1]).toContain(`public-key=${kp}`);
    expect(texts[1]).toContain('endpoint-address=203.0.113.10 endpoint-port=51821');
    expect(texts.join('\n')).not.toMatch(/private-key|preshared-key/);
  });

  it('SwOS devices get manual instructions only, with a clear refusal', async () => {
    const d = await h.infra.hardware.createDevice({ kind: 'switch', model: 'crs326-24g-2s+in', label: 'SWOS-SW', os: 'swos' }, h.actor);
    await expect(h.infra.routeros.generate(d._id, { profiles: ['crs326-vlans'] }, h.actor)).rejects.toMatchObject({ code: 'routeros_unsupported' });
    const list = await h.infra.artifacts.list({ kind: 'swos_instructions' });
    expect(list.items).toHaveLength(1);
    expect((await h.infra.routeros.overview()).items.find((i) => i.device.id === d._id)!.compatibility.ok).toBe(false);
  });

  it('refuses old RouterOS and unknown versions', async () => {
    await h.infra.hardware.updateDevice(swId, { rosVersion: '7.9' }, h.actor);
    await expect(h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor)).rejects.toMatchObject({ code: 'routeros_unsupported' });
  });

  it('an owner report is recorded but is never verification', async () => {
    const r = await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor);
    const st = await h.infra.routeros.importReport(swId, { artifactId: r.artifacts[0]!.id, outcome: 'imported' }, h.actor);
    expect(st).toMatchObject({ profile: 'crs326-vlans', state: 'owner_reported' });
    await expect(h.infra.routeros.importReport(swId, { artifactId: '00000000-0000-4000-8000-000000000000', outcome: 'imported' }, h.actor)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('verifies the switch from pasted output and reports mismatches', async () => {
    await h.infra.routeros.generate(swId, { profiles: ['crs326-vlans'] }, h.actor);
    const good = {
      source: 'paste',
      pastes: [
        { kind: 'resource', text: 'version: 7.14.1 (stable)\nboard-name: CRS326-24G-2S+' },
        { kind: 'bridge_ports', text: ' 0 bridge=bridge interface=ether1 pvid=101 frame-types=admit-only-untagged-and-priority-tagged\n 1 bridge=bridge interface=ether2 pvid=10 frame-types=admit-only-untagged-and-priority-tagged\n 2 bridge=bridge interface=sfp-sfpplus1 pvid=1 frame-types=admit-only-vlan-tagged' },
        { kind: 'bridge_vlans', text: ' 0 bridge=bridge vlan-ids=101 tagged=sfp-sfpplus1 untagged=ether1\n 1 bridge=bridge vlan-ids=10 tagged=bridge,sfp-sfpplus1 untagged=ether2' },
        { kind: 'addresses', text: ' 0 address=192.168.10.2/24 interface=vlan10-mgmt' },
      ],
    };
    const ok = await h.infra.routeros.verify(swId, good, h.actor);
    expect(ok.status).toBe('verified');
    expect(ok.checks.every((c) => c.ok)).toBe(true);
    const dev = await h.infra.hardware.getDevice(swId);
    expect(dev.config.profiles!['crs326-vlans']!.state).toBe('verified');
    expect(dev.verification!.status).toBe('verified');

    const bad = { source: 'paste', pastes: [{ kind: 'bridge_vlans', text: ' 0 bridge=bridge vlan-ids=101 tagged=sfp-sfpplus1 untagged=ether7' }] };
    const r = await h.infra.routeros.verify(swId, bad, h.actor);
    expect(r.status).toBe('mismatch');
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name).join('|')).toContain('VLAN 101');
    expect((await h.infra.hardware.getDevice(swId)).config.profiles!['crs326-vlans']!.state).toBe('mismatch');
  });

  it('verification of a router also checks the VPS side (handshake and route) and ignores keys in the paste', async () => {
    await h.infra.routeros.generate(roId, { profiles: ['ccr2004-base', 'ccr2004-wireguard'] }, h.actor);
    const peer = await h.infra.vpn.officeRouterPeer();
    const now = Math.floor(h.clock.now.getTime() / 1000);
    h.core.wg!.interfaces[0]!.peers = [{ publicKey: peer!.public_key, endpoint: '198.51.100.99:13231', allowedIps: [], latestHandshake: now - 20, rxBytes: 1, txBytes: 1, keepalive: 25 }];
    h.core.routes.set('203.0.113.1', { dev: 'wg-bzoffice', viaWireguard: true });
    const srv = h.core.wg!.interfaces[0]!.publicKey;
    const r = await h.infra.routeros.verify(
      roId,
      {
        source: 'paste',
        pastes: [
          { kind: 'addresses', text: ' 0 address=198.51.100.2/30 interface=vlan101-jio\n 1 address=10.240.20.2/30 interface=wg-betazen' },
          { kind: 'routes', text: ' 0 As dst-address=203.0.113.0/28 gateway=198.51.100.1\n 1 As dst-address=203.0.113.64/26 gateway=198.51.100.1' },
          { kind: 'wg_peers', text: ` 0 interface=wg-betazen public-key="${srv}" private-key="${generateWgKeyPair().privateKey}" allowed-address=10.240.20.1/32` },
        ],
      },
      h.actor,
    );
    expect(r.ignoredSecrets).toBe(1);
    expect(r.status).toBe('verified');
    expect(r.checks.map((c) => c.name)).toEqual(expect.arrayContaining(['office tunnel handshake (VPS side)', 'VPS route to a carrier network']));
    expect(JSON.stringify(r)).not.toMatch(/private-key/);
    // a stale handshake makes it a mismatch even if the router output is right
    h.core.wg!.interfaces[0]!.peers[0]!.latestHandshake = now - 900;
    expect((await h.infra.routeros.verify(roId, { source: 'paste', pastes: [{ kind: 'addresses', text: ' 0 address=198.51.100.2/30 interface=vlan101-jio' }] }, h.actor)).status).toBe('mismatch');
  });

  it('refuses a verification with nothing to check, and API verification while blocked', async () => {
    await expect(h.infra.routeros.verify(swId, { source: 'paste', pastes: [{ kind: 'routes', text: ' 0 dst-address=1.1.1.0/24 gateway=1.1.1.1' }] }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.routeros.verify(swId, { source: 'api' }, h.actor)).rejects.toMatchObject({ code: 'routeros_api_blocked' });
    await expect(h.infra.routeros.testApi(swId, h.actor)).rejects.toMatchObject({ code: 'routeros_api_blocked' });
  });

  it('API access: host must be inside a management network; the password goes to the vault only', async () => {
    await expect(h.infra.routeros.putApi(swId, { enabled: true, host: '8.8.8.8', username: 'bz-ro', password: 'pw' }, h.actor)).rejects.toMatchObject({ code: 'routeros_api_blocked' });
    await expect(h.infra.routeros.putApi(swId, { enabled: true, host: '192.168.10.2', username: 'bz-ro', password: 'pw' }, h.actor)).rejects.toMatchObject({ code: 'routeros_api_blocked' });
    await h.core.planner.allocate({ purpose: 'mgmt_lan', cidr: '192.168.10.0/24', label: 'Mgmt LAN', ownerRef: null }, h.actor);
    const s = await h.infra.routeros.putApi(swId, { enabled: true, host: '192.168.10.2', username: 'bz-ro', password: 'Sup3rSecretApiPw' }, h.actor);
    expect(s.state).toBe('pin_pending');
    expect(JSON.stringify(await h.store.col('hardware_devices').findOne({ _id: swId as never }))).not.toContain('Sup3rSecretApiPw');
    expect(JSON.stringify(await h.store.col('audit_logs').find({}).toArray())).not.toContain('Sup3rSecretApiPw');
    expect(await h.vault.getByName(`routeros.api.${swId}`)).toBe('Sup3rSecretApiPw');
    const pinned = await h.infra.routeros.putApi(swId, { enabled: true, host: '192.168.10.2', username: 'bz-ro', certSha256: 'ab'.repeat(32) }, h.actor);
    expect(pinned.state).toBe('ready');
    await h.infra.routeros.deleteApi(swId, h.actor);
    expect(await h.vault.getByName(`routeros.api.${swId}`)).toBeNull();
    expect((await h.infra.routeros.overview()).items.find((i) => i.device.id === swId)!.api.state).toBe('blocked');
  });
});

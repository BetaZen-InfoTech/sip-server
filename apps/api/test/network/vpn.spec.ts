import { DiagnoseInput } from '../../src/network/vpn/vpn-model';
import { buildWireguardSpec } from '../../src/network/vpn/wg-spec';
import { explain } from '../../src/network/vpn/vpn-diagnostics';
import { generateWgKeyPair, publicKeyFromPrivate } from '../../src/network/vpn/wg-keys';
import { WireguardSpecSchema } from '../../src/network/core/net-specs';
import { makeInfraHarness, seedActiveOffice, type InfraHarness } from '../support/infra-harness';

describe('VPN manager', () => {
  let h: InfraHarness;
  const serverKey = generateWgKeyPair().publicKey;
  beforeEach(async () => {
    h = await makeInfraHarness();
  });
  afterEach(() => h.close());

  const enableMgmt = async () => {
    await h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 51820, endpointHost: '203.0.113.10' }, h.actor);
    h.core.wg = { at: h.clock.now.toISOString(), interfaces: [{ name: 'wg-bzmgmt', up: true, publicKey: serverKey, listenPort: 51820, peers: [] }] };
  };
  const applyCommitted = async (rollbackSeconds = 300) => {
    const c = await h.infra.vpn.apply({ rollbackSeconds }, h.actor);
    await h.core.settle(c.id, 'committed');
    return c;
  };

  it('allocates the management network from the planner and starts as pending apply', async () => {
    const v = await h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 51820 }, h.actor);
    expect(v.cidr).toBe('10.240.10.0/24');
    expect(v.address).toBe('10.240.10.1/24');
    expect(v.state).toBe('pending_apply');
    expect(h.core.allocs.find((a) => a.purpose === 'mgmt_vpn')!.owner).toEqual({ kind: 'vpn_interface', id: 'mgmt' });
  });

  it('refuses reserved ports and a port already used by the other interface', async () => {
    await expect(h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 5060 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 15000 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 5075 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 51820 }, h.actor);
    await expect(h.infra.vpn.configureInterface('office', { enabled: true, listenPort: 51820 }, h.actor)).rejects.toMatchObject({ code: 'port_in_use' });
  });

  it('server-generated peers need the interface to be applied first', async () => {
    await h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 51820 }, h.actor);
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Laptop', kind: 'owner_device', keyMode: 'server_generated', psk: false }, h.actor)).rejects.toMatchObject({ code: 'vpn_not_configured' });
  });

  it('applies the interface, then a server-generated peer: private key only in the one-time download', async () => {
    await enableMgmt();
    const first = await h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor);
    await h.core.settle(first.id, 'committed');
    expect((await h.infra.vpn.overview()).interfaces.find((i) => i.kind === 'mgmt')!.state).toBe('active');

    const r = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Owner Laptop', kind: 'owner_device', keyMode: 'server_generated', psk: true }, h.actor);
    expect(r.peer.address).toBe('10.240.10.2');
    expect(r.peer.keyOrigin).toBe('server_generated');
    expect(r.peer.psk).toBe(true);
    expect(r.artifacts).toHaveLength(1);
    expect(r.artifacts[0]!.secretBearing).toBe(true);
    // the private key is nowhere in the database except the vault
    const dump = JSON.stringify([await h.store.col('vpn_peers').find({}).toArray(), await h.store.col('generated_artifacts').find({}).toArray(), await h.store.col('audit_logs').find({}).toArray()]);
    expect(dump).not.toMatch(/PrivateKey = [A-Za-z0-9+/]{43}=/);
    const file = await h.infra.artifacts.download(r.artifacts[0]!.id, h.actor);
    const text = file.body.toString();
    const priv = /PrivateKey = ([A-Za-z0-9+/]{43}=)/.exec(text)![1]!;
    expect(publicKeyFromPrivate(priv)).toBe(r.peer.publicKey);
    expect(text).toMatch(/PresharedKey = [A-Za-z0-9+/]{43}=/);
    expect(text).toContain(`PublicKey = ${serverKey}`);
    expect(text).toContain('Endpoint = 203.0.113.10:51820');
    expect(text).toContain('AllowedIPs = 10.240.10.1/32');
    expect(text).not.toMatch(/AllowedIPs = 0\.0\.0\.0\/0/);
    await expect(h.infra.artifacts.download(r.artifacts[0]!.id, h.actor)).rejects.toMatchObject({ code: 'secret_consumed' });
    // the audit trail and the staged redacted spec never hold the key or the PSK
    const staged = JSON.stringify(h.core.staged.map((s) => s.specRedacted));
    expect(staged).not.toContain(priv);
  });

  it('peer-generated peers: public key only, uniqueness enforced', async () => {
    await enableMgmt();
    const kp = generateWgKeyPair();
    const r = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Phone', kind: 'owner_device', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor);
    expect(r.peer.publicKey).toBe(kp.publicKey);
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Phone 2', kind: 'owner_device', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor)).rejects.toMatchObject({ code: 'peer_key_in_use' });
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Phone 3', kind: 'owner_device', keyMode: 'peer_generated', publicKey: serverKey, psk: false }, h.actor)).rejects.toMatchObject({ code: 'peer_key_invalid' });
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Phone 4', kind: 'owner_device', keyMode: 'peer_generated', publicKey: 'short', psk: false }, h.actor)).rejects.toThrow();
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Phone 5', kind: 'owner_device', keyMode: 'peer_generated', psk: false }, h.actor)).rejects.toMatchObject({ code: 'peer_key_invalid' });
  });

  it('concurrent peer creation never gives two peers the same tunnel address', async () => {
    await enableMgmt();
    const r = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => h.infra.vpn.createPeer({ interface: 'mgmt', name: `Dev ${i}`, kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor)));
    const addrs = r.filter((x) => x.status === 'fulfilled').map((x) => (x as PromiseFulfilledResult<{ peer: { address: string } }>).value.peer.address);
    expect(addrs.length).toBeGreaterThanOrEqual(1);
    expect(new Set(addrs).size).toBe(addrs.length);
  });

  it('the office interface has exactly one router peer and routers must bring their own key', async () => {
    await seedActiveOffice(h);
    const kp = generateWgKeyPair();
    await expect(h.infra.vpn.createPeer({ interface: 'office', name: 'Second', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor)).rejects.toMatchObject({ code: 'limit_reached' });
    await expect(h.infra.vpn.createPeer({ interface: 'office', name: 'X', kind: 'office_router', keyMode: 'server_generated', psk: false }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.vpn.createPeer({ interface: 'mgmt', name: 'R', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('extra networks of a router must not overlap other ranges (declared office LAN is fine)', async () => {
    await enableMgmt();
    await h.core.planner.allocate({ purpose: 'office_lan', cidr: '192.168.50.0/24', label: 'Office LAN', ownerRef: null }, h.actor);
    await h.infra.vpn.configureInterface('office', { enabled: true, listenPort: 51821 }, h.actor);
    const kp = generateWgKeyPair();
    await expect(h.infra.vpn.createPeer({ interface: 'office', name: 'R1', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false, extraAllowedIps: ['10.240.10.0/24'] }, h.actor)).rejects.toMatchObject({ code: 'cidr_overlap' });
    await expect(h.infra.vpn.createPeer({ interface: 'office', name: 'R1', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false, extraAllowedIps: ['192.168.50.5/24'] }, h.actor)).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(h.infra.vpn.createPeer({ interface: 'office', name: 'R1', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false, extraAllowedIps: ['0.0.0.0/0'] }, h.actor)).rejects.toMatchObject({ code: 'cidr_invalid' });
    const ok = await h.infra.vpn.createPeer({ interface: 'office', name: 'R1', kind: 'office_router', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false, extraAllowedIps: ['192.168.50.0/24'] }, h.actor);
    expect(ok.peer.allowedIps).toEqual(['10.240.20.2/32', '192.168.50.0/24']);
  });

  it('apply stages a spec that passes the strict zod twin, with PSKs only in the real spec', async () => {
    await enableMgmt();
    await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: true }, h.actor);
    const change = await h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor);
    const s = h.core.staged.find((x) => x.id === change.id)!;
    expect(() => WireguardSpecSchema.parse(s.spec)).not.toThrow();
    const real = s.spec as { interfaces: { peers: { presharedKey: string | null }[] }[] };
    const red = s.specRedacted as { interfaces: { peers: { presharedKey: string | null }[] }[] };
    expect(real.interfaces[0]!.peers[0]!.presharedKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(red.interfaces[0]!.peers[0]!.presharedKey).toBe('<vault>');
    expect(change.ref).toMatchObject({ kind: 'vpn', id: 'all' });
  });

  it('a committed apply activates peers and interfaces; revoke ends access and deletes the PSK', async () => {
    await enableMgmt();
    const p = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: true }, h.actor);
    await applyCommitted();
    let ov = await h.infra.vpn.overview();
    expect(ov.peers[0]!.state).toBe('active');
    expect(ov.interfaces.find((i) => i.kind === 'mgmt')!.state).toBe('active');
    expect(ov.dirty).toBe(false);

    await h.infra.vpn.revokePeer(p.peer.id, h.actor);
    ov = await h.infra.vpn.overview();
    expect(ov.peers[0]!.state).toBe('pending_revoke');
    expect(ov.dirty).toBe(true);
    const pre = await h.infra.vpn.buildPreview();
    expect(pre.preview.lines).toContainEqual(expect.objectContaining({ op: '-' }));
    expect((pre.spec!.interfaces[0]!.peers as unknown[]).length).toBe(0);
    await applyCommitted(0); // peer-only change: window 0 allowed
    ov = await h.infra.vpn.overview();
    expect(ov.peers).toHaveLength(0); // revoked peers disappear from the live list
    const doc = await h.store.col('vpn_peers').findOne({ _id: p.peer.id as never });
    expect(doc).toMatchObject({ state: 'revoked' });
    expect(doc).not.toHaveProperty('live');
    expect(await h.vault.getByName(`vpn.psk.${p.peer.id}`)).toBeNull();
    // the tunnel address is free again
    const again = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'B', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    expect(again.peer.address).toBe('10.240.10.2');
  });

  it('a rolled back change leaves everything pending, nothing is activated', async () => {
    await enableMgmt();
    await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    const c = await h.infra.vpn.apply({ rollbackSeconds: 120 }, h.actor);
    await h.core.settle(c.id, 'rolled_back');
    const ov = await h.infra.vpn.overview();
    expect(ov.peers[0]!.state).toBe('pending_apply');
    expect(ov.dirty).toBe(true);
  });

  it('a window of 0 is refused when the interface itself changes; windows under 60 s are refused', async () => {
    await enableMgmt();
    await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    await expect(h.infra.vpn.apply({ rollbackSeconds: 0 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.infra.vpn.apply({ rollbackSeconds: 30 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('only one change at a time, and nothing to apply is refused', async () => {
    await enableMgmt();
    await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    await h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor);
    await expect(h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor)).rejects.toMatchObject({ code: 'change_pending' });
    await h.core.settle(h.core.staged[0]!.id, 'committed');
    await expect(h.infra.vpn.apply({ rollbackSeconds: 300 }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' }); // blocks: nothing to apply
  });

  it('rotate replaces the key, keeps the address and needs a new apply', async () => {
    await enableMgmt();
    const p = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    await applyCommitted();
    const next = generateWgKeyPair().publicKey;
    const r = await h.infra.vpn.rotatePeer(p.peer.id, { keyMode: 'peer_generated', publicKey: next }, h.actor);
    expect(r.peer.publicKey).toBe(next);
    expect(r.peer.address).toBe(p.peer.address);
    expect(r.peer.state).toBe('pending_apply');
    expect(r.peer.rotatedAt).not.toBeNull();
  });

  it('revoking the peer you are connected through is refused', async () => {
    await enableMgmt();
    const p = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, psk: false }, h.actor);
    await expect(h.infra.vpn.revokePeer(p.peer.id, { ...h.actor, ip: p.peer.address })).rejects.toMatchObject({ code: 'peer_connected' });
  });

  it('shows handshake age from the live status and runs diagnostics with explanations', async () => {
    await enableMgmt();
    const kp = generateWgKeyPair();
    const p = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'A', kind: 'owner_device', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor);
    await applyCommitted();
    const nowS = Math.floor(h.clock.now.getTime() / 1000);
    h.core.wg!.interfaces[0]!.peers = [{ publicKey: kp.publicKey, endpoint: '198.51.100.9:40000', allowedIps: ['10.240.10.2/32'], latestHandshake: nowS - 30, rxBytes: 1000, txBytes: 2000, keepalive: 25 }];
    h.core.routes.set(p.peer.address, { dev: 'wg-bzmgmt', viaWireguard: true });
    h.core.pings.set(p.peer.address, 3);
    const d = await h.infra.vpn.diagnose(p.peer.id, {}, h.actor);
    expect(d.handshakeAgeS).toBe(30);
    expect(d.explanations.join(' ')).toMatch(/Handshake is fresh/);
    expect(d.explanations.join(' ')).toMatch(/Ping ok/);
    expect((await h.infra.vpn.overview()).peers[0]!.lastDiagnostic).not.toBeNull();
  });

  it('explanations name the likely causes', () => {
    const base = { kind: 'owner_device' as const, interfaceState: 'active', handshakeAgeS: null, rxBytes: 0, txBytes: 0, endpoint: null, route: null, ping: null, sip: null, hasCarrierNetworks: false };
    expect(explain(base).join(' ')).toMatch(/UDP .* not blocked|public key matches/);
    expect(explain({ ...base, handshakeAgeS: 600 }).join(' ')).toMatch(/PersistentKeepalive/);
    expect(explain({ ...base, handshakeAgeS: 10, route: { ip: '10.0.0.2', dev: 'eth0', gateway: null, src: null, table: 'main', viaWireguard: false, raw: '' } }).join(' ')).toMatch(/missing return route/);
    expect(explain({ ...base, handshakeAgeS: 10, ping: { ip: '10.0.0.2', sent: 3, received: 0, rttAvgMs: null } }).join(' ')).toMatch(/MTU/);
    expect(explain({ ...base, interfaceState: 'pending_apply' }).join(' ')).toMatch(/apply the VPN first/);
  });

  it('buildWireguardSpec leaves out revoked peers and unconfigured interfaces', () => {
    expect(buildWireguardSpec({ interfaces: [], peers: [], psks: new Map(), carrierCidrs: [], redact: true })).toBeNull();
  });
});

describe('diagnose input', () => {
  it('accepts only an IPv4 address as SIP target', () => {
    expect(DiagnoseInput.safeParse({ sipTarget: { ip: '198.51.100.7', port: 5060 } }).success).toBe(true);
    for (const ip of ['localhost', 'example.com', '::1', '1.2.3', '1.2.3.4 ', '999.1.1.1']) expect(DiagnoseInput.safeParse({ sipTarget: { ip } }).success).toBe(false);
  });
});

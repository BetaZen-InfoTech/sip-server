import { generateWgKeyPair } from '../../src/network/vpn/wg-keys';
import { makeInfraHarness, type InfraHarness } from '../support/infra-harness';

describe('VPN apply: lock-out through the requester tunnel and route replacement', () => {
  let h: InfraHarness;
  const serverKey = generateWgKeyPair().publicKey;
  beforeEach(async () => {
    h = await makeInfraHarness();
  });
  afterEach(() => h.close());

  const settle = async (rollbackSeconds = 300) => {
    const c = await h.infra.vpn.apply({ rollbackSeconds }, h.actor);
    await h.core.settle(c.id, 'committed');
  };

  /** Management VPN with one live owner peer; the requester comes from that peer's tunnel address. */
  async function ownerOnTunnel() {
    await h.infra.vpn.configureInterface('mgmt', { enabled: true, listenPort: 51820, endpointHost: '203.0.113.10' }, h.actor);
    h.core.wg = { at: h.clock.now.toISOString(), interfaces: [{ name: 'wg-bzmgmt', up: true, publicKey: serverKey, listenPort: 51820, peers: [] }] };
    await settle();
    const kp = generateWgKeyPair();
    const r = await h.infra.vpn.createPeer({ interface: 'mgmt', name: 'Owner Laptop', kind: 'owner_device', keyMode: 'peer_generated', publicKey: kp.publicKey, psk: false }, h.actor);
    await settle();
    h.core.wg = {
      at: h.clock.now.toISOString(),
      interfaces: [
        { name: 'wg-bzmgmt', up: true, publicKey: serverKey, listenPort: 51820, peers: [{ publicKey: kp.publicKey, endpoint: '198.51.100.7:40000', allowedIps: [`${r.peer.address}/32`], latestHandshake: 1, rxBytes: 1, txBytes: 1, keepalive: 25 }] },
      ],
    };
    return { peer: r.peer, tunnelActor: { ...h.actor, ip: r.peer.address as string, meta: { ...h.actor.meta, ip: r.peer.address as string } } };
  }

  it('revoking the peer the requester comes through needs a rollback window, and says why', async () => {
    const { peer, tunnelActor } = await ownerOnTunnel();
    await h.infra.vpn.revokePeer(peer.id as string, h.actor); // revokePeer itself refuses the requester's own peer; another session (or a disabled interface) still cuts the tunnel
    const p = await h.infra.vpn.preview(tunnelActor);
    expect(p.warnings.join(' ')).toMatch(/connected through the VPN peer .* removes or disables it/);
    await expect(h.infra.vpn.apply({ rollbackSeconds: 0 }, tunnelActor)).rejects.toMatchObject({ code: 'validation_failed', message: expect.stringMatching(/rollback window of 60 to 1800 seconds is required/) });
    await expect(h.infra.vpn.apply({ rollbackSeconds: 300 }, tunnelActor)).resolves.toMatchObject({ kind: 'wireguard', state: 'awaiting_confirmation' });
  });

  it('the same revoke from a requester who is not on that tunnel keeps the window-0 behaviour', async () => {
    const { peer } = await ownerOnTunnel();
    await h.infra.vpn.revokePeer(peer.id as string, h.actor);
    expect((await h.infra.vpn.preview(h.actor)).warnings.join(' ')).not.toMatch(/connected through the VPN peer/);
    await expect(h.infra.vpn.apply({ rollbackSeconds: 0 }, h.actor)).resolves.toMatchObject({ kind: 'wireguard' });
  });

  it('an allowed network that already has a non-WireGuard route is refused in the preview', async () => {
    await ownerOnTunnel();
    await h.infra.vpn.configureInterface('office', { enabled: true, listenPort: 51821, endpointHost: '203.0.113.10' }, h.actor);
    await h.infra.vpn.createPeer({ interface: 'office', name: 'CCR2004', kind: 'office_router', keyMode: 'peer_generated', publicKey: generateWgKeyPair().publicKey, extraAllowedIps: ['198.18.0.0/16'] }, h.actor);
    expect((await h.infra.vpn.preview(h.actor)).blocks.join(' ')).not.toMatch(/already routed/);
    h.core.discovery.latest = async () => ({ id: 'd1', at: h.clock.now.toISOString(), data: { routes: [{ dst: '198.18.0.0/16', dev: 'eth1', gateway: '10.9.9.1', table: 'main', protocol: 'static' }] } as never });
    const blocks = (await h.infra.vpn.preview(h.actor)).blocks.join(' ');
    expect(blocks).toMatch(/198\.18\.0\.0\/16 is already routed on this server \(eth1 via 10\.9\.9\.1\); the VPN route would replace it/);
  });
});

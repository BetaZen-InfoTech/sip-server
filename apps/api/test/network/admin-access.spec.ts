import { makeNetHarness, type NetHarness } from '../support/net-harness';

describe('admin access restriction', () => {
  let h: NetHarness;
  beforeEach(async () => {
    h = await makeNetHarness();
    await h.store.col('vpn_interfaces').updateOne({ _id: 'mgmt' as never }, { $set: { address: '10.240.10.1/24', enabled: true } });
  });
  afterEach(async () => h.close());

  it('defaults to open and offers the management VPN and the current address as suggestions', async () => {
    const v = await h.adminAccess.view(h.actor('203.0.113.9'), null);
    expect(v).toMatchObject({ mode: 'open', allow: [], requesterIp: '203.0.113.9', requesterAllowed: true });
    expect(v.suggested).toEqual(['10.240.10.0/24', '203.0.113.9/32']);
  });

  it('refuses a list that excludes the requester, an empty list and unknown requesters', async () => {
    const out = await h.adminAccess.preview({ mode: 'restricted', allow: ['198.51.100.0/24'] }, h.actor('203.0.113.9'));
    expect(out.preview.blocks.join()).toMatch(/lock you out/);
    await expect(h.adminAccess.apply({ mode: 'restricted', allow: ['198.51.100.0/24'], rollbackSeconds: 120 }, h.actor('203.0.113.9'))).rejects.toMatchObject({ code: 'lockout_risk' });
    expect((await h.adminAccess.preview({ mode: 'restricted', allow: [] }, h.actor())).preview.blocks.length).toBeGreaterThan(0);
    expect((await h.adminAccess.preview({ mode: 'restricted', allow: ['203.0.113.9/32'] }, h.actor('2001:db8::1'))).preview.blocks.join()).toMatch(/could not be determined/);
    await expect(h.adminAccess.preview({ mode: 'restricted', allow: ['0.0.0.0/0'] }, h.actor())).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(h.adminAccess.preview({ mode: 'restricted', allow: ['203.0.113.9/24'] }, h.actor())).rejects.toMatchObject({ code: 'cidr_invalid' });
    expect(h.jobs).toHaveLength(0);
  });

  it('accepts a list with the requester, warns about the VPN path, IPv6 and handshakes', async () => {
    h.writeJson('discovery.json', JSON.parse((await import('node:fs')).readFileSync(`${__dirname}/../fixtures/network/discovery-basic.json`, 'utf8')));
    await h.discovery.commit({ _id: 'j', requested_by: 'owner-1' } as never);
    const { preview, spec } = await h.adminAccess.preview({ mode: 'restricted', allow: ['203.0.113.9', '10.240.10.0/24'] }, h.actor('203.0.113.9'));
    expect(spec.allow).toEqual(['203.0.113.9/32', '10.240.10.0/24']);
    expect(preview.blocks).toEqual([]);
    const w = preview.warnings.join('\n');
    expect(w).toMatch(/did not come through the management VPN/);
    expect(w).toMatch(/global IPv6/);
    expect(w).toMatch(/No management VPN peer has completed a handshake/);
    expect(preview.lines.map((l) => l.text)).toEqual(expect.arrayContaining(['allow 127.0.0.1; allow ::1;', 'allow 10.240.10.0/24;', 'deny all;']));
    expect(preview.affects.join()).toMatch(/\/v1/);
    // a recent handshake removes that warning
    h.writeJson('wg.json', { at: 'x', interfaces: [{ name: 'wg-bzmgmt', up: true, publicKey: null, listenPort: 51820, peers: [{ publicKey: 'k', endpoint: null, allowedIps: [], latestHandshake: h.clock.now.getTime() / 1000 - 30, rxBytes: 1, txBytes: 1, keepalive: 25 }] }] });
    expect((await h.adminAccess.preview({ mode: 'restricted', allow: ['203.0.113.9', '10.240.10.0/24'] }, h.actor('203.0.113.9'))).preview.warnings.join()).not.toMatch(/handshake/);
  });

  it('apply stages an admin_access change; only a committed change updates the recorded mode', async () => {
    const v = await h.adminAccess.apply({ mode: 'restricted', allow: ['203.0.113.9/32'], rollbackSeconds: 120 }, h.actor('203.0.113.9'));
    expect(v).toMatchObject({ kind: 'admin_access', state: 'staging' });
    expect(h.jobs[0]).toMatchObject({ op: 'net.stage', params: { kind: 'admin_access', requesterIp: '203.0.113.9' }, payload: { spec: { v: 1, mode: 'restricted', allow: ['203.0.113.9/32'] } } });
    const deadline = new Date(h.clock.now.getTime() + 120_000).toISOString();
    h.writeStatus(v.id, { kind: 'admin_access', state: 'awaiting_confirmation', deadline });
    await h.changes.reconcile();
    expect((await h.adminAccess.view(h.actor('203.0.113.9'), null)).mode).toBe('open');
    // confirm must come from an address inside the new list
    await expect(h.changes.confirm(v.id, h.actor('198.51.100.5'))).rejects.toMatchObject({ code: 'confirm_not_allowed' });
    expect(h.jobs.filter((j) => j.op === 'net.confirm')).toHaveLength(0);
    h.onStart = (j) => {
      if (j.op === 'net.confirm') h.writeStatus(v.id, { kind: 'admin_access', state: 'committed', deadline });
    };
    await h.changes.confirm(v.id, h.actor('203.0.113.9'));
    const after = await h.adminAccess.view(h.actor('198.51.100.5'), null);
    expect(after).toMatchObject({ mode: 'restricted', allow: ['203.0.113.9/32'], requesterAllowed: false });
  });

  it('a timer rollback leaves the mode open', async () => {
    const v = await h.adminAccess.apply({ mode: 'restricted', allow: ['203.0.113.9/32'], rollbackSeconds: 60 }, h.actor('203.0.113.9'));
    h.writeStatus(v.id, { kind: 'admin_access', state: 'rolled_back', rolledBackBy: 'timer' });
    await h.changes.reconcile();
    expect((await h.adminAccess.view(h.actor(), null)).mode).toBe('open');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { observedKey, parseUfwLine, parseUfwNumbered } from '../../src/network/core/ufw-parse';
import { normalizeRule, staticGuards } from '../../src/network/core/firewall.service';
import { makeNetHarness, type NetHarness } from '../support/net-harness';

const fx = (n: string) => readFileSync(join(__dirname, '..', 'fixtures', 'network', n), 'utf8');
const lines = fx('ufw-numbered.txt').split('\n').filter(Boolean);

describe('ufw numbered parser', () => {
  const rules = parseUfwNumbered(lines);
  it('parses every fixture line', () => expect(rules).toHaveLength(lines.length));

  it('splits port, protocol, interface, family, source and comment', () => {
    const by = (n: number) => rules.find((r) => r.num === n)!;
    expect(by(1)).toMatchObject({ to: '22/tcp', port: '22', proto: 'tcp', action: 'allow', direction: 'in', from: 'Anywhere', comment: '', tag: 'other', v6: false, iface: null });
    expect(by(2)).toMatchObject({ comment: 'HTTP -> HTTPS redirect', tag: 'installer' });
    expect(by(4)).toMatchObject({ port: '5060', proto: 'udp', from: '203.0.113.0/28', tag: 'betazen-sip' });
    expect(by(5).tag).toBe('betazen-turn');
    expect(by(7)).toMatchObject({ port: '443', proto: 'tcp', iface: 'wg-bzmgmt', tag: 'betazen-wg' });
    expect(by(8)).toMatchObject({ port: '9', proto: 'udp', from: '192.0.2.0/24', tag: 'betazen-owner' });
    expect(by(9)).toMatchObject({ action: 'deny', to: 'Anywhere', port: null, proto: 'any', from: '192.0.2.128/25', tag: 'betazen-owner' });
    expect(by(10)).toMatchObject({ v6: true, port: '22', from: 'Anywhere' });
    expect(by(11)).toMatchObject({ v6: true, tag: 'betazen-wg' });
    expect(by(12)).toMatchObject({ to: 'Anywhere', iface: 'wg-bzoffice', from: '10.0.0.0/8' });
  });

  it('builds owner keys comparable with the desired rules', () => {
    expect(observedKey(rules.find((r) => r.num === 8)!)).toBe('allow|udp|9|192.0.2.0/24|-');
    expect(observedKey(rules.find((r) => r.num === 9)!)).toBe('deny|any|-|192.0.2.128/25|-');
  });

  it('ignores lines that are not rules', () => {
    expect(parseUfwLine('Status: active')).toBeNull();
    expect(parseUfwLine('--')).toBeNull();
    expect(parseUfwLine('[ x] nope')).toBeNull();
  });
});

describe('owner rule guards', () => {
  const rule = (o: Record<string, unknown>) => normalizeRule({ action: 'allow', proto: 'tcp', port: '443', from: 'any', iface: null, ...o } as never);
  it('never-public ports cannot be opened to any', () => {
    for (const p of [27017, 6379, 8088, 5038, 3000, 3001, 9464]) expect(staticGuards(rule({ port: String(p) }))).toMatch(/never be opened/);
    expect(staticGuards(rule({ port: '6000:7000' }))).toMatch(/6379/);
    expect(staticGuards(rule({ port: '6379', from: '192.0.2.5' }))).toBeNull();
  });
  it('never-public ports are also refused for broad public CIDRs, not for private or narrow ones', () => {
    expect(staticGuards(rule({ port: '27017', from: '0.0.0.0/1' }))).toMatch(/never be opened/);
    expect(staticGuards(rule({ port: '27017', from: '128.0.0.0/1' }))).toMatch(/never be opened/);
    expect(staticGuards(rule({ port: '27017', from: '10.0.0.0/8' }))).toBeNull();
    expect(staticGuards(rule({ port: '27017', from: '198.51.100.0/24' }))).toBeNull();
  });
  it('ports managed elsewhere are refused', () => {
    expect(staticGuards(rule({ port: '5060', proto: 'udp' }))).toMatch(/SIP page/);
    expect(staticGuards(rule({ port: '5061' }))).toMatch(/SIP page/);
    expect(staticGuards(rule({ port: '10500', proto: 'udp' }))).toMatch(/SIP/);
    expect(staticGuards(rule({ port: '3478', proto: 'any' }))).toMatch(/WebRTC/);
    expect(staticGuards(rule({ port: '5075', proto: 'udp' }))).toMatch(/VPN page/);
    expect(staticGuards(rule({ port: '5075', proto: 'tcp' }))).toBeNull();
    expect(staticGuards(rule({ port: '8080', proto: 'tcp' }))).toBeNull();
  });
  it('normalizes sources and rejects anything but unicast IPv4 networks', () => {
    expect(rule({ from: '192.0.2.5' }).from).toBe('192.0.2.5/32');
    expect(rule({ from: 'ANY' }).from).toBe('any');
    expect(() => rule({ from: '192.0.2.5/24' })).toThrow(/host bits/);
    expect(() => rule({ from: '0.0.0.0/0' })).toThrow();
    expect(() => rule({ from: '2001:db8::1' })).toThrow();
    expect(staticGuards(rule({ action: 'deny', from: 'any' }))).toMatch(/specific source/);
  });
});

describe('firewall service', () => {
  let h: NetHarness;
  beforeEach(async () => {
    h = await makeNetHarness();
    h.writeJson('discovery.json', JSON.parse(fx('discovery-basic.json')));
    await h.discovery.commit({ _id: 'j', requested_by: 'owner-1' } as never);
    h.writeJson('firewall-full.json', { at: '2026-12-12T10:00:00Z', active: true, defaults: { incoming: 'deny', outgoing: 'allow', routed: 'disabled' }, ipv6: true, numbered: lines });
  });
  afterEach(async () => h.close());

  const add = (o: Record<string, unknown>) => h.firewall.createRule({ action: 'allow', proto: 'udp', port: '9', from: '192.0.2.0/24', ...o }, h.actor());

  it('stores rules, refuses duplicates and bad rules, and caps the count', async () => {
    const r = await add({ note: 'test' });
    expect(r).toMatchObject({ action: 'allow', proto: 'udp', port: '9', from: '192.0.2.0/24', enabled: true, note: 'test' });
    await expect(add({})).rejects.toMatchObject({ code: 'conflict' });
    await expect(add({ port: '6379', from: 'any', proto: 'tcp' })).rejects.toMatchObject({ code: 'protected_port' });
    await expect(add({ port: '5060', from: 'any' })).rejects.toMatchObject({ code: 'managed_elsewhere' });
    await expect(add({ from: 'nope' })).rejects.toMatchObject({ code: 'cidr_invalid' });
    await expect(add({ proto: 'any', port: '80' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(h.firewall.createRule({ action: 'allow', proto: 'tcp', from: 'any', extra: 1 }, h.actor())).rejects.toThrow();
    const upd = await h.firewall.updateRule(r.id, { enabled: false, note: '' }, h.actor());
    expect(upd).toMatchObject({ enabled: false, note: '' });
    await h.firewall.deleteRule(r.id, h.actor());
    expect(await h.firewall.listRules()).toHaveLength(0);
    await expect(h.firewall.deleteRule(r.id, h.actor())).rejects.toMatchObject({ code: 'not_found' });
    for (let i = 0; i < 64; i++) await add({ port: String(1000 + i), from: '192.0.2.1' });
    await expect(add({ port: '2000', from: '192.0.2.1' })).rejects.toMatchObject({ code: 'limit_reached' });
  });

  it('previews additions and removals against the observed owner rules', async () => {
    await add({});
    await add({ action: 'deny', proto: 'any', port: null, from: '192.0.2.128/25' }); // not covering the requester 203.0.113.9 or the SSH client
    await add({ port: '12345', proto: 'tcp', from: '192.0.2.77' });
    const { preview, spec } = await h.firewall.preview(h.actor('203.0.113.9'));
    expect(spec.rules).toHaveLength(3);
    expect(preview.blocks).toEqual([]);
    const ops = Object.fromEntries(preview.lines.map((l) => [l.text.split('  #')[0], l.op]));
    expect(ops['allow udp port 9 from 192.0.2.0/24']).toBe('=');
    expect(ops['deny any from 192.0.2.128/25']).toBe('=');
    expect(ops['allow tcp port 12345 from 192.0.2.77/32']).toBe('+');
    expect(preview.warnings.join('\n')).toMatch(/No service listens on 12345\/tcp/);
  });

  it('shows rules that will be removed', async () => {
    const { preview, spec } = await h.firewall.preview(h.actor());
    expect(spec.rules).toEqual([]);
    expect(preview.lines.filter((l) => l.op === '-').map((l) => l.text).join('|')).toMatch(/allow 9\/udp from 192\.0\.2\.0\/24/);
  });

  it('also protects the public address of the tunnel the requester comes through', async () => {
    h.wg.value = {
      at: '2026-12-12T10:00:00Z',
      interfaces: [{ name: 'wg-bzmgmt', up: true, publicKey: null, listenPort: 51820, peers: [{ publicKey: `${'K'.repeat(43)}=`, endpoint: '100.64.5.9:40000', allowedIps: ['10.240.10.2/32'], latestHandshake: 1, rxBytes: 1, txBytes: 1, keepalive: 25 }] }],
    };
    await add({ action: 'deny', proto: 'any', port: null, from: '100.64.5.0/24' });
    // from a public address the deny is harmless; from the tunnel address it would cut the tunnel itself
    expect((await h.firewall.preview(h.actor('192.0.2.1'))).preview.blocks.join('\n')).not.toMatch(/100\.64\.5\.9/);
    expect((await h.firewall.preview(h.actor('10.240.10.2'))).preview.blocks.join('\n')).toMatch(/lock you out: it contains 100\.64\.5\.9 \(the public address your VPN connection comes from\)/);
  });

  it('refuses a deny that covers the requester, an SSH client or the gateway, and SSH-port denies', async () => {
    await add({ action: 'deny', proto: 'any', port: null, from: '203.0.113.0/24' });
    let p = (await h.firewall.preview(h.actor('203.0.113.9'))).preview;
    expect(p.blocks.join('\n')).toMatch(/lock you out: it contains 203\.0\.113\.9 \(your current address\)/);
    expect(p.blocks.join('\n')).toMatch(/203\.0\.113\.77 \(an SSH client address\)/);
    const rules = await h.firewall.listRules();
    await h.firewall.deleteRule(rules[0]!.id, h.actor());
    await add({ action: 'deny', proto: 'any', port: null, from: '198.51.100.0/25' });
    p = (await h.firewall.preview(h.actor('192.0.2.1'))).preview;
    expect(p.blocks.join('\n')).toMatch(/default gateway/);
    for (const r of await h.firewall.listRules()) await h.firewall.deleteRule(r.id, h.actor());
    await add({ action: 'deny', proto: 'tcp', port: '20:30', from: '192.0.2.0/24' });
    p = (await h.firewall.preview(h.actor('192.0.2.1'))).preview;
    expect(p.blocks.join('\n')).toMatch(/SSH port 22/);
  });

  it('needs an inspection and an active firewall; apply stages a firewall change', async () => {
    h.writeJson('firewall-full.json', { at: 'x', active: false, defaults: { incoming: null, outgoing: null, routed: null }, ipv6: false, numbered: [] });
    expect((await h.firewall.preview(h.actor())).preview.blocks.join()).toMatch(/inactive/);
    await expect(h.firewall.apply(120, h.actor())).rejects.toMatchObject({ code: 'validation_failed' });
    const h2 = await makeNetHarness();
    await expect(h2.firewall.preview(h2.actor())).rejects.toMatchObject({ code: 'discovery_missing' });
    await h2.close();
    h.writeJson('firewall-full.json', { at: 'x', active: true, defaults: { incoming: 'deny', outgoing: 'allow', routed: null }, ipv6: false, numbered: lines });
    await add({});
    const v = await h.firewall.apply(120, h.actor());
    expect(v).toMatchObject({ kind: 'firewall', state: 'staging', rollbackSeconds: 120 });
    expect(h.jobs.at(-1)!.payload).toMatchObject({ spec: { v: 1, rules: [{ port: '9' }] } });
  });

  it('overview groups the observed rules by tag and lists the protected ports', async () => {
    const o = await h.firewall.overview(null);
    expect(o).toMatchObject({ active: true, ipv6: true, defaults: { incoming: 'deny' } });
    expect(o.groups.find((g) => g.tag === 'betazen-wg')!.count).toBe(3);
    expect(o.groups.find((g) => g.tag === 'betazen-owner')!.count).toBe(2);
    expect(o.protected.sshPorts).toEqual([22]);
    expect(o.protected.neverPublic).toContain(27017);
  });
});

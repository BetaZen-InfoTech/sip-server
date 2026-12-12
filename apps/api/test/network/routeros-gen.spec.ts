import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NetError } from '../../src/network/contracts';
import type { DeviceDoc, HwPort } from '../../src/network/hardware/hardware-model';
import { CarrierFieldsSchema, type HandoffDoc } from '../../src/network/hardware/handoff-model';
import { catalogModel } from '../../src/network/hardware/catalog';
import { deviceCompatibility } from '../../src/network/routeros/compat';
import { generateCcr2004Base, generateCcr2004Firewall, generateCcr2004Wireguard, type RouterInput } from '../../src/network/routeros/generate-ccr2004';
import { buildSwitchPlan, generateCrs326EnableFiltering, generateCrs326Vlans, type SwitchInput } from '../../src/network/routeros/generate-crs326';
import { generateRollback } from '../../src/network/routeros/generate-rollback';
import { swosInstructions } from '../../src/network/routeros/swos';
import { Rsc, q } from '../../src/network/routeros/rsc-builder';

const FIX = join(__dirname, '..', 'fixtures', 'routeros');
function golden(name: string, actual: string) {
  const file = join(FIX, name);
  if (process.env.UPDATE_GOLDEN === '1' || !existsSync(file)) {
    mkdirSync(FIX, { recursive: true });
    writeFileSync(file, actual, 'utf8');
  }
  expect(actual).toBe(readFileSync(file, 'utf8'));
}

const now = new Date('2026-12-12T10:00:00Z');
const port = (name: string, role: HwPort['role'], vlan: Partial<HwPort['vlan']> = {}): HwPort => ({ name, kind: 'ethernet', role, vlan: { mode: 'none', pvid: null, tagged: [], ...vlan }, handoffId: null, note: null });

function switchDevice(over: Partial<DeviceDoc> = {}): DeviceDoc {
  return {
    _id: '11111111-1111-4111-8111-111111111111',
    kind: 'switch',
    model: 'crs326-24g-2s+rm',
    label: 'CRS326',
    vendor: 'MikroTik',
    os: 'routeros',
    ros_version: '7.14.1',
    serial: null,
    operator: null,
    mgmt: { vlan_id: 10, port: 'ether2', address: '192.168.10.2/24', gateway: '192.168.10.1' },
    bridge_name: 'bridge',
    ports: [port('ether1', 'carrier_access'), port('ether2', 'mgmt'), port('ether3', 'carrier_tagged', { mode: 'trunk', tagged: [200] }), port('sfp-sfpplus1', 'trunk', { mode: 'trunk', tagged: [30] }), port('ether10', 'unused')],
    verification: null,
    api: null,
    config: {},
    created_at: now,
    updated_at: now,
    ...over,
  };
}

function handoff(over: Partial<HandoffDoc> = {}): HandoffDoc {
  return {
    _id: '22222222-2222-4222-8222-222222222222',
    operator: 'jio',
    label: 'JIO-1',
    handoff_type: 'ethernet_untagged',
    local_vlan: 101,
    carrier: CarrierFieldsSchema.parse({
      customerIp: '198.51.100.2',
      prefix: 30,
      gateway: '198.51.100.1',
      signallingCidrs: ['203.0.113.0/28'],
      mediaCidrs: ['203.0.113.64/26'],
      authType: 'ip',
      vpnPermission: 'approved',
    }),
    carrier_reference: null,
    switch: { device_id: '11111111-1111-4111-8111-111111111111', port: 'ether1' },
    router: { device_id: '33333333-3333-4333-8333-333333333333', port: 'sfp-sfpplus1' },
    transport_port: 5071,
    activated: true,
    activated_at: now,
    verified_at: null,
    last_diagnostic: null,
    created_at: now,
    updated_at: now,
    ...over,
  };
}

const routerDevice = (): DeviceDoc =>
  switchDevice({
    _id: '33333333-3333-4333-8333-333333333333',
    kind: 'router',
    model: 'ccr2004-16g-2s+',
    label: 'CCR2004',
    ports: catalogModel('ccr2004-16g-2s+')!.ports,
    mgmt: null,
    bridge_name: null,
  });

const sw = (over: Partial<SwitchInput> = {}): SwitchInput => ({ device: switchDevice(), handoffs: [handoff()], revision: 1, ...over });
const KEYS = { publicKey: 'Rcky6Jm0YclyHyhPCqzyXtnZb+GodJX57sBkWcihv1o=' };
const ro = (over: Partial<RouterInput> = {}): RouterInput => ({
  device: routerDevice(),
  handoffs: [handoff()],
  revision: 1,
  vpsTunnelIp: '10.240.20.1',
  routerTunnelIp: '10.240.20.2',
  tunnelPrefix: 30,
  vpsPublicKey: KEYS.publicKey,
  vpsEndpointHost: '203.0.113.10',
  vpsListenPort: 51821,
  ...over,
});

describe('RouterOS script builder', () => {
  it('accepts only validated tokens and refuses everything that could break out of a line', () => {
    expect(q.name('ether1')).toBe('ether1');
    for (const bad of ['ether1"; /system reset-configuration', 'a b', 'x;y', '$(x)', 'a\nb', '', 'a'.repeat(40)]) expect(() => q.name(bad)).toThrow(NetError);
    expect(() => q.ip('10.0.0.256')).toThrow(NetError);
    expect(() => q.cidr('10.0.0.0/33')).toThrow(NetError);
    expect(() => q.int(5000, 1, 4094)).toThrow(NetError);
    expect(q.label('JIO "main"; /x')).toBe('JIO main x');
  });

  it('refuses injected values at the last gate even when a generator forgets to validate', () => {
    const r = new Rsc({ profile: 'x', title: 't', device: 'd', revision: 1 });
    expect(() => r.ensure('/ip/address', 'interface="a"', 'interface=a address=1.1.1.1/30; /system reset-configuration', undefined, 'k')).toThrow(NetError);
    expect(() => r.ensure('/ip/address', 'interface="a"', 'interface="a address=1.1.1.1/30', undefined, 'k')).toThrow(NetError);
    expect(() => r.ensure('/ip/address;x', 'interface="a"', 'a=b', undefined, 'k')).toThrow(NetError);
    expect(() => r.set('/interface/bridge', 'name="b"', 'vlan-filtering=yes $x')).toThrow(NetError);
  });
});

describe('CRS326 profiles', () => {
  it('stage 1 builds the bridge, ports and VLAN table without turning filtering on', () => {
    const text = generateCrs326Vlans(sw());
    expect(text).toContain('Runs on: MikroTik Terminal');
    expect(text).toContain('/import file-name=');
    expect(text).toContain('RouterOS >= 7.12');
    expect(text).toContain('/interface/bridge/add name=bridge vlan-filtering=no');
    expect(text).toContain('frame-types=admit-only-untagged-and-priority-tagged');
    expect(text).toContain('frame-types=admit-only-vlan-tagged');
    expect(text).toMatch(/\/interface\/bridge\/vlan\/add bridge=bridge vlan-ids=101 tagged=sfp-sfpplus1 untagged=ether1 .*betazen:crs326-vlans:vlan-101/);
    expect(text).toMatch(/vlan-ids=10 tagged=bridge,sfp-sfpplus1 untagged=ether2/);
    expect(text).not.toContain('vlan-filtering=yes');
    expect(text).not.toMatch(/private-key|preshared-key|reset-configuration|default-route|0\.0\.0\.0\/0/);
    expect(text).toContain(':if ([:len [');
    golden('crs326-vlans.rsc', text);
  });

  it('carrier VLANs and the management VLAN reach every trunk automatically', () => {
    const plan = buildSwitchPlan(sw());
    const v101 = plan.vlans.find((v) => v.id === 101)!;
    expect(v101.untagged).toEqual(['ether1']);
    expect(v101.tagged).toEqual(['sfp-sfpplus1']);
    expect(plan.vlans.find((v) => v.id === 30)!.tagged).toEqual(['sfp-sfpplus1']);
    expect(plan.vlans.find((v) => v.id === 10)!.tagged).toEqual(['bridge', 'sfp-sfpplus1']);
  });

  it('stage 2 only turns VLAN filtering on and warns about Safe Mode', () => {
    const text = generateCrs326EnableFiltering(sw());
    expect(text).toMatch(/\/interface\/bridge\/set \[\/interface\/bridge\/find name="bridge"\] vlan-filtering=yes/);
    expect(text).toContain('Safe Mode');
    expect(text.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith(':put'))).toHaveLength(1);
    golden('crs326-enable-filtering.rsc', text);
  });

  it('generating twice gives identical bytes (idempotent)', () => {
    expect(generateCrs326Vlans(sw())).toBe(generateCrs326Vlans(sw()));
  });

  it('refuses a carrier role on the management port, duplicate VLANs and unknown ports', () => {
    const onMgmt = switchDevice({ ports: [port('ether2', 'carrier_access', { mode: 'access', pvid: 101 })] });
    expect(() => generateCrs326Vlans(sw({ device: onMgmt, handoffs: [] }))).toThrow(/management port/);
    const h2 = handoff({ _id: '44444444-4444-4444-8444-444444444444', label: 'AIRTEL-1', operator: 'airtel', switch: { device_id: '11111111-1111-4111-8111-111111111111', port: 'ether3' } });
    expect(() => generateCrs326Vlans(sw({ handoffs: [handoff(), h2] }))).toThrow(/VLAN 101/);
    const unknown = handoff({ switch: { device_id: '11111111-1111-4111-8111-111111111111', port: 'ether99' } });
    expect(() => generateCrs326Vlans(sw({ handoffs: [unknown] }))).toThrow(/not in the port list/);
  });

  it('a port or bridge name with injection never reaches the script', () => {
    const evil = switchDevice({ ports: [port('ether1"; /system reset-configuration', 'trunk')] });
    expect(() => generateCrs326Vlans(sw({ device: evil, handoffs: [] }))).toThrow(NetError);
    const evilBridge = switchDevice({ bridge_name: 'bridge"; /x' });
    expect(() => generateCrs326Vlans(sw({ device: evilBridge }))).toThrow(NetError);
  });

  it('labels with injection attempts are reduced to harmless text in the header', () => {
    const d = switchDevice({ label: 'SW "x"; /system reset-configuration' });
    const text = generateCrs326Vlans(sw({ device: d }));
    expect(text).not.toMatch(/^[^#].*reset-configuration/m);
    expect(text.split('\n').filter((l) => !l.startsWith('#') && l.includes('reset-configuration'))).toHaveLength(0);
  });
});

describe('CCR2004 profiles', () => {
  it('base: VLAN interface, customer address, carrier routes, NAT to the VPS tunnel address', () => {
    const t = generateCcr2004Base(ro());
    expect(t).toContain('name=vlan101-jio vlan-id=101 interface=sfp-sfpplus1');
    expect(t).toContain('address=198.51.100.2/30');
    expect(t).toContain('dst-address=203.0.113.0/28 gateway=198.51.100.1');
    expect(t).toContain('chain=srcnat src-address=10.240.20.1 out-interface=vlan101-jio action=src-nat to-addresses=198.51.100.2');
    expect(t).toContain('dst-port=5060');
    expect(t).toContain('to-addresses=10.240.20.1 to-ports=5071');
    expect(t).toContain('dst-port=10000-20000');
    expect(t).not.toMatch(/private-key|reset-configuration/);
    expect(t).not.toMatch(/dst-address=0\.0\.0\.0\/0/);
    golden('ccr2004-base.rsc', t);
  });

  it('base refuses a handoff that is incomplete or not attached', () => {
    const incomplete = handoff({ carrier: CarrierFieldsSchema.parse({ customerIp: '198.51.100.2' }) });
    expect(() => generateCcr2004Base(ro({ handoffs: [incomplete] }))).toThrow(/missing carrier or owner fields/);
    expect(() => generateCcr2004Base(ro({ handoffs: [] }))).toThrow(/no activated handoff/);
  });

  it('wireguard: the router makes its own key; the file carries no private key; the VPS key is the peer', () => {
    const t = generateCcr2004Wireguard(ro());
    expect(t).toContain('/interface/wireguard/add name=wg-betazen');
    expect(t).toContain(`public-key=${KEYS.publicKey}`);
    expect(t).toContain('endpoint-address=203.0.113.10 endpoint-port=51821 allowed-address=10.240.20.1/32 persistent-keepalive=25s');
    expect(t).not.toMatch(/private-key|preshared-key/);
    expect(t).toContain('/interface/wireguard/print');
    golden('ccr2004-wireguard.rsc', t);
  });

  it('wireguard needs the VPS key and address before it can be generated', () => {
    expect(() => generateCcr2004Wireguard(ro({ vpsPublicKey: null }))).toThrow(/no public key yet/);
    expect(() => generateCcr2004Wireguard(ro({ vpsEndpointHost: null }))).toThrow(/public address/);
  });

  it('the pre-shared key variant has only a placeholder, never a value', () => {
    const t = generateCcr2004Wireguard(ro({ psk: true }));
    expect(t).toContain('preshared-key="{{SECRET:psk}}"');
    expect(t).not.toMatch(/PSKPLACEHOLDER/);
  });

  it('firewall: rules go to the top, carrier VLANs are isolated from each other and from everything else', () => {
    const t = generateCcr2004Firewall(ro());
    expect(t).toContain('place-before=0');
    expect(t).toContain('chain=forward in-interface-list=bz-carrier-vlans out-interface-list=bz-carrier-vlans action=drop');
    expect(t).toContain('connection-nat-state=dstnat');
    expect(t).toContain('chain=input in-interface-list=bz-carrier-vlans action=drop');
    // insertion is in reverse, so the last rule of the list is added first
    expect(t.indexOf('fwd-drop-carrier-other')).toBeLessThan(t.indexOf('in-established'));
    expect(t).not.toContain('8729');
    expect(generateCcr2004Firewall(ro({ allowApiFromVps: true }))).toContain('dst-port=8729 src-address=10.240.20.1');
    golden('ccr2004-firewall.rsc', t);
  });

  it('rollback removes only objects tagged betazen: and never resets the device', () => {
    const r = generateRollback({ device: routerDevice(), revision: 1 });
    expect(r).toContain(':do { /ip/firewall/filter/remove [/ip/firewall/filter/find comment~"^betazen:"] } on-error={}');
    expect(r).not.toMatch(/reset-configuration|remove \[find\]|wireguard\/remove/);
    expect(r).toContain('wg-betazen interface is kept');
    expect(generateRollback({ device: routerDevice(), revision: 1, removeWireguard: true })).toContain('/interface/wireguard/remove');
    const s = generateRollback({ device: switchDevice(), revision: 1 });
    expect(s).toContain('vlan-filtering=no');
    expect(s.indexOf('vlan-filtering=no')).toBeLessThan(s.indexOf('/interface/bridge/vlan/remove'));
    golden('rollback-router.rsc', r);
  });
});

describe('compatibility and SwOS', () => {
  it('only RouterOS 7.12 or newer is scriptable', () => {
    expect(deviceCompatibility(switchDevice({ ros_version: '7.12' })).ok).toBe(true);
    expect(deviceCompatibility(switchDevice({ ros_version: '7.14.1' })).ok).toBe(true);
    expect(deviceCompatibility(switchDevice({ ros_version: '7.9' })).ok).toBe(false);
    expect(deviceCompatibility(switchDevice({ ros_version: '6.49.10' })).ok).toBe(false);
    expect(deviceCompatibility(switchDevice({ ros_version: null })).ok).toBe(false);
    const swos = deviceCompatibility(switchDevice({ os: 'swos' }));
    expect(swos.ok).toBe(false);
    expect(swos.reasons.join(' ')).toMatch(/SwOS cannot be scripted/);
    expect(deviceCompatibility(switchDevice({ os: 'unknown' })).ok).toBe(false);
  });

  it('SwOS gets manual instructions that say so', () => {
    const md = swosInstructions(switchDevice({ os: 'swos' }), [handoff()]);
    expect(md).toMatch(/MANUAL/);
    expect(md).toMatch(/Nothing here is applied automatically/);
    expect(md).toContain('| ether1 | carrier_access |');
  });
});

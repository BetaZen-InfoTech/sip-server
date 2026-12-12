import { CATALOG, catalogModel } from '../../src/network/hardware/catalog';
import { buildTopology } from '../../src/network/hardware/topology';
import { renderWiringSvg } from '../../src/network/artifacts/svg-wiring';
import { makeInfraHarness, type InfraHarness } from '../support/infra-harness';

describe('hardware catalogue', () => {
  it('knows the supported MikroTik models with their factory port names, to be confirmed on the device', () => {
    expect(catalogModel('crs326-24g-2s+rm')!.ports.map((p) => p.name)).toEqual([...Array.from({ length: 24 }, (_, i) => `ether${i + 1}`), 'sfp-sfpplus1', 'sfp-sfpplus2']);
    expect(catalogModel('crs326-24s+2q+rm')!.ports.some((p) => p.name === 'qsfpplus2-4')).toBe(true);
    expect(catalogModel('ccr2004-1g-12s+2xs')!.ports.filter((p) => p.kind === 'sfp28')).toHaveLength(2);
    expect(catalogModel('ccr2004-16g-2s+')!.os).toEqual(['routeros']);
    expect(CATALOG.find((m) => m.id === 'other')!.ports).toEqual([]);
    for (const m of CATALOG) {
      const names = m.ports.map((p) => p.name);
      expect(new Set(names).size).toBe(names.length);
      expect(m.ports.every((p) => p.role === 'unused')).toBe(true);
    }
  });
});

describe('hardware inventory, cables and topology', () => {
  let h: InfraHarness;
  beforeAll(async () => {
    h = await makeInfraHarness();
  });
  afterAll(() => h.close());

  let ont: string;
  let sw: string;
  let router: string;
  it('creates devices from the catalogue with prefilled, unassigned ports', async () => {
    const hw = h.infra.hardware;
    const o = await hw.createDevice({ kind: 'ont', model: 'ont-generic', label: 'JIO-ONT', operator: 'jio' }, h.actor);
    const s = await hw.createDevice({ kind: 'switch', model: 'crs326-24g-2s+rm', label: 'CRS326', os: 'routeros', rosVersion: '7.14.1' }, h.actor);
    const r = await hw.createDevice({ kind: 'router', model: 'ccr2004-16g-2s+', label: 'CCR2004', os: 'routeros' }, h.actor);
    [ont, sw, router] = [o._id, s._id, r._id];
    expect(s.ports).toHaveLength(26);
    expect(s.os).toBe('routeros');
    expect(o.os).toBe('unknown');
    await expect(hw.createDevice({ kind: 'switch', model: 'crs326-24g-2s+rm', label: 'CRS326' }, h.actor)).rejects.toMatchObject({ code: 'conflict' });
    await expect(hw.createDevice({ kind: 'router', model: 'crs326-24g-2s+rm', label: 'BAD' }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(hw.createDevice({ kind: 'switch', model: 'nope', label: 'X1' }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('refuses invalid labels and port lists', async () => {
    const hw = h.infra.hardware;
    await expect(hw.createDevice({ kind: 'other', model: 'other', label: 'bad"label' }, h.actor)).rejects.toThrow();
    const dev = await hw.getDevice(sw);
    const dup = [...dev.ports.slice(0, 2), { ...dev.ports[0]! }];
    await expect(hw.setPorts(sw, { ports: dup }, h.actor)).rejects.toThrow(/duplicate port/);
    const noPvid = [{ ...dev.ports[0]!, vlan: { mode: 'access', pvid: null, tagged: [] } }];
    await expect(hw.setPorts(sw, { ports: noPvid }, h.actor)).rejects.toThrow(/VLAN id/);
  });

  it('a port carries at most one cable (multikey unique index) and codes are the lowest free', async () => {
    const hw = h.infra.hardware;
    const c1 = await hw.createCable({ a: { deviceId: ont, port: 'LAN1' }, b: { deviceId: sw, port: 'ether1' }, cable: 'cat6', speed: '1G' }, h.actor);
    expect(c1.code).toBe('C01');
    await expect(hw.createCable({ a: { deviceId: ont, port: 'LAN2' }, b: { deviceId: sw, port: 'ether1' }, cable: 'cat6' }, h.actor)).rejects.toMatchObject({ code: 'port_in_use' });
    await expect(hw.createCable({ a: { deviceId: sw, port: 'ether1' }, b: { deviceId: ont, port: 'LAN1' }, cable: 'cat6' }, h.actor)).rejects.toMatchObject({ code: 'port_in_use' });
    const c2 = await hw.createCable({ a: { deviceId: sw, port: 'sfp-sfpplus1' }, b: { deviceId: router, port: 'sfp-sfpplus1' }, cable: 'dac' }, h.actor);
    expect(c2.code).toBe('C02');
    await hw.deleteCable(c1._id, h.actor);
    const c3 = await hw.createCable({ a: { deviceId: ont, port: 'LAN1' }, b: { deviceId: sw, port: 'ether1' }, cable: 'cat6' }, h.actor);
    expect(c3.code).toBe('C01');
    await expect(hw.createCable({ a: { deviceId: sw, port: 'ether99' }, b: { deviceId: router, port: 'ether1' }, cable: 'cat6' }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(hw.createCable({ a: { deviceId: sw, port: 'ether5' }, b: { deviceId: sw, port: 'ether5' }, cable: 'cat6' }, h.actor)).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('concurrent cable creation never reuses a code or a port', async () => {
    const hw = h.infra.hardware;
    const r = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => hw.createCable({ a: { deviceId: sw, port: `ether${10 + i}` }, b: { deviceId: router, port: `ether${2 + i}` }, cable: 'cat6' }, h.actor)));
    const ok = r.filter((x) => x.status === 'fulfilled').map((x) => (x as PromiseFulfilledResult<{ code: string }>).value.code);
    expect(new Set(ok).size).toBe(ok.length);
    expect(ok.length).toBe(4);
  });

  it('keeps cabled ports and refuses deleting a device that still has cables', async () => {
    const hw = h.infra.hardware;
    const dev = await hw.getDevice(sw);
    await expect(hw.setPorts(sw, { ports: dev.ports.filter((p) => p.name !== 'ether1') }, h.actor)).rejects.toMatchObject({ code: 'port_in_use' });
    await expect(hw.deleteDevice(sw, h.actor)).rejects.toMatchObject({ code: 'port_in_use' });
  });

  it('topology is deterministic: same data, same positions and paths', async () => {
    const a = await h.infra.hardware.topology();
    const b = await h.infra.hardware.topology();
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.nodes.map((n) => n.label)).toEqual(['JIO-ONT', 'CRS326', 'CCR2004']);
    expect(a.nodes[0]!.x).toBeLessThan(a.nodes[1]!.x);
    expect(a.nodes[1]!.x).toBeLessThan(a.nodes[2]!.x);
    const sw0 = a.nodes[1]!;
    expect(sw0.h).toBe(28 + sw0.ports.length * 18 + 8);
    expect(a.edges.map((e) => e.code)).toEqual([...a.edges.map((e) => e.code)].sort());
    expect(a.edges.every((e) => /^M [\d.]+ [\d.]+ H [\d.]+ V [\d.]+ H [\d.]+$/.test(e.path))).toBe(true);
  });

  it('wiring diagram and label sheet are created as downloads with the cable codes', async () => {
    const svg = await h.infra.hardware.wiringDiagram(h.actor);
    expect(svg.format).toBe('svg');
    const text = (await h.infra.artifacts.preview(svg.id)).content;
    expect(text).toContain('<svg');
    expect(text).toContain('JIO-ONT');
    expect(text).toContain('C01');
    expect(text).not.toMatch(/<script/i);
    const labels = await h.infra.hardware.labels(h.actor);
    const html = (await h.infra.artifacts.preview(labels.id)).content;
    expect(html).toContain('C01');
    expect(html).toContain('JIO-ONT LAN1 &lt;-&gt; CRS326 ether1');
    expect(html).toContain('JIO-ONT/LAN1');
  });

  it('proposes ports from a paste without storing it and drops secrets', () => {
    const r = h.infra.hardware.proposeFromPaste({ text: ' 0 R name=ether1 type=ether\n 1 R name=ether2 type=ether password="x"\n version: 7.14.1' });
    expect(r.ports.map((p) => p.name)).toEqual(['ether1', 'ether2']);
    expect(r.version).toBe('7.14.1');
    expect(r.ignoredSecrets).toBe(1);
  });
});

describe('svg escaping', () => {
  it('escapes device labels', () => {
    const t = buildTopology(
      [{ _id: 'a', kind: 'switch', model: 'x', label: 'A<b>&"', vendor: '', os: 'none', ros_version: null, serial: null, operator: null, mgmt: null, bridge_name: null, ports: [], verification: null, api: null, config: {}, created_at: new Date(), updated_at: new Date() }],
      [],
      [],
    );
    const svg = renderWiringSvg(t);
    expect(svg).toContain('A&lt;b&gt;&amp;&quot;');
    expect(svg).not.toContain('A<b>');
  });
});

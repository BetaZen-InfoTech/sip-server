import { NetError } from '../contracts';
import type { DeviceDoc, HwPort } from '../hardware/hardware-model';
import { handoffVlan, type HandoffDoc } from '../hardware/handoff-model';
import { Rsc, q } from './rsc-builder';

export interface SwitchInput {
  device: DeviceDoc;
  /** Handoffs whose switch port lives on this device. */
  handoffs: HandoffDoc[];
  revision: number;
  filename?: string;
}

export interface SwitchPlan {
  bridge: string;
  ports: { name: string; role: HwPort['role']; pvid: number; frameTypes: string }[];
  vlans: { id: number; tagged: string[]; untagged: string[] }[];
  mgmt: { vlanId: number; address: string } | null;
}

const UNTAGGED = 'admit-only-untagged-and-priority-tagged';
const TAGGED = 'admit-only-vlan-tagged';

/** Expected switch state; also the reference for the verification step. */
export function buildSwitchPlan(i: SwitchInput): SwitchPlan {
  const d = i.device;
  const bridge = d.bridge_name ?? 'bridge';
  q.name(bridge);
  const mgmtPort = d.mgmt?.port ?? null;
  const mine = i.handoffs.filter((h) => h.switch?.device_id === d._id);
  const portNames = new Set(d.ports.map((p) => p.name));
  const seenVlan = new Map<number, string>();
  for (const h of mine) {
    if (!portNames.has(h.switch!.port)) throw new NetError('validation_failed', `handoff ${h.label} uses port ${h.switch!.port}, which is not in the port list of ${d.label}`);
    const v = handoffVlan(h);
    if (v !== null) {
      const other = seenVlan.get(v);
      if (other) throw new NetError('vlan_collision', `VLAN ${v} is used by both ${other} and ${h.label} on ${d.label}`);
      seenVlan.set(v, h.label);
    }
  }
  const vlans = new Map<number, { tagged: Set<string>; untagged: Set<string> }>();
  const entry = (id: number) => {
    let e = vlans.get(id);
    if (!e) vlans.set(id, (e = { tagged: new Set(), untagged: new Set() }));
    return e;
  };
  const ports: SwitchPlan['ports'] = [];
  const trunks: HwPort[] = [];
  const carrierVlans = new Set<number>();
  for (const p of d.ports) {
    q.name(p.name);
    if (p.role === 'unused') continue;
    const h = mine.find((x) => x.switch!.port === p.name);
    const carrierRole = p.role === 'carrier_access' || p.role === 'carrier_tagged';
    if (carrierRole && p.name === mgmtPort) throw new NetError('validation_failed', `port ${p.name} is the management port of ${d.label}; it cannot also carry a carrier handoff`);
    if (p.role === 'carrier_access') {
      const v = h ? h.local_vlan : p.vlan.pvid;
      if (!v) throw new NetError('validation_failed', `port ${p.name} (carrier access) has no VLAN: set the local VLAN of its handoff`);
      ports.push({ name: p.name, role: p.role, pvid: v, frameTypes: UNTAGGED });
      entry(v).untagged.add(p.name);
      carrierVlans.add(v);
    } else if (p.role === 'carrier_tagged') {
      const v = h?.carrier.vlanTag ?? p.vlan.tagged[0];
      if (!v) throw new NetError('validation_failed', `port ${p.name} (carrier tagged) has no VLAN tag: enter the tag the carrier supplied`);
      ports.push({ name: p.name, role: p.role, pvid: 1, frameTypes: TAGGED });
      entry(v).tagged.add(p.name);
      carrierVlans.add(v);
    } else if (p.role === 'trunk') {
      trunks.push(p);
      ports.push({ name: p.name, role: p.role, pvid: 1, frameTypes: TAGGED });
    } else if (p.role === 'mgmt') {
      const v = d.mgmt?.vlan_id ?? p.vlan.pvid;
      if (!v) throw new NetError('validation_failed', `port ${p.name} (management) has no VLAN`);
      ports.push({ name: p.name, role: p.role, pvid: v, frameTypes: UNTAGGED });
      entry(v).untagged.add(p.name);
    } else if (p.vlan.mode === 'access' && p.vlan.pvid) {
      ports.push({ name: p.name, role: p.role, pvid: p.vlan.pvid, frameTypes: UNTAGGED });
      entry(p.vlan.pvid).untagged.add(p.name);
    }
  }
  // Trunks carry the carrier VLANs, the management VLAN and whatever the owner listed.
  for (const t of trunks) {
    const ids = new Set<number>([...t.vlan.tagged, ...carrierVlans]);
    if (d.mgmt) ids.add(d.mgmt.vlan_id);
    for (const id of ids) entry(id).tagged.add(t.name);
  }
  if (d.mgmt) entry(d.mgmt.vlan_id).tagged.add(bridge); // the switch's own management VLAN interface
  return {
    bridge,
    ports,
    vlans: [...vlans.entries()].sort(([a], [b]) => a - b).map(([id, e]) => ({ id, tagged: [...e.tagged].sort(), untagged: [...e.untagged].sort() })),
    mgmt: d.mgmt ? { vlanId: d.mgmt.vlan_id, address: d.mgmt.address } : null,
  };
}

const header = (i: SwitchInput, profile: string, title: string) => ({ profile, title, device: `${q.label(i.device.label)} (${i.device.model})`, revision: i.revision, filename: i.filename ?? `${profile}-${q.label(i.device.label).replace(/ /g, '_')}.rsc` });

/** Stage 1: bridge, ports, VLAN table. VLAN filtering stays off, so nothing is cut yet. */
export function generateCrs326Vlans(i: SwitchInput): string {
  const plan = buildSwitchPlan(i);
  const r = new Rsc({
    ...header(i, 'crs326-vlans', 'Stage 1 of 2: bridge ports and VLAN table. VLAN filtering stays OFF in this file.'),
    extraNotes: ['Carrier VLANs and the management VLAN are added to every trunk port automatically.', 'Port names are the factory names: check them with /interface/print before you import.'],
  });
  const b = plan.bridge;
  r.section('Bridge (created only if missing, VLAN filtering is enabled in stage 2)');
  r.ensure('/interface/bridge', `name=${q.s(b)}`, `name=${b} vlan-filtering=no`, undefined, 'bridge');
  r.section('Bridge ports: PVID and accepted frame types per role');
  for (const p of plan.ports) {
    r.ensure(
      '/interface/bridge/port',
      `bridge=${q.s(b)} interface=${q.s(p.name)}`,
      `bridge=${b} interface=${p.name} pvid=${q.int(p.pvid, 1, 4094)} frame-types=${p.frameTypes}`,
      `pvid=${p.pvid} frame-types=${p.frameTypes}`,
      `port-${p.name}`.slice(0, 32),
    );
  }
  r.section('Bridge VLAN table');
  for (const v of plan.vlans) {
    const add = [`bridge=${b}`, `vlan-ids=${q.int(v.id, 1, 4094)}`, v.tagged.length ? `tagged=${v.tagged.map(q.name).join(',')}` : '', v.untagged.length ? `untagged=${v.untagged.map(q.name).join(',')}` : ''].filter(Boolean).join(' ');
    const set = `tagged=${v.tagged.length ? v.tagged.join(',') : '""'} untagged=${v.untagged.length ? v.untagged.join(',') : '""'}`;
    r.ensure('/interface/bridge/vlan', `bridge=${q.s(b)} vlan-ids=${v.id}`, add, set, `vlan-${v.id}`);
  }
  if (plan.mgmt) {
    const name = `vlan${plan.mgmt.vlanId}-mgmt`;
    r.section('Management VLAN interface and address of the switch (no default route is changed)');
    r.ensure('/interface/vlan', `name=${q.s(name)}`, `name=${name} vlan-id=${plan.mgmt.vlanId} interface=${b}`, `vlan-id=${plan.mgmt.vlanId} interface=${b}`, 'mgmt-vlan');
    r.ensure('/ip/address', `interface=${q.s(name)} address=${q.s(q.cidr(plan.mgmt.address))}`, `interface=${name} address=${plan.mgmt.address}`, undefined, 'mgmt-addr');
  }
  r.section('Next');
  r.put('Stage 1 imported. Check the ports with /interface/bridge/port/print, then run the stage 2 file in Safe Mode.');
  return r.render();
}

/** Stage 2: turn VLAN filtering on. Run it in Safe Mode from a port in the management VLAN. */
export function generateCrs326EnableFiltering(i: SwitchInput): string {
  const plan = buildSwitchPlan(i);
  const r = new Rsc({
    ...header(i, 'crs326-enable-filtering', 'Stage 2 of 2: enable VLAN filtering. This can cut your own connection.'),
    extraNotes: ['Run in Safe Mode (Ctrl+X) from a port in the management VLAN, or from the local console.', 'If the router stops answering, Safe Mode reverts the change when the session drops.'],
  });
  r.section('Enable VLAN filtering');
  r.comment('Run this in Safe Mode. Confirm that you can still reach the router, then leave Safe Mode with Ctrl+X again.');
  r.set('/interface/bridge', `name=${q.s(plan.bridge)}`, 'vlan-filtering=yes');
  return r.render();
}

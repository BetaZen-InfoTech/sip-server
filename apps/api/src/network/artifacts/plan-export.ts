import { z } from 'zod';
import { NetError, type NetActor, type NetworkCore, type PlannedPurpose } from '../contracts';
import type { HandoffService } from '../hardware/handoff.service';
import type { HardwareService } from '../hardware/hardware.service';
import {
  CABLE_SPEEDS,
  CABLE_TYPES,
  CidrStr,
  DEVICE_KINDS,
  DEVICE_OS,
  DeviceLabel,
  HwPortSchema,
  Ipv4Str,
  OPERATORS,
  PortName,
  type DeviceDoc,
} from '../hardware/hardware-model';
import { CarrierFieldsSchema, HANDOFF_TYPES } from '../hardware/handoff-model';
import type { VpnService } from '../vpn/vpn.service';
import { artifactView, PLAN_TTL_MS, type ArtifactView } from './artifact-model';
import type { ArtifactService } from './artifact.service';
import { toYaml } from './yaml';

export const PLAN_FORMAT = 'betazen-network-plan';

const PortByLabel = z.object({ device: DeviceLabel, port: PortName }).strict();
const IMPORTABLE_PURPOSES = ['vps_private', 'office_lan', 'mgmt_lan', 'reserved'] as const;

export const PlanDocumentSchema = z
  .object({
    format: z.literal(PLAN_FORMAT),
    version: z.literal(1),
    exportedAt: z.string().max(40).optional(),
    allocations: z
      .array(z.object({ cidr: CidrStr, purpose: z.string().max(20), label: z.string().min(1).max(80), source: z.string().max(20).optional() }).strict())
      .max(512)
      .default([]),
    vpn: z
      .object({
        interfaces: z.array(z.object({ kind: z.string(), enabled: z.boolean(), cidr: z.string().nullable(), listenPort: z.number(), mtu: z.number().nullable(), endpointHost: z.string().nullable() }).strict()).max(2).default([]),
        peers: z.array(z.object({ interface: z.string(), name: z.string(), kind: z.string(), address: z.string(), publicKey: z.string() }).strict()).max(500).default([]),
      })
      .strict()
      .default({ interfaces: [], peers: [] }),
    devices: z
      .array(
        z
          .object({
            kind: z.enum(DEVICE_KINDS),
            model: z.string().regex(/^[a-z0-9][a-z0-9+._-]{0,39}$/),
            label: DeviceLabel,
            vendor: z.string().max(40).optional(),
            os: z.enum(DEVICE_OS).optional(),
            rosVersion: z.string().nullable().optional(),
            operator: z.enum(OPERATORS).nullable().optional(),
            mgmt: z.object({ vlanId: z.number().int().min(1).max(4094), port: PortName.nullable(), address: CidrStr, gateway: Ipv4Str.nullable() }).strict().nullable().optional(),
            bridgeName: z.string().nullable().optional(),
            ports: z.array(HwPortSchema).max(64),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    cables: z
      .array(z.object({ a: PortByLabel, b: PortByLabel, cable: z.enum(CABLE_TYPES), speed: z.enum(CABLE_SPEEDS).nullable().optional(), color: z.string().max(20).nullable().optional(), note: z.string().max(120).nullable().optional() }).strict())
      .max(512)
      .default([]),
    handoffs: z
      .array(
        z
          .object({
            operator: z.enum(OPERATORS),
            label: DeviceLabel,
            handoffType: z.enum(HANDOFF_TYPES),
            localVlan: z.number().int().min(2).max(4094).nullable().optional(),
            carrier: CarrierFieldsSchema.partial().optional(),
            carrierReference: z.object({ document: z.string().max(200), receivedAt: z.string().max(40).nullable().optional() }).strict().nullable().optional(),
            switch: PortByLabel.nullable().optional(),
            router: PortByLabel.nullable().optional(),
          })
          .strict(),
      )
      .max(9)
      .default([]),
  })
  .strict();
export type PlanDocument = z.infer<typeof PlanDocumentSchema>;

export interface ImportPreview {
  create: { kind: string; label: string }[];
  skip: { kind: string; label: string; reason: string }[];
  blocks: string[];
}

export class PlanService {
  constructor(
    private readonly core: NetworkCore,
    private readonly hardware: HardwareService,
    private readonly handoffs: HandoffService,
    private readonly vpn: VpnService,
    private readonly artifacts: ArtifactService,
    private readonly now: () => Date,
  ) {}

  async build(): Promise<PlanDocument> {
    const [allocs, devices, cables, handoffs, vpn] = await Promise.all([this.core.planner.list({ state: 'active' }), this.hardware.listDevices(), this.hardware.listCables(), this.handoffs.listDocs(), this.vpn.overview()]);
    const label = new Map(devices.map((d) => [d._id, d.label]));
    const ref = (r: { device_id: string; port: string } | null) => (r && label.get(r.device_id) ? { device: label.get(r.device_id)!, port: r.port } : null);
    return {
      format: PLAN_FORMAT,
      version: 1,
      exportedAt: this.now().toISOString(),
      allocations: allocs.filter((a) => a.source === 'planned' || a.source === 'owner_declared').map((a) => ({ cidr: a.cidr, purpose: a.purpose, label: a.label, source: a.source })),
      vpn: {
        interfaces: vpn.interfaces.map((i) => ({ kind: i.kind, enabled: i.enabled, cidr: i.cidr, listenPort: i.listenPort, mtu: i.mtu, endpointHost: i.endpointHost })),
        peers: vpn.peers.map((p) => ({ interface: p.interface, name: p.name, kind: p.kind, address: p.address, publicKey: p.publicKey })),
      },
      devices: devices.map((d: DeviceDoc) => ({
        kind: d.kind,
        model: d.model,
        label: d.label,
        vendor: d.vendor,
        os: d.os,
        rosVersion: d.ros_version,
        operator: d.operator,
        mgmt: d.mgmt ? { vlanId: d.mgmt.vlan_id, port: d.mgmt.port, address: d.mgmt.address, gateway: d.mgmt.gateway } : null,
        bridgeName: d.bridge_name,
        ports: d.ports.map((p) => ({ ...p, handoffId: null })),
      })),
      cables: cables
        .map((c) => ({ a: { device: label.get(c.a.device_id) ?? '', port: c.a.port }, b: { device: label.get(c.b.device_id) ?? '', port: c.b.port }, cable: c.cable, speed: c.speed, color: c.color, note: c.note }))
        .filter((c) => c.a.device && c.b.device),
      handoffs: handoffs.map((h) => ({
        operator: h.operator,
        label: h.label,
        handoffType: h.handoff_type,
        localVlan: h.local_vlan,
        carrier: h.carrier,
        carrierReference: h.carrier_reference ? { document: h.carrier_reference.document, receivedAt: h.carrier_reference.received_at } : null,
        switch: ref(h.switch),
        router: ref(h.router),
      })),
    };
  }

  async export(format: 'json' | 'yaml', actor: NetActor): Promise<ArtifactView> {
    const doc = await this.build();
    const content = format === 'json' ? `${JSON.stringify(doc, null, 2)}\n` : toYaml(doc);
    return this.artifacts.create(
      { kind: 'network_plan', format, filename: `betazen-network-plan.${format === 'json' ? 'json' : 'yaml'}`, title: 'Network plan export', target: { kind: 'network', id: null, label: 'site' }, profile: { name: 'network-plan', version: 1 }, content, ttlMs: PLAN_TTL_MS },
      actor,
    );
  }

  async previewImport(raw: unknown): Promise<ImportPreview & { doc: PlanDocument }> {
    const doc = PlanDocumentSchema.parse(raw);
    const out: ImportPreview = { create: [], skip: [], blocks: [] };
    const existingAlloc = new Set((await this.core.planner.list({ state: 'active' })).map((a) => a.cidr));
    for (const a of doc.allocations) {
      if (!(IMPORTABLE_PURPOSES as readonly string[]).includes(a.purpose)) {
        out.skip.push({ kind: 'allocation', label: a.cidr, reason: `purpose ${a.purpose} is created by the VPN or the handoffs on this server` });
        continue;
      }
      if (existingAlloc.has(a.cidr)) {
        out.skip.push({ kind: 'allocation', label: a.cidr, reason: 'already exists' });
        continue;
      }
      const findings = (await this.core.planner.check([a.cidr], { asPlanned: true })).filter((f) => f.severity === 'block');
      if (findings.length) out.blocks.push(`${a.cidr} overlaps ${findings[0]!.other.cidr} (${findings[0]!.other.label})`);
      else out.create.push({ kind: 'allocation', label: `${a.cidr} ${a.label}` });
    }
    out.skip.push(...(doc.vpn.interfaces.length || doc.vpn.peers.length ? [{ kind: 'vpn', label: 'interfaces and peers', reason: 'tunnel addresses and keys belong to one server and are not imported' }] : []));
    const devs = new Map((await this.hardware.listDevices()).map((d) => [d.label, d]));
    const newDevices = new Set<string>();
    for (const d of doc.devices) {
      if (devs.has(d.label)) out.skip.push({ kind: 'device', label: d.label, reason: 'a device with this label exists' });
      else {
        out.create.push({ kind: 'device', label: d.label });
        newDevices.add(d.label);
      }
    }
    const known = (label: string) => devs.has(label) || newDevices.has(label);
    const existingCables = await this.hardware.listCables();
    const idLabel = new Map([...devs.values()].map((d) => [d._id, d.label]));
    const existingEnds = new Set(existingCables.flatMap((c) => c.ends.map((e) => `${idLabel.get(e.split(':')[0]!)}:${e.slice(e.indexOf(':') + 1)}`)));
    for (const c of doc.cables) {
      const name = `${c.a.device}:${c.a.port} - ${c.b.device}:${c.b.port}`;
      if (!known(c.a.device) || !known(c.b.device)) out.blocks.push(`cable ${name} refers to a device that does not exist`);
      else if (existingEnds.has(`${c.a.device}:${c.a.port}`) || existingEnds.has(`${c.b.device}:${c.b.port}`)) out.skip.push({ kind: 'cable', label: name, reason: 'a port is already cabled' });
      else out.create.push({ kind: 'cable', label: name });
    }
    const existingHandoffs = new Set((await this.handoffs.listDocs()).map((h) => h.label));
    for (const h of doc.handoffs) {
      if (existingHandoffs.has(h.label)) out.skip.push({ kind: 'handoff', label: h.label, reason: 'a handoff with this label exists' });
      else if ((h.switch && !known(h.switch.device)) || (h.router && !known(h.router.device))) out.blocks.push(`handoff ${h.label} refers to a device that does not exist`);
      else out.create.push({ kind: 'handoff', label: h.label });
    }
    return { ...out, doc };
  }

  /** Creates only what is missing; never overwrites. Conflicts block the whole import. */
  async apply(raw: unknown, actor: NetActor): Promise<{ created: number }> {
    // No transaction spans the services: a failed write undoes the items created so far (newest first).
    const undo: Array<() => Promise<void>> = [];
    try {
      return await this.applyWrites(raw, actor, undo);
    } catch (err) {
      let rolledBack = 0;
      for (const u of undo.reverse()) {
        try {
          await u();
          rolledBack++;
        } catch {
          /* best effort: a retry's preview reports whatever is left as existing */
        }
      }
      if (err instanceof NetError) throw new NetError(err.code, err.message, { ...err.extra, rolledBack });
      throw err;
    }
  }

  private async applyWrites(raw: unknown, actor: NetActor, undo: Array<() => Promise<void>>): Promise<{ created: number }> {
    const p = await this.previewImport(raw);
    if (p.blocks.length) throw new NetError('conflict', `import blocked: ${p.blocks[0]}`, { blocks: p.blocks });
    const doc = p.doc;
    let created = 0;
    const creates = new Set(p.create.map((c) => `${c.kind}:${c.label}`));
    for (const a of doc.allocations) {
      if (!creates.has(`allocation:${a.cidr} ${a.label}`)) continue;
      const al = await this.core.planner.allocate({ purpose: a.purpose as PlannedPurpose, cidr: a.cidr, label: a.label, ownerRef: { kind: 'owner', id: 'import' } }, actor);
      undo.push(() => this.core.planner.release(al.id, actor));
      created++;
    }
    const ids = new Map((await this.hardware.listDevices()).map((d) => [d.label, d._id]));
    for (const d of doc.devices) {
      if (!creates.has(`device:${d.label}`)) continue;
      const dev = await this.hardware.createDevice({ kind: d.kind, model: d.model, label: d.label, vendor: d.vendor, os: d.os, rosVersion: d.rosVersion ?? undefined, operator: d.operator ?? undefined, mgmt: d.mgmt ?? undefined, bridgeName: d.bridgeName ?? undefined }, actor);
      undo.push(() => this.hardware.deleteDevice(dev._id, actor));
      await this.hardware.setPorts(dev._id, { ports: d.ports }, actor);
      ids.set(d.label, dev._id);
      created++;
    }
    for (const c of doc.cables) {
      if (!creates.has(`cable:${c.a.device}:${c.a.port} - ${c.b.device}:${c.b.port}`)) continue;
      const cab = await this.hardware.createCable({ a: { deviceId: ids.get(c.a.device)!, port: c.a.port }, b: { deviceId: ids.get(c.b.device)!, port: c.b.port }, cable: c.cable, speed: c.speed, color: c.color, note: c.note }, actor);
      undo.push(() => this.hardware.deleteCable(cab._id, actor));
      created++;
    }
    for (const h of doc.handoffs) {
      if (!creates.has(`handoff:${h.label}`)) continue;
      const ho = await this.handoffs.create(
        {
          operator: h.operator,
          label: h.label,
          handoffType: h.handoffType,
          localVlan: h.localVlan ?? undefined,
          carrier: h.carrier,
          carrierReference: h.carrierReference ?? undefined,
          switch: h.switch ? { deviceId: ids.get(h.switch.device)!, port: h.switch.port } : undefined,
          router: h.router ? { deviceId: ids.get(h.router.device)!, port: h.router.port } : undefined,
        },
        actor,
      );
      undo.push(() => this.handoffs.delete(ho.id, actor));
      created++;
    }
    return { created };
  }
}

void artifactView;

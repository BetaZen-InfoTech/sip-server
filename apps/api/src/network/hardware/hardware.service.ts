import { randomUUID } from 'node:crypto';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import { NetError, type NetActor } from '../contracts';
import type { ArtifactService } from '../artifacts/artifact.service';
import type { ArtifactView } from '../artifacts/artifact-model';
import { renderLabelsHtml } from '../artifacts/labels-html';
import { renderWiringSvg } from '../artifacts/svg-wiring';
import { parseResource, proposePorts } from '../routeros/parse-print';
import { stripSecrets } from '../routeros/parse-print';
import { CARRIER_FIELDS, CATALOG, OPERATORS_CATALOG, catalogModel } from './catalog';
import {
  CableCreateInput,
  CableUpdateInput,
  DeviceCreateInput,
  DeviceUpdateInput,
  MAX_CABLES,
  MAX_DEVICES,
  PasteInput,
  PortsInput,
  cableView,
  deviceView,
  type CableDoc,
  type DeviceDoc,
  type HwPort,
} from './hardware-model';
import type { HandoffDoc } from './handoff-model';
import { labelRows, portLabel } from './labels';
import { buildTopology } from './topology';

type Audit = Parameters<AuditLog['append']>[0];

/** Hardware inventory, port map, cables, topology (HW-01). Port names are confirmed by the owner, never assumed. */
export class HardwareService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly artifacts: ArtifactService,
    private readonly now: () => Date,
  ) {}

  private devices() {
    return this.store.col<DeviceDoc>('hardware_devices');
  }
  private cables() {
    return this.store.col<CableDoc>('cable_links');
  }
  private handoffsCol() {
    return this.store.col<HandoffDoc>('carrier_handoffs');
  }

  private log(actor: NetActor, action: string, targetId: string, details: Record<string, unknown> = {}, result: Audit['result'] = 'success') {
    return this.audit.append({ actorType: 'owner', actorId: actor.id, action, result, ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'hardware', targetId, details });
  }

  catalog() {
    return { models: CATALOG, operators: OPERATORS_CATALOG, carrierFields: CARRIER_FIELDS };
  }

  // ------------------------------------------------------------------ devices
  async listDevices(): Promise<DeviceDoc[]> {
    return this.devices().find({}, { sort: { label: 1 } }).toArray();
  }
  async getDevice(id: string): Promise<DeviceDoc> {
    const d = await this.devices().findOne({ _id: id });
    if (!d) throw new NetError('not_found', 'device not found');
    return d;
  }

  async createDevice(raw: unknown, actor: NetActor): Promise<DeviceDoc> {
    const i = DeviceCreateInput.parse(raw);
    if ((await this.devices().countDocuments({})) >= MAX_DEVICES) throw new NetError('limit_reached', `at most ${MAX_DEVICES} devices`);
    const model = catalogModel(i.model);
    if (!model) throw new NetError('validation_failed', `unknown model ${i.model}; pick one from the catalogue or "other"`);
    if (model.kind !== 'other' && model.kind !== i.kind) throw new NetError('validation_failed', `${model.name} is a ${model.kind}`);
    const now = this.now();
    const doc: DeviceDoc = {
      _id: randomUUID(),
      kind: i.kind,
      model: i.model,
      label: i.label,
      vendor: i.vendor ?? model.vendor,
      os: i.os ?? (model.os.length === 1 && model.os[0] === 'routeros' ? 'unknown' : 'unknown'),
      ros_version: i.rosVersion ?? null,
      serial: i.serial ?? null,
      operator: i.operator ?? null,
      mgmt: i.mgmt ? { vlan_id: i.mgmt.vlanId, port: i.mgmt.port, address: i.mgmt.address, gateway: i.mgmt.gateway } : null,
      bridge_name: i.bridgeName ?? null,
      ports: model.ports.map((p) => ({ ...p, vlan: { ...p.vlan, tagged: [] } })),
      verification: null,
      api: null,
      config: { profiles: {} },
      created_at: now,
      updated_at: now,
    };
    try {
      await this.devices().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', `a device named ${i.label} already exists`);
      throw err;
    }
    await this.log(actor, 'hardware.device.created', doc._id, { label: doc.label, model: doc.model });
    return doc;
  }

  async updateDevice(id: string, raw: unknown, actor: NetActor): Promise<DeviceDoc> {
    const i = DeviceUpdateInput.parse(raw);
    await this.getDevice(id);
    const set: Record<string, unknown> = { updated_at: this.now() };
    if (i.label !== undefined) set.label = i.label;
    if (i.vendor !== undefined) set.vendor = i.vendor;
    if (i.os !== undefined) set.os = i.os;
    if (i.rosVersion !== undefined) set.ros_version = i.rosVersion;
    if (i.serial !== undefined) set.serial = i.serial;
    if (i.operator !== undefined) set.operator = i.operator;
    if (i.bridgeName !== undefined) set.bridge_name = i.bridgeName;
    if (i.mgmt !== undefined) set.mgmt = i.mgmt ? { vlan_id: i.mgmt.vlanId, port: i.mgmt.port, address: i.mgmt.address, gateway: i.mgmt.gateway } : null;
    try {
      await this.devices().updateOne({ _id: id }, { $set: set });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', 'a device with that label already exists');
      throw err;
    }
    await this.log(actor, 'hardware.device.updated', id, { fields: Object.keys(set).filter((k) => k !== 'updated_at') });
    return this.getDevice(id);
  }

  async deleteDevice(id: string, actor: NetActor): Promise<void> {
    const d = await this.getDevice(id);
    if (await this.cables().countDocuments({ $or: [{ 'a.device_id': id }, { 'b.device_id': id }] })) throw new NetError('port_in_use', 'remove the cables of this device first');
    if (await this.handoffsCol().countDocuments({ $or: [{ 'switch.device_id': id }, { 'router.device_id': id }] })) throw new NetError('port_in_use', 'an operator handoff uses this device');
    await this.devices().deleteOne({ _id: id });
    await this.log(actor, 'hardware.device.deleted', id, { label: d.label });
  }

  async setPorts(id: string, raw: unknown, actor: NetActor): Promise<DeviceDoc> {
    const { ports } = PortsInput.parse(raw);
    const d = await this.getDevice(id);
    // Cabled ports and ports used by a handoff may not disappear from the list.
    const names = new Set(ports.map((p) => p.name));
    const cabled = await this.cables().find({ ends: { $regex: `^${id}:` } }).toArray();
    for (const c of cabled) for (const e of c.ends) if (e.startsWith(`${id}:`) && !names.has(e.slice(id.length + 1))) throw new NetError('port_in_use', `port ${e.slice(id.length + 1)} is cabled (${c.code})`);
    const hs = await this.handoffsCol().find({ $or: [{ 'switch.device_id': id }, { 'router.device_id': id }] }).toArray();
    for (const h of hs) for (const ref of [h.switch, h.router]) if (ref?.device_id === id && !names.has(ref.port)) throw new NetError('port_in_use', `port ${ref.port} is used by handoff ${h.label}`);
    if (d.mgmt?.port && !names.has(d.mgmt.port)) throw new NetError('port_in_use', `port ${d.mgmt.port} is the management port`);
    await this.devices().updateOne({ _id: id }, { $set: { ports: ports as HwPort[], updated_at: this.now() } });
    await this.log(actor, 'hardware.device.ports_updated', id, { count: ports.length });
    return this.getDevice(id);
  }

  /** Pasted `/interface/print terse` (and optionally /system/resource/print): proposes ports and the RouterOS version. Nothing is stored. */
  proposeFromPaste(raw: unknown): { ports: HwPort[]; version: string | null; board: string | null; ignoredSecrets: number } {
    const { text } = PasteInput.parse(raw);
    const s = stripSecrets(text);
    const r = parseResource(s.text);
    return { ports: proposePorts(s.text), version: r.version, board: r.board, ignoredSecrets: s.dropped };
  }

  // ------------------------------------------------------------------ cables
  async listCables(): Promise<CableDoc[]> {
    return this.cables().find({}, { sort: { code: 1 } }).toArray();
  }

  private async nextCode(): Promise<string> {
    const used = new Set((await this.cables().find({}, { projection: { code: 1 } }).toArray()).map((c) => c.code));
    for (let n = 1; n < 1000; n++) {
      const code = `C${String(n).padStart(2, '0')}`;
      if (!used.has(code)) return code;
    }
    throw new NetError('limit_reached', 'no cable codes left');
  }

  async createCable(raw: unknown, actor: NetActor): Promise<CableDoc> {
    const i = CableCreateInput.parse(raw);
    if ((await this.cables().countDocuments({})) >= MAX_CABLES) throw new NetError('limit_reached', `at most ${MAX_CABLES} cables`);
    if (i.a.deviceId === i.b.deviceId && i.a.port === i.b.port) throw new NetError('validation_failed', 'a cable needs two different ports');
    for (const e of [i.a, i.b]) {
      const d = await this.getDevice(e.deviceId);
      if (!d.ports.some((p) => p.name === e.port)) throw new NetError('validation_failed', `port ${e.port} is not on ${d.label}`);
    }
    const ends = [`${i.a.deviceId}:${i.a.port}`, `${i.b.deviceId}:${i.b.port}`].sort();
    const now = this.now();
    for (let attempt = 0; attempt < 5; attempt++) {
      const doc: CableDoc = {
        _id: randomUUID(),
        code: await this.nextCode(),
        ends,
        a: { device_id: i.a.deviceId, port: i.a.port },
        b: { device_id: i.b.deviceId, port: i.b.port },
        cable: i.cable,
        speed: i.speed ?? null,
        color: i.color ?? null,
        note: i.note ?? null,
        created_at: now,
        updated_at: now,
      };
      try {
        await this.cables().insertOne(doc);
        await this.log(actor, 'hardware.cable.created', doc._id, { code: doc.code, ends });
        return doc;
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        // Either one of the ports is taken (the multikey index on `ends`) or the code raced.
        const clash = await this.cables().findOne({ ends: { $in: ends } });
        if (clash) throw new NetError('port_in_use', `a port is already cabled (${clash.code})`);
      }
    }
    throw new NetError('busy', 'could not allocate a cable code, try again');
  }

  async updateCable(id: string, raw: unknown, actor: NetActor): Promise<CableDoc> {
    const i = CableUpdateInput.parse(raw);
    const set: Record<string, unknown> = { updated_at: this.now() };
    for (const k of ['cable', 'speed', 'color', 'note'] as const) if (i[k] !== undefined) set[k] = i[k];
    const r = await this.cables().findOneAndUpdate({ _id: id }, { $set: set }, { returnDocument: 'after' });
    if (!r) throw new NetError('not_found', 'cable not found');
    await this.log(actor, 'hardware.cable.updated', id, { code: r.code });
    return r;
  }

  async deleteCable(id: string, actor: NetActor): Promise<void> {
    const r = await this.cables().findOneAndDelete({ _id: id });
    if (!r) throw new NetError('not_found', 'cable not found');
    await this.log(actor, 'hardware.cable.deleted', id, { code: r.code });
  }

  // ------------------------------------------------------------------ topology and printables
  async topology() {
    const [d, c, h] = await Promise.all([this.listDevices(), this.listCables(), this.handoffsCol().find({}).toArray()]);
    return buildTopology(d, c, h);
  }

  async wiringDiagram(actor: NetActor): Promise<ArtifactView> {
    const t = await this.topology();
    if (!t.nodes.length) throw new NetError('validation_failed', 'add devices and cables first');
    const svg = renderWiringSvg(t);
    return this.artifacts.create({ kind: 'wiring_svg', format: 'svg', filename: 'betazen-wiring-diagram.svg', title: 'Wiring diagram', target: { kind: 'network', id: null, label: 'site' }, profile: { name: 'wiring', version: 1 }, content: svg }, actor);
  }

  async labels(actor: NetActor): Promise<ArtifactView> {
    const [d, c, h] = await Promise.all([this.listDevices(), this.listCables(), this.handoffsCol().find({}).toArray()]);
    const used = new Set<string>();
    for (const cb of c) for (const e of cb.ends) used.add(e);
    const ports = d.flatMap((dev) => dev.ports.filter((p) => p.role !== 'unused' || used.has(`${dev._id}:${p.name}`)).map((p) => portLabel(dev, p.name)));
    if (!c.length && !ports.length) throw new NetError('validation_failed', 'add devices and cables first');
    const html = renderLabelsHtml(labelRows(d, c, h), ports);
    return this.artifacts.create({ kind: 'port_labels', format: 'html', filename: 'betazen-labels.html', title: 'Cable and port labels', target: { kind: 'network', id: null, label: 'site' }, profile: { name: 'labels', version: 1 }, content: html }, actor);
  }

  view = { device: deviceView, cable: cableView };
}

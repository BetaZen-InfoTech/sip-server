import { randomUUID } from 'node:crypto';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { RenderCarrierTransport } from '../../telephony/asterisk-render';
import { NetError, type CarrierAddressInfo, type NetActor, type NetworkCore, type OverlapFinding } from '../contracts';
import { CARRIER_TRANSPORT_PORT_MAX, CARRIER_TRANSPORT_PORT_MIN } from '../contracts';
import type { ArtifactService } from '../artifacts/artifact.service';
import type { ArtifactView } from '../artifacts/artifact-model';
import { parseCidr } from '../core/cidr';
import { CARRIER_FIELDS, OPERATORS_CATALOG } from './catalog';
import { buildCarrierTransports, type TrunkRef } from './carrier-transport';
import type { DeviceDoc } from './hardware-model';
import {
  CarrierFieldsSchema,
  EMPTY_CARRIER,
  HandoffCreateInput,
  HandoffPatchInput,
  MAX_HANDOFFS,
  carrierCidrs,
  handoffView,
  handoffVlan,
  missingFields,
  type HandoffDoc,
  type HandoffStatus,
  type HandoffView,
  type MissingField,
} from './handoff-model';
import type { VpnInterfaceDoc } from '../vpn/vpn-model';

export interface Readiness {
  status: HandoffStatus;
  missing: MissingField[];
  conflicts: OverlapFinding[];
  permission: 'approved' | 'forbidden' | 'unknown';
  nextSteps: string[];
}

export interface VpnDirty {
  markDirty(kind: 'mgmt' | 'office'): Promise<void>;
}

const hasCarrierData = (h: HandoffDoc) => {
  const c = h.carrier;
  return Object.values(c).some((v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined));
};

export class HandoffService {
  private vpn: VpnDirty | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly artifacts: ArtifactService,
    private readonly core: NetworkCore,
    private readonly now: () => Date,
  ) {}

  useVpn(v: VpnDirty): void {
    this.vpn = v;
  }

  private col() {
    return this.store.col<HandoffDoc>('carrier_handoffs');
  }
  private devices() {
    return this.store.col<DeviceDoc>('hardware_devices');
  }

  private log(actor: NetActor, action: string, id: string, details: Record<string, unknown> = {}) {
    return this.audit.append({ actorType: 'owner', actorId: actor.id, action, result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'carrier_handoff', targetId: id, details });
  }

  // ------------------------------------------------------------------ CRUD
  async get(id: string): Promise<HandoffDoc> {
    const h = await this.col().findOne({ _id: id });
    if (!h) throw new NetError('not_found', 'handoff not found');
    return h;
  }

  private async checkRef(ref: { deviceId: string; port: string } | null | undefined, what: string): Promise<{ device_id: string; port: string } | null> {
    if (!ref) return null;
    const d = await this.devices().findOne({ _id: ref.deviceId });
    if (!d) throw new NetError('validation_failed', `${what} device not found`);
    if (!d.ports.some((p) => p.name === ref.port)) throw new NetError('validation_failed', `port ${ref.port} is not on ${d.label}`);
    return { device_id: ref.deviceId, port: ref.port };
  }

  private async assertNoVlanCollision(h: Pick<HandoffDoc, '_id' | 'handoff_type' | 'local_vlan' | 'carrier' | 'switch'>) {
    const v = handoffVlan(h);
    if (v === null || !h.switch) return;
    const others = await this.col().find({ _id: { $ne: h._id }, 'switch.device_id': h.switch.device_id }).toArray();
    const clash = others.find((o) => handoffVlan(o) === v);
    if (clash) throw new NetError('vlan_collision', `VLAN ${v} is already used by ${clash.label} on the same switch`);
  }

  async create(raw: unknown, actor: NetActor): Promise<HandoffView> {
    const i = HandoffCreateInput.parse(raw);
    if ((await this.col().countDocuments({})) >= MAX_HANDOFFS) throw new NetError('limit_reached', `at most ${MAX_HANDOFFS} handoffs (transport ports 5071-5079)`);
    const now = this.now();
    const doc: HandoffDoc = {
      _id: randomUUID(),
      operator: i.operator,
      label: i.label,
      handoff_type: i.handoffType,
      local_vlan: i.localVlan ?? null,
      carrier: CarrierFieldsSchema.parse({ ...EMPTY_CARRIER, ...(i.carrier ?? {}) }),
      carrier_reference: i.carrierReference ? { document: i.carrierReference.document, received_at: i.carrierReference.receivedAt ?? null } : null,
      switch: await this.checkRef(i.switch, 'switch'),
      router: await this.checkRef(i.router, 'router'),
      transport_port: null,
      activated: false,
      activated_at: null,
      verified_at: null,
      last_diagnostic: null,
      created_at: now,
      updated_at: now,
    };
    await this.assertNoVlanCollision(doc);
    try {
      await this.col().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', 'a handoff with that label or VLAN already exists');
      throw err;
    }
    await this.syncFacts(doc, actor);
    await this.syncPortLinks(doc);
    await this.log(actor, 'handoff.created', doc._id, { operator: doc.operator, label: doc.label });
    return this.view(doc);
  }

  async patch(id: string, raw: unknown, actor: NetActor): Promise<HandoffView> {
    const i = HandoffPatchInput.parse(raw);
    const h = await this.get(id);
    const next: HandoffDoc = { ...h, updated_at: this.now() };
    if (i.operator !== undefined) {
      if (h.activated) throw new NetError('conflict', 'deactivate the handoff before changing its operator');
      next.operator = i.operator;
    }
    if (i.label !== undefined) next.label = i.label;
    if (i.handoffType !== undefined) next.handoff_type = i.handoffType;
    if (i.localVlan !== undefined) next.local_vlan = i.localVlan ?? null;
    if (i.carrier !== undefined) next.carrier = CarrierFieldsSchema.parse({ ...h.carrier, ...i.carrier });
    if (i.carrierReference !== undefined) next.carrier_reference = i.carrierReference ? { document: i.carrierReference.document, received_at: i.carrierReference.receivedAt ?? null } : null;
    if (i.switch !== undefined) next.switch = await this.checkRef(i.switch, 'switch');
    if (i.router !== undefined) next.router = await this.checkRef(i.router, 'router');
    await this.assertNoVlanCollision(next);
    const { _id, ...rest } = next;
    try {
      await this.col().updateOne({ _id }, { $set: rest });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', 'a handoff with that label or VLAN already exists');
      throw err;
    }
    await this.syncFacts(next, actor);
    await this.syncPortLinks(next, h);
    if (next.activated) await this.vpn?.markDirty('office');
    await this.log(actor, 'handoff.updated', id, { fields: Object.keys(i) });
    return this.view(next);
  }

  async delete(id: string, actor: NetActor): Promise<void> {
    const h = await this.get(id);
    if (h.activated) throw new NetError('conflict', 'deactivate the handoff first');
    await this.core.planner.setFacts({ kind: 'carrier_handoff', id }, [], actor);
    await this.col().deleteOne({ _id: id });
    await this.syncPortLinks({ ...h, switch: null, router: null }, h);
    await this.log(actor, 'handoff.deleted', id, { label: h.label });
  }

  /** The planner holds the carrier networks as facts: overlaps are recorded as conflicts, never refused. */
  private async syncFacts(h: HandoffDoc, actor: NetActor): Promise<void> {
    const entries: { cidr: string; label: string; purpose: 'carrier' | 'office_lan' }[] = [];
    const seen = new Set<string>();
    const add = (cidr: string, label: string) => {
      if (!seen.has(cidr)) {
        seen.add(cidr);
        entries.push({ cidr, label, purpose: 'carrier' });
      }
    };
    for (const c of h.carrier.signallingCidrs) add(c, `${h.label} signalling`);
    for (const c of h.carrier.mediaCidrs) add(c, `${h.label} media`);
    if (h.carrier.customerIp && h.carrier.prefix) {
      const p = parseCidr(`${h.carrier.customerIp}/${h.carrier.prefix}`, { strict: false });
      if (p) add(`${p.network}/${p.prefix}`, `${h.label} handoff subnet`);
    }
    await this.core.planner.setFacts({ kind: 'carrier_handoff', id: h._id }, entries, actor);
  }

  private async syncPortLinks(h: HandoffDoc, prev?: HandoffDoc): Promise<void> {
    const clear = async (ref: { device_id: string; port: string } | null | undefined) => {
      if (ref) await this.devices().updateOne({ _id: ref.device_id }, { $set: { 'ports.$[p].handoffId': null } }, { arrayFilters: [{ 'p.name': ref.port, 'p.handoffId': h._id }] });
    };
    if (prev) {
      await clear(prev.switch);
      await clear(prev.router);
    }
    for (const ref of [h.switch, h.router]) {
      if (ref) await this.devices().updateOne({ _id: ref.device_id }, { $set: { 'ports.$[p].handoffId': h._id } }, { arrayFilters: [{ 'p.name': ref.port }] });
    }
  }

  // ------------------------------------------------------------------ readiness and status
  async readiness(h: HandoffDoc): Promise<Readiness> {
    const missing = missingFields(h);
    const perm = h.carrier.vpnPermission ?? 'unknown';
    const cidrs = carrierCidrs(h);
    if (h.carrier.customerIp && h.carrier.prefix) {
      const p = parseCidr(`${h.carrier.customerIp}/${h.carrier.prefix}`, { strict: false });
      if (p) cidrs.push(`${p.network}/${p.prefix}`);
    }
    const findings = cidrs.length ? await this.core.planner.check([...new Set(cidrs)], { ignoreOwner: { kind: 'carrier_handoff', id: h._id } }) : [];
    const conflicts = findings.filter((f) => f.severity === 'block');
    let status: HandoffStatus;
    const carrierMissing = missing.some((m) => m.suppliedBy === 'carrier');
    if (!hasCarrierData(h)) status = 'not_configured';
    else if (perm === 'forbidden') status = 'blocked_permission';
    else if (conflicts.length) status = 'blocked_overlap';
    else if (carrierMissing || perm !== 'approved') status = 'awaiting_external';
    else if (missing.length) status = 'not_configured';
    else status = 'ready';
    if (h.activated && status !== 'blocked_overlap' && status !== 'blocked_permission') {
      const d = h.last_diagnostic as { ok?: boolean } | null;
      status = d && d.ok === false ? 'degraded' : h.verified_at ? 'verified' : 'active';
    }
    const nextSteps: string[] = [];
    if (perm === 'forbidden') nextSteps.push('The carrier forbids carrying the trunk over a VPN. Ask for direct carrier cloud SIP or a carrier-approved local termination. Activation is blocked.');
    if (carrierMissing) nextSteps.push('Ask the carrier for the missing values (see the handoff sheet) and enter them. Nothing is guessed.');
    if (perm === 'unknown') nextSteps.push('Get the carrier written permission to carry the trunk through a VPN, then set it to approved.');
    if (conflicts.length) nextSteps.push('The carrier network overlaps another range. Activation stays blocked until the overlap is removed or the carrier approves an address mapping (not automated in this release).');
    if (missing.some((m) => m.suppliedBy === 'owner')) nextSteps.push('Complete the owner-side fields: ' + missing.filter((m) => m.suppliedBy === 'owner').map((m) => m.field).join(', ') + '.');
    if (status === 'ready') nextSteps.push('Activate the handoff, apply the office VPN, apply the SIP configuration, generate and import the router files, then run the diagnostics.');
    return { status, missing, conflicts, permission: perm, nextSteps };
  }

  async view(h: HandoffDoc): Promise<HandoffView> {
    return handoffView(h, (await this.readiness(h)).status);
  }

  async list(): Promise<HandoffView[]> {
    const hs = await this.col().find({}, { sort: { label: 1 } }).toArray();
    return Promise.all(hs.map((h) => this.view(h)));
  }
  async listDocs(): Promise<HandoffDoc[]> {
    return this.col().find({}, { sort: { label: 1 } }).toArray();
  }

  // ------------------------------------------------------------------ activation
  async activate(id: string, actor: NetActor): Promise<{ handoff: HandoffView; nextSteps: string[] }> {
    const h = await this.get(id);
    const r = await this.readiness(h);
    if (h.activated) throw new NetError('conflict', 'already activated');
    if (r.status === 'blocked_permission') throw new NetError('carrier_permission_missing', 'the carrier forbids VPN carriage; activation is blocked');
    if (r.permission !== 'approved') throw new NetError('carrier_permission_missing', 'record the carrier written permission (approved) first');
    if (r.status === 'blocked_overlap') throw new NetError('carrier_overlap', 'the carrier networks overlap another range', { findings: r.conflicts });
    if (r.missing.length) throw new NetError('carrier_fields_missing', `missing: ${r.missing.map((m) => m.field).join(', ')}`, { missing: r.missing });
    const office = await this.store.col<VpnInterfaceDoc>('vpn_interfaces').findOne({ _id: 'office' });
    if (!office || office.state === 'not_configured') throw new NetError('vpn_not_configured', 'configure and apply the office VPN interface first');
    const peer = await this.store.col<{ _id: string }>('vpn_peers').findOne({ interface_id: 'office', kind: 'office_router', live: true } as never);
    if (!peer) throw new NetError('vpn_not_configured', 'add the office router as a VPN peer first');
    let port: number | null = null;
    for (let p = CARRIER_TRANSPORT_PORT_MIN; p <= CARRIER_TRANSPORT_PORT_MAX && port === null; p++) {
      try {
        const u = await this.col().updateOne({ _id: id, activated: false }, { $set: { transport_port: p, activated: true, activated_at: this.now(), updated_at: this.now() } });
        if (u.matchedCount === 0) throw new NetError('conflict', 'already activated');
        port = p;
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
    }
    if (port === null) throw new NetError('transport_ports_exhausted', 'all transport ports 5071-5079 are in use');
    await this.vpn?.markDirty('office');
    await this.log(actor, 'handoff.activated', id, { operator: h.operator, transportPort: port });
    const fresh = await this.get(id);
    return {
      handoff: await this.view(fresh),
      nextSteps: [
        'Apply the office VPN (VPN Manager): the router peer now routes the carrier networks.',
        'Apply the SIP configuration (SIP page shows a pending change): Asterisk gets the carrier transport.',
        'Generate the router files (MikroTik Manager) and import them on the router.',
        'Run the diagnostics on the office peer and the SIP OPTIONS probe, then make a test call.',
      ],
    };
  }

  async deactivate(id: string, actor: NetActor): Promise<HandoffView> {
    const h = await this.get(id);
    if (!h.activated) return this.view(h);
    await this.col().updateOne({ _id: id }, { $set: { activated: false, transport_port: null, verified_at: null, updated_at: this.now() } });
    await this.vpn?.markDirty('office');
    await this.log(actor, 'handoff.deactivated', id, { operator: h.operator });
    return this.view(await this.get(id));
  }

  async recordDiagnostic(id: string, diag: Record<string, unknown>): Promise<void> {
    const sip = diag.sip as { status?: number | null } | null;
    const ok = !!sip && typeof sip.status === 'number';
    const $set: Record<string, unknown> = { last_diagnostic: { ...diag, ok }, updated_at: this.now() };
    await this.col().updateOne({ _id: id }, { $set });
  }

  /** Owner records a successful test call: together with an answered OPTIONS probe this makes the handoff verified. */
  async recordTestCall(id: string, reference: string, actor: NetActor): Promise<HandoffView> {
    const h = await this.get(id);
    if (!h.activated) throw new NetError('conflict', 'activate the handoff first');
    const d = h.last_diagnostic as { ok?: boolean } | null;
    if (!d?.ok) throw new NetError('conflict', 'run the SIP OPTIONS probe over the tunnel first; it must be answered');
    await this.col().updateOne({ _id: id }, { $set: { verified_at: this.now(), updated_at: this.now() } });
    await this.log(actor, 'handoff.test_call_recorded', id, { reference: reference.slice(0, 80) });
    return this.view(await this.get(id));
  }

  // ------------------------------------------------------------------ consumers
  async activatedCidrs(): Promise<string[]> {
    const hs = await this.col().find({ activated: true }).toArray();
    return [...new Set(hs.flatMap((h) => carrierCidrs(h)))];
  }

  /** Target of a SIP OPTIONS probe: an activated handoff, an address inside its signalling networks or its proxy. */
  async probeTarget(handoffId: string, ip?: string, port?: number): Promise<{ ip: string; port: number }> {
    const h = await this.get(handoffId);
    if (!h.activated) throw new NetError('conflict', 'activate the handoff before probing');
    const proxy = h.carrier.sipProxy ? /^((?:\d{1,3}\.){3}\d{1,3})(?::(\d{1,5}))?$/.exec(h.carrier.sipProxy) : null;
    const target = ip ?? proxy?.[1] ?? null;
    if (!target) throw new NetError('validation_failed', 'enter the address to probe (no SIP proxy address is recorded)');
    const parsed = parseCidr(target, { allowHost: true });
    if (!parsed || parsed.prefix !== 32) throw new NetError('validation_failed', 'invalid IPv4 address');
    const insideSignalling = h.carrier.signallingCidrs.some((c) => {
      const s = parseCidr(c);
      return s !== null && parsed.start >= s.start && parsed.start <= s.end;
    });
    if (!insideSignalling && target !== proxy?.[1]) throw new NetError('validation_failed', 'probe targets must be inside the signalling networks of the handoff');
    return { ip: target, port: port ?? (proxy?.[2] ? Number(proxy[2]) : 5060) };
  }

  private async officeInfo(): Promise<{ ip: string; localNets: string[] } | null> {
    const office = await this.store.col<VpnInterfaceDoc>('vpn_interfaces').findOne({ _id: 'office' });
    if (!office || office.state !== 'active' || !office.address || !office.allocation_id) return null;
    const alloc = await this.core.planner.get(office.allocation_id);
    if (!alloc) return null;
    const nets = [alloc.cidr];
    return { ip: office.address.split('/')[0]!, localNets: nets };
  }

  /** Only activated handoffs whose office interface is active produce a transport (design 4.6). */
  async carrierTransports(): Promise<RenderCarrierTransport[]> {
    const info = await this.officeInfo();
    if (!info) return [];
    const [handoffs, trunks] = await Promise.all([this.col().find({ activated: true }).toArray(), this.store.col<TrunkRef>('sip_trunks').find({}, { projection: { name: 1, match_cidrs: 1, enabled: 1 } }).toArray()]);
    return buildCarrierTransports({ handoffs, vpsTunnelIp: info.ip, localNets: info.localNets, trunks });
  }

  async addressInfo(): Promise<CarrierAddressInfo[]> {
    const [hs, transports] = await Promise.all([this.listDocs(), this.carrierTransports().catch(() => [] as RenderCarrierTransport[])]);
    return hs.map((h) => {
      const t = transports.find((x) => x.bind.endsWith(`:${h.transport_port}`) && h.transport_port !== null);
      return {
        handoffId: h._id,
        operator: h.operator,
        label: h.label,
        customerIp: h.carrier.customerIp,
        signalling: h.carrier.signallingCidrs,
        media: h.carrier.mediaCidrs,
        transport: t ? { bind: t.bind, name: t.name } : null,
        active: h.activated,
      };
    });
  }

  // ------------------------------------------------------------------ handoff sheet
  async handoffSheet(id: string, actor: NetActor): Promise<ArtifactView> {
    const h = await this.get(id);
    const op = OPERATORS_CATALOG.find((o) => o.id === h.operator);
    const val = (v: unknown): string => (v === null || v === undefined || (Array.isArray(v) && !v.length) ? '________________' : Array.isArray(v) ? v.join(', ') : String(v));
    const c = h.carrier as unknown as Record<string, unknown>;
    const rows = CARRIER_FIELDS.filter((f) => f.suppliedBy === 'carrier').map((f) => `| ${f.label} | ${f.hint} | ${val(c[f.field])} |`);
    const md = [
      `# SIP trunk handoff sheet - ${h.label} (${op?.name ?? h.operator})`,
      '',
      'Please fill in or confirm every blank value. Values are supplied by the carrier; BetaZen never guesses them.',
      op ? `\n${op.hint}\n` : '',
      '| Item | What we need | Value |',
      '|---|---|---|',
      ...rows,
      '',
      '## Our side',
      `- Handoff type: ${h.handoff_type}`,
      `- Local VLAN: ${val(h.local_vlan)}`,
      '- We intend to carry the SIP trunk over a WireGuard VPN between our server and our own router. Please confirm in writing that this is permitted.',
      '',
    ].join('\n');
    return this.artifacts.create(
      { kind: 'handoff_sheet', format: 'md', filename: `handoff-sheet-${h.operator}.md`, title: `Handoff sheet ${h.label}`, target: { kind: 'carrier', id: h._id, label: h.label }, profile: { name: 'handoff-sheet', version: 1 }, content: md },
      actor,
    );
  }
}

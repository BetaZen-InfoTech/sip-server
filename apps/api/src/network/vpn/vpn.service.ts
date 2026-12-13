import { randomUUID } from 'node:crypto';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import type { DomainService } from '../../domains/domain.service';
import { NetError, type Ipv4Cidr, type NetActor, type NetChangeView, type NetPreview, type NetworkCore, type WgStatus } from '../contracts';
import type { ArtifactService } from '../artifacts/artifact.service';
import type { ArtifactView } from '../artifacts/artifact-model';
import { hostAt, nextFreeHost, parseCidr, relation } from '../core/cidr';
import { allowedCovering, requesterTunnelPeer, routeReplacements, specKeepsRequesterPath } from '../core/lockout';
import { requesterIpOf } from '../core/changes.service';
import { renderClientConf, renderClientSnippet, renderLinuxSetupScript, renderRouterosPeer, type ClientConfigInput } from './client-config';
import { explain } from './vpn-diagnostics';
import {
  ApplyInput,
  DEFAULT_PORT,
  DiagnoseInput,
  IFNAME_OF,
  InterfaceInput,
  MAX_PEERS,
  PeerArtifactInput,
  PeerCreateInput,
  PeerPatchInput,
  RotateInput,
  interfaceView,
  listenPortAllowed,
  type VpnDiagnostic,
  type VpnInterfaceDoc,
  type VpnKind,
  type VpnPeerDoc,
} from './vpn-model';
import { generatePresharedKey, generateWgKeyPair } from './wg-keys';
import { buildWireguardSpec, peerAllowedIps } from './wg-spec';
import { sipOptionsProbe, type SipProbeOptions, type SipProbeResult } from './sip-probe';

export interface HandoffLookup {
  activatedCidrs(): Promise<string[]>;
  probeTarget(handoffId: string, ip?: string, port?: number): Promise<{ ip: string; port: number }>;
  recordDiagnostic(handoffId: string, diag: Record<string, unknown>): Promise<void>;
}

/** Peer document plus the global revision at which its desired state last changed. */
type PeerDocExt = VpnPeerDoc & { desired_revision?: number };

const REV_SETTING = 'vpn.revision';
const PSK_NAME = (id: string) => `vpn.psk.${id}`;

export class VpnService {
  private handoffs: HandoffLookup | null = null;
  private lastProbeAt = 0;

  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly domains: DomainService,
    private readonly artifacts: ArtifactService,
    private readonly core: NetworkCore,
    private readonly now: () => Date,
    private readonly probeOptions: SipProbeOptions = {},
  ) {}

  useHandoffs(h: HandoffLookup): void {
    this.handoffs = h;
  }

  private ifaces() {
    return this.store.col<VpnInterfaceDoc>('vpn_interfaces');
  }
  private peers() {
    return this.store.col<PeerDocExt>('vpn_peers');
  }

  private log(actor: NetActor, action: string, targetId: string, details: Record<string, unknown> = {}) {
    return this.audit.append({ actorType: 'owner', actorId: actor.id, action, result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'vpn', targetId, details });
  }

  // ------------------------------------------------------------------ revision bookkeeping
  private async nextRevision(): Promise<number> {
    const r = await this.store.col('server_settings').findOneAndUpdate({ _id: REV_SETTING as never }, { $inc: { value: 1 }, $set: { updated_at: this.now(), updated_by: 'system' } }, { upsert: true, returnDocument: 'after' });
    return Number((r as { value?: number } | null)?.value ?? 1);
  }
  private async currentRevision(): Promise<number> {
    const r = await this.store.col('server_settings').findOne({ _id: REV_SETTING as never });
    return typeof r?.value === 'number' ? r.value : 0;
  }

  /** A desired change happened (also called by the handoff service): the interface needs an apply. */
  async markDirty(kind: VpnKind): Promise<void> {
    const rev = await this.nextRevision();
    const i = await this.ifaces().findOne({ _id: kind });
    if (!i || i.state === 'not_configured') return;
    await this.ifaces().updateOne({ _id: kind }, { $set: { revision: rev, state: 'pending_apply', updated_at: this.now() } });
  }

  // ------------------------------------------------------------------ views
  private async cidrOf(i: VpnInterfaceDoc): Promise<string | null> {
    if (!i.allocation_id) return null;
    return (await this.core.planner.get(i.allocation_id))?.cidr ?? null;
  }

  private peerView(p: PeerDocExt, status: WgStatus | null, carrier: string[]) {
    const ifname = IFNAME_OF[p.interface_id];
    const live = status?.interfaces.find((x) => x.name === ifname)?.peers.find((x) => x.publicKey === p.public_key);
    const age = live && live.latestHandshake > 0 ? Math.max(0, Math.floor(this.now().getTime() / 1000) - live.latestHandshake) : null;
    return {
      id: p._id,
      interface: p.interface_id,
      name: p.name,
      kind: p.kind,
      address: p.address,
      publicKey: p.public_key,
      keyOrigin: p.key_origin,
      psk: p.psk_secret_name !== null,
      allowedIps: peerAllowedIps(p, carrier),
      endpoint: p.endpoint,
      keepalive: p.keepalive,
      deviceId: p.device_id,
      state: p.state,
      lastHandshakeAgeS: age,
      lastDiagnostic: p.last_diagnostic,
      createdAt: p.created_at.toISOString(),
      rotatedAt: p.rotated_at ? p.rotated_at.toISOString() : null,
      revokedAt: p.revoked_at ? p.revoked_at.toISOString() : null,
    };
  }
  async peerViewById(id: string) {
    return this.peerView(await this.getPeer(id), null, []);
  }

  async overview() {
    const [ifs, peers, status, pending, carrier] = await Promise.all([
      this.ifaces().find({}).toArray(),
      this.peers().find({ state: { $ne: 'revoked' } }, { sort: { address_num: 1 } }).toArray(),
      this.core.status.wireguard().catch(() => null),
      this.core.changes.pending().catch(() => null),
      this.handoffs?.activatedCidrs() ?? Promise.resolve([] as string[]),
    ]);
    const views = await Promise.all(
      [...ifs]
        .sort((a, b) => a._id.localeCompare(b._id))
        .map(async (i) => interfaceView({ ...i, public_key: status?.interfaces.find((x) => x.name === i.ifname)?.publicKey ?? i.public_key }, await this.cidrOf(i))),
    );
    const dirty = ifs.some((i) => i.state === 'pending_apply') || peers.some((p) => p.state === 'pending_apply' || p.state === 'pending_revoke');
    return { interfaces: views, peers: peers.map((p) => this.peerView(p, status, carrier)), status, pendingChange: pending, dirty };
  }

  // ------------------------------------------------------------------ interfaces
  async configureInterface(kind: VpnKind, raw: unknown, actor: NetActor) {
    if (kind !== 'mgmt' && kind !== 'office') throw new NetError('not_found', 'unknown interface');
    const i = InterfaceInput.parse(raw);
    if (!listenPortAllowed(i.listenPort)) throw new NetError('validation_failed', `port ${i.listenPort} is reserved for another service`);
    const cur = (await this.ifaces().findOne({ _id: kind })) ?? this.fresh(kind);
    const other = await this.ifaces().findOne({ _id: kind === 'mgmt' ? 'office' : 'mgmt' });
    if (other && other.listen_port === i.listenPort) throw new NetError('port_in_use', 'the other VPN interface already uses this port');
    let allocationId = cur.allocation_id;
    let address = cur.address;
    if (i.enabled || i.cidr) {
      const currentCidr = allocationId ? await this.cidrOf(cur) : null;
      if (!allocationId || (i.cidr && i.cidr !== currentCidr)) {
        if (allocationId && (await this.peers().countDocuments({ interface_id: kind, live: true }))) throw new NetError('allocation_in_use', 'the interface has peers; revoke them before changing its network');
        if (allocationId) await this.core.planner.release(allocationId, actor);
        const a = await this.core.planner.allocate(
          {
            purpose: kind === 'mgmt' ? 'mgmt_vpn' : 'office_vpn',
            cidr: i.cidr,
            prefixLength: i.cidr ? undefined : (i.prefixLength ?? (kind === 'mgmt' ? 24 : 30)),
            label: kind === 'mgmt' ? 'Management VPN' : 'Office VPN',
            ownerRef: { kind: 'vpn_interface', id: kind },
          },
          actor,
        );
        allocationId = a.id;
        const parsed = parseCidr(a.cidr)!;
        address = `${hostAt(parsed, 1)}/${parsed.prefix}`;
      }
    }
    const rev = await this.nextRevision();
    const state: VpnInterfaceDoc['state'] = !allocationId ? 'not_configured' : i.enabled || cur.state === 'active' || cur.state === 'pending_apply' ? 'pending_apply' : cur.state === 'disabled' ? 'disabled' : 'not_configured';
    const doc: VpnInterfaceDoc = {
      ...cur,
      enabled: i.enabled,
      allocation_id: allocationId,
      address,
      listen_port: i.listenPort,
      mtu: i.mtu ?? null,
      endpoint_host: i.endpointHost ?? cur.endpoint_host,
      revision: rev,
      state,
      updated_at: this.now(),
      updated_by: actor.id,
    };
    try {
      await this.ifaces().replaceOne({ _id: kind }, doc, { upsert: true });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('port_in_use', 'that listen port is already used by another VPN interface');
      throw err;
    }
    await this.log(actor, 'vpn.interface.updated', kind, { enabled: doc.enabled, listenPort: doc.listen_port, address: doc.address });
    return interfaceView(doc, await this.cidrOf(doc));
  }

  private fresh(kind: VpnKind): VpnInterfaceDoc {
    return {
      _id: kind,
      ifname: IFNAME_OF[kind],
      enabled: false,
      allocation_id: null,
      address: null,
      listen_port: DEFAULT_PORT[kind],
      mtu: null,
      endpoint_host: null,
      public_key: null,
      revision: 0,
      applied_revision: null,
      state: 'not_configured',
      updated_at: this.now(),
      updated_by: 'system',
    };
  }

  // ------------------------------------------------------------------ peers
  private async serverEndpoint(i: VpnInterfaceDoc): Promise<string> {
    const host = i.endpoint_host ?? (await this.domains.publicIpv4().then((r) => r.effective).catch(() => null));
    if (!host) throw new NetError('validation_failed', 'the public address of this server is unknown: set the endpoint host of the VPN interface');
    return `${host}:${i.listen_port}`;
  }

  private async checkExtraIps(list: string[], kind: VpnPeerDoc['kind']): Promise<string[]> {
    const out: string[] = [];
    for (const c of list) {
      const p = parseCidr(c);
      if (!p) throw new NetError('cidr_invalid', `invalid network ${c} (host bits must be zero)`);
      if (p.prefix < 8) throw new NetError('cidr_invalid', `${c} is too large (minimum /8)`);
      out.push(p.cidr);
    }
    if (out.length && kind === 'owner_device') throw new NetError('validation_failed', 'extra networks are for the office router or other site-to-site peers');
    if (out.length) {
      const findings = await this.core.planner.check(out);
      const bad = findings.filter((f) => f.severity === 'block' && !(['office_lan', 'mgmt_lan'].includes(f.other.purpose) && ['equal', 'inside'].includes(f.relation)));
      if (bad.length) throw new NetError('cidr_overlap', `${bad[0]!.cidr} overlaps ${bad[0]!.other.cidr} (${bad[0]!.other.label})`, { findings: bad });
    }
    return out;
  }

  async createPeer(raw: unknown, actor: NetActor): Promise<{ peer: ReturnType<VpnService['peerView']>; artifacts: ArtifactView[] }> {
    const i = PeerCreateInput.parse(raw);
    const kind = i.interface;
    const iface = await this.ifaces().findOne({ _id: kind });
    if (i.kind === 'office_router' && kind !== 'office') throw new NetError('validation_failed', 'the office router belongs to the office interface');
    if (kind === 'office' && i.kind === 'owner_device') throw new NetError('validation_failed', 'owner devices use the management interface');
    if (i.kind === 'office_router' && i.keyMode !== 'peer_generated') throw new NetError('validation_failed', 'routers generate their own key: use peer-generated (paste the public key)');
    if (!iface || !iface.allocation_id || !iface.address) throw new NetError('vpn_not_configured', 'configure the interface first (network, port) and apply it');
    if (i.kind === 'office_router' && (await this.peers().countDocuments({ interface_id: 'office', kind: 'office_router', live: true }))) throw new NetError('limit_reached', 'the office interface already has its router peer');
    if ((await this.peers().countDocuments({ interface_id: kind, live: true })) >= MAX_PEERS) throw new NetError('limit_reached', `at most ${MAX_PEERS} peers per interface`);
    const extra = await this.checkExtraIps(i.extraAllowedIps, i.kind);

    let publicKey: string;
    let privateKey: string | null = null;
    if (i.keyMode === 'server_generated') {
      if (iface.state !== 'active' || !(await this.serverPublicKey(iface))) throw new NetError('vpn_not_configured', 'apply the interface first so that the server public key exists, then add the peer');
      const kp = generateWgKeyPair();
      publicKey = kp.publicKey;
      privateKey = kp.privateKey;
    } else {
      if (!i.publicKey) throw new NetError('peer_key_invalid', 'paste the public key generated on the peer');
      publicKey = i.publicKey;
    }
    const srvKey = await this.serverPublicKey(iface);
    if (srvKey && srvKey === publicKey) throw new NetError('peer_key_invalid', 'that is the server key, not the peer key');
    const cidr = parseCidr((await this.cidrOf(iface))!)!;
    const id = randomUUID();
    const rev = await this.nextRevision();
    const now = this.now();
    let doc: PeerDocExt | null = null;
    for (let attempt = 0; attempt < 5 && !doc; attempt++) {
      const taken = (await this.peers().find({ interface_id: kind, live: true }, { projection: { address: 1 } }).toArray()).map((p) => p.address);
      const addr = nextFreeHost(cidr, taken, 1);
      if (!addr) throw new NetError('peer_address_exhausted', 'no free tunnel address left; use a larger network');
      const candidate: PeerDocExt = {
        _id: id,
        interface_id: kind,
        name: i.name,
        kind: i.kind,
        address: addr,
        address_num: parseCidr(`${addr}/32`)!.start,
        public_key: publicKey,
        key_origin: i.keyMode,
        psk_secret_name: i.psk ? PSK_NAME(id) : null,
        extra_allowed_ips: extra,
        endpoint: i.endpoint ?? null,
        keepalive: i.keepalive ?? null,
        device_id: i.deviceId ?? null,
        state: 'pending_apply',
        live: true,
        applied_revision: null,
        last_diagnostic: null,
        created_at: now,
        updated_at: now,
        rotated_at: null,
        revoked_at: null,
        desired_revision: rev,
      };
      try {
        await this.peers().insertOne(candidate);
        doc = candidate;
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
        const keyClash = await this.peers().findOne({ public_key: publicKey, live: true });
        if (keyClash) throw new NetError('peer_key_in_use', `that public key already belongs to peer ${keyClash.name}`);
      }
    }
    if (!doc) throw new NetError('busy', 'could not allocate a tunnel address, try again');
    let psk: string | null = null;
    if (i.psk) {
      psk = generatePresharedKey();
      await this.vault.put(PSK_NAME(id), 'vpn-preshared-key', psk);
    }
    await this.ifaces().updateOne({ _id: kind }, { $set: { revision: rev, state: 'pending_apply', updated_at: now } });
    await this.log(actor, 'vpn.peer.created', id, { interface: kind, name: i.name, kind: i.kind, address: doc.address, keyOrigin: i.keyMode, psk: i.psk });
    const files = await this.initialArtifacts(doc, iface, privateKey, psk, actor);
    return { peer: this.peerView(doc, null, []), artifacts: files };
  }

  private async serverPublicKey(iface: VpnInterfaceDoc): Promise<string | null> {
    const status = await this.core.status.wireguard().catch(() => null);
    return status?.interfaces.find((x) => x.name === iface.ifname)?.publicKey ?? iface.public_key;
  }

  private async clientInput(p: VpnPeerDoc, iface: VpnInterfaceDoc, withPrivateKey: boolean): Promise<ClientConfigInput> {
    const pub = await this.serverPublicKey(iface);
    if (!pub) throw new NetError('vpn_not_configured', 'the server public key is not known yet: apply the interface and refresh the status');
    return {
      peerName: p.name,
      peerAddress: p.address,
      serverPublicKey: pub,
      serverTunnelIp: iface.address!.split('/')[0]!,
      endpoint: await this.serverEndpoint(iface),
      mtu: iface.mtu,
      keepalive: p.keepalive,
      withPrivateKey,
      psk: p.psk_secret_name !== null,
    };
  }

  private async initialArtifacts(p: PeerDocExt, iface: VpnInterfaceDoc, privateKey: string | null, psk: string | null, actor: NetActor): Promise<ArtifactView[]> {
    const target = { kind: 'peer' as const, id: p._id, label: p.name };
    const profile = { name: 'wireguard-client', version: 1 };
    const safe = p.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'peer';
    try {
      if (privateKey) {
        const input = await this.clientInput(p, iface, true);
        const secrets: Record<string, string> = { privateKey };
        if (psk) secrets.psk = psk;
        return [await this.artifacts.create({ kind: 'wireguard_conf', format: 'conf', filename: `betazen-${safe}.conf`, title: `WireGuard file for ${p.name} (shown once)`, target, profile, template: renderClientConf(input), secrets }, actor)];
      }
      const input = await this.clientInput(p, iface, false);
      if (psk) {
        // The pre-shared key is a secret: it ships once, inside a secret-bearing file.
        return [
          await this.artifacts.create(
            { kind: 'wireguard_snippet', format: 'conf', filename: `betazen-${safe}-peer.conf`, title: `Peer block for ${p.name} (contains the pre-shared key, shown once)`, target, profile, template: `${renderClientSnippet(input)}PresharedKey = {{SECRET:psk}}\n`, secrets: { psk } },
            actor,
          ),
        ];
      }
      return [await this.artifacts.create({ kind: 'wireguard_snippet', format: 'conf', filename: `betazen-${safe}-peer.conf`, title: `Peer block for ${p.name}`, target, profile, content: renderClientSnippet(input) }, actor)];
    } catch (err) {
      // The peer exists even when the server key is not known yet: files can be generated later.
      if (err instanceof NetError && err.code === 'vpn_not_configured' && !privateKey) return [];
      throw err;
    }
  }

  async patchPeer(id: string, raw: unknown, actor: NetActor) {
    const i = PeerPatchInput.parse(raw);
    const p = await this.getPeer(id);
    const set: Record<string, unknown> = { updated_at: this.now() };
    if (i.name !== undefined) set.name = i.name;
    if (i.keepalive !== undefined) set.keepalive = i.keepalive;
    let changed = i.keepalive !== undefined;
    if (i.extraAllowedIps !== undefined) {
      set.extra_allowed_ips = await this.checkExtraIps(i.extraAllowedIps, p.kind);
      changed = true;
    }
    if (changed && (p.state === 'active' || p.state === 'pending_apply')) {
      const rev = await this.nextRevision();
      set.state = 'pending_apply';
      set.desired_revision = rev;
      await this.ifaces().updateOne({ _id: p.interface_id }, { $set: { revision: rev, state: 'pending_apply' } });
    }
    await this.peers().updateOne({ _id: id }, { $set: set });
    await this.log(actor, 'vpn.peer.updated', id, { fields: Object.keys(i) });
    return this.peerView(await this.getPeer(id), null, []);
  }

  async getPeer(id: string): Promise<PeerDocExt> {
    const p = await this.peers().findOne({ _id: id });
    if (!p) throw new NetError('not_found', 'peer not found');
    return p;
  }

  async rotatePeer(id: string, raw: unknown, actor: NetActor) {
    const i = RotateInput.parse(raw);
    const p = await this.getPeer(id);
    if (p.state === 'revoked' || p.state === 'pending_revoke') throw new NetError('conflict', 'the peer is revoked');
    const iface = (await this.ifaces().findOne({ _id: p.interface_id }))!;
    if (p.kind === 'office_router' && i.keyMode !== 'peer_generated') throw new NetError('validation_failed', 'routers generate their own key');
    let publicKey: string;
    let privateKey: string | null = null;
    if (i.keyMode === 'server_generated') {
      const kp = generateWgKeyPair();
      publicKey = kp.publicKey;
      privateKey = kp.privateKey;
    } else {
      if (!i.publicKey) throw new NetError('peer_key_invalid', 'paste the new public key');
      publicKey = i.publicKey;
    }
    const rev = await this.nextRevision();
    try {
      await this.peers().updateOne({ _id: id }, { $set: { public_key: publicKey, key_origin: i.keyMode, state: 'pending_apply', rotated_at: this.now(), updated_at: this.now(), desired_revision: rev } });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('peer_key_in_use', 'that public key is already used by another peer');
      throw err;
    }
    await this.ifaces().updateOne({ _id: p.interface_id }, { $set: { revision: rev, state: 'pending_apply' } });
    await this.log(actor, 'vpn.peer.rotated', id, { keyOrigin: i.keyMode });
    const fresh = await this.getPeer(id);
    const files = await this.initialArtifacts(fresh, iface, privateKey, null, actor);
    return { peer: this.peerView(fresh, null, []), artifacts: files };
  }

  async revokePeer(id: string, actor: NetActor) {
    const p = await this.getPeer(id);
    if (p.state === 'revoked' || p.state === 'pending_revoke') return this.peerView(p, null, []);
    if (actor.ip && actor.ip === p.address) throw new NetError('peer_connected', 'you are connected through this peer: revoking it would cut your own session');
    const rev = await this.nextRevision();
    await this.peers().updateOne({ _id: id }, { $set: { state: 'pending_revoke', updated_at: this.now(), desired_revision: rev } });
    await this.ifaces().updateOne({ _id: p.interface_id }, { $set: { revision: rev, state: 'pending_apply' } });
    await this.log(actor, 'vpn.peer.revoked', id, { name: p.name });
    return this.peerView(await this.getPeer(id), null, []);
  }

  async peerArtifact(id: string, raw: unknown, actor: NetActor): Promise<ArtifactView> {
    const { kind } = PeerArtifactInput.parse(raw);
    const p = await this.getPeer(id);
    if (p.state === 'revoked') throw new NetError('conflict', 'the peer is revoked');
    const iface = (await this.ifaces().findOne({ _id: p.interface_id }))!;
    const safe = p.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'peer';
    const target = { kind: 'peer' as const, id: p._id, label: p.name };
    const profile = { name: `peer-${kind}`, version: 1 };
    const input = await this.clientInput(p, iface, false);
    if (p.psk_secret_name && kind !== 'routeros_peer') throw new NetError('validation_failed', 'this peer has a pre-shared key that was shown once; rotate the peer to get new files');
    if (kind === 'client_snippet') return this.artifacts.create({ kind: 'wireguard_snippet', format: 'conf', filename: `betazen-${safe}-peer.conf`, title: `Peer block for ${p.name}`, target, profile, content: renderClientSnippet(input) }, actor);
    if (kind === 'client_conf') return this.artifacts.create({ kind: 'wireguard_conf', format: 'conf', filename: `betazen-${safe}.conf`, title: `WireGuard file for ${p.name} (private key placeholder)`, target, profile, content: renderClientConf(input) }, actor);
    if (kind === 'linux_setup_sh') return this.artifacts.create({ kind: 'setup_script', format: 'sh', filename: `betazen-${safe}-setup.sh`, title: `Linux setup for ${p.name}`, target, profile, content: renderLinuxSetupScript(input, iface.ifname) }, actor);
    const prefix = parseCidr((await this.cidrOf(iface))!)!.prefix;
    const rsc = renderRouterosPeer({ peerAddress: p.address, serverPublicKey: input.serverPublicKey, serverHost: input.endpoint.slice(0, input.endpoint.lastIndexOf(':')), serverPort: iface.listen_port, serverTunnelIp: input.serverTunnelIp, prefix, localListenPort: 13231 });
    return this.artifacts.create({ kind: 'routeros_rsc', format: 'rsc', filename: `betazen-${safe}-wireguard.rsc`, title: `RouterOS WireGuard peer for ${p.name}`, target, profile, content: rsc }, actor);
  }

  // ------------------------------------------------------------------ apply
  private async pskMap(peers: VpnPeerDoc[]): Promise<Map<string, string>> {
    const m = new Map<string, string>();
    for (const p of peers) {
      if (!p.psk_secret_name) continue;
      const v = await this.vault.getByName(p.psk_secret_name);
      if (v) m.set(p._id, v);
    }
    return m;
  }

  async buildPreview(actor?: NetActor) {
    const [ifs, peers, carrier, revision] = await Promise.all([
      this.ifaces().find({}).toArray(),
      this.peers().find({ state: { $ne: 'revoked' } }).toArray(),
      this.handoffs?.activatedCidrs() ?? Promise.resolve([] as string[]),
      this.currentRevision(),
    ]);
    const base = { interfaces: ifs, peers, carrierCidrs: carrier };
    const spec = buildWireguardSpec({ ...base, psks: await this.pskMap(peers), redact: false });
    const specRedacted = buildWireguardSpec({ ...base, psks: new Map(), redact: true });
    const lines: NetPreview['lines'] = [];
    const warnings: string[] = [];
    const blocks: string[] = [];
    const affects: string[] = [];
    let peerOnly = true;
    for (const i of ifs) {
      if (i.state === 'not_configured') continue;
      const shape = i.applied_shape;
      const changed = !shape || shape.enabled !== i.enabled || shape.address !== i.address || shape.listen_port !== i.listen_port || shape.mtu !== i.mtu;
      if (changed) {
        peerOnly = false;
        lines.push({ op: shape ? '~' : '+', text: `interface ${i.ifname} ${i.enabled ? 'enabled' : 'disabled'} ${i.address ?? ''} udp/${i.listen_port}` });
        if (shape && i.enabled) affects.push(`${i.ifname} is restarted: tunnels drop for about 1 second${i._id === 'office' ? ' and SIP calls over the office tunnel may drop' : ''}.`);
      }
      if (i.enabled && !i.address) blocks.push(`${i.ifname} has no address`);
      if (i.enabled && !peers.some((p) => p.interface_id === i._id && (p.state === 'pending_apply' || p.state === 'active'))) warnings.push(`${i.ifname} has no peers yet.`);
    }
    for (const p of peers) {
      // New or changed routed networks can cut the owner off from the VPS: they need a timed rollback.
      if (p.state !== 'active' && p.state !== 'pending_revoke' && (p.extra_allowed_ips.length > 0 || p.kind === 'office_router')) peerOnly = false;
      if (p.state === 'pending_apply') lines.push({ op: p.applied_revision === null ? '+' : '~', text: `peer ${p.name} ${p.address}/32 on ${IFNAME_OF[p.interface_id]}` });
      else if (p.state === 'pending_revoke') lines.push({ op: '-', text: `peer ${p.name} ${p.address}/32 removed (access ends)` });
    }
    const unchanged = peers.filter((p) => p.state === 'active').length;
    if (unchanged) lines.push({ op: '=', text: `${unchanged} peer(s) unchanged` });
    // Marked dirty without a shape or peer change (a carrier handoff was activated or deactivated): the office peer's allowed networks changed.
    if (!lines.some((l) => l.op !== '=')) {
      for (const i of ifs) if (i.enabled && i.address && i.state === 'pending_apply') peerOnly = false;
      for (const i of ifs) if (i.enabled && i.address && i.state === 'pending_apply') lines.push({ op: '~', text: `interface ${i.ifname}: allowed networks of the peers are re-rendered (carrier handoffs)` });
    }
    if (!lines.some((l) => l.op !== '=')) blocks.push('nothing to apply');
    if (!spec) blocks.push('no interface is configured');
    if (carrier.length) warnings.push('The office router peer is allowed the networks of the activated carrier handoffs.');
    // Lock-out and route checks that need the live host: the requester's tunnel peer and the existing routes.
    let cutsRequester = false;
    const reqIp = requesterIpOf(actor?.ip ?? null);
    const [wg, disc] = await Promise.all([this.core.status.wireguard().catch(() => null), this.core.discovery.latest().catch(() => null)]);
    for (const r of routeReplacements(spec, disc?.data.routes)) {
      blocks.push(`Allowed network ${r.cidr} is already routed on this server (${r.dev ?? 'no device'}${r.gateway ? ` via ${r.gateway}` : ''}); the VPN route would replace it. Choose a different network.`);
    }
    const tunnel = reqIp ? requesterTunnelPeer(reqIp, wg) : null;
    if (reqIp && tunnel) {
      if (!specKeepsRequesterPath(spec, tunnel, reqIp)) {
        cutsRequester = true;
        warnings.push(`You are connected through the VPN peer ${tunnel.publicKey.slice(0, 8)}... (${reqIp}): this change removes or disables it. A rollback window of at least 60 seconds is required.`);
      }
      if (tunnel.outerIp) {
        for (const a of allowedCovering(spec, tunnel.outerIp)) blocks.push(`Allowed network ${a} contains ${tunnel.outerIp}, the public address your VPN connection comes from: the tunnel would route its own traffic into itself.`);
      }
    }
    return { preview: { lines, warnings, blocks, affects } as NetPreview, spec, specRedacted, revision, peerOnly, cutsRequester };
  }

  async preview(actor?: NetActor): Promise<NetPreview> {
    return (await this.buildPreview(actor)).preview;
  }

  async apply(raw: unknown, actor: NetActor): Promise<NetChangeView> {
    const i = ApplyInput.parse(raw);
    const b = await this.buildPreview(actor);
    if (i.rollbackSeconds === 0 && b.cutsRequester) throw new NetError('validation_failed', 'this change removes or disables the VPN peer your session comes through: a rollback window of 60 to 1800 seconds is required so a lock-out is undone automatically');
    if (i.rollbackSeconds === 0 && !b.peerOnly) throw new NetError('validation_failed', 'a rollback window of 0 is only allowed when only peers change');
    if (i.rollbackSeconds !== 0 && i.rollbackSeconds < 60) throw new NetError('validation_failed', 'rollback window: 60 to 1800 seconds');
    const view = await this.core.changes.stage(
      { kind: 'wireguard', spec: b.spec, specRedacted: b.specRedacted, preview: b.preview, rollbackSeconds: i.rollbackSeconds, summary: 'Apply WireGuard interfaces and peers', ref: { kind: 'vpn', id: 'all', revision: b.revision } },
      actor,
    );
    await this.log(actor, 'vpn.apply.staged', view.id, { revision: b.revision, rollbackSeconds: i.rollbackSeconds });
    return view;
  }

  /** Runs when a wireguard change reaches a final state (also after an API restart). */
  onWireguardSettled = async (c: NetChangeView): Promise<void> => {
    const rev = c.ref?.revision;
    if (c.state !== 'committed' || typeof rev !== 'number') return; // rolled back or failed: everything stays pending
    const status = await this.core.status.wireguard().catch(() => null);
    const now = this.now();
    await this.peers().updateMany({ state: 'pending_apply', desired_revision: { $lte: rev } }, { $set: { state: 'active', applied_revision: rev, updated_at: now } });
    const revoked = await this.peers().find({ state: 'pending_revoke', desired_revision: { $lte: rev } }).toArray();
    for (const p of revoked) {
      if (p.psk_secret_name) await this.vault.delete(p.psk_secret_name).catch(() => undefined);
      await this.peers().updateOne({ _id: p._id }, { $set: { state: 'revoked', revoked_at: now, updated_at: now }, $unset: { live: '' } });
    }
    for (const i of await this.ifaces().find({}).toArray()) {
      if (i.revision <= rev && i.state === 'pending_apply') {
        await this.ifaces().updateOne(
          { _id: i._id },
          {
            $set: {
              applied_revision: i.revision,
              state: i.enabled ? 'active' : 'disabled',
              applied_shape: { enabled: i.enabled, address: i.address, listen_port: i.listen_port, mtu: i.mtu },
              public_key: status?.interfaces.find((x) => x.name === i.ifname)?.publicKey ?? i.public_key,
              updated_at: now,
            },
          },
        );
      }
    }
  };

  async refreshStatus(actor: NetActor): Promise<WgStatus | null> {
    const s = await this.core.status.refreshWireguard(actor);
    if (s) {
      for (const i of await this.ifaces().find({}).toArray()) {
        const pk = s.interfaces.find((x) => x.name === i.ifname)?.publicKey;
        if (pk && pk !== i.public_key) await this.ifaces().updateOne({ _id: i._id }, { $set: { public_key: pk } });
      }
    }
    return s;
  }

  // ------------------------------------------------------------------ diagnostics
  async diagnose(id: string, raw: unknown, actor: NetActor): Promise<VpnDiagnostic> {
    const i = DiagnoseInput.parse(raw);
    const p = await this.getPeer(id);
    const iface = (await this.ifaces().findOne({ _id: p.interface_id }))!;
    const status = await this.core.status.refreshWireguard(actor).catch(() => null);
    const live = status?.interfaces.find((x) => x.name === iface.ifname)?.peers.find((x) => x.publicKey === p.public_key);
    const age = live && live.latestHandshake > 0 ? Math.max(0, Math.floor(this.now().getTime() / 1000) - live.latestHandshake) : null;
    const carrier = (await this.handoffs?.activatedCidrs()) ?? [];
    const routeTarget = p.kind === 'office_router' && carrier.length ? (parseCidr(carrier[0]!)?.firstHost ?? p.address) : p.address;
    const route = await this.core.discovery.routeLookup(routeTarget, actor).catch(() => null);
    const ping = p.state === 'active' ? await this.core.discovery.ping(p.address, 3, actor).catch(() => null) : null;
    let sip: SipProbeResult | null = null;
    if (i.sipTarget && /^(127\.|0\.|169\.254\.|22[4-9]\.|23\d\.|24\d\.|25[0-5]\.)/.test(i.sipTarget.ip)) throw new NetError('validation_failed', 'this address cannot be probed (loopback, link-local, multicast or reserved)');
    if (i.sipTarget && p.kind === 'office_router') sip = await this.sipProbeRaw(i.sipTarget.ip, i.sipTarget.port ?? 5060, iface);
    const diag: VpnDiagnostic = {
      at: this.now().toISOString(),
      handshakeAgeS: age,
      rxBytes: live?.rxBytes ?? 0,
      txBytes: live?.txBytes ?? 0,
      endpoint: live?.endpoint ?? null,
      route,
      ping,
      sip,
      explanations: explain({ kind: p.kind, interfaceState: iface.state, handshakeAgeS: age, rxBytes: live?.rxBytes ?? 0, txBytes: live?.txBytes ?? 0, endpoint: live?.endpoint ?? null, route, ping, sip, hasCarrierNetworks: carrier.length > 0 }),
    };
    await this.peers().updateOne({ _id: id }, { $set: { last_diagnostic: diag } });
    await this.log(actor, 'vpn.diagnostic.run', id, { handshakeAgeS: age, sip: sip?.status ?? null });
    return diag;
  }

  private async sipProbeRaw(ip: string, port: number, iface: VpnInterfaceDoc): Promise<SipProbeResult> {
    const t = Date.now();
    if (t - this.lastProbeAt < 2000) throw new NetError('busy', 'wait 2 seconds between SIP probes');
    this.lastProbeAt = t;
    return sipOptionsProbe({ ip, port, viaIp: iface.address!.split('/')[0]! }, this.probeOptions);
  }

  /** SIP OPTIONS from the office tunnel address to an address inside an activated handoff. */
  async sipProbe(raw: { handoffId: string; ip?: string; port?: number }, actor: NetActor): Promise<SipProbeResult> {
    if (!this.handoffs) throw new NetError('not_found', 'handoffs are not available');
    const target = await this.handoffs.probeTarget(raw.handoffId, raw.ip, raw.port);
    const office = await this.ifaces().findOne({ _id: 'office' });
    if (!office || office.state !== 'active' || !office.address) throw new NetError('vpn_not_configured', 'the office VPN interface is not active');
    const r = await this.sipProbeRaw(target.ip, target.port, office);
    await this.handoffs.recordDiagnostic(raw.handoffId, { at: this.now().toISOString(), sip: r });
    await this.log(actor, 'vpn.diagnostic.run', raw.handoffId, { sipTarget: r.target, status: r.status });
    return r;
  }

  // ------------------------------------------------------------------ for other modules
  async officeRouterPeer(): Promise<VpnPeerDoc | null> {
    return this.peers().findOne({ interface_id: 'office', kind: 'office_router', live: true });
  }
  async interfaceDoc(kind: VpnKind): Promise<VpnInterfaceDoc | null> {
    return this.ifaces().findOne({ _id: kind });
  }
  async interfaceCidr(kind: VpnKind): Promise<Ipv4Cidr | null> {
    const i = await this.ifaces().findOne({ _id: kind });
    return i ? this.cidrOf(i) : null;
  }
  async publicKeyOf(kind: VpnKind): Promise<string | null> {
    const i = await this.ifaces().findOne({ _id: kind });
    return i ? this.serverPublicKey(i) : null;
  }
  async serverHost(kind: VpnKind): Promise<{ host: string | null; port: number }> {
    const i = await this.ifaces().findOne({ _id: kind });
    if (!i) return { host: null, port: DEFAULT_PORT[kind] };
    const host = i.endpoint_host ?? (await this.domains.publicIpv4().then((r) => r.effective).catch(() => null));
    return { host, port: i.listen_port };
  }

  /** Is this address inside a VPN network or a declared office/management LAN? (RouterOS API-SSL host rule) */
  async isManagementReachable(ip: string): Promise<boolean> {
    const target = parseCidr(`${ip}/32`);
    if (!target) return false;
    const cidrs: string[] = [];
    for (const k of ['mgmt', 'office'] as const) {
      const c = await this.interfaceCidr(k);
      if (c) cidrs.push(c);
    }
    for (const a of await this.core.planner.list({ state: 'active' })) if (a.purpose === 'office_lan' || a.purpose === 'mgmt_lan') cidrs.push(a.cidr);
    return cidrs.some((c) => {
      const p = parseCidr(c);
      return p !== null && ['inside', 'equal'].includes(relation(target, p));
    });
  }
}

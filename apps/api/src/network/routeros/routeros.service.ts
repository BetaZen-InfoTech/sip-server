import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import { NetError, type NetActor, type NetworkCore } from '../contracts';
import type { ArtifactService } from '../artifacts/artifact.service';
import type { ArtifactView } from '../artifacts/artifact-model';
import { changedOnly, lineDiff, type DiffLine } from '../artifacts/diff';
import { parseCidr } from '../core/cidr';
import type { HandoffService } from '../hardware/handoff.service';
import type { HardwareService } from '../hardware/hardware.service';
import type { DeviceApiDoc, DeviceDoc, ProfileStatusDoc } from '../hardware/hardware-model';
import { Ipv4Str, PasteInput } from '../hardware/hardware-model';
import { handoffVlan, type HandoffDoc } from '../hardware/handoff-model';
import type { VpnService } from '../vpn/vpn.service';
import { fetchFingerprint, runReadOnly, type ApiRow, type ConnectFn } from './api-client';
import { assertScriptable, deviceCompatibility, parseRosVersion } from './compat';
import { buildRouterPlan, generateCcr2004Base, generateCcr2004Firewall, generateCcr2004Wireguard, WG_IF, type RouterInput } from './generate-ccr2004';
import { buildSwitchPlan, generateCrs326EnableFiltering, generateCrs326Vlans, type SwitchInput } from './generate-crs326';
import { generateRollback } from './generate-rollback';
import { rscFilename } from './rsc-builder';
import { parseAddresses, parseBridgePorts, parseBridgeVlans, parseBridges, parseResource, parseRoutes, parseWgPeers, parseTerse, MAX_PASTE, stripSecrets } from './parse-print';
import { swosInstructions } from './swos';

export const PROFILES = ['crs326-vlans', 'crs326-enable-filtering', 'ccr2004-base', 'ccr2004-wireguard', 'ccr2004-firewall', 'rollback'] as const;
export type ProfileName = (typeof PROFILES)[number];
const SWITCH_PROFILES: ProfileName[] = ['crs326-vlans', 'crs326-enable-filtering', 'rollback'];
const ROUTER_PROFILES: ProfileName[] = ['ccr2004-base', 'ccr2004-wireguard', 'ccr2004-firewall', 'rollback'];

export const GenerateInput = z
  .object({ profiles: z.array(z.enum(PROFILES)).min(1).max(6).optional(), wireguardListenPort: z.number().int().min(1024).max(65535).optional(), removeWireguardOnRollback: z.boolean().optional() })
  .strict();
export const ImportReportInput = z.object({ artifactId: z.string().uuid(), outcome: z.enum(['imported', 'failed']), note: z.string().max(200).optional() }).strict();
export const PASTE_KINDS = ['resource', 'bridges', 'bridge_ports', 'bridge_vlans', 'wg_peers', 'addresses', 'routes'] as const;
export const VerifyInput = z.union([
  z.object({ source: z.literal('paste'), pastes: z.array(z.object({ kind: z.enum(PASTE_KINDS), text: PasteInput.shape.text }).strict()).min(1).max(7) }).strict(),
  z.object({ source: z.literal('api') }).strict(),
]);
export const ApiInput = z
  .object({
    enabled: z.boolean(),
    host: Ipv4Str,
    port: z.number().int().min(1).max(65535).default(8729),
    username: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/),
    password: z.string().min(1).max(200).optional(),
    certSha256: z
      .string()
      .regex(/^[0-9a-fA-F:]{64,95}$/)
      .optional(),
  })
  .strict();

export interface RouterOsOptions {
  routerosConnect?: ConnectFn;
}

export interface Check {
  name: string;
  profile: string;
  ok: boolean;
  expected: string;
  observed: string;
}

interface Observed {
  version?: string | null;
  bridges?: { name: string; vlanFiltering: boolean }[];
  bridgePorts?: ReturnType<typeof parseBridgePorts>;
  bridgeVlans?: ReturnType<typeof parseBridgeVlans>;
  wgPeers?: ReturnType<typeof parseWgPeers>['peers'];
  addresses?: ReturnType<typeof parseAddresses>;
  routes?: ReturnType<typeof parseRoutes>;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rowsToTerse = (rows: ApiRow[]) => rows.map((r, i) => `${i} ${Object.entries(r).map(([k, v]) => `${k}="${v.replace(/"/g, '')}"`).join(' ')}`).join('\n');

export class RouterOsService {
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly artifacts: ArtifactService,
    private readonly hardware: HardwareService,
    private readonly handoffs: HandoffService,
    private readonly vpn: VpnService,
    private readonly core: NetworkCore,
    private readonly now: () => Date,
    private readonly options: RouterOsOptions = {},
  ) {}

  private devices() {
    return this.store.col<DeviceDoc>('hardware_devices');
  }

  private log(actor: NetActor, action: string, targetId: string, details: Record<string, unknown> = {}, result: 'success' | 'failure' = 'success') {
    return this.audit.append({ actorType: 'owner', actorId: actor.id, action, result, ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'mikrotik', targetId, details });
  }

  // ------------------------------------------------------------------ overview
  private profileList(d: DeviceDoc): ProfileName[] {
    return d.kind === 'switch' ? SWITCH_PROFILES : d.kind === 'router' ? ROUTER_PROFILES : [];
  }

  async overview() {
    const devs = (await this.hardware.listDevices()).filter((d) => d.kind === 'switch' || d.kind === 'router');
    const out = [];
    for (const d of devs) out.push({ device: this.hardware.view.device(d), compatibility: deviceCompatibility(d), profiles: await this.profileStatuses(d), api: this.apiStatus(d) });
    return { items: out };
  }

  private async profileStatuses(d: DeviceDoc) {
    const out = [];
    const compat = deviceCompatibility(d);
    for (const name of this.profileList(d)) {
      const s: ProfileStatusDoc | undefined = d.config.profiles?.[name];
      if (!s) continue;
      let outdated = false;
      if (compat.ok) {
        try {
          const cur = await this.render(d, name, { revision: 0 });
          outdated = sha(cur.text) !== s.source_hash;
        } catch {
          outdated = false;
        }
      }
      out.push({ profile: name, artifactId: s.artifact_id, generatedAt: s.generated_at.toISOString(), state: s.state, reportedAt: s.reported_at ? s.reported_at.toISOString() : null, verifiedAt: s.verified_at ? s.verified_at.toISOString() : null, outdated });
    }
    return out;
  }

  private apiStatus(d: DeviceDoc) {
    const a = d.api;
    return { state: a ? a.state : ('blocked' as const), host: a?.host ?? null, port: a?.port ?? null, username: a?.username ?? null, certSha256: a?.cert_sha256 ?? null, lastCheck: a?.last_check ? a.last_check.toISOString() : null };
  }

  // ------------------------------------------------------------------ inputs
  private async switchInput(d: DeviceDoc, revision: number): Promise<SwitchInput> {
    const hs = (await this.handoffs.listDocs()).filter((h) => h.switch?.device_id === d._id);
    return { device: d, handoffs: hs, revision, filename: undefined };
  }

  private async routerInput(d: DeviceDoc, revision: number, opts: { wireguardListenPort?: number; psk?: boolean }): Promise<RouterInput> {
    const hs = (await this.handoffs.listDocs()).filter((h) => h.router?.device_id === d._id);
    const office = await this.vpn.interfaceDoc('office');
    if (!office || !office.address) throw new NetError('vpn_not_configured', 'configure the office VPN interface first (VPN Manager)');
    const peer = await this.vpn.officeRouterPeer();
    if (!peer) throw new NetError('vpn_not_configured', 'add the office router as a VPN peer first: create the wg-betazen interface on the router, copy its public key (/interface/wireguard/print), add it in the VPN Manager as the office router and apply');
    const cidr = await this.vpn.interfaceCidr('office');
    const prefix = cidr ? parseCidr(cidr)!.prefix : Number(office.address.split('/')[1]);
    const server = await this.vpn.serverHost('office');
    return {
      device: d,
      handoffs: hs,
      revision,
      vpsTunnelIp: office.address.split('/')[0]!,
      routerTunnelIp: peer.address,
      tunnelPrefix: prefix,
      vpsPublicKey: await this.vpn.publicKeyOf('office'),
      vpsEndpointHost: server.host,
      vpsListenPort: server.port,
      routerListenPort: opts.wireguardListenPort,
      psk: opts.psk,
    };
  }

  /** Renders one profile. The text is deterministic: the same inputs always give the same bytes. */
  private async render(d: DeviceDoc, profile: ProfileName, o: { revision: number; wireguardListenPort?: number; removeWireguard?: boolean }): Promise<{ text: string; secrets?: Record<string, string> }> {
    assertScriptable(d);
    if (!this.profileList(d).includes(profile)) throw new NetError('validation_failed', `profile ${profile} does not apply to a ${d.kind}`);
    if (profile === 'rollback') return { text: generateRollback({ device: d, revision: o.revision, removeWireguard: o.removeWireguard }) };
    if (d.kind === 'switch') {
      const i = await this.switchInput(d, o.revision);
      return { text: profile === 'crs326-vlans' ? generateCrs326Vlans(i) : generateCrs326EnableFiltering(i) };
    }
    const peer = await this.vpn.officeRouterPeer();
    const psk = profile === 'ccr2004-wireguard' && peer?.psk_secret_name ? await this.vault.getByName(peer.psk_secret_name) : null;
    const i = await this.routerInput(d, o.revision, { wireguardListenPort: o.wireguardListenPort, psk: psk !== null });
    if (profile === 'ccr2004-base') return { text: generateCcr2004Base(i) };
    if (profile === 'ccr2004-firewall') return { text: generateCcr2004Firewall(i) };
    return { text: generateCcr2004Wireguard(i), secrets: psk !== null ? { psk } : undefined };
  }

  // ------------------------------------------------------------------ generate
  /**
   * `profiles` omitted: the default set of the device (everything except stage 2 and the rollback file) is produced best-effort,
   * and every profile that cannot be produced is listed in `skipped` with its reason.
   * `profiles` given: each one is required and the first failure rejects the whole request with its own error.
   */
  async generate(deviceId: string, raw: unknown, actor: NetActor): Promise<{ artifacts: ArtifactView[]; diffs: { profile: string; lines: DiffLine[] }[]; skipped: { profile: string; code: string; reason: string }[]; warnings: { profile: string; message: string }[] }> {
    const input = GenerateInput.parse(raw);
    const d = await this.hardware.getDevice(deviceId);
    if (d.os === 'swos') {
      const hs = (await this.handoffs.listDocs()).filter((h) => h.switch?.device_id === d._id);
      const a = await this.artifacts.create(
        { kind: 'swos_instructions', format: 'md', filename: `swos-manual-${d.label.replace(/[^A-Za-z0-9]+/g, '-')}.md`, title: `SwOS manual steps for ${d.label}`, target: { kind: 'device', id: d._id, label: d.label }, profile: { name: 'swos', version: 1 }, content: swosInstructions(d, hs) },
        actor,
      );
      await this.log(actor, 'mikrotik.generated', deviceId, { swos: true });
      throw new NetError('routeros_unsupported', 'SwOS cannot be scripted. Manual steps were generated instead (Downloads Center).', { artifact: a });
    }
    assertScriptable(d);
    const bestEffort = input.profiles === undefined;
    const wanted: ProfileName[] = input.profiles ?? this.profileList(d).filter((p) => p !== 'rollback' && p !== 'crs326-enable-filtering');
    const artifacts: ArtifactView[] = [];
    const diffs: { profile: string; lines: DiffLine[] }[] = [];
    const skipped: { profile: string; code: string; reason: string }[] = [];
    const warnings: { profile: string; message: string }[] = [];
    const states: Record<string, ProfileStatusDoc> = {};
    for (const profile of wanted) {
      try {
        const base = await this.render(d, profile, { revision: 0, wireguardListenPort: input.wireguardListenPort, removeWireguard: input.removeWireguardOnRollback });
        const sourceHash = sha(base.text);
        const prev = await this.artifacts.latestOf('routeros_rsc', d._id, profile);
        const revision = prev ? (prev.sourceHash === sourceHash ? prev.version : prev.version + 1) : 1;
        const final = await this.render(d, profile, { revision, wireguardListenPort: input.wireguardListenPort, removeWireguard: input.removeWireguardOnRollback });
        const view = await this.artifacts.create(
          {
            kind: 'routeros_rsc',
            format: 'rsc',
            filename: rscFilename(profile, d.label),
            title: `${profile} for ${d.label}`,
            target: { kind: 'device', id: d._id, label: d.label },
            profile: { name: profile, version: revision },
            ...(final.secrets ? { template: final.text, secrets: final.secrets } : { content: final.text }),
            sourceHash,
          },
          actor,
        );
        artifacts.push(view);
        diffs.push({ profile, lines: changedOnly(lineDiff(prev?.content ?? null, final.secrets ? '(secret-bearing file: not diffed)' : final.text)) });
        states[profile] = { artifact_id: view.id, generated_at: this.now(), state: 'generated', reported_at: null, verified_at: null, source_hash: sourceHash, note: null };
        if (profile === 'crs326-enable-filtering' && !d.mgmt) {
          warnings.push({ profile, message: `${d.label} has no management VLAN and address recorded. Stage 2 turns VLAN filtering on and can cut you off from the switch: enter the management VLAN, port and address first (Hardware, Ports tab), regenerate stage 1, and run stage 2 only in Safe Mode from the local console.` });
        }
      } catch (e) {
        if (bestEffort && e instanceof NetError) skipped.push({ profile, code: e.code, reason: e.message });
        else throw e;
      }
    }
    if (artifacts.length === 0) {
      throw new NetError('validation_failed', `no file could be produced: ${skipped.map((s) => `${s.profile}: ${s.reason}`).join('; ')}`, { skipped });
    }
    const set: Record<string, unknown> = { updated_at: this.now() };
    for (const [k, v] of Object.entries(states)) set[`config.profiles.${k}`] = v;
    await this.devices().updateOne({ _id: d._id }, { $set: set });
    await this.log(actor, 'mikrotik.generated', deviceId, { profiles: Object.keys(states), skipped: skipped.map((s) => s.profile) });
    return { artifacts, diffs, skipped, warnings };
  }

  async configurations(deviceId: string) {
    const d = await this.hardware.getDevice(deviceId);
    const list = await this.artifacts.list({ targetId: d._id, limit: 100 });
    return { items: list.items, profiles: await this.profileStatuses(d) };
  }

  async importReport(deviceId: string, raw: unknown, actor: NetActor) {
    const i = ImportReportInput.parse(raw);
    const d = await this.hardware.getDevice(deviceId);
    const entry = Object.entries(d.config.profiles ?? {}).find(([, s]) => s.artifact_id === i.artifactId);
    if (!entry) throw new NetError('not_found', 'that file is not the current file of any profile of this device');
    const [profile] = entry;
    await this.devices().updateOne({ _id: d._id }, { $set: { [`config.profiles.${profile}.state`]: i.outcome === 'imported' ? 'owner_reported' : 'failed', [`config.profiles.${profile}.reported_at`]: this.now(), [`config.profiles.${profile}.note`]: i.note ?? null, updated_at: this.now() } });
    await this.log(actor, 'mikrotik.import_reported', deviceId, { profile, outcome: i.outcome });
    // An owner report is never verification (ADR-72).
    return (await this.profileStatuses(await this.hardware.getDevice(deviceId))).find((p) => p.profile === profile);
  }

  // ------------------------------------------------------------------ verification
  async verify(deviceId: string, raw: unknown, actor: NetActor) {
    const i = VerifyInput.parse(raw);
    const d = await this.hardware.getDevice(deviceId);
    let obs: Observed;
    let ignoredSecrets = 0;
    if (i.source === 'paste') {
      obs = {};
      for (const p of i.pastes) {
        if (p.text.length > MAX_PASTE) throw new NetError('too_large', 'pasted text is larger than 64 KB');
        const s = stripSecrets(p.text);
        ignoredSecrets += s.dropped;
        switch (p.kind) {
          case 'resource':
            obs.version = parseResource(s.text).version;
            break;
          case 'bridges':
            obs.bridges = parseBridges(s.text);
            break;
          case 'bridge_ports':
            obs.bridgePorts = parseBridgePorts(s.text);
            break;
          case 'bridge_vlans':
            obs.bridgeVlans = parseBridgeVlans(s.text);
            break;
          case 'wg_peers':
            obs.wgPeers = parseWgPeers(s.text).peers;
            break;
          case 'addresses':
            obs.addresses = parseAddresses(s.text);
            break;
          case 'routes':
            obs.routes = parseRoutes(s.text);
            break;
        }
      }
    } else {
      obs = await this.observeViaApi(d);
    }
    const checks = await this.compare(d, obs);
    if (!checks.length) throw new NetError('validation_failed', 'nothing could be checked: paste at least one of the listed outputs');
    const failing = checks.filter((c) => !c.ok);
    // VPS-side checks are supporting evidence only: at least one device-observed check must have passed (ADR-72).
    const observedOk = checks.some((c) => c.ok && !c.name.includes('(VPS side)') && c.name !== 'VPS route to a carrier network');
    if (!failing.length && !observedOk) throw new NetError('validation_failed', 'only VPS-side checks could be made: paste at least one output taken from the router (addresses, routes, WireGuard peers) before the configuration can be marked verified');
    const status = failing.length ? 'mismatch' : 'verified';
    const now = this.now();
    const set: Record<string, unknown> = { verification: { at: now, status, failing: failing.map((c) => c.name).slice(0, 20) }, updated_at: now };
    for (const profile of new Set(checks.map((c) => c.profile))) {
      if (!d.config.profiles?.[profile]) continue;
      const bad = checks.some((c) => c.profile === profile && !c.ok);
      if (!bad && !checks.some((c) => c.profile === profile && c.ok && !c.name.includes('(VPS side)') && c.name !== 'VPS route to a carrier network')) continue;
      set[`config.profiles.${profile}.state`] = bad ? 'mismatch' : 'verified';
      set[`config.profiles.${profile}.verified_at`] = bad ? null : now;
    }
    if (obs.version && parseRosVersion(obs.version)) set.ros_version = obs.version;
    await this.devices().updateOne({ _id: d._id }, { $set: set });
    await this.log(actor, 'mikrotik.verified', deviceId, { status, source: i.source, failing: failing.map((c) => c.name).slice(0, 20), ignoredSecrets }, status === 'verified' ? 'success' : 'failure');
    return { status, checks: checks.map(({ name, ok, expected, observed }) => ({ name, ok, expected, observed })), ignoredSecrets };
  }

  private async compare(d: DeviceDoc, o: Observed): Promise<Check[]> {
    const checks: Check[] = [];
    const add = (profile: string, name: string, ok: boolean, expected: string, observed: string) => checks.push({ profile, name, ok, expected, observed });
    if (o.version) {
      const ok = parseRosVersion(o.version) !== null && parseRosVersion(o.version)![0]! >= 7;
      add('device', 'RouterOS version', ok, '>= 7.12', o.version);
    }
    if (d.kind === 'switch') {
      const plan = buildSwitchPlan(await this.switchInput(d, 0));
      if (o.bridgePorts) {
        for (const p of plan.ports) {
          const got = o.bridgePorts.find((x) => x.interface === p.name);
          add('crs326-vlans', `port ${p.name} PVID and frame types`, !!got && got.pvid === p.pvid && got.frameTypes === p.frameTypes, `pvid ${p.pvid} ${p.frameTypes}`, got ? `pvid ${got.pvid} ${got.frameTypes}` : 'not in bridge');
        }
      }
      if (o.bridgeVlans) {
        for (const v of plan.vlans) {
          const got = o.bridgeVlans.find((x) => x.ids.includes(v.id));
          const okT = !!got && v.tagged.every((t) => got.tagged.includes(t));
          const okU = !!got && v.untagged.every((t) => got.untagged.includes(t));
          add('crs326-vlans', `VLAN ${v.id} membership`, okT && okU, `tagged ${v.tagged.join(',') || '-'} untagged ${v.untagged.join(',') || '-'}`, got ? `tagged ${got.tagged.join(',') || '-'} untagged ${got.untagged.join(',') || '-'}` : 'missing');
        }
      }
      if (o.bridges && d.config.profiles?.['crs326-enable-filtering']) {
        const b = o.bridges.find((x) => x.name === plan.bridge);
        add('crs326-enable-filtering', 'VLAN filtering', !!b?.vlanFiltering, 'vlan-filtering=yes', b ? `vlan-filtering=${b.vlanFiltering ? 'yes' : 'no'}` : 'bridge missing');
      }
      if (o.addresses && plan.mgmt) add('crs326-vlans', 'management address', o.addresses.some((a) => a.address === plan.mgmt!.address), plan.mgmt.address, o.addresses.map((a) => a.address).join(', ') || 'none');
      return checks;
    }
    // router
    let plan: ReturnType<typeof buildRouterPlan> | null = null;
    try {
      plan = buildRouterPlan(await this.routerInput(d, 0, {}));
    } catch (e) {
      add('device', 'expected configuration', false, 'complete handoff and VPN data', e instanceof Error ? e.message : 'unavailable');
      return checks;
    }
    if (o.addresses) {
      for (const v of plan.vlanInterfaces) add('ccr2004-base', `address on ${v.name}`, o.addresses.some((a) => a.address === v.address && a.interface === v.name), v.address, o.addresses.filter((a) => a.interface === v.name).map((a) => a.address).join(', ') || 'none');
      add('ccr2004-wireguard', 'tunnel address', o.addresses.some((a) => a.address === plan!.wg.address && a.interface === WG_IF), plan.wg.address, o.addresses.filter((a) => a.interface === WG_IF).map((a) => a.address).join(', ') || 'none');
    }
    if (o.routes) for (const r of plan.routes) add('ccr2004-base', `route ${r.dst}`, o.routes.some((x) => x.dst === r.dst && x.gateway === r.gateway), `${r.dst} via ${r.gateway}`, o.routes.find((x) => x.dst === r.dst)?.gateway ?? 'missing');
    if (o.wgPeers && plan.wg.peerPublicKey) {
      const got = o.wgPeers.find((x) => x.interface === WG_IF && x.publicKey === plan!.wg.peerPublicKey);
      add('ccr2004-wireguard', 'peer public key and allowed address', !!got && got.allowedAddress.includes(plan.wg.allowed), `${plan.wg.peerPublicKey.slice(0, 8)}... allows ${plan.wg.allowed}`, got ? got.allowedAddress.join(',') : 'peer not found');
    }
    // VPS side: handshake of the office router and a route towards a carrier network.
    const status = await this.core.status.wireguard().catch(() => null);
    const peer = await this.vpn.officeRouterPeer();
    const live = peer ? status?.interfaces.find((x) => x.name === 'wg-bzoffice')?.peers.find((x) => x.publicKey === peer.public_key) : undefined;
    if (peer) {
      const age = live && live.latestHandshake > 0 ? Math.floor(this.now().getTime() / 1000) - live.latestHandshake : null;
      add('ccr2004-wireguard', 'office tunnel handshake (VPS side)', age !== null && age < 180, 'handshake < 180 s', age === null ? 'never' : `${age} s ago`);
    }
    const carrier = plan.routes[0];
    if (carrier) {
      const target = parseCidr(carrier.dst)?.firstHost;
      if (target) {
        const r = await this.core.discovery.routeLookup(target, { id: 'system', meta: {}, ip: null }).catch(() => null);
        add('ccr2004-base', 'VPS route to a carrier network', !!r?.viaWireguard && r.dev === 'wg-bzoffice', 'via wg-bzoffice', r ? `${r.dev ?? 'none'}` : 'lookup failed');
      }
    }
    return checks;
  }

  // ------------------------------------------------------------------ API-SSL (read only)
  private secretName(deviceId: string) {
    return `routeros.api.${deviceId}`;
  }

  async putApi(deviceId: string, raw: unknown, actor: NetActor) {
    const i = ApiInput.parse(raw);
    const d = await this.hardware.getDevice(deviceId);
    if (!(await this.vpn.isManagementReachable(i.host))) throw new NetError('routeros_api_blocked', 'the host must be inside the management VPN, the office tunnel or a declared office/management LAN (reached through the VPN)');
    const hasPassword = i.password !== undefined || (await this.vault.getByName(this.secretName(deviceId))) !== null;
    if (i.password !== undefined) await this.vault.put(this.secretName(deviceId), 'routeros-api-password', i.password);
    const pin = i.certSha256 ? i.certSha256.replace(/:/g, '').toLowerCase() : null;
    if (pin && pin.length !== 64) throw new NetError('validation_failed', 'certificate fingerprint must be a SHA-256 value (64 hex characters)');
    const prev = d.api;
    const state: DeviceApiDoc['state'] = !i.enabled || !hasPassword ? 'blocked' : pin ? 'ready' : 'pin_pending';
    const api: DeviceApiDoc = { enabled: i.enabled, host: i.host, port: i.port, username: i.username, secret_name: this.secretName(deviceId), cert_sha256: pin ?? (prev && prev.host === i.host && prev.port === i.port ? prev.cert_sha256 : null), state, last_check: prev?.last_check ?? null };
    if (api.cert_sha256 && state === 'pin_pending') api.state = 'ready';
    await this.devices().updateOne({ _id: d._id }, { $set: { api, updated_at: this.now() } });
    await this.log(actor, 'mikrotik.api_configured', deviceId, { host: i.host, port: i.port, enabled: i.enabled, pinned: !!api.cert_sha256 });
    return this.apiStatus(await this.hardware.getDevice(deviceId));
  }

  async testApi(deviceId: string, actor: NetActor) {
    const d = await this.hardware.getDevice(deviceId);
    const a = d.api;
    if (!a || !a.enabled) throw new NetError('routeros_api_blocked', 'API access is not enabled: enter dedicated read-only credentials first');
    if (!(await this.vpn.isManagementReachable(a.host))) throw new NetError('routeros_api_blocked', 'the host is no longer inside a management network');
    const password = await this.vault.getByName(a.secret_name);
    if (password === null) throw new NetError('routeros_api_blocked', 'no password stored');
    try {
      if (!a.cert_sha256) {
        const fp = await fetchFingerprint(a.host, a.port, this.options.routerosConnect);
        await this.devices().updateOne({ _id: d._id }, { $set: { 'api.state': 'pin_pending', 'api.last_check': this.now() } });
        await this.log(actor, 'mikrotik.api_tested', deviceId, { fingerprintShown: true });
        return { ok: false, fingerprint: fp, error: 'Confirm that this certificate fingerprint is your router (compare with /certificate/print on the router), then save it.' };
      }
      const r = await runReadOnly({ host: a.host, port: a.port, username: a.username, password, pin: a.cert_sha256 }, [{ cmd: '/system/resource/print' }], this.options.routerosConnect);
      const row = r.results['/system/resource/print']?.[0] ?? {};
      await this.devices().updateOne({ _id: d._id }, { $set: { 'api.state': 'ready', 'api.last_check': this.now() } });
      await this.log(actor, 'mikrotik.api_tested', deviceId, { ok: true });
      return { ok: true, fingerprint: r.fingerprint, identity: row['board-name'] ?? null, version: row.version ?? null };
    } catch (err) {
      await this.devices().updateOne({ _id: d._id }, { $set: { 'api.state': 'failed', 'api.last_check': this.now() } });
      await this.log(actor, 'mikrotik.api_tested', deviceId, { ok: false }, 'failure');
      if (err instanceof NetError) return { ok: false, fingerprint: a.cert_sha256, error: err.message };
      throw err;
    }
  }

  async deleteApi(deviceId: string, actor: NetActor): Promise<void> {
    const d = await this.hardware.getDevice(deviceId);
    await this.vault.delete(this.secretName(deviceId));
    await this.devices().updateOne({ _id: d._id }, { $set: { api: null, updated_at: this.now() } });
    await this.log(actor, 'mikrotik.api_configured', deviceId, { removed: true });
  }

  private async observeViaApi(d: DeviceDoc): Promise<Observed> {
    const a = d.api;
    if (!a || !a.enabled || a.state === 'blocked') throw new NetError('routeros_api_blocked', 'API access is blocked until dedicated read-only credentials are entered');
    if (!a.cert_sha256) throw new NetError('routeros_api_blocked', 'confirm the router certificate fingerprint first (API test)');
    if (!(await this.vpn.isManagementReachable(a.host))) throw new NetError('routeros_api_blocked', 'the host is not inside a management network');
    const password = await this.vault.getByName(a.secret_name);
    if (password === null) throw new NetError('routeros_api_blocked', 'no password stored');
    const queries = (d.kind === 'switch'
      ? ['/system/resource/print', '/interface/bridge/print', '/interface/bridge/port/print', '/interface/bridge/vlan/print', '/ip/address/print']
      : ['/system/resource/print', '/ip/address/print', '/ip/route/print', '/interface/wireguard/peers/print']) as import('./api-client').ReadOnlyCommand[];
    const r = await runReadOnly(
      { host: a.host, port: a.port, username: a.username, password, pin: a.cert_sha256 },
      queries.map((cmd) => ({ cmd, proplist: cmd === '/interface/wireguard/peers/print' ? ['interface', 'public-key', 'allowed-address', 'endpoint-address', 'endpoint-port', 'last-handshake'] : undefined })),
      this.options.routerosConnect,
    );
    const t = (cmd: string) => rowsToTerse(r.results[cmd] ?? []);
    return {
      version: parseResource(`version: ${r.results['/system/resource/print']?.[0]?.version ?? ''}`).version,
      bridges: parseBridges(t('/interface/bridge/print')),
      bridgePorts: parseBridgePorts(t('/interface/bridge/port/print')),
      bridgeVlans: parseBridgeVlans(t('/interface/bridge/vlan/print')),
      addresses: parseAddresses(t('/ip/address/print')),
      routes: parseRoutes(t('/ip/route/print')),
      wgPeers: parseWgPeers(t('/interface/wireguard/peers/print')).peers,
    };
  }
}

void parseTerse;
void handoffVlan;
export type { HandoffDoc };

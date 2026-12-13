/**
 * Phase 5 (network, VPN, firewall, hardware, MikroTik, downloads) admin API types and call helpers.
 * The server produces exactly these shapes (design sections 4 and 7). Owner-only: none of this is part of /v1.
 */
import { api, ApiFailure } from './api';

export type Ipv4Cidr = string;

// ------------------------------------------------------------------ planner / changes
export type AllocationPurpose = 'mgmt_vpn' | 'office_vpn' | 'vps_private' | 'office_lan' | 'mgmt_lan' | 'reserved' | 'carrier' | 'observed';
export type PlannedPurpose = Exclude<AllocationPurpose, 'carrier' | 'observed'>;
export type AllocationSource = 'planned' | 'observed' | 'carrier_supplied' | 'owner_declared';
export interface OwnerRef {
  kind: 'vpn_interface' | 'carrier_handoff' | 'discovery' | 'owner' | 'hardware';
  id: string;
}
export interface AllocationView {
  id: string;
  cidr: Ipv4Cidr;
  purpose: AllocationPurpose;
  source: AllocationSource;
  label: string;
  ownerRef: OwnerRef | null;
  state: 'active' | 'released';
  createdAt: string;
  network: string;
  mask: string;
  firstHost: string | null;
  lastHost: string | null;
  usable: number;
}
export interface OverlapFinding {
  cidr: Ipv4Cidr;
  other: AllocationView;
  relation: 'equal' | 'contains' | 'inside' | 'overlaps';
  severity: 'block' | 'warn';
  reason: string;
}
export interface ConflictGroup {
  ownerRef: OwnerRef | null;
  label: string;
  findings: OverlapFinding[];
}
export interface ParsedCidr {
  cidr: string;
  start: number;
  end: number;
  prefix: number;
  network: string;
  broadcast: string;
  mask: string;
  firstHost: string | null;
  lastHost: string | null;
  usable: number;
}
export interface CheckResult {
  cidr: string;
  parsed: ParsedCidr | null;
  error?: string;
  findings: OverlapFinding[];
}

export type NetChangeKind = 'firewall' | 'wireguard' | 'admin_access';
export type NetChangeState = 'staging' | 'awaiting_confirmation' | 'committed' | 'rolled_back' | 'failed';
export interface NetPreview {
  lines: { op: '+' | '-' | '~' | '='; text: string }[];
  warnings: string[];
  blocks: string[];
  affects: string[];
}
export interface NetChangeView {
  id: string;
  kind: NetChangeKind;
  state: NetChangeState;
  summary: string;
  preview: NetPreview;
  rollbackSeconds: number;
  deadline: string | null;
  requesterIp: string | null;
  jobIds: { stage: string | null; confirm: string | null; rollback: string | null };
  ref: { kind: string; id: string; revision: number } | null;
  rolledBackBy: 'timer' | 'owner' | 'verify_failed' | null;
  error: string | null;
  checks: { name: string; ok: boolean; detail: string }[];
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
}

// ------------------------------------------------------------------ discovery
export interface CarrierAddressInfo {
  handoffId: string;
  operator: string;
  label: string;
  customerIp: string | null;
  signalling: string[];
  media: string[];
  transport: { bind: string; name: string } | null;
  active: boolean;
}
export interface AddressClassification {
  interfaces: { ifname: string; state: string; mtu: number | null; mac: string | null; kind: string; isDefaultRoute: boolean; carriesSsh: boolean }[];
  interfaceAddresses: { ifname: string; address: string; prefix: number; scope: string; kind: 'public' | 'private' | 'cgnat' | 'loopback' | 'link_local' | 'other' }[];
  ipv6Global: string[];
  providerPublicIp: { value: string | null; source: 'owner_confirmed' | 'interface' | 'none' };
  natEgressIp: { value: string | null; checkedAt: string | null; matchesInterface: boolean | null; error: string | null };
  advertisedSip: { value: string | null; source: 'interface_route' | 'none'; note: string };
  advertisedMedia: { value: string | null; source: 'rtc_public_ipv4' | 'interface_route' | 'none'; note: string };
  vpnAddresses: { ifname: string; address: string; prefix: number }[];
  carriers: CarrierAddressInfo[];
  operatorNetworks: { cidr: string; label: string; ownerId: string | null }[];
  defaultRoute: { dev: string; gateway: string | null } | null;
  routes: { dst: string; dev: string | null; gateway: string | null; table: string; protocol: string | null }[];
  rules: { priority: number; selector: string; table: string }[];
  sockets: { proto: 'tcp' | 'udp'; address: string; port: number; process: string | null; exposure: 'loopback' | 'all' | 'specific' }[];
  resolvers: string[];
  ssh: { ports: number[]; clients: string[] };
  cloudInit: { present: boolean; netplanFiles: string[] };
  dockerNetworks: string[];
  warnings: string[];
}
export interface AdminAccessView {
  mode: 'open' | 'restricted';
  allow: string[];
  requesterIp: string | null;
  requesterAllowed: boolean;
  suggested: string[];
  pending: NetChangeView | null;
}
export interface NetworkOverviewData {
  discovery: { at: string; id: string } | null;
  addresses: AddressClassification | null;
  pendingChange: NetChangeView | null;
  conflicts: number;
  adminAccess: AdminAccessView;
  settings: { rollbackSeconds: number; poolCidr: string };
}
export interface RouteLookup {
  ip: string;
  dev: string | null;
  gateway: string | null;
  src: string | null;
  table: string | null;
  viaWireguard: boolean;
  raw: string;
}
export interface PingResult {
  ip: string;
  sent: number;
  received: number;
  rttAvgMs: number | null;
}

// ------------------------------------------------------------------ firewall
export type FwTag = 'betazen-owner' | 'betazen-wg' | 'betazen-sip' | 'betazen-turn' | 'installer' | 'other';
export interface ObservedRule {
  num: number;
  to: string;
  action: string;
  from: string;
  iface: string | null;
  v6: boolean;
  comment: string | null;
  tag: FwTag;
}
export interface OwnerRuleView {
  id: string;
  action: 'allow' | 'deny';
  proto: 'tcp' | 'udp' | 'any';
  port: string | null;
  from: string;
  iface: 'wg-bzmgmt' | 'wg-bzoffice' | null;
  note: string;
  enabled: boolean;
  createdAt: string;
}
export interface FirewallState {
  inspectedAt: string | null;
  active: boolean | null;
  defaults: { incoming: string; outgoing: string; routed: string } | null;
  ipv6: boolean | null;
  rules: ObservedRule[];
  groups: { tag: FwTag; label: string; page: string | null; count: number }[];
  ownerRules: OwnerRuleView[];
  pendingChange: NetChangeView | null;
  protected: { neverPublic: number[]; managedElsewhere: { port: string; proto: string; page: string }[]; sshPorts: number[] };
}

// ------------------------------------------------------------------ VPN
export interface VpnInterfaceView {
  kind: 'mgmt' | 'office';
  ifname: 'wg-bzmgmt' | 'wg-bzoffice';
  enabled: boolean;
  cidr: string | null;
  address: string | null;
  listenPort: number;
  mtu: number | null;
  endpointHost: string | null;
  publicKey: string | null;
  state: 'not_configured' | 'pending_apply' | 'active' | 'disabled';
  revision: number;
  appliedRevision: number | null;
}
export interface SipProbeResult {
  target: string;
  status: number | null;
  reason: string;
  rttMs: number | null;
  note: string;
}
export interface VpnDiagnostic {
  at: string;
  handshakeAgeS: number | null;
  rxBytes: number;
  txBytes: number;
  endpoint: string | null;
  route: RouteLookup;
  ping: PingResult;
  sip: SipProbeResult | null;
  explanations: string[];
}
export interface VpnPeerView {
  id: string;
  interface: 'mgmt' | 'office';
  name: string;
  kind: 'owner_device' | 'office_router' | 'other';
  address: string;
  publicKey: string;
  keyOrigin: 'peer_generated' | 'server_generated';
  psk: boolean;
  allowedIps: string[];
  endpoint: string | null;
  keepalive: number | null;
  deviceId: string | null;
  state: 'pending_apply' | 'active' | 'pending_revoke' | 'revoked';
  lastHandshakeAgeS: number | null;
  lastDiagnostic: VpnDiagnostic | null;
  createdAt: string;
  rotatedAt: string | null;
  revokedAt: string | null;
}
export interface WgPeerStatus {
  publicKey: string;
  endpoint: string | null;
  allowedIps: string[];
  latestHandshake: number;
  rxBytes: number;
  txBytes: number;
  keepalive: number | null;
}
export interface WgStatus {
  at: string;
  interfaces: { name: string; up: boolean; publicKey: string | null; listenPort: number | null; peers: WgPeerStatus[] }[];
}
export interface VpnState {
  interfaces: VpnInterfaceView[];
  peers: VpnPeerView[];
  status: WgStatus | null;
  pendingChange: NetChangeView | null;
  dirty: boolean;
}

// ------------------------------------------------------------------ artifacts
export type ArtifactKind =
  | 'routeros_rsc' | 'swos_instructions' | 'wireguard_conf' | 'wireguard_snippet' | 'setup_script' | 'route_manifest' | 'firewall_diff'
  | 'wiring_svg' | 'port_labels' | 'handoff_sheet' | 'network_plan' | 'netplan_secondary' | 'diagnostic_report';
export type RunsOn = 'mikrotik_terminal' | 'winbox_files' | 'vps_ssh' | 'linux_macos_terminal' | 'windows_powershell' | 'wireguard_app' | 'browser' | 'carrier' | 'none';
export interface ArtifactView {
  id: string;
  kind: ArtifactKind;
  format: string;
  filename: string;
  title: string;
  target: { kind: string; id: string | null; label: string | null };
  profile: { name: string; version: number | string } | null;
  secretBearing: boolean;
  sha256: string | null;
  bytes: number | null;
  createdAt: string;
  expiresAt: string;
  downloadCount: number;
  lastDownloadedAt: string | null;
  consumedAt: string | null;
  runsOn: RunsOn;
  instructions: string[];
}
export interface ArtifactList {
  items: ArtifactView[];
  nextCursor: string | null;
}
export interface PlanImportPreview {
  create: { kind: string; label: string }[];
  skip: { kind: string; label: string; reason: string }[];
  blocks: string[];
}

// ------------------------------------------------------------------ hardware
export interface HwPort {
  name: string;
  kind: 'ethernet' | 'sfp' | 'sfp28' | 'qsfp' | 'combo' | 'mgmt' | 'virtual';
  role: 'carrier_access' | 'carrier_tagged' | 'trunk' | 'uplink_internet' | 'mgmt' | 'lan' | 'unused';
  vlan: { mode: 'access' | 'trunk' | 'none'; pvid: number | null; tagged: number[] };
  handoffId: string | null;
  note: string | null;
}
export type DeviceKind = 'switch' | 'router' | 'ont' | 'server' | 'workstation' | 'other';
export type Operator = 'jio' | 'airtel' | 'vi' | 'bsnl' | 'other';
export interface DeviceView {
  id: string;
  kind: DeviceKind;
  model: string;
  label: string;
  vendor: string;
  os: 'routeros' | 'swos' | 'unknown' | 'none';
  rosVersion: string | null;
  serial: string | null;
  operator: Operator | null;
  mgmt: { vlanId: number | null; port: string | null; address: string | null; gateway: string | null } | null;
  bridgeName: string | null;
  ports: HwPort[];
  verification: { status: string; at: string } | null;
}
export interface CatalogModel {
  id: string;
  kind: DeviceKind;
  vendor: string;
  name: string;
  /** Operating systems the model can run (server field `os`). */
  os: ('routeros' | 'swos' | 'none')[];
  ports: HwPort[];
  notes?: string;
}
export interface OperatorPreset {
  id: Operator;
  name: string;
  hint: string;
}
export interface FieldMeta {
  field: string;
  label: string;
  hint: string;
  suppliedBy: 'carrier' | 'owner';
  required: boolean;
}
/** Input widget per carrier field (the server sends field names and hints only; types follow its zod schema). */
export const CARRIER_INPUT: Record<string, { type: 'int' | 'ipv4' | 'text' | 'enum' | 'list'; options?: string[] }> = {
  vlanTag: { type: 'int' },
  customerIp: { type: 'ipv4' },
  prefix: { type: 'int' },
  gateway: { type: 'ipv4' },
  sipProxy: { type: 'text' },
  registrar: { type: 'text' },
  authType: { type: 'enum', options: ['ip', 'digest', 'ip_and_digest'] },
  signallingCidrs: { type: 'list' },
  mediaCidrs: { type: 'list' },
  dns: { type: 'list' },
  codecs: { type: 'list' },
  dtmf: { type: 'enum', options: ['rfc4733', 'inband', 'info'] },
  didRange: { type: 'text' },
  cliRules: { type: 'text' },
  channels: { type: 'int' },
  cps: { type: 'int' },
  natPolicy: { type: 'enum', options: ['none', 'customer_nat_allowed', 'carrier_requires_public', 'unknown'] },
  vpnPermission: { type: 'enum', options: ['approved', 'forbidden', 'unknown'] },
  contact: { type: 'text' },
  reference: { type: 'text' },
};
export interface CableView {
  id: string;
  code: string;
  a: { deviceId: string; port: string };
  b: { deviceId: string; port: string };
  cable: 'cat6' | 'cat5e' | 'cat6a' | 'fiber_sm' | 'fiber_mm' | 'dac' | 'sfp_rj45' | 'other';
  speed: string | null;
  color: string | null;
  note: string | null;
}
export interface TopoNode {
  id: string;
  label: string;
  kind: DeviceKind;
  model: string;
  column: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Only ports that carry a role or a cable are listed by the server. */
  ports: { name: string; y: number; role: string; vlan: string | null }[];
}
export interface TopoEdge {
  id: string;
  code: string;
  from: { nodeId: string; port: string; x: number; y: number };
  to: { nodeId: string; port: string; x: number; y: number };
  label: string;
  path: string;
  cable: string;
}
export interface Topology {
  nodes: TopoNode[];
  edges: TopoEdge[];
  width: number;
  height: number;
}
export type CarrierFields = Record<string, string | number | string[] | null>;
export type HandoffType = 'ethernet_untagged' | 'ethernet_tagged' | 'managed_cpe' | 'direct_router' | 'carrier_cloud_sip';
export type HandoffStatus = 'not_configured' | 'awaiting_external' | 'blocked_overlap' | 'blocked_permission' | 'ready' | 'active' | 'degraded' | 'verified';
export interface HandoffView {
  id: string;
  operator: Operator;
  label: string;
  handoffType: HandoffType;
  localVlan: number | null;
  carrier: CarrierFields;
  carrierReference: { document: string; receivedAt: string } | null;
  switch: { deviceId: string; port: string } | null;
  router: { deviceId: string; port: string } | null;
  transportPort: number | null;
  activated: boolean;
  activatedAt: string | null;
  verifiedAt: string | null;
  status: HandoffStatus;
  lastDiagnostic: unknown;
}
export interface Readiness {
  status: HandoffStatus;
  missing: { field: string; suppliedBy: 'carrier' | 'owner' }[];
  conflicts: OverlapFinding[];
  permission: string;
  nextSteps: string[];
}

// ------------------------------------------------------------------ MikroTik
export type ProfileName = 'crs326-vlans' | 'crs326-enable-filtering' | 'ccr2004-base' | 'ccr2004-wireguard' | 'ccr2004-firewall' | 'rollback';
export interface ProfileStatus {
  profile: ProfileName;
  artifactId: string | null;
  generatedAt: string | null;
  state: 'generated' | 'downloaded' | 'owner_reported' | 'verified' | 'mismatch' | 'failed';
  reportedAt: string | null;
  verifiedAt: string | null;
  outdated: boolean;
}
export interface ApiStatus {
  state: 'blocked' | 'pin_pending' | 'ready' | 'failed';
  host: string | null;
  port: number | null;
  username: string | null;
  certSha256: string | null;
  lastCheck: string | null;
}
export interface MikrotikDevice {
  device: DeviceView;
  compatibility: { ok: boolean; reasons: string[] };
  profiles: ProfileStatus[];
  api: ApiStatus;
}
/** The kinds the API accepts for "verify by paste" (server list: PASTE_KINDS in routeros.service.ts; a test keeps both equal). */
export const PASTE_KINDS = ['resource', 'bridges', 'bridge_ports', 'bridge_vlans', 'wg_peers', 'addresses', 'routes'] as const;
export type PasteKind = (typeof PASTE_KINDS)[number];
export interface GenerateResult {
  artifacts: ArtifactView[];
  diffs: { profile: string; lines: { op: string; text: string }[] }[];
  /** Default generation only: profiles that could not be produced, with the reason. */
  skipped?: { profile: string; code: string; reason: string }[];
  warnings?: { profile: string; message: string }[];
}
export interface VerifyResult {
  status: 'verified' | 'mismatch';
  checks: { name: string; ok: boolean; expected: string; observed: string }[];
}

// ------------------------------------------------------------------ calls
const j = (path: string) => `/${path}`;

export const netApi = {
  overview: () => api<NetworkOverviewData>('GET', j('network/overview')),
  startDiscovery: () => api<{ jobId: string }>('POST', j('network/discovery'), {}),
  allocations: (q: { purpose?: string; state?: string } = {}) => {
    const p = new URLSearchParams();
    if (q.purpose) p.set('purpose', q.purpose);
    if (q.state) p.set('state', q.state);
    const s = p.toString();
    return api<{ items: AllocationView[] }>('GET', j(`network/allocations${s ? `?${s}` : ''}`));
  },
  check: (cidrs: string[]) => api<{ results: CheckResult[] }>('POST', j('network/check'), { cidrs }),
  confirm: (id: string) => api<NetChangeView>('POST', j(`network/changes/${id}/confirm`), {}),
  rollback: (id: string) => api<NetChangeView>('POST', j(`network/changes/${id}/rollback`), {}),
  change: (id: string) => api<NetChangeView>('GET', j(`network/changes/${id}`)),
};

/** Result of a one-time artifact download. `text` is only meaningful for text formats and is kept in memory only. */
export interface Downloaded {
  blob: Blob;
  text: string;
  filename: string;
  sha256: string | null;
}

function csrfToken(): string | null {
  for (const part of document.cookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === '__Host-bz_csrf' || k === 'bz_csrf') return decodeURIComponent(v.join('='));
  }
  return null;
}

/**
 * POST /artifacts/:id/download. Secret-bearing artifacts need fresh step-up (403 step_up_required becomes an
 * ApiFailure so the StepUp provider can retry) and can be taken exactly once (410).
 */
export async function downloadArtifact(id: string): Promise<Downloaded> {
  const headers: Record<string, string> = { Accept: '*/*', 'Content-Type': 'application/json' };
  const csrf = csrfToken();
  if (csrf) headers['X-CSRF-Token'] = csrf;
  let res: Response;
  try {
    res = await fetch(`/admin/v1/artifacts/${encodeURIComponent(id)}/download`, { method: 'POST', headers, credentials: 'same-origin', cache: 'no-store', body: '{}' });
  } catch {
    throw new ApiFailure(0, 'network_error', 'Cannot reach the server. Check your connection.');
  }
  if (!res.ok) {
    let err: Record<string, unknown> = {};
    try {
      err = ((await res.json()) as { error?: Record<string, unknown> }).error ?? {};
    } catch {
      /* non-JSON */
    }
    throw new ApiFailure(res.status, String(err.code ?? `http_${res.status}`), String(err.message ?? 'Download failed.'), err);
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const m = /filename="?([^";]+)"?/.exec(cd);
  return { blob, text: await blob.text(), filename: m?.[1] ?? 'download.txt', sha256: res.headers.get('X-Checksum-SHA256') };
}

/** Hands a downloaded blob to the browser as a file save. */
export function saveBlob(d: Downloaded): void {
  const url = URL.createObjectURL(d.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = d.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const RUNS_ON_LABEL: Record<RunsOn, string> = {
  mikrotik_terminal: 'MikroTik Terminal',
  winbox_files: 'WinBox > Files, then Terminal',
  vps_ssh: 'VPS over SSH',
  linux_macos_terminal: 'Linux / macOS terminal',
  windows_powershell: 'Windows PowerShell',
  wireguard_app: 'WireGuard app',
  browser: 'This browser',
  carrier: 'Sent to the carrier',
  none: 'Nothing to run',
};

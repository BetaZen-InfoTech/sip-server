import type { RequestMeta } from '../jobs/job.service';

/**
 * Phase 5 shared contracts (design sections 4.1). Builder A owns this file; the infra module
 * (VPN, hardware, RouterOS, artifacts) codes against these signatures.
 */

export type Ipv4 = string; // dotted quad
export type Ipv4Cidr = string; // canonical "a.b.c.d/nn", host bits zero

export interface NetActor {
  id: string;
  meta: RequestMeta;
  /** req.ip (nginx X-Forwarded-For via trust proxy loopback). */
  ip: string | null;
}

export type NetErrorCode =
  | 'validation_failed'
  | 'not_found'
  | 'conflict'
  | 'cidr_invalid'
  | 'cidr_overlap'
  | 'pool_exhausted'
  | 'allocation_in_use'
  | 'change_pending'
  | 'change_not_pending'
  | 'confirm_not_allowed'
  | 'lockout_risk'
  | 'protected_port'
  | 'managed_elsewhere'
  | 'discovery_missing'
  | 'carrier_fields_missing'
  | 'carrier_overlap'
  | 'carrier_permission_missing'
  | 'vlan_collision'
  | 'port_in_use'
  | 'transport_ports_exhausted'
  | 'peer_key_invalid'
  | 'peer_key_in_use'
  | 'peer_address_exhausted'
  | 'vpn_not_configured'
  | 'peer_connected'
  | 'routeros_unsupported'
  | 'routeros_api_blocked'
  | 'routeros_api_failed'
  | 'routeros_pin_mismatch'
  | 'artifact_expired'
  | 'secret_consumed'
  | 'too_large'
  | 'limit_reached'
  | 'busy'
  | 'agent_failed'
  | 'agent_unavailable';

export const NET_ERROR_STATUS: Record<NetErrorCode, number> = {
  validation_failed: 422,
  not_found: 404,
  conflict: 409,
  cidr_invalid: 422,
  cidr_overlap: 409,
  pool_exhausted: 409,
  allocation_in_use: 409,
  change_pending: 409,
  change_not_pending: 409,
  confirm_not_allowed: 403,
  lockout_risk: 422,
  protected_port: 422,
  managed_elsewhere: 422,
  discovery_missing: 409,
  carrier_fields_missing: 409,
  carrier_overlap: 409,
  carrier_permission_missing: 409,
  vlan_collision: 409,
  port_in_use: 409,
  transport_ports_exhausted: 409,
  peer_key_invalid: 422,
  peer_key_in_use: 409,
  peer_address_exhausted: 409,
  vpn_not_configured: 409,
  peer_connected: 409,
  routeros_unsupported: 422,
  routeros_api_blocked: 409,
  routeros_api_failed: 502,
  routeros_pin_mismatch: 409,
  artifact_expired: 410,
  secret_consumed: 410,
  too_large: 413,
  limit_reached: 409,
  busy: 409,
  agent_failed: 502,
  agent_unavailable: 503,
};

export class NetError extends Error {
  override readonly name = 'NetError';
  constructor(
    readonly code: NetErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
  get status(): number {
    return NET_ERROR_STATUS[this.code];
  }
}

/** Ports never opened to "any" (mirrors bz-helper NEVER_PUBLIC). */
export const NEVER_PUBLIC_PORTS = [27017, 6379, 8088, 5038, 3000, 3001, 9464] as const;
/** Ports owned by other pages; owner firewall rules may not touch them. */
export const MANAGED_ELSEWHERE: { port: string; proto: 'tcp' | 'udp'; page: string }[] = [
  { port: '5060', proto: 'udp', page: 'SIP' },
  { port: '5060', proto: 'tcp', page: 'SIP' },
  { port: '5061', proto: 'tcp', page: 'SIP' },
  { port: '10000:20000', proto: 'udp', page: 'SIP' },
  { port: '3478', proto: 'udp', page: 'WebRTC' },
  { port: '3478', proto: 'tcp', page: 'WebRTC' },
  { port: '5349', proto: 'tcp', page: 'WebRTC' },
  { port: '5071:5079', proto: 'udp', page: 'VPN' },
];
export const WG_IFNAMES = ['wg-bzmgmt', 'wg-bzoffice'] as const;
export type WgIfname = (typeof WG_IFNAMES)[number];
export const CARRIER_TRANSPORT_PORT_MIN = 5071;
export const CARRIER_TRANSPORT_PORT_MAX = 5079;

// ---------------------------------------------------------------- planner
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
  network: Ipv4;
  mask: Ipv4;
  firstHost: Ipv4 | null;
  lastHost: Ipv4 | null;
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
export interface NetworkPlannerApi {
  allocate(input: { purpose: PlannedPurpose; cidr?: Ipv4Cidr; prefixLength?: number; label: string; ownerRef: OwnerRef | null }, actor: NetActor): Promise<AllocationView>;
  release(id: string, actor: NetActor): Promise<void>;
  /** Replaces all active facts of one owner (carrier handoff CIDRs). Overlaps are recorded, never refused. */
  setFacts(ownerRef: OwnerRef, entries: { cidr: Ipv4Cidr; label: string; purpose: 'carrier' | 'office_lan' }[], actor: NetActor): Promise<AllocationView[]>;
  check(cidrs: Ipv4Cidr[], opts?: { ignoreOwner?: OwnerRef; asPlanned?: boolean }): Promise<OverlapFinding[]>;
  conflicts(): Promise<ConflictGroup[]>;
  list(filter?: { purpose?: AllocationPurpose; state?: 'active' | 'released'; ownerRef?: OwnerRef }): Promise<AllocationView[]>;
  get(id: string): Promise<AllocationView | null>;
}

// ---------------------------------------------------------------- staged changes
export type NetChangeKind = 'firewall' | 'wireguard' | 'admin_access';
export type NetChangeState = 'staging' | 'awaiting_confirmation' | 'committed' | 'rolled_back' | 'failed';
export interface NetPreview {
  lines: { op: '+' | '-' | '~' | '='; text: string }[];
  /** Shown, apply allowed. */
  warnings: string[];
  /** Apply refused while non-empty. */
  blocks: string[];
  /** E.g. "SIP calls over wg-bzoffice may drop for ~1 s". */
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
export interface StageInput<S> {
  kind: NetChangeKind;
  spec: S;
  specRedacted: unknown;
  preview: NetPreview;
  rollbackSeconds: number;
  summary: string;
  ref?: NetChangeView['ref'];
}
export interface NetChangeApi {
  stage<S>(input: StageInput<S>, actor: NetActor): Promise<NetChangeView>;
  confirm(id: string, actor: NetActor): Promise<NetChangeView>;
  rollback(id: string, actor: NetActor): Promise<NetChangeView>;
  get(id: string): Promise<NetChangeView | null>;
  list(limit?: number): Promise<NetChangeView[]>;
  pending(): Promise<NetChangeView | null>;
  /** Runs once per change when it reaches committed, rolled_back or failed (also after an API restart, from the reconciler). */
  onSettled(kind: NetChangeKind, fn: (c: NetChangeView) => Promise<void>): void;
}

// ---------------------------------------------------------------- specs sent to the helper (zod twins in core/net-specs.ts)
export interface WgPeerSpec {
  publicKey: string;
  presharedKey: string | null;
  allowedIps: Ipv4Cidr[];
  endpoint: string | null;
  keepalive: number | null;
  /** Peer id (uuid). */
  comment: string;
}
export interface WgInterfaceSpec {
  name: WgIfname;
  enabled: boolean;
  /** Server address with prefix, e.g. "10.240.10.1/24". */
  address: string;
  listenPort: number;
  mtu: number | null;
  /** Office only: ufw 5071:5079/udp + 10000:20000/udp in on this interface; asterisk drop-in. */
  carrierPorts: boolean;
  /** Mgmt only: ufw 443/tcp + SSH ports in on this interface. */
  adminOverTunnel: boolean;
  /** At most 250. */
  peers: WgPeerSpec[];
}
export interface WireguardSpec {
  v: 1;
  /** 1..2 */
  interfaces: WgInterfaceSpec[];
}
export interface FirewallRuleSpec {
  key: string;
  action: 'allow' | 'deny';
  proto: 'tcp' | 'udp' | 'any';
  port: string | null;
  from: Ipv4Cidr | 'any';
  iface: WgIfname | null;
}
export interface FirewallSpec {
  v: 1;
  /** At most 64. */
  rules: FirewallRuleSpec[];
}
export interface AdminAccessSpec {
  v: 1;
  mode: 'open' | 'restricted';
  /** At most 32. */
  allow: Ipv4Cidr[];
}

// ---------------------------------------------------------------- discovery + status
export interface WgPeerStatus {
  publicKey: string;
  endpoint: string | null;
  allowedIps: string[];
  /** Epoch seconds, 0 = never. */
  latestHandshake: number;
  rxBytes: number;
  txBytes: number;
  keepalive: number | null;
}
export interface WgInterfaceStatus {
  name: string;
  up: boolean;
  publicKey: string | null;
  listenPort: number | null;
  peers: WgPeerStatus[];
}
export interface WgStatus {
  at: string;
  interfaces: WgInterfaceStatus[];
}
export interface RouteLookup {
  ip: Ipv4;
  dev: string | null;
  gateway: Ipv4 | null;
  src: Ipv4 | null;
  table: string | null;
  viaWireguard: boolean;
  raw: string;
}
export interface PingResult {
  ip: Ipv4;
  sent: number;
  received: number;
  rttAvgMs: number | null;
}
export interface CarrierAddressInfo {
  handoffId: string;
  operator: string;
  label: string;
  customerIp: Ipv4 | null;
  signalling: Ipv4Cidr[];
  media: Ipv4Cidr[];
  transport: { bind: string; name: string } | null;
  active: boolean;
}
export interface AddressClassification {
  interfaces: { ifname: string; state: string; mtu: number | null; mac: string | null; kind: 'physical' | 'wireguard' | 'docker' | 'bridge' | 'loopback' | 'vlan' | 'other'; isDefaultRoute: boolean; carriesSsh: boolean }[];
  interfaceAddresses: { ifname: string; address: Ipv4; prefix: number; scope: string; kind: 'public' | 'private' | 'cgnat' | 'loopback' | 'link_local' | 'other' }[];
  ipv6Global: string[];
  providerPublicIp: { value: Ipv4 | null; source: 'owner_confirmed' | 'interface' | 'none' };
  natEgressIp: { value: Ipv4 | null; checkedAt: string | null; matchesInterface: boolean | null; error: string | null };
  advertisedSip: { value: Ipv4 | null; source: 'interface_route' | 'none'; note: string };
  advertisedMedia: { value: Ipv4 | null; source: 'rtc_public_ipv4' | 'interface_route' | 'none'; note: string };
  vpnAddresses: { ifname: string; address: Ipv4; prefix: number }[];
  carriers: CarrierAddressInfo[];
  operatorNetworks: { cidr: Ipv4Cidr; label: string; ownerId: string | null }[];
  defaultRoute: { dev: string; gateway: Ipv4 | null } | null;
  /** At most 500. */
  routes: { dst: string; dev: string | null; gateway: Ipv4 | null; table: string; protocol: string | null }[];
  rules: { priority: number; selector: string; table: string }[];
  sockets: { proto: 'tcp' | 'udp'; address: string; port: number; process: string | null; exposure: 'loopback' | 'all' | 'specific' }[];
  resolvers: string[];
  ssh: { ports: number[]; clients: Ipv4[] };
  cloudInit: { present: boolean; netplanFiles: string[] };
  dockerNetworks: Ipv4Cidr[];
  warnings: string[];
}
export interface DiscoveryApi {
  start(actor: NetActor): Promise<{ jobId: string }>;
  latest(): Promise<{ id: string; at: string; data: AddressClassification } | null>;
  /** Latest snapshot + live settings (public IP, NAT probe cache, carriers). */
  classify(): Promise<AddressClassification | null>;
  /** Job net.route_get, waits up to 20 s. */
  routeLookup(ip: Ipv4, actor: NetActor): Promise<RouteLookup>;
  ping(ip: Ipv4, count: number, actor: NetActor): Promise<PingResult>;
  useCarrierInfo(fn: () => Promise<CarrierAddressInfo[]>): void;
}
export interface NetStatusApi {
  /** /var/lib/betazen-ops/network/wg.json */
  wireguard(): Promise<WgStatus | null>;
  /** Job vpn.status, then read. */
  refreshWireguard(actor: NetActor): Promise<WgStatus | null>;
}
export interface FirewallApi {
  preview(actor: NetActor): Promise<{ preview: NetPreview; spec: FirewallSpec }>;
}
export interface NetworkCore {
  planner: NetworkPlannerApi;
  changes: NetChangeApi;
  discovery: DiscoveryApi;
  status: NetStatusApi;
  firewall: FirewallApi;
}

import { z } from 'zod';
import type { Ipv4Cidr, WgIfname } from '../contracts';
import { WG_KEY_RE } from './wg-keys';

export type VpnKind = 'mgmt' | 'office';
export const VPN_KINDS: VpnKind[] = ['mgmt', 'office'];
export const IFNAME_OF: Record<VpnKind, WgIfname> = { mgmt: 'wg-bzmgmt', office: 'wg-bzoffice' };
export const DEFAULT_PORT: Record<VpnKind, number> = { mgmt: 51820, office: 51821 };
export const MAX_PEERS = 250;

/** Ports a WireGuard listener may never use (they belong to other services). */
export const RESERVED_LISTEN_PORTS = [3000, 3001, 3478, 5038, 5060, 5061, 5349, 6379, 8088, 9464, 27017];
export function listenPortAllowed(p: number): boolean {
  return Number.isInteger(p) && p >= 1024 && p <= 65535 && !RESERVED_LISTEN_PORTS.includes(p) && !(p >= 5071 && p <= 5079) && !(p >= 10000 && p <= 20000);
}

export interface VpnInterfaceDoc {
  _id: VpnKind;
  ifname: WgIfname;
  enabled: boolean;
  allocation_id: string | null;
  address: string | null;
  listen_port: number;
  mtu: number | null;
  endpoint_host: string | null;
  public_key: string | null;
  revision: number;
  applied_revision: number | null;
  state: 'not_configured' | 'pending_apply' | 'active' | 'disabled';
  /** Last committed address/port/mtu/enabled, to decide whether a change is peer-only. */
  applied_shape?: { enabled: boolean; address: string | null; listen_port: number; mtu: number | null } | null;
  updated_at: Date;
  updated_by: string;
}

export interface VpnPeerDoc {
  _id: string;
  interface_id: VpnKind;
  name: string;
  kind: 'owner_device' | 'office_router' | 'other';
  address: string;
  address_num: number;
  public_key: string;
  key_origin: 'peer_generated' | 'server_generated';
  psk_secret_name: string | null;
  extra_allowed_ips: string[];
  endpoint: string | null;
  keepalive: number | null;
  device_id: string | null;
  state: 'pending_apply' | 'active' | 'pending_revoke' | 'revoked';
  live?: true;
  applied_revision: number | null;
  last_diagnostic: unknown | null;
  created_at: Date;
  updated_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
}

const endpointRe = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}):[0-9]{1,5}$/;
const hostRe = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63})$/;
export const WgKeyStr = z.string().regex(WG_KEY_RE, 'not a WireGuard public key (44 characters, base64)');
export const CidrInput = z.string().regex(/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:3[0-2]|[12]?\d)$/, 'IPv4 CIDR a.b.c.d/nn');

export const InterfaceInput = z
  .object({
    enabled: z.boolean(),
    cidr: CidrInput.optional(),
    prefixLength: z.number().int().min(16).max(30).optional(),
    listenPort: z.number().int().min(1024).max(65535),
    mtu: z.number().int().min(1280).max(1500).nullable().optional(),
    endpointHost: z.string().regex(hostRe, 'IPv4 address or hostname').nullable().optional(),
  })
  .strict();

export const PeerCreateInput = z
  .object({
    interface: z.enum(['mgmt', 'office']),
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/, 'name: letters, digits, space . _ - (max 60)'),
    kind: z.enum(['owner_device', 'office_router', 'other']),
    keyMode: z.enum(['peer_generated', 'server_generated']),
    publicKey: WgKeyStr.optional(),
    psk: z.boolean().default(false),
    extraAllowedIps: z.array(CidrInput).max(32).default([]),
    endpoint: z.string().regex(endpointRe).nullable().optional(),
    keepalive: z.number().int().min(0).max(120).nullable().optional(),
    deviceId: z.string().uuid().nullable().optional(),
  })
  .strict();

export const PeerPatchInput = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/).optional(),
    keepalive: z.number().int().min(0).max(120).nullable().optional(),
    extraAllowedIps: z.array(CidrInput).max(32).optional(),
  })
  .strict();

export const RotateInput = z.object({ keyMode: z.enum(['peer_generated', 'server_generated']), publicKey: WgKeyStr.optional() }).strict();
export const ApplyInput = z.object({ rollbackSeconds: z.number().int().min(0).max(1800) }).strict();
export const DiagnoseInput = z.object({ sipTarget: z.object({ ip: z.string().regex(/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/), port: z.number().int().min(1).max(65535).optional() }).strict().optional() }).strict();
export const PeerArtifactInput = z.object({ kind: z.enum(['client_conf', 'client_snippet', 'linux_setup_sh', 'routeros_peer']) }).strict();
export const SipProbeInput = z.object({ handoffId: z.string().uuid(), ip: z.string().optional(), port: z.number().int().min(1).max(65535).optional() }).strict();

export interface VpnDiagnostic {
  at: string;
  handshakeAgeS: number | null;
  rxBytes: number;
  txBytes: number;
  endpoint: string | null;
  route: unknown;
  ping: unknown;
  sip: unknown | null;
  explanations: string[];
}

export function interfaceView(d: VpnInterfaceDoc, cidr: Ipv4Cidr | null) {
  return {
    kind: d._id,
    ifname: d.ifname,
    enabled: d.enabled,
    cidr,
    address: d.address,
    listenPort: d.listen_port,
    mtu: d.mtu,
    endpointHost: d.endpoint_host,
    publicKey: d.public_key,
    state: d.state,
    revision: d.revision,
    appliedRevision: d.applied_revision,
  };
}
export type VpnInterfaceView = ReturnType<typeof interfaceView>;

import type { Ipv4Cidr, WgInterfaceSpec, WgPeerSpec, WireguardSpec } from '../contracts';
import type { VpnInterfaceDoc, VpnPeerDoc } from './vpn-model';
import { IFNAME_OF } from './vpn-model';

export interface SpecInput {
  interfaces: VpnInterfaceDoc[];
  peers: VpnPeerDoc[];
  /** peer id -> PSK (plain), only used when `redact` is false. */
  psks: Map<string, string>;
  /** Signalling + media CIDRs of activated carrier handoffs (for the office router peer). */
  carrierCidrs: Ipv4Cidr[];
  redact: boolean;
}

/** Networks the server routes to a peer: its tunnel address plus the owner-entered extras (and carrier networks for the office router). */
export function peerAllowedIps(p: Pick<VpnPeerDoc, 'address' | 'kind' | 'extra_allowed_ips'>, carrierCidrs: Ipv4Cidr[]): Ipv4Cidr[] {
  const out = [`${p.address}/32`, ...p.extra_allowed_ips, ...(p.kind === 'office_router' ? carrierCidrs : [])];
  return [...new Set(out)];
}

/** Desired state: revoked and pending-revoke peers are not part of it. */
export function buildWireguardSpec(input: SpecInput): WireguardSpec | null {
  const interfaces: WgInterfaceSpec[] = [];
  for (const i of input.interfaces) {
    if (i.state === 'not_configured' || !i.address) continue;
    const peers: WgPeerSpec[] = input.peers
      .filter((p) => p.interface_id === i._id && (p.state === 'pending_apply' || p.state === 'active'))
      .sort((a, b) => a.address_num - b.address_num)
      .map((p) => ({
        publicKey: p.public_key,
        presharedKey: p.psk_secret_name ? (input.redact ? '<vault>' : (input.psks.get(p._id) ?? null)) : null,
        allowedIps: peerAllowedIps(p, input.carrierCidrs),
        endpoint: p.endpoint,
        keepalive: p.keepalive,
        comment: p._id,
      }));
    interfaces.push({
      name: IFNAME_OF[i._id],
      enabled: i.enabled,
      address: i.address,
      listenPort: i.listen_port,
      mtu: i.mtu,
      carrierPorts: i._id === 'office',
      adminOverTunnel: i._id === 'mgmt',
      peers: i.enabled ? peers : [],
    });
  }
  return interfaces.length ? { v: 1, interfaces } : null;
}

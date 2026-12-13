/**
 * Lock-out checks for staged network changes (pure). Two cases the plain "requester address" guards miss:
 *  - the owner arrives through a WireGuard tunnel: the address nginx sees is the tunnel address, the address that
 *    must stay reachable is the peer's outer (public) endpoint, and the peer itself must keep its tunnel route;
 *  - a peer's allowed network that equals a route that already exists outside WireGuard would replace that route.
 * The privileged helper repeats these checks against the live system (net_req_peer, net_apply_wireguard).
 */
import { containsIp, parseCidr, parseIpv4 } from './cidr';
import type { AddressClassification, WgStatus } from '../contracts';

export interface TunnelPeer {
  ifname: string;
  publicKey: string;
  /** The public IPv4 the tunnel arrives from (the peer's current endpoint), when known. */
  outerIp: string | null;
}

const ENDPOINT_V4 = /^((?:[0-9]{1,3}\.){3}[0-9]{1,3}):[0-9]{1,5}$/;

/** The WireGuard peer whose tunnel address is `reqIp` (the owner's session comes through that tunnel). */
export function requesterTunnelPeer(reqIp: string | null, status: WgStatus | null): TunnelPeer | null {
  if (!reqIp || !status) return null;
  for (const i of status.interfaces) {
    for (const p of i.peers) {
      if (!p.allowedIps.some((a) => a === reqIp || a === `${reqIp}/32`)) continue;
      const m = p.endpoint ? ENDPOINT_V4.exec(p.endpoint) : null;
      return { ifname: i.name, publicKey: p.publicKey, outerIp: m && parseIpv4(m[1]!) !== null ? m[1]! : null };
    }
  }
  return null;
}

export interface SpecPeerLike {
  publicKey: string;
  allowedIps: string[];
}
export interface SpecInterfaceLike {
  name: string;
  enabled: boolean;
  peers: SpecPeerLike[];
}

/** True when the new specification still routes `reqIp` to the same peer on an enabled interface. */
export function specKeepsRequesterPath(spec: { interfaces: SpecInterfaceLike[] } | null, peer: TunnelPeer, reqIp: string): boolean {
  if (!spec) return false;
  return spec.interfaces.some(
    (i) =>
      i.enabled &&
      i.peers.some(
        (p) =>
          p.publicKey === peer.publicKey &&
          p.allowedIps.some((a) => {
            const c = parseCidr(a, { strict: false });
            return c !== null && containsIp(c, reqIp);
          }),
      ),
  );
}

/** Allowed networks of the spec that contain `ip` (an address the owner depends on). */
export function allowedCovering(spec: { interfaces: SpecInterfaceLike[] } | null, ip: string): string[] {
  const out = new Set<string>();
  for (const i of spec?.interfaces ?? []) {
    if (!i.enabled) continue;
    for (const p of i.peers) {
      for (const a of p.allowedIps) {
        const c = parseCidr(a, { strict: false });
        if (c && containsIp(c, ip)) out.add(a);
      }
    }
  }
  return [...out];
}

function normalizeDst(dst: string): string | null {
  if (dst === 'default') return '0.0.0.0/0';
  const c = parseCidr(dst, { allowHost: true, strict: false });
  return c ? c.cidr : null;
}

/**
 * Allowed networks (of enabled interfaces) that are the destination of a route the host already has outside
 * wg-bz* interfaces: installing the WireGuard route (`ip route replace`) would take that route over.
 */
export function routeReplacements(
  spec: { interfaces: SpecInterfaceLike[] } | null,
  routes: AddressClassification['routes'] | undefined,
): { cidr: string; dev: string | null; gateway: string | null }[] {
  if (!spec || !routes) return [];
  const existing = new Map<string, { dev: string | null; gateway: string | null }>();
  for (const r of routes) {
    if (r.table !== 'main' || (r.dev ?? '').startsWith('wg-bz')) continue;
    const k = normalizeDst(r.dst);
    if (k && !existing.has(k)) existing.set(k, { dev: r.dev, gateway: r.gateway });
  }
  const out: { cidr: string; dev: string | null; gateway: string | null }[] = [];
  const seen = new Set<string>();
  for (const i of spec.interfaces) {
    if (!i.enabled) continue;
    for (const p of i.peers) {
      for (const a of p.allowedIps) {
        const k = normalizeDst(a);
        const hit = k ? existing.get(k) : undefined;
        if (k && hit && !seen.has(k)) {
          seen.add(k);
          out.push({ cidr: k, dev: hit.dev, gateway: hit.gateway });
        }
      }
    }
  }
  return out;
}

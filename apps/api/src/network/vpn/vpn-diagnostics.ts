import type { PingResult, RouteLookup } from '../contracts';
import type { SipProbeResult } from './sip-probe';

export interface DiagnosticFacts {
  kind: 'owner_device' | 'office_router' | 'other';
  interfaceState: string;
  handshakeAgeS: number | null;
  rxBytes: number;
  txBytes: number;
  endpoint: string | null;
  route: RouteLookup | null;
  ping: PingResult | null;
  sip: SipProbeResult | null;
  hasCarrierNetworks: boolean;
}

/** Plain-language findings from the measured facts (no guessing beyond what the numbers say). */
export function explain(f: DiagnosticFacts): string[] {
  const out: string[] = [];
  if (f.interfaceState !== 'active') out.push(`The interface is "${f.interfaceState}": apply the VPN first (VPN Manager > Apply). Until it is active the server does not listen.`);
  if (f.handshakeAgeS === null) {
    out.push(
      'No handshake has ever been received from this peer. Check, in this order: (1) the peer imported the file that belongs to this peer and its public key matches; (2) UDP to the server port is not blocked by a firewall or the provider (try from another network); (3) the endpoint address and port in the peer config are right; (4) a NAT router in front of the peer needs PersistentKeepalive = 25.',
    );
    if (f.txBytes > 0 && f.rxBytes === 0) out.push('The server sent packets but received none: the peer cannot be reached, or the keys do not match (a wrong key never answers).');
  } else if (f.handshakeAgeS > 180) {
    out.push(`The last handshake was ${f.handshakeAgeS} s ago (more than 3 minutes). The tunnel is idle or the peer went away. A peer behind NAT needs PersistentKeepalive; a laptop that sleeps will reconnect when it wakes.`);
  } else {
    out.push(`Handshake is fresh (${f.handshakeAgeS} s ago): keys and the UDP path work.`);
  }
  if (f.route) {
    if (!f.route.viaWireguard) out.push(`The server reaches ${f.route.ip} through ${f.route.dev ?? 'no interface'}, not through WireGuard. A route is missing: apply the VPN, or the peer allowed IPs do not include this address (missing return route).`);
    else out.push(`Route lookup: ${f.route.ip} goes via ${f.route.dev}.`);
  }
  if (f.ping) {
    if (f.ping.received === 0) out.push('Ping got no answer. If the handshake is fresh, the peer or its host firewall drops ICMP, the peer lacks a route back to the tunnel network, or the MTU is too large (try MTU 1280 on both ends).');
    else if (f.ping.received < f.ping.sent) out.push(`Ping lost ${f.ping.sent - f.ping.received} of ${f.ping.sent} packets: check MTU (try 1280) and the quality of the peer internet link.`);
    else out.push(`Ping ok (${f.ping.rttAvgMs ?? '?'} ms average).`);
  }
  if (f.kind === 'office_router') {
    if (!f.hasCarrierNetworks) out.push('No activated carrier handoff yet, so the router is only allowed its own tunnel address. Activate a handoff to route carrier networks through this peer.');
    if (f.sip) {
      if (f.sip.status !== null) out.push(`SIP OPTIONS was answered with ${f.sip.status} ${f.sip.reason ?? ''} in ${f.sip.rttMs} ms: signalling works over the tunnel.`.replace(/ +/g, ' '));
      else out.push(`SIP OPTIONS: no answer. ${f.sip.note} Also check: wrong VLAN on the switch port, overlapping address ranges, or the router firewall/NAT file not imported yet.`);
    }
  }
  return out;
}

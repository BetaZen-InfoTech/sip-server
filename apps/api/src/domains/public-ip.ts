import { networkInterfaces } from 'node:os';
import { BlockList, isIPv4 } from 'node:net';

/** Addresses that are never reachable from the internet (RFC 1918, CGNAT, loopback, link-local, ...). */
const NON_PUBLIC_V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  NON_PUBLIC_V4.addSubnet(net, bits, 'ipv4');
}

export function isPublicIpv4(ip: string): boolean {
  return isIPv4(ip) && !NON_PUBLIC_V4.check(ip, 'ipv4');
}

/**
 * Public IPv4 addresses configured on this host's interfaces.
 *
 * Never throws: listing interfaces needs a netlink socket, which a sandbox (systemd
 * RestrictAddressFamilies without AF_NETLINK, containers, seccomp) can refuse with EAFNOSUPPORT.
 * The caller then falls back to asking a public resolver for our address.
 */
export function interfacePublicIpv4(list: () => ReturnType<typeof networkInterfaces> = networkInterfaces): string[] {
  let ifaces: ReturnType<typeof networkInterfaces>;
  try {
    ifaces = list();
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const addrs of Object.values(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal && isPublicIpv4(a.address)) out.push(a.address);
    }
  }
  return [...new Set(out)];
}

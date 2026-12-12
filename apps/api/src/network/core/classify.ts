import { z } from 'zod';
import type { AddressClassification, Ipv4Cidr } from '../contracts';
import { containsIp, isPrivate, parseCidr, parseIpv4, specialRange } from './cidr';

/**
 * Turns the helper's discovery.json (raw `ip -j` / `ss` output) into the classified snapshot of the
 * panel. The file is untrusted input: it is size-capped by the helper and schema-checked here.
 */

const str = z.string().max(300);
const looseObj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();

export const DiscoveryFile = z.object({
  v: z.literal(1),
  at: z.string().max(40),
  hostname: z.string().max(100).optional().default(''),
  addr: z
    .array(
      looseObj({
        ifname: str,
        operstate: z.string().max(20).optional(),
        mtu: z.number().optional(),
        address: z.string().max(40).optional(),
        link_type: z.string().max(30).optional(),
        flags: z.array(z.string().max(30)).max(30).optional(),
        addr_info: z
          .array(looseObj({ family: z.string().max(10), local: z.string().max(60), prefixlen: z.number().int().min(0).max(128), scope: z.string().max(20).optional() }))
          .max(64)
          .optional(),
      }),
    )
    .max(300),
  link: z.array(looseObj({ ifname: str, link_type: z.string().max(30).optional(), operstate: z.string().max(20).optional(), mtu: z.number().optional(), address: z.string().max(40).optional() })).max(300).default([]),
  route: z
    .array(looseObj({ dst: str.optional(), gateway: str.optional(), dev: str.optional(), table: str.optional(), protocol: str.optional(), type: str.optional() }))
    .max(2000)
    .default([]),
  rule: z.array(looseObj({ priority: z.number().optional(), src: str.optional(), dst: str.optional(), iif: str.optional(), fwmark: str.optional(), table: str.optional(), srclen: z.number().optional(), dstlen: z.number().optional() })).max(200).default([]),
  socketsRaw: z.array(z.string().max(600)).max(500).default([]),
  resolvers: z.array(z.string().max(60)).max(8).default([]),
  wg: z.array(looseObj({ name: str, publicKey: z.string().nullable().optional(), listenPort: z.number().nullable().optional() })).max(16).default([]),
  ssh: z.object({ ports: z.array(z.number().int().min(1).max(65535)).max(8).default([]), clients: z.array(z.string().max(20)).max(32).default([]) }).default({ ports: [], clients: [] }),
  defaultRoute: z.array(looseObj({ dev: str.optional(), gateway: str.optional() })).max(10).default([]),
  cloudInit: z.object({ present: z.boolean(), netplanFiles: z.array(z.string().max(100)).max(20).default([]) }).default({ present: false, netplanFiles: [] }),
  ufwActive: z.boolean().optional().default(false),
});
export type DiscoveryFileT = z.infer<typeof DiscoveryFile>;

const NEVER_PUBLIC = new Set([27017, 6379, 8088, 5038, 3000, 3001, 9464]);

function addrKind(ip: string): AddressClassification['interfaceAddresses'][number]['kind'] {
  const p = parseCidr(`${ip}/32`);
  if (!p) return 'other';
  if (ip.startsWith('127.')) return 'loopback';
  if (ip.startsWith('169.254.')) return 'link_local';
  if (parseCidr('100.64.0.0/10')!.start <= p.start && p.start <= parseCidr('100.64.0.0/10')!.end) return 'cgnat';
  if (isPrivate(p)) return 'private';
  if (specialRange(p)) return 'other';
  return 'public';
}

function ifKind(name: string, linkType: string | undefined): AddressClassification['interfaces'][number]['kind'] {
  if (name === 'lo' || linkType === 'loopback') return 'loopback';
  if (/^wg/.test(name)) return 'wireguard';
  if (/^docker\d*$|^br-[0-9a-f]{6,}$|^veth/.test(name)) return 'docker';
  if (/^(br|virbr|cni|cbr)/.test(name)) return 'bridge';
  if (/\.[0-9]{1,4}$/.test(name)) return 'vlan';
  if (linkType === 'ether') return 'physical';
  return 'other';
}

function parseSocket(line: string): AddressClassification['sockets'][number] | null {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 5) return null;
  const proto = parts[0]!.startsWith('tcp') ? 'tcp' : parts[0]!.startsWith('udp') ? 'udp' : null;
  if (!proto) return null;
  const local = parts[4]!;
  const i = local.lastIndexOf(':');
  if (i < 0) return null;
  const port = Number(local.slice(i + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let address = local.slice(0, i).replace(/^\[|\]$/g, '');
  address = address.replace(/%.*$/, '');
  const process = /\(\("([^"]{1,60})"/.exec(line)?.[1] ?? null;
  const exposure = address === '127.0.0.1' || address.startsWith('127.') || address === '::1' ? 'loopback' : address === '0.0.0.0' || address === '*' || address === '::' || address === '' ? 'all' : 'specific';
  return { proto, address: address || '*', port, process, exposure };
}

export interface ClassifyResult {
  base: AddressClassification;
  /** Networks to record as observed facts. */
  observed: { cidr: Ipv4Cidr; label: string }[];
}

export function classifyDiscovery(raw: DiscoveryFileT): ClassifyResult {
  const warnings: string[] = [];
  const def = raw.defaultRoute[0];
  const defaultRoute = def?.dev ? { dev: def.dev, gateway: def.gateway && parseIpv4(def.gateway) !== null ? def.gateway : null } : null;
  const linkTypes = new Map(raw.link.map((l) => [l.ifname, l.link_type]));
  const clients = raw.ssh.clients.filter((c) => parseIpv4(c) !== null);

  const interfaceAddresses: AddressClassification['interfaceAddresses'] = [];
  const observed: ClassifyResult['observed'] = [];
  const dockerNetworks: string[] = [];
  const vpnAddresses: AddressClassification['vpnAddresses'] = [];
  const ipv6Global: string[] = [];
  for (const i of raw.addr) {
    const kind = ifKind(i.ifname, linkTypes.get(i.ifname) ?? i.link_type);
    for (const a of i.addr_info ?? []) {
      if (a.family === 'inet6') {
        if (a.scope === 'global') ipv6Global.push(a.local);
        continue;
      }
      if (a.family !== 'inet' || parseIpv4(a.local) === null || a.prefixlen > 32) continue;
      const k = addrKind(a.local);
      interfaceAddresses.push({ ifname: i.ifname, address: a.local, prefix: a.prefixlen, scope: a.scope ?? 'global', kind: k });
      const net = parseCidr(`${a.local}/${a.prefixlen}`, { strict: false });
      if (!net) continue;
      if (/^wg-bz/.test(i.ifname)) vpnAddresses.push({ ifname: i.ifname, address: a.local, prefix: a.prefixlen });
      else if (k !== 'loopback' && k !== 'link_local') {
        observed.push({ cidr: net.cidr, label: `${kind === 'docker' ? 'Docker ' : kind === 'wireguard' ? 'WireGuard ' : ''}${i.ifname}` });
        if (kind === 'docker') dockerNetworks.push(net.cidr);
      }
    }
  }

  const interfaces: AddressClassification['interfaces'] = raw.addr.map((i) => {
    const kind = ifKind(i.ifname, linkTypes.get(i.ifname) ?? i.link_type);
    const subnets = (i.addr_info ?? []).filter((a) => a.family === 'inet' && parseIpv4(a.local) !== null).map((a) => parseCidr(`${a.local}/${a.prefixlen}`, { strict: false })).filter((p): p is NonNullable<typeof p> => p !== null);
    const carriesSsh = clients.some((c) => subnets.some((s) => containsIp(s, c))) || (clients.length > 0 && !!defaultRoute && defaultRoute.dev === i.ifname && !raw.addr.some((o) => o.ifname !== i.ifname && (o.addr_info ?? []).some((a) => a.family === 'inet' && parseIpv4(a.local) !== null && clients.some((c) => containsIp(parseCidr(`${a.local}/${a.prefixlen}`, { strict: false })!, c)))));
    return { ifname: i.ifname, state: i.operstate ?? 'UNKNOWN', mtu: typeof i.mtu === 'number' ? i.mtu : null, mac: i.address ?? null, kind, isDefaultRoute: defaultRoute?.dev === i.ifname, carriesSsh };
  });

  const routes = raw.route.slice(0, 500).map((r) => ({ dst: r.dst ?? 'default', dev: r.dev ?? null, gateway: r.gateway && parseIpv4(r.gateway) !== null ? r.gateway : null, table: r.table ?? 'main', protocol: r.protocol ?? null }));
  const rules = raw.rule.slice(0, 100).map((r) => ({
    priority: r.priority ?? 0,
    selector: [r.src ? `from ${r.src}${r.srclen !== undefined && r.srclen !== 32 ? `/${r.srclen}` : ''}` : 'from all', r.dst ? `to ${r.dst}${r.dstlen !== undefined && r.dstlen !== 32 ? `/${r.dstlen}` : ''}` : '', r.iif ? `iif ${r.iif}` : '', r.fwmark ? `fwmark ${r.fwmark}` : ''].filter(Boolean).join(' '),
    table: r.table ?? 'main',
  }));
  const sockets = raw.socketsRaw.map(parseSocket).filter((s): s is NonNullable<typeof s> => s !== null);

  const defIf = interfaceAddresses.filter((a) => a.ifname === defaultRoute?.dev && a.kind !== 'loopback');
  const sipAddr = defIf.find((a) => a.kind === 'public') ?? defIf[0] ?? null;
  const pubOnDefault = defIf.find((a) => a.kind === 'public') ?? interfaceAddresses.find((a) => a.kind === 'public' && !/^wg-bz/.test(a.ifname)) ?? null;

  for (const s of sockets) {
    if (NEVER_PUBLIC.has(s.port) && s.exposure !== 'loopback') warnings.push(`Port ${s.port}/${s.proto} (${s.process ?? 'unknown process'}) listens on ${s.address}: it must stay on loopback. Check the Firewall page and the service configuration.`);
  }
  if (defaultRoute && /^wg-bz/.test(defaultRoute.dev)) warnings.push(`The default route goes through ${defaultRoute.dev}. This product never routes the server's internet traffic or SSH through WireGuard: stop the VPN interface before anything else.`);
  if (raw.ssh.clients.length === 0) warnings.push('No established SSH session was seen. The lock-out guards cannot compare allowed networks with your own SSH address; run discovery from a session that also has SSH open.');
  if (ipv6Global.length) warnings.push(`This server has a global IPv6 address (${ipv6Global[0]}). The owner firewall rules and the admin access allow-list of this release are IPv4-only: an IPv4 allow-list blocks IPv6 clients but does not protect IPv6 services.`);
  if (raw.cloudInit.present) warnings.push('cloud-init is present: the provider network configuration (netplan/cloud-init) is left untouched by this product. Secondary addresses are generated as a file with netplan try instructions.');
  if (!defaultRoute) warnings.push('No default route was found.');

  const base: AddressClassification = {
    interfaces,
    interfaceAddresses,
    ipv6Global,
    providerPublicIp: { value: pubOnDefault?.address ?? null, source: pubOnDefault ? 'interface' : 'none' },
    natEgressIp: { value: null, checkedAt: null, matchesInterface: null, error: null },
    advertisedSip: sipAddr
      ? { value: sipAddr.address, source: 'interface_route', note: 'Asterisk binds all addresses and the kernel picks the source address of the default-route interface; carrier-facing addresses are listed per handoff.' }
      : { value: null, source: 'none', note: 'No address on the default-route interface.' },
    advertisedMedia: sipAddr
      ? { value: sipAddr.address, source: 'interface_route', note: 'RTP uses the same address unless RTC_PUBLIC_IPV4 is configured for WebRTC.' }
      : { value: null, source: 'none', note: 'No address on the default-route interface.' },
    vpnAddresses,
    carriers: [],
    operatorNetworks: [],
    defaultRoute,
    routes,
    rules,
    sockets,
    resolvers: raw.resolvers.filter((r) => parseIpv4(r) !== null),
    ssh: { ports: raw.ssh.ports, clients },
    cloudInit: raw.cloudInit,
    dockerNetworks,
    warnings,
  };
  return { base, observed };
}

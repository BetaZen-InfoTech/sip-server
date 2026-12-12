/**
 * IPv4 and CIDR arithmetic (pure, uint32 with `>>> 0`; prefix 0 is handled without `1 << 32`).
 * IPv4 only in this phase (ADR-68).
 */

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

const OCTET = /^(0|[1-9][0-9]{0,2})$/;

/** Strict dotted quad: four decimal octets 0-255, no leading zeros, no spaces. */
export function parseIpv4(ip: string): number | null {
  if (typeof ip !== 'string') return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!OCTET.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

export function formatIpv4(n: number): string {
  const v = n >>> 0;
  return `${(v >>> 24) & 255}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}`;
}

function maskOf(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

export function parseCidr(input: string, opts: { strict?: boolean; allowHost?: boolean } = {}): ParsedCidr | null {
  const strict = opts.strict ?? true;
  if (typeof input !== 'string') return null;
  const parts = input.split('/');
  if (parts.length > 2) return null;
  const ip = parseIpv4(parts[0]!);
  if (ip === null) return null;
  let prefix: number;
  if (parts.length === 1) {
    if (!opts.allowHost) return null;
    prefix = 32;
  } else {
    if (!/^(0|[1-9][0-9]?)$/.test(parts[1]!)) return null;
    prefix = Number(parts[1]);
    if (prefix > 32) return null;
  }
  const mask = maskOf(prefix);
  const start = (ip & mask) >>> 0;
  if (strict && start !== ip) return null;
  const end = (start | (~mask >>> 0)) >>> 0;
  const size = end - start + 1;
  let firstHost: string | null;
  let lastHost: string | null;
  let usable: number;
  if (prefix === 32) {
    firstHost = lastHost = formatIpv4(start);
    usable = 1;
  } else if (prefix === 31) {
    firstHost = formatIpv4(start);
    lastHost = formatIpv4(end);
    usable = 2;
  } else {
    firstHost = formatIpv4(start + 1);
    lastHost = formatIpv4(end - 1);
    usable = size - 2;
  }
  return { cidr: `${formatIpv4(start)}/${prefix}`, start, end, prefix, network: formatIpv4(start), broadcast: formatIpv4(end), mask: formatIpv4(mask), firstHost, lastHost, usable };
}

export function relation(a: ParsedCidr, b: ParsedCidr): 'equal' | 'contains' | 'inside' | 'overlaps' | 'disjoint' {
  if (a.end < b.start || b.end < a.start) return 'disjoint';
  if (a.start === b.start && a.end === b.end) return 'equal';
  if (a.start <= b.start && a.end >= b.end) return 'contains';
  if (b.start <= a.start && b.end >= a.end) return 'inside';
  return 'overlaps';
}

export function overlaps(a: ParsedCidr, b: ParsedCidr): boolean {
  return a.start <= b.end && b.start <= a.end;
}

export function containsIp(c: ParsedCidr, ip: string): boolean {
  const n = parseIpv4(ip);
  return n !== null && n >= c.start && n <= c.end;
}

/** 1 = first usable host (/31 and /32 handled); null when out of range. */
export function hostAt(c: ParsedCidr, index: number): string | null {
  if (!Number.isInteger(index) || index < 1) return null;
  if (c.prefix >= 31) {
    const n = c.start + index - 1;
    return n <= c.end ? formatIpv4(n) : null;
  }
  const n = c.start + index;
  return n < c.end ? formatIpv4(n) : null;
}

/** Lowest aligned free block of the given prefix inside the pool. */
export function nextFreeSubnet(pool: ParsedCidr, prefix: number, taken: ParsedCidr[]): ParsedCidr | null {
  if (!Number.isInteger(prefix) || prefix < pool.prefix || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const sorted = [...taken].filter((t) => overlaps(t, pool)).sort((a, b) => a.start - b.start);
  let cand = pool.start;
  for (const t of sorted) {
    if (cand + size - 1 < t.start) break;
    if (t.end >= cand) {
      // Jump to the next aligned block after this range.
      cand = Math.ceil((t.end + 1) / size) * size;
    }
  }
  if (cand + size - 1 > pool.end) return null;
  return parseCidr(`${formatIpv4(cand)}/${prefix}`);
}

/** Lowest free host address of the subnet; the first `skip` hosts (default 1: the server) are reserved. */
export function nextFreeHost(c: ParsedCidr, taken: string[], skip = 1): string | null {
  const used = new Set(taken.map((t) => parseIpv4(t)).filter((n): n is number => n !== null));
  const first = c.prefix >= 31 ? c.start : c.start + 1;
  const last = c.prefix >= 31 ? c.end : c.end - 1;
  for (let n = first + skip; n <= last; n++) {
    if (!used.has(n)) return formatIpv4(n);
    if (n - first > 70_000) break;
  }
  return null;
}

const SPECIAL: { cidr: string; name: string }[] = [
  { cidr: '0.0.0.0/8', name: 'this network' },
  { cidr: '127.0.0.0/8', name: 'loopback' },
  { cidr: '169.254.0.0/16', name: 'link-local' },
  { cidr: '224.0.0.0/4', name: 'multicast' },
  { cidr: '240.0.0.0/4', name: 'reserved' },
];

/** Name of the special-purpose range the block touches, or null when it is ordinary unicast space. */
export function specialRange(c: ParsedCidr): string | null {
  if (c.prefix === 0) return 'reserved';
  for (const s of SPECIAL) {
    const p = parseCidr(s.cidr)!;
    if (overlaps(c, p)) return s.name;
  }
  return null;
}

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'].map((c) => parseCidr(c)!);
/** RFC 1918 or 100.64/10 (CGNAT), entirely inside. */
export function isPrivate(c: ParsedCidr): boolean {
  return PRIVATE.some((p) => c.start >= p.start && c.end <= p.end);
}

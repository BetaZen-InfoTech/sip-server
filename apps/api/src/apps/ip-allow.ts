import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

/**
 * Per-application IP allow-list (design D13). A list is IPv4/IPv6 CIDRs; an empty list means "no restriction".
 * Entries are normalised (host bits cleared, IPv6 compressed and lower-cased) so the stored form is canonical.
 */

export const MAX_ALLOWED_CIDRS = 50;

export class CidrError extends Error {}

const V4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** `::ffff:1.2.3.4` is an IPv4 client seen through a dual-stack socket. */
export function normalizeIp(ip: string): string {
  const m = V4_MAPPED.exec(ip.trim());
  return m && isIP(m[1]!) === 4 ? m[1]! : ip.trim();
}

function v6ToBigInt(addr: string): bigint {
  let a = addr.toLowerCase();
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (tail) {
    const p = tail[1]!.split('.').map(Number);
    a = a.slice(0, a.length - tail[1]!.length) + ((p[0]! << 8) | p[1]!).toString(16) + ':' + ((p[2]! << 8) | p[3]!).toString(16);
  }
  const [head, rest] = a.split('::');
  const h = head ? head.split(':') : [];
  const r = rest === undefined ? [] : rest ? rest.split(':') : [];
  const fill = a.includes('::') ? 8 - h.length - r.length : 0;
  const groups = [...h, ...Array<string>(Math.max(fill, 0)).fill('0'), ...r];
  let v = 0n;
  for (const g of groups) v = (v << 16n) | BigInt(parseInt(g || '0', 16));
  return v;
}

function bigIntToV6(v: bigint): string {
  const g: number[] = [];
  for (let i = 7; i >= 0; i--) g.push(Number((v >> BigInt(i * 16)) & 0xffffn));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (bestLen < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`;
}

/** One entry: "203.0.113.0/24", "2001:db8::/32" or a bare address (host route). Throws CidrError. */
export function normalizeCidr(raw: string): string {
  const s = String(raw).trim();
  if (!s || s.length > 80) throw new CidrError(`"${s.slice(0, 40)}" is not a valid IP address or CIDR`);
  const slash = s.indexOf('/');
  const addr = slash < 0 ? s : s.slice(0, slash);
  const fam = isIP(addr);
  if (fam === 0 || addr.includes('%')) throw new CidrError(`"${s}" is not a valid IP address or CIDR`);
  const max = fam === 4 ? 32 : 128;
  let len = max;
  if (slash >= 0) {
    const p = s.slice(slash + 1);
    if (!/^\d{1,3}$/.test(p)) throw new CidrError(`"${s}" has an invalid prefix length`);
    len = Number(p);
    if (len > max) throw new CidrError(`"${s}": the prefix length must be at most ${max}`);
    if (len === 0) throw new CidrError(`"${s}": a /0 network allows every address; leave the list empty for no restriction`);
  }
  if (fam === 4) {
    const parts = addr.split('.').map(Number);
    if (parts.some((n) => n > 255)) throw new CidrError(`"${s}" is not a valid IP address or CIDR`);
    const n = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
    const mask = len === 32 ? 0xffffffff : (~((1 << (32 - len)) - 1)) >>> 0;
    const net = (n & mask) >>> 0;
    return `${net >>> 24}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${len}`;
  }
  const v = v6ToBigInt(addr);
  const shift = BigInt(128 - len);
  const net = (v >> shift) << shift;
  return `${bigIntToV6(net)}/${len}`;
}

/** Normalises and de-duplicates a list; throws CidrError for the first bad entry or when there are more than 50. */
export function normalizeCidrList(list: readonly string[]): string[] {
  if (list.length > MAX_ALLOWED_CIDRS) throw new CidrError(`at most ${MAX_ALLOWED_CIDRS} networks`);
  return [...new Set(list.map(normalizeCidr))];
}

const compiled = new Map<string, BlockList>();

function blockListOf(cidrs: readonly string[]): BlockList {
  const key = cidrs.join(',');
  let bl = compiled.get(key);
  if (!bl) {
    bl = new BlockList();
    for (const c of cidrs) {
      const [a, l] = c.split('/') as [string, string];
      bl.addSubnet(a, Number(l), isIP(a) === 4 ? 'ipv4' : 'ipv6');
    }
    if (compiled.size >= 200) compiled.delete(compiled.keys().next().value as string);
    compiled.set(key, bl);
  }
  return bl;
}

/** Empty list = allowed. An unknown client address (null) is refused when a list exists (fail closed). */
export function ipAllowed(cidrs: readonly string[] | undefined | null, ip: string | null | undefined): boolean {
  if (!cidrs || cidrs.length === 0) return true;
  if (!ip) return false;
  const a = normalizeIp(ip);
  const fam = isIP(a);
  if (fam === 0) return false;
  try {
    return blockListOf(cidrs).check(a, fam === 4 ? 'ipv4' : 'ipv6');
  } catch {
    return false;
  }
}

function isLoopback(ip: string): boolean {
  const a = normalizeIp(ip);
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

/**
 * Client address of a raw Node request (WebSocket upgrade), with the same trust rule as Express `trust proxy: loopback`
 * on the public app: walking from the socket peer, a hop is skipped only while it is a loopback address, so a forwarded
 * header from an untrusted peer is ignored.
 */
export function clientIpOfRaw(req: IncomingMessage): string | null {
  const hops: string[] = [];
  if (req.socket?.remoteAddress) hops.push(req.socket.remoteAddress);
  const xff = String(req.headers['x-forwarded-for'] ?? '');
  const forwarded = xff
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  hops.push(...forwarded);
  for (let i = 0; i < hops.length; i++) {
    const h = hops[i]!;
    if (i === hops.length - 1 || !isLoopback(h)) return isIP(normalizeIp(h)) ? normalizeIp(h) : null;
  }
  return null;
}

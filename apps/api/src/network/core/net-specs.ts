import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NetChangeKind } from '../contracts';
import { overlaps, parseCidr, parseIpv4 } from './cidr';

/**
 * Typed specs the API sends to the privileged helper (zod twins of contracts.ts). The helper
 * re-validates the same shapes with jq and regexes; the agent checks the sha256 of the canonical JSON.
 */

export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;
export const FQDN_LABEL_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Ports a WireGuard listener may never use (this server's own services and ranges). */
export const WG_RESERVED_PORTS = [3000, 3001, 3478, 5038, 5060, 5061, 5349, 6379, 8088, 9464, 27017];
export function wgPortAllowed(port: number): boolean {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
  if (WG_RESERVED_PORTS.includes(port)) return false;
  if (port >= 5071 && port <= 5079) return false;
  if (port >= 10000 && port <= 20000) return false;
  return true;
}

const strictCidr = z.string().refine((v) => parseCidr(v) !== null, 'must be an IPv4 network in CIDR form with host bits zero');
const wgKey = z.string().regex(WG_KEY_RE, 'invalid WireGuard key');
const ipv4 = z.string().refine((v) => parseIpv4(v) !== null, 'invalid IPv4 address');

/** `ip:port` or `fqdn:port`. */
export function validEndpoint(v: string): boolean {
  const m = /^(.+):([0-9]{1,5})$/.exec(v);
  if (!m) return false;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return false;
  return parseIpv4(m[1]!) !== null || FQDN_LABEL_RE.test(m[1]!);
}

const allowedIp = strictCidr.refine((v) => {
  const p = parseCidr(v)!;
  return p.prefix >= 8;
}, 'allowed IPs must have a prefix of at least /8 (no default route through the tunnel)');

export const WgPeerSpecSchema = z
  .object({
    publicKey: wgKey,
    presharedKey: wgKey.nullable(),
    allowedIps: z.array(allowedIp).min(1).max(40),
    endpoint: z.string().refine(validEndpoint, 'endpoint must be ip:port or hostname:port').nullable(),
    keepalive: z.number().int().min(0).max(120).nullable(),
    comment: z.string().regex(UUID_RE),
  })
  .strict();

export const WgInterfaceSpecSchema = z
  .object({
    name: z.enum(['wg-bzmgmt', 'wg-bzoffice']),
    enabled: z.boolean(),
    address: z.string().refine((v) => {
      const p = parseCidr(v, { strict: false });
      return p !== null && p.prefix >= 8 && p.prefix <= 30 && parseIpv4(v.split('/')[0]!) !== p.start && parseIpv4(v.split('/')[0]!) !== p.end;
    }, 'server address must be a host address with a prefix between /8 and /30'),
    listenPort: z.number().int().refine(wgPortAllowed, 'listen port is reserved or outside 1024-65535'),
    mtu: z.number().int().min(1280).max(1500).nullable(),
    carrierPorts: z.boolean(),
    adminOverTunnel: z.boolean(),
    peers: z.array(WgPeerSpecSchema).max(250),
  })
  .strict();

export const WireguardSpecSchema = z
  .object({ v: z.literal(1), interfaces: z.array(WgInterfaceSpecSchema).min(1).max(2) })
  .strict()
  .superRefine((spec, ctx) => {
    const names = new Set<string>();
    const ports = new Set<number>();
    spec.interfaces.forEach((i, idx) => {
      if (names.has(i.name)) ctx.addIssue({ code: 'custom', path: ['interfaces', idx, 'name'], message: 'duplicate interface' });
      names.add(i.name);
      if (ports.has(i.listenPort)) ctx.addIssue({ code: 'custom', path: ['interfaces', idx, 'listenPort'], message: 'duplicate listen port' });
      ports.add(i.listenPort);
      if (i.carrierPorts && i.name !== 'wg-bzoffice') ctx.addIssue({ code: 'custom', path: ['interfaces', idx, 'carrierPorts'], message: 'carrier ports belong to wg-bzoffice only' });
      if (i.adminOverTunnel && i.name !== 'wg-bzmgmt') ctx.addIssue({ code: 'custom', path: ['interfaces', idx, 'adminOverTunnel'], message: 'admin over tunnel belongs to wg-bzmgmt only' });
      const keys = new Set<string>();
      for (const p of i.peers) {
        if (keys.has(p.publicKey)) ctx.addIssue({ code: 'custom', path: ['interfaces', idx, 'peers'], message: 'duplicate peer public key' });
        keys.add(p.publicKey);
      }
    });
  });

const portSpec = z.string().refine((v) => {
  const m = /^([0-9]{1,5})(?::([0-9]{1,5}))?$/.exec(v);
  if (!m) return false;
  const lo = Number(m[1]);
  const hi = m[2] === undefined ? lo : Number(m[2]);
  return lo >= 1 && hi <= 65535 && lo <= hi;
}, 'port must be N or LOW:HIGH within 1-65535');

export const FirewallRuleSpecSchema = z
  .object({
    key: z.string().min(3).max(120),
    action: z.enum(['allow', 'deny']),
    proto: z.enum(['tcp', 'udp', 'any']),
    port: portSpec.nullable(),
    from: z.union([z.literal('any'), strictCidr]),
    iface: z.enum(['wg-bzmgmt', 'wg-bzoffice']).nullable(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.action === 'deny' && r.from === 'any') ctx.addIssue({ code: 'custom', path: ['from'], message: 'a deny rule needs a specific source network' });
    if (r.port !== null && r.proto === 'any') ctx.addIssue({ code: 'custom', path: ['proto'], message: 'a port needs tcp or udp' });
  });

export const FirewallSpecSchema = z
  .object({ v: z.literal(1), rules: z.array(FirewallRuleSpecSchema).max(64) })
  .strict()
  .superRefine((s, ctx) => {
    const keys = new Set<string>();
    s.rules.forEach((r, i) => {
      if (keys.has(r.key)) ctx.addIssue({ code: 'custom', path: ['rules', i, 'key'], message: 'duplicate rule' });
      keys.add(r.key);
    });
  });

export const AdminAccessSpecSchema = z
  .object({ v: z.literal(1), mode: z.enum(['open', 'restricted']), allow: z.array(strictCidr).max(32) })
  .strict()
  .superRefine((s, ctx) => {
    if (s.mode === 'restricted' && s.allow.length === 0) ctx.addIssue({ code: 'custom', path: ['allow'], message: 'restricted mode needs at least one allowed network' });
    const parsed = s.allow.map((c) => parseCidr(c)!);
    parsed.forEach((p, i) => {
      for (let j = i + 1; j < parsed.length; j++) if (overlaps(p, parsed[j]!)) ctx.addIssue({ code: 'custom', path: ['allow', j], message: `${s.allow[j]} overlaps ${s.allow[i]}` });
    });
  });

export const SPEC_SCHEMAS: Record<NetChangeKind, z.ZodType> = {
  firewall: FirewallSpecSchema,
  wireguard: WireguardSpecSchema,
  admin_access: AdminAccessSpecSchema,
};

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortDeep(x);
    }
    return out;
  }
  return v;
}

/** JSON with keys sorted recursively and no whitespace. */
export function canonicalSpec(spec: unknown): string {
  return JSON.stringify(sortDeep(spec));
}

export function specDigest(spec: unknown): string {
  return createHash('sha256').update(canonicalSpec(spec), 'utf8').digest('hex');
}

/** Redacted copy of a spec for the database and audit log (pre-shared keys never leave the vault path). */
export function redactSpec(spec: unknown): unknown {
  return JSON.parse(JSON.stringify(spec, (k, v) => (k === 'presharedKey' && typeof v === 'string' ? '<vault>' : v)));
}

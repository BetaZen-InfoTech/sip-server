import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { z } from 'zod';

/**
 * The complete list of privileged operations (ADR-12). The web application can only ask the
 * agent for one of these, with parameters that pass these schemas; the agent re-validates, maps
 * the request to fixed helper arguments (never a shell string) and runs the root helper through
 * sudo. The helper validates its arguments a third time. Nothing else can be executed as root.
 */

export const FQDN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const fqdn = z.string().regex(FQDN_RE, 'must be a lower-case DNS name');

export const OP_SCHEMAS = {
  /** Let's Encrypt certificate (HTTP-01, webroot) for the admin + API hostnames, then nginx sites for them. */
  'domains.activate': z
    .object({
      adminHost: fqdn,
      apiHost: fqdn.nullable(),
      staging: z.boolean(),
      email: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[a-z]{2,63}$/i).nullable(),
    })
    .strict(),
  /** Removes the hostname sites (the panel stays reachable on the server IP). */
  'domains.deactivate': z.object({}).strict(),
  /** Certificate inventory (names, issuer, expiry); read-only. */
  'tls.status': z.object({}).strict(),
  /**
   * Installs a generated Asterisk configuration revision (PJSIP + dialplan), reloads, verifies
   * every expected object is loaded and restores the previous files if not; then makes the
   * firewall admit SIP/RTP from exactly these networks (carrier peers, owner test networks).
   * The files travel as the job payload (never stored in the job record); params carry their hashes.
   */
  'asterisk.apply': z
    .object({
      revision: z.number().int().min(1),
      sha256: z.object({ pjsip: z.string().regex(/^[0-9a-f]{64}$/), dialplan: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
      firewallCidrs: z.array(z.string().refine(isCidr, 'IPv4 address or CIDR')).max(64),
    })
    .strict(),
  /** Endpoints, contacts, registrations and channel count as Asterisk sees them; read-only. */
  'asterisk.status': z.object({}).strict(),
  /**
   * Writes the coturn configuration and its nftables egress rules, starts or stops coturn and syncs the TURN firewall
   * rules (WebRTC media relay). The secret and the public address are read by the helper from runtime.env, never sent.
   */
  'rtc.apply': z
    .object({ enabled: z.boolean(), relayMin: z.number().int(), relayMax: z.number().int() })
    .strict()
    .superRefine((v, ctx) => {
      if (!validTurnRange(v.relayMin, v.relayMax)) ctx.addIssue({ code: 'custom', path: ['relayMin'], message: 'relay ports: 1024-65535, 100-16384 ports, not overlapping the RTP range 10000-20000 or a service port of this server' });
    }),
  /** coturn state, listeners, relay range, TLS and egress rules; read-only. */
  'rtc.status': z.object({}).strict(),
} as const;

/** Ports of this server's own services the TURN relay range must never cover (mirrors bz-helper valid_turn_range). */
const TURN_RESERVED_PORTS = [3478, 5349, 5060, 8088, 3000, 3001, 27017, 6379];
export function validTurnRange(min: number, max: number): boolean {
  if (!Number.isInteger(min) || !Number.isInteger(max)) return false;
  if (min < 1024 || max > 65535 || max - min < 99 || max - min > 16383) return false;
  if (min <= 20000 && max >= 10000) return false;
  return !TURN_RESERVED_PORTS.some((p) => p >= min && p <= max);
}

/** Data an operation needs that must not be stored with the job (generated files). */
export const PAYLOAD_SCHEMAS: Partial<Record<keyof typeof OP_SCHEMAS, z.ZodType>> = {
  'asterisk.apply': z.object({ pjsip: z.string().max(2_000_000), dialplan: z.string().max(2_000_000) }).strict(),
};

export function isCidr(v: string): boolean {
  const [ip, bits, extra] = v.split('/');
  if (extra !== undefined || !ip || !isIPv4(ip)) return false;
  return bits === undefined || (/^([89]|[12][0-9]|3[0-2])$/.test(bits));
}

export type OpName = keyof typeof OP_SCHEMAS;
export type OpParams<N extends OpName> = z.infer<(typeof OP_SCHEMAS)[N]>;
export const OP_NAMES = Object.keys(OP_SCHEMAS) as OpName[];

export function isOpName(op: string): op is OpName {
  return Object.prototype.hasOwnProperty.call(OP_SCHEMAS, op);
}

/** One helper invocation: fixed argv, optionally with data on stdin. */
export interface HelperStep {
  argv: string[];
  stdin?: string;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Helper invocations for an operation, run in order. Throws on any invalid parameter or payload. */
export function helperSteps(op: OpName, raw: unknown, payload?: unknown): HelperStep[] {
  switch (op) {
    case 'domains.activate': {
      const p = OP_SCHEMAS['domains.activate'].parse(raw);
      const names = [p.adminHost, ...(p.apiHost && p.apiHost !== p.adminHost ? [p.apiHost] : [])];
      const mode = p.staging ? 'staging' : 'production';
      return [{ argv: ['tls-issue', mode, p.email ?? '-', ...names] }, { argv: ['web-apply', mode, p.adminHost, p.apiHost ?? '-'] }];
    }
    case 'domains.deactivate':
      OP_SCHEMAS['domains.deactivate'].parse(raw);
      return [{ argv: ['web-reset'] }];
    case 'tls.status':
      OP_SCHEMAS['tls.status'].parse(raw);
      return [{ argv: ['tls-status'] }];
    case 'asterisk.apply': {
      const p = OP_SCHEMAS['asterisk.apply'].parse(raw);
      const files = PAYLOAD_SCHEMAS['asterisk.apply']!.parse(payload) as { pjsip: string; dialplan: string };
      // The payload must be exactly what the owner reviewed and the job records.
      if (sha256(files.pjsip) !== p.sha256.pjsip || sha256(files.dialplan) !== p.sha256.dialplan) throw new Error('payload does not match its hashes');
      const bytes = (s: string) => String(Buffer.byteLength(s, 'utf8'));
      // The firewall goes first: the job stops at the first failing step, so a firewall failure
      // leaves Asterisk untouched and the recorded revision truthful (no half-applied revision).
      return [
        { argv: ['firewall-sip', ...(p.firewallCidrs.length ? [...new Set(p.firewallCidrs)] : ['-'])] },
        {
          argv: ['asterisk-apply', String(p.revision), bytes(files.pjsip), p.sha256.pjsip, bytes(files.dialplan), p.sha256.dialplan],
          stdin: files.pjsip + files.dialplan,
        },
      ];
    }
    case 'asterisk.status':
      OP_SCHEMAS['asterisk.status'].parse(raw);
      return [{ argv: ['asterisk-status'] }];
    case 'rtc.apply': {
      const p = OP_SCHEMAS['rtc.apply'].parse(raw);
      return [{ argv: ['turn-apply', p.enabled ? 'enabled' : 'disabled', String(p.relayMin), String(p.relayMax)] }];
    }
    case 'rtc.status':
      OP_SCHEMAS['rtc.status'].parse(raw);
      return [{ argv: ['turn-status'] }];
  }
}

/** Wire protocol: one request line per connection, then event lines until `done`. */
export const AgentRequest = z
  .object({
    v: z.literal(1),
    id: z.string().regex(/^[0-9a-f-]{36}$/),
    op: z.string().max(64),
    params: z.unknown(),
    payload: z.unknown().optional(),
  })
  .strict();
export type AgentRequest = z.infer<typeof AgentRequest>;

export type AgentEvent =
  | { type: 'accepted'; steps: number }
  | { type: 'rejected'; error: string }
  | { type: 'step'; index: number; name: string }
  | { type: 'output'; stream: 'stdout' | 'stderr'; line: string }
  | { type: 'done'; ok: boolean; exitCode: number | null; error?: string };

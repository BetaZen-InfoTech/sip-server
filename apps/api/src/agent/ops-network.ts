import { z } from 'zod';
import { parseIpv4 } from '../network/core/cidr';
import { SPEC_SCHEMAS, canonicalSpec, specDigest } from '../network/core/net-specs';
import type { HelperStep } from './ops';

/**
 * Phase 5 privileged operations (ADR-67): discovery, route/ping probes, firewall inspection,
 * WireGuard status and the staged network change with its helper-side timed rollback.
 * Only fixed argv reaches the helper; the one typed JSON spec travels on stdin and its
 * sha256 is recorded in the (audited) job parameters.
 */

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const ipv4 = z.string().refine((v) => parseIpv4(v) !== null, 'IPv4 address');

export const NETWORK_OP_SCHEMAS = {
  'net.discover': z.object({}).strict(),
  'net.route_get': z.object({ reqId: uuid, ip: ipv4 }).strict(),
  'net.ping': z.object({ reqId: uuid, ip: ipv4, count: z.number().int().min(1).max(5) }).strict(),
  'firewall.inspect': z.object({}).strict(),
  'vpn.status': z.object({}).strict(),
  'net.stage': z
    .object({
      changeId: uuid,
      kind: z.enum(['firewall', 'wireguard', 'admin_access']),
      rollbackSeconds: z.number().int().min(0).max(1800),
      sha256: hex64,
      requesterIp: ipv4.nullable(),
    })
    .strict()
    .refine((v) => (v.rollbackSeconds === 0 ? v.kind === 'wireguard' : v.rollbackSeconds >= 60), 'rollback window is 60-1800 s (0 only for WireGuard peer changes)'),
  'net.confirm': z.object({ changeId: uuid }).strict(),
  'net.rollback': z.object({ changeId: uuid }).strict(),
} as const;

export const NETWORK_PAYLOAD_SCHEMAS = { 'net.stage': z.object({ spec: z.unknown() }).strict() };

export type NetworkOpName = keyof typeof NETWORK_OP_SCHEMAS;

export function isNetworkOp(op: string): op is NetworkOpName {
  return Object.prototype.hasOwnProperty.call(NETWORK_OP_SCHEMAS, op);
}

/** Helper invocations for a network operation. Throws on any invalid parameter or payload. */
export function networkHelperSteps(op: NetworkOpName, raw: unknown, payload?: unknown): HelperStep[] {
  switch (op) {
    case 'net.discover':
      NETWORK_OP_SCHEMAS['net.discover'].parse(raw);
      return [{ argv: ['net-discover'] }];
    case 'net.route_get': {
      const p = NETWORK_OP_SCHEMAS['net.route_get'].parse(raw);
      return [{ argv: ['net-route-get', p.reqId, p.ip] }];
    }
    case 'net.ping': {
      const p = NETWORK_OP_SCHEMAS['net.ping'].parse(raw);
      return [{ argv: ['net-ping', p.reqId, p.ip, String(p.count)] }];
    }
    case 'firewall.inspect':
      NETWORK_OP_SCHEMAS['firewall.inspect'].parse(raw);
      return [{ argv: ['fw-inspect'] }];
    case 'vpn.status':
      NETWORK_OP_SCHEMAS['vpn.status'].parse(raw);
      return [{ argv: ['vpn-status'] }];
    case 'net.stage': {
      const p = NETWORK_OP_SCHEMAS['net.stage'].parse(raw);
      const body = NETWORK_PAYLOAD_SCHEMAS['net.stage'].parse(payload);
      const spec = SPEC_SCHEMAS[p.kind].parse(body.spec);
      // The payload must be exactly what the owner reviewed and the job records.
      if (specDigest(spec) !== p.sha256) throw new Error('payload does not match its hash');
      return [{ argv: ['net-stage', p.changeId, p.kind, String(p.rollbackSeconds), p.sha256, p.requesterIp ?? '-'], stdin: `${canonicalSpec(spec)}\n` }];
    }
    case 'net.confirm':
      return [{ argv: ['net-confirm', NETWORK_OP_SCHEMAS['net.confirm'].parse(raw).changeId] }];
    case 'net.rollback':
      return [{ argv: ['net-rollback', NETWORK_OP_SCHEMAS['net.rollback'].parse(raw).changeId] }];
  }
}

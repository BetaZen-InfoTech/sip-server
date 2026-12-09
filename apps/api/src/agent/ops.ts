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
} as const;

export type OpName = keyof typeof OP_SCHEMAS;
export type OpParams<N extends OpName> = z.infer<(typeof OP_SCHEMAS)[N]>;
export const OP_NAMES = Object.keys(OP_SCHEMAS) as OpName[];

export function isOpName(op: string): op is OpName {
  return Object.prototype.hasOwnProperty.call(OP_SCHEMAS, op);
}

/** Helper invocations for an operation: each entry is one argv for bz-helper, run in order. */
export function helperSteps(op: OpName, raw: unknown): string[][] {
  switch (op) {
    case 'domains.activate': {
      const p = OP_SCHEMAS['domains.activate'].parse(raw);
      const names = [p.adminHost, ...(p.apiHost && p.apiHost !== p.adminHost ? [p.apiHost] : [])];
      const mode = p.staging ? 'staging' : 'production';
      return [
        ['tls-issue', mode, p.email ?? '-', ...names],
        ['web-apply', mode, p.adminHost, p.apiHost ?? '-'],
      ];
    }
    case 'domains.deactivate':
      OP_SCHEMAS['domains.deactivate'].parse(raw);
      return [['web-reset']];
    case 'tls.status':
      OP_SCHEMAS['tls.status'].parse(raw);
      return [['tls-status']];
  }
}

/** Wire protocol: one request line per connection, then event lines until `done`. */
export const AgentRequest = z
  .object({
    v: z.literal(1),
    id: z.string().regex(/^[0-9a-f-]{36}$/),
    op: z.string().max(64),
    params: z.unknown(),
  })
  .strict();
export type AgentRequest = z.infer<typeof AgentRequest>;

export type AgentEvent =
  | { type: 'accepted'; steps: number }
  | { type: 'rejected'; error: string }
  | { type: 'step'; index: number; name: string }
  | { type: 'output'; stream: 'stdout' | 'stderr'; line: string }
  | { type: 'done'; ok: boolean; exitCode: number | null; error?: string };

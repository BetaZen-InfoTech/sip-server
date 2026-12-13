import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { OP_SCHEMAS_P15, PAYLOAD_SCHEMAS_P15, helperStepsP15, type OpNameP15 } from './ops-p15';
import { NETWORK_OP_SCHEMAS, NETWORK_PAYLOAD_SCHEMAS, isNetworkOp, networkHelperSteps } from './ops-network';

/**
 * The complete list of privileged operations (ADR-12). The web application can only ask the
 * agent for one of these, with parameters that pass these schemas; the agent re-validates, maps
 * the request to fixed helper arguments (never a shell string) and runs the root helper through
 * sudo. The helper validates its arguments a third time. Nothing else can be executed as root.
 */

export const FQDN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const fqdn = z.string().regex(FQDN_RE, 'must be a lower-case DNS name');

// Phase 12 argument shapes (the helper validates the same shapes again).
const HHMM_OR_OFF = /^(off|([01][0-9]|2[0-3]):[0-5][0-9])$/;
const BACKUP_ID = /^bk-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
const RELEASE_DIR = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}-[0-9a-f]{12}$/;
const HTTPS_URL = /^https:\/\/[a-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/;
const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;
const AGE_IDENTITY = /^AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}$/;

export const OP_SCHEMAS = {
  /** Let's Encrypt certificate (HTTP-01, webroot) for the admin + API hostnames, then nginx sites for them. */
  'domains.activate': z
    .object({
      adminHost: fqdn,
      apiHost: fqdn.nullable(),
      staging: z.boolean(),
      email: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[a-z]{2,63}$/i).nullable(),
      /** "Renew now": re-issue even when the certificate is not due (certbot --force-renewal). Optional; absent means false. */
      forceRenewal: z.boolean().optional(),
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
      /** Phase 11: Meta's confirmed networks (TLS 5061 + RTP). Absent when WhatsApp is not in use: the Meta firewall rules are then left alone. */
      metaCidrs: z.array(z.string().refine(isCidr, 'IPv4 address or CIDR')).max(64).optional(),
    })
    .strict(),
  /**
   * Phase 11: Let's Encrypt certificate for the sip-meta host (own lineage betazen-meta, never the admin/API one), installed for
   * Asterisk's TLS transport (port 5061) with a renewal hook; the host is recorded in runtime.env.
   */
  'meta.tls': z.object({ host: fqdn, email: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[a-z]{2,63}$/i).nullable() }).strict(),
  /** Endpoints, contacts, registrations and channel count as Asterisk sees them; read-only. */
  'asterisk.status': z.object({}).strict(),
  /**
   * Writes the coturn configuration and its nftables egress rules, starts or stops coturn and syncs the TURN firewall
   * rules (WebRTC media relay). The secret and the public address are read by the helper from runtime.env, never sent.
   */
  'rtc.apply': z
    .object({
      enabled: z.boolean(),
      relayMin: z.number().int(),
      relayMax: z.number().int(),
      // Phase 13 (ADR-61): coturn limits; all three or none (none keeps the previous defaults 4 / 64 / 100).
      userQuota: z.number().int().min(1).max(8).optional(),
      maxKbps: z.number().int().min(32).max(512).optional(),
      capacityMbps: z.number().int().min(1).max(10_000).optional(),
    })
    .strict()
    .superRefine((v, ctx) => {
      if (!validTurnRange(v.relayMin, v.relayMax)) ctx.addIssue({ code: 'custom', path: ['relayMin'], message: 'relay ports: 1024-65535, 100-16384 ports, not overlapping the RTP range 10000-20000 or a service port of this server' });
      const given = [v.userQuota, v.maxKbps, v.capacityMbps].filter((x) => x !== undefined).length;
      if (given !== 0 && given !== 3) ctx.addIssue({ code: 'custom', path: ['userQuota'], message: 'userQuota, maxKbps and capacityMbps are given together or not at all' });
    }),
  /** coturn state, listeners, relay range, TLS and egress rules; read-only. */
  'rtc.status': z.object({}).strict(),

  // ---- Phase 12 (ADR-49/50): backups, restore, updates, recovery. Long operations are started here
  // and run as detached systemd units; identities and storage secrets only ever travel as payload.
  /** Writes the backup schedule, retention and age recipients (public keys); (re)applies the timer. */
  'backup.configure': z.object({ keepLast: z.number().int().min(1).max(90), keepDays: z.number().int().min(1).max(365), schedule: z.string().regex(HHMM_OR_OFF), includeRecordings: z.boolean() }).strict(),
  'backup.start': z.object({ kind: z.enum(['manual', 'pre_upgrade', 'pre_restore']), backupId: z.string().regex(BACKUP_ID), includeRecordings: z.boolean() }).strict(),
  'backup.verify': z.object({ backupId: z.string().regex(BACKUP_ID), runId: z.string().regex(RUN_ID) }).strict(),
  'backup.restore': z.object({ backupId: z.string().regex(BACKUP_ID), runId: z.string().regex(RUN_ID), scope: z.array(z.enum(['database', 'asterisk', 'recordings', 'prompts', 'master_key'])).min(1).max(5) }).strict(),
  'backup.delete': z.object({ backupId: z.string().regex(BACKUP_ID), force: z.boolean().optional() }).strict(),
  'backup.fetch': z.object({ backupId: z.string().regex(BACKUP_ID), bytes: z.number().int().min(1).max(1_073_741_824 * 64), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  'backup.index': z.object({}).strict(),
  'update.configure': z.object({ baseUrl: z.string().regex(HTTPS_URL).nullable(), channel: z.enum(['stable', 'beta']) }).strict(),
  'update.inbox_scan': z.object({}).strict(),
  'update.stage': z.object({ version: z.string().regex(VERSION), runId: z.string().regex(RUN_ID), source: z.enum(['url', 'inbox']) }).strict(),
  'update.apply': z.object({ version: z.string().regex(VERSION), runId: z.string().regex(RUN_ID) }).strict(),
  'update.rollback': z.object({ runId: z.string().regex(RUN_ID), releaseDir: z.string().regex(RELEASE_DIR), mode: z.enum(['code', 'restore']), backupId: z.string().regex(BACKUP_ID).nullable() }).strict(),
  'releases.index': z.object({}).strict(),
  /** Phase 13 (ADR-64): a held backup is never pruned or deleted before it is off-site. */
  'backup.hold': z.object({ backupId: z.string().regex(BACKUP_ID), action: z.enum(['hold', 'release']) }).strict(),
  'backup.offsite_policy': z.object({ enabled: z.boolean() }).strict(),
  /** Re-installs a kept Asterisk revision through the same validate/install/verify path as asterisk.apply. */
  'asterisk.rollback': z.object({ revision: z.number().int().min(1).max(999_999_999) }).strict(),
  /** Read-only firewall summary written to the ops status directory. */
  'firewall.status': z.object({}).strict(),
  /**
   * Phase 13 (ADR-62): the fail2ban jail on the Asterisk security log. The ignore list (carrier addresses and owner networks)
   * travels as the payload; the helper validates every entry again and never bans loopback.
   */
  'sipguard.apply': z.object({ maxRetry: z.number().int().min(3).max(50), findTimeMin: z.number().int().min(1).max(1440), banTimeMin: z.number().int().min(5).max(10_080) }).strict(),
  'sipguard.status': z.object({}).strict(),
  'sipguard.ban': z.object({ action: z.enum(['ban', 'unban']), ip: z.string().refine((v) => isIPv4(v), 'IPv4 address') }).strict(),
  // AGT-02 (ADR-103..106): rotate the ARI or TURN secret on the server (generated, written and reloaded by the helper, never printed),
  // append a master-key version, and a validate-only check of a candidate Asterisk configuration (the files travel as the payload).
  'secret.rotate': z.object({ target: z.enum(['ari', 'turn']) }).strict(),
  'vault.key_add': z.object({}).strict(),
  'asterisk.validate': z.object({ sha256: z.object({ pjsip: z.string().regex(/^[0-9a-f]{64}$/), dialplan: z.string().regex(/^[0-9a-f]{64}$/) }).strict() }).strict(),
  // Phase 15 (ADR-76, ADR-77, ADR-80): server discovery and control, SSH, configuration drift.
  ...OP_SCHEMAS_P15,
  // ---- Phase 5 (ADR-67): network discovery, staged changes with helper-side rollback, WireGuard status.
  ...NETWORK_OP_SCHEMAS,
} as const;

/** Ports of this server's own services the TURN relay range must never cover (mirrors bz-helper valid_turn_range). */
const TURN_RESERVED_PORTS = [3478, 5349, 5060, 8088, 3000, 3001, 3002, 9464, 27017, 6379];
export function validTurnRange(min: number, max: number): boolean {
  if (!Number.isInteger(min) || !Number.isInteger(max)) return false;
  if (min < 1024 || max > 65535 || max - min < 99 || max - min > 16383) return false;
  if (min <= 20000 && max >= 10000) return false;
  return !TURN_RESERVED_PORTS.some((p) => p >= min && p <= max);
}

/** Data an operation needs that must not be stored with the job (generated files). */
export const PAYLOAD_SCHEMAS: Partial<Record<keyof typeof OP_SCHEMAS, z.ZodType>> = {
  'asterisk.apply': z.object({ pjsip: z.string().max(2_000_000), dialplan: z.string().max(2_000_000) }).strict(),
  'asterisk.validate': z.object({ pjsip: z.string().max(2_000_000), dialplan: z.string().max(2_000_000) }).strict(),
  'backup.configure': z.object({ recipients: z.array(z.object({ type: z.enum(['server', 'owner_passphrase', 'owner_key']), recipient: z.string().regex(AGE_RECIPIENT) }).strict()).min(1).max(4) }).strict(),
  'backup.verify': z.object({ identity: z.string().regex(AGE_IDENTITY) }).strict(),
  'backup.restore': z.object({ restoreIdentity: z.string().regex(AGE_IDENTITY), serverIdentity: z.string().regex(AGE_IDENTITY) }).strict(),
  'backup.fetch': z
    .object({
      url: z.string().regex(HTTPS_URL),
      region: z.string().regex(/^[a-z0-9-]{2,32}$/),
      accessKeyId: z.string().regex(/^[A-Za-z0-9/+=_.-]{3,128}$/),
      secretAccessKey: z.string().regex(/^[\x21-\x7e]{8,256}$/),
      meta: z.record(z.string(), z.unknown()),
    })
    .strict(),
  'sipguard.apply': z.object({ ignore: z.array(z.string().refine(isCidr, 'IPv4 address or CIDR')).max(200) }).strict(),
  'update.rollback': z.object({ identities: z.array(z.string().regex(AGE_IDENTITY)).max(2) }).strict(),
  ...PAYLOAD_SCHEMAS_P15,
  ...NETWORK_PAYLOAD_SCHEMAS,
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
  if (isNetworkOp(op)) return networkHelperSteps(op, raw, payload);
  switch (op) {
    case 'domains.activate': {
      const p = OP_SCHEMAS['domains.activate'].parse(raw);
      const names = [p.adminHost, ...(p.apiHost && p.apiHost !== p.adminHost ? [p.apiHost] : [])];
      const mode = p.staging ? 'staging' : 'production';
      return [{ argv: ['tls-issue', ...(p.forceRenewal ? ['--force-renewal'] : []), mode, p.email ?? '-', ...names] }, { argv: ['web-apply', mode, p.adminHost, p.apiHost ?? '-'] }];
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
      // The validate-only check goes first, then the firewall: the job stops at the first failing step, so a payload Asterisk
      // would reject leaves the firewall alone, and a firewall failure leaves Asterisk untouched (no half-applied revision).
      return [
        { argv: ['asterisk-validate', bytes(files.pjsip), p.sha256.pjsip, bytes(files.dialplan), p.sha256.dialplan], stdin: files.pjsip + files.dialplan },
        { argv: ['firewall-sip', ...(p.firewallCidrs.length ? [...new Set(p.firewallCidrs)] : ['-'])] },
        ...(p.metaCidrs !== undefined ? [{ argv: ['firewall-meta', ...(p.metaCidrs.length ? [...new Set(p.metaCidrs)] : ['-'])] }] : []),
        {
          argv: ['asterisk-apply', String(p.revision), bytes(files.pjsip), p.sha256.pjsip, bytes(files.dialplan), p.sha256.dialplan],
          stdin: files.pjsip + files.dialplan,
        },
      ];
    }
    case 'meta.tls': {
      const p = OP_SCHEMAS['meta.tls'].parse(raw);
      return [{ argv: ['meta-tls', 'production', p.email ?? '-', p.host] }];
    }
    case 'asterisk.status':
      OP_SCHEMAS['asterisk.status'].parse(raw);
      return [{ argv: ['asterisk-status'] }];
    case 'rtc.apply': {
      const p = OP_SCHEMAS['rtc.apply'].parse(raw);
      return [{ argv: ['turn-apply', p.enabled ? 'enabled' : 'disabled', String(p.relayMin), String(p.relayMax), ...(p.userQuota !== undefined ? [String(p.userQuota), String(p.maxKbps), String(p.capacityMbps)] : [])] }];
    }
    case 'rtc.status':
      OP_SCHEMAS['rtc.status'].parse(raw);
      return [{ argv: ['turn-status'] }];
    // ---- Phase 12. Identities and storage secrets are only ever on stdin, never in argv.
    case 'backup.configure': {
      const p = OP_SCHEMAS['backup.configure'].parse(raw);
      const body = PAYLOAD_SCHEMAS['backup.configure']!.parse(payload) as { recipients: { type: string; recipient: string }[] };
      return [{ argv: ['backup-configure', String(p.keepLast), String(p.keepDays), p.schedule, p.includeRecordings ? '1' : '0'], stdin: `${body.recipients.map((r) => `${r.type} ${r.recipient}`).join('\n')}\n` }];
    }
    case 'backup.start': {
      const p = OP_SCHEMAS['backup.start'].parse(raw);
      return [{ argv: ['backup-start', p.kind, p.backupId, p.includeRecordings ? '1' : '0'] }];
    }
    case 'backup.verify': {
      const p = OP_SCHEMAS['backup.verify'].parse(raw);
      const body = PAYLOAD_SCHEMAS['backup.verify']!.parse(payload) as { identity: string };
      return [{ argv: ['backup-verify-start', p.backupId, p.runId], stdin: `${body.identity}\n` }];
    }
    case 'backup.restore': {
      const p = OP_SCHEMAS['backup.restore'].parse(raw);
      const body = PAYLOAD_SCHEMAS['backup.restore']!.parse(payload) as { restoreIdentity: string; serverIdentity: string };
      return [{ argv: ['backup-restore-start', p.backupId, p.runId, [...new Set(p.scope)].join(',')], stdin: `${body.restoreIdentity}\n${body.serverIdentity}\n` }];
    }
    case 'backup.delete':
    {
      const p = OP_SCHEMAS['backup.delete'].parse(raw);
      return [{ argv: ['backup-delete', p.backupId, ...(p.force ? ['force'] : [])] }];
    }
    case 'backup.fetch': {
      const p = OP_SCHEMAS['backup.fetch'].parse(raw);
      const body = PAYLOAD_SCHEMAS['backup.fetch']!.parse(payload);
      return [{ argv: ['backup-fetch', p.backupId, String(p.bytes), p.sha256], stdin: `${JSON.stringify(body)}\n` }];
    }
    case 'backup.index':
      OP_SCHEMAS['backup.index'].parse(raw);
      return [{ argv: ['backup-index'] }];
    case 'update.configure': {
      const p = OP_SCHEMAS['update.configure'].parse(raw);
      return [{ argv: ['update-configure', p.baseUrl ?? '-', p.channel] }];
    }
    case 'update.inbox_scan':
      OP_SCHEMAS['update.inbox_scan'].parse(raw);
      return [{ argv: ['update-inbox-scan'] }];
    case 'update.stage': {
      const p = OP_SCHEMAS['update.stage'].parse(raw);
      return [{ argv: ['update-stage', p.version, p.runId, p.source] }];
    }
    case 'update.apply': {
      const p = OP_SCHEMAS['update.apply'].parse(raw);
      return [{ argv: ['update-apply-start', p.version, p.runId] }];
    }
    case 'update.rollback': {
      const p = OP_SCHEMAS['update.rollback'].parse(raw);
      const body = PAYLOAD_SCHEMAS['update.rollback']!.parse(payload) as { identities: string[] };
      if (p.mode === 'restore' && (!p.backupId || body.identities.length !== 2)) throw new Error('restore rollback needs a backup and two identities');
      if (p.mode === 'code' && (p.backupId || body.identities.length)) throw new Error('code rollback takes no backup or identity');
      return [{ argv: ['update-rollback-start', p.runId, p.releaseDir, p.mode, p.backupId ?? '-'], ...(body.identities.length ? { stdin: `${body.identities.join('\n')}\n` } : {}) }];
    }
    case 'releases.index':
      OP_SCHEMAS['releases.index'].parse(raw);
      return [{ argv: ['releases-index'] }];
    case 'backup.hold': {
      const p = OP_SCHEMAS['backup.hold'].parse(raw);
      return [{ argv: ['backup-hold', p.backupId, p.action] }];
    }
    case 'backup.offsite_policy':
      return [{ argv: ['backup-offsite-policy', OP_SCHEMAS['backup.offsite_policy'].parse(raw).enabled ? 'on' : 'off'] }];
    case 'secret.rotate':
      return [{ argv: ['secret-rotate', OP_SCHEMAS['secret.rotate'].parse(raw).target] }];
    case 'vault.key_add':
      OP_SCHEMAS['vault.key_add'].parse(raw);
      return [{ argv: ['vault-key-add'] }];
    case 'asterisk.validate': {
      const p = OP_SCHEMAS['asterisk.validate'].parse(raw);
      const files = PAYLOAD_SCHEMAS['asterisk.validate']!.parse(payload) as { pjsip: string; dialplan: string };
      if (sha256(files.pjsip) !== p.sha256.pjsip || sha256(files.dialplan) !== p.sha256.dialplan) throw new Error('payload does not match its hashes');
      const bytes = (s: string) => String(Buffer.byteLength(s, 'utf8'));
      return [{ argv: ['asterisk-validate', bytes(files.pjsip), p.sha256.pjsip, bytes(files.dialplan), p.sha256.dialplan], stdin: files.pjsip + files.dialplan }];
    }
    case 'asterisk.rollback':
      return [{ argv: ['asterisk-rollback', String(OP_SCHEMAS['asterisk.rollback'].parse(raw).revision)] }];
    case 'firewall.status':
      OP_SCHEMAS['firewall.status'].parse(raw);
      return [{ argv: ['firewall-status'] }];
    case 'sipguard.apply': {
      const p = OP_SCHEMAS['sipguard.apply'].parse(raw);
      const body = PAYLOAD_SCHEMAS['sipguard.apply']!.parse(payload ?? { ignore: [] }) as { ignore: string[] };
      return [{ argv: ['sipguard-apply', String(p.maxRetry), String(p.findTimeMin), String(p.banTimeMin)], stdin: body.ignore.length ? `${[...new Set(body.ignore)].join('\n')}\n` : '\n' }];
    }
    case 'sipguard.status':
      OP_SCHEMAS['sipguard.status'].parse(raw);
      return [{ argv: ['sipguard-status'] }];
    case 'sipguard.ban': {
      const p = OP_SCHEMAS['sipguard.ban'].parse(raw);
      return [{ argv: ['sipguard-ban', p.action, p.ip] }];
    }
    default:
      return helperStepsP15(op as OpNameP15, raw, payload);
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

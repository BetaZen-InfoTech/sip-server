import { z } from 'zod';
import type { HelperStep } from './ops';

/**
 * Phase 15 privileged operations (ADR-76, ADR-77, ADR-80): server discovery, service control,
 * delayed reboot, SSH keys and the SSH hardening workflow, configuration drift. Same rules as the
 * rest of ops.ts: strict schemas, fixed helper argv, the helper validates everything again, and
 * data that must not appear in argv (a public key) travels on stdin only.
 *
 * This file must not import ops.ts at runtime (ops.ts spreads these tables into its own).
 */

export const SSH_USER_RE = /^(root|[a-z_][a-z0-9_-]{0,31})$/;
export const SSH_FP_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;
const RUN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const ALLOWED_UNITS = ['asterisk', 'nginx', 'coturn', 'fail2ban', 'redis-server', 'betazen-api', 'systemd-timesyncd'] as const;
export type AllowedUnit = (typeof ALLOWED_UNITS)[number];
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload';
export const SERVICE_ACTIONS: readonly ServiceAction[] = ['start', 'stop', 'restart', 'reload'];

/** Which actions the panel may run per unit. nginx has no stop (it would cut the panel off); mongod and betazen-agent are console only. */
export const UNIT_ACTIONS: Record<AllowedUnit, readonly ServiceAction[]> = {
  asterisk: ['start', 'stop', 'restart', 'reload'],
  nginx: ['start', 'reload', 'restart'],
  coturn: ['start', 'restart'],
  fail2ban: ['start', 'restart', 'reload'],
  'redis-server': ['start', 'restart'],
  'betazen-api': ['restart'],
  'systemd-timesyncd': ['restart'],
};

export type ConfigSetId = 'asterisk.generated' | 'asterisk.base' | 'nginx' | 'webrtc.turn' | 'ssh' | 'system' | 'network.vpn' | 'network.firewall';
export interface ManagedFileDef {
  id: string;
  path: string;
  set: ConfigSetId;
  /** Content never leaves the server (hash, size and mode only). */
  secret: boolean;
  /** How a drifted file is brought back: Asterisk revision rollback, validated baseline copy, or the installer. */
  reconcile: 'asterisk_revision' | 'baseline' | 'installer';
  validate: 'nginx' | 'sshd' | 'sudoers' | 'systemd' | 'fail2ban' | 'asterisk' | 'logrotate' | 'none';
}

const f = (id: string, path: string, set: ConfigSetId, reconcile: ManagedFileDef['reconcile'], validate: ManagedFileDef['validate'], secret = false): ManagedFileDef => ({ id, path, set, secret, reconcile, validate });

/** Fixed ids shared by the API and the helper (the helper has the same table); no caller-controlled path anywhere. */
export const MANAGED_FILES: readonly ManagedFileDef[] = [
  f('asterisk.betazen_pjsip', '/etc/asterisk/betazen/pjsip.conf', 'asterisk.generated', 'asterisk_revision', 'asterisk', true),
  f('asterisk.betazen_extensions', '/etc/asterisk/betazen/extensions.conf', 'asterisk.generated', 'asterisk_revision', 'asterisk'),
  f('asterisk.betazen_dir', '/etc/asterisk/betazen', 'asterisk.generated', 'asterisk_revision', 'none'),
  f('asterisk.pjsip', '/etc/asterisk/pjsip.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.extensions', '/etc/asterisk/extensions.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.asterisk', '/etc/asterisk/asterisk.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.modules', '/etc/asterisk/modules.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.logger', '/etc/asterisk/logger.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.rtp', '/etc/asterisk/rtp.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.http', '/etc/asterisk/http.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.ari', '/etc/asterisk/ari.conf', 'asterisk.base', 'installer', 'asterisk', true),
  f('asterisk.manager', '/etc/asterisk/manager.conf', 'asterisk.base', 'installer', 'asterisk', true),
  f('asterisk.cdr', '/etc/asterisk/cdr.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.cdr_custom', '/etc/asterisk/cdr_custom.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.cel', '/etc/asterisk/cel.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.musiconhold', '/etc/asterisk/musiconhold.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.confbridge', '/etc/asterisk/confbridge.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.queues', '/etc/asterisk/queues.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.features', '/etc/asterisk/features.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('asterisk.voicemail', '/etc/asterisk/voicemail.conf', 'asterisk.base', 'baseline', 'asterisk'),
  f('nginx.default_site', '/etc/nginx/sites-available/betazen-default', 'nginx', 'baseline', 'nginx'),
  f('nginx.domains_site', '/etc/nginx/sites-available/betazen-domains', 'nginx', 'baseline', 'nginx'),
  f('nginx.hardening', '/etc/nginx/conf.d/betazen-hardening.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.ratelimit', '/etc/nginx/conf.d/betazen-ratelimit.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.headers', '/etc/nginx/snippets/betazen-headers.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.server_common', '/etc/nginx/snippets/betazen-server-common.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.public_api', '/etc/nginx/snippets/betazen-public-api.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.rtc_ws', '/etc/nginx/snippets/betazen-rtc-ws.conf', 'nginx', 'baseline', 'nginx'),
  f('nginx.admin_app', '/etc/nginx/snippets/betazen-admin-app.conf', 'nginx', 'baseline', 'nginx'),
  f('coturn.conf', '/etc/turnserver.conf', 'webrtc.turn', 'installer', 'none', true),
  f('sshd.hardening', '/etc/ssh/sshd_config.d/00-betazen-hardening.conf', 'ssh', 'installer', 'sshd'),
  f('sudoers.agent', '/etc/sudoers.d/betazen-agent', 'system', 'installer', 'sudoers'),
  f('systemd.api', '/etc/systemd/system/betazen-api.service', 'system', 'baseline', 'systemd'),
  f('systemd.agent', '/etc/systemd/system/betazen-agent.service', 'system', 'baseline', 'systemd'),
  f('systemd.backup_service', '/etc/systemd/system/betazen-backup.service', 'system', 'baseline', 'systemd'),
  f('systemd.backup_timer', '/etc/systemd/system/betazen-backup.timer', 'system', 'baseline', 'systemd'),
  f('systemd.drift_service', '/etc/systemd/system/betazen-drift.service', 'system', 'baseline', 'systemd'),
  f('systemd.drift_timer', '/etc/systemd/system/betazen-drift.timer', 'system', 'baseline', 'systemd'),
  f('fail2ban.jail', '/etc/fail2ban/jail.d/betazen.conf', 'system', 'baseline', 'fail2ban'),
  f('logrotate.betazen', '/etc/logrotate.d/betazen-sip', 'system', 'baseline', 'logrotate'),
  f('logrotate.cdr', '/etc/logrotate.d/betazen-cdr', 'system', 'baseline', 'logrotate'),
  f('journald.betazen', '/etc/systemd/journald.conf.d/90-betazen.conf', 'system', 'baseline', 'systemd'),
  f('mongod.conf', '/etc/mongod.conf', 'system', 'installer', 'none'),
  f('cli.wrapper', '/usr/local/sbin/betazen-sip', 'system', 'installer', 'none'),
  f('helper', '/usr/lib/betazen-sip/helpers/bz-helper', 'system', 'installer', 'none'),
  // Phase 5 (network, VPN, firewall): changed only by the network pages, never restored from a baseline copy.
  f('wg.bzmgmt', '/etc/wireguard/wg-bzmgmt.conf', 'network.vpn', 'installer', 'none', true),
  f('wg.bzoffice', '/etc/wireguard/wg-bzoffice.conf', 'network.vpn', 'installer', 'none', true),
  f('asterisk.wg_dropin', '/etc/systemd/system/asterisk.service.d/betazen-wg.conf', 'network.vpn', 'installer', 'systemd'),
  f('nginx.admin_access', '/etc/nginx/snippets/betazen-admin-access.conf', 'network.firewall', 'installer', 'nginx'),
  f('ufw.user_rules', '/etc/ufw/user.rules', 'network.firewall', 'installer', 'none'),
  f('ufw.user6_rules', '/etc/ufw/user6.rules', 'network.firewall', 'installer', 'none'),
];
export type ManagedFileId = string;
export const MANAGED_FILE_IDS = MANAGED_FILES.map((m) => m.id) as [string, ...string[]];
/** Files the helper can restore from its baseline copy (non-secret, reconcile = baseline). */
export const BASELINE_RESTORABLE_IDS = MANAGED_FILES.filter((m) => m.reconcile === 'baseline' && !m.secret).map((m) => m.id) as [string, ...string[]];

const user = z.string().regex(SSH_USER_RE);
const fingerprint = z.string().regex(SSH_FP_RE);
const runId = z.string().regex(RUN_ID_RE);
const epoch = z.number().int().min(1_600_000_000).max(4_000_000_000);

export const OP_SCHEMAS_P15 = {
  /** Writes p15/discovery.json (read-only facts: OS, CPU, disks, listeners with process names, services, versions). */
  'system.discover': z.object({}).strict(),
  'service.control': z
    .object({ unit: z.enum(ALLOWED_UNITS), action: z.enum(['start', 'stop', 'restart', 'reload']) })
    .strict()
    .superRefine((v, ctx) => {
      if (!UNIT_ACTIONS[v.unit].includes(v.action)) ctx.addIssue({ code: 'custom', path: ['action'], message: `${v.action} is not allowed for ${v.unit}` });
    }),
  'system.reboot': z.object({ delaySeconds: z.number().int().min(60).max(600) }).strict(),
  'system.reboot_cancel': z.object({}).strict(),
  'ssh.status': z.object({}).strict(),
  'ssh.key_add': z.object({ user, fingerprint }).strict(),
  'ssh.key_remove': z.object({ user, fingerprint }).strict(),
  'ssh.login_check': z.object({ runId, user, fingerprint, since: epoch }).strict(),
  'ssh.harden_apply': z.object({ runId, user, fingerprint, verifiedSince: epoch, permitRootLogin: z.enum(['prohibit-password', 'no']), rollbackSeconds: z.number().int().min(120).max(900) }).strict(),
  'ssh.harden_confirm': z.object({ runId }).strict(),
  'ssh.harden_rollback': z.object({ runId }).strict(),
  'ssh.harden_revert': z.object({}).strict(),
  'config.drift_scan': z.object({}).strict(),
  /** Accept the current file as the owner baseline (import). */
  'config.baseline': z.object({ fileId: z.enum(MANAGED_FILE_IDS) }).strict(),
  /** Reconcile a drifted file to its baseline copy (validated, restored again if validation fails). */
  'config.restore_baseline': z.object({ fileId: z.enum(BASELINE_RESTORABLE_IDS) }).strict(),
} as const;

/** The public key and its label never travel in argv or in the job record. */
export const PAYLOAD_SCHEMAS_P15 = {
  'ssh.key_add': z.object({ publicKey: z.string().max(16_384), label: z.string().regex(/^[\x20-\x7e]{0,60}$/) }).strict(),
} as const;

export type OpNameP15 = keyof typeof OP_SCHEMAS_P15;

/** Helper invocations for a Phase 15 operation. Throws on invalid parameters or payload. */
export function helperStepsP15(op: OpNameP15, raw: unknown, payload?: unknown): HelperStep[] {
  switch (op) {
    case 'system.discover':
      OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['system-discover'] }];
    case 'service.control': {
      const p = OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['service-control', p.unit, p.action] }];
    }
    case 'system.reboot':
      return [{ argv: ['system-reboot-schedule', String(OP_SCHEMAS_P15[op].parse(raw).delaySeconds)] }];
    case 'system.reboot_cancel':
      OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['system-reboot-cancel'] }];
    case 'ssh.status':
      OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['ssh-status'] }];
    case 'ssh.key_add': {
      const p = OP_SCHEMAS_P15[op].parse(raw);
      const body = PAYLOAD_SCHEMAS_P15[op].parse(payload);
      if (/[\r\n\0]/.test(body.publicKey)) throw new Error('the public key must be a single line');
      return [{ argv: ['ssh-key-add', p.user, p.fingerprint], stdin: `${body.publicKey}\n${body.label}\n` }];
    }
    case 'ssh.key_remove': {
      const p = OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['ssh-key-remove', p.user, p.fingerprint] }];
    }
    case 'ssh.login_check': {
      const p = OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['ssh-login-check', p.runId, p.user, p.fingerprint, String(p.since)] }];
    }
    case 'ssh.harden_apply': {
      const p = OP_SCHEMAS_P15[op].parse(raw);
      if (p.user === 'root' && p.permitRootLogin !== 'prohibit-password') throw new Error('root login with a key requires PermitRootLogin prohibit-password');
      return [{ argv: ['ssh-harden-apply', p.runId, p.user, p.fingerprint, String(p.verifiedSince), p.permitRootLogin, String(p.rollbackSeconds)] }];
    }
    case 'ssh.harden_confirm':
      return [{ argv: ['ssh-harden-confirm', OP_SCHEMAS_P15[op].parse(raw).runId] }];
    case 'ssh.harden_rollback':
      return [{ argv: ['ssh-harden-rollback', OP_SCHEMAS_P15[op].parse(raw).runId] }];
    case 'ssh.harden_revert':
      OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['ssh-harden-revert'] }];
    case 'config.drift_scan':
      OP_SCHEMAS_P15[op].parse(raw);
      return [{ argv: ['config-drift-scan'] }];
    case 'config.baseline':
      return [{ argv: ['config-baseline', OP_SCHEMAS_P15[op].parse(raw).fileId] }];
    case 'config.restore_baseline':
      return [{ argv: ['config-restore-baseline', OP_SCHEMAS_P15[op].parse(raw).fileId] }];
  }
}

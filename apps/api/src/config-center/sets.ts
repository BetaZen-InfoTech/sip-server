/**
 * Configuration set registry (UI-13, ADR-80). File ids are the fixed ids shared with the privileged
 * helper (config-drift-scan, config-baseline, config-restore-baseline); nothing here takes a path
 * from a caller. Other phases add sets with registerConfigSet().
 */

export type DriftState = 'in_sync' | 'drifted' | 'missing' | 'unmanaged_extra' | 'unknown_baseline' | 'unreadable';
export const DRIFT_STATES: readonly DriftState[] = ['in_sync', 'drifted', 'missing', 'unmanaged_extra', 'unknown_baseline', 'unreadable'];

export interface ConfigSetDef {
  id: string;
  title: string;
  description: string;
  source: 'generated' | 'installer' | 'mixed';
  /** Services a change to this set can restart or reload (shown by Validate; informational). */
  services?: string[];
  fileIds: string[];
  /** Files whose content never leaves the server (compared by hash only). */
  secretIds: string[];
  /** Files the helper may restore from the baseline copy (config-restore-baseline). */
  baselineRestorable: string[];
  /** Installer-only files: reconcile means re-running the installer. */
  installerOnly: string[];
  /** Panel page that owns apply/rollback for this set. */
  page: string | null;
  capabilities: { validate: boolean; apply: boolean; rollback: boolean };
}

const ASTERISK_GENERATED = ['asterisk.betazen_pjsip', 'asterisk.betazen_extensions', 'asterisk.betazen_dir'];
const ASTERISK_BASE = [
  'asterisk.pjsip',
  'asterisk.extensions',
  'asterisk.asterisk',
  'asterisk.modules',
  'asterisk.logger',
  'asterisk.rtp',
  'asterisk.http',
  'asterisk.ari',
  'asterisk.manager',
  'asterisk.cdr',
  'asterisk.cdr_custom',
  'asterisk.cel',
  'asterisk.musiconhold',
  'asterisk.confbridge',
  'asterisk.queues',
  'asterisk.features',
  'asterisk.voicemail',
];
const NGINX = [
  'nginx.default_site',
  'nginx.domains_site',
  'nginx.hardening',
  'nginx.ratelimit',
  'nginx.headers',
  'nginx.server_common',
  'nginx.public_api',
  'nginx.rtc_ws',
  'nginx.admin_app',
];
const SYSTEM = [
  'sudoers.agent',
  'systemd.api',
  'systemd.agent',
  'systemd.backup_service',
  'systemd.backup_timer',
  'systemd.drift_service',
  'systemd.drift_timer',
  'fail2ban.jail',
  'logrotate.betazen',
  'logrotate.cdr',
  'journald.betazen',
  'mongod.conf',
  'cli.wrapper',
  'helper',
];
const SYSTEM_INSTALLER_ONLY = ['sudoers.agent', 'helper', 'mongod.conf', 'cli.wrapper'];

const NETWORK_VPN = ['wg.bzmgmt', 'wg.bzoffice', 'asterisk.wg_dropin'];
const NETWORK_FIREWALL = ['nginx.admin_access', 'ufw.user_rules', 'ufw.user6_rules'];

const BUILTIN: ConfigSetDef[] = [
  {
    id: 'asterisk.generated',
    services: ['asterisk'],
    title: 'Asterisk generated configuration',
    description: 'PJSIP endpoints, trunks, DIDs and the dialplan generated from the SIP module. Applied as numbered revisions that can be rolled back.',
    source: 'generated',
    fileIds: ASTERISK_GENERATED,
    secretIds: ['asterisk.betazen_pjsip'],
    baselineRestorable: [],
    installerOnly: [],
    page: '#/sip',
    capabilities: { validate: true, apply: true, rollback: true },
  },
  {
    id: 'asterisk.base',
    services: ['asterisk'],
    title: 'Asterisk base configuration',
    description: 'Files written by the installer (modules, logging, RTP range, ARI, CDR). Changed only by re-running the installer or restoring the recorded baseline.',
    source: 'installer',
    fileIds: ASTERISK_BASE,
    secretIds: ['asterisk.ari', 'asterisk.manager'],
    baselineRestorable: ASTERISK_BASE.filter((i) => i !== 'asterisk.ari' && i !== 'asterisk.manager'),
    installerOnly: ['asterisk.ari', 'asterisk.manager'],
    page: null,
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'nginx',
    services: ['nginx'],
    title: 'Nginx',
    description: 'Reverse proxy sites and hardening snippets written by the installer and by domain activation.',
    source: 'mixed',
    fileIds: NGINX,
    secretIds: [],
    baselineRestorable: NGINX,
    installerOnly: [],
    page: '#/domains',
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'webrtc.turn',
    services: ['coturn'],
    title: 'WebRTC and TURN',
    description: 'coturn configuration generated from the WebRTC settings. It contains the TURN secret, so only its hash is shown.',
    source: 'generated',
    fileIds: ['coturn.conf'],
    secretIds: ['coturn.conf'],
    baselineRestorable: [],
    installerOnly: [],
    page: '#/webrtc',
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'ssh',
    services: ['sshd'],
    title: 'SSH hardening',
    description: 'The drop-in written by the SSH hardening workflow (key-only login with timed rollback).',
    source: 'generated',
    fileIds: ['sshd.hardening'],
    secretIds: [],
    baselineRestorable: [],
    installerOnly: [],
    page: '#/ssh',
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'system',
    services: ['systemd', 'fail2ban', 'logrotate', 'nginx', 'betazen-api'],
    title: 'System services and policies',
    description: 'Privileged-agent sudoers, systemd units, fail2ban, logrotate, journald, MongoDB and the helper.',
    source: 'installer',
    fileIds: SYSTEM,
    secretIds: [],
    baselineRestorable: SYSTEM.filter((i) => !SYSTEM_INSTALLER_ONLY.includes(i)),
    installerOnly: SYSTEM_INSTALLER_ONLY,
    page: null,
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'network.vpn',
    services: ['wireguard', 'asterisk'],
    title: 'WireGuard VPN',
    description: 'WireGuard interface files and the Asterisk systemd drop-in written by the VPN pages. The interface files can hold preshared keys, so only their hash is shown. Changed from the VPN page, never by restoring a copy.',
    source: 'generated',
    fileIds: NETWORK_VPN,
    secretIds: ['wg.bzmgmt', 'wg.bzoffice'],
    baselineRestorable: [],
    installerOnly: [],
    page: '#/vpn',
    capabilities: { validate: false, apply: false, rollback: false },
  },
  {
    id: 'network.firewall',
    services: ['ufw', 'nginx'],
    title: 'Firewall and admin access',
    description: 'ufw rule files and the nginx admin-access allow list written by the Firewall page. Reconcile by applying the planned change again on that page.',
    source: 'generated',
    fileIds: NETWORK_FIREWALL,
    secretIds: [],
    baselineRestorable: [],
    installerOnly: [],
    page: '#/firewall',
    capabilities: { validate: false, apply: false, rollback: false },
  },
];

const extra: ConfigSetDef[] = [];

/** Extension point for sets owned by later modules. The Phase 5 sets are built in above. */
export function registerConfigSet(def: ConfigSetDef): void {
  const i = extra.findIndex((e) => e.id === def.id);
  if (i >= 0) extra[i] = def;
  else extra.push(def);
}

export function allConfigSets(): ConfigSetDef[] {
  return [...BUILTIN, ...extra];
}

export function findConfigSet(id: string): ConfigSetDef | undefined {
  return allConfigSets().find((s) => s.id === id);
}

export function findFileSet(fileId: string): ConfigSetDef | undefined {
  return allConfigSets().find((s) => s.fileIds.includes(fileId));
}

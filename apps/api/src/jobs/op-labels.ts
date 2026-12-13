import type { OpName } from '../agent/ops';

export type OpCategory = 'tls' | 'sip' | 'rtc' | 'backup' | 'update' | 'network' | 'security' | 'server' | 'config';

export interface OpLabel {
  label: string;
  category: OpCategory;
  /** True when the operation only reads (nothing on the server changes). */
  readOnly: boolean;
}

const L = (category: OpCategory, label: string, readOnly = false): OpLabel => ({ category, label, readOnly });

/** A label for every operation of the agent's registry (a spec fails when a new operation has none). */
export const OP_LABELS: Record<string, OpLabel> = {
  'domains.activate': L('tls', 'Issue certificate and serve hostnames'),
  'domains.deactivate': L('tls', 'Remove hostname sites'),
  'tls.status': L('tls', 'Certificate inventory', true),
  'meta.tls': L('tls', 'Certificate for the Meta SIP host'),
  'asterisk.apply': L('sip', 'Apply SIP configuration'),
  'asterisk.rollback': L('sip', 'Roll back SIP configuration to a kept revision'),
  'asterisk.status': L('sip', 'Inspect Asterisk', true),
  'asterisk.validate': L('config', 'Validate a candidate Asterisk configuration (nothing is installed)', true),
  'secret.rotate': L('security', 'Rotate the ARI or TURN secret'),
  'vault.key_add': L('security', 'Add a master-key version'),
  'rtc.apply': L('rtc', 'Apply WebRTC and TURN configuration'),
  'rtc.status': L('rtc', 'Inspect WebRTC and TURN', true),
  'backup.configure': L('backup', 'Configure backup schedule and keys'),
  'backup.start': L('backup', 'Create a backup'),
  'backup.verify': L('backup', 'Verify a backup (restore drill)'),
  'backup.restore': L('backup', 'Restore from a backup'),
  'backup.delete': L('backup', 'Delete a backup'),
  'backup.fetch': L('backup', 'Fetch a backup from off-site storage'),
  'backup.index': L('backup', 'Read the backup index', true),
  'backup.hold': L('backup', 'Hold or release a backup (keep until off-site)'),
  'backup.offsite_policy': L('backup', 'Set the off-site policy'),
  'update.configure': L('update', 'Configure the update source'),
  'update.inbox_scan': L('update', 'Scan the update inbox', true),
  'update.stage': L('update', 'Stage a release'),
  'update.apply': L('update', 'Apply a release'),
  'update.rollback': L('update', 'Roll back a release'),
  'releases.index': L('update', 'Read the installed releases', true),
  'firewall.status': L('network', 'Firewall summary', true),
  'firewall.inspect': L('network', 'Inspect the firewall', true),
  'sipguard.apply': L('security', 'Apply the SIP brute-force guard'),
  'sipguard.status': L('security', 'SIP guard status', true),
  'sipguard.ban': L('security', 'Ban or unban an address'),
  'system.discover': L('server', 'Discover server facts', true),
  'system.reboot': L('server', 'Reboot the server'),
  'system.reboot_cancel': L('server', 'Cancel a pending reboot'),
  'service.control': L('server', 'Start, stop or restart a service'),
  'ssh.status': L('security', 'SSH status', true),
  'ssh.login_check': L('security', 'Verify an SSH key login', true),
  'ssh.key_add': L('security', 'Add an SSH key'),
  'ssh.key_remove': L('security', 'Remove an SSH key'),
  'ssh.harden_apply': L('security', 'Apply SSH hardening'),
  'ssh.harden_confirm': L('security', 'Confirm SSH hardening'),
  'ssh.harden_revert': L('security', 'Revert SSH hardening'),
  'ssh.harden_rollback': L('security', 'Automatic SSH hardening rollback'),
  'config.baseline': L('config', 'Record a managed file baseline'),
  'config.restore_baseline': L('config', 'Restore a managed file to its baseline'),
  'config.drift_scan': L('config', 'Scan managed files for drift', true),
  'net.discover': L('network', 'Discover network interfaces and routes', true),
  'net.route_get': L('network', 'Look up the route to an address', true),
  'net.ping': L('network', 'Ping an address', true),
  'net.stage': L('network', 'Stage a network change with timed rollback'),
  'net.confirm': L('network', 'Confirm a staged network change'),
  'net.rollback': L('network', 'Roll back a staged network change'),
  'vpn.status': L('network', 'WireGuard status', true),
};

export function opLabel(op: string): OpLabel {
  return OP_LABELS[op] ?? { label: op, category: 'server', readOnly: false };
}

export function opCatalog(ops: readonly OpName[] | readonly string[]): { op: string; label: string; category: OpCategory; readOnly: boolean }[] {
  return [...new Set(ops)].sort().map((op) => ({ op, ...opLabel(op) }));
}

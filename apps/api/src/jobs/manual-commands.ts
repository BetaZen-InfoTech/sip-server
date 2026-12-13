/**
 * "Manual commands" catalog (UI-14). Typed, copyable, NEVER executed by the application: the owner
 * copies a command into their own SSH session (or a MikroTik terminal). Every entry says where it
 * runs, what a healthy answer looks like and how risky it is. Nothing here contains a secret.
 */

export type CommandRisk = 'read_only' | 'changes_state' | 'disruptive';
export type CommandPlace = 'server_shell' | 'server_root_shell' | 'routeros_terminal';
export type CommandTopic = 'services' | 'logs' | 'network' | 'sip' | 'tls' | 'database' | 'backup' | 'vpn';

export interface ManualCommand {
  id: string;
  topic: CommandTopic;
  title: string;
  command: string;
  runsOn: CommandPlace;
  /** What to expect from a healthy system. */
  expected: string;
  risk: CommandRisk;
  /** Why the owner might need it and which panel page does the same safely. */
  note: string;
  panelAlternative: string | null;
}

const C = (c: ManualCommand): ManualCommand => c;

export const MANUAL_COMMANDS: readonly ManualCommand[] = [
  C({ id: 'svc-status', topic: 'services', title: 'Status of every BetaZen service', command: 'systemctl --no-pager status betazen-api betazen-agent asterisk nginx redis-server fail2ban', runsOn: 'server_shell', expected: 'Each unit shows "active (running)". mongod is listed separately when MongoDB runs on this server.', risk: 'read_only', note: 'First thing to check when a page shows a service as down.', panelAlternative: 'Server page, Services' }),
  C({ id: 'svc-failed', topic: 'services', title: 'List failed units', command: 'systemctl --failed --no-pager', runsOn: 'server_shell', expected: '"0 loaded units listed." on a healthy server.', risk: 'read_only', note: 'Shows units systemd gave up on.', panelAlternative: 'Server page, Services' }),
  C({ id: 'svc-restart-api', topic: 'services', title: 'Restart the panel API', command: 'sudo systemctl restart betazen-api', runsOn: 'server_root_shell', expected: 'No output. The panel is unreachable for a few seconds; running calls are not affected.', risk: 'changes_state', note: 'Only when the panel is unreachable and the agent is not.', panelAlternative: 'Server page, Services (restart)' }),
  C({ id: 'svc-restart-agent', topic: 'services', title: 'Restart the privileged agent', command: 'sudo systemctl restart betazen-agent', runsOn: 'server_root_shell', expected: 'No output. A job in progress is reported as interrupted.', risk: 'changes_state', note: 'When jobs fail with "agent unavailable".', panelAlternative: null }),
  C({ id: 'log-api', topic: 'logs', title: 'Last 200 lines of the panel API log', command: 'sudo journalctl -u betazen-api -n 200 --no-pager', runsOn: 'server_root_shell', expected: 'JSON or text log lines; errors carry a request id that matches the one shown in the panel.', risk: 'read_only', note: 'The panel never shows stack traces; they are only here.', panelAlternative: 'Diagnostics page' }),
  C({ id: 'log-agent', topic: 'logs', title: 'Last 200 lines of the agent log', command: 'sudo journalctl -u betazen-agent -n 200 --no-pager', runsOn: 'server_root_shell', expected: 'One line per accepted or rejected operation.', risk: 'read_only', note: 'Cross-check a job that failed with "rejected by the agent".', panelAlternative: 'Jobs page, job output' }),
  C({ id: 'log-asterisk', topic: 'logs', title: 'Asterisk messages', command: 'sudo tail -n 200 /var/log/asterisk/messages', runsOn: 'server_root_shell', expected: 'Registration, transport and dialplan messages.', risk: 'read_only', note: 'Configuration errors in Asterisk are often only logged here.', panelAlternative: 'Diagnostics page' }),
  C({ id: 'net-listeners', topic: 'network', title: 'Listening ports and their processes', command: 'sudo ss -tulpn', runsOn: 'server_root_shell', expected: 'Public: 22, 80, 443 and the SIP/RTP ports you enabled. MongoDB, Redis, ARI and AMI listen on 127.0.0.1 only.', risk: 'read_only', note: 'A database or ARI port bound to 0.0.0.0 is a security problem.', panelAlternative: 'Server page, Ports' }),
  C({ id: 'net-addr', topic: 'network', title: 'Interfaces and addresses', command: 'ip -br address', runsOn: 'server_shell', expected: 'One line per interface with its state and addresses.', risk: 'read_only', note: 'Shows the public and private addresses the panel reads.', panelAlternative: 'Network page, Interfaces' }),
  C({ id: 'net-route', topic: 'network', title: 'Routing table', command: 'ip route show', runsOn: 'server_shell', expected: 'A default route via your provider gateway; routes for VPN subnets.', risk: 'read_only', note: 'Check before blaming the carrier for missing audio.', panelAlternative: 'Network page, Routes' }),
  C({ id: 'fw-status', topic: 'network', title: 'Firewall rules', command: 'sudo ufw status numbered', runsOn: 'server_root_shell', expected: '"Status: active" and the rules tagged betazen-*.', risk: 'read_only', note: 'Never run "ufw disable" or "ufw reset" on a production server.', panelAlternative: 'Network page, Firewall' }),
  C({ id: 'sip-endpoints', topic: 'sip', title: 'PJSIP endpoints and registrations', command: 'sudo asterisk -rx "pjsip show endpoints"', runsOn: 'server_root_shell', expected: 'Each endpoint with its state (Not in use, In use, Unavailable).', risk: 'read_only', note: 'Unavailable means no device is registered.', panelAlternative: 'SIP page' }),
  C({ id: 'sip-channels', topic: 'sip', title: 'Active calls', command: 'sudo asterisk -rx "core show channels concise"', runsOn: 'server_root_shell', expected: 'No lines when idle; one line per channel during a call.', risk: 'read_only', note: 'Check before a restart or an update.', panelAlternative: 'Calls page' }),
  C({ id: 'sip-validate', topic: 'sip', title: 'Reload the dialplan check (syntax only)', command: 'sudo asterisk -rx "dialplan show"', runsOn: 'server_root_shell', expected: 'The generated contexts appear. Asterisk parses silently: a missing context means a parse error, see the Asterisk log.', risk: 'read_only', note: 'Do not edit generated files by hand; the panel regenerates them.', panelAlternative: 'Configuration Center, validate' }),
  C({ id: 'tls-certs', topic: 'tls', title: 'Certificates on this server', command: 'sudo certbot certificates', runsOn: 'server_root_shell', expected: 'Each certificate with its domains and an expiry date more than 14 days away.', risk: 'read_only', note: 'The panel renews certificates automatically; this only confirms it.', panelAlternative: 'Domains page, Certificates' }),
  C({ id: 'tls-renew-dry', topic: 'tls', title: 'Test certificate renewal without changing anything', command: 'sudo certbot renew --dry-run', runsOn: 'server_root_shell', expected: '"Congratulations, all simulated renewals succeeded". Fails when port 80 is blocked or DNS no longer points here.', risk: 'changes_state', note: 'Uses the Let\'s Encrypt staging service, so it does not use up the production rate limit.', panelAlternative: 'Domains page, Renew' }),
  C({ id: 'nginx-test', topic: 'tls', title: 'Check the web server configuration', command: 'sudo nginx -t', runsOn: 'server_root_shell', expected: '"syntax is ok" and "test is successful".', risk: 'read_only', note: 'Run before any manual change; the panel validates before reloading.', panelAlternative: 'Configuration Center, validate' }),
  C({ id: 'db-ping', topic: 'database', title: 'Is the local database answering?', command: 'sudo systemctl is-active mongod && mongosh --quiet --eval "db.adminCommand({ping:1}).ok"', runsOn: 'server_root_shell', expected: '"active" then "1". Skip this when MongoDB is remote.', risk: 'read_only', note: 'If authentication is required the second command fails; the first still tells you the service state.', panelAlternative: 'Overview page, Database' }),
  C({ id: 'disk', topic: 'backup', title: 'Disk space', command: 'df -h /', runsOn: 'server_shell', expected: 'Use% below 85. Recordings and backups fill the disk first.', risk: 'read_only', note: 'A full disk stops Asterisk recording and fails backups.', panelAlternative: 'Overview page, Disk' }),
  C({ id: 'backup-list', topic: 'backup', title: 'Backups on disk', command: 'sudo ls -lh /var/lib/betazen-backups', runsOn: 'server_root_shell', expected: 'One encrypted archive and one sidecar per backup.', risk: 'read_only', note: 'Archives are encrypted; the panel verifies them with a restore drill.', panelAlternative: 'Backups page' }),
  C({ id: 'vpn-status', topic: 'vpn', title: 'WireGuard peers and handshakes', command: 'sudo wg show', runsOn: 'server_root_shell', expected: 'A "latest handshake" under two minutes ago for every peer that is online. Private keys are never printed.', risk: 'read_only', note: 'No handshake means the peer cannot reach UDP port of this server.', panelAlternative: 'Network page, VPN' }),
  C({ id: 'ros-wg', topic: 'vpn', title: 'MikroTik: WireGuard peer state', command: '/interface wireguard peers print detail', runsOn: 'routeros_terminal', expected: 'The server peer with a recent last-handshake and non-zero rx/tx.', risk: 'read_only', note: 'Run in the MikroTik terminal (Winbox or SSH), not on the server.', panelAlternative: 'Network page, Hardware, MikroTik' }),
  C({ id: 'ros-ping', topic: 'network', title: 'MikroTik: reach the server over the tunnel', command: '/ping count=4 address=10.8.0.1', runsOn: 'routeros_terminal', expected: '4 replies. Replace 10.8.0.1 with the server tunnel address shown on the VPN page.', risk: 'read_only', note: 'The address above is only an example.', panelAlternative: 'Network page, Hardware, connectivity test' }),
];

export const COMMAND_PLACES: Record<CommandPlace, string> = {
  server_shell: 'Server shell (SSH, any user)',
  server_root_shell: 'Server shell (SSH, with sudo)',
  routeros_terminal: 'MikroTik RouterOS terminal',
};

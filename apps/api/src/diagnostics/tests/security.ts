import type { DiagTestDef } from '../catalog';
import { blocked, fail, fixOf, freshSnapshot, isOutcome, pass, skipped, warn } from './helpers';

const SEC = fixOf('Open the Security page.', '#/security', 'runbooks/owner-enrollment');

export const securityTests: DiagTestDef[] = [
  {
    id: 'sec.ssh_hardening',
    category: 'security',
    title: 'SSH hardening',
    critical: true,
    explanation: 'Password logins over SSH must be off and root must not log in with a password.',
    async run(c) {
      const s = await c.ssh();
      const fix = fixOf('Add your SSH key and run the hardening workflow on the SSH page.', '#/ssh', 'runbooks/ssh-keys-and-hardening');
      if (!s) return warn('SSH settings have not been read yet.', fix);
      if (s.passwordAuthentication === 'unknown') return warn('The effective SSH settings cannot be read by the service account.', fixOf('Refresh the SSH status (privileged read).', '#/ssh'));
      if (s.passwordAuthentication !== 'no') return fail('Password login over SSH is allowed.', fix);
      if (s.permitRootLogin === 'yes') return fail('Root can log in with a password.', fix);
      return pass(`PasswordAuthentication no, PermitRootLogin ${s.permitRootLogin}`);
    },
  },
  {
    id: 'sec.email_otp',
    category: 'security',
    title: 'Email OTP',
    critical: true,
    explanation: 'Every new owner login should require a code sent to the owner mailbox.',
    async run(c) {
      const o = await c.emailOtp();
      if (o.active) return pass('email codes are active for sign-in');
      if (!o.smtpConfigured) return blocked('Email codes cannot be activated: SMTP is not configured.', fixOf('Enter the SMTP account on the Alerts page, send a test email, then activate on the Security page.', '#/alerts', 'runbooks/email-otp'));
      return fail('SMTP is available but email codes are not active.', fixOf('Activate email codes on the Security page.', '#/security', 'runbooks/email-otp'));
    },
  },
  {
    id: 'sec.second_factor',
    category: 'security',
    title: 'Second factor',
    critical: false,
    explanation: 'TOTP must be enrolled; security keys are an optional extra.',
    async run(c) {
      if (!(await c.totpEnrolled())) return fail('No authenticator (TOTP) is enrolled.', SEC);
      const keys = await c.keysCount();
      return pass(`TOTP enrolled; ${keys} security key${keys === 1 ? '' : 's'} registered`);
    },
  },
  {
    id: 'sec.recovery_codes',
    category: 'security',
    title: 'Recovery codes',
    critical: false,
    explanation: 'At least three unused offline recovery codes should exist.',
    async run(c) {
      const n = await c.recoveryCodes();
      return n >= 3 ? pass(`${n} unused recovery codes`) : warn(`Only ${n} unused recovery codes remain.`, fixOf('Regenerate the recovery codes and store them offline.', '#/security', 'runbooks/owner-enrollment'));
    },
  },
  {
    id: 'sec.audit_chain',
    category: 'security',
    title: 'Audit log integrity',
    critical: true,
    explanation: 'Recomputes the hash chain of the audit log; a break means entries were altered or removed.',
    async run(c) {
      const r = await c.auditChain();
      return r.ok ? pass(`${r.checked} entries verified`) : fail(`the audit chain is broken at entry ${r.brokenAtId ?? 'unknown'}`, fixOf('Restore the database from a backup and investigate.', '#/audit', 'runbooks/backup-restore'));
    },
  },
  {
    id: 'sec.exposed_ports',
    category: 'security',
    title: 'Exposed ports',
    critical: true,
    explanation: 'Only the expected services may listen on public addresses. Database, Redis, ARI, AMI and internal ports must stay on loopback.',
    async run(c) {
      const s = await freshSnapshot(c);
      if (isOutcome(s)) return s;
      const { trunks, endpoints } = await c.counts();
      const rtc = await c.rtc();
      const rows = c.classify(s.data.listening, { trunks, endpoints, turnEnabled: rtc.enabled, wireguard: s.data.interfaces.some((i) => i.name.startsWith('wg')), rtpRange: [10000, 20000] });
      const bad = rows.filter((r) => !r.expected);
      return bad.length ? fail(`Unexpected listeners: ${bad.slice(0, 6).map((b) => `${b.proto}/${b.port}${b.process ? ` (${b.process})` : ''}`).join(', ')}`, fixOf('Bind the service to 127.0.0.1 or close the port in the firewall.', '#/server', 'runbooks/server-discovery-and-services')) : pass(`${rows.length} listeners, all expected`);
    },
  },
  {
    id: 'sec.firewall',
    category: 'security',
    title: 'Firewall',
    critical: true,
    explanation: 'ufw must be active and deny incoming traffic by default.',
    async run(c) {
      const fw = await c.firewall();
      let active = fw?.active ?? null;
      let def = fw?.defaultIncoming ?? null;
      if (active === null) {
        const s = await freshSnapshot(c);
        if (isOutcome(s)) return s;
        active = s.data.firewall.active;
        def = s.data.firewall.defaultIncoming;
      }
      if (active === false) return fail('The firewall is not active.', fixOf('Enable ufw (re-run the installer or `ufw enable` on the console).', '#/recovery', 'runbooks/recovery-console'));
      if (def && def !== 'deny' && def !== 'reject') return fail(`Default incoming policy is "${def}".`, fixOf('Set the default incoming policy to deny.', '#/recovery'));
      return active ? pass(`ufw active, default incoming ${def ?? 'deny'}`) : warn('The firewall state is unknown.', fixOf('Inspect the firewall on the Recovery page.', '#/recovery'));
    },
  },
  {
    id: 'sec.fail2ban',
    category: 'security',
    title: 'fail2ban',
    critical: false,
    explanation: 'fail2ban bans addresses that keep failing SSH and SIP authentication.',
    async run(c) {
      const s = (await c.serviceStates(['fail2ban'])).fail2ban;
      return s === 'active' ? pass('fail2ban is active') : warn(`fail2ban is ${s ?? 'unknown'}`, fixOf('Start fail2ban from the Server page.', '#/server'));
    },
  },
  {
    id: 'sec.admin_exposure',
    category: 'security',
    title: 'Admin panel exposure',
    critical: false,
    explanation: 'The admin panel should be reachable only through the management VPN or an IP allow-list.',
    async run(c) {
      const vpn = await c.store.db.listCollections({ name: 'vpn_peers' }).toArray();
      if (vpn.length === 0) return warn('The admin panel is reachable from the internet; the management VPN module is not installed yet.', fixOf('Restrict the admin panel to the management VPN when it is available.', '#/vpn', 'runbooks/setup-wizard'));
      const n = await c.store.db.collection('vpn_peers').countDocuments({});
      return n > 0 ? pass(`${n} VPN peers configured`) : warn('No management VPN peer exists; the admin panel is reachable from the internet.', fixOf('Create a management VPN peer.', '#/vpn'));
    },
  },
  {
    id: 'sec.updates',
    category: 'security',
    title: 'Automatic updates',
    critical: false,
    explanation: 'Unattended security updates should be enabled; a pending reboot should not stay open for long.',
    async run(c) {
      const s = await freshSnapshot(c);
      if (isOutcome(s)) return s;
      const uu = s.data.services.find((x) => x.unit.replace(/\.service$/, '') === 'unattended-upgrades');
      if (!uu) return warn('Unattended upgrades could not be confirmed.', fixOf('Install and enable unattended-upgrades.', '#/server'));
      if (uu.enabled !== 'enabled' && uu.active !== 'active') return warn('Unattended upgrades are not enabled.', fixOf('Enable unattended-upgrades.', '#/server'));
      return s.data.rebootRequired ? warn('Updates are installed but a reboot is required.', fixOf('Schedule a reboot in a quiet period.', '#/server', 'runbooks/reboot')) : pass('unattended upgrades enabled, no reboot pending');
    },
  },
  {
    id: 'sec.config_drift',
    category: 'security',
    title: 'Configuration drift',
    critical: false,
    explanation: 'Managed configuration files must match their recorded baseline.',
    async run(c) {
      const d = await c.drift();
      if (!d || !d.scannedAt) return skipped('no drift scan has run yet');
      return d.drifted + d.missing === 0 ? pass('all managed files match their baseline') : warn(`${d.drifted} drifted and ${d.missing} missing managed files.`, fixOf('Review the Configuration Center drift tab.', '#/config', 'runbooks/configuration-center'));
    },
  },
];

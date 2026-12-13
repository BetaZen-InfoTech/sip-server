import type { DiagTestDef } from '../catalog';
import { TLS_PORT_BY_ROLE } from '../../domains/domain-roles';
import { blocked, fail, fixOf, pass, tlsVerified, warn } from './helpers';

const TLS_FIX = fixOf('Activate a production certificate on the Domains page.', '#/domains', 'runbooks/tls');

export const certTests: DiagTestDef[] = [
  {
    id: 'cert.admin_served',
    category: 'certificate',
    title: 'Admin certificate served',
    critical: true,
    explanation: 'Connects to the local HTTPS port with the admin hostname and verifies the chain and the hostname, exactly as a browser would.',
    async run(c) {
      const host = await c.adminHost();
      if (!host) return blocked('No admin hostname is active.', TLS_FIX);
      const r = await tlsVerified('127.0.0.1', 443, host, 5000);
      if (!r.authorized) return fail(`The served certificate is not trusted for ${host}: ${r.error}`, TLS_FIX);
      const san = r.san ?? '';
      const matches = san.split(',').some((p) => {
        const n = p.trim().replace(/^DNS:/, '').toLowerCase();
        return n === host.toLowerCase() || (n.startsWith('*.') && host.toLowerCase().endsWith(n.slice(1)) && host.split('.').length === n.split('.').length);
      });
      return matches ? pass(`trusted certificate for ${host}${r.issuer ? ` issued by ${r.issuer}` : ''}`) : fail(`The certificate does not list ${host}.`, TLS_FIX);
    },
  },
  {
    id: 'cert.expiry',
    category: 'certificate',
    title: 'Certificate expiry',
    critical: true,
    explanation: 'Certificates are renewed automatically; fewer than 14 days left means renewal is failing.',
    async run(c) {
      const host = await c.adminHost();
      if (!host) return blocked('No admin hostname is active.', TLS_FIX);
      const r = await tlsVerified('127.0.0.1', 443, host, 5000);
      if (r.daysLeft === null) return fail(`No certificate could be read for ${host}.`, TLS_FIX);
      if (r.daysLeft < 14) return fail(`The certificate expires in ${r.daysLeft} days; renewal is not working.`, fixOf('Check certbot.timer and the DNS records; renew from the Domains page.', '#/domains', 'runbooks/tls'));
      if (r.daysLeft < 30) return warn(`The certificate expires in ${r.daysLeft} days.`, TLS_FIX);
      return pass(`${r.daysLeft} days left`);
    },
  },
  {
    id: 'cert.turn_tls',
    category: 'certificate',
    title: 'TURN TLS certificate',
    critical: false,
    explanation: 'When TURN over TLS (port 5349) is enabled its certificate must be valid for the TURN hostname.',
    async run(c) {
      const rtc = await c.rtc();
      if (!rtc.enabled || !rtc.turnTls) return { status: 'skipped', evidence: 'TURN over TLS is not enabled' };
      const host = await c.turnTlsHost();
      if (!host) return fail('TURN TLS is enabled but no TLS hostname is configured.', fixOf('Set the TURN hostname on the WebRTC page.', '#/webrtc'));
      const r = await tlsVerified('127.0.0.1', 5349, host, 5000);
      return r.authorized ? pass(`trusted TURN TLS certificate for ${host}`) : fail(`TURN TLS certificate problem: ${r.error}`, fixOf('Re-apply the WebRTC settings after the certificate is issued.', '#/webrtc', 'runbooks/tls'));
    },
  },
  {
    id: 'cert.sip_tls',
    category: 'certificate',
    title: 'SIP TLS certificate (port 5061)',
    critical: false,
    explanation: 'Every enabled SIP hostname (sip, sip-meta) must present a trusted certificate that covers its name on the SIP TLS port, exactly as a SIP phone or Meta checks it. Only this server (127.0.0.1) is contacted, with the saved hostname as the TLS server name.',
    async run(c) {
      const hosts = (await c.hosts()).filter((h) => (h.role === 'sip' || h.role === 'sip-meta') && h.enabled && h.fqdn);
      if (!hosts.length) return { status: 'skipped', evidence: 'no SIP hostname is enabled' };
      const bad: string[] = [];
      const idle: string[] = [];
      const good: string[] = [];
      for (const h of hosts) {
        const r = await tlsVerified('127.0.0.1', 5061, h.fqdn!, 5000);
        if (r.authorized) good.push(`${h.fqdn} (${r.daysLeft} days left)`);
        else if (r.daysLeft === null) idle.push(`${h.fqdn}: ${r.error ?? 'no certificate'}`);
        else bad.push(`${h.fqdn}: ${r.error}`);
      }
      const fix = fixOf('Issue the certificate for the SIP hostname and apply the SIP settings so Asterisk loads it.', '#/domains', 'runbooks/tls');
      if (bad.length) return fail(`SIP TLS certificate problem: ${bad.join('; ')}`, fix);
      if (idle.length) return warn(`Nothing answers TLS on port 5061 for: ${idle.join('; ')}. SIP over TLS is not usable until it is set up.`, fix);
      return pass(`trusted: ${good.join(', ')}`);
    },
  },
  {
    id: 'cert.hosts_expiry',
    category: 'certificate',
    title: 'Certificate expiry of every service hostname',
    critical: false,
    explanation: 'Reads the validity end of the certificate each enabled role hostname serves on its own port (443, 5061, 5349), contacting this server only. A hostname whose service is not set up (nothing answers) is listed, not alarmed.',
    async run(c) {
      const rtc = await c.rtc();
      const hosts = (await c.hosts()).filter((h) => h.enabled && h.fqdn && TLS_PORT_BY_ROLE[h.role] !== undefined && (h.role !== 'turn' || (rtc.enabled && rtc.turnTls)));
      if (!hosts.length) return { status: 'skipped', evidence: 'no hostname with a TLS service is enabled' };
      const critical: string[] = [];
      const soon: string[] = [];
      const ok: string[] = [];
      const idle: string[] = [];
      for (const h of hosts) {
        const r = await tlsVerified('127.0.0.1', TLS_PORT_BY_ROLE[h.role]!, h.fqdn!, 5000);
        if (r.daysLeft === null) idle.push(h.fqdn!);
        else if (r.daysLeft < 14) critical.push(`${h.fqdn} ${r.daysLeft} d`);
        else if (r.daysLeft < 30) soon.push(`${h.fqdn} ${r.daysLeft} d`);
        else ok.push(`${h.fqdn} ${r.daysLeft} d`);
      }
      const fix = fixOf('Check certbot.timer and the DNS records; use "Renew now" on the Domains page.', '#/domains', 'runbooks/tls');
      const note = idle.length ? ` Not serving TLS yet: ${idle.join(', ')}.` : '';
      if (critical.length) return fail(`Expires in under 14 days: ${critical.join(', ')}; renewal is not working.${note}`, fix);
      if (soon.length) return warn(`Expires within 30 days: ${soon.join(', ')}.${note}`, fix);
      if (!ok.length) return { status: 'skipped', evidence: `no hostname serves a certificate yet.${note}` };
      return pass(`${ok.join(', ')}.${note}`);
    },
  },
];

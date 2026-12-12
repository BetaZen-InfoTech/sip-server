import type { DiagTestDef } from '../catalog';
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
];

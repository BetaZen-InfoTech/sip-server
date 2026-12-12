import { lookup } from 'node:dns/promises';
import type { DiagTestDef } from '../catalog';
import { REFRESH_DISCOVERY, blocked, fail, fixOf, freshSnapshot, isOutcome, pass, tlsVerified, warn } from './helpers';

const LE = 'acme-v02.api.letsencrypt.org';

export const networkTests: DiagTestDef[] = [
  {
    id: 'net.default_route',
    category: 'network',
    title: 'Default route',
    critical: true,
    explanation: 'The server needs a default route to reach DNS, certificate authorities and SIP providers.',
    async run(c) {
      let out: string;
      try {
        out = await c.exec('ip', ['-j', 'route', 'show', 'default']);
      } catch {
        return warn('The routing table could not be read from the service account.', fixOf('Check the server network on the Server page.', '#/server'));
      }
      try {
        const routes = JSON.parse(out) as { dst?: string; gateway?: string; dev?: string }[];
        const r = routes.find((x) => x.dst === 'default');
        return r ? pass(`default route via ${r.gateway ?? 'link'} on ${r.dev ?? 'unknown'}`) : fail('No default route is configured.', fixOf('Fix the network configuration at the provider or in netplan.', '#/server', 'runbooks/vps-bootstrap'));
      } catch {
        return warn('The routing table output could not be parsed.');
      }
    },
  },
  {
    id: 'net.public_ip',
    category: 'network',
    title: 'Public IPv4 address',
    critical: false,
    explanation: 'Compares the public address used for DNS with the addresses on this server. A difference means NAT, which SIP and WebRTC media do not support without extra settings.',
    async run(c) {
      const ip = await c.publicIpv4();
      if (!ip) return blocked('No public IPv4 address is known yet.', fixOf('Detect or enter the public IP on the Domains page.', '#/domains', 'runbooks/dns'));
      const snap = await freshSnapshot(c);
      if (isOutcome(snap)) return { ...snap, evidence: `Public IPv4 ${ip}. ${snap.evidence}` };
      const onIface = snap.data.interfaces.some((i) => i.addresses.some((a) => a.address === ip));
      return onIface ? pass(`${ip} is configured on a network interface`) : warn(`${ip} is not on any interface of this server: it is behind NAT (provider 1:1 NAT or a router).`, fixOf('Open the SIP and RTP ports through the NAT and set the external address, or ask the provider for a directly attached address.', '#/server', 'runbooks/vps-bootstrap'));
    },
  },
  {
    id: 'net.dns_resolver',
    category: 'network',
    title: 'System DNS resolver',
    critical: true,
    explanation: 'The system resolver must answer; certificate renewal, SMTP and webhooks depend on it.',
    async run(c) {
      const name = c.opts.resolverName ?? LE;
      try {
        const r = await Promise.race([lookup(name), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out')), 4000))]);
        return pass(`${name} resolved to ${r.address}`);
      } catch (e) {
        return fail(`${name} could not be resolved: ${e instanceof Error ? e.message : 'error'}`, fixOf('Check /etc/resolv.conf or systemd-resolved on the server.', '#/server'));
      }
    },
  },
  {
    id: 'net.outbound_https',
    category: 'network',
    title: 'Outbound HTTPS',
    critical: false,
    explanation: 'Opens a verified TLS connection to the Let\'s Encrypt API (a fixed host) to prove outbound HTTPS and the trust store work.',
    async run(c) {
      const t = c.opts.outboundProbe ?? { host: LE, port: 443 };
      const r = await tlsVerified(t.host, t.port, t.host, 6000);
      return r.authorized ? pass(`verified TLS connection to ${t.host}:${t.port}`) : fail(`TLS to ${t.host}:${t.port} failed: ${r.error}`, fixOf('Check the provider firewall for outbound 443 and the system clock.', '#/server'));
    },
  },
  {
    id: 'net.time_sync',
    category: 'network',
    title: 'Time synchronization',
    critical: true,
    explanation: 'TOTP codes, certificates, signed webhooks and billing need a correct clock.',
    async run(c) {
      try {
        const out = (await c.exec('timedatectl', ['show', '-p', 'NTPSynchronized', '--value'])).trim();
        if (out === 'yes') return pass('the clock is synchronized (timedatectl)');
        if (out === 'no') return fail('The clock is not synchronized.', fixOf('Restart the time service from the Server page (systemd-timesyncd).', '#/server'));
      } catch {
        /* fall through to the snapshot */
      }
      const snap = await freshSnapshot(c);
      if (isOutcome(snap)) return snap;
      return snap.data.time.ntpSynchronized === true ? pass('the clock is synchronized (discovery snapshot)') : snap.data.time.ntpSynchronized === false ? fail('The clock is not synchronized.', fixOf('Restart the time service from the Server page.', '#/server')) : warn('Synchronization state is unknown.', REFRESH_DISCOVERY);
    },
  },
];

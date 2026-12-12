import type { DiagTestDef } from '../catalog';
import { blocked, fail, fixOf, pass, warn } from './helpers';

export const dnsTests: DiagTestDef[] = [
  {
    id: 'dns.hostnames',
    category: 'dns',
    title: 'Hostnames point at this server',
    critical: false,
    explanation: 'Uses the last DNS check of the Domains page: every enabled hostname must resolve to this server without an HTTP proxy.',
    async run(c) {
      const hosts = (await c.hosts()).filter((h) => h.enabled && h.fqdn);
      if (hosts.length === 0) return blocked('No domain is configured.', fixOf('Save a base domain on the Domains page.', '#/domains', 'runbooks/dns'));
      const bad = hosts.filter((h) => h.dnsStatus !== 'ok');
      if (bad.length === 0) return pass(`${hosts.length} enabled hostnames resolve correctly`);
      const unknown = bad.every((h) => h.dnsStatus === 'unknown');
      const text = bad.slice(0, 5).map((h) => `${h.fqdn} (${h.dnsStatus})`).join(', ');
      const fix = fixOf('Create the missing DNS records at your DNS provider and run the DNS check.', '#/domains', 'runbooks/dns');
      return unknown ? warn(`DNS has not been checked yet for: ${text}`, fix) : fail(`${bad.length} of ${hosts.length} hostnames are wrong: ${text}`, fix);
    },
  },
];

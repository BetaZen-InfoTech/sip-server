import { Resolver } from 'node:dns/promises';
import { parseIpv4 } from './cidr';

/** The address this server's internet traffic leaves with, as seen by an external resolver (3 s timeout, IPv4 only). */
export async function defaultNatProbe(): Promise<string | null> {
  const r = new Resolver({ timeout: 3000, tries: 1 });
  r.setServers(['208.67.222.222']);
  const ips = await r.resolve4('myip.opendns.com');
  const ip = ips[0] ?? null;
  return ip && parseIpv4(ip) !== null ? ip : null;
}

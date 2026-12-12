import { NetError } from '../contracts';
import { parseCidr } from '../core/cidr';

export interface NetplanInput {
  ifname: string;
  addresses: string[];
  routes?: { to: string; via: string }[];
}

/**
 * Secondary host addresses are never applied automatically (ADR-68). This file is for the owner to
 * copy to the server and test with `netplan try`, which rolls back on its own.
 */
export function renderNetplanSecondary(i: NetplanInput): { yaml: string; steps: string[] } {
  if (!/^[a-z][a-z0-9._-]{0,14}$/.test(i.ifname)) throw new NetError('validation_failed', 'invalid interface name');
  if (!i.addresses.length || i.addresses.length > 8) throw new NetError('validation_failed', '1 to 8 addresses');
  const addrs = i.addresses.map((a) => {
    const p = parseCidr(a, { strict: false });
    if (!p || /\/(0|1|2|3|4|5|6|7)$/.test(a)) throw new NetError('cidr_invalid', `invalid address ${a}`);
    return a;
  });
  const routes = (i.routes ?? []).map((r) => {
    const to = parseCidr(r.to);
    const via = parseCidr(r.via, { allowHost: true });
    if (!to || !via || via.prefix !== 32) throw new NetError('cidr_invalid', `invalid route ${r.to} via ${r.via}`);
    if (to.cidr === '0.0.0.0/0') throw new NetError('validation_failed', 'a default route is never generated (ADR-68)');
    return { to: to.cidr, via: via.network };
  });
  const L = [
    '# BetaZen SIP Controller - secondary address file (NOT applied automatically)',
    '# Copy to /etc/netplan/90-betazen-secondary.yaml on the VPS, then run: sudo netplan try',
    'network:',
    '  version: 2',
    '  ethernets:',
    `    ${i.ifname}:`,
    '      addresses:',
    ...addrs.map((a) => `        - ${a}`),
  ];
  if (routes.length) {
    L.push('      routes:');
    for (const r of routes) L.push(`        - to: ${r.to}`, `          via: ${r.via}`);
  }
  L.push('');
  const steps = [
    'Runs on the VPS over SSH (not in the panel). Keep your current SSH session open.',
    'sudo cp 90-betazen-secondary.yaml /etc/netplan/90-betazen-secondary.yaml',
    'sudo chmod 600 /etc/netplan/90-betazen-secondary.yaml',
    'sudo netplan try   # press Enter within 120 seconds to keep it, otherwise netplan reverts by itself',
    'Then run network discovery in the panel to record the new addresses.',
  ];
  return { yaml: L.join('\n'), steps };
}

import { NetError } from '../contracts';
import type { DeviceDoc } from '../hardware/hardware-model';
import { handoffVlan, carrierCidrs, type HandoffDoc } from '../hardware/handoff-model';
import { Rsc, q } from './rsc-builder';

export interface RouterInput {
  device: DeviceDoc;
  /** Activated handoffs attached to this router (router.device_id = device id). */
  handoffs: HandoffDoc[];
  revision: number;
  filename?: string;
  /** VPS side of the office tunnel. */
  vpsTunnelIp: string;
  routerTunnelIp: string;
  tunnelPrefix: number;
  vpsPublicKey: string | null;
  vpsEndpointHost: string | null;
  vpsListenPort: number;
  /** Listen port of the router's own WireGuard interface. */
  routerListenPort?: number;
  /** Include the VPS tunnel IP on tcp/8729 (read-only API-SSL verification). */
  allowApiFromVps?: boolean;
  /** Secret-bearing variant: the PSK is a {{SECRET:psk}} placeholder in the result. */
  psk?: boolean;
}

export interface RouterPlan {
  vlanInterfaces: { name: string; port: string; vlanId: number; address: string; operator: string }[];
  routes: { dst: string; gateway: string }[];
  wg: { name: string; address: string; listenPort: number; peerPublicKey: string | null; allowed: string };
}

export const WG_IF = 'wg-betazen';

const vlanName = (h: HandoffDoc) => `vlan${handoffVlan(h)}-${h.operator}`;

function activeHandoffs(i: RouterInput): HandoffDoc[] {
  const mine = i.handoffs.filter((h) => h.router?.device_id === i.device._id && h.activated);
  for (const h of mine) {
    const c = h.carrier;
    if (!c.customerIp || !c.prefix || !c.gateway || !c.signallingCidrs.length || !c.mediaCidrs.length || h.transport_port === null || handoffVlan(h) === null || !h.router) {
      throw new NetError('carrier_fields_missing', `handoff ${h.label} is missing carrier or owner fields; complete it before generating the router file`);
    }
  }
  return mine.sort((a, b) => a.label.localeCompare(b.label));
}

export function buildRouterPlan(i: RouterInput): RouterPlan {
  const hs = activeHandoffs(i);
  return {
    vlanInterfaces: hs.map((h) => ({ name: vlanName(h), port: h.router!.port, vlanId: handoffVlan(h)!, address: `${h.carrier.customerIp}/${h.carrier.prefix}`, operator: h.operator })),
    routes: hs.flatMap((h) => carrierCidrs(h).map((dst) => ({ dst, gateway: h.carrier.gateway! }))),
    wg: { name: WG_IF, address: `${i.routerTunnelIp}/${i.tunnelPrefix}`, listenPort: i.routerListenPort ?? 13231, peerPublicKey: i.vpsPublicKey, allowed: `${i.vpsTunnelIp}/32` },
  };
}

const head = (i: RouterInput, profile: string, title: string, extraNotes: string[] = []) => ({
  profile,
  title,
  device: `${q.label(i.device.label)} (${i.device.model})`,
  revision: i.revision,
  filename: i.filename ?? `${profile}-${q.label(i.device.label).replace(/ /g, '_')}.rsc`,
  extraNotes,
});

/** VLAN interfaces, customer IPs, carrier routes and NAT between the carrier VLANs and the VPS tunnel address (ADR-71). */
export function generateCcr2004Base(i: RouterInput): string {
  const hs = activeHandoffs(i);
  if (!hs.length) throw new NetError('validation_failed', 'no activated handoff is attached to this router; activate a handoff first');
  const vps = q.ip(i.vpsTunnelIp);
  const r = new Rsc(head(i, 'ccr2004-base', 'VLAN interfaces, carrier routes and NAT to the VPS tunnel address', ['No default route is touched. No SIP ALG is configured: disable it in /ip/firewall/service-port if enabled.']));
  for (const h of hs) {
    const c = h.carrier;
    const op = q.name(h.operator);
    const vid = handoffVlan(h)!;
    const ifn = vlanName(h);
    const cust = q.ip(c.customerIp!);
    const gw = q.ip(c.gateway!);
    const tp = h.transport_port!;
    r.section(`Handoff ${q.label(h.label)} (${h.operator}), VLAN ${vid}`);
    r.ensure('/interface/vlan', `name=${q.s(ifn)}`, `name=${ifn} vlan-id=${q.int(vid, 1, 4094)} interface=${q.name(h.router!.port)}`, `vlan-id=${vid} interface=${h.router!.port}`, `vlan-${op}`);
    r.ensure('/ip/address', `interface=${q.s(ifn)} address=${q.s(`${cust}/${q.int(c.prefix!, 8, 30)}`)}`, `interface=${ifn} address=${cust}/${c.prefix}`, undefined, `addr-${op}`);
    c.signallingCidrs.forEach((cidr, n) => r.ensure('/ip/firewall/address-list', `list=${q.s(`bz-${op}-sig`)} address=${q.s(q.cidr(cidr))}`, `list=bz-${op}-sig address=${cidr}`, undefined, `sig-${op}-${n}`));
    c.mediaCidrs.forEach((cidr, n) => r.ensure('/ip/firewall/address-list', `list=${q.s(`bz-${op}-media`)} address=${q.s(q.cidr(cidr))}`, `list=bz-${op}-media address=${cidr}`, undefined, `media-${op}-${n}`));
    carrierCidrs(h).forEach((cidr, n) => r.ensure('/ip/route', `dst-address=${q.s(q.cidr(cidr))} gateway=${q.s(gw)}`, `dst-address=${cidr} gateway=${gw}`, undefined, `route-${op}-${n}`));
    r.ensure(
      '/ip/firewall/nat',
      `chain="srcnat" src-address=${q.s(vps)} out-interface=${q.s(ifn)} action="src-nat"`,
      `chain=srcnat src-address=${vps} out-interface=${ifn} action=src-nat to-addresses=${cust}`,
      `to-addresses=${cust}`,
      `snat-${op}`,
      { top: true },
    );
    r.ensure(
      '/ip/firewall/nat',
      `chain="dstnat" protocol="udp" dst-port="5060" in-interface=${q.s(ifn)} src-address-list=${q.s(`bz-${op}-sig`)}`,
      `chain=dstnat protocol=udp dst-port=5060 in-interface=${ifn} src-address-list=bz-${op}-sig dst-address=${cust} action=dst-nat to-addresses=${vps} to-ports=${q.int(tp, 5071, 5079)}`,
      `to-addresses=${vps} to-ports=${tp}`,
      `dnat-sip-${op}`,
      { top: true },
    );
    r.ensure(
      '/ip/firewall/nat',
      `chain="dstnat" protocol="udp" dst-port="10000-20000" in-interface=${q.s(ifn)} src-address-list=${q.s(`bz-${op}-media`)}`,
      `chain=dstnat protocol=udp dst-port=10000-20000 in-interface=${ifn} src-address-list=bz-${op}-media dst-address=${cust} action=dst-nat to-addresses=${vps}`,
      `to-addresses=${vps}`,
      `dnat-rtp-${op}`,
      { top: true },
    );
  }
  return r.render();
}

/** The router end of the office tunnel. RouterOS creates its own private key. */
export function generateCcr2004Wireguard(i: RouterInput): string {
  if (!i.vpsPublicKey) throw new NetError('vpn_not_configured', 'the office VPN interface has no public key yet: enable it and apply the VPN first');
  if (!i.vpsEndpointHost) throw new NetError('vpn_not_configured', 'the VPS public address is unknown: set the endpoint of the office VPN interface');
  const plan = buildRouterPlan({ ...i, handoffs: [] });
  const r = new Rsc(head(i, 'ccr2004-wireguard', 'Office WireGuard tunnel to the BetaZen server', i.psk ? ['This file contains a pre-shared key. It was shown once, so do not store it.'] : []));
  const lp = q.int(plan.wg.listenPort, 1024, 65535);
  r.section('Tunnel interface');
  r.ensure('/interface/wireguard', `name=${q.s(WG_IF)}`, `name=${WG_IF} listen-port=${lp} mtu=1420`, `listen-port=${lp}`, 'wg');
  r.ensure('/ip/address', `interface=${q.s(WG_IF)} address=${q.s(q.cidr(plan.wg.address))}`, `interface=${WG_IF} address=${plan.wg.address}`, undefined, 'wg-addr');
  r.section('Peer: the BetaZen server (office interface)');
  const psk = i.psk ? ' preshared-key="PSKPLACEHOLDER"' : '';
  const peerArgs = `endpoint-address=${q.host(i.vpsEndpointHost)} endpoint-port=${q.int(i.vpsListenPort, 1024, 65535)} allowed-address=${q.cidr(plan.wg.allowed)} persistent-keepalive=25s`;
  r.ensure('/interface/wireguard/peers', `interface=${q.s(WG_IF)} public-key=${q.s(q.key(i.vpsPublicKey))}`, `interface=${WG_IF} public-key=${q.key(i.vpsPublicKey)} ${peerArgs}${psk}`, `${peerArgs}${psk}`, 'peer');
  r.section('Next');
  r.put('Run /interface/wireguard/print and copy the public key of wg-betazen into the BetaZen panel (VPN Manager, office router peer).');
  const out = r.render();
  return i.psk ? out.split('PSKPLACEHOLDER').join('{{SECRET:psk}}') : out;
}

/** Router firewall: protects the router and keeps carrier VLANs apart. Rules go to the top, in order. */
export function generateCcr2004Firewall(i: RouterInput): string {
  const hs = activeHandoffs(i);
  const plan = buildRouterPlan(i);
  const r = new Rsc(head(i, 'ccr2004-firewall', 'Router firewall for the carrier VLANs and the office tunnel', ['Rules are inserted at the top of the chains, in the order shown by /ip/firewall/filter/print.']));
  r.section('Interface and address lists');
  r.ensure('/interface/list', 'name="bz-carrier-vlans"', 'name=bz-carrier-vlans', undefined, 'list');
  for (const v of plan.vlanInterfaces) r.ensure('/interface/list/member', `list="bz-carrier-vlans" interface=${q.s(v.name)}`, `list=bz-carrier-vlans interface=${v.name}`, undefined, `member-${v.name}`.slice(0, 32));
  if (hs.length === 0) r.comment('No activated handoff is attached to this router yet: only the tunnel rules are generated.');
  const vps = q.ip(i.vpsTunnelIp);
  const rules: { key: string; find: string; add: string }[] = [
    { key: 'in-established', find: 'chain="input" connection-state="established,related,untracked" action="accept"', add: 'chain=input connection-state=established,related,untracked action=accept' },
    { key: 'in-wg-from-vps', find: `chain="input" protocol="udp" dst-port="${q.int(plan.wg.listenPort, 1024, 65535)}" action="accept"`, add: `chain=input protocol=udp dst-port=${plan.wg.listenPort} action=accept` },
    ...(i.allowApiFromVps ? [{ key: 'in-api-vps', find: `chain="input" protocol="tcp" dst-port="8729" src-address=${q.s(vps)} action="accept"`, add: `chain=input protocol=tcp dst-port=8729 src-address=${vps} action=accept` }] : []),
    { key: 'in-drop-carrier', find: 'chain="input" in-interface-list="bz-carrier-vlans" action="drop"', add: 'chain=input in-interface-list=bz-carrier-vlans action=drop' },
    { key: 'fwd-wg-to-carrier', find: `chain="forward" in-interface=${q.s(WG_IF)} out-interface-list="bz-carrier-vlans" action="accept"`, add: `chain=forward in-interface=${WG_IF} out-interface-list=bz-carrier-vlans action=accept` },
    { key: 'fwd-carrier-dnat', find: `chain="forward" in-interface-list="bz-carrier-vlans" out-interface=${q.s(WG_IF)} connection-nat-state="dstnat" action="accept"`, add: `chain=forward in-interface-list=bz-carrier-vlans out-interface=${WG_IF} connection-nat-state=dstnat action=accept` },
    { key: 'fwd-carrier-established', find: `chain="forward" in-interface-list="bz-carrier-vlans" connection-state="established,related" action="accept"`, add: 'chain=forward in-interface-list=bz-carrier-vlans connection-state=established,related action=accept' },
    { key: 'fwd-drop-carrier-carrier', find: 'chain="forward" in-interface-list="bz-carrier-vlans" out-interface-list="bz-carrier-vlans" action="drop"', add: 'chain=forward in-interface-list=bz-carrier-vlans out-interface-list=bz-carrier-vlans action=drop' },
    { key: 'fwd-drop-carrier-other', find: 'chain="forward" in-interface-list="bz-carrier-vlans" action="drop"', add: 'chain=forward in-interface-list=bz-carrier-vlans action=drop' },
  ];
  r.section('Filter rules (reverse insertion keeps the order listed here)');
  for (const rule of [...rules].reverse()) r.ensure('/ip/firewall/filter', rule.find, rule.add, undefined, rule.key, { top: true });
  return r.render();
}

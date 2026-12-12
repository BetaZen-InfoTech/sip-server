import { Rsc } from '../routeros/rsc-builder';

export interface ClientConfigInput {
  peerName: string;
  peerAddress: string;
  serverPublicKey: string;
  serverTunnelIp: string;
  endpoint: string;
  mtu: number | null;
  keepalive: number | null;
  /** true: the private key and PSK are placeholders replaced from the vault at download time. */
  withPrivateKey: boolean;
  psk: boolean;
  /** Text shown instead of a private key when the device generated its own. */
  privateKeyPlaceholder?: string;
}

/** WireGuard client file. Routes only the server tunnel address (never a full tunnel). */
export function renderClientConf(i: ClientConfigInput): string {
  const L = [
    `# BetaZen SIP Controller - WireGuard client "${i.peerName}"`,
    '# Import in the WireGuard app (Add tunnel from file) or save as /etc/wireguard/<name>.conf on Linux.',
    '# This file routes only the BetaZen server tunnel address, not all of your traffic.',
    '',
    '[Interface]',
    i.withPrivateKey ? 'PrivateKey = {{SECRET:privateKey}}' : `PrivateKey = ${i.privateKeyPlaceholder ?? '<paste the private key your WireGuard app generated for this tunnel>'}`,
    `Address = ${i.peerAddress}/32`,
  ];
  if (i.mtu) L.push(`MTU = ${i.mtu}`);
  L.push('', '[Peer]', `PublicKey = ${i.serverPublicKey}`);
  if (i.psk) L.push(i.withPrivateKey ? 'PresharedKey = {{SECRET:psk}}' : 'PresharedKey = <the pre-shared key shown once when the peer was created>');
  L.push(`Endpoint = ${i.endpoint}`, `AllowedIPs = ${i.serverTunnelIp}/32`, `PersistentKeepalive = ${i.keepalive ?? 25}`, '');
  return L.join('\n');
}

/** [Peer] block only: nothing secret. */
export function renderClientSnippet(i: ClientConfigInput): string {
  return [
    `# BetaZen SIP Controller - peer block for "${i.peerName}" (no private key)`,
    `# Your tunnel address: ${i.peerAddress}/32`,
    '[Peer]',
    `PublicKey = ${i.serverPublicKey}`,
    `Endpoint = ${i.endpoint}`,
    `AllowedIPs = ${i.serverTunnelIp}/32`,
    `PersistentKeepalive = ${i.keepalive ?? 25}`,
    '',
  ].join('\n');
}

export function renderLinuxSetupScript(i: ClientConfigInput, ifname: string): string {
  return [
    '#!/usr/bin/env bash',
    `# BetaZen SIP Controller - Linux setup for "${i.peerName}". Runs on the Linux machine, as root (sudo bash <file>).`,
    'set -euo pipefail',
    'command -v wg >/dev/null || { echo "Install wireguard-tools first (for example: apt install wireguard-tools)"; exit 1; }',
    `IF=${ifname.replace(/[^a-z0-9-]/g, '')}`,
    'umask 077',
    'KEY=$(wg genkey)',
    'PUB=$(printf %s "$KEY" | wg pubkey)',
    'cat > "/etc/wireguard/$IF.conf" <<CONF',
    '[Interface]',
    'PrivateKey = $KEY',
    `Address = ${i.peerAddress}/32`,
    '',
    '[Peer]',
    `PublicKey = ${i.serverPublicKey}`,
    `Endpoint = ${i.endpoint}`,
    `AllowedIPs = ${i.serverTunnelIp}/32`,
    `PersistentKeepalive = ${i.keepalive ?? 25}`,
    'CONF',
    'echo "Public key of this machine (enter it in the BetaZen panel when the peer asks for it):"',
    'echo "$PUB"',
    'echo "Then: systemctl enable --now wg-quick@$IF"',
    '',
  ].join('\n');
}

/** RouterOS side of an office tunnel peer (no private key: RouterOS makes its own). */
export function renderRouterosPeer(i: { peerAddress: string; serverPublicKey: string; serverHost: string; serverPort: number; serverTunnelIp: string; prefix: number; localListenPort: number }): string {
  const r = new Rsc({ profile: 'wireguard-peer', title: 'WireGuard peer for the BetaZen server', device: 'RouterOS device', revision: 1 });
  r.section('Tunnel interface (RouterOS generates its own private key)');
  r.ensure('/interface/wireguard', 'name="wg-betazen"', `name=wg-betazen listen-port=${i.localListenPort} mtu=1420`, undefined, 'wg');
  r.ensure('/ip/address', `interface="wg-betazen" address="${i.peerAddress}/${i.prefix}"`, `interface=wg-betazen address=${i.peerAddress}/${i.prefix}`, undefined, 'wg-addr');
  r.section('Peer: the BetaZen server');
  r.ensure(
    '/interface/wireguard/peers',
    `interface="wg-betazen" public-key="${i.serverPublicKey}"`,
    `interface=wg-betazen public-key="${i.serverPublicKey}" endpoint-address=${i.serverHost} endpoint-port=${i.serverPort} allowed-address=${i.serverTunnelIp}/32 persistent-keepalive=25s`,
    undefined,
    'peer',
  );
  r.put('Run /interface/wireguard/print and enter the public key of wg-betazen in the BetaZen panel.');
  return r.render();
}

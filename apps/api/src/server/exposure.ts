import type { DiscoveryFile } from './ops-files';

/**
 * Which listening sockets are expected on this single-server installation (ADR-76). Used by the
 * Server page and by the diagnostics test `sec.exposed_ports`: an unexpected listener on a
 * non-loopback address is reported with the risk it carries.
 */
export interface ExposureContext {
  /** Configured trunks and SIP endpoints (SIP ports are expected only when something uses them). */
  trunks: number;
  endpoints: number;
  turnEnabled: boolean;
  wireguard: boolean;
  rtpRange: [number, number];
}

export interface ListenerView {
  proto: 'tcp' | 'udp';
  address: string;
  port: number;
  process: string | null;
  exposure: 'loopback' | 'public' | 'private';
  expected: boolean;
  note: string | null;
}

export const DEFAULT_RTP_RANGE: [number, number] = [10000, 20000];

export function addressExposure(address: string): ListenerView['exposure'] {
  const a = address.toLowerCase();
  if (/^127\./.test(a) || a === '::1' || a === 'localhost') return 'loopback';
  if (/^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(a) || /^fe80:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a)) return 'private';
  return 'public';
}

const RISK: Record<number, string> = {
  27017: 'MongoDB must listen on loopback only: anyone who reaches it can read every setting and secret.',
  6379: 'Redis must listen on loopback only: it has no password in this installation.',
  8088: 'The Asterisk HTTP/ARI interface controls calls and must stay on loopback.',
  8089: 'The Asterisk HTTPS interface must stay on loopback.',
  5038: 'The Asterisk manager interface (AMI) must stay on loopback.',
  9464: 'The metrics endpoint must stay on loopback.',
  3000: 'The application API listener is reached through nginx only (loopback).',
  3001: 'The admin API listener is reached through nginx only (loopback).',
};

/** Classifies every listener; the result is sorted public first, then by port. */
export function classifyListeners(listening: DiscoveryFile['listening'], c: ExposureContext): ListenerView[] {
  const sipUsed = c.trunks + c.endpoints > 0;
  const out: ListenerView[] = [];
  for (const l of listening) {
    const exposure = addressExposure(l.address);
    let expected = true;
    let note: string | null = null;
    if (exposure !== 'loopback') {
      const p = l.port;
      const proc = l.process ?? '';
      expected = false;
      if (l.proto === 'tcp' && (p === 22 || p === 80 || p === 443)) expected = true;
      else if (proc === 'sshd' || proc === 'sshd-session') expected = true;
      else if ((p === 5060 && (l.proto === 'udp' || l.proto === 'tcp')) || (p === 5061 && l.proto === 'tcp')) {
        expected = sipUsed;
        if (!expected) note = 'SIP is listening although no trunk or SIP endpoint is configured; the firewall should keep it closed.';
      } else if ((p === 3478 && (l.proto === 'udp' || l.proto === 'tcp')) || (p === 5349 && l.proto === 'tcp') || proc === 'turnserver') {
        expected = c.turnEnabled;
        if (!expected) note = 'coturn is listening although TURN is switched off on the WebRTC page.';
      } else if (p === 51820 && l.proto === 'udp') {
        expected = c.wireguard;
        if (!expected) note = 'WireGuard is listening but no VPN is configured.';
      } else if (l.proto === 'udp' && p >= c.rtpRange[0] && p <= c.rtpRange[1] && proc === 'asterisk') expected = true;
      else if (l.proto === 'udp' && p === 68 && /^(systemd-network|dhclient|NetworkManager)/.test(proc)) expected = true;
      if (!expected && note === null) note = RISK[p] ?? `Nothing in this installation is meant to listen on ${l.proto}/${p} on a non-loopback address${proc ? ` (process ${proc})` : ''}.`;
    }
    out.push({ proto: l.proto, address: l.address, port: l.port, process: l.process, exposure, expected, note });
  }
  const rank = { public: 0, private: 1, loopback: 2 } as const;
  return out.sort((a, b) => rank[a.exposure] - rank[b.exposure] || a.port - b.port || a.proto.localeCompare(b.proto));
}

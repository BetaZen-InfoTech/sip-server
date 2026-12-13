/**
 * The service hostnames of a BetaZen server (blueprint §6). Each gets its own DNS A record pointing
 * at this server. None may be proxied by a CDN (Cloudflare "orange cloud"): SIP, RTP, TURN and
 * WebRTC are not HTTP, and the admin/API endpoints must reach this server's own TLS.
 */
export interface DomainRole {
  role: string;
  /** Default left-most label under the base domain. */
  prefix: string;
  title: string;
  purpose: string;
  ports: string;
  /** Present from the start; the rest can be enabled when the feature is set up. */
  required: boolean;
}

export const DOMAIN_ROLES: readonly DomainRole[] = [
  { role: 'sip-admin', prefix: 'sip-admin', title: 'Admin panel', purpose: 'This owner admin panel over HTTPS (trusted certificate)', ports: 'TCP 443 (80 for certificate validation)', required: true },
  { role: 'sip-api', prefix: 'sip-api', title: 'Application API', purpose: 'Public /v1 API for Bizenly, WAapi and other applications', ports: 'TCP 443', required: true },
  { role: 'sip', prefix: 'sip', title: 'SIP signaling', purpose: 'SIP over TLS for trunks and devices (certificate for SIP TLS)', ports: 'TCP 5061 (TLS), UDP/TCP 5060 only on the operator VPN', required: false },
  { role: 'sip-meta', prefix: 'sip-meta', title: 'WhatsApp Business Calling', purpose: 'SIP over TLS endpoint registered with Meta (WhatsApp Cloud API calling)', ports: 'TCP 5061 (TLS) + RTP/SRTP UDP 10000-20000', required: false },
  { role: 'rtc', prefix: 'rtc', title: 'WebRTC', purpose: 'Browser and app calling (secure WebSocket). In this release WebRTC signalling is served at https://sip-api.<domain>/rtc/ws', ports: 'TCP 443 (WSS, shared with the API hostname)', required: false },
  { role: 'turn', prefix: 'turn', title: 'TURN / STUN', purpose: 'NAT traversal relay for WebRTC clients', ports: 'UDP/TCP 3478, TCP 5349 (TLS); the relay port range stays closed to the internet', required: false },
  { role: 'sip-events', prefix: 'sip-events', title: 'Events & webhooks', purpose: 'Inbound callbacks (Meta call webhooks, provider events)', ports: 'TCP 443', required: false },
  { role: 'sip-media', prefix: 'sip-media', title: 'Media', purpose: 'Recordings and prompts download (signed URLs)', ports: 'TCP 443', required: false },
];

export function roleOf(role: string): DomainRole | undefined {
  return DOMAIN_ROLES.find((r) => r.role === role);
}

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Lower-cased, validated DNS name (no trailing dot, no wildcard, 2+ labels, alphabetic TLD). */
export function normalizeDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/\.$/, '');
  if (d.length < 4 || d.length > 253) return null;
  const labels = d.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  if (!/^[a-z]{2,63}$/.test(labels[labels.length - 1]!)) return null;
  return d;
}

/** TCP port on which each role hostname serves TLS (used by the TLS test and the certificate monitor). */
export const TLS_PORT_BY_ROLE: Readonly<Record<string, number>> = {
  'sip-admin': 443,
  'sip-api': 443,
  rtc: 443,
  'sip-events': 443,
  'sip-media': 443,
  sip: 5061,
  'sip-meta': 5061,
  turn: 5349,
};

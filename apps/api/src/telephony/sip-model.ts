import { isIPv4 } from 'node:net';
import { z } from 'zod';

/**
 * SIP infrastructure model (blueprint §10–§12, Phase 6): endpoints (extensions), operator trunks and
 * DIDs. Every value that ends up in an Asterisk configuration file passes one of these schemas, so
 * the renderer only ever concatenates validated, typed fields (blueprint §12: no config injection).
 */

export const CODECS = ['alaw', 'ulaw', 'g722', 'opus'] as const;
export type Codec = (typeof CODECS)[number];

/** Operator profiles. Values a carrier supplies (IPs, ports, auth, DID format) are never preset. */
export const OPERATORS = {
  jio: { title: 'Reliance Jio', note: 'Enter exactly what the Jio handoff sheet gives: SIP peer IP/port, media CIDRs, DID format.' },
  airtel: { title: 'Bharti Airtel', note: 'Enter exactly what the Airtel handoff sheet gives: SIP peer IP/port, media CIDRs, DID format.' },
  vi: { title: 'Vodafone Idea (Vi)', note: 'Enter exactly what the Vi handoff sheet gives: SIP peer IP/port, media CIDRs, DID format.' },
  bsnl: { title: 'BSNL', note: 'Enter exactly what the BSNL handoff sheet gives: SIP peer IP/port, media CIDRs, DID format.' },
  generic: { title: 'Other SIP provider', note: 'Any standards-based SIP trunk (IP-authenticated or registration with username/password).' },
} as const;
export type OperatorId = keyof typeof OPERATORS;
export const OPERATOR_IDS = Object.keys(OPERATORS) as OperatorId[];

/**
 * How the carrier wants numbers in the Request-URI (outbound) and how it sends the dialed DID
 * (inbound). Carrier-specific; taken from the handoff sheet.
 */
export const NUMBER_FORMATS = {
  e164: 'E.164 with + (e.g. +919876543210)',
  e164_noplus: 'E.164 without + (e.g. 919876543210)',
  national0: 'National with 0 (e.g. 09876543210)',
  national: 'National significant number (e.g. 9876543210)',
} as const;
export type NumberFormat = keyof typeof NUMBER_FORMATS;

const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;
const EXTENSION_RE = /^[1-9][0-9]{2,5}$/;
export const E164_RE = /^\+[1-9][0-9]{6,14}$/;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Display names end up in quoted callerid strings: printable, no quotes, angle brackets or semicolons. */
const DISPLAY_RE = /^[A-Za-z0-9 _.,()@&'+-]{1,40}$/;

/** Reserved by the static configuration (diagnostics) or the generator. */
const RESERVED_EXTENSIONS = new Set(['600']);

export const ipv4Cidr = z
  .string()
  .trim()
  .refine((v) => {
    const [ip, bits, extra] = v.split('/');
    if (extra !== undefined || !ip || !isIPv4(ip)) return false;
    if (bits === undefined) return true;
    return /^([89]|[12][0-9]|3[0-2])$/.test(bits);
  }, 'must be an IPv4 address or CIDR (e.g. 203.0.113.10 or 203.0.113.0/28)')
  // Network address form (203.0.113.5/28 -> 203.0.113.0/28), the way ufw stores it, so rules are not re-created on every apply.
  .transform((v) => {
    const [ip, bits] = v.split('/');
    if (bits === undefined || bits === '32') return ip!;
    const n = Number(bits);
    const mask = (0xffffffff << (32 - n)) >>> 0;
    const x = ip!.split('.').reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0);
    const net = (x & mask) >>> 0;
    return `${net >>> 24}.${(net >>> 16) & 255}.${(net >>> 8) & 255}.${net & 255}/${n}`;
  });

export const e164 = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .refine((v) => E164_RE.test(v), 'must be an E.164 number with country code, e.g. +919876543210');

export const ENDPOINT_DTMF_MODES = ['rfc4733', 'inband', 'info', 'auto'] as const;
export type EndpointDtmfMode = (typeof ENDPOINT_DTMF_MODES)[number];

export const EndpointInput = z
  .object({
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(USERNAME_RE, '3–32 characters: a–z, 0–9, dot, dash, underscore; starts with a letter or digit')
      .refine((v) => !v.startsWith('trunk-'), 'names starting with "trunk-" are reserved for trunks'),
    extension: z
      .string()
      .trim()
      .regex(EXTENSION_RE, 'internal number: 3–6 digits, not starting with 0')
      .refine((v) => !RESERVED_EXTENSIONS.has(v), 'reserved (600 is the echo test)'),
    displayName: z.string().trim().regex(DISPLAY_RE, 'letters, digits, spaces and . , ( ) @ & \' + - only (max 40)'),
    codecs: z.array(z.enum(CODECS)).min(1).max(4).default(['alaw', 'ulaw']),
    maxContacts: z.number().int().min(1).max(5).default(1),
    enabled: z.boolean().default(true),
    /** Browser/app endpoint (DTLS-SRTP + ICE over WSS). */
    webrtc: z.boolean().default(false),
    /** DTMF transport of this endpoint (PJSIP dtmf_mode). Absent = rfc4733. A WebRTC endpoint always uses rfc4733. */
    dtmfMode: z.enum(ENDPOINT_DTMF_MODES).optional(),
    /** Outbound calling through a trunk; null = internal calls only. */
    outboundTrunkId: z.string().uuid().nullable().default(null),
    /** Caller ID presented on outbound calls: one of this trunk's DIDs (never free text: no spoofing). */
    outboundDid: e164.nullable().default(null),
    /** Destination allowlist (E.164 prefixes), e.g. ["+91"]. Empty = no outbound destinations. */
    allowedPrefixes: z.array(z.string().trim().regex(/^\+[1-9][0-9]{0,5}$/, 'prefix like +91 or +9180')).max(20).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.webrtc && v.dtmfMode !== undefined && v.dtmfMode !== 'rfc4733') {
      ctx.addIssue({ code: 'custom', path: ['dtmfMode'], message: 'a WebRTC endpoint always uses rfc4733; choose rfc4733 or switch WebRTC off' });
    }
  });
export type EndpointInput = z.infer<typeof EndpointInput>;

export const TrunkInput = z
  .object({
    name: z.string().trim().toLowerCase().regex(SLUG_RE, '2–31 characters: a–z, 0–9, dash'),
    operator: z.enum(OPERATOR_IDS as [OperatorId, ...OperatorId[]]),
    /** ip: the carrier sends from known addresses; register: we register with username/password. */
    authMode: z.enum(['ip', 'register']),
    /** SIP peer (proxy/registrar) as given by the carrier: IPv4 address or hostname. */
    host: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => isIPv4(v) || HOST_RE.test(v), 'IPv4 address or hostname of the carrier SIP peer'),
    port: z.number().int().min(1).max(65535).default(5060),
    /** tls: SIP over TLS 1.2 on port 5061, using the server certificate (ADR-96). */
    transport: z.enum(['udp', 'tcp', 'tls']).default('udp'),
    /** Source addresses the carrier signals from (ip mode: required; also used for the firewall). */
    matchCidrs: z.array(ipv4Cidr).max(16).default([]),
    codecs: z.array(z.enum(CODECS)).min(1).max(4).default(['alaw', 'ulaw']),
    dtmfMode: z.enum(['rfc4733', 'inband', 'info']).default('rfc4733'),
    numberFormat: z.enum(Object.keys(NUMBER_FORMATS) as [NumberFormat, ...NumberFormat[]]).default('e164'),
    /** Concurrent call limit agreed with the carrier (enforced in the dialplan). */
    maxChannels: z.number().int().min(1).max(10_000).default(10),
    /** Calls per second agreed with the carrier; null = the global limit (calls.limits.cpsPerTrunk). */
    maxCps: z.number().int().min(1).max(1000).nullable().default(null),
    /** The carrier handoff (Network > Hardware) this trunk was created from; informational, never used to authorise anything. */
    handoffId: z.string().uuid().nullable().default(null),
    /** register mode only. */
    username: z.string().trim().regex(/^[A-Za-z0-9_.+-]{1,64}$/, 'carrier username: letters, digits, . _ + -').nullable().default(null),
    fromDomain: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => isIPv4(v) || HOST_RE.test(v), 'IPv4 address or hostname')
      .nullable()
      .default(null),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((t, ctx) => {
    if (t.authMode === 'ip' && t.matchCidrs.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['matchCidrs'], message: 'IP-authenticated trunks need the carrier signaling address(es)' });
    }
    if (t.authMode === 'register' && !t.username) ctx.addIssue({ code: 'custom', path: ['username'], message: 'registration needs the carrier username' });
    // Phase 13 (ADR-60): nginx reaches Asterisk from 127.0.0.2; a trunk identified by a loopback address would let WebSocket clients pose as the carrier.
    if (isIPv4(t.host) && t.host.startsWith('127.')) ctx.addIssue({ code: 'custom', path: ['host'], message: 'a loopback address cannot be a carrier address' });
    if (t.transport === 'tls' && t.port === 5060) ctx.addIssue({ code: 'custom', path: ['port'], message: 'SIP over TLS normally uses port 5061; enter the port the carrier gave you' });
    if (t.matchCidrs.some((c) => c.startsWith('127.'))) ctx.addIssue({ code: 'custom', path: ['matchCidrs'], message: 'a loopback network cannot be a carrier network' });
  });
export type TrunkInput = z.infer<typeof TrunkInput>;

/**
 * Carrier password for registration trunks. It is written to the PJSIP file, where ";" starts a
 * comment and "#" a directive, so the character set excludes those, quotes, backslash and spaces.
 */
export const TrunkPassword = z
  .string()
  .regex(/^[A-Za-z0-9!$%&*+,\-./:=?@^_~]{4,128}$/, '4–128 characters; letters, digits and ! $ % & * + , - . / : = ? @ ^ _ ~ (no ; # quotes, backslash or spaces)');

/** Networks allowed to reach SIP (5060) and RTP from outside, e.g. the owner's office for softphone tests. */
export const SipClientNetworks = z.array(ipv4Cidr).max(20);

export const DidInput = z
  .object({
    number: e164,
    trunkId: z.string().uuid(),
    /** Inbound destination: an endpoint, or reject (number kept in inventory, calls refused). */
    routeEndpointId: z.string().uuid().nullable().default(null),
    label: z.string().trim().max(60).regex(/^[A-Za-z0-9 _.,@&'+-]*$/, 'letters, digits, spaces and . , _ - + @ & only').default(''),
    enabled: z.boolean().default(true),
  })
  .strict();
export type DidInput = z.infer<typeof DidInput>;

/** National significant number for formats that drop the country code (India +91 only for now). */
function nationalPart(e: string): string | null {
  return e.startsWith('+91') && e.length === 13 ? e.slice(3) : null;
}

/** The number as the carrier expects it; null when the format cannot represent it. */
export function formatNumber(e: string, f: NumberFormat): string | null {
  switch (f) {
    case 'e164':
      return e;
    case 'e164_noplus':
      return e.slice(1);
    case 'national0': {
      const n = nationalPart(e);
      return n ? `0${n}` : null;
    }
    case 'national':
      return nationalPart(e);
  }
}

/** Every form a carrier may use for this DID in the inbound Request-URI (deduplicated). */
export function inboundForms(e: string): string[] {
  const out = new Set<string>([e, e.slice(1)]);
  const n = nationalPart(e);
  if (n) {
    out.add(`0${n}`);
    out.add(n);
  }
  return [...out];
}

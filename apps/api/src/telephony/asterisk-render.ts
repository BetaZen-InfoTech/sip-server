import { createHash } from 'node:crypto';
import { JOIN_EXTENSION, WEBRTC_RTP_TIMEOUT_S } from '../rtc/contracts';
import { formatNumber, inboundForms, type Codec, type NumberFormat, type OperatorId } from './sip-model';
import { renderMetaTransport, renderMetaTrunk } from './meta-render'; // Phase 11

/**
 * Renders the generated part of the Asterisk configuration (blueprint §12): one PJSIP file and one
 * dialplan file, included from the installer-managed pjsip.conf / extensions.conf. Pure function of
 * validated input, so it is unit-tested and the same input always gives the same bytes.
 *
 * Safety rules applied here:
 *  - every interpolated value was validated by sip-model.ts (no newlines, brackets, ;, quotes, &);
 *  - dialplan patterns use fixed-length digit masks only, never "." (which matches any character
 *    and would let a caller inject "&" into a Dial() target);
 *  - dialled numbers are additionally passed through FILTER() before use;
 *  - endpoint passwords appear only as MD5 digests (password_digest), never in plain text;
 *  - each endpoint gets its own context: internal calls always, outbound only to allowlisted
 *    prefixes through its assigned trunk, with a fixed caller ID (no spoofing);
 *  - each trunk's concurrent calls are limited with GROUP_COUNT, inbound and outbound together;
 *  - unknown inbound DIDs have no extension: Asterisk answers 404 and nothing runs.
 */

export const SIP_REALM = 'betazen';
export const TRANSPORT_PORT = 5060;
/** ARI Stasis application the call runtime registers (contract with call-runtime.ts and bz-helper). */
export const STASIS_APP = 'bz-calls';

export interface RenderEndpoint {
  username: string;
  extension: string;
  displayName: string;
  codecs: Codec[];
  maxContacts: number;
  /** hex MD5 of "username:realm:password" */
  passwordMd5: string;
  outbound: { trunkName: string; callerE164: string; allowedPrefixes: string[]; /** Phase 13: concurrent outbound calls of this endpoint in direct mode (bz-eplimit); absent = not rendered. */ maxConcurrent?: number } | null;
  /** Browser/app endpoint: DTLS-SRTP + ICE (webrtc = yes). Absent = false. */
  webrtc?: boolean;
  /** PJSIP dtmf_mode of the endpoint. Absent = rfc4733; ignored (rfc4733) for a WebRTC endpoint. */
  dtmfMode?: 'rfc4733' | 'inband' | 'info' | 'auto';
}

export interface RenderTrunk {
  name: string;
  operator: OperatorId | 'meta'; // Phase 11: 'meta' = WhatsApp Business Calling
  authMode: 'ip' | 'register' | 'meta';
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
  matchCidrs: string[];
  codecs: Codec[];
  dtmfMode: 'rfc4733' | 'inband' | 'info';
  numberFormat: NumberFormat;
  maxChannels: number;
  username: string | null;
  /** Plain text: outbound digest authentication needs it. Only for register mode. */
  password: string | null;
  fromDomain: string | null;
  dids: { e164: string; endpointUsername: string | null; label: string; /** Phase 10: an IVR or AI route exists for this number (controlled mode only). */ managed?: boolean }[];
  /** Phase 11: WhatsApp (Meta) profile; the trunk is rendered by meta-render.ts. */
  meta?: RenderMetaProfile;
}

/** Phase 5 (ADR-71): one UDP transport per active carrier handoff, bound to the VPS tunnel address. */
export interface RenderCarrierTransport {
  /** ^transport-carrier-[a-z0-9-]{1,30}$ */
  name: string;
  /** "<vps tunnel ip>:<5071..5079>" */
  bind: string;
  /** Carrier customer IP (IPv4) advertised in SIP and SDP. */
  externalAddress: string;
  localNets: string[];
  /** Names of the trunks that use this transport (RenderTrunk.name). */
  trunkIds: string[];
}

export interface RenderInput {
  revision: number;
  /** Phase 5: absent or [] gives output byte-identical to earlier releases. */
  carrierTransports?: RenderCarrierTransport[];
  endpoints: RenderEndpoint[];
  trunks: RenderTrunk[];
  /**
   * 'controlled' routes calls into the ARI Stasis app bz-calls (with a direct Dial fallback for internal and
   * inbound calls); 'direct' is the Phase 6 output, byte for byte. Default 'direct'.
   */
  callRuntime?: 'controlled' | 'direct';
  /** Render the bzjoin extension (controlled mode and at least one application-owned endpoint). Absent = false. */
  join?: boolean;
  /** Phase 13: destination prefixes the owner blocked; an endpoint prefix inside one is not rendered. Absent = none. */
  fraud?: { blockedPrefixes: string[] };
  /** Phase 11: render the TLS transport for WhatsApp trunks (certificate host that is installed). */
  metaTls?: { host: string } | null;
  /** Phase 11: WhatsApp trunks that exist but are not rendered yet, with the reason (written as comment lines). */
  metaSkipped?: { name: string; reason: string }[];
  /** WP2 (ADR-96): at least one carrier trunk uses TLS: render the shared TLS transport (also when no WhatsApp trunk exists). */
  tlsTransport?: boolean;
}

/** Phase 11: what the renderer needs for one WhatsApp (Meta) trunk. */
export interface RenderMetaProfile {
  phoneNumberId: string;
  businessE164: string;
  usernameForm: 'e164_noplus' | 'e164';
  srtp: 'SDES' | 'DTLS';
  identify: 'header' | 'ip';
  ipCidrs: string[];
  fromDomain: string;
  codecs: Codec[];
  /** Plain text: outbound digest authentication needs it; MD5 digests are derived for inbound. */
  password: string;
}

export interface RenderedConfig {
  pjsip: string;
  dialplan: string;
  /** The PJSIP file with secret values masked, safe to store and show. */
  pjsipRedacted: string;
  sha256: { pjsip: string; dialplan: string };
  /** Objects the helper must find loaded after the reload. */
  expect: { endpoints: string[]; contexts: string[] };
}

export function passwordMd5(username: string, password: string, realm = SIP_REALM): string {
  return createHash('md5').update(`${username}:${realm}:${password}`).digest('hex');
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Patterns for E.164 numbers starting with `prefix`, totalling 8–15 digits, without wildcards. */
export function prefixPatterns(prefix: string): string[] {
  const digits = prefix.length - 1;
  const out: string[] = [];
  // India mobile/landline national numbers are 10 digits: the only valid length after +91.
  if (prefix === '+91') return ['_+91XXXXXXXXXX'];
  for (let total = Math.max(8, digits + 1); total <= 15; total++) out.push(`_${prefix}${'X'.repeat(total - digits)}`);
  return out;
}

function header(kind: string, revision: number): string[] {
  return [
    `; Managed by BetaZen SIP Controller - generated ${kind}, revision ${revision}.`,
    '; Do not edit: the admin panel (SIP > Apply configuration) overwrites this file.',
    '',
  ];
}

function renderPjsip(input: RenderInput, redact: boolean): string {
  const L: string[] = header('PJSIP configuration', input.revision);
  for (const proto of ['udp', 'tcp'] as const) {
    L.push(`[transport-${proto}]`, 'type = transport', `protocol = ${proto}`, `bind = 0.0.0.0:${TRANSPORT_PORT}`, 'allow_reload = yes', '');
  }

  // SIP over WebSocket (TLS is terminated by nginx; Asterisk sees plain ws on loopback). Only when a WebRTC endpoint
  // exists, so installations without WebRTC endpoints keep byte-identical output.
  if (input.endpoints.some((e) => e.webrtc)) L.push('[transport-ws]', 'type = transport', 'protocol = ws', 'allow_reload = yes', '');
  if ((input.metaTls && input.trunks.some((t) => t.meta)) || input.tlsTransport) L.push(...renderMetaTransport()); // Phase 11, WP2
  if (input.metaSkipped?.length) L.push(...input.metaSkipped.map((x) => `; WhatsApp trunk ${x.name} not rendered: ${x.reason}`), ''); // Phase 11

  // Phase 5: carrier transports bound to the VPS tunnel address (never 0.0.0.0).
  const carrierTransportOf = new Map<string, string>();
  for (const ct of input.carrierTransports ?? []) {
    L.push(
      `[${ct.name}]`,
      'type = transport',
      'protocol = udp',
      `bind = ${ct.bind}`,
      `external_media_address = ${ct.externalAddress}`,
      `external_signaling_address = ${ct.externalAddress}`,
      ...ct.localNets.map((n) => `local_net = ${n}`),
      'allow_reload = yes',
      '',
    );
    for (const id of ct.trunkIds) carrierTransportOf.set(id, ct.name);
  }

  for (const e of input.endpoints) {
    L.push(
      `; ${e.extension} - ${e.displayName}`,
      `[${e.username}]`,
      'type = endpoint',
      `context = bz-ep-${e.username}`,
      'disallow = all',
      `allow = ${e.codecs.join(',')}`,
      `auth = ${e.username}-auth`,
      `aors = ${e.username}`,
      `callerid = "${e.displayName}" <${e.extension}>`,
      'direct_media = no',
      'rtp_symmetric = yes',
      'force_rport = yes',
      'rewrite_contact = yes',
      `dtmf_mode = ${e.webrtc ? 'rfc4733' : (e.dtmfMode ?? 'rfc4733')}`,
      'allow_subscribe = no',
      'trust_id_inbound = no',
      'send_pai = no',
      // Phase 13 (ADR-60): nginx connects to Asterisk from 127.0.0.2; a desk phone endpoint may not use the WebSocket path.
      ...(e.webrtc ? ['webrtc = yes', `rtp_timeout = ${WEBRTC_RTP_TIMEOUT_S}`] : ['deny = 127.0.0.2/32']),
      '',
      `[${e.username}]`,
      'type = aor',
      `max_contacts = ${e.maxContacts}`,
      'remove_existing = yes',
      'qualify_frequency = 60',
      '',
      `[${e.username}-auth]`,
      'type = auth',
      'auth_type = digest',
      `username = ${e.username}`,
      `realm = ${SIP_REALM}`,
      `password_digest = MD5:${redact ? '<redacted>' : e.passwordMd5}`,
      '',
    );
  }

  for (const t of input.trunks) {
    if (t.meta) {
      L.push(...renderMetaTrunk(t, t.meta, redact)); // Phase 11
      continue;
    }
    const id = `trunk-${t.name}`;
    const peer = `sip:${t.host}:${t.port}`;
    L.push(
      `; trunk ${t.name} (${t.operator}, ${t.authMode === 'ip' ? 'IP-authenticated' : 'registration'})`,
      `[${id}]`,
      'type = endpoint',
      `context = bz-in-${t.name}`,
      `transport = ${t.transport === 'tls' ? 'transport-tls' : (carrierTransportOf.get(t.name) ?? `transport-${t.transport}`)}`,
      'disallow = all',
      `allow = ${t.codecs.join(',')}`,
      `aors = ${id}`,
      'direct_media = no',
      `dtmf_mode = ${t.dtmfMode}`,
      'trust_id_inbound = no',
      // Match the carrier by source address only: otherwise anyone could pose as it by naming the endpoint in the From user.
      // Always by address: a trunk without CIDRs is matched on its signalling host, never by user name (WSS clients arrive from loopback).
      'identify_by = ip',
      ...(t.fromDomain ? [`from_domain = ${t.fromDomain}`] : []),
      ...(t.authMode === 'register' ? [`outbound_auth = ${id}-auth`, `from_user = ${t.username}`] : []),
      '',
      `[${id}]`,
      'type = aor',
      `contact = ${peer}`,
      'qualify_frequency = 30',
      '',
    );
    L.push(`[${id}-identify]`, 'type = identify', `endpoint = ${id}`, `match = ${t.matchCidrs.length ? t.matchCidrs.join(',') : t.host}`, '');
    if (t.authMode === 'register') {
      L.push(
        `[${id}-auth]`,
        'type = auth',
        'auth_type = digest',
        `username = ${t.username}`,
        `password = ${redact ? '<redacted>' : (t.password ?? '')}`,
        '',
        `[${id}-reg]`,
        'type = registration',
        `transport = ${t.transport === 'tls' ? 'transport-tls' : (carrierTransportOf.get(t.name) ?? `transport-${t.transport}`)}`,
        `outbound_auth = ${id}-auth`,
        `server_uri = ${peer}`,
        `client_uri = sip:${t.username}@${t.host}:${t.port}`,
        `contact_user = ${t.username}`,
        'retry_interval = 60',
        'forbidden_retry_interval = 600',
        'expiration = 3600',
        'line = yes',
        `endpoint = ${id}`,
        '',
      );
    }
  }
  return L.join('\n');
}

/** Outbound number in the trunk's format, as a dialplan expression over ${BZ_DEST} (E.164). */
function destExpr(f: NumberFormat): string {
  switch (f) {
    case 'e164':
      return '${BZ_DEST}';
    case 'e164_noplus':
      return '${BZ_DEST:1}';
    case 'national0':
      return '0${BZ_DEST:3}';
    case 'national':
      return '${BZ_DEST:3}';
  }
}

/** Dial an endpoint: plain Dial, or Stasis first with the same Dial as the fallback (label `direct`). */
function dialEndpoint(username: string, controlled: boolean): string[] {
  if (!controlled) return [` same => n,Dial(PJSIP/${username},30)`, ' same => n,Hangup()'];
  return [
    ` same => n,Stasis(${STASIS_APP},ep,${username})`,
    ' same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct)',
    ' same => n,Hangup()',
    ` same => n(direct),Dial(PJSIP/${username},30)`,
    ' same => n,Hangup()',
  ];
}

function renderDialplan(input: RenderInput): string {
  const L: string[] = header('dialplan', input.revision);
  const controlled = input.callRuntime === 'controlled';
  const trunkByName = new Map(input.trunks.map((t) => [t.name, t]));

  // Channel limit shared by inbound and outbound calls of a trunk. ARG1 trunk, ARG2 limit.
  L.push(
    '[bz-limit]',
    'exten => s,1,Set(GROUP(bztrunk)=${ARG1})',
    ' same => n,GotoIf($[${GROUP_COUNT(${ARG1}@bztrunk)} > ${ARG2}]?full)',
    ' same => n,Return()',
    ' same => n(full),NoOp(BetaZen: channel limit reached on trunk ${ARG1})',
    ' same => n,Hangup(34)',
    '',
  );

  // Per-endpoint concurrent call limit in direct mode (the call runtime enforces it in controlled mode). ARG1 endpoint, ARG2 limit.
  if (!controlled && input.endpoints.some((e) => e.outbound?.maxConcurrent !== undefined)) {
    L.push(
      '[bz-eplimit]',
      'exten => s,1,Set(GROUP(bzep)=${ARG1})',
      ' same => n,GotoIf($[${GROUP_COUNT(${ARG1}@bzep)} > ${ARG2}]?full)',
      ' same => n,Return()',
      ' same => n(full),NoOp(BetaZen: concurrent call limit reached for endpoint ${ARG1})',
      ' same => n,Hangup(34)',
      '',
    );
  }

  // Internal numbers: every enabled endpoint, plus the echo test.
  L.push('[bz-internal]', 'exten => 600,1,Answer()', ' same => n,Echo()', ' same => n,Hangup()');
  // Claimed incoming calls: the agent device dials bzjoin with its one-time token; the runtime verifies it and bridges.
  if (input.join === true && controlled) L.push(`exten => ${JOIN_EXTENSION},1,Stasis(${STASIS_APP},join)`, ' same => n,Hangup(21)');
  for (const e of input.endpoints) {
    L.push(`exten => ${e.extension},1,NoOp(BetaZen internal call to ${e.extension})`, ...dialEndpoint(e.username, controlled));
  }
  L.push('');

  // Outbound through a trunk: E.164 in BZ_DEST, caller ID fixed per endpoint.
  for (const t of input.trunks) {
    L.push(
      `[bz-out-${t.name}]`,
      `exten => s,1,Gosub(bz-limit,s,1(${t.name},${t.maxChannels}))`,
      ...(t.numberFormat === 'national' || t.numberFormat === 'national0'
        ? [' same => n,GotoIf($["${BZ_DEST:0:3}" != "+91"]?reject)']
        : []),
      ...(controlled
        ? [` same => n,Stasis(${STASIS_APP},out,${t.name},\${BZ_DEST})`, ' same => n,Hangup(34)']
        : [` same => n,Dial(PJSIP/${destExpr(t.numberFormat)}@trunk-${t.name},60)`, ' same => n,Hangup()']),
      ' same => n(reject),Hangup(21)',
      '',
    );
  }

  for (const e of input.endpoints) {
    L.push(`[bz-ep-${e.username}]`);
    const out = e.outbound;
    const trunk = out ? trunkByName.get(out.trunkName) : undefined;
    if (out && trunk) {
      const caller = formatNumber(out.callerE164, trunk.numberFormat);
      const route = (pattern: string, dest: string) => [
        `exten => ${pattern},1,Set(BZ_DEST=\${FILTER(+0123456789,${dest})})`,
        caller ? ` same => n,Set(CALLERID(num)=${caller})` : ' same => n,Hangup(21)',
        ' same => n,Set(CALLERID(name)=)',
        ...(!controlled && out.maxConcurrent !== undefined ? [` same => n,Gosub(bz-eplimit,s,1(${e.username},${out.maxConcurrent}))`] : []),
        ` same => n,Goto(bz-out-${trunk.name},s,1)`,
      ];
      const blocked = input.fraud?.blockedPrefixes ?? [];
      for (const prefix of out.allowedPrefixes.filter((p) => !blocked.some((b) => p.startsWith(b)))) {
        for (const p of prefixPatterns(prefix)) L.push(...route(p, '${EXTEN}'));
        if (prefix === '+91') {
          // Indian national dialling: 0 + 10 digits, or 10 digits starting 6-9 (mobile).
          L.push(...route('_0XXXXXXXXXX', '+91${EXTEN:1}'), ...route('_[6-9]XXXXXXXXX', '+91${EXTEN}'));
        }
      }
    }
    L.push('include => bz-internal', '');
  }

  // Inbound per trunk: only listed DIDs, in every form the carrier may send.
  for (const t of input.trunks) {
    L.push(`[bz-in-${t.name}]`);
    const seen = new Set<string>();
    for (const d of t.dids) {
      for (const form of inboundForms(d.e164)) {
        if (seen.has(form)) continue; // two DIDs never share a form; first one wins if they did
        seen.add(form);
        L.push(`exten => ${form},1,NoOp(BetaZen DID ${d.e164}${d.label ? ` (${d.label})` : ''})`);
        if (d.endpointUsername) {
          L.push(` same => n,Gosub(bz-limit,s,1(${t.name},${t.maxChannels}))`, ...dialEndpoint(d.endpointUsername, controlled));
        } else if (d.managed && controlled) {
          // Phase 10: the number is routed to an IVR flow or an AI agent.
          L.push(` same => n,Gosub(bz-limit,s,1(${t.name},${t.maxChannels}))`, ` same => n,Stasis(${STASIS_APP},did,${d.e164})`, ' same => n,Hangup(34)');
        } else {
          L.push(' same => n,Hangup(21)');
        }
      }
    }
    L.push('');
  }
  return L.join('\n');
}

export function renderAsterisk(input: RenderInput): RenderedConfig {
  const pjsip = renderPjsip(input, false);
  const dialplan = renderDialplan(input);
  return {
    pjsip,
    dialplan,
    pjsipRedacted: renderPjsip(input, true),
    sha256: { pjsip: sha256(pjsip), dialplan: sha256(dialplan) },
    expect: {
      endpoints: [...input.endpoints.map((e) => e.username), ...input.trunks.map((t) => `trunk-${t.name}`)],
      contexts: ['bz-internal', ...input.endpoints.map((e) => `bz-ep-${e.username}`), ...input.trunks.map((t) => `bz-in-${t.name}`)],
    },
  };
}

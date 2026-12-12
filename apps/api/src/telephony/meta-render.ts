import { createHash } from 'node:crypto';
import type { RenderMetaProfile, RenderTrunk } from './asterisk-render';

/**
 * PJSIP output for WhatsApp Business Calling trunks (Phase 11, ADR-51/54). Pure functions of validated
 * input, appended to the generated pjsip file by asterisk-render.ts only when a Meta trunk exists, so
 * installations without WhatsApp keep byte-identical output. Values follow Meta's Asterisk example
 * (M10) and the SIP page (M2): TLS 5061, digest in both directions, SDES or DTLS media,
 * rewrite_contact = no, no session timers, no re-INVITE features (Meta answers re-INVITEs with 500).
 */

/** Realm Asterisk challenges Meta with for inbound calls (the MD5 digests below are derived for it). */
export const META_INBOUND_REALM = 'betazen';
/** Realm of Meta's challenge for business-initiated calls (M2). */
export const META_OUTBOUND_REALM = 'wa.meta.vc';
export const META_TLS_DIR = '/etc/asterisk/betazen-tls';

const md5 = (s: string): string => createHash('md5').update(s).digest('hex');

export function renderMetaTransport(): string[] {
  return [
    '[transport-tls]',
    'type = transport',
    'protocol = tls',
    'bind = 0.0.0.0:5061',
    `cert_file = ${META_TLS_DIR}/fullchain.pem`,
    `priv_key_file = ${META_TLS_DIR}/privkey.pem`,
    'method = tlsv1_2',
    'verify_server = yes',
    'verify_client = no',
    'ca_list_file = /etc/ssl/certs/ca-certificates.crt',
    'allow_reload = yes',
    '',
  ];
}

export function renderMetaTrunk(t: RenderTrunk, m: RenderMetaProfile, redact: boolean): string[] {
  const id = `trunk-${t.name}`;
  const digits = m.businessE164.replace(/\D/g, '');
  const user = m.usernameForm === 'e164' ? `+${digits}` : digits;
  const digest = (u: string) => (redact ? '<redacted>' : md5(`${u}:${META_INBOUND_REALM}:${m.password}`));
  return [
    `; WhatsApp Business Calling (Meta) ${m.businessE164} - phone number id ${m.phoneNumberId}`,
    `[${id}]`,
    'type = endpoint',
    `context = bz-in-${t.name}`,
    'transport = transport-tls',
    'disallow = all',
    `allow = ${t.codecs.join(',')}`,
    `aors = ${id}`,
    `auth = ${id}-in,${id}-in2`,
    `outbound_auth = ${id}-out`,
    `from_user = ${user}`,
    `from_domain = ${m.fromDomain}`,
    'direct_media = no',
    'rtp_symmetric = yes',
    'force_rport = yes',
    'rewrite_contact = no',
    'media_use_received_transport = yes',
    ...(m.srtp === 'DTLS' ? ['webrtc = yes'] : ['media_encryption = sdes', 'media_encryption_optimistic = no']),
    'timers = no',
    'send_connected_line = no',
    'trust_connected_line = no',
    'trust_id_inbound = no',
    'send_pai = no',
    'dtmf_mode = rfc4733',
    'allow_subscribe = no',
    `identify_by = ${m.identify === 'ip' ? 'ip' : 'header'}`,
    '',
    `[${id}]`,
    'type = aor',
    'contact = sip:wa.meta.vc:5061',
    'qualify_frequency = 0',
    '',
    `[${id}-identify]`,
    'type = identify',
    `endpoint = ${id}`,
    m.identify === 'ip' ? `match = ${m.ipCidrs.join(',')}` : `match_header = x-wa-meta-phone-number-id: ${m.phoneNumberId}`,
    '',
    `[${id}-in]`,
    'type = auth',
    'auth_type = digest',
    `username = ${digits}`,
    `realm = ${META_INBOUND_REALM}`,
    `password_digest = MD5:${digest(digits)}`,
    '',
    `[${id}-in2]`,
    'type = auth',
    'auth_type = digest',
    `username = +${digits}`,
    `realm = ${META_INBOUND_REALM}`,
    `password_digest = MD5:${digest(`+${digits}`)}`,
    '',
    `[${id}-out]`,
    'type = auth',
    'auth_type = digest',
    `username = ${user}`,
    `realm = ${META_OUTBOUND_REALM}`,
    `password = ${redact ? '<redacted>' : m.password}`,
    '',
  ];
}

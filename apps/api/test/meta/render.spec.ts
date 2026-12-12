import { createHash } from 'node:crypto';
import { renderAsterisk, type RenderInput, type RenderTrunk } from '../../src/telephony/asterisk-render';

const PASSWORD = 'MetaGenerated-Passw0rd.abc123';
const meta = (over: Partial<NonNullable<RenderTrunk['meta']>> = {}): NonNullable<RenderTrunk['meta']> => ({
  phoneNumberId: '109876543210987',
  businessE164: '+919800012345',
  usernameForm: 'e164_noplus',
  srtp: 'SDES',
  identify: 'header',
  ipCidrs: ['203.0.113.0/24'],
  fromDomain: 'sip-meta.example.com',
  codecs: ['alaw', 'ulaw'],
  password: PASSWORD,
  ...over,
});
const waTrunk = (over: Partial<RenderTrunk> = {}): RenderTrunk => ({
  name: 'wa-0a1b2c3d',
  operator: 'meta',
  authMode: 'meta',
  host: 'wa.meta.vc',
  port: 5061,
  transport: 'tls',
  matchCidrs: [],
  codecs: ['alaw', 'ulaw'],
  dtmfMode: 'rfc4733',
  numberFormat: 'e164_noplus',
  maxChannels: 10,
  username: null,
  password: null,
  fromDomain: 'sip-meta.example.com',
  dids: [{ e164: '+919800012345', endpointUsername: null, label: 'WhatsApp', managed: true }],
  meta: meta(),
  ...over,
});
const input = (over: Partial<RenderInput> = {}): RenderInput => ({ revision: 7, endpoints: [], trunks: [waTrunk()], callRuntime: 'controlled', metaTls: { host: 'sip-meta.example.com' }, ...over });
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

describe('rendering of WhatsApp (Meta) trunks', () => {
  it('writes the TLS transport and the trunk exactly as designed', () => {
    const r = renderAsterisk(input());
    expect(r.pjsip).toContain('[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\ncert_file = /etc/asterisk/betazen-tls/fullchain.pem\npriv_key_file = /etc/asterisk/betazen-tls/privkey.pem\nmethod = tlsv1_2\nverify_server = yes\nverify_client = no');
    const p = r.pjsip;
    for (const line of ['[trunk-wa-0a1b2c3d]', 'transport = transport-tls', 'media_encryption = sdes', 'media_encryption_optimistic = no', 'rewrite_contact = no', 'timers = no', 'identify_by = header', 'from_domain = sip-meta.example.com', 'from_user = 919800012345', 'outbound_auth = trunk-wa-0a1b2c3d-out', 'auth = trunk-wa-0a1b2c3d-in,trunk-wa-0a1b2c3d-in2', 'contact = sip:wa.meta.vc:5061', 'match_header = x-wa-meta-phone-number-id: 109876543210987']) {
      expect(p).toContain(line);
    }
    expect(p).not.toContain('webrtc = yes');
  });

  it('derives the inbound MD5 digests for both username forms and writes the outbound password only in the real file', () => {
    const r = renderAsterisk(input());
    expect(r.pjsip).toContain(`password_digest = MD5:${md5(`919800012345:betazen:${PASSWORD}`)}`);
    expect(r.pjsip).toContain(`password_digest = MD5:${md5(`+919800012345:betazen:${PASSWORD}`)}`);
    expect(r.pjsip).toContain(`password = ${PASSWORD}`);
    expect(r.pjsipRedacted).not.toContain(PASSWORD);
    expect(r.pjsipRedacted).not.toContain(md5(`919800012345:betazen:${PASSWORD}`));
    expect(r.pjsipRedacted).toContain('password = <redacted>');
  });

  it('supports DTLS media and IP identification', () => {
    const r = renderAsterisk(input({ trunks: [waTrunk({ meta: meta({ srtp: 'DTLS', identify: 'ip' }) })] }));
    expect(r.pjsip).toContain('webrtc = yes');
    expect(r.pjsip).not.toContain('media_encryption = sdes');
    expect(r.pjsip).toContain('identify_by = ip');
    expect(r.pjsip).toContain('match = 203.0.113.0/24');
    expect(r.pjsip).not.toContain('match_header');
  });

  it('routes the business number to the call runtime in the trunk context', () => {
    const r = renderAsterisk(input());
    expect(r.dialplan).toContain('[bz-in-wa-0a1b2c3d]');
    expect(r.dialplan).toContain('Stasis(bz-calls,did,+919800012345)');
  });

  it('leaves output without WhatsApp trunks byte for byte unchanged', () => {
    const plain: RenderInput = { revision: 1, endpoints: [], trunks: [], callRuntime: 'controlled' };
    const a = renderAsterisk(plain);
    const b = renderAsterisk({ ...plain, metaTls: { host: 'sip-meta.example.com' }, metaSkipped: [] });
    expect(b.pjsip).toBe(a.pjsip);
    expect(b.dialplan).toBe(a.dialplan);
    expect(a.pjsip).not.toContain('transport-tls');
  });

  it('explains a skipped trunk in a comment and renders nothing for it', () => {
    const r = renderAsterisk({ revision: 2, endpoints: [], trunks: [], metaSkipped: [{ name: 'wa-0a1b2c3d', reason: 'the TLS certificate is not installed' }] });
    expect(r.pjsip).toContain('; WhatsApp trunk wa-0a1b2c3d not rendered: the TLS certificate is not installed');
    expect(r.pjsip).not.toContain('[trunk-wa-0a1b2c3d]');
  });
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { passwordMd5, renderAsterisk, type RenderInput, type RenderTrunk } from '../../src/telephony/asterisk-render';

/** The root helper's content validators against what the renderer emits for WhatsApp trunks, and against hostile variants. */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

const trunk = (over: Partial<RenderTrunk> = {}): RenderTrunk => ({
  name: 'wa-0a1b2c3d', operator: 'meta', authMode: 'meta', host: 'wa.meta.vc', port: 5061, transport: 'tls', matchCidrs: [], codecs: ['alaw', 'ulaw'], dtmfMode: 'rfc4733', numberFormat: 'e164_noplus', maxChannels: 10, username: null, password: null, fromDomain: 'sip-meta.example.com',
  dids: [{ e164: '+919800012345', endpointUsername: null, label: 'WhatsApp', managed: true }],
  meta: { phoneNumberId: '109876543210987', businessE164: '+919800012345', usernameForm: 'e164_noplus', srtp: 'SDES', identify: 'header', ipCidrs: ['203.0.113.0/24'], fromDomain: 'sip-meta.example.com', codecs: ['alaw', 'ulaw'], password: 'MetaGenerated-Passw0rd.abc123' },
  ...over,
});
const input = (t: RenderTrunk): RenderInput => ({ revision: 7, endpoints: [], trunks: [t], callRuntime: 'controlled', metaTls: { host: 'sip-meta.example.com' } });

d('bz-helper content validators, WhatsApp (Meta)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-validate-meta-'));
  const src = readFileSync(HELPER, 'utf8');
  writeFileSync(join(dir, 'validators.sh'), src.slice(src.indexOf('# --- BEGIN content validators'), src.indexOf('# --- END content validators')));
  const run = (fn: 'validate_pjsip' | 'validate_dialplan', content: string) => {
    writeFileSync(join(dir, 'in.conf'), content);
    const r = spawnSync('bash', ['-c', `. ./validators.sh; ${fn} ./in.conf`], { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, why: r.stdout.trim() };
  };

  it('accepts everything the renderer emits for a header-identified SDES trunk, a DTLS trunk and an IP-identified trunk', () => {
    for (const t of [trunk(), trunk({ meta: { ...trunk().meta!, srtp: 'DTLS' } }), trunk({ meta: { ...trunk().meta!, identify: 'ip' } }), trunk({ meta: { ...trunk().meta!, usernameForm: 'e164' } })]) {
      const r = renderAsterisk(input(t));
      expect(run('validate_pjsip', r.pjsip)).toEqual({ ok: true, why: '' });
      expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
    }
  });

  it('accepts the redacted rendering too (it is what is stored and shown)', () => {
    expect(run('validate_pjsip', renderAsterisk(input(trunk())).pjsipRedacted)).toEqual({ ok: true, why: '' });
  });

  it.each([
    ['cert_file outside the managed directory', '[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\ncert_file = /etc/shadow'],
    ['key file elsewhere', '[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\npriv_key_file = /root/.ssh/id_rsa'],
    ['another tls method', '[transport-tls]\ntype = transport\nprotocol = tls\nbind = 0.0.0.0:5061\nmethod = sslv23'],
    ['ca list elsewhere', '[transport-tls]\ntype = transport\nca_list_file = /tmp/ca'],
    ['unknown media encryption', '[x]\ntype = endpoint\nmedia_encryption = no'],
    ['non numeric phone number id header', '[x-identify]\ntype = identify\nmatch_header = x-wa-meta-phone-number-id: 12;34'],
    ['another header to match', '[x-identify]\ntype = identify\nmatch_header = x-evil: 1234567'],
    ['verify flag with another value', '[transport-tls]\ntype = transport\nverify_server = maybe'],
    ['unknown protocol', '[transport-x]\ntype = transport\nprotocol = sctp\nbind = 0.0.0.0:5061'],
  ])('rejects %s', (_n, content) => {
    expect(run('validate_pjsip', content).ok).toBe(false);
  });

  it('allows Stasis did only with an E.164 number and only inside a bz-in context', () => {
    const ok = '[bz-in-wa-1a2b3c4d]\nexten => 919800012345,1,NoOp(BetaZen DID +919800012345 (WhatsApp))\n same => n,Stasis(bz-calls,did,+919800012345)\n same => n,Hangup(34)\n';
    expect(run('validate_dialplan', ok)).toEqual({ ok: true, why: '' });
    expect(run('validate_dialplan', ok.replace('[bz-in-wa-1a2b3c4d]', '[bz-internal]')).ok).toBe(false);
    expect(run('validate_dialplan', ok.replace('did,+919800012345', 'did,12345')).ok).toBe(false);
    expect(run('validate_dialplan', ok.replace('did,+919800012345', 'did,+9198;id')).ok).toBe(false);
    expect(run('validate_dialplan', ok.replace('did,+919800012345', 'did,${EXTEN}')).ok).toBe(false);
  });

  it('a configuration with a Meta trunk, a WebRTC endpoint and a fraud-limited endpoint passes the validators in both runtime modes (Phase 11 x 13)', () => {
    const carrier: RenderTrunk = { name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'national0', maxChannels: 5, username: null, password: null, fromDomain: null, dids: [] };
    const mix = (callRuntime: 'controlled' | 'direct'): RenderInput => ({
      revision: 9,
      callRuntime,
      metaTls: { host: 'sip-meta.example.com' },
      trunks: [trunk(), carrier],
      endpoints: [
        { username: 'alice', extension: '1001', displayName: 'Alice', codecs: ['alaw'], maxContacts: 1, passwordMd5: passwordMd5('alice', 'p'), outbound: { trunkName: 'jio-main', callerE164: '+911140000001', allowedPrefixes: ['+91'], maxConcurrent: 2 } },
        { username: 'web1', extension: '1002', displayName: 'Web', codecs: ['ulaw'], maxContacts: 1, passwordMd5: passwordMd5('web1', 'p'), outbound: null, webrtc: true },
      ],
    });
    for (const mode of ['controlled', 'direct'] as const) {
      const r = renderAsterisk(mix(mode));
      expect(r.pjsip).toContain('deny = 127.0.0.2/32'); // the non-WebRTC endpoint
      expect(r.pjsip).toContain('webrtc = yes');
      expect(run('validate_pjsip', r.pjsip)).toEqual({ ok: true, why: '' });
      expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
      expect(run('validate_pjsip', r.pjsipRedacted)).toEqual({ ok: true, why: '' });
    }
    const direct = renderAsterisk(mix('direct')).dialplan;
    expect(direct).toContain('[bz-eplimit]'); // direct mode: the guard limit is rendered and the validator accepts the bzep group
    const controlled = renderAsterisk(mix('controlled')).dialplan;
    expect(controlled).toContain('Stasis(bz-calls,did,+919800012345)'); // controlled mode: the Meta DID goes to the runtime
    expect(controlled).not.toContain('[bz-eplimit]'); // the runtime enforces the limit there
  });
});

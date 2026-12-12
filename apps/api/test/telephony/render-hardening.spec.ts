import { passwordMd5, renderAsterisk, type RenderInput } from '../../src/telephony/asterisk-render';
import { TrunkInput } from '../../src/telephony/sip-model';

const input = (over: Partial<RenderInput> = {}, maxConcurrent?: number, prefixes = ['+91', '+979', '+44']): RenderInput => ({
  revision: 1,
  endpoints: [
    { username: 'alice', extension: '1001', displayName: 'Alice', codecs: ['alaw'], maxContacts: 1, passwordMd5: passwordMd5('alice', 'p'), outbound: { trunkName: 'jio-main', callerE164: '+911140000001', allowedPrefixes: prefixes, ...(maxConcurrent === undefined ? {} : { maxConcurrent }) } },
    { username: 'web1', extension: '1002', displayName: 'Web', codecs: ['ulaw'], maxContacts: 1, passwordMd5: passwordMd5('web1', 'p'), outbound: null, webrtc: true },
  ],
  trunks: [{ name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'national0', maxChannels: 5, username: null, password: null, fromDomain: null, dids: [] }],
  ...over,
});

describe('renderer hardening (ADR-60, ADR-62)', () => {
  it('desk phones cannot be reached from the nginx WebSocket address; WebRTC endpoints can', () => {
    const r = renderAsterisk(input()).pjsip;
    const block = (name: string) => r.split('\n\n').find((b) => new RegExp(`^\\[${name}\\]\\s*\\ntype = endpoint`, 'm').test(b))!;
    expect(block('alice')).toContain('deny = 127.0.0.2/32');
    expect(block('web1')).not.toContain('deny =');
    expect(block('web1')).toContain('webrtc = yes');
  });

  it('a prefix inside an owner-blocked prefix is not rendered, the others are', () => {
    const r = renderAsterisk(input({ fraud: { blockedPrefixes: ['+979'] } })).dialplan;
    expect(r).not.toMatch(/exten => _\+979/);
    expect(r).toMatch(/exten => _\+44/);
    expect(r).toMatch(/exten => _\+91/);
    expect(renderAsterisk(input()).dialplan).toMatch(/exten => _\+979/); // without the policy it is rendered as before
  });

  it('direct mode: the per-endpoint concurrency context and the Gosub are rendered only when a limit is given', () => {
    const none = renderAsterisk(input()).dialplan;
    expect(none).not.toContain('bz-eplimit');
    const d = renderAsterisk(input({ callRuntime: 'direct' }, 3)).dialplan;
    expect(d).toContain('[bz-eplimit]');
    expect(d).toContain('Set(GROUP(bzep)=${ARG1})');
    expect(d).toContain('Gosub(bz-eplimit,s,1(alice,3))');
    expect(d).toContain('Hangup(34)');
    // the limit check comes before the trunk hand-over
    expect(d.indexOf('Gosub(bz-eplimit,s,1(alice,3))')).toBeLessThan(d.indexOf('Goto(bz-out-jio-main,s,1)'));
  });

  it('controlled mode leaves concurrency to the call runtime (no group counting in the dialplan)', () => {
    const c = renderAsterisk(input({ callRuntime: 'controlled' }, 3)).dialplan;
    expect(c).not.toContain('bz-eplimit');
    expect(c).not.toContain('GROUP(bzep)');
  });

  it('is still deterministic with the new inputs', () => {
    const a = renderAsterisk(input({ callRuntime: 'direct', fraud: { blockedPrefixes: ['+979'] } }, 2));
    const b = renderAsterisk(input({ callRuntime: 'direct', fraud: { blockedPrefixes: ['+979'] } }, 2));
    expect(a.sha256).toEqual(b.sha256);
  });

  it('a trunk may not point at the loopback address (it would expose the WebSocket path)', () => {
    const base = { name: 'x-trunk', operator: 'generic', authMode: 'ip', host: '203.0.113.10', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'e164', maxChannels: 2 };
    expect(TrunkInput.safeParse(base).success).toBe(true);
    expect(TrunkInput.safeParse({ ...base, host: '127.0.0.1' }).success).toBe(false);
    expect(TrunkInput.safeParse({ ...base, host: '127.0.0.2' }).success).toBe(false);
    expect(TrunkInput.safeParse({ ...base, matchCidrs: ['127.0.0.0/8'] }).success).toBe(false);
  });
});

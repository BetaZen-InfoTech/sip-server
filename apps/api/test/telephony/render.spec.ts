import { createHash } from 'node:crypto';
import { renderAsterisk, passwordMd5, prefixPatterns, type RenderInput } from '../../src/telephony/asterisk-render';
import { DidInput, EndpointInput, TrunkInput, TrunkPassword, SipClientNetworks, formatNumber, inboundForms } from '../../src/telephony/sip-model';

const input = (over: Partial<RenderInput> = {}): RenderInput => ({
  revision: 7,
  endpoints: [
    {
      username: 'alice',
      extension: '1001',
      displayName: 'Alice A',
      codecs: ['alaw', 'ulaw'],
      maxContacts: 1,
      passwordMd5: passwordMd5('alice', 'Sup3rSecretPassw0rd1234'),
      outbound: { trunkName: 'jio-main', callerE164: '+911140000001', allowedPrefixes: ['+91'] },
    },
    { username: 'bob', extension: '1002', displayName: 'Bob', codecs: ['ulaw'], maxContacts: 2, passwordMd5: passwordMd5('bob', 'x'.repeat(24)), outbound: null },
  ],
  trunks: [
    {
      name: 'jio-main',
      operator: 'jio',
      authMode: 'register',
      host: '203.0.113.10',
      port: 5060,
      transport: 'udp',
      matchCidrs: ['203.0.113.0/28'],
      codecs: ['alaw'],
      dtmfMode: 'rfc4733',
      numberFormat: 'national0',
      maxChannels: 5,
      username: 'carrieruser',
      password: 'CarrierPass99',
      fromDomain: null,
      dids: [
        { e164: '+911140000001', endpointUsername: 'alice', label: 'Main' },
        { e164: '+911140000002', endpointUsername: null, label: '' },
      ],
    },
  ],
  ...over,
});

describe('Asterisk renderer', () => {
  it('is deterministic: same input, same bytes and hashes', () => {
    const a = renderAsterisk(input());
    const b = renderAsterisk(input());
    expect(a.pjsip).toBe(b.pjsip);
    expect(a.dialplan).toBe(b.dialplan);
    expect(a.sha256).toEqual(b.sha256);
    expect(renderAsterisk(input({ revision: 8 })).sha256.pjsip).not.toBe(a.sha256.pjsip); // revision is in the header
  });

  it('never writes endpoint passwords in plain text and redacts the carrier password', () => {
    const r = renderAsterisk(input());
    expect(r.pjsip).not.toContain('Sup3rSecretPassw0rd1234');
    expect(r.pjsip).toContain(`password_digest = MD5:${passwordMd5('alice', 'Sup3rSecretPassw0rd1234')}`);
    expect(r.pjsip).toContain('password = CarrierPass99'); // outbound digest auth needs it in the real file
    expect(r.pjsipRedacted).not.toContain('CarrierPass99');
    expect(r.pjsipRedacted).not.toContain(passwordMd5('alice', 'Sup3rSecretPassw0rd1234'));
    expect(r.pjsipRedacted).toContain('<redacted>');
    expect(r.dialplan).not.toContain('CarrierPass99');
  });

  it('dialplan: no "." wildcard patterns, FILTER on dialled numbers, only allowed functions', () => {
    const { dialplan } = renderAsterisk(input());
    for (const line of dialplan.split('\n')) {
      const m = /^exten => (_[^,]+),/.exec(line);
      if (m) expect(m[1]).not.toMatch(/[.!]/);
    }
    expect(dialplan).toContain('${FILTER(+0123456789,${EXTEN})}');
    expect(dialplan).toContain('GROUP_COUNT');
    const apps = new Set([...dialplan.matchAll(/(?:exten => [^,]+,\d+,| same => n(?:\([a-z]+\))?,)([A-Za-z]+)\(/g)].map((m) => m[1]));
    for (const a of apps) expect(['Answer', 'Echo', 'Hangup', 'NoOp', 'Dial', 'Set', 'GotoIf', 'Goto', 'Gosub', 'Return']).toContain(a);
  });

  it('enforces the trunk channel limit on outbound and inbound routing', () => {
    const { dialplan } = renderAsterisk(input());
    expect(dialplan).toContain('Gosub(bz-limit,s,1(jio-main,5))');
    expect((dialplan.match(/Gosub\(bz-limit,s,1\(jio-main,5\)\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('uses the trunk national format for outbound and the fixed caller ID', () => {
    const { dialplan } = renderAsterisk(input());
    expect(dialplan).toContain('Dial(PJSIP/0${BZ_DEST:3}@trunk-jio-main,60)');
    expect(dialplan).toContain('Set(CALLERID(num)=01140000001)');
    expect(dialplan).toContain('Set(CALLERID(name)=)');
  });

  it('inbound: known DIDs in every carrier form; unknown DID has no extension (404)', () => {
    const { dialplan } = renderAsterisk(input());
    const inbound = dialplan.slice(dialplan.indexOf('[bz-in-jio-main]'));
    for (const f of inboundForms('+911140000001')) expect(inbound).toContain(`exten => ${f},1,`);
    expect(inbound).not.toContain('9999999999');
    expect(inbound).toContain('Dial(PJSIP/alice,30)');
    expect(inbound).toContain('Hangup(21)'); // DID without a destination is refused
  });

  it('declares what the helper must find loaded', () => {
    const r = renderAsterisk(input());
    expect(r.expect.endpoints).toEqual(['alice', 'bob', 'trunk-jio-main']);
    expect(r.expect.contexts).toEqual(expect.arrayContaining(['bz-internal', 'bz-ep-alice', 'bz-in-jio-main']));
  });

  it('prefix patterns are fixed length', () => {
    expect(prefixPatterns('+91')).toEqual(['_+91XXXXXXXXXX']);
    expect(prefixPatterns('+1').every((p) => !p.includes('.'))).toBe(true);
  });

  it('number formats', () => {
    expect(formatNumber('+919876543210', 'national')).toBe('9876543210');
    expect(formatNumber('+919876543210', 'national0')).toBe('09876543210');
    expect(formatNumber('+919876543210', 'e164_noplus')).toBe('919876543210');
    expect(formatNumber('+14155550123', 'national')).toBeNull();
  });
});

describe('SIP input schemas reject config injection', () => {
  const ep = { username: 'alice', extension: '1001', displayName: 'Alice' };
  it.each([
    ['username newline', { ...ep, username: 'alice\n[evil]' }],
    ['username bracket', { ...ep, username: 'a]b[c' }],
    ['trunk- prefix', { ...ep, username: 'trunk-x1' }],
    ['display quote', { ...ep, displayName: 'A" <1>; x' }],
    ['display newline', { ...ep, displayName: 'A\nB' }],
    ['reserved extension', { ...ep, extension: '600' }],
    ['dot in extension', { ...ep, extension: '10.1' }],
    ['unknown key', { ...ep, context: 'default' }],
    ['prefix wildcard', { ...ep, allowedPrefixes: ['+9.'] }],
  ])('endpoint: %s', (_n, body) => {
    expect(EndpointInput.safeParse(body).success).toBe(false);
  });

  it('trunk: hosts, cidrs, passwords', () => {
    const base = { name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', matchCidrs: ['203.0.113.0/28'] };
    expect(TrunkInput.safeParse(base).success).toBe(true);
    for (const bad of [
      { ...base, host: '1.2.3.4\nfoo = bar' },
      { ...base, host: 'a b.example.com' },
      { ...base, matchCidrs: ['0.0.0.0/0'] },
      { ...base, matchCidrs: ['1.2.3.4;x'] },
      { ...base, matchCidrs: [] },
      { ...base, operator: 'mars' },
      { ...base, authMode: 'register' }, // needs username
      { ...base, name: 'Bad Name' },
    ]) expect(TrunkInput.safeParse(bad).success).toBe(false);
    for (const bad of ['ab', 'pa;ss', 'pa#ss', 'pa ss', 'pa"ss', 'pa\\ss', 'a\nb', 'x'.repeat(129)]) expect(TrunkPassword.safeParse(bad).success).toBe(false);
    expect(TrunkPassword.safeParse('Good.Pass-1!').success).toBe(true);
  });

  it('did and networks', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(DidInput.safeParse({ number: '+91 11 4000 0001', trunkId: id }).data?.number).toBe('+911140000001');
    expect(DidInput.safeParse({ number: '12345', trunkId: id }).success).toBe(false);
    expect(DidInput.safeParse({ number: '+911140000001', trunkId: id, label: 'x"y' }).success).toBe(false);
    expect(SipClientNetworks.safeParse(['10.0.0.0/8', '1.2.3.4']).success).toBe(true);
    expect(SipClientNetworks.safeParse(['10.0.0.0/4']).success).toBe(false);
  });
});

describe('Asterisk renderer: call runtime mode', () => {
  const sha = (x: string) => createHash('sha256').update(x, 'utf8').digest('hex');
  // Recorded from the Phase 6 renderer BEFORE callRuntime existed: direct mode must never drift from it.
  const DIRECT_PJSIP = '9b3c74bd78ea5ceaefb58833b87f70468cf6f96ac323a29a903138ee61a523af';
  const DIRECT_DIALPLAN = '6080856e8b79baca1e8bd4b46c9345b5267e7c9db27a629e30aeb63b62e14d2a';

  it('direct mode (the default) is byte-identical to the Phase 6 output', () => {
    for (const r of [renderAsterisk(input()), renderAsterisk(input({ callRuntime: 'direct' }))]) {
      expect(sha(r.pjsip)).toBe(DIRECT_PJSIP);
      expect(sha(r.dialplan)).toBe(DIRECT_DIALPLAN);
      expect(r.dialplan).not.toContain('Stasis');
    }
  });

  it('controlled mode leaves PJSIP untouched and writes the exact Stasis lines', () => {
    const d = renderAsterisk(input());
    const c = renderAsterisk(input({ callRuntime: 'controlled' }));
    expect(c.pjsip).toBe(d.pjsip);
    expect(c.expect).toEqual(d.expect);
    const lines = c.dialplan.split('\n');
    const at = (l: string) => lines.indexOf(l);
    // internal extension: Stasis, fallback label, then the original Dial
    const i = at('exten => 1001,1,NoOp(BetaZen internal call to 1001)');
    expect(lines.slice(i, i + 6)).toEqual([
      'exten => 1001,1,NoOp(BetaZen internal call to 1001)',
      ' same => n,Stasis(bz-calls,ep,alice)',
      ' same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct)',
      ' same => n,Hangup()',
      ' same => n(direct),Dial(PJSIP/alice,30)',
      ' same => n,Hangup()',
    ]);
    // routed DID keeps the channel limit first
    const j = lines.findIndex((l) => l.startsWith('exten => ') && l.includes('NoOp(BetaZen DID +911140000001'));
    expect(lines[j + 1]).toBe(' same => n,Gosub(bz-limit,s,1(jio-main,5))');
    expect(lines.slice(j + 2, j + 7)).toEqual([
      ' same => n,Stasis(bz-calls,ep,alice)',
      ' same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct)',
      ' same => n,Hangup()',
      ' same => n(direct),Dial(PJSIP/alice,30)',
      ' same => n,Hangup()',
    ]);
    // outbound: limit and +91 check stay, the Dial is gone, failure of the runtime is cause 34
    const k = at('[bz-out-jio-main]');
    expect(lines.slice(k, k + 7)).toEqual([
      '[bz-out-jio-main]',
      'exten => s,1,Gosub(bz-limit,s,1(jio-main,5))',
      ' same => n,GotoIf($["${BZ_DEST:0:3}" != "+91"]?reject)',
      ' same => n,Stasis(bz-calls,out,jio-main,${BZ_DEST})',
      ' same => n,Hangup(34)',
      ' same => n(reject),Hangup(21)',
      '',
    ]);
    expect(c.dialplan).not.toContain('@trunk-jio-main');
    // the unrouted DID and the echo test do not change
    expect(c.dialplan).toContain('exten => 600,1,Answer()');
    // 2 endpoints + every inbound form of the one routed DID + 1 outbound context
    expect((c.dialplan.match(/Stasis\(/g) ?? []).length).toBe(2 + inboundForms('+911140000001').length + 1);
  });
});

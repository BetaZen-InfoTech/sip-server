import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { passwordMd5, renderAsterisk, type RenderInput } from '../../src/telephony/asterisk-render';

/**
 * The root helper (deploy/bz-helper) re-validates the generated Asterisk files line by line before
 * installing them. These tests run its real validator functions (extracted between the BEGIN/END
 * markers) in bash against what the renderer emits, and against hostile files. Skipped without bash.
 */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

const base = (): RenderInput => ({
  revision: 3,
  endpoints: [
    { username: 'alice', extension: '1001', displayName: 'Alice (A), x@y & Co', codecs: ['alaw', 'ulaw'], maxContacts: 1, passwordMd5: passwordMd5('alice', 'p'), outbound: { trunkName: 'jio-main', callerE164: '+911140000001', allowedPrefixes: ['+91', '+1'] } },
    { username: 'bob.b', extension: '1002', displayName: 'Bob', codecs: ['ulaw'], maxContacts: 2, passwordMd5: passwordMd5('bob.b', 'x'), outbound: null },
  ],
  trunks: [
    { name: 'jio-main', operator: 'jio', authMode: 'register', host: '203.0.113.10', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'national0', maxChannels: 5, username: 'carrier.user', password: 'Carr1er!Pass$', fromDomain: 'sip.example.com', dids: [{ e164: '+911140000001', endpointUsername: 'alice', label: 'Main line' }, { e164: '+911140000002', endpointUsername: null, label: '' }] },
    { name: 'ip-trunk', operator: 'generic', authMode: 'ip', host: 'sip.carrier.example', port: 5080, transport: 'tcp', matchCidrs: ['198.51.100.0/24'], codecs: ['ulaw'], dtmfMode: 'info', numberFormat: 'e164_noplus', maxChannels: 2, username: null, password: null, fromDomain: null, dids: [] },
  ],
});

d('bz-helper content validators', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-validate-'));
  const src = readFileSync(HELPER, 'utf8');
  const a = src.indexOf('# --- BEGIN content validators');
  const b = src.indexOf('# --- END content validators');
  writeFileSync(join(dir, 'validators.sh'), src.slice(a, b));

  const run = (fn: 'validate_pjsip' | 'validate_dialplan', content: string) => {
    writeFileSync(join(dir, 'in.conf'), content);
    // relative names + cwd keep Windows (Git Bash) and Linux paths identical
    const r = spawnSync('bash', ['-c', `. ./validators.sh; ${fn} ./in.conf`], { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, why: r.stdout.trim() };
  };

  it('accepts everything the renderer emits (empty, endpoints, both trunk modes)', () => {
    for (const input of [{ ...base(), endpoints: [], trunks: [] }, base()]) {
      const r = renderAsterisk(input);
      expect(run('validate_pjsip', r.pjsip)).toEqual({ ok: true, why: '' });
      expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
    }
  });

  it.each([
    ['#include /etc/passwd', 'pjsip'],
    ['[x]\ntype = endpoint\nmystery = 1', 'pjsip'],
    ['[x]\ntype = global', 'pjsip'],
    ['[x]\ntype = endpoint\ncontext = a;b', 'pjsip'],
    ['[x]\ntype = endpoint\ncontext = `id`', 'pjsip'],
    ['[X]\ntype = endpoint', 'pjsip'],
    ['[x]\ntype = endpoint\n;-- hidden\n', 'pjsip'],
    ['[x]\ncontext = a', 'pjsip'],
    ['type = endpoint', 'pjsip'],
    ['[transport-udp]\ntype = transport\nbind = evil', 'pjsip'],
  ])('rejects hostile pjsip %j', (content) => {
    expect(run('validate_pjsip', content).ok).toBe(false);
  });

  it.each([
    '#include /etc/asterisk/x.conf',
    '[bz-x]\nexten => s,1,System(id)',
    '[bz-x]\nexten => s,1,NoOp(${SHELL(id)})',
    '[bz-x]\nexten => s,1,NoOp(${shell(id)})',
    '[bz-x]\nexten => s,1,Set(BZ_DEST=${FILE(/etc/passwd)})',
    '[bz-x]\nexten => s,1,Set(FOO=bar)',
    '[bz-x]\nexten => s,1,Dial(PJSIP/a&PJSIP/b,30)',
    '[bz-x]\nexten => s,1,Dial(Local/x@y,30)',
    '[bz-x]\nexten => _X.,1,Hangup()',
    '[x]\nexten => s,1,Hangup()',
    'exten => s,1,Hangup()',
    '[bz-x]\nexten => s,1,Hangup() ; trailing',
    '[bz-x]\nexten => s,1,Goto(default,s,1)',
    '[bz-x]\nexten => s,1,Gosub(other,s,1(a,1))',
    '[bz-x]\nexten => s,1,Exec(Hangup)',
    '[bz-x]\nexten => s,1,NoOp(${EXTEN})',
    '[bz-x]\ninclude => default',
    '[bz-x]\nexten => s,1,GotoIf($[${CURL(http://x)} > 1]?a)',
    '[bz-x]\nexten => s,1,GotoIf($[ SHELL (id) ]?full)',
    '[bz-x]\nexten => s,1,NoOp(x)\nexten => s,n,Set(CALLERID(num)=${SHELL (id)})',
  ])('rejects hostile dialplan %j', (content) => {
    expect(run('validate_dialplan', content).ok).toBe(false);
  });

  it('accepts the controlled-mode (Stasis) output, with and without trunks and endpoints', () => {
    for (const input of [{ ...base(), callRuntime: 'controlled' as const }, { ...base(), endpoints: [], trunks: [], callRuntime: 'controlled' as const }]) {
      const r = renderAsterisk(input);
      expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
    }
    expect(renderAsterisk({ ...base(), callRuntime: 'controlled' }).dialplan).toContain('Stasis(bz-calls,out,jio-main,${BZ_DEST})');
  });

  const EP = ' same => n,Stasis(bz-calls,ep,alice)';
  const IF = ' same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct)';
  it.each([
    ['another app name', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,Stasis(other-app,ep,alice)'],
    ['extra argument after ep', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,Stasis(bz-calls,ep,alice,extra)'],
    ['extra argument after out', '[bz-out-t1]\nexten => s,1,Stasis(bz-calls,out,t1,${BZ_DEST},x)'],
    ['no arguments', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls)'],
    ['empty ep user', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,)'],
    ['SHELL in args', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,${SHELL(id)})'],
    ['SHELL in out args', '[bz-out-t1]\nexten => s,1,Stasis(bz-calls,out,t1,${SHELL(id)})'],
    ['out with a literal destination', '[bz-out-t1]\nexten => s,1,Stasis(bz-calls,out,t1,+919999999999)'],
    ['out with another variable', '[bz-out-t1]\nexten => s,1,Stasis(bz-calls,out,t1,${EXTEN})'],
    ['out inside bz-internal', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,out,t1,${BZ_DEST})'],
    ['out inside bz-in-*', '[bz-in-t1]\nexten => 1,1,Stasis(bz-calls,out,t1,${BZ_DEST})'],
    ['out inside bz-ep-*', '[bz-ep-alice]\nexten => 1,1,Stasis(bz-calls,out,t1,${BZ_DEST})'],
    ["out inside another trunk's context", '[bz-out-t2]\nexten => s,1,Stasis(bz-calls,out,t1,${BZ_DEST})'],
    ['out trunk name is a prefix of the context', '[bz-out-t10]\nexten => s,1,Stasis(bz-calls,out,t1,${BZ_DEST})'],
    ['ep inside bz-out-*', '[bz-out-t1]\nexten => s,1,Stasis(bz-calls,ep,alice)'],
    ['ep inside bz-ep-*', '[bz-ep-alice]\nexten => 1,1,Stasis(bz-calls,ep,alice)'],
    ['ep inside bz-limit', '[bz-limit]\nexten => s,1,Stasis(bz-calls,ep,alice)'],
    ['ep with a variable', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,${EXTEN})'],
    ['ep with a variable inside a name', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,ali${X}ce)'],
    ['ep with a comma list', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,alice,bob)'],
    ['ep name too short', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,al)'],
    ['stray space after the comma', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls, ep,alice)'],
    ['stray space before the comma', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls ,ep,alice)'],
    ['stray space inside the parentheses', '[bz-internal]\nexten => 1001,1,Stasis( bz-calls,ep,alice)'],
    ['trailing space after Stasis', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,ep,alice) '],
    ['upper-case app name', '[bz-internal]\nexten => 1001,1,Stasis(BZ-CALLS,ep,alice)'],
    ['unknown mode', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,leg,alice)'],
    ['lower-case stasis application', '[bz-internal]\nexten => 1001,1,stasis(bz-calls,ep,alice)'],
    ['GotoIf to another label', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?reject)'],
    ['GotoIf to a label of another context', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct,x)'],
    ['GotoIf with a different status', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${STASISSTATUS}" = "SUCCESS"]?direct)'],
    ['GotoIf with extra spaces', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${STASISSTATUS}"  = "FAILED"]?direct)'],
    ['GotoIf with an else branch', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${STASISSTATUS}" = "FAILED"]?direct:evil)'],
    ['GotoIf comparing another variable', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${EXTEN}" = "FAILED"]?direct)'],
    ['GotoIf with a function in the test', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,GotoIf($["${FILE(/etc/passwd)}" = "FAILED"]?direct)'],
    ['a label name that is not lowercase', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n(Direct),Hangup()'],
  ])('rejects hostile Stasis dialplan: %s', (_n, content) => {
    expect(run('validate_dialplan', content).ok).toBe(false);
  });

  it('accepts the minimal valid Stasis building blocks (so the hostile cases above fail for the right reason)', () => {
    const ok = (c: string) => run('validate_dialplan', c).ok;
    expect(ok(['[bz-internal]', 'exten => 1001,1,NoOp(x)', EP, IF, ' same => n(direct),Hangup()'].join('\n'))).toBe(true);
    expect(ok(['[bz-in-t1]', 'exten => 1,1,NoOp(x)', EP].join('\n'))).toBe(true);
    expect(ok('[bz-out-t1]\nexten => s,1,Stasis(bz-calls,out,t1,${BZ_DEST})')).toBe(true);
  });

  it('names that merely contain a dangerous word are fine (usernames, trunk names, labels)', () => {
    const input = base();
    input.endpoints[1]!.username = 'odbc';
    input.trunks[1]!.name = 'realtime-main';
    input.trunks[0]!.dids[0]!.label = 'Realtime originate line';
    const r = renderAsterisk(input);
    expect(run('validate_pjsip', r.pjsip)).toEqual({ ok: true, why: '' });
    expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
  });

  it('firewall CIDR check accepts /8../32 and rejects the rest; Asterisk endpoint line with caller ID matches', () => {
    const fwStart = src.indexOf('valid_cidr() {');
    const fwEnd = src.indexOf('op_firewall_sip() {');
    writeFileSync(join(dir, 'fw.sh'), src.slice(fwStart, fwEnd));
    const check = (c: string) => spawnSync('bash', ['-c', `. ./fw.sh; valid_cidr '${c}'`], { cwd: dir }).status === 0;
    for (const c of ['10.0.0.0/8', '11.0.0.0/9', '10.0.0.0/10', '203.0.113.0/28', '1.2.3.4', '1.2.3.4/32']) expect(check(c)).toBe(true);
    for (const c of ['10.0.0.0/7', '10.0.0.0/08', '10.0.0.0/33', '10.0.0.0/', '256.0.0.1']) expect(check(c)).toBe(false);
    // the post-reload check must accept `Endpoint:  alice/100   Unavailable` (name followed by /callerid)
    const line = ' Endpoint:  alice/1001                                          Unavailable   0 of inf';
    const quoted = src.match(/(\"\^ \*Endpoint:.*?\)\")\s*\|\|/)![1]!; // the double-quoted pattern, exactly as written in the helper
    const m = (n: string) => spawnSync('bash', ['-c', `name=${n}; pat=${quoted}; grep -Eq "$pat"`], { input: line }).status === 0;
    expect(m('alice')).toBe(true);
    expect(m('bob')).toBe(false);
  });
});

d('bz-helper content validators: WebRTC and join (Phase 9)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-validate-rtc-'));
  const src = readFileSync(HELPER, 'utf8');
  writeFileSync(join(dir, 'validators.sh'), src.slice(src.indexOf('# --- BEGIN content validators'), src.indexOf('# --- END content validators')));
  const run = (fn: 'validate_pjsip' | 'validate_dialplan', content: string) => {
    writeFileSync(join(dir, 'in.conf'), content);
    const r = spawnSync('bash', ['-c', `. ./validators.sh; ${fn} ./in.conf`], { cwd: dir, encoding: 'utf8' });
    return { ok: r.status === 0, why: r.stdout.trim() };
  };
  const webrtcBase = (): RenderInput => {
    const b = base();
    return { ...b, callRuntime: 'controlled', join: true, endpoints: b.endpoints.map((e, i) => (i === 1 ? { ...e, webrtc: true } : e)) };
  };

  it('accepts everything the renderer emits for WebRTC endpoints and bzjoin', () => {
    const r = renderAsterisk(webrtcBase());
    expect(r.pjsip).toContain('[transport-ws]');
    expect(r.dialplan).toContain('bzjoin');
    expect(run('validate_pjsip', r.pjsip)).toEqual({ ok: true, why: '' });
    expect(run('validate_dialplan', r.dialplan)).toEqual({ ok: true, why: '' });
  });

  it.each([
    ['webrtc = no', '[x]\ntype = endpoint\nwebrtc = no'],
    ['webrtc with a list', '[x]\ntype = endpoint\nwebrtc = yes,no'],
    ['rtp_timeout not a number', '[x]\ntype = endpoint\nrtp_timeout = abc'],
    ['rtp_timeout too long', '[x]\ntype = endpoint\nrtp_timeout = 99999'],
    ['rtp_timeout negative', '[x]\ntype = endpoint\nrtp_timeout = -1'],
    ['unknown transport protocol', '[transport-x]\ntype = transport\nprotocol = sip'],
    ['wss protocol is not rendered (nginx terminates TLS)', '[transport-x]\ntype = transport\nprotocol = wss'],
    ['an undocumented dtls key', '[x]\ntype = endpoint\nmedia_encryption = dtls'],
  ])('rejects hostile pjsip: %s', (_n, content) => {
    expect(run('validate_pjsip', content).ok).toBe(false);
  });

  it('accepts the three protocols and the two WebRTC keys', () => {
    for (const p of ['udp', 'tcp', 'ws']) expect(run('validate_pjsip', `[transport-x]\ntype = transport\nprotocol = ${p}`).ok).toBe(true);
    expect(run('validate_pjsip', '[x]\ntype = endpoint\nwebrtc = yes\nrtp_timeout = 15').ok).toBe(true);
  });

  const JOIN = 'exten => bzjoin,1,Stasis(bz-calls,join)\n same => n,Hangup(21)';
  it('accepts Stasis join only on exten bzjoin inside bz-internal', () => {
    expect(run('validate_dialplan', `[bz-internal]\n${JOIN}`).ok).toBe(true);
  });
  it.each([
    ['another extension', '[bz-internal]\nexten => 1001,1,Stasis(bz-calls,join)'],
    ['bzjoin on a later line of another extension', '[bz-internal]\nexten => 1001,1,NoOp(x)\n same => n,Stasis(bz-calls,join)'],
    ['bz-ep context', `[bz-ep-alice]\n${JOIN}`],
    ['bz-in context', `[bz-in-t1]\n${JOIN}`],
    ['bz-out context', `[bz-out-t1]\n${JOIN}`],
    ['bz-limit context', `[bz-limit]\n${JOIN}`],
    ['join with an extra argument', '[bz-internal]\nexten => bzjoin,1,Stasis(bz-calls,join,x)'],
    ['join with a variable', '[bz-internal]\nexten => bzjoin,1,Stasis(bz-calls,join,${EXTEN})'],
    ['join in another app', '[bz-internal]\nexten => bzjoin,1,Stasis(other,join)'],
    ['upper-case join', '[bz-internal]\nexten => bzjoin,1,Stasis(bz-calls,JOIN)'],
  ])('rejects hostile join dialplan: %s', (_n, content) => {
    expect(run('validate_dialplan', content).ok).toBe(false);
  });
});

/** The coturn renderers and the relay range check of `bz-helper turn-apply` (the pure parts, run in bash). */
d('bz-helper turn renderers (Phase 9)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-turn-'));
  const src = readFileSync(HELPER, 'utf8');
  writeFileSync(join(dir, 'turn.sh'), src.slice(src.indexOf('# --- BEGIN turn renderers'), src.indexOf('# --- END turn renderers')));
  const sh = (cmd: string) => spawnSync('bash', ['-c', `. ./turn.sh; ${cmd}`], { cwd: dir, encoding: 'utf8' });
  const SECRET = 'a'.repeat(64);

  it('validates the relay port range', () => {
    const ok = (a: number | string, b: number | string) => sh(`valid_turn_range ${a} ${b}`).status === 0;
    expect(ok(49152, 49999)).toBe(true);
    expect(ok(30000, 30099)).toBe(true); // exactly 100 ports
    expect(ok(30000, 30098)).toBe(false); // too few
    expect(ok(30000, 46384)).toBe(false); // more than 16384
    expect(ok(1024, 1123)).toBe(true);
    expect(ok(1000, 1200)).toBe(false); // below 1024
    expect(ok(65000, 65536)).toBe(false); // above 65535
    expect(ok(9900, 10050)).toBe(false); // overlaps the RTP range
    expect(ok(19950, 20100)).toBe(false);
    expect(ok(5000, 5200)).toBe(false); // covers 5060 (SIP)
    expect(ok(3400, 3600)).toBe(false); // covers 3478
    expect(ok(5300, 5400)).toBe(false); // covers 5349
    expect(ok(8000, 8100)).toBe(false); // covers 8088 (ARI)
    expect(ok(2900, 3100)).toBe(false); // covers 3000 and 3001 (API)
    expect(ok(27000, 27100)).toBe(false); // covers MongoDB
    expect(ok(6300, 6400)).toBe(false); // covers Redis
    expect(ok('abc', 49999)).toBe(false);
    expect(ok('49152; reboot', 49999)).toBe(false);
    expect(ok(49999, 49152)).toBe(false);
    expect(ok('', '')).toBe(false);
  });

  it('checks IPv4 literals', () => {
    for (const ip of ['203.0.113.7', '8.8.8.8', '10.0.0.1']) expect(sh(`turn_valid_ipv4 ${ip}`).status).toBe(0);
    for (const ip of ['256.1.1.1', '1.2.3', '1.2.3.4.5', 'a.b.c.d', '01.2.3.4', '1.2.3.4;id']) expect(sh(`turn_valid_ipv4 '${ip}'`).status).not.toBe(0);
  });

  it('renders a turnserver.conf that is never an open relay', () => {
    const r = sh(`render_turnserver_conf 203.0.113.7 ${SECRET} betazen 49152 49999 no`);
    expect(r.status).toBe(0);
    const c = r.stdout;
    expect(c.split('\n')[0]).toContain('Managed by BetaZen SIP Controller');
    const kv = new Map(c.split('\n').filter((l) => /^[a-z-]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    expect(kv.get('listening-ip')).toBe('203.0.113.7');
    expect(kv.get('relay-ip')).toBe('203.0.113.7');
    expect(kv.get('allowed-peer-ip')).toBe('203.0.113.7');
    expect(kv.get('min-port')).toBe('49152');
    expect(kv.get('max-port')).toBe('49999');
    expect(kv.get('total-quota')).toBe('848');
    expect(kv.get('static-auth-secret')).toBe(SECRET);
    for (const flag of ['use-auth-secret', 'fingerprint', 'no-cli', 'no-tcp-relay', 'no-multicast-peers', 'no-rfc5780', 'no-dtls', 'no-tls']) expect(c).toMatch(new RegExp(`^${flag}$`, 'm'));
    expect(c).not.toContain('tls-listening-port');
    expect(c).not.toContain('cert=');
    // deny everything first, then every private/loopback/link-local range explicitly, then allow only this server
    const denied = c.split('\n').filter((l) => l.startsWith('denied-peer-ip='));
    expect(denied[0]).toBe('denied-peer-ip=0.0.0.0-255.255.255.255');
    for (const range of ['10.0.0.0-10.255.255.255', '127.0.0.0-127.255.255.255', '169.254.0.0-169.254.255.255', '172.16.0.0-172.31.255.255', '192.168.0.0-192.168.255.255', '100.64.0.0-100.127.255.255', '224.0.0.0-255.255.255.255']) {
      expect(denied).toContain(`denied-peer-ip=${range}`);
    }
    expect(denied).toContain('denied-peer-ip=::1');
    expect(c.indexOf('denied-peer-ip=0.0.0.0-255.255.255.255')).toBeLessThan(c.indexOf('allowed-peer-ip='));
    expect(c.match(/^allowed-peer-ip=/gm)).toHaveLength(1);
    // no user list: only time-limited REST credentials (use-auth-secret)
    expect(c).not.toMatch(/^user=/m);
    expect(c).not.toMatch(/^lt-cred-mech/m);
  });

  it('adds the TLS listener, certificate and realm only with TLS', () => {
    const c = sh(`render_turnserver_conf 203.0.113.7 ${SECRET} turn.example.com 49152 49999 yes`).stdout;
    expect(c).toContain('tls-listening-port=5349');
    expect(c).toContain('cert=/etc/coturn/tls/fullchain.pem');
    expect(c).toContain('pkey=/etc/coturn/tls/privkey.pem');
    expect(c).toContain('realm=turn.example.com');
    expect(c).toMatch(/^no-tlsv1$/m);
    expect(c).not.toMatch(/^no-tls$/m);
  });

  it('renders egress rules that let relayed media reach only Asterisk RTP on this host', () => {
    const n = sh('render_turn_nft 203.0.113.7 49152 49999').stdout;
    expect(n).toContain('table inet betazen_turn');
    expect(n).toContain('meta skuid "turnserver" udp sport 49152-49999 ip daddr 203.0.113.7 udp dport 10000-20000 accept');
    expect(n).toContain('meta skuid "turnserver" udp sport 49152-49999 drop');
    expect(n).toContain('meta skuid "turnserver" tcp sport 49152-49999 drop');
    // the accept rule comes before the drop rule
    expect(n.indexOf('dport 10000-20000 accept')).toBeLessThan(n.indexOf('udp sport 49152-49999 drop'));
    expect(n).toContain('delete table inet betazen_turn'); // idempotent reload
  });
});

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

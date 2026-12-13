import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { OP_SCHEMAS, PAYLOAD_SCHEMAS, helperSteps } from '../../src/agent/ops';
import { parseKeyring } from '../../src/security/secret-vault';

/** AGT-02: the three new operations, their argv mapping, and the real helper functions run in bash. */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0 && spawnSync('openssl', ['version']).status === 0;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('AGT-02 operation schemas and argv', () => {
  it('secret.rotate takes only ari or turn and maps to fixed argv', () => {
    expect(helperSteps('secret.rotate', { target: 'ari' })).toEqual([{ argv: ['secret-rotate', 'ari'] }]);
    expect(helperSteps('secret.rotate', { target: 'turn' })).toEqual([{ argv: ['secret-rotate', 'turn'] }]);
    for (const bad of [{ target: 'asterisk' }, { target: 'ari; id' }, { target: 'ari', value: 'x' }, {}, { target: '--help' }]) expect(OP_SCHEMAS['secret.rotate'].safeParse(bad).success).toBe(false);
    expect(() => helperSteps('secret.rotate', { target: 'x' })).toThrow();
  });

  it('vault.key_add takes nothing: no key material and no version number travel from the API', () => {
    expect(helperSteps('vault.key_add', {})).toEqual([{ argv: ['vault-key-add'] }]);
    expect(OP_SCHEMAS['vault.key_add'].safeParse({ key: 'x' }).success).toBe(false);
    expect(PAYLOAD_SCHEMAS['vault.key_add' as never]).toBeUndefined();
  });

  it('asterisk.validate pipes the candidate files on stdin only when they match the hashes', () => {
    const files = { pjsip: '[a]\ntype=endpoint\n', dialplan: '[from]\nexten => s,1,Hangup()\n' };
    const params = { sha256: { pjsip: sha(files.pjsip), dialplan: sha(files.dialplan) } };
    const steps = helperSteps('asterisk.validate', params, files);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.argv).toEqual(['asterisk-validate', String(Buffer.byteLength(files.pjsip)), params.sha256.pjsip, String(Buffer.byteLength(files.dialplan)), params.sha256.dialplan]);
    expect(steps[0]!.stdin).toBe(files.pjsip + files.dialplan);
    expect(() => helperSteps('asterisk.validate', params, { ...files, dialplan: 'changed' })).toThrow(/hashes/);
    expect(() => helperSteps('asterisk.validate', params, undefined)).toThrow();
    expect(() => helperSteps('asterisk.validate', { sha256: { pjsip: 'x', dialplan: 'y' } }, files)).toThrow();
  });
});

const d = hasBash ? describe : describe.skip;

d('bz-helper AGT-02 functions (real bash)', () => {
  const src = readFileSync(HELPER, 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'bz-agt02-'));
  const cut = (a: string, b: string) => src.slice(src.indexOf(a), src.indexOf(b));
  const fn = (name: string) => {
    const i = src.indexOf(`\n${name}() {`);
    return src.slice(i + 1, src.indexOf('\n}\n', i) + 3);
  };
  writeFileSync(join(dir, 'lib.sh'), [
    'die() { echo "ERROR: $*" >&2; exit 2; }', 'say() { echo "$*"; }',
    '# the test user may not own files as a Linux root would: ownership is not what is tested here', 'chown() { :; }',
    'need_cmds() { local c; for c in "$@"; do command -v "$c" >/dev/null || die "$c is not installed"; done; }',
    fn('b64_is_32_bytes'),
    cut('# --- BEGIN agt02 validators', '# --- END agt02 validators'),
    fn('op_vault_key_add'),
  ].join('\n'));
  const bash = (script: string, env: Record<string, string> = {}) => {
    const r = spawnSync('bash', ['-c', `set -euo pipefail; . ./lib.sh; ${script}`], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const key = () => randomBytes(32).toString('base64');

  it('has LF endings only and parses', () => {
    expect(src.includes('\r')).toBe(false);
    expect(spawnSync('bash', ['-n', HELPER]).status).toBe(0);
  });

  it('valid_secret_target accepts exactly ari and turn', () => {
    for (const t of ['ari', 'turn']) expect(bash(`valid_secret_target ${t}`).code).toBe(0);
    for (const t of ['', 'ARI', 'ari2', 'asterisk', '../x']) expect(bash(`valid_secret_target '${t}'`).code).not.toBe(0);
  });

  it('vault_keyring_add appends the next version, makes it current and keeps every old key byte for byte', () => {
    const k1 = key();
    const k2 = key();
    const v1 = JSON.stringify({ current: 1, keys: { '1': k1 } });
    const out = bash(`vault_keyring_add '${v1}' '${k2}'`);
    expect(out.code).toBe(0);
    const ring = parseKeyring(out.out);
    expect(ring.current).toBe(2);
    expect(ring.keys.get(1)!.toString('base64')).toBe(k1);
    expect(ring.keys.get(2)!.toString('base64')).toBe(k2);
    const k3 = key();
    const again = parseKeyring(bash(`vault_keyring_add '${out.out.trim()}' '${k3}'`).out);
    expect(again.current).toBe(3);
    expect([...again.keys.keys()]).toEqual([1, 2, 3]);
  });

  it('vault_keyring_add refuses anything but the installer format and a bad new key', () => {
    const k = key();
    const good = JSON.stringify({ current: 1, keys: { '1': k } });
    for (const bad of ['', '{}', '{"current":1,"keys":{"1":"short"}}', `{"current":2,"keys":{"1":"${k}"}}`, `{"current":1,"keys":{"1":"${k}"}} extra`, `{"current":1,"keys":{"1":"${k}","1":"${k}x"}}`, `{"current":"1","keys":{"1":"${k}"}}`]) {
      expect(bash(`vault_keyring_add '${bad}' '${key()}'`).code).not.toBe(0);
    }
    for (const badKey of ['', 'AAAA', `${k};id`, `${k}${k}`]) expect(bash(`vault_keyring_add '${good}' '${badKey}'`).code).not.toBe(0);
  });

  it('vault-key-add rewrites master.key atomically: old keys kept, new one current, key never printed', () => {
    const etc = mkdtempSync(join(tmpdir(), 'bz-etc-'));
    const file = join(etc, 'master.key');
    const k1 = key();
    writeFileSync(file, `{"current":1,"keys":{"1":"${k1}"}}\n`);
    chmodSync(file, 0o400);
    const r = bash('op_vault_key_add', { BZ_ETC: etc });
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const ring = parseKeyring(readFileSync(file, 'utf8'));
    expect(ring.current).toBe(2);
    expect(ring.keys.get(1)!.toString('base64')).toBe(k1);
    const newKey = ring.keys.get(2)!.toString('base64');
    expect(r.out).not.toContain(newKey);
    expect(r.out).not.toContain(k1);
    // run again: a third version, still every old key
    expect(bash('op_vault_key_add', { BZ_ETC: etc }).code).toBe(0);
    const ring3 = parseKeyring(readFileSync(file, 'utf8'));
    expect([ring3.current, ...ring3.keys.keys()]).toEqual([3, 1, 2, 3]);
    expect(ring3.keys.get(2)!.toString('base64')).toBe(newKey);
  });

  it('vault-key-add leaves a damaged or foreign-format file untouched and fails', () => {
    const etc = mkdtempSync(join(tmpdir(), 'bz-etc-'));
    const file = join(etc, 'master.key');
    const damaged = '{"current":1,"keys":{"1":"not-base64"}}\n';
    writeFileSync(file, damaged);
    const r = bash('op_vault_key_add', { BZ_ETC: etc });
    expect(r.code).not.toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(damaged);
    expect(bash('op_vault_key_add', { BZ_ETC: join(etc, 'missing') }).code).not.toBe(0);
  });

  it('secret-rotate never prints, logs or passes the new secret on a command line', () => {
    const body = fn('op_secret_rotate');
    // The secret variables may be assigned, piped and written to files, but never echoed, said or put in argv of a visible command.
    for (const v of ['newpw', 'newsec', 'crypt']) {
      const lines = body.split('\n').filter((l) => new RegExp(`\\$\\{?${v}\\b`).test(l));
      for (const l of lines) {
        expect(l).not.toMatch(/\b(say|echo)\b/);
        expect(l).not.toMatch(/\bdie\b.*\$\{?(newpw|newsec|crypt)/);
      }
    }
    // curl gets its credentials from stdin (-K -), never as -u user:password
    expect(body).toContain('-K -');
    expect(body).not.toMatch(/curl[^\n]*\s-u\s/);
    // the previous files are restored when the reload or the verification fails
    expect(body).toMatch(/ari_rotate_restore/);
    expect(body).toMatch(/turn_rotate_restore/);
  });

  it('asterisk-validate and secret-rotate are in the helper dispatcher and the header usage', () => {
    for (const op of ['secret-rotate', 'vault-key-add', 'asterisk-validate']) {
      expect(src).toMatch(new RegExp(`^  ${op}\\) op_`, 'm'));
    }
  });
});

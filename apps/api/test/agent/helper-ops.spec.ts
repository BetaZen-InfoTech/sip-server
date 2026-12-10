import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ageIdentity, ageRecipient } from '../../src/ops/age-keys';

/**
 * Phase 12: the root helper's operation validators and the archive listing check, run for real in
 * bash (extracted between the BEGIN/END markers). Skipped without bash.
 */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

d('bz-helper ops validators', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-ops-val-'));
  const src = readFileSync(HELPER, 'utf8');
  const a = src.indexOf('# --- BEGIN ops validators');
  const b = src.indexOf('# --- END ops validators');
  writeFileSync(join(dir, 'ops.sh'), src.slice(a, b));
  const sh = (script: string, input?: string) => spawnSync('bash', ['-c', `. ./ops.sh; ${script}`], { cwd: dir, encoding: 'utf8', input });
  const ok = (fn: string, v: string) => sh(`${fn} "$1"`.replace('"$1"', JSON.stringify(v))).status === 0;

  const priv = Buffer.alloc(32, 7);

  it('accepts exactly the shapes the API produces', () => {
    expect(ok('valid_backup_id', 'bk-20261210T100000Z-0a1b2c')).toBe(true);
    expect(ok('valid_run_id', '123e4567-e89b-12d3-a456-426614174000')).toBe(true);
    expect(ok('valid_recipient', ageRecipient(priv))).toBe(true);
    expect(ok('valid_identity', ageIdentity(priv))).toBe(true);
    expect(ok('valid_hhmm', '02:30')).toBe(true);
    expect(ok('valid_version', '0.7.10')).toBe(true);
    expect(ok('valid_release_dir', '0.7.0-0123456789ab')).toBe(true);
    expect(ok('valid_https_url', 'https://releases.example.com:8443/betazen/v1')).toBe(true);
  });

  it('rejects everything else', () => {
    expect(ok('valid_backup_id', 'bk-20261210T100000Z-0a1b2c/../x')).toBe(false);
    expect(ok('valid_backup_id', '../../etc/passwd')).toBe(false);
    expect(ok('valid_run_id', 'not-a-uuid')).toBe(false);
    expect(ok('valid_recipient', ageIdentity(priv))).toBe(false);
    expect(ok('valid_identity', ageRecipient(priv))).toBe(false);
    expect(ok('valid_hhmm', '24:00')).toBe(false);
    expect(ok('valid_version', '1.2')).toBe(false);
    expect(ok('valid_version', '1.2.3; rm -rf /')).toBe(false);
    expect(ok('valid_release_dir', '0.7.0-../../x')).toBe(false);
    expect(ok('valid_https_url', 'http://example.com/x')).toBe(false);
    expect(ok('valid_https_url', 'https://example.com/x y')).toBe(false);
    expect(ok('valid_https_url', 'https://example.com/$(id)')).toBe(false);
    expect(ok('valid_https_url', 'https://example.com/a?b=1')).toBe(false);
  });

  it('accepts object storage on a public DNS name only (no decimal, hex or dotted IP literals, no local names)', () => {
    expect(ok('valid_storage_url', 'https://s3.eu-central-1.amazonaws.com/bucket')).toBe(true);
    expect(ok('valid_storage_url', 'https://objects.example.org:9000')).toBe(true);
    for (const bad of ['https://2130706433/', 'https://0xa9fea9fe/', 'https://127.0.0.1/', 'https://169.254.169.254/x', 'https://localhost/', 'https://box.internal/', 'https://nas.local/', 'https://10.0.0.5/', 'http://example.com/']) {
      expect(ok('valid_storage_url', bad)).toBe(false);
    }
  });

  it('refuses access key ids and secrets that could inject curl options', () => {
    expect(ok('valid_s3_key_id', 'AKIAIOSFODNN7EXAMPLE')).toBe(true);
    expect(ok('valid_s3_secret', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe(true);
    expect(ok('valid_s3_secret', 'x\noutput = "/etc/cron.d/bz"\nurl = "https://evil/x"')).toBe(false);
    expect(ok('valid_s3_secret', 'has space in it')).toBe(false);
    expect(ok('valid_s3_key_id', 'key"id')).toBe(false);
    expect(ok('valid_s3_secret', 'short')).toBe(false);
  });

  it('never restores into a MongoDB system database', () => {
    expect(ok('valid_restore_db', 'betazen_sip')).toBe(true);
    for (const bad of ['admin', 'config', 'local', 'a.b', 'x y', '']) expect(ok('valid_restore_db', bad)).toBe(false);
  });

  it('counts master key length in bytes: every random 32-byte key passes, 31 and 33 bytes do not', () => {
    for (let i = 0; i < 60; i++) expect(ok('b64_is_32_bytes', randomBytes(32).toString('base64'))).toBe(true);
    expect(ok('b64_is_32_bytes', randomBytes(31).toString('base64'))).toBe(false);
    expect(ok('b64_is_32_bytes', randomBytes(33).toString('base64'))).toBe(false);
    expect(ok('b64_is_32_bytes', '!!!not base64!!!')).toBe(false);
  });

  it('only a strictly newer version is an upgrade', () => {
    const gt = (a: string, b: string) => sh(`version_gt ${a} ${b}`).status === 0;
    expect(gt('0.7.0', '0.6.1')).toBe(true);
    expect(gt('0.10.0', '0.9.9')).toBe(true);
    expect(gt('0.6.1', '0.6.1')).toBe(false);
    expect(gt('0.6.0', '0.6.1')).toBe(false);
  });

  const listing = (...names: string[]) => names.map((n) => `${n.endsWith('/') ? 'd' : '-'}rwxr-xr-x root/root ${n.endsWith('/') ? 0 : 120} 2026-12-01 10:00 ${n}`).join('\n') + '\n';
  const check = (text: string) => {
    const r = sh('check_tar_listing', text);
    return { ok: r.status === 0, why: r.stdout.trim() };
  };

  it('accepts a normal release archive listing', () => {
    expect(check(listing('betazen-sip-0.7.0/', 'betazen-sip-0.7.0/install.sh', 'betazen-sip-0.7.0/release/MANIFEST'))).toEqual({ ok: true, why: '' });
  });

  it.each([
    ['absolute path', listing('/etc/cron.d/evil')],
    ['dot-dot component', listing('betazen-sip-0.7.0/../../etc/passwd')],
    ['symbolic link', 'lrwxrwxrwx root/root 0 2026-12-01 10:00 betazen-sip-0.7.0/x -> /etc/shadow\n'],
    ['hard link', 'hrwxr-xr-x root/root 0 2026-12-01 10:00 betazen-sip-0.7.0/x link to betazen-sip-0.7.0/y\n'],
    ['device node', 'crw-rw-rw- root/root 1,3 2026-12-01 10:00 betazen-sip-0.7.0/null\n'],
    ['empty archive', ''],
    ['garbage line', 'this is not a listing\n'],
  ])('rejects %s', (_n, text) => {
    expect(check(text as string).ok).toBe(false);
  });
});

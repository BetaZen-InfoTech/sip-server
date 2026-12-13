import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANAGED_FILES, UNIT_ACTIONS, ALLOWED_UNITS } from '../../src/agent/ops-p15';

/** Runs the real Phase 15 helper functions (between the BEGIN/END markers) in bash. Skipped without bash. */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

d('bz-helper Phase 15 functions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-p15-'));
  const src = readFileSync(HELPER, 'utf8');
  const cut = (a: string, b: string) => src.slice(src.indexOf(a), src.indexOf(b));
  writeFileSync(join(dir, 'v.sh'), cut('# --- BEGIN p15 validators', '# --- END p15 validators'));
  writeFileSync(join(dir, 'p.sh'), cut('# --- BEGIN p15 parsers', '# --- END p15 parsers'));
  const bash = (script: string, input = '') => {
    const r = spawnSync('bash', ['-c', `. ./v.sh; . ./p.sh; ${script}`], { cwd: dir, encoding: 'utf8', input });
    return { code: r.status, out: r.stdout };
  };

  it('has LF endings only', () => {
    expect(src.includes('\r')).toBe(false);
  });

  it('validators', () => {
    expect(bash('valid_ssh_user root').code).toBe(0);
    expect(bash('valid_ssh_user "a;b"').code).not.toBe(0);
    expect(bash('valid_ssh_user "Bad"').code).not.toBe(0);
    expect(bash(`valid_fp SHA256:${'A'.repeat(43)}`).code).toBe(0);
    expect(bash('valid_fp SHA256:short').code).not.toBe(0);
    expect(bash('valid_epoch 1700000000').code).toBe(0);
    expect(bash('valid_epoch 1500000000').code).not.toBe(0);
    expect(bash('valid_epoch 12abc').code).not.toBe(0);
  });

  it('unit/action allowlist matches the API table', () => {
    for (const u of ALLOWED_UNITS) {
      for (const a of ['start', 'stop', 'restart', 'reload']) {
        const want = (UNIT_ACTIONS[u] as readonly string[]).includes(a);
        expect({ u, a, ok: bash(`valid_unit_action ${u} ${a}`).code === 0 }).toEqual({ u, a, ok: want });
      }
    }
    expect(bash('valid_unit_action sshd restart').code).not.toBe(0);
    expect(bash('valid_unit_action mongod restart').code).not.toBe(0);
  });

  it('managed file table matches MANAGED_FILES (ids and paths)', () => {
    const ids = bash('p15_file_ids').out.trim().split(/\s+/).sort();
    expect(ids).toEqual(MANAGED_FILES.map((m) => m.id).sort());
    for (const m of MANAGED_FILES) {
      const r = bash(`p15_file_def ${m.id}`);
      expect(r.code).toBe(0);
      expect(r.out).toContain(m.path);
    }
    expect(bash('valid_file_id ../../etc/shadow').code).not.toBe(0);
  });

  it('parses accepted and failed sshd log lines', () => {
    const log = [
      '1700000100.123 host sshd[1]: Accepted publickey for root from 203.0.113.5 port 5000 ssh2: ED25519 SHA256:' + 'B'.repeat(43),
      '1700000200 host sshd[2]: Accepted password for bob from 198.51.100.7 port 6000 ssh2',
      '1700000300 host sshd[3]: Failed password for invalid user admin from 192.0.2.1 port 22 ssh2',
      'noise line',
    ].join('\n');
    const acc = bash('p15_parse_accepted', log).out.trim().split('\n').map((l) => l.split('\t'));
    expect(acc[0]).toEqual(['1700000100', 'root', 'publickey', '203.0.113.5', 'SHA256:' + 'B'.repeat(43)]);
    expect(acc[1]).toEqual(['1700000200', 'bob', 'password', '198.51.100.7', '-']);
    expect(bash('p15_parse_failed', log).out.trim()).toBe('192.0.2.1');
  });

  it('ignores forged sshd lines (attacker-chosen user names, stray tags, over-long addresses)', () => {
    const fp = 'SHA256:' + 'B'.repeat(43);
    const log = [
      // user name "Accepted publickey for root" offered with the owner's public key: sshd logs it after "invalid user"
      '1700000100 host sshd[1]: Failed publickey for invalid user Accepted publickey for root from 203.0.113.5 port 5000 ssh2: ED25519 ' + fp,
      '1700000101 host logger: Accepted publickey for root from 203.0.113.5 port 5000 ssh2: ED25519 ' + fp,
      '1700000102 host sshd[2]: Accepted publickey for Root;id from 203.0.113.5 port 5000 ssh2: ED25519 ' + fp,
      '1700000103 host sshd[3]: Failed password for invalid user x from ' + 'A'.repeat(70) + ' port 1 from 192.0.2.9 port 22 ssh2',
    ].join('\n');
    expect(bash('p15_parse_accepted', log).out.trim()).toBe('');
    expect(bash('p15_parse_failed', log).out.trim().split('\n')).toEqual(['203.0.113.5', '192.0.2.9']); // the forged-user line is a genuine failed attempt from its real address
  });

  it('parses ss output', () => {
    const ss = [
      'udp UNCONN 0 0 0.0.0.0:5060 0.0.0.0:* users:(("asterisk",pid=12,fd=5))',
      'tcp LISTEN 0 128 [::]:22 [::]:* users:(("sshd",pid=3,fd=3))',
      'tcp LISTEN 0 128 127.0.0.1:27017 0.0.0.0:*',
    ].join('\n');
    const rows = bash('p15_parse_ss', ss).out.trim().split('\n').map((l) => l.split('\t'));
    expect(rows[0]).toEqual(['udp', '0.0.0.0', '5060', 'asterisk', '12']);
    expect(rows[1]).toEqual(['tcp', '::', '22', 'sshd', '3']);
    expect(rows[2]).toEqual(['tcp', '127.0.0.1', '27017', '-', '-']);
  });

  it('parses key lines and flags options', () => {
    const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.alloc(36)]).toString('base64');
    const plain = bash('p15_parse_key_line', `ssh-ed25519 ${blob} me@x`).out.trim().split('\t');
    expect(plain.slice(0, 2)).toEqual(['0', 'ssh-ed25519']);
    expect(plain[3]).toBe('me@x');
    expect(bash('p15_parse_key_line', `command="x" ssh-ed25519 ${blob}`).out.split('\t')[0]).toBe('1');
    expect(bash('p15_parse_key_line', 'garbage').code).not.toBe(0);
    expect(bash(`p15_blob_type ${blob}`).out).toBe('ssh-ed25519');
  });
});

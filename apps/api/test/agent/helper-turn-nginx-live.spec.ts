import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Faults the first live upgrade to 0.8.0 found: a check that could never pass, a regex nginx cannot parse, an error text read as data. */
const ROOT = join(__dirname, '..', '..', '..', '..');
const helper = readFileSync(join(ROOT, 'deploy', 'bz-helper'), 'utf8');
const installer = readFileSync(join(ROOT, 'install.sh'), 'utf8');
const d = spawnSync('bash', ['--version']).status === 0 ? describe : describe.skip;

d('coturn wildcard check', () => {
  const fn = /^turn_on_wildcard\(\) \{[\s\S]*?^\}/m.exec(helper)![0];
  const onWildcard = (ss: string) => spawnSync('bash', ['-c', `${fn}\nturn_on_wildcard`], { encoding: 'utf8', input: ss }).status === 0;
  const line = (local: string, proc = 'turnserver') => `UNCONN 0      0      ${local}      0.0.0.0:*    users:(("${proc}",pid=142844,fd=20))\n`;

  it('accepts a listener on the public address: the peer column is always 0.0.0.0:*', () => {
    expect(onWildcard(line('203.0.113.7:3478') + line('203.0.113.7:3478'))).toBe(false);
  });
  it('finds a wildcard listener, and ignores one of another service', () => {
    for (const a of ['0.0.0.0:3478', '*:3478', '[::]:3478']) expect(onWildcard(line('203.0.113.7:3478') + line(a))).toBe(true);
    expect(onWildcard(line('203.0.113.7:3478') + line('0.0.0.0:5060', 'asterisk'))).toBe(false);
  });
  it('the installer health check uses the same test', () => {
    const awk = /awk '([^']+)'/.exec(fn)![1]!;
    expect(installer).toContain(`awk '${awk}'`);
  });
});

d('installer error trap', () => {
  it('never writes its message into the value of a command substitution', () => {
    const fn = /^on_error\(\) \{[\s\S]*?^\}/m.exec(installer)![0];
    const r = spawnSync('bash', ['-c', `set -Euo pipefail; fail() { echo "[FAIL] $*"; }; CURRENT_STAGE=x MODE=test\n${fn}\ntrap 'on_error $LINENO' ERR\nfor u in $(false | cat); do echo "item $u"; done; echo end`], { encoding: 'utf8' });
    expect(r.stdout).toBe('end\n');
    expect(r.stderr).toContain("stage 'x' failed");
  });
});

it('every nginx regex location that contains a brace is quoted', () => {
  const bad = [...installer.matchAll(/^\s*location ~\*? (?!")(.*) \{$/gm)].filter((m) => /[{}]/.test(m[1]!));
  expect(bad.map((m) => m[0])).toEqual([]);
  expect(installer).toContain('location ~ "^/admin/v1/voice-prompts/[0-9a-f-]{36}/audio\\$" {');
});

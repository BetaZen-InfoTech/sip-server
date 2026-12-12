import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..', '..');
const install = readFileSync(join(ROOT, 'install.sh'), 'utf8');
const hasBash = spawnSync('bash', ['--version']).status === 0;

describe('install.sh Phase 13 hardening', () => {
  it('runs s152_sip_guard and s155_hardening on every run', () => {
    const line = install.split('\n').find((l) => l.startsWith('ALWAYS_STAGES='))!;
    expect(line).toContain('s152_sip_guard');
    expect(line.indexOf('s155_hardening')).toBeGreaterThan(line.indexOf('s150_ops'));
    expect(install).toMatch(/^s155_hardening\(\) \{/m);
  });
  it('defines the stage before health() and never aborts the install on a failed drop-in', () => {
    const a = install.indexOf('\ns155_hardening() {');
    const b = install.indexOf('\nhealth() {');
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(b);
    const body = install.slice(a, b);
    expect(body).not.toMatch(/\bdie\b/);
    expect(body).toContain('rm -f "/etc/systemd/system/$u.d/20-betazen-hardening.conf"');
  });
  it('gives the agent unit only directives that cannot break privileged operations', () => {
    const body = install.slice(install.indexOf('\ns155_hardening() {'), install.indexOf('\nhealth() {'));
    const agent = body.slice(body.indexOf('harden_unit betazen-agent.service'), body.indexOf('harden_unit asterisk.service'));
    for (const bad of ['NoNewPrivileges', 'ProtectSystem', 'ProtectHome', 'PrivateTmp', 'CapabilityBoundingSet', 'SystemCallFilter', 'RestrictAddressFamilies']) expect(agent).not.toContain(bad);
    for (const good of ['LockPersonality', 'RestrictRealtime', 'SystemCallArchitectures=native', 'ProtectClock', 'ProtectHostname']) expect(agent).toContain(good);
  });
  it('restarts Asterisk only when no call is active', () => {
    expect(install).toContain("asterisk -rx 'core show channels count'");
  });
  it('creates the off-site holds directory and sets the nginx TLS lines', () => {
    expect(install).toContain('/var/lib/betazen-ops/holds');
    expect(install).toContain('ssl_ecdh_curve X25519:prime256v1:secp384r1;');
    expect(install).toContain('server_tokens off;');
    expect(install).toMatch(/ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:[A-Z0-9:-]+;/);
    expect(install).not.toMatch(/ssl_stapling\s+on/);
  });
  it('keeps LF endings', () => {
    expect(install.includes('\r')).toBe(false);
  });
  (hasBash ? it : it.skip)('is valid bash', () => {
    expect(spawnSync('bash', ['-n', join(ROOT, 'install.sh')]).status).toBe(0);
  });
});

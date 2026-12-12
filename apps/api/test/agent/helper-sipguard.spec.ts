import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OP_SCHEMAS, PAYLOAD_SCHEMAS, helperSteps } from '../../src/agent/ops';

/** The fail2ban jail renderer and the CIDR helpers of bz-helper (the sipguard renderers block), run in bash. Skipped without bash. */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const hasBash = spawnSync('bash', ['--version']).status === 0;
const d = hasBash ? describe : describe.skip;

d('bz-helper sipguard renderers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-sipguard-'));
  const src = readFileSync(HELPER, 'utf8');
  const a = src.indexOf('# --- BEGIN sipguard renderers');
  const b = src.indexOf('# --- END sipguard renderers');
  writeFileSync(join(dir, 'sg.sh'), src.slice(a, b));
  const sh = (cmd: string) => spawnSync('bash', ['-c', `. ./sg.sh; ${cmd}`], { cwd: dir, encoding: 'utf8' });

  it('renders one jail with the SIP ports only, the ignore list and the numbers given', () => {
    const r = sh('render_sip_jail 5 10 60 203.0.113.0/28 198.51.100.7');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('[betazen-asterisk]');
    expect(r.stdout).toContain('logpath   = /var/log/asterisk/security.log');
    expect(r.stdout).toContain('port      = 5060,5061');
    expect(r.stdout).not.toMatch(/\b(443|80|22)\b/);
    expect(r.stdout).toContain('maxretry  = 5');
    expect(r.stdout).toContain('findtime  = 10m');
    expect(r.stdout).toContain('bantime   = 60m');
    expect(r.stdout).toContain('ignoreip  = 127.0.0.1/8 ::1 203.0.113.0/28 198.51.100.7');
  });

  it('always ignores loopback, also with an empty list', () => {
    expect(sh('render_sip_jail 3 1 5').stdout).toContain('ignoreip  = 127.0.0.1/8 ::1\n');
  });

  it('CIDR membership works on the boundaries', () => {
    const t = (ip: string, net: string) => sh(`sipguard_ip_in ${ip} ${net}`).status === 0;
    expect(t('203.0.113.9', '203.0.113.0/28')).toBe(true);
    expect(t('203.0.113.16', '203.0.113.0/28')).toBe(false);
    expect(t('198.51.100.7', '198.51.100.7')).toBe(true);
    expect(t('198.51.100.8', '198.51.100.7')).toBe(false);
    expect(t('8.8.8.8', '0.0.0.0/0')).toBe(true);
  });

  it('the helper is syntactically valid bash', () => {
    expect(spawnSync('bash', ['-n', HELPER]).status).toBe(0);
  });
});

describe('agent ops for the SIP guard', () => {
  it('validates the parameters strictly', () => {
    const s = OP_SCHEMAS['sipguard.apply'];
    expect(s.safeParse({ maxRetry: 5, findTimeMin: 10, banTimeMin: 60 }).success).toBe(true);
    expect(s.safeParse({ maxRetry: 1, findTimeMin: 10, banTimeMin: 60 }).success).toBe(false);
    expect(s.safeParse({ maxRetry: 5, findTimeMin: 10, banTimeMin: 60, extra: 1 }).success).toBe(false);
    expect(OP_SCHEMAS['sipguard.ban'].safeParse({ action: 'ban', ip: '203.0.113.9' }).success).toBe(true);
    expect(OP_SCHEMAS['sipguard.ban'].safeParse({ action: 'ban', ip: '203.0.113.9; rm -rf /' }).success).toBe(false);
    expect(OP_SCHEMAS['sipguard.ban'].safeParse({ action: 'ban', ip: '::1' }).success).toBe(false);
    expect(OP_SCHEMAS['sipguard.status'].safeParse({}).success).toBe(true);
  });

  it('the ignore list travels on stdin and is validated as addresses or ranges', () => {
    const p = PAYLOAD_SCHEMAS['sipguard.apply']!;
    expect(p.safeParse({ ignore: ['203.0.113.0/28', '198.51.100.7'] }).success).toBe(true);
    expect(p.safeParse({ ignore: ['not an ip'] }).success).toBe(false);
    expect(p.safeParse({ ignore: ['203.0.113.0/33'] }).success).toBe(false);
  });

  it('builds fixed helper steps without shell interpolation', () => {
    const steps = helperSteps('sipguard.apply', { maxRetry: 5, findTimeMin: 10, banTimeMin: 60 });
    expect(JSON.stringify(steps)).toContain('sipguard-apply');
    expect(helperSteps('sipguard.ban', { action: 'unban', ip: '203.0.113.9' })).toBeDefined();
  });

  it('the TURN relay range may not use the ticket listener or the metrics port', () => {
    const r = OP_SCHEMAS['rtc.apply'];
    expect(r.safeParse({ enabled: true, relayMin: 49152, relayMax: 49999, userQuota: 4, maxKbps: 64, capacityMbps: 100 }).success).toBe(true);
    expect(r.safeParse({ enabled: true, relayMin: 49152, relayMax: 49999, userQuota: 4 }).success).toBe(false); // all three or none
    expect(r.safeParse({ enabled: true, relayMin: 2900, relayMax: 3100 }).success).toBe(false);
  });
});

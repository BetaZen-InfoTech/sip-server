import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { helperSteps } from '../../src/agent/ops';

/**
 * Phase 13 backup hardening in the root helper: held backups survive pruning (real jq filter, skipped without jq),
 * the new operations exist in the dispatcher, and the agent maps them to fixed argv.
 */
const HELPER = join(__dirname, '..', '..', '..', '..', 'deploy', 'bz-helper');
const src = readFileSync(HELPER, 'utf8');
const hasJq = spawnSync('jq', ['--version']).status === 0 && spawnSync('bash', ['--version']).status === 0;
const BK = 'bk-20261210T100000Z-0a1b2c';

describe('bz-helper backup hardening (static)', () => {
  it('has hold, offsite-policy and the prompts component in create/restore', () => {
    expect(src).toMatch(/op_backup_hold\(\)/);
    expect(src).toMatch(/op_backup_offsite_policy\(\)/);
    expect(src).toMatch(/backup-hold\)/);
    expect(src).toMatch(/backup-offsite-policy\)/);
    expect(src).toContain('PROMPTS_DIR=/var/lib/betazen-prompts');
    expect(src).toMatch(/prompts\)/);
    expect(src).toContain('not_uploaded');
  });
  it('keeps LF line endings', () => {
    expect(src.includes('\r')).toBe(false);
  });
});

describe('agent mapping of the new operations', () => {
  it('maps hold, policy and forced delete to fixed argv', () => {
    expect(helperSteps('backup.hold', { backupId: BK, action: 'hold' })[0]!.argv).toEqual(['backup-hold', BK, 'hold']);
    expect(helperSteps('backup.hold', { backupId: BK, action: 'release' })[0]!.argv).toEqual(['backup-hold', BK, 'release']);
    expect(helperSteps('backup.offsite_policy', { enabled: true })[0]!.argv).toEqual(['backup-offsite-policy', 'on']);
    expect(helperSteps('backup.offsite_policy', { enabled: false })[0]!.argv).toEqual(['backup-offsite-policy', 'off']);
    expect(helperSteps('backup.delete', { backupId: BK })[0]!.argv).toEqual(['backup-delete', BK]);
    expect(helperSteps('backup.delete', { backupId: BK, force: true })[0]!.argv).toEqual(['backup-delete', BK, 'force']);
  });
  it('rejects malformed input', () => {
    expect(() => helperSteps('backup.hold', { backupId: '../x', action: 'hold' })).toThrow();
    expect(() => helperSteps('backup.hold', { backupId: BK, action: 'drop' })).toThrow();
    expect(() => helperSteps('backup.hold', { backupId: BK, action: 'hold', extra: 1 })).toThrow();
    expect(() => helperSteps('backup.offsite_policy', { enabled: 'yes' })).toThrow();
  });
  it('accepts the prompts restore scope', () => {
    const s = helperSteps('backup.restore', { backupId: BK, runId: '123e4567-e89b-12d3-a456-426614174000', scope: ['database', 'prompts'] }, { restoreIdentity: 'AGE-SECRET-KEY-1' + 'Q'.repeat(58), serverIdentity: 'AGE-SECRET-KEY-1' + 'Q'.repeat(58) });
    expect(JSON.stringify(s.map((x) => x.argv))).toContain('prompts');
  });
});

const d = hasJq ? describe : describe.skip;
d('bk_prune_candidates holds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-prune-'));
  const a = src.indexOf('# --- BEGIN ops functions');
  const b = src.indexOf('# --- END ops functions');
  const fns = join(dir, 'fns.sh');
  writeFileSync(fns, src.slice(a, b));
  const day = (n: number) => new Date(Date.UTC(2026, 11, 10) - n * 86400_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const rows = [0, 1, 2, 30, 40, 50].map((n, i) => JSON.stringify({ id: `bk-${i}`, kind: 'scheduled', createdAt: day(n), finishedAt: day(n) }));
  const idx = join(dir, 'in.json');
  writeFileSync(idx, rows.join('\n'));
  const run = (held: string) =>
    spawnSync('bash', ['-c', `. "${fns}"; bk_prune_candidates 2 7 "" "" ${Math.floor(Date.UTC(2026, 11, 10) / 1000)} "$HELD" < "${idx}"`], { env: { ...process.env, HELD: held }, encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();

  it('prunes old backups when nothing is held', () => {
    expect(run('')).toEqual(['bk-3', 'bk-4', 'bk-5']);
  });
  it('never lists a held backup', () => {
    expect(run('bk-4\nbk-5')).toEqual(['bk-3']);
  });
});

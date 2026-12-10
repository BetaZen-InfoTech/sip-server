import { helperSteps } from '../../src/agent/ops';
import { ageIdentity, ageRecipient } from '../../src/ops/age-keys';

const rcp = ageRecipient(Buffer.alloc(32, 3));
const idA = ageIdentity(Buffer.alloc(32, 5));
const idB = ageIdentity(Buffer.alloc(32, 6));
const BK = 'bk-20261210T100000Z-0a1b2c';
const RUN = '123e4567-e89b-12d3-a456-426614174000';

describe('phase 12 agent operations', () => {
  it('maps backup operations to fixed argv; recipients and identities only on stdin', () => {
    const cfg = helperSteps('backup.configure', { keepLast: 7, keepDays: 14, schedule: '02:30', includeRecordings: false }, { recipients: [{ type: 'server', recipient: rcp }] });
    const flat = JSON.stringify(cfg);
    expect(cfg[0]!.argv[0]).toBe('backup-configure');
    expect(cfg[0]!.stdin).toContain(rcp);
    expect(JSON.stringify(cfg.map((s) => s.argv))).not.toContain(rcp);
    expect(flat).toContain('backup-configure');

    const verify = helperSteps('backup.verify', { backupId: BK, runId: RUN }, { identity: idA });
    expect(JSON.stringify(verify.map((s) => s.argv))).not.toContain('AGE-SECRET-KEY');
    expect(verify[0]!.stdin).toContain(idA);

    const restore = helperSteps('backup.restore', { backupId: BK, runId: RUN, scope: ['database', 'asterisk'] }, { restoreIdentity: idA, serverIdentity: idB });
    expect(JSON.stringify(restore.map((s) => s.argv))).not.toContain('AGE-SECRET-KEY');
    expect(restore[0]!.stdin).toContain(idA);
    expect(restore[0]!.stdin).toContain(idB);
  });

  it('keeps S3 credentials out of argv and params', () => {
    const steps = helperSteps(
      'backup.fetch',
      { backupId: BK, bytes: 100, sha256: 'a'.repeat(64) },
      { url: 'https://s3.example.com/bucket/key.tar.age', region: 'us-east-1', accessKeyId: 'AKIAEXAMPLE123', secretAccessKey: 'super-secret-value-123', meta: {} },
    );
    const argv = JSON.stringify(steps.map((s) => s.argv));
    expect(argv).not.toContain('super-secret-value-123');
    expect(argv).not.toContain('AKIAEXAMPLE123');
    expect(steps[0]!.stdin).toContain('super-secret-value-123');
  });

  it('rejects malformed ids, extra fields and a missing payload', () => {
    expect(() => helperSteps('backup.verify', { backupId: '../x', runId: RUN }, { identity: idA })).toThrow();
    expect(() => helperSteps('backup.verify', { backupId: BK, runId: RUN, extra: 1 }, { identity: idA })).toThrow();
    expect(() => helperSteps('backup.verify', { backupId: BK, runId: RUN }, {})).toThrow();
    expect(() => helperSteps('backup.verify', { backupId: BK, runId: RUN }, { identity: 'AGE-SECRET-KEY-1;rm' })).toThrow();
    expect(() => helperSteps('backup.start', { kind: 'manual', backupId: BK, includeRecordings: false, extra: true })).toThrow();
    expect(() => helperSteps('backup.configure', { keepLast: 0, keepDays: 14, schedule: 'off', includeRecordings: false }, { recipients: [] })).toThrow();
    expect(() => helperSteps('backup.configure', { keepLast: 7, keepDays: 14, schedule: '25:99', includeRecordings: false }, { recipients: [{ type: 'server', recipient: rcp }] })).toThrow();
  });

  it('maps update operations', () => {
    expect(helperSteps('update.stage', { version: '0.7.0', runId: RUN, source: 'url' })[0]!.argv).toEqual(['update-stage', '0.7.0', RUN, 'url']);
    expect(helperSteps('update.apply', { version: '0.7.0', runId: RUN })[0]!.argv).toEqual(['update-apply-start', '0.7.0', RUN]);
    expect(helperSteps('update.inbox_scan', {})[0]!.argv).toEqual(['update-inbox-scan']);
    expect(helperSteps('releases.index', {})[0]!.argv).toEqual(['releases-index']);
    expect(helperSteps('firewall.status', {})[0]!.argv).toEqual(['firewall-status']);
    expect(helperSteps('asterisk.rollback', { revision: 4 })[0]!.argv).toEqual(['asterisk-rollback', '4']);
    expect(() => helperSteps('update.stage', { version: '0.7', runId: RUN, source: 'url' })).toThrow();
    expect(() => helperSteps('update.stage', { version: '0.7.0', runId: RUN, source: 'ftp' })).toThrow();
    expect(() => helperSteps('update.configure', { baseUrl: 'http://x.example.com', channel: 'stable' })).toThrow();
    const rb = helperSteps('update.rollback', { runId: RUN, releaseDir: '0.6.1-0123456789ab', mode: 'restore', backupId: BK }, { identities: [idA, idB] });
    expect(JSON.stringify(rb.map((s) => s.argv))).not.toContain('AGE-SECRET-KEY');
    expect(rb[0]!.stdin).toContain(idA);
    const code = helperSteps('update.rollback', { runId: RUN, releaseDir: '0.6.1-0123456789ab', mode: 'code', backupId: null }, { identities: [] });
    expect(code[0]!.argv.slice(0, 4)).toEqual(['update-rollback-start', RUN, '0.6.1-0123456789ab', 'code']);
  });
});

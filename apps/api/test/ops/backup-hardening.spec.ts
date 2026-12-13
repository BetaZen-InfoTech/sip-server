import { backupMac, backupMacInput, backupMacKey, verifyBackupMac } from '../../src/ops/backup-mac';
import type { BackupMeta } from '../../src/ops/model';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';

const meta = (): BackupMeta => ({
  v: 1,
  id: 'bk-20261210-100000-ab12cd',
  kind: 'manual',
  createdAt: '2026-12-10T10:00:00Z',
  finishedAt: '2026-12-10T10:01:00Z',
  release: '0.8.0',
  migrations: ['0001', '0002'],
  components: [{ name: 'database', files: 3 }, { name: 'prompts', files: 12 }],
  recipients: [{ type: 'server', fingerprint: 'abc' }],
  encryption: 'age',
  bytes: 12345,
  sha256: 'a'.repeat(64),
});

describe('backup sidecar MAC', () => {
  const ring = parseKeyring(generateKeyringJson());
  const key = backupMacKey(ring);

  it('verifies a MAC it made and is stable', () => {
    const m = meta();
    const mac = backupMac(key, m);
    expect(mac).toMatchObject({ v: 1, alg: 'HS256' });
    expect(backupMac(key, m)).toEqual(mac);
    expect(verifyBackupMac(key, { ...m, mac })).toBe(true);
  });

  it.each([
    ['bytes', (m: BackupMeta) => ({ ...m, bytes: 1 })],
    ['sha256', (m: BackupMeta) => ({ ...m, sha256: 'b'.repeat(64) })],
    ['id', (m: BackupMeta) => ({ ...m, id: 'bk-x' })],
    ['components', (m: BackupMeta) => ({ ...m, components: m.components.slice(0, 1) })],
    ['release', (m: BackupMeta) => ({ ...m, release: '9.9.9' })],
  ])('detects a changed %s', (_n, edit) => {
    const m = meta();
    const mac = backupMac(key, m);
    expect(verifyBackupMac(key, { ...edit(m), mac })).toBe(false);
  });

  it('rejects a missing, malformed or foreign MAC without throwing', () => {
    const m = meta();
    const mac = backupMac(key, m);
    const other = backupMacKey(parseKeyring(generateKeyringJson()));
    expect(verifyBackupMac(key, m)).toBe(false);
    expect(verifyBackupMac(key, { ...m, mac: null })).toBe(false);
    expect(verifyBackupMac(key, { ...m, mac: 'x' as never })).toBe(false);
    expect(verifyBackupMac(key, { ...m, mac: { ...mac, alg: 'none' } as never })).toBe(false);
    expect(verifyBackupMac(key, { ...m, mac: { ...mac, value: 'x'.repeat(500) } })).toBe(false);
    expect(verifyBackupMac(other, { ...m, mac })).toBe(false);
  });

  it('ignores fields the API adds later (mac, prunedAt) and is bound to a version marker', () => {
    const m = meta();
    expect(backupMacInput({ ...m, prunedAt: '2026-12-11T00:00:00Z' })).toBe(backupMacInput(m));
    expect(backupMacInput(m).startsWith('bzmac1\n')).toBe(true);
  });
});

describe('BackupService.authFor: a sidecar without an import marker', () => {
  // Imported archives lose their marker when the database is restored from an older backup.
  const { BackupService } = require('../../src/ops/backup.service') as typeof import('../../src/ops/backup.service');
  const ring = parseKeyring(generateKeyringJson());
  const key = backupMacKey(ring);
  const svc = new BackupService({ store: { col: () => ({ findOne: async () => null }) }, keyring: ring, log: () => undefined, opsStatusDir: '/nonexistent' } as never);
  const authFor = (m: BackupMeta) => (svc as unknown as { authFor(m: BackupMeta): Promise<{ authenticity: string }> }).authFor(m);

  it('adopts a sidecar with no MAC as local', async () => {
    expect((await authFor(meta())).authenticity).toBe('local');
  });
  it('adopts a sidecar whose MAC verifies here as local', async () => {
    const m = meta();
    expect((await authFor({ ...m, mac: backupMac(key, m) })).authenticity).toBe('local');
  });
  it('does not re-label a sidecar carrying a foreign MAC as local', async () => {
    const m = meta();
    const foreign = backupMac(backupMacKey(parseKeyring(generateKeyringJson())), m);
    expect((await authFor({ ...m, mac: foreign })).authenticity).toBe('unverified');
  });
});

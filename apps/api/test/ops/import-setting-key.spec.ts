import { importSettingKey } from '../../src/ops/backup.service';

describe('backup import marker key', () => {
  it('matches the server_settings _id pattern for a real backup id', () => {
    const key = importSettingKey('bk-20261212T120000Z-abc123');
    expect(key).toMatch(/^[a-z][a-z0-9_.]{1,99}$/);
    expect(key).toBe('backup.import.bk_20261212t120000z_abc123');
  });
});

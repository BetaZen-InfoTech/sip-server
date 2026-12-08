import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sshHardening, tlsCertInfo } from '../../src/system/system-info';

const FIXTURES = join(__dirname, '..', 'fixtures');

describe('tlsCertInfo', () => {
  it('detects the installer-style self-signed certificate (leaf without keyCertSign)', () => {
    const info = tlsCertInfo(join(FIXTURES, 'selfsigned.crt'), new Date('2027-01-01T00:00:00Z'));
    expect(info).toMatchObject({ present: true, selfSigned: true });
    expect(info.subjectAltName).toContain('192.0.2.10');
    expect(info.daysLeft).toBeGreaterThan(0);
  });

  it('does not flag a CA-issued certificate as self-signed', () => {
    expect(tlsCertInfo(join(FIXTURES, 'ca-issued.crt'))).toMatchObject({ present: true, selfSigned: false });
  });

  it('reports a missing or unparsable file', () => {
    expect(tlsCertInfo(join(FIXTURES, 'missing.crt'))).toEqual({ present: false });
    const dir = mkdtempSync(join(tmpdir(), 'bz-cert-'));
    writeFileSync(join(dir, 'bad.crt'), 'not a certificate');
    expect(tlsCertInfo(join(dir, 'bad.crt'))).toMatchObject({ present: true, error: expect.any(String) });
  });
});

describe('sshHardening', () => {
  function sshDir(main: string, dropIns: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'bz-ssh-'));
    mkdirSync(join(dir, 'sshd_config.d'));
    writeFileSync(join(dir, 'sshd_config'), main);
    for (const [name, text] of Object.entries(dropIns)) writeFileSync(join(dir, 'sshd_config.d', name), text);
    return dir;
  }

  it('applies first-value-wins across includes, ignoring Match blocks', () => {
    const dir = sshDir('Include sshd_config.d/*.conf\nPasswordAuthentication yes\nMatch User backup\n  PermitRootLogin yes\n', {
      '10-betazen.conf': 'PasswordAuthentication no\nPermitRootLogin prohibit-password\n',
    });
    expect(sshHardening(dir)).toEqual({ readable: true, passwordAuthentication: 'no', permitRootLogin: 'prohibit-password' });
  });

  it('a Match block inside a drop-in ends with that file', () => {
    const dir = sshDir('Include sshd_config.d/*.conf\nPermitRootLogin no\n', {
      '10-a.conf': 'Match Address 10.0.0.0/8\n  PasswordAuthentication yes\n',
      '20-b.conf': 'PasswordAuthentication no\n',
    });
    expect(sshHardening(dir)).toMatchObject({ passwordAuthentication: 'no', permitRootLogin: 'no' });
  });

  it('uses the OpenSSH defaults when nothing is set', () => {
    expect(sshHardening(sshDir('# empty\n'))).toEqual({ readable: true, passwordAuthentication: 'yes', permitRootLogin: 'prohibit-password' });
  });

  it('reports unreadable configuration honestly', () => {
    expect(sshHardening(join(tmpdir(), 'does-not-exist-bz'))).toEqual({ readable: false });
  });
});

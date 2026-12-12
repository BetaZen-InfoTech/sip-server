import { generateKeyPairSync } from 'node:crypto';
import { parsePublicKey, checkLabel, SshKeyError } from '../../src/server/ssh-keys';

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (b: Buffer) => Buffer.concat([u32(b.length), b]);
const ed = (type = 'ssh-ed25519', keyLen = 32) => `${type} ${Buffer.concat([str(Buffer.from(type)), str(Buffer.alloc(keyLen, 7))]).toString('base64')} me@laptop`;
const rsa = (bits: number) => {
  const n = Buffer.alloc(bits / 8, 0xff);
  return `ssh-rsa ${Buffer.concat([str(Buffer.from('ssh-rsa')), str(Buffer.from([1, 0, 1])), str(Buffer.concat([Buffer.from([0]), n]))]).toString('base64')}`;
};

describe('parsePublicKey', () => {
  it('accepts an ed25519 key and computes a SHA256 fingerprint', () => {
    const k = parsePublicKey(ed());
    expect(k.type).toBe('ssh-ed25519');
    expect(k.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    expect(k.comment).toBe('me@laptop');
  });
  it('real node-generated ed25519 key shape', () => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
    const line = `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]).toString('base64')}`;
    expect(parsePublicKey(line).fingerprint).toMatch(/^SHA256:/);
  });
  it('rejects weak RSA, accepts 3072-bit', () => {
    expect(() => parsePublicKey(rsa(2048))).toThrow(/3072/);
    expect(parsePublicKey(rsa(3072)).bits).toBe(3072);
  });
  it('rejects options, multiple lines, bad base64, type mismatch, wrong ed25519 length', () => {
    expect(() => parsePublicKey(`command="x" ${ed()}`)).toThrow(SshKeyError);
    expect(() => parsePublicKey(`${ed()}\n${ed()}`)).toThrow(SshKeyError);
    expect(() => parsePublicKey('ssh-ed25519 !!!')).toThrow(SshKeyError);
    expect(() => parsePublicKey(ed('ssh-ed25519', 31))).toThrow(SshKeyError);
    const mismatched = ed().replace('ssh-ed25519', 'ecdsa-sha2-nistp256');
    expect(() => parsePublicKey(mismatched)).toThrow(SshKeyError);
    expect(() => parsePublicKey('')).toThrow(SshKeyError);
  });
  it('labels are printable ASCII', () => {
    expect(checkLabel(' laptop ')).toBe('laptop');
    expect(() => checkLabel('bad\u0000')).toThrow(SshKeyError);
    expect(() => checkLabel('x'.repeat(61))).toThrow(SshKeyError);
  });
});

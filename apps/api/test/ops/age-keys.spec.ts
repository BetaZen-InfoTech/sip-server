import { bech32Decode, bech32Encode, ageIdentity, ageRecipient, isValidRecipient, ownerBackupSecret, passphraseProblem, recipientFingerprint, recipientOfIdentity, x25519PublicFromPrivate, IDENTITY_RE, RECIPIENT_RE } from '../../src/ops/age-keys';

describe('age keys', () => {
  it('derives the RFC 7748 public key (Alice, section 6.1)', () => {
    const priv = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex');
    expect(x25519PublicFromPrivate(priv).toString('hex')).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  });

  it('round-trips bech32 and rejects a damaged checksum', () => {
    const data = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
    const s = bech32Encode('age', data);
    expect(bech32Decode(s)).toEqual({ hrp: 'age', data: new Uint8Array(data) });
    const bad = s.slice(0, -1) + (s.endsWith('q') ? 'p' : 'q');
    expect(() => bech32Decode(bad)).toThrow();
  });

  it('builds a recipient and an identity from one secret', () => {
    const priv = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex');
    const id = ageIdentity(priv);
    const rcp = ageRecipient(priv);
    expect(id).toMatch(IDENTITY_RE);
    expect(rcp).toMatch(RECIPIENT_RE);
    expect(recipientOfIdentity(id)).toBe(rcp);
    expect(isValidRecipient(rcp)).toBe(true);
    expect(isValidRecipient(rcp.slice(0, -1) + (rcp.endsWith('q') ? 'p' : 'q'))).toBe(false);
    expect(isValidRecipient('age1' + 'q'.repeat(58))).toBe(false);
    expect(recipientFingerprint(rcp)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('derives the owner secret deterministically and differently per salt', async () => {
    const p = { salt: Buffer.alloc(16, 1), N: 1024, r: 8, p: 1 };
    const a = await ownerBackupSecret('correct horse battery staple', p);
    const b = await ownerBackupSecret('correct horse battery staple', p);
    const c = await ownerBackupSecret('correct horse battery staple', { ...p, salt: Buffer.alloc(16, 2) });
    expect(a.equals(b)).toBe(true);
    expect(a.equals(c)).toBe(false);
    expect(a).toHaveLength(32);
  });

  it('enforces the passphrase policy', () => {
    expect(passphraseProblem('short')).not.toBeNull();
    expect(passphraseProblem('alllowercaseletters')).not.toBeNull();
    expect(passphraseProblem('Tr0ub4dor&3-horse-1')).toBeNull();
    expect(passphraseProblem('a'.repeat(24))).toBeNull();
    expect(passphraseProblem('a'.repeat(300))).not.toBeNull();
  });
});

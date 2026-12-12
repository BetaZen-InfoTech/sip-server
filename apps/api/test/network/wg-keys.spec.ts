import { generatePresharedKey, generateWgKeyPair, isWgKey, publicKeyFromPrivate } from '../../src/network/vpn/wg-keys';

describe('WireGuard keys', () => {
  it('derives the RFC 7748 section 6.1 public key (Alice)', () => {
    const priv = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex').toString('base64');
    expect(Buffer.from(publicKeyFromPrivate(priv), 'base64').toString('hex')).toBe('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
    // Bob
    const bob = Buffer.from('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb', 'hex').toString('base64');
    expect(Buffer.from(publicKeyFromPrivate(bob), 'base64').toString('hex')).toBe('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');
  });

  it('generates keys of the right shape that match the public key regex', () => {
    for (let i = 0; i < 20; i++) {
      const kp = generateWgKeyPair();
      expect(kp.privateKey).toHaveLength(44);
      expect(kp.publicKey).toHaveLength(44);
      expect(isWgKey(kp.publicKey)).toBe(true);
      expect(publicKeyFromPrivate(kp.privateKey)).toBe(kp.publicKey);
      const raw = Buffer.from(kp.privateKey, 'base64');
      expect(raw[0]! & 7).toBe(0); // clamped
      expect(raw[31]! & 0x80).toBe(0);
      expect(raw[31]! & 0x40).toBe(0x40);
    }
  });

  it('rejects things that are not keys', () => {
    expect(isWgKey('abc')).toBe(false);
    expect(isWgKey('A'.repeat(44))).toBe(false);
    expect(isWgKey(generatePresharedKey())).toBe(true);
  });
});

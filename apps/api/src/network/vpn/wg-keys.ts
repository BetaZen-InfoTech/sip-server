import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';

/** WireGuard keys are X25519: 32 bytes, base64. Private keys are clamped like `wg genkey`. */

export const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;
export const isWgKey = (s: unknown): s is string => typeof s === 'string' && WG_KEY_RE.test(s);

const PKCS8_X25519_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

function clamp(b: Buffer): Buffer {
  const c = Buffer.from(b);
  c[0]! &= 248;
  c[31]! &= 127;
  c[31]! |= 64;
  return c;
}

export function publicKeyFromPrivate(privateKeyB64: string): string {
  const raw = Buffer.from(privateKeyB64, 'base64');
  if (raw.length !== 32) throw new Error('a WireGuard private key is 32 bytes');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_X25519_PREFIX, raw]), format: 'der', type: 'pkcs8' });
  const jwk = createPublicKey(key).export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

export function generateWgKeyPair(): { privateKey: string; publicKey: string } {
  const priv = clamp(randomBytes(32)).toString('base64');
  return { privateKey: priv, publicKey: publicKeyFromPrivate(priv) };
}

export function generatePresharedKey(): string {
  return randomBytes(32).toString('base64');
}

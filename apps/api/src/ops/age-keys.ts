import { createHash, createPrivateKey, createPublicKey, scrypt, timingSafeEqual } from 'node:crypto';
import { deriveKey, type MasterKeyring } from '../security/secret-vault';

/**
 * age (https://age-encryption.org) X25519 keys, derived deterministically so nothing new has to be
 * kept secret on disk (ADR-47): the server recipient comes from the master keyring, the owner
 * recipient from a passphrase (scrypt) or is an owner-supplied public key.
 * Bech32 is implemented here (BIP-173 checksum, without the 90 character limit, as age does).
 */

export const RECIPIENT_RE = /^age1[02-9ac-hj-np-z]{58}$/;
export const IDENTITY_RE = /^AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}$/;

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}
function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >>> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function convertBits(data: ArrayLike<number>, from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (let i = 0; i < data.length; i++) {
    const v = data[i]!;
    if (v < 0 || v >> from !== 0) throw new Error('invalid value');
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
    acc &= (1 << bits) - 1;
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & max);
  } else if (bits >= from || ((acc << (to - bits)) & max) !== 0) {
    throw new Error('invalid padding');
  }
  return out;
}

export function bech32Encode(hrp: string, data: Uint8Array): string {
  const h = hrp.toLowerCase();
  const words = convertBits(data, 8, 5, true);
  const mod = polymod([...hrpExpand(h), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${h}1${[...words, ...check].map((w) => CHARSET[w]).join('')}`;
}

export function bech32Decode(s: string): { hrp: string; data: Uint8Array } {
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) throw new Error('mixed case');
  const str = s.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length) throw new Error('invalid bech32');
  const hrp = str.slice(0, pos);
  const words: number[] = [];
  for (const c of str.slice(pos + 1)) {
    const v = CHARSET.indexOf(c);
    if (v < 0) throw new Error('invalid character');
    words.push(v);
  }
  if (polymod([...hrpExpand(hrp), ...words]) !== 1) throw new Error('invalid checksum');
  return { hrp, data: Uint8Array.from(convertBits(words.slice(0, -6), 5, 8, false)) };
}

const PKCS8_X25519_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

/** RFC 7748 X25519 public key of a 32 byte private scalar. */
export function x25519PublicFromPrivate(priv: Buffer): Buffer {
  if (priv.length !== 32) throw new Error('an X25519 private key is 32 bytes');
  const key = createPrivateKey({ key: Buffer.concat([PKCS8_X25519_PREFIX, priv]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return Buffer.from(spki.subarray(spki.length - 32));
}

export function ageIdentity(priv: Buffer): string {
  return bech32Encode('age-secret-key-', priv).toUpperCase();
}
export function ageRecipient(priv: Buffer): string {
  return bech32Encode('age', x25519PublicFromPrivate(priv));
}

/** Public key of an age identity string. */
export function recipientOfIdentity(identity: string): string {
  const d = bech32Decode(identity);
  if (d.hrp !== 'age-secret-key-' || d.data.length !== 32) throw new Error('not an age identity');
  return ageRecipient(Buffer.from(d.data));
}

/** True when `s` is a well-formed age X25519 recipient (checksum included). */
export function isValidRecipient(s: string): boolean {
  if (!RECIPIENT_RE.test(s)) return false;
  try {
    const d = bech32Decode(s);
    return d.hrp === 'age' && d.data.length === 32;
  } catch {
    return false;
  }
}

export function serverBackupSecret(keyring: MasterKeyring): Buffer {
  return deriveKey(keyring, 'backup-age-identity-v1');
}

export interface ScryptParams {
  salt: Buffer;
  N: number;
  r: number;
  p: number;
}
export const OWNER_SCRYPT = { N: 2 ** 17, r: 8, p: 1 } as const;

export function ownerBackupSecret(passphrase: string, p: ScryptParams): Promise<Buffer> {
  const salt = Buffer.concat([p.salt, Buffer.from('betazen-backup-owner-v1')]);
  return new Promise((resolve, reject) => {
    scrypt(Buffer.from(passphrase.normalize('NFKC'), 'utf8'), salt, 32, { N: p.N, r: p.r, p: p.p, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export function recipientFingerprint(recipient: string): string {
  return createHash('sha256').update(recipient).digest('hex').slice(0, 16);
}

export function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 16..256 characters; at least 3 character classes or 24+ characters. */
export function passphraseProblem(pw: string): string | null {
  if (pw.length < 16) return 'the passphrase must have at least 16 characters';
  if (pw.length > 256) return 'the passphrase must have at most 256 characters';
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
  if (classes < 3 && pw.length < 24) return 'use at least three kinds of characters (lower case, upper case, digits, symbols) or 24 or more characters';
  return null;
}

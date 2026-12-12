import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { CborError, decodeCbor, type CborValue } from './cbor';
import { b64urlEncode } from './b64url';

/** COSE public keys to node:crypto keys for the three algorithms the panel offers (ADR-79). */

export const SUPPORTED_ALGS = [-7, -8, -257] as const;
export type CoseAlg = (typeof SUPPORTED_ALGS)[number];

export class CoseError extends Error {
  override readonly name = 'CoseError';
}

function bytes(m: Map<string | number, CborValue>, k: number, what: string): Buffer {
  const v = m.get(k);
  if (!Buffer.isBuffer(v) || v.length === 0) throw new CoseError(`${what} missing`);
  return v;
}

export function coseToKey(coseBytes: Buffer): { key: KeyObject; alg: CoseAlg } {
  let m: CborValue;
  try {
    m = decodeCbor(coseBytes);
  } catch (e) {
    throw new CoseError(e instanceof CborError ? e.message : 'invalid COSE key');
  }
  if (!(m instanceof Map)) throw new CoseError('COSE key is not a map');
  const kty = m.get(1);
  const alg = m.get(3);
  try {
    if (alg === -7 && kty === 2 && m.get(-1) === 1) {
      const x = bytes(m, -2, 'x');
      const y = bytes(m, -3, 'y');
      if (x.length !== 32 || y.length !== 32) throw new CoseError('bad P-256 coordinates');
      return { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64urlEncode(x), y: b64urlEncode(y) }, format: 'jwk' }), alg: -7 };
    }
    if (alg === -8 && kty === 1 && m.get(-1) === 6) {
      const x = bytes(m, -2, 'x');
      if (x.length !== 32) throw new CoseError('bad Ed25519 key');
      return { key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64urlEncode(x) }, format: 'jwk' }), alg: -8 };
    }
    if (alg === -257 && kty === 3) {
      const n = bytes(m, -1, 'n');
      const e = bytes(m, -2, 'e');
      const bits = (n.length - (n[0] === 0 ? 1 : 0)) * 8;
      if (bits < 2048) throw new CoseError('RSA key shorter than 2048 bits');
      return { key: createPublicKey({ key: { kty: 'RSA', n: b64urlEncode(n), e: b64urlEncode(e) }, format: 'jwk' }), alg: -257 };
    }
  } catch (e) {
    if (e instanceof CoseError) throw e;
    throw new CoseError('invalid public key');
  }
  throw new CoseError('unsupported key type or algorithm');
}

export function verifySignature(key: KeyObject, alg: CoseAlg, data: Buffer, signature: Buffer): boolean {
  try {
    if (alg === -7) return verify('sha256', data, { key, dsaEncoding: 'der' }, signature);
    if (alg === -8) return verify(null, data, key, signature);
    return verify('sha256', data, key, signature);
  } catch {
    return false;
  }
}

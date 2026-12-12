import { createHash, createSign, generateKeyPairSync, randomBytes, sign as cryptoSign, type KeyObject } from 'node:crypto';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '../../src/auth/webauthn/types';

/** A software WebAuthn authenticator for tests: `none` attestation and ES256 / EdDSA / RS256 assertions. */

type Item = number | string | Buffer | Map<number | string, Item>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}
export function cbor(v: Item): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  const parts: Buffer[] = [head(5, v.size)];
  for (const [k, x] of v) parts.push(cbor(k), cbor(x));
  return Buffer.concat(parts);
}

const b64 = (b: Buffer) => b.toString('base64url');

export type SoftAlg = -7 | -8 | -257;

export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  private readonly priv: KeyObject;
  private readonly cose: Buffer;
  counter = 0;
  /** Flags used in authData: UP always; set false to test refusals. */
  userPresent = true;

  constructor(readonly alg: SoftAlg = -7) {
    if (alg === -7) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      this.priv = privateKey;
      const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
      this.cose = cbor(new Map<number, Item>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    } else if (alg === -8) {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      this.priv = privateKey;
      const jwk = publicKey.export({ format: 'jwk' }) as { x: string };
      this.cose = cbor(new Map<number, Item>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]));
    } else {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      this.priv = privateKey;
      const jwk = publicKey.export({ format: 'jwk' }) as { n: string; e: string };
      this.cose = cbor(new Map<number, Item>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n, 'base64url')], [-2, Buffer.from(jwk.e, 'base64url')]]));
    }
  }

  get id(): string {
    return b64(this.credentialId);
  }

  private authData(rpId: string, flags: number, attested: boolean): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const parts: Buffer[] = [createHash('sha256').update(rpId).digest(), Buffer.from([flags]), counter];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16, 7), len, this.credentialId, this.cose);
    }
    return Buffer.concat(parts);
  }

  private clientData(type: string, challenge: string, origin: string, extra: Record<string, unknown> = {}): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...extra }));
  }

  register(o: { challenge: string; rpId: string; origin: string; override?: { origin?: string; rpId?: string; type?: string } }): RegistrationResponseJSON {
    const flags = (this.userPresent ? 0x01 : 0) | 0x04 | 0x40;
    const ad = this.authData(o.override?.rpId ?? o.rpId, flags, true);
    const att = cbor(new Map<string, Item>([['fmt', 'none'], ['attStmt', new Map()], ['authData', ad]]));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key',
      response: { clientDataJSON: b64(this.clientData(o.override?.type ?? 'webauthn.create', o.challenge, o.override?.origin ?? o.origin)), attestationObject: b64(att), transports: ['usb'] },
      clientExtensionResults: {},
    };
  }

  assert(o: { challenge: string; rpId: string; origin: string; counter?: number; override?: { origin?: string; type?: string } }): AuthenticationResponseJSON {
    this.counter = o.counter ?? this.counter + 1;
    const ad = this.authData(o.rpId, (this.userPresent ? 0x01 : 0) | 0x04, false);
    const cd = this.clientData(o.override?.type ?? 'webauthn.get', o.challenge, o.override?.origin ?? o.origin);
    const data = Buffer.concat([ad, createHash('sha256').update(cd).digest()]);
    let sig: Buffer;
    if (this.alg === -7) sig = createSign('sha256').update(data).sign(this.priv); // DER
    else if (this.alg === -8) sig = cryptoSign(null, data, this.priv);
    else sig = createSign('sha256').update(data).sign(this.priv);
    return { id: this.id, rawId: this.id, type: 'public-key', response: { clientDataJSON: b64(cd), authenticatorData: b64(ad), signature: b64(sig), userHandle: null }, clientExtensionResults: {} };
  }
}

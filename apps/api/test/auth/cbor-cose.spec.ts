import { b64urlDecode, b64urlEncode } from '../../src/auth/webauthn/b64url';
import { CborError, decodeCbor, decodeFirst } from '../../src/auth/webauthn/cbor';
import { coseToKey, verifySignature } from '../../src/auth/webauthn/cose';
import { SoftAuthenticator, cbor } from '../support/soft-authenticator';
import { createHash } from 'node:crypto';

describe('base64url', () => {
  it('round-trips and is strict', () => {
    const b = Buffer.from([0, 1, 250, 251, 252, 253]);
    expect(b64urlDecode(b64urlEncode(b))).toEqual(b);
    expect(b64urlDecode('ab+/')).toBeNull();
    expect(b64urlDecode('abcde')).toBeNull(); // length % 4 === 1
    expect(b64urlDecode(5)).toBeNull();
    expect(b64urlDecode('a'.repeat(100), 10)).toBeNull();
  });
});

describe('CBOR decoder', () => {
  it('decodes integers, strings, bytes, arrays, maps and simple values', () => {
    const m = new Map<number | string, never>() as unknown as Map<number | string, never>;
    void m;
    expect(decodeCbor(Buffer.from([0x18, 0x64]))).toBe(100);
    expect(decodeCbor(Buffer.from([0x38, 0x63]))).toBe(-100);
    expect(decodeCbor(Buffer.from([0x20]))).toBe(-1);
    expect(decodeCbor(cbor('hello'))).toBe('hello');
    expect(decodeCbor(cbor(Buffer.from([1, 2, 3])))).toEqual(Buffer.from([1, 2, 3]));
    expect(decodeCbor(Buffer.from([0x83, 1, 2, 3]))).toEqual([1, 2, 3]);
    const map = decodeCbor(cbor(new Map<number | string, number | string>([[1, 2], ['a', 'b']])));
    expect(map).toBeInstanceOf(Map);
    expect((map as Map<unknown, unknown>).get('a')).toBe('b');
    expect(decodeCbor(Buffer.from([0xf5]))).toBe(true);
    expect(decodeCbor(Buffer.from([0xf6]))).toBeNull();
  });

  it('reports the length of the first item', () => {
    const buf = Buffer.concat([cbor(new Map([[1, 2]])), Buffer.from('trailing')]);
    expect(decodeFirst(buf).length).toBe(cbor(new Map([[1, 2]])).length);
    expect(() => decodeCbor(buf)).toThrow(CborError);
  });

  it('rejects hostile input', () => {
    expect(() => decodeCbor(Buffer.from([0x5f]))).toThrow(CborError); // indefinite length
    expect(() => decodeCbor(Buffer.from([0x58, 0xff]))).toThrow(CborError); // truncated
    expect(() => decodeCbor(Buffer.from([0xc1, 0x01]))).toThrow(CborError); // tag
    expect(() => decodeCbor(Buffer.from([0xfb, 0, 0, 0, 0, 0, 0, 0, 0]))).toThrow(CborError); // float
    expect(() => decodeCbor(Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02]))).toThrow(CborError); // duplicate key
    expect(() => decodeCbor(Buffer.from([0x99, 0x10, 0x00]))).toThrow(CborError); // huge array
    expect(() => decodeCbor(Buffer.from(Array(20).fill(0x81).concat([0])))).toThrow(CborError); // too deep
    expect(() => decodeCbor(Buffer.from([0x62, 0xc3, 0x28]))).toThrow(CborError); // invalid utf-8
  });
});

describe('COSE keys and signatures', () => {
  for (const alg of [-7, -8, -257] as const) {
    it(`verifies a signature for alg ${alg} and rejects a tampered one`, () => {
      const a = new SoftAuthenticator(alg);
      const reg = a.register({ challenge: 'c', rpId: 'x.test', origin: 'https://x.test' });
      const att = decodeCbor(b64urlDecode(reg.response.attestationObject)!) as Map<string, Buffer>;
      const ad = att.get('authData')!;
      const idLen = ad.readUInt16BE(37 + 16);
      const cose = ad.subarray(37 + 18 + idLen);
      const { key, alg: got } = coseToKey(cose);
      expect(got).toBe(alg);
      const asr = a.assert({ challenge: 'c', rpId: 'x.test', origin: 'https://x.test' });
      const data = Buffer.concat([b64urlDecode(asr.response.authenticatorData)!, createHash('sha256').update(b64urlDecode(asr.response.clientDataJSON)!).digest()]);
      const sig = b64urlDecode(asr.response.signature)!;
      expect(verifySignature(key, got, data, sig)).toBe(true);
      const bad = Buffer.from(data);
      bad[0] = bad[0]! ^ 1;
      expect(verifySignature(key, got, bad, sig)).toBe(false);
    });
  }

  it('refuses unsupported or malformed keys', () => {
    expect(() => coseToKey(cbor(new Map<number, number>([[1, 2], [3, -35], [-1, 2]])))).toThrow();
    expect(() => coseToKey(Buffer.from([1, 2, 3]))).toThrow();
    expect(() => coseToKey(cbor(new Map<number, number | Buffer>([[1, 3], [3, -257], [-1, Buffer.alloc(100, 1)], [-2, Buffer.from([1, 0, 1])]])))).toThrow(/2048/);
  });
});

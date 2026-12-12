/**
 * Minimal CBOR decoder for WebAuthn (RFC 8949 subset): unsigned/negative integers, byte and text
 * strings, arrays, maps, simple values false/true/null/undefined. Indefinite lengths, tags and
 * floats are refused. Depth and size are capped so hostile input cannot exhaust memory.
 */

export class CborError extends Error {
  override readonly name = 'CborError';
}

export type CborValue = number | string | boolean | null | undefined | Buffer | CborValue[] | Map<string | number, CborValue>;

const MAX_DEPTH = 8;
const MAX_ITEMS = 128;

class Reader {
  pos = 0;
  constructor(readonly buf: Buffer) {}

  need(n: number): void {
    if (n < 0 || this.pos + n > this.buf.length) throw new CborError('truncated');
  }

  arg(info: number): number {
    if (info < 24) return info;
    let n: number;
    if (info === 24) {
      this.need(1);
      n = this.buf.readUInt8(this.pos);
      this.pos += 1;
    } else if (info === 25) {
      this.need(2);
      n = this.buf.readUInt16BE(this.pos);
      this.pos += 2;
    } else if (info === 26) {
      this.need(4);
      n = this.buf.readUInt32BE(this.pos);
      this.pos += 4;
    } else if (info === 27) {
      this.need(8);
      const big = this.buf.readBigUInt64BE(this.pos);
      this.pos += 8;
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError('integer too large');
      n = Number(big);
    } else {
      throw new CborError('indefinite or reserved length');
    }
    return n;
  }

  item(depth: number): CborValue {
    if (depth > MAX_DEPTH) throw new CborError('too deep');
    this.need(1);
    const head = this.buf.readUInt8(this.pos++);
    const major = head >> 5;
    const info = head & 31;
    switch (major) {
      case 0:
        return this.arg(info);
      case 1:
        return -1 - this.arg(info);
      case 2: {
        const len = this.arg(info);
        this.need(len);
        const out = Buffer.from(this.buf.subarray(this.pos, this.pos + len));
        this.pos += len;
        return out;
      }
      case 3: {
        const len = this.arg(info);
        this.need(len);
        const slice = this.buf.subarray(this.pos, this.pos + len);
        this.pos += len;
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(slice);
        } catch {
          throw new CborError('invalid utf-8');
        }
      }
      case 4: {
        const len = this.arg(info);
        if (len > MAX_ITEMS) throw new CborError('array too long');
        const arr: CborValue[] = [];
        for (let i = 0; i < len; i++) arr.push(this.item(depth + 1));
        return arr;
      }
      case 5: {
        const len = this.arg(info);
        if (len > MAX_ITEMS) throw new CborError('map too long');
        const map = new Map<string | number, CborValue>();
        for (let i = 0; i < len; i++) {
          const k = this.item(depth + 1);
          if (typeof k !== 'string' && typeof k !== 'number') throw new CborError('unsupported map key');
          if (map.has(k)) throw new CborError('duplicate map key');
          map.set(k, this.item(depth + 1));
        }
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        if (info === 23) return undefined;
        throw new CborError('unsupported simple value');
      default:
        throw new CborError('tags are not supported');
    }
  }
}

/** Decodes the first item and reports how many bytes it used (authData embeds a COSE key followed by extensions). */
export function decodeFirst(buf: Buffer): { value: CborValue; length: number } {
  const r = new Reader(buf);
  const value = r.item(0);
  return { value, length: r.pos };
}

/** Decodes exactly one item; trailing bytes are an error. */
export function decodeCbor(buf: Buffer): CborValue {
  const { value, length } = decodeFirst(buf);
  if (length !== buf.length) throw new CborError('trailing bytes');
  return value;
}

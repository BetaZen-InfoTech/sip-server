import { deflateRawSync } from 'node:zlib';
import * as zlib from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer | string;
  mtime?: Date;
}

let TABLE: Uint32Array | null = null;
function tableCrc(buf: Buffer): number {
  if (!TABLE) {
    TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = (TABLE[(crc ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** CRC-32 (IEEE) of a buffer; uses zlib.crc32 when this Node has it. */
export function crc32(buf: Buffer): number {
  const native = (zlib as unknown as { crc32?: (d: Buffer, v?: number) => number }).crc32;
  return typeof native === 'function' ? native(buf) >>> 0 : tableCrc(buf);
}

const DOS_EPOCH = { date: (1 << 5) | 1, time: 0 }; // 1980-01-01 00:00:00

function dosDateTime(d: Date | undefined): { date: number; time: number } {
  if (!d || Number.isNaN(d.getTime())) return DOS_EPOCH;
  const y = d.getUTCFullYear();
  if (y < 1980) return DOS_EPOCH;
  const year = Math.min(y, 2107) - 1980;
  return {
    date: (year << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
  };
}

export function normaliseZipName(raw: string): string {
  if (typeof raw !== 'string' || !raw) throw new Error('zip entry name is empty');
  if (/[\u0000-\u001f]/.test(raw)) throw new Error(`zip entry name has control characters: ${JSON.stringify(raw)}`);
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new Error(`zip entry name must be relative: ${raw}`);
  const parts = name.split('/');
  for (const p of parts) {
    if (p === '..') throw new Error(`zip entry name must not contain '..': ${raw}`);
    if (p === '' || p === '.') throw new Error(`zip entry name has an empty or '.' segment: ${raw}`);
  }
  if (Buffer.byteLength(name, 'utf8') > 0xffff) throw new Error('zip entry name too long');
  return name;
}

/** Builds a ZIP archive (deflate or stored, UTF-8 names, no ZIP64). Deterministic for fixed mtimes. */
export function zipFiles(files: ZipEntry[]): Buffer {
  if (files.length > 0xffff) throw new Error('too many zip entries (ZIP64 is not supported)');
  const seen = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const name = normaliseZipName(f.name);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error(`duplicate zip entry name: ${name}`);
    seen.add(key);

    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    if (raw.length > 0xfffffffe) throw new Error('zip entry too large (ZIP64 is not supported)');
    const deflated = raw.length ? deflateRawSync(raw, { level: 9 }) : raw;
    const useDeflate = raw.length > 0 && deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const { date, time } = dosDateTime(f.mtime);
    const nameBuf = Buffer.from(name, 'utf8');
    const flags = 0x0800; // UTF-8 names

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE((3 << 8) | 20, 4); // made by: UNIX, spec 2.0
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(time, 12);
    ch.writeUInt16LE(date, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30); // extra
    ch.writeUInt16LE(0, 32); // comment
    ch.writeUInt16LE(0, 34); // disk
    ch.writeUInt16LE(0, 36); // internal attrs
    ch.writeUInt32LE(((0o100644 << 16) >>> 0), 38); // regular file, rw-r--r--
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
    if (offset > 0xfffffffe) throw new Error('zip too large (ZIP64 is not supported)');
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

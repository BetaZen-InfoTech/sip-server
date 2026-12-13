import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import type { MasterKeyring } from '../security/secret-vault';

/**
 * Encrypted recording file, format 1 (SEC-17, ADR-123). Node crypto only; nothing here knows about the database or Asterisk.
 *
 *   0..63    identity: magic "BZRECENC", version, chunk size, random file id, recording id, zeros. Never changes.
 *   64..159  key slot A   } the file's own data key, wrapped (AES-256-GCM) by a key derived from one
 *   160..255 key slot B   } master-key version. One slot is in use; the other is written during a rotation.
 *   256..    chunks: up to 64 KiB of audio, each followed by its 16-byte tag.
 *
 * Every file has a fresh random 256-bit data key. A chunk's nonce is (file id, chunk number, last-chunk flag) and the identity
 * block is its additional authenticated data, so a changed, moved, repeated, removed or appended chunk fails authentication:
 * the file only opens when its final chunk carries the last-chunk flag. A key slot is bound to the recording id, so a file or a slot
 * copied to another recording is refused. Changing the master key rewrites one slot, never the audio.
 */
export const CHUNK_SIZE = 64 * 1024;
export const HEADER_SIZE = 256;
const TAG = 16;
const ID_SIZE = 64;
const SLOT_SIZE = 96;
const SLOT_AT = [64, 160] as const;
const MAGIC = Buffer.from('BZRECENC', 'latin1');
const FORMAT = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RecordingCryptoCode = 'corrupt' | 'key_missing' | 'wrong_recording';
export class RecordingCryptoError extends Error {
  override readonly name = 'RecordingCryptoError';
  constructor(
    readonly code: RecordingCryptoCode,
    message: string,
  ) {
    super(message);
  }
}
const corrupt = (why: string) => new RecordingCryptoError('corrupt', `the encrypted recording is damaged or was changed (${why})`);

interface SlotInfo {
  version: number;
  fingerprint: string;
}
export interface RecordingFileHeader {
  recordingId: string;
  /** Slots that hold a wrapped key (not yet checked). */
  slots: SlotInfo[];
}

/** Wraps and unwraps data keys with the shared keyring object, so a key version added while running is used at once. */
export class RecordingKeys {
  private readonly derived = new Map<string, { kek: Buffer; fingerprint: Buffer }>();

  constructor(private readonly keyring: MasterKeyring) {}

  get current(): number {
    return this.keyring.current;
  }

  /** Versions get a fingerprint because two servers both have a "version 1": the number alone does not say whose key it is. */
  private forVersion(version: number): { kek: Buffer; fingerprint: Buffer } | null {
    const master = this.keyring.keys.get(version);
    if (!master) return null;
    const id = `${version}:${createHash('sha256').update(master).digest('hex')}`;
    let d = this.derived.get(id);
    if (!d) {
      const sub = (purpose: string, n: number) => Buffer.from(hkdfSync('sha256', master, 'betazen-sip-controller', purpose, n));
      d = { kek: sub('recording-key-wrap-v1', 32), fingerprint: sub('recording-key-fingerprint-v1', 8) };
      this.derived.set(id, d);
    }
    return d;
  }

  holds(s: SlotInfo): boolean {
    return this.forVersion(s.version)?.fingerprint.toString('hex') === s.fingerprint;
  }

  wrap(dataKey: Buffer, identity: Buffer): Buffer {
    const version = this.keyring.current;
    const k = this.forVersion(version)!;
    const slot = Buffer.alloc(SLOT_SIZE);
    slot.writeUInt32BE(version, 0);
    k.fingerprint.copy(slot, 4);
    const nonce = randomBytes(12);
    nonce.copy(slot, 12);
    const c = createCipheriv('aes-256-gcm', k.kek, nonce);
    c.setAAD(Buffer.concat([identity, slot.subarray(0, 12)]));
    Buffer.concat([c.update(dataKey), c.final()]).copy(slot, 24);
    c.getAuthTag().copy(slot, 56);
    return slot;
  }

  /** null: this slot is empty, belongs to a key this server does not have, or does not authenticate. */
  unwrap(slot: Buffer, identity: Buffer): Buffer | null {
    const info = slotInfo(slot);
    if (!info || !this.holds(info)) return null;
    const d = createDecipheriv('aes-256-gcm', this.forVersion(info.version)!.kek, slot.subarray(12, 24));
    d.setAAD(Buffer.concat([identity, slot.subarray(0, 12)]));
    d.setAuthTag(slot.subarray(56, 72));
    try {
      return Buffer.concat([d.update(slot.subarray(24, 56)), d.final()]);
    } catch {
      return null;
    }
  }
}

function slotInfo(slot: Buffer): SlotInfo | null {
  const version = slot.readUInt32BE(0);
  return version === 0 ? null : { version, fingerprint: slot.subarray(4, 12).toString('hex') };
}
const slotOf = (header: Buffer, i: 0 | 1) => header.subarray(SLOT_AT[i], SLOT_AT[i] + SLOT_SIZE);

function makeIdentity(recordingId: string): Buffer {
  if (!UUID_RE.test(recordingId)) throw new RecordingCryptoError('wrong_recording', 'invalid recording id');
  const b = Buffer.alloc(ID_SIZE);
  MAGIC.copy(b, 0);
  b.writeUInt8(FORMAT, 8);
  b.writeUInt32BE(CHUNK_SIZE, 12);
  randomBytes(16).copy(b, 16);
  Buffer.from(recordingId.replace(/-/g, ''), 'hex').copy(b, 32);
  return b;
}
function idFrom(identity: Buffer): string {
  const h = identity.subarray(32, 48).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function nonceFor(identity: Buffer, index: number, last: boolean): Buffer {
  const n = Buffer.alloc(12);
  identity.copy(n, 0, 16, 23);
  n.writeUInt32BE(index, 7);
  n.writeUInt8(last ? 1 : 0, 11);
  return n;
}
function seal(key: Buffer, identity: Buffer, index: number, last: boolean, plain: Buffer): Buffer {
  const c = createCipheriv('aes-256-gcm', key, nonceFor(identity, index, last));
  c.setAAD(identity);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

async function readExact(fh: FileHandle, length: number, position: number): Promise<Buffer> {
  const b = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(b, got, length - got, position + got);
    if (bytesRead === 0) throw corrupt('it is too short');
    got += bytesRead;
  }
  return b;
}

async function readHeader(fh: FileHandle): Promise<Buffer> {
  const h = await readExact(fh, HEADER_SIZE, 0);
  if (!h.subarray(0, 8).equals(MAGIC)) throw corrupt('it is not a recording container');
  if (h.readUInt8(8) !== FORMAT || h.readUInt32BE(12) !== CHUNK_SIZE) throw corrupt('unknown format version');
  return h;
}

/** Which recording a file belongs to and which master-key versions it names. Nothing is authenticated yet. */
export async function inspectRecordingFile(path: string): Promise<RecordingFileHeader> {
  const fh = await open(path, 'r');
  try {
    const h = await readHeader(fh);
    return { recordingId: idFrom(h), slots: ([0, 1] as const).map((i) => slotInfo(slotOf(h, i))).filter((s): s is SlotInfo => s !== null) };
  } finally {
    await fh.close();
  }
}

function dataKeyOf(header: Buffer, keys: RecordingKeys): { key: Buffer; slot: 0 | 1; version: number } {
  const identity = header.subarray(0, ID_SIZE);
  const seen: SlotInfo[] = [];
  let holdable = false;
  for (const i of [0, 1] as const) {
    const info = slotInfo(slotOf(header, i));
    if (!info) continue;
    seen.push(info);
    if (!keys.holds(info)) continue;
    holdable = true;
    const key = keys.unwrap(slotOf(header, i), identity);
    if (key) return { key, slot: i, version: info.version };
  }
  if (seen.length && !holdable) {
    throw new RecordingCryptoError('key_missing', `the recording is encrypted with master key version ${seen.map((s) => `${s.version} (fingerprint ${s.fingerprint})`).join(' or ')}, which this server does not have`);
  }
  throw corrupt('its key does not authenticate');
}

export interface EncryptResult {
  size: number;
  sha256: string;
  fileBytes: number;
  keyVersion: number;
}
/** Called with the number of bytes just handled; a slow caller slows the copy down, a throwing one stops it. */
export type Pace = (bytes: number) => Promise<void>;

/**
 * Writes a complete encrypted file and syncs it to disk. `path` must not exist. Memory use is one chunk. On any error the
 * unfinished file is removed.
 */
export async function encryptRecording(path: string, recordingId: string, source: AsyncIterable<Uint8Array>, keys: RecordingKeys, pace?: Pace): Promise<EncryptResult> {
  const identity = makeIdentity(recordingId);
  const key = randomBytes(32);
  const slot = keys.wrap(key, identity);
  const fh = await open(path, 'wx', 0o600);
  try {
    await fh.writeFile(Buffer.concat([identity, slot, Buffer.alloc(SLOT_SIZE)]));
    const hash = createHash('sha256');
    let size = 0;
    let index = 0;
    let pending: Buffer[] = [];
    let held = 0;
    const flush = async (last: boolean) => {
      const all = Buffer.concat(pending, held);
      let off = 0;
      // A full chunk is written only once more audio is known to follow: the final chunk must carry the flag.
      while (held - off > CHUNK_SIZE) {
        await fh.writeFile(seal(key, identity, index++, false, all.subarray(off, off + CHUNK_SIZE)));
        off += CHUNK_SIZE;
      }
      if (last) await fh.writeFile(seal(key, identity, index++, true, all.subarray(off)));
      pending = last ? [] : [all.subarray(off)];
      held = last ? 0 : held - off;
    };
    for await (const part of source) {
      hash.update(part);
      size += part.length;
      pending.push(Buffer.from(part));
      held += part.length;
      if (held > CHUNK_SIZE) await flush(false);
      await pace?.(part.length);
    }
    await flush(true);
    await fh.sync();
    return { size, sha256: hash.digest('hex'), fileBytes: HEADER_SIZE + size + index * TAG, keyVersion: slot.readUInt32BE(0) };
  } catch (err) {
    await fh.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw err;
  } finally {
    key.fill(0);
    await fh.close().catch(() => undefined);
  }
}

/** An opened encrypted recording. Opening proves the key, the recording id and the end of the file; reading proves each chunk before handing it out. */
export class EncryptedRecording {
  private closed = false;

  private constructor(
    private readonly fh: FileHandle,
    private readonly identity: Buffer,
    private readonly key: Buffer,
    private readonly chunks: number,
    readonly size: number,
    readonly fileBytes: number,
    readonly keyVersion: number,
  ) {}

  /** Throws ENOENT when there is no file, RecordingCryptoError when it cannot be trusted or read. */
  static async open(path: string, recordingId: string, keys: RecordingKeys): Promise<EncryptedRecording> {
    const fh = await open(path, 'r');
    try {
      const h = await readHeader(fh);
      if (idFrom(h) !== recordingId.toLowerCase()) throw new RecordingCryptoError('wrong_recording', 'the encrypted file belongs to another recording');
      const { key, version } = dataKeyOf(h, keys);
      const fileBytes = (await fh.stat()).size;
      const body = fileBytes - HEADER_SIZE;
      const chunks = Math.ceil(body / (CHUNK_SIZE + TAG));
      const lastLen = body - (chunks - 1) * (CHUNK_SIZE + TAG) - TAG;
      // An empty final chunk is only valid for an empty recording.
      if (chunks < 1 || lastLen < 0 || (lastLen === 0 && chunks > 1)) throw corrupt('its length is not possible');
      const rec = new EncryptedRecording(fh, Buffer.from(h.subarray(0, ID_SIZE)), key, chunks, body - chunks * TAG, fileBytes, version);
      await rec.chunk(chunks - 1); // a file cut at a chunk border is refused here, before the first byte is served
      return rec;
    } catch (err) {
      await fh.close().catch(() => undefined);
      throw err;
    }
  }

  private async chunk(index: number): Promise<Buffer> {
    const last = index === this.chunks - 1;
    const at = HEADER_SIZE + index * (CHUNK_SIZE + TAG);
    const b = await readExact(this.fh, last ? this.fileBytes - at : CHUNK_SIZE + TAG, at);
    const d = createDecipheriv('aes-256-gcm', this.key, nonceFor(this.identity, index, last));
    d.setAAD(this.identity);
    d.setAuthTag(b.subarray(b.length - TAG));
    try {
      return Buffer.concat([d.update(b.subarray(0, b.length - TAG)), d.final()]);
    } catch {
      throw corrupt(`part ${index + 1} of ${this.chunks} does not authenticate`);
    }
  }

  /** Audio bytes start..end (inclusive, like HTTP Range). Closes the file when finished, stopped early or failed. */
  async *read(start = 0, end = this.size - 1): AsyncGenerator<Buffer> {
    try {
      if (this.size === 0 || start > end) return;
      for (let i = Math.floor(start / CHUNK_SIZE); i <= Math.floor(end / CHUNK_SIZE); i++) {
        const c = await this.chunk(i);
        const base = i * CHUNK_SIZE;
        yield c.subarray(Math.max(0, start - base), Math.min(c.length, end - base + 1));
      }
    } finally {
      await this.close();
    }
  }

  /** Reads and authenticates everything; returns the checksum of the audio. */
  async verify(pace?: Pace): Promise<string> {
    const hash = createHash('sha256');
    for await (const c of this.read()) {
      hash.update(c);
      await pace?.(c.length);
    }
    return hash.digest('hex');
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.key.fill(0);
    await this.fh.close().catch(() => undefined);
  }
}

/**
 * Wraps the file's data key with the current master-key version. The new key goes into the unused slot and is synced and read back
 * before the old slot is cleared, so at every moment at least one complete slot is on disk. Safe to repeat. Returns the version in use.
 */
export async function rewrapRecording(path: string, keys: RecordingKeys): Promise<number> {
  const fh = await open(path, 'r+');
  try {
    const h = await readHeader(fh);
    const identity = Buffer.from(h.subarray(0, ID_SIZE));
    const current = keys.current;
    const usable = ([0, 1] as const).find((i) => slotInfo(slotOf(h, i))?.version === current && keys.unwrap(slotOf(h, i), identity));
    let keep: 0 | 1;
    if (usable !== undefined) keep = usable;
    else {
      const { key, slot } = dataKeyOf(h, keys);
      keep = slot === 0 ? 1 : 0;
      await fh.write(keys.wrap(key, identity), 0, SLOT_SIZE, SLOT_AT[keep]);
      key.fill(0);
      await fh.sync();
      if (!keys.unwrap(await readExact(fh, SLOT_SIZE, SLOT_AT[keep]), identity)) throw corrupt('the new key could not be read back');
    }
    const other = keep === 0 ? 1 : 0;
    if (slotInfo(slotOf(h, other))) {
      await fh.write(Buffer.alloc(SLOT_SIZE), 0, SLOT_SIZE, SLOT_AT[other]);
      await fh.sync();
    }
    return current;
  } finally {
    await fh.close();
  }
}

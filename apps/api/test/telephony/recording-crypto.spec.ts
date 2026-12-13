import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { MasterKeyring } from '../../src/security/secret-vault';
import { CHUNK_SIZE, EncryptedRecording, HEADER_SIZE, RecordingKeys, encryptRecording, inspectRecordingFile, rewrapRecording } from '../../src/telephony/recording-crypto';

/** SEC-17, ADR-123: the encrypted recording file, format 1. Real files, real keys, no database. */
const SEALED = CHUNK_SIZE + 16;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const ring = (...versions: number[]): MasterKeyring => ({ current: versions[versions.length - 1]!, keys: new Map(versions.map((v) => [v, randomBytes(32)])) });

describe('encrypted recording file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bz-recenc-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const keyring = ring(1);
  const keys = new RecordingKeys(keyring);
  const id = randomUUID();
  let n = 0;
  const fresh = () => join(dir, `f${n++}.bzrec`);

  /** Feeds the audio in uneven pieces, as a socket does. */
  async function* pieces(b: Buffer, size = 7919): AsyncGenerator<Buffer> {
    for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size);
  }
  async function make(plain: Buffer, o: { id?: string; keys?: RecordingKeys; piece?: number } = {}): Promise<string> {
    const path = fresh();
    const r = await encryptRecording(path, o.id ?? id, pieces(plain, o.piece), o.keys ?? keys);
    expect(r).toMatchObject({ size: plain.length, sha256: sha(plain), fileBytes: statSync(path).size });
    return path;
  }
  async function readAll(path: string, o: { id?: string; keys?: RecordingKeys; start?: number; end?: number } = {}): Promise<Buffer> {
    const f = await EncryptedRecording.open(path, o.id ?? id, o.keys ?? keys);
    const out: Buffer[] = [];
    for await (const c of f.read(o.start, o.end)) out.push(c);
    return Buffer.concat(out);
  }

  it.each([0, 1, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 3 * CHUNK_SIZE, 3 * CHUNK_SIZE + 12345])('round trip of %i bytes', async (size) => {
    const plain = randomBytes(size);
    const path = await make(plain);
    expect(statSync(path).size).toBe(HEADER_SIZE + size + 16 * Math.max(1, Math.ceil(size / CHUNK_SIZE)));
    expect((await readAll(path)).equals(plain)).toBe(true);
    const f = await EncryptedRecording.open(path, id, keys);
    expect(f.size).toBe(size);
    expect(await f.verify()).toBe(sha(plain));
  });

  it('a large file streams: the memory in use does not follow the file size', async () => {
    const part = randomBytes(1024 * 1024);
    const total = 160;
    async function* big() {
      for (let i = 0; i < total; i++) yield part;
    }
    const path = fresh();
    // Measured after a collection: otherwise the number is garbage that was not collected yet, not memory the code holds.
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    gc();
    const before = process.memoryUsage().arrayBuffers;
    let peak = 0;
    let seen = 0;
    const watch = async (bytes: number) => {
      const step = Math.floor(seen / (16 * part.length));
      seen += bytes;
      if (Math.floor(seen / (16 * part.length)) === step) return;
      gc();
      await new Promise((r) => setImmediate(r)); // buffers freed by a collection are only counted off after a turn of the event loop
      gc();
      peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
    };
    const r = await encryptRecording(path, id, big(), keys, watch);
    expect(r.size).toBe(total * part.length);
    const f = await EncryptedRecording.open(path, id, keys);
    expect(await f.verify(watch)).toBe(r.sha256);
    expect(peak).toBeLessThan(16 * part.length);
    expect((await readAll(path, { start: 100 * part.length - 3, end: 100 * part.length + 4 })).equals(Buffer.concat([part.subarray(-3), part.subarray(0, 5)]))).toBe(true);
    rmSync(path);
  });

  it('any byte range equals the same slice of the audio', async () => {
    const plain = randomBytes(2 * CHUNK_SIZE + 777);
    const path = await make(plain);
    const last = plain.length - 1;
    const C = CHUNK_SIZE;
    for (const [a, b] of [[0, 0], [0, C - 1], [C - 1, C], [C, C], [C, 2 * C - 1], [5, 2 * C + 5], [2 * C - 1, last], [2 * C, last], [last, last], [0, last]] as const) {
      expect((await readAll(path, { start: a, end: b })).equals(plain.subarray(a, b + 1))).toBe(true);
    }
  });

  it('holds no audio in the clear, and two copies of the same audio differ', async () => {
    const plain = Buffer.from('RIFF this call is recorded '.repeat(400));
    const a = readFileSync(await make(plain));
    const b = readFileSync(await make(plain));
    expect(a.includes('RIFF')).toBe(false);
    expect(a.includes('recorded')).toBe(false);
    expect(a.subarray(HEADER_SIZE).equals(b.subarray(HEADER_SIZE))).toBe(false);
  });

  describe('refuses a file that was changed', () => {
    const plain = randomBytes(3 * CHUNK_SIZE + 100);
    let path: string;
    beforeEach(async () => {
      path = await make(plain);
    });
    const edit = (fn: (b: Buffer) => Buffer | void) => {
      const b = readFileSync(path);
      writeFileSync(path, fn(b) ?? b);
    };
    const damaged = () => expect(readAll(path)).rejects.toMatchObject({ name: 'RecordingCryptoError', code: 'corrupt' });
    const chunkAt = (i: number) => HEADER_SIZE + i * SEALED;

    it.each([['magic', 0], ['format version', 8], ['chunk size', 14], ['file id', 20], ['reserved bytes', 60], ['wrapped key', 64 + 30], ['key nonce', 64 + 14], ['key tag', 64 + 60], ['first chunk', HEADER_SIZE + 9], ['a chunk tag', HEADER_SIZE + CHUNK_SIZE + 3], ['middle chunk', HEADER_SIZE + SEALED + 1], ['last chunk', HEADER_SIZE + 3 * SEALED + 5]])('one flipped bit in the %s', async (_what, at) => {
      edit((b) => {
        b[at]! ^= 1;
      });
      await damaged();
    });
    it('cut inside a chunk, at a chunk border, and to the header', async () => {
      const full = readFileSync(path);
      for (const len of [full.length - 1, chunkAt(3), chunkAt(3) + 16, chunkAt(2), chunkAt(1), HEADER_SIZE, HEADER_SIZE + 15, 100, 0]) {
        writeFileSync(path, full.subarray(0, len));
        // Found while opening: no byte of a shortened recording is ever served.
        await expect(EncryptedRecording.open(path, id, keys)).rejects.toMatchObject({ code: 'corrupt' });
      }
    });
    it('bytes or a repeated chunk added at the end', async () => {
      const full = readFileSync(path);
      appendFileSync(path, Buffer.from([0]));
      await damaged();
      writeFileSync(path, Buffer.concat([full, full.subarray(chunkAt(3))]));
      await damaged();
    });
    it('two chunks exchanged, one repeated, one left out', async () => {
      const c = (b: Buffer, i: number) => b.subarray(chunkAt(i), Math.min(b.length, chunkAt(i + 1)));
      const full = readFileSync(path);
      const head = full.subarray(0, HEADER_SIZE);
      for (const order of [[1, 0, 2, 3], [0, 0, 2, 3], [0, 2, 3], [0, 1, 3]]) {
        writeFileSync(path, Buffer.concat([head, ...order.map((i) => c(full, i))]));
        await damaged();
      }
    });
    it('a chunk taken from another file of the same recording', async () => {
      const other = readFileSync(await make(plain));
      edit((b) => {
        other.copy(b, chunkAt(1), chunkAt(1), chunkAt(2));
      });
      await damaged();
    });
    it('a range that does not touch the damaged chunk is served, one that does is not', async () => {
      edit((b) => {
        b[chunkAt(1) + 5]! ^= 1;
      });
      expect((await readAll(path, { start: 0, end: 99 })).equals(plain.subarray(0, 100))).toBe(true);
      await expect(readAll(path, { start: CHUNK_SIZE, end: CHUNK_SIZE + 10 })).rejects.toMatchObject({ code: 'corrupt' });
    });
  });

  it('refuses a file swapped with another recording, and a key slot copied from one', async () => {
    const otherId = randomUUID();
    const mine = await make(randomBytes(5000));
    const other = await make(randomBytes(5000), { id: otherId });
    const swapped = fresh();
    copyFileSync(other, swapped);
    await expect(EncryptedRecording.open(swapped, id, keys)).rejects.toMatchObject({ code: 'wrong_recording' });
    // Pretending it is ours by rewriting the id breaks the binding of the key.
    const b = readFileSync(other);
    readFileSync(mine).copy(b, 32, 32, 48);
    writeFileSync(swapped, b);
    await expect(EncryptedRecording.open(swapped, id, keys)).rejects.toMatchObject({ code: 'corrupt' });
    const c = readFileSync(mine);
    readFileSync(other).copy(c, 64, 64, 160);
    writeFileSync(swapped, c);
    await expect(EncryptedRecording.open(swapped, id, keys)).rejects.toMatchObject({ code: 'corrupt' });
  });

  it('says which key is missing: another server also has a "version 1"', async () => {
    const path = await make(randomBytes(100));
    await expect(EncryptedRecording.open(path, id, new RecordingKeys(ring(1)))).rejects.toMatchObject({ code: 'key_missing', message: expect.stringMatching(/master key version 1 \(fingerprint [0-9a-f]{16}\), which this server does not have/) });
    await expect(EncryptedRecording.open(path, id, new RecordingKeys(ring(2)))).rejects.toMatchObject({ code: 'key_missing' });
  });

  it('a source that fails leaves no file behind', async () => {
    const path = fresh();
    async function* broken() {
      yield randomBytes(100_000);
      throw new Error('connection lost');
    }
    await expect(encryptRecording(path, id, broken(), keys)).rejects.toThrow('connection lost');
    expect(existsSync(path)).toBe(false);
  });

  describe('master-key rotation', () => {
    const two = (): { kr: MasterKeyring; k: RecordingKeys; add: () => void } => {
      const kr = ring(1);
      return { kr, k: new RecordingKeys(kr), add: () => void ((kr.keys as Map<number, Buffer>).set(kr.current + 1, randomBytes(32)), kr.current++) };
    };

    it('rewrites the key, not the audio; afterwards the old version is not needed', async () => {
      const { kr, k, add } = two();
      const plain = randomBytes(CHUNK_SIZE + 50);
      const path = await make(plain, { keys: k });
      const before = readFileSync(path);
      add();
      expect(await rewrapRecording(path, k)).toBe(2);
      const after = readFileSync(path);
      expect(after.length).toBe(before.length);
      expect(after.subarray(HEADER_SIZE).equals(before.subarray(HEADER_SIZE))).toBe(true);
      expect((await inspectRecordingFile(path)).slots.map((s) => s.version)).toEqual([2]);
      const onlyNew: MasterKeyring = { current: 2, keys: new Map([[2, kr.keys.get(2)!]]) };
      expect((await readAll(path, { keys: new RecordingKeys(onlyNew) })).equals(plain)).toBe(true);
      await rewrapRecording(path, k); // again: nothing to do
      expect(readFileSync(path).equals(after)).toBe(true);
      add();
      await rewrapRecording(path, k); // back into the first slot
      expect((await inspectRecordingFile(path)).slots.map((s) => s.version)).toEqual([3]);
      expect((await readAll(path, { keys: k })).equals(plain)).toBe(true);
    });

    it('stays readable when the power fails inside the rotation', async () => {
      const { k, add } = two();
      const plain = randomBytes(1000);
      const path = await make(plain, { keys: k });
      const before = readFileSync(path);
      add();
      await rewrapRecording(path, k);
      const after = readFileSync(path);
      // The new slot half written: the old one is still there.
      for (const cut of [1, 4, 12, 40, 71]) {
        const torn = Buffer.from(before);
        after.copy(torn, 160, 160, 160 + cut);
        writeFileSync(path, torn);
        expect((await readAll(path, { keys: k })).equals(plain)).toBe(true);
        expect(await rewrapRecording(path, k)).toBe(2);
        expect((await inspectRecordingFile(path)).slots.map((s) => s.version)).toEqual([2]);
        expect((await readAll(path, { keys: k })).equals(plain)).toBe(true);
      }
      // Both slots complete, the old one not cleared yet.
      const both = Buffer.from(before);
      after.copy(both, 160, 160, 256);
      writeFileSync(path, both);
      expect((await readAll(path, { keys: k })).equals(plain)).toBe(true);
      await rewrapRecording(path, k);
      expect((await inspectRecordingFile(path)).slots.map((s) => s.version)).toEqual([2]);
    });

    it('without the old key nothing is written', async () => {
      const path = await make(randomBytes(10));
      const before = readFileSync(path);
      await expect(rewrapRecording(path, new RecordingKeys(ring(2)))).rejects.toMatchObject({ code: 'key_missing' });
      expect(readFileSync(path).equals(before)).toBe(true);
    });
  });

  it('a file cut to nothing reports damage, a missing one ENOENT', async () => {
    const path = await make(randomBytes(10));
    truncateSync(path, 0);
    await expect(EncryptedRecording.open(path, id, keys)).rejects.toMatchObject({ code: 'corrupt' });
    await expect(EncryptedRecording.open(join(dir, 'none.bzrec'), id, keys)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

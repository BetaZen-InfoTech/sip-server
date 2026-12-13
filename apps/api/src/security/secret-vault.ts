import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { inTx, type Store, type Tx } from '../database/mongo';

/**
 * Encrypted secret store (SEC-11, ADR-09).
 * Values: AES-256-GCM, random 96-bit nonce, AAD binds ciphertext to (secret id, version)
 * so a ciphertext copied into another row fails authentication.
 * The master keyring lives outside the database (/etc/betazen-sip/master.key, mode 0400).
 */

export interface MasterKeyring {
  current: number;
  keys: ReadonlyMap<number, Buffer>;
}

export class SecretVaultError extends Error {
  override readonly name = 'SecretVaultError';
}

export function parseKeyring(json: string): MasterKeyring {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new SecretVaultError('master keyring is not valid JSON');
  }
  const obj = raw as { current?: unknown; keys?: Record<string, unknown> };
  if (typeof obj.current !== 'number' || !obj.keys || typeof obj.keys !== 'object') {
    throw new SecretVaultError('master keyring must be {"current": <n>, "keys": {"<n>": "<base64>"}}');
  }
  const keys = new Map<number, Buffer>();
  for (const [k, v] of Object.entries(obj.keys)) {
    const version = Number(k);
    if (!Number.isInteger(version) || version < 1 || typeof v !== 'string') {
      throw new SecretVaultError(`invalid key entry ${k}`);
    }
    const key = Buffer.from(v, 'base64');
    if (key.length !== 32) throw new SecretVaultError(`key ${k} must be 32 bytes`);
    keys.set(version, key);
  }
  if (!keys.has(obj.current)) throw new SecretVaultError('current key version missing from keyring');
  return { current: obj.current, keys };
}

/** New keyring JSON (used by the installer). */
export function generateKeyringJson(): string {
  return JSON.stringify({ current: 1, keys: { '1': randomBytes(32).toString('base64') } });
}

/** Loads the keyring file and refuses group/world-readable files on POSIX systems. */
export async function loadKeyringFile(path: string): Promise<MasterKeyring> {
  if (process.platform !== 'win32') {
    const st = await stat(path);
    if ((st.mode & 0o077) !== 0) {
      throw new SecretVaultError(`${path} must not be accessible by group/others (chmod 0400)`);
    }
  }
  return parseKeyring(await readFile(path, 'utf8'));
}

/**
 * Brings the in-memory keyring (shared by every holder) up to a keyring freshly read from the file after the
 * privileged helper added a key version. Never loses a key: every version already held must be in the new
 * keyring with the same bytes, and the current version may only move forward. Returns true when anything changed.
 */
export function adoptKeyring(target: MasterKeyring, fresh: MasterKeyring): boolean {
  for (const [version, key] of target.keys) {
    const other = fresh.keys.get(version);
    if (!other || !other.equals(key)) throw new SecretVaultError(`the keyring file lost or changed key version ${version}; refusing to adopt it`);
  }
  if (fresh.current < target.current) throw new SecretVaultError('the keyring file moved the current key version backwards; refusing to adopt it');
  let changed = fresh.current !== target.current;
  const keys = target.keys as Map<number, Buffer>;
  for (const [version, key] of fresh.keys) {
    if (!keys.has(version)) {
      keys.set(version, key);
      changed = true;
    }
  }
  target.current = fresh.current;
  return changed;
}

/**
 * Derives a purpose-specific subkey for stored HMACs (recovery codes, application client
 * secrets, OTPs) from the OLDEST key in the keyring. Rotation adds newer keys and makes them
 * current, so the derived key, and every hash made with it, stays valid across rotation.
 * (Keep the first key in the keyring for as long as such hashes exist.)
 */
export function deriveKey(keyring: MasterKeyring, purpose: string): Buffer {
  const oldest = Math.min(...keyring.keys.keys());
  const master = keyring.keys.get(oldest)!;
  return Buffer.from(hkdfSync('sha256', master, 'betazen-sip-controller', purpose, 32));
}

interface StoredValue {
  key_version: number;
  nonce: string;
  ciphertext: string;
  auth_tag: string;
}

interface VersionDoc extends StoredValue {
  version: number;
  created_at: Date;
}

/** One document per secret; all versions are kept so rotation is auditable. */
export interface SecretDoc {
  _id: string;
  name: string;
  purpose: string;
  current_version: number;
  versions: VersionDoc[];
  created_at: Date;
  rotated_at?: Date | null;
  last_accessed_at?: Date | null;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9_.:-]{1,127}$/;

export class SecretVault {
  constructor(
    private readonly store: Store,
    private readonly keyring: MasterKeyring,
  ) {}

  private get secrets() {
    return this.store.col<SecretDoc>('secrets');
  }

  private aad(secretId: string, version: number): Buffer {
    return Buffer.from(`betazen-secret:${secretId}:${version}`, 'utf8');
  }

  private encrypt(secretId: string, version: number, plaintext: string): StoredValue {
    const key = this.keyring.keys.get(this.keyring.current)!;
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(this.aad(secretId, version));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return {
      key_version: this.keyring.current,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      auth_tag: cipher.getAuthTag().toString('base64'),
    };
  }

  private decrypt(secretId: string, version: number, v: StoredValue): string {
    const key = this.keyring.keys.get(v.key_version);
    if (!key) throw new SecretVaultError(`master key version ${v.key_version} not available`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(v.nonce, 'base64'));
    decipher.setAAD(this.aad(secretId, version));
    decipher.setAuthTag(Buffer.from(v.auth_tag, 'base64'));
    try {
      return Buffer.concat([decipher.update(Buffer.from(v.ciphertext, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      throw new SecretVaultError('secret failed authentication (tampered or wrong key)');
    }
  }

  /** Creates the secret or stores a new version of it (rotation). Returns its id and version. */
  async put(name: string, purpose: string, plaintext: string, tx?: Tx): Promise<{ id: string; version: number }> {
    if (!NAME_PATTERN.test(name)) throw new SecretVaultError(`invalid secret name ${name}`);
    const run = async (session: Tx) => {
      const now = new Date();
      // Reserve the next version atomically (creates the secret on first use).
      const doc = await this.secrets.findOneAndUpdate(
        { name },
        {
          $inc: { current_version: 1 },
          $setOnInsert: { _id: randomUUID(), purpose, versions: [], created_at: now },
        },
        { upsert: true, returnDocument: 'after', session },
      );
      const id = doc!._id;
      const version = doc!.current_version;
      const v = this.encrypt(id, version, plaintext);
      await this.secrets.updateOne(
        { _id: id },
        { $push: { versions: { version, ...v, created_at: now } }, ...(version > 1 ? { $set: { rotated_at: now } } : {}) },
        { session },
      );
      return { id, version };
    };
    return tx ? run(tx) : this.store.transaction(run);
  }

  private open(doc: SecretDoc | null): string | null {
    if (!doc) return null;
    const v = doc.versions.find((x) => x.version === doc.current_version);
    if (!v) throw new SecretVaultError(`secret ${doc.name} has no value for version ${doc.current_version}`);
    return this.decrypt(doc._id, v.version, v);
  }

  /** Current plaintext by id, or null when the secret does not exist. */
  async getById(id: string, tx?: Tx): Promise<string | null> {
    const doc = await this.secrets.findOne({ _id: id }, inTx(tx));
    // Access time is bookkeeping only: never part of the caller's transaction.
    if (doc && !tx) await this.secrets.updateOne({ _id: id }, { $set: { last_accessed_at: new Date() } });
    return this.open(doc);
  }

  async getByName(name: string, tx?: Tx): Promise<string | null> {
    const doc = await this.secrets.findOne({ name }, inTx(tx));
    if (doc && !tx) await this.secrets.updateOne({ _id: doc._id }, { $set: { last_accessed_at: new Date() } });
    return this.open(doc);
  }

  async delete(name: string, tx?: Tx): Promise<void> {
    await this.secrets.deleteOne({ name }, inTx(tx));
  }

  /** Secrets that hold at least one value not under the current master key version. */
  async staleCount(): Promise<number> {
    return this.secrets.countDocuments({ versions: { $elemMatch: { key_version: { $ne: this.keyring.current } } } });
  }

  /** Master-key versions that stored values are encrypted with. */
  async versionsInUse(): Promise<number[]> {
    return (await this.secrets.distinct('versions.key_version' as never)) as unknown as number[];
  }

  /**
   * Re-encrypts every stored value that is not under the current master key version.
   * Run after adding a new key to the keyring and making it current.
   */
  async reencryptToCurrentKey(): Promise<number> {
    return this.store.transaction(async (session) => {
      let count = 0;
      const docs = await this.secrets.find({ versions: { $elemMatch: { key_version: { $ne: this.keyring.current } } } }, { session }).toArray();
      for (const doc of docs) {
        const versions = doc.versions.map((v) => {
          if (v.key_version === this.keyring.current) return v;
          count++;
          const plain = this.decrypt(doc._id, v.version, v);
          return { ...v, ...this.encrypt(doc._id, v.version, plain) };
        });
        await this.secrets.updateOne({ _id: doc._id }, { $set: { versions } }, { session });
      }
      return count;
    });
  }
}

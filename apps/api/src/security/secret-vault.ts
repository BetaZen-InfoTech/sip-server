import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { Db, Queryable } from '../database/db';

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

/** Derives a purpose-specific subkey (e.g. OTP HMAC key) from the current master key. */
export function deriveKey(keyring: MasterKeyring, purpose: string): Buffer {
  const master = keyring.keys.get(keyring.current)!;
  return Buffer.from(hkdfSync('sha256', master, 'betazen-sip-controller', purpose, 32));
}

interface StoredValue {
  key_version: number;
  nonce: string;
  ciphertext: string;
  auth_tag: string;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9_.:-]{1,127}$/;

export class SecretVault {
  constructor(
    private readonly db: Db,
    private readonly keyring: MasterKeyring,
  ) {}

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
  async put(name: string, purpose: string, plaintext: string, tx?: Queryable): Promise<{ id: string; version: number }> {
    if (!NAME_PATTERN.test(name)) throw new SecretVaultError(`invalid secret name ${name}`);
    const run = async (q: Queryable) => {
      const existing = await q.query<{ id: string; current_version: number }>(
        'SELECT id, current_version FROM secrets_metadata WHERE name = $1 FOR UPDATE',
        [name],
      );
      let id: string;
      let version: number;
      if (existing.rows[0]) {
        id = existing.rows[0].id;
        version = existing.rows[0].current_version + 1;
        await q.query('UPDATE secrets_metadata SET current_version = $2, rotated_at = now() WHERE id = $1', [id, version]);
      } else {
        const created = await q.query<{ id: string }>(
          'INSERT INTO secrets_metadata (name, purpose) VALUES ($1, $2) RETURNING id',
          [name, purpose],
        );
        id = created.rows[0]!.id;
        version = 1;
      }
      const v = this.encrypt(id, version, plaintext);
      await q.query(
        'INSERT INTO secret_values (secret_id, version, key_version, nonce, ciphertext, auth_tag) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, version, v.key_version, v.nonce, v.ciphertext, v.auth_tag],
      );
      return { id, version };
    };
    return tx ? run(tx) : this.db.transaction(run);
  }

  /** Current plaintext by id, or null when the secret does not exist. */
  async getById(id: string, q: Queryable = this.db): Promise<string | null> {
    const r = await q.query<StoredValue & { version: number }>(
      `SELECT v.version, v.key_version, v.nonce, v.ciphertext, v.auth_tag
         FROM secrets_metadata m JOIN secret_values v ON v.secret_id = m.id AND v.version = m.current_version
        WHERE m.id = $1`,
      [id],
    );
    const row = r.rows[0];
    if (!row) return null;
    await q.query('UPDATE secrets_metadata SET last_accessed_at = now() WHERE id = $1', [id]);
    return this.decrypt(id, row.version, row);
  }

  async getByName(name: string, q: Queryable = this.db): Promise<string | null> {
    const r = await q.query<{ id: string }>('SELECT id FROM secrets_metadata WHERE name = $1', [name]);
    return r.rows[0] ? this.getById(r.rows[0].id, q) : null;
  }

  async delete(name: string, q: Queryable = this.db): Promise<void> {
    await q.query('DELETE FROM secrets_metadata WHERE name = $1', [name]);
  }

  /**
   * Re-encrypts every stored value that is not under the current master key version.
   * Run after adding a new key to the keyring and making it current.
   */
  async reencryptToCurrentKey(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const r = await tx.query<StoredValue & { secret_id: string; version: number }>(
        'SELECT secret_id, version, key_version, nonce, ciphertext, auth_tag FROM secret_values WHERE key_version <> $1 FOR UPDATE',
        [this.keyring.current],
      );
      for (const row of r.rows) {
        const plain = this.decrypt(row.secret_id, row.version, row);
        const v = this.encrypt(row.secret_id, row.version, plain);
        await tx.query(
          'UPDATE secret_values SET key_version = $3, nonce = $4, ciphertext = $5, auth_tag = $6 WHERE secret_id = $1 AND version = $2',
          [row.secret_id, row.version, v.key_version, v.nonce, v.ciphertext, v.auth_tag],
        );
      }
      return r.rows.length;
    });
  }
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from '../security/audit-log';
import { deriveKey, type MasterKeyring } from '../security/secret-vault';
import type { BackupMeta } from './model';

/**
 * Phase 13 (ADR-64): backup sidecars carry an HMAC so an archive imported from off-site storage (or a sidecar
 * edited on disk) can be recognised as made by this server's keyring. The key is derived from the OLDEST master
 * key, so it survives key rotation, and it is useless without the master key (which is in the backup itself:
 * disaster recovery on a new server therefore imports as "unverified" until the owner accepts it explicitly).
 */

export interface BackupMac {
  v: 1;
  alg: 'HS256';
  value: string;
}

export const BACKUP_MAC_PURPOSE = 'backup-sidecar-mac';

export function backupMacKey(keyring: MasterKeyring): Buffer {
  return deriveKey(keyring, BACKUP_MAC_PURPOSE);
}

/** The exact bytes that are authenticated: stable field order (sorted by canonicalJson), no whitespace. */
export function backupMacInput(meta: BackupMeta): string {
  return (
    'bzmac1\n' +
    canonicalJson({
      v: meta.v,
      id: meta.id,
      kind: meta.kind,
      createdAt: meta.createdAt,
      finishedAt: meta.finishedAt,
      bytes: meta.bytes,
      sha256: meta.sha256,
      nodeId: meta.nodeId ?? null,
      release: meta.release ?? null,
      migrations: meta.migrations ?? [],
      includeRecordings: meta.includeRecordings ?? null,
      components: (meta.components ?? []).map((c) => ({ name: c.name, files: c.files ?? null, ...(typeof c.encrypted === 'number' ? { encrypted: c.encrypted } : {}) })),
    })
  );
}

export function backupMac(key: Buffer, meta: BackupMeta): BackupMac {
  return { v: 1, alg: 'HS256', value: createHmac('sha256', key).update(backupMacInput(meta)).digest('base64url') };
}

/** True only for a well-formed `mac` object whose value matches. Never throws. */
export function verifyBackupMac(key: Buffer, meta: BackupMeta & { mac?: unknown }): boolean {
  try {
    const m = meta.mac as Partial<BackupMac> | null | undefined;
    if (!m || typeof m !== 'object' || m.v !== 1 || m.alg !== 'HS256' || typeof m.value !== 'string' || m.value.length > 100) return false;
    const want = Buffer.from(backupMac(key, meta).value);
    const got = Buffer.from(m.value);
    return want.length === got.length && timingSafeEqual(want, got);
  } catch {
    return false;
  }
}

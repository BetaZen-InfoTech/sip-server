import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AUDIT_HEAD_ID, GENESIS_HASH, chainHash, type AuditDoc } from '../security/audit-log';
import type { SecretDoc } from '../security/secret-vault';
import type { OwnerDoc, RecoveryCodeDoc } from '../auth/owner-auth.service';
import type { Store } from './mongo';

/**
 * One-time import of a v0.2 (PostgreSQL) installation into MongoDB (ADR-16).
 *
 * The installer exports each table with `psql ... SELECT json_agg(t) FROM <table> t` into a
 * private directory; this reads those files and writes the equivalent documents in a single
 * transaction. What is carried over: settings, the owner (password hash, TOTP secret reference,
 * replay step), encrypted secrets (same ids, so AES-GCM AAD still matches and the same master key
 * decrypts them), recovery codes, and the complete audit log with its original hashes.
 * Not carried over (short-lived): sessions, sign-in challenges, OTPs, console tokens, throttle
 * counters. The owner signs in again after the upgrade.
 *
 * The source audit chain is verified before anything is written; a broken chain aborts the import.
 */

export const LEGACY_IMPORT_SETTING = 'system.legacy_pg_import';

type Row = Record<string, unknown>;

async function readRows(dir: string, table: string): Promise<Row[]> {
  let text: string;
  try {
    text = (await readFile(join(dir, `${table}.json`), 'utf8')).trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  if (!text || text === 'null') return [];
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) throw new Error(`${table}.json: expected a JSON array`);
  return parsed as Row[];
}

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const date = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(String(v)));
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export interface ImportSummary {
  skipped?: 'already_imported';
  settings: number;
  owner: boolean;
  secrets: number;
  recoveryCodes: number;
  auditEntries: number;
}

export async function importLegacyPostgres(store: Store, dir: string, now: () => Date = () => new Date()): Promise<ImportSummary> {
  const settingsCol = store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings');
  if (await settingsCol.findOne({ _id: LEGACY_IMPORT_SETTING })) {
    return { skipped: 'already_imported', settings: 0, owner: false, secrets: 0, recoveryCodes: 0, auditEntries: 0 };
  }

  const [settings, owners, secretMeta, secretValues, recovery, audit] = await Promise.all([
    readRows(dir, 'server_settings'),
    readRows(dir, 'owner_account'),
    readRows(dir, 'secrets_metadata'),
    readRows(dir, 'secret_values'),
    readRows(dir, 'recovery_codes'),
    readRows(dir, 'audit_logs'),
  ]);
  if (owners.length > 1) throw new Error('source has more than one owner account');

  // ---- verify the source audit chain before writing anything
  const ordered = [...audit].sort((a, b) => Number(a.id) - Number(b.id));
  const auditDocs: (AuditDoc & { legacy_pg_id: number })[] = [];
  let prev = GENESIS_HASH;
  ordered.forEach((r, i) => {
    const row = {
      occurredAt: date(r.occurred_at)!,
      actorType: String(r.actor_type),
      actorId: str(r.actor_id),
      action: String(r.action),
      targetType: str(r.target_type),
      targetId: str(r.target_id),
      result: String(r.result),
      ip: str(r.ip),
      requestId: str(r.request_id),
      details: (r.details ?? {}) as Record<string, unknown>,
    };
    const expected = chainHash(prev, row);
    if (r.prev_hash !== prev || r.hash !== expected) {
      throw new Error(`source audit chain is broken at entry ${String(r.id)}; nothing was imported`);
    }
    prev = expected;
    auditDocs.push({
      // Positions are renumbered 1..N (PostgreSQL sequences may have gaps); the id is not hashed.
      _id: i + 1,
      legacy_pg_id: Number(r.id),
      occurred_at: row.occurredAt,
      actor_type: row.actorType,
      actor_id: row.actorId,
      action: row.action,
      target_type: row.targetType,
      target_id: row.targetId,
      result: row.result,
      ip: row.ip,
      request_id: row.requestId,
      details: row.details,
      prev_hash: String(r.prev_hash),
      hash: expected,
    });
  });

  // ---- secrets: metadata + versions → one document each
  const secrets: SecretDoc[] = secretMeta.map((m) => ({
    _id: String(m.id),
    name: String(m.name),
    purpose: String(m.purpose),
    current_version: Number(m.current_version),
    versions: secretValues
      .filter((v) => String(v.secret_id) === String(m.id))
      .map((v) => ({
        version: Number(v.version),
        key_version: Number(v.key_version),
        nonce: String(v.nonce),
        ciphertext: String(v.ciphertext),
        auth_tag: String(v.auth_tag),
        created_at: date(v.created_at) ?? now(),
      }))
      .sort((a, b) => a.version - b.version),
    created_at: date(m.created_at) ?? now(),
    rotated_at: date(m.rotated_at),
    last_accessed_at: date(m.last_accessed_at),
  }));

  const o = owners[0];
  const owner: OwnerDoc | null = o
    ? {
        _id: String(o.id),
        singleton: true,
        email: String(o.email),
        password_hash: String(o.password_hash),
        password_changed_at: date(o.password_changed_at) ?? now(),
        totp_secret_id: str(o.totp_secret_id),
        totp_enrolled_at: date(o.totp_enrolled_at),
        totp_last_used_step: num(o.totp_last_used_step),
        status: o.status === 'locked' ? 'locked' : 'active',
        created_at: date(o.created_at) ?? now(),
        updated_at: date(o.updated_at) ?? now(),
      }
    : null;
  if (owner?.totp_secret_id && !secrets.some((s) => s._id === owner.totp_secret_id)) {
    throw new Error('owner TOTP secret is missing from the export; nothing was imported');
  }

  const codes: RecoveryCodeDoc[] = recovery
    .filter((r) => owner && String(r.owner_id) === owner._id)
    .map((r) => ({
      _id: String(r.id),
      owner_id: String(r.owner_id),
      code_hash: String(r.code_hash),
      used_at: date(r.used_at),
      created_at: date(r.created_at) ?? now(),
    }));

  await store.transaction(async (tx) => {
    if (await store.col('owner_account').findOne({}, { session: tx })) throw new Error('target database already has an owner; refusing to import');
    if (await store.col('audit_logs').findOne({}, { session: tx })) throw new Error('target audit log is not empty; refusing to import');
    for (const s of settings) {
      await settingsCol.updateOne(
        { _id: String(s.key) },
        { $set: { value: s.value, updated_at: date(s.updated_at) ?? now(), updated_by: String(s.updated_by ?? 'system') } },
        { upsert: true, session: tx },
      );
    }
    if (secrets.length) await store.col<SecretDoc>('secrets').insertMany(secrets, { session: tx });
    if (owner) await store.col<OwnerDoc>('owner_account').insertOne(owner, { session: tx });
    if (codes.length) await store.col<RecoveryCodeDoc>('recovery_codes').insertMany(codes, { session: tx });
    if (auditDocs.length) {
      await store.col<AuditDoc>('audit_logs').insertMany(auditDocs, { session: tx });
      await store
        .col<{ _id: string; seq: number; hash: string }>('counters')
        .updateOne({ _id: AUDIT_HEAD_ID }, { $set: { seq: auditDocs.length, hash: prev } }, { upsert: true, session: tx });
    }
    await settingsCol.insertOne(
      {
        _id: LEGACY_IMPORT_SETTING,
        value: { at: now().toISOString(), owner: !!owner, secrets: secrets.length, recoveryCodes: codes.length, auditEntries: auditDocs.length },
        updated_at: now(),
        updated_by: 'installer',
      },
      { session: tx },
    );
  });

  return { settings: settings.length, owner: !!owner, secrets: secrets.length, recoveryCodes: codes.length, auditEntries: auditDocs.length };
}

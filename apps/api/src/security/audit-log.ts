import { createHash } from 'node:crypto';
import type { Db, Queryable } from '../database/db';

/** Append-only, hash-chained audit log (SEC-12). */

export type ActorType = 'owner' | 'system' | 'agent' | 'application' | 'anonymous';
export type AuditResult = 'success' | 'failure' | 'denied';

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  result: AuditResult;
  ip?: string | null;
  requestId?: string | null;
  details?: Record<string, unknown>;
}

export const GENESIS_HASH = 'GENESIS';
const AUDIT_LOCK_KEY = 7_340_002;

const SENSITIVE_KEY = /pass(word|phrase)?|secret|token|otp|private[_-]?key|authorization|cookie|api[_-]?key|credential|signature/i;
/** Short generic names that are only sensitive as whole keys (so `statusCode` stays visible). */
const SENSITIVE_EXACT = new Set(['code', 'key', 'pin', 'totp']);
const isSensitiveKey = (k: string) => SENSITIVE_KEY.test(k) || SENSITIVE_EXACT.has(k.toLowerCase());
const MAX_DEPTH = 6;
const MAX_STRING = 2000;

/** Deep copy with sensitive fields replaced and oversized values truncated. Never log secrets. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSensitiveKey(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: object keys sorted, so the hash survives jsonb key reordering. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

interface HashInput {
  occurredAt: Date;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: string;
  ip: string | null;
  requestId: string | null;
  details: unknown;
}

export function chainHash(prevHash: string, row: HashInput): string {
  const body = canonicalJson({ ...row, occurredAt: row.occurredAt.toISOString() });
  return createHash('sha256').update(`${prevHash}\n${body}`, 'utf8').digest('hex');
}

export class AuditLog {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Appends one entry. Pass the caller's transaction so the audit row commits atomically with
   * the action it describes; appends are serialized so the chain cannot fork.
   */
  async append(entry: AuditEntry, tx?: Queryable): Promise<{ id: number; hash: string }> {
    const run = async (q: Queryable) => {
      await q.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_LOCK_KEY]);
      const last = await q.query<{ hash: string }>('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
      const prevHash = last.rows[0]?.hash ?? GENESIS_HASH;
      // Millisecond precision so the value round-trips exactly through timestamptz.
      const occurredAt = new Date(Math.floor(this.now().getTime()));
      const row: HashInput = {
        occurredAt,
        actorType: entry.actorType,
        actorId: entry.actorId ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        result: entry.result,
        ip: entry.ip ?? null,
        requestId: entry.requestId ?? null,
        details: redact(entry.details ?? {}),
      };
      const hash = chainHash(prevHash, row);
      const r = await q.query<{ id: string }>(
        `INSERT INTO audit_logs (occurred_at, actor_type, actor_id, action, target_type, target_id, result, ip, request_id, details, prev_hash, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [
          row.occurredAt,
          row.actorType,
          row.actorId,
          row.action,
          row.targetType,
          row.targetId,
          row.result,
          row.ip,
          row.requestId,
          JSON.stringify(row.details),
          prevHash,
          hash,
        ],
      );
      return { id: Number(r.rows[0]!.id), hash };
    };
    return tx ? run(tx) : this.db.transaction(run);
  }

  /** Recomputes the whole chain. Detects edited, deleted or reordered rows. */
  async verifyChain(): Promise<{ ok: boolean; checked: number; brokenAtId?: number }> {
    const r = await this.db.query<{
      id: string;
      occurred_at: Date;
      actor_type: string;
      actor_id: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      result: string;
      ip: string | null;
      request_id: string | null;
      details: unknown;
      prev_hash: string;
      hash: string;
    }>('SELECT * FROM audit_logs ORDER BY id');
    let prev = GENESIS_HASH;
    for (const row of r.rows) {
      const expected = chainHash(prev, {
        occurredAt: new Date(row.occurred_at),
        actorType: row.actor_type,
        actorId: row.actor_id,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        result: row.result,
        ip: row.ip,
        requestId: row.request_id,
        details: row.details,
      });
      if (row.prev_hash !== prev || row.hash !== expected) {
        return { ok: false, checked: r.rows.length, brokenAtId: Number(row.id) };
      }
      prev = row.hash;
    }
    return { ok: true, checked: r.rows.length };
  }
}

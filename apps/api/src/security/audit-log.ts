import { createHash } from 'node:crypto';
import type { Store, Tx } from '../database/mongo';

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
export const AUDIT_HEAD_ID = 'audit_chain_head';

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

/** Stored audit document (snake_case, `_id` = position in the chain). */
export interface AuditDoc {
  _id: number;
  occurred_at: Date;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  result: string;
  ip: string | null;
  request_id: string | null;
  details: Record<string, unknown>;
  prev_hash: string;
  hash: string;
}

interface ChainHead {
  _id: string;
  seq: number;
  hash: string;
}

export class AuditLog {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Appends one entry. Pass the caller's transaction so the entry commits atomically with the
   * action it describes. Every append updates the chain-head document inside the transaction, so
   * concurrent appends conflict and are retried instead of forking the chain.
   */
  async append(entry: AuditEntry, tx?: Tx): Promise<{ id: number; hash: string }> {
    const run = async (session: Tx) => {
      const heads = this.store.col<ChainHead>('counters');
      // The write takes the document lock first; read the previous head from its pre-image.
      const before = await heads.findOneAndUpdate(
        { _id: AUDIT_HEAD_ID },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'before', session },
      );
      const prevHash = before?.hash ?? GENESIS_HASH;
      const seq = (before?.seq ?? 0) + 1;
      // Millisecond precision so the value round-trips exactly through BSON dates.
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
      await this.store.col<AuditDoc>('audit_logs').insertOne(
        {
          _id: seq,
          occurred_at: row.occurredAt,
          actor_type: row.actorType,
          actor_id: row.actorId,
          action: row.action,
          target_type: row.targetType,
          target_id: row.targetId,
          result: row.result,
          ip: row.ip,
          request_id: row.requestId,
          details: row.details as Record<string, unknown>,
          prev_hash: prevHash,
          hash,
        },
        { session },
      );
      await heads.updateOne({ _id: AUDIT_HEAD_ID }, { $set: { hash } }, { session });
      return { id: seq, hash };
    };
    return tx ? run(tx) : this.store.transaction(run);
  }

  /**
   * Recomputes the whole chain. Detects edited, deleted, inserted or reordered entries, and a
   * truncated tail (the chain head remembers the last position and hash).
   */
  async verifyChain(): Promise<{ ok: boolean; checked: number; brokenAtId?: number }> {
    let prev = GENESIS_HASH;
    let expectedId = 1;
    let checked = 0;
    const cursor = this.store.col<AuditDoc>('audit_logs').find({}, { sort: { _id: 1 } });
    for await (const row of cursor) {
      checked++;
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
      if (row._id !== expectedId || row.prev_hash !== prev || row.hash !== expected) {
        await cursor.close();
        return { ok: false, checked, brokenAtId: Number(row._id) };
      }
      prev = row.hash;
      expectedId++;
    }
    const head = await this.store.col<ChainHead>('counters').findOne({ _id: AUDIT_HEAD_ID });
    if ((head?.seq ?? 0) !== checked || (head?.hash ?? GENESIS_HASH) !== prev) {
      // Entries were removed from the end (or the head was tampered with).
      return { ok: false, checked, brokenAtId: checked + 1 };
    }
    return { ok: true, checked };
  }
}

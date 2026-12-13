import { randomUUID } from 'node:crypto';
import { AgentUnavailableError, type AgentClient } from '../agent/agent-client';
import { OP_SCHEMAS, PAYLOAD_SCHEMAS, type OpName } from '../agent/ops';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { createLineRedactor, redactText } from './redact';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobLine {
  t: Date;
  s: 'stdout' | 'stderr' | 'info';
  l: string;
}

export interface JobDoc {
  _id: string;
  op: OpName;
  params: Record<string, unknown>;
  status: JobStatus;
  requested_by: string;
  created_at: Date;
  started_at?: Date | null;
  finished_at?: Date | null;
  exit_code?: number | null;
  error?: string | null;
  output: JobLine[];
  /** Lines ever written (output keeps only the last MAX_LINES); absent on jobs recorded before 0.8.0. */
  output_total?: number;
  /** Id of the `idempotency_keys` row of the admin request that started this job (API-03); absent without an Idempotency-Key. */
  idempotency_ref?: string;
  /** Present (true) only while the job is unfinished. */
  active_lock?: true;
}

export class JobError extends Error {
  constructor(
    readonly code: 'busy' | 'invalid_params',
    message: string,
  ) {
    super(message);
  }
}

export interface RequestMeta {
  ip?: string | null;
  requestId?: string | null;
  /** Set by metaOf() for a request with an Idempotency-Key; stored on the job so a retry can find it. */
  idempotencyRef?: string | null;
}

type SuccessHook = (job: JobDoc) => Promise<void>;
type FailureHook = (job: JobDoc, error: string | null) => Promise<void>;

const MAX_LINES = 2000;

export interface JobPageQuery {
  op?: string;
  status?: JobStatus;
  from?: Date;
  to?: Date;
  cursor?: string;
  limit: number;
}

export function encodeCursor(t: Date, id: string): string {
  return Buffer.from(`${t.getTime()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): { t: Date; id: string } {
  const [ms, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const n = Number(ms);
  if (!ms || !id || !Number.isInteger(n) || n < 0) throw new JobError('invalid_params', 'invalid cursor');
  return { t: new Date(n), id };
}

/**
 * Privileged jobs: requested by the owner, executed by the agent, recorded with their full output.
 * One job at a time (also enforced by the agent).
 */
export class JobService {
  private readonly hooks = new Map<OpName, SuccessHook>();
  private readonly failureHooks = new Map<OpName, FailureHook>();

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly agent: AgentClient,
    private readonly now: () => Date,
  ) {}

  private col() {
    return this.store.col<JobDoc>('privileged_jobs');
  }

  /** Runs after a job of this op succeeds (e.g. record the active domains). */
  onSuccess(op: OpName, hook: SuccessHook) {
    this.hooks.set(op, hook);
  }

  /** Runs after a job of this op failed (also when it ran but recording its result failed). Errors are swallowed. */
  onFailure(op: OpName, hook: FailureHook) {
    this.failureHooks.set(op, hook);
  }

  /** Jobs left running by a previous API process can never report back. */
  async recoverInterrupted(): Promise<number> {
    const stuck = await this.col().find({ status: { $in: ['queued', 'running'] } }, { projection: { output: 0 } }).toArray();
    const r = await this.col().updateMany(
      { status: { $in: ['queued', 'running'] } },
      {
        $set: { status: 'failed', finished_at: this.now(), error: 'interrupted: the API restarted while the job was running; check the server and run it again' },
        $unset: { active_lock: '' },
      },
    );
    // Whatever depended on these jobs (e.g. a configuration version stuck in "applying") must hear of the failure.
    const error = 'interrupted: the API restarted while the job was running; check the server and run it again';
    for (const job of stuck) await this.failureHooks.get(job.op)?.(job, error).catch(() => undefined);
    return r.modifiedCount;
  }

  /** Validates, records and starts a job; returns immediately (poll get()). */
  /**
   * `payload` is data the operation needs but that must not be recorded (generated configuration
   * files): it is validated, sent to the agent and dropped; the job document and audit log never see it.
   */
  async start<N extends OpName>(op: N, params: unknown, actorId: string, meta: RequestMeta = {}, payload?: unknown): Promise<JobDoc> {
    const parsed = OP_SCHEMAS[op].safeParse(params);
    if (!parsed.success) throw new JobError('invalid_params', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const payloadSchema = PAYLOAD_SCHEMAS[op];
    if (payloadSchema) {
      if (!payloadSchema.safeParse(payload).success) throw new JobError('invalid_params', 'invalid job payload');
    } else if (payload !== undefined) {
      throw new JobError('invalid_params', `${op} takes no payload`);
    }
    const job: JobDoc = {
      _id: randomUUID(),
      op,
      params: parsed.data as Record<string, unknown>,
      status: 'queued',
      requested_by: actorId,
      created_at: this.now(),
      output: [],
      ...(meta.idempotencyRef ? { idempotency_ref: meta.idempotencyRef } : {}),
      active_lock: true,
    };
    try {
      // The partial unique index on active_lock admits one unfinished job at a time.
      await this.col().insertOne(job);
    } catch (err) {
      if (isDuplicateKey(err)) throw new JobError('busy', 'another privileged job is still running');
      throw err;
    }
    try {
      await this.audit.append({
        actorType: 'owner',
        actorId,
        action: 'job.requested',
        result: 'success',
        ip: meta.ip,
        requestId: meta.requestId,
        targetType: 'privileged_job',
        targetId: job._id,
        details: { op, params: job.params },
      });
    } catch (err) {
      // Nothing will run this job, so it must not keep holding the global lock.
      await this.col()
        .updateOne({ _id: job._id }, { $set: { status: 'failed', finished_at: this.now(), error: 'could not record the request in the audit log' }, $unset: { active_lock: '' } })
        .catch(() => undefined);
      throw err;
    }
    void this.execute(job, actorId, payload);
    return job;
  }

  /** The background part. Never throws: every outcome is written to the job and the audit log. */
  private async execute(job: JobDoc, actorId: string, payload?: unknown): Promise<void> {
    let writes: Promise<unknown> = Promise.resolve();
    // Secrets that a tool echoed never reach the database (UI-14); PEM blocks are tracked across lines.
    const redact = createLineRedactor();
    const append = (s: JobLine['s'], l: string) => {
      const line: JobLine = { t: this.now(), s, l: redact(l) };
      writes = writes
        .then(() => this.col().updateOne({ _id: job._id }, { $push: { output: { $each: [line], $slice: -MAX_LINES } }, $inc: { output_total: 1 } }))
        .catch(() => undefined);
    };
    let ok = false;
    let exitCode: number | null = null;
    let error: string | null = null;
    try {
      await this.col().updateOne({ _id: job._id }, { $set: { status: 'running', started_at: this.now() } });
      const final = await this.agent.run(job._id, job.op, job.params, (e) => {
        if (e.type === 'output') append(e.stream, e.line);
        else if (e.type === 'step') append('info', `--- step ${e.index + 1}: ${e.name}`);
        else if (e.type === 'rejected') append('info', `rejected by the agent: ${e.error}`);
      }, payload);
      if (final.type === 'rejected') error = final.error;
      else {
        ok = final.ok;
        exitCode = final.exitCode;
        error = final.error ?? null;
      }
      if (error) error = redactText(error);
    } catch (err) {
      error = err instanceof AgentUnavailableError ? `${err.message}. Is betazen-agent running? (systemctl status betazen-agent)` : 'internal error while running the job';
    }
    await writes;
    if (ok) {
      const hook = this.hooks.get(job.op);
      if (hook) {
        try {
          await hook(job);
        } catch (err) {
          ok = false;
          error = redactText(`job succeeded but recording its result failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (!ok) {
      const hook = this.failureHooks.get(job.op);
      if (hook) await hook(job, error).catch(() => undefined);
    }
    const finishedAt = this.now();
    // Audit first: whoever sees the job as finished can rely on its audit entry being there.
    await this.audit
      .append({
        actorType: 'agent',
        actorId: 'betazen-agent',
        action: 'job.finished',
        result: ok ? 'success' : 'failure',
        targetType: 'privileged_job',
        targetId: job._id,
        details: { op: job.op, requestedBy: actorId, exitCode, error },
      })
      .catch(() => undefined);
    // The lock must not outlive the job: retry the final write a few times before giving up.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await this.col().updateOne(
          { _id: job._id },
          { $set: { status: ok ? 'succeeded' : 'failed', finished_at: finishedAt, exit_code: exitCode, error }, $unset: { active_lock: '' } },
        );
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
      }
    }
  }

  /**
   * Filtered, cursor-paged list (newest first). The cursor is the opaque `created_at|_id` of the last
   * row of the previous page; rows are ordered by (created_at, _id) so the order is total.
   */
  async page(q: JobPageQuery): Promise<{ jobs: Omit<JobDoc, 'output'>[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = {};
    if (q.op) filter.op = q.op.endsWith('.') ? { $regex: `^${q.op.replace(/\./g, '\\.')}` } : q.op;
    if (q.status) filter.status = q.status;
    const created: Record<string, Date> = {};
    if (q.from) created.$gte = q.from;
    if (q.to) created.$lte = q.to;
    const and: Record<string, unknown>[] = [];
    if (Object.keys(created).length) and.push({ created_at: created });
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      and.push({ $or: [{ created_at: { $lt: c.t } }, { created_at: c.t, _id: { $lt: c.id } }] });
    }
    if (and.length) filter.$and = and;
    const rows = await this.col()
      .find(filter as never, { sort: { created_at: -1, _id: -1 }, limit: q.limit + 1, projection: { output: 0 } })
      .toArray();
    const more = rows.length > q.limit;
    const jobs = more ? rows.slice(0, q.limit) : rows;
    const last = jobs[jobs.length - 1];
    return { jobs, nextCursor: more && last ? encodeCursor(last.created_at, last._id) : null };
  }

  /** Output lines with absolute sequence numbers greater than `after` (for the event stream). */
  async linesAfter(id: string, after: number): Promise<{ status: JobStatus; lines: { seq: number; line: JobLine }[]; error: string | null; exitCode: number | null } | null> {
    // Cheap poll first: the (up to 2 MB) output array is read only when it has new lines or the job has ended.
    const light = await this.col().findOne({ _id: id }, { projection: { status: 1, output_total: 1, error: 1, exit_code: 1 } });
    if (!light) return null;
    const running = light.status !== 'succeeded' && light.status !== 'failed';
    if (running && light.output_total !== undefined && light.output_total <= after) {
      return { status: light.status, lines: [], error: light.error ?? null, exitCode: light.exit_code ?? null };
    }
    const j = await this.col().findOne({ _id: id }, { projection: { status: 1, output: 1, output_total: 1, error: 1, exit_code: 1 } });
    if (!j) return null;
    const total = j.output_total ?? j.output.length;
    const first = total - j.output.length;
    const lines: { seq: number; line: JobLine }[] = [];
    j.output.forEach((line, i) => {
      if (first + i >= after) lines.push({ seq: first + i, line });
    });
    return { status: j.status, lines, error: j.error ?? null, exitCode: j.exit_code ?? null };
  }

  async list(limit = 30) {
    return this.col()
      .find({}, { sort: { created_at: -1 }, limit, projection: { output: 0 } })
      .toArray();
  }

  async get(id: string) {
    return this.col().findOne({ _id: id });
  }

  /**
   * The first job started by the admin request with this idempotency row (API-03), or null. A job that failed before it was handed
   * to the agent (its request could not be audited) never ran and does not count. `since` bounds the scan (created_at is indexed).
   */
  async startedFor(idempotencyRef: string, since: Date) {
    return this.col().findOne(
      { created_at: { $gte: since }, idempotency_ref: idempotencyRef, $or: [{ status: { $ne: 'failed' } }, { started_at: { $type: 'date' } }] },
      { sort: { created_at: 1 }, projection: { output: 0 } },
    );
  }

  /** Last successful job of an op (for status displays). */
  async lastSucceeded(op: OpName) {
    return this.col().findOne({ op, status: 'succeeded' }, { sort: { created_at: -1 }, projection: { output: 0 } });
  }

  /** Waits for a job to finish (tests and the CLI). */
  async waitFor(id: string, timeoutMs = 30_000): Promise<JobDoc> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const j = await this.get(id);
      if (j && (j.status === 'succeeded' || j.status === 'failed')) return j;
      if (Date.now() > end) throw new Error(`job ${id} did not finish in time`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

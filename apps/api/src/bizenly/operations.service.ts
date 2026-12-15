import { randomUUID } from 'node:crypto';
import { afterCursor, decodeCursor, toPage, type Page } from '../apps/paging';
import type { Store, Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzOperationView } from '../public-api/bizenly-int-contract';
import { tenantFilter } from './access';
import { canTransition, OPERATION_TRANSITIONS, TERMINAL_OPERATION_STATES, type ListOperationsQuery, type OperationState, type OperationStepState, type ResourceOperationDoc } from './model';
import type { Actor, BzScope, CreateOperationInput, OperationsPort } from './ports';

/**
 * D14: asynchronous operations (`resource_operations`). An operation is `succeeded` only when the work is really done: the
 * worker that does the work calls `succeed`/`fail`; nothing here guesses. Terminal states never change again.
 * Reads are app-scoped (another application's operation does not exist for the caller).
 */

const MAX_STEPS = 50;
const DETAIL_MAX = 300;

export interface OperationsDeps {
  store: Store;
  now: () => Date;
}

export class OperationsService implements OperationsPort {
  constructor(private readonly d: OperationsDeps) {}

  private col() {
    return this.d.store.col<ResourceOperationDoc>('resource_operations');
  }

  async create(input: CreateOperationInput, actor: Actor, tx?: Tx): Promise<ResourceOperationDoc> {
    const now = this.d.now();
    const doc: ResourceOperationDoc = {
      _id: randomUUID(),
      app_id: input.appId,
      kind: input.kind,
      state: 'pending',
      resource: { type: input.resource.type, id: input.resource.id },
      tenant_id: input.tenantId,
      workstation_id: input.workstationId,
      steps: (input.steps ?? []).slice(0, MAX_STEPS).map((name) => ({ name, state: 'pending' as const, at: now, detail: null })),
      result: null,
      error: null,
      created_at: now,
      updated_at: now,
      created_by: { type: actor.type, id: actor.id },
    };
    await this.col().insertOne(doc, tx ? { session: tx } : {});
    return doc;
  }

  private async load(id: string, tx?: Tx): Promise<ResourceOperationDoc> {
    const doc = await this.col().findOne({ _id: id }, tx ? { session: tx } : {});
    if (!doc) throw new ApiError(404, 'operation_not_found', 'operation not found');
    return doc;
  }

  /** Conditional state move (compare-and-set on the state read), so two workers cannot both finish an operation. */
  private async move(id: string, to: OperationState, extra: Partial<ResourceOperationDoc>, tx?: Tx): Promise<ResourceOperationDoc> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const cur = await this.load(id, tx);
      if (cur.state === to && TERMINAL_OPERATION_STATES.includes(to)) return cur; // idempotent finish
      if (!canTransition(OPERATION_TRANSITIONS, cur.state, to)) {
        throw new ApiError(409, 'conflict', `operation is ${cur.state} and cannot become ${to}`);
      }
      const after = await this.col().findOneAndUpdate(
        { _id: id, state: cur.state },
        { $set: { ...extra, state: to, updated_at: this.d.now() } },
        { returnDocument: 'after', ...(tx ? { session: tx } : {}) },
      );
      if (after) return after;
    }
    throw new ApiError(409, 'conflict', 'operation changed concurrently, retry');
  }

  /** Atomic per step: `$set` of the matching array element, else `$push` (no read-modify-write of the whole array). */
  async step(id: string, name: string, state: OperationStepState, detail: string | null = null, tx?: Tx): Promise<ResourceOperationDoc> {
    const now = this.d.now();
    const entry = { name: String(name).slice(0, 64), state, at: now, detail: detail === null ? null : String(detail).slice(0, DETAIL_MAX) };
    const opts = tx ? { session: tx } : {};
    const open = { $nin: [...TERMINAL_OPERATION_STATES] };
    for (let attempt = 0; attempt < 3; attempt++) {
      const set = await this.col().updateOne({ _id: id, state: open, 'steps.name': entry.name }, { $set: { 'steps.$': entry, updated_at: now } }, opts);
      if (set.matchedCount === 1) break;
      const push = await this.col().updateOne(
        { _id: id, state: open, 'steps.name': { $ne: entry.name }, [`steps.${MAX_STEPS - 1}`]: { $exists: false } },
        { $push: { steps: entry }, $set: { updated_at: now } },
        opts,
      );
      if (push.matchedCount === 1) break;
      const cur = await this.load(id, tx);
      if (TERMINAL_OPERATION_STATES.includes(cur.state)) throw new ApiError(409, 'conflict', `operation is ${cur.state}`);
      if (!cur.steps.some((s) => s.name === entry.name) && cur.steps.length >= MAX_STEPS) break; // step list full: keep the state change only
    }
    await this.col().updateOne({ _id: id, state: 'pending' }, { $set: { state: 'running', updated_at: now } }, opts);
    return this.load(id, tx);
  }

  setState(id: string, state: 'running' | 'waiting', tx?: Tx): Promise<ResourceOperationDoc> {
    return this.move(id, state, {}, tx);
  }

  succeed(id: string, result: Record<string, unknown> | null, tx?: Tx): Promise<ResourceOperationDoc> {
    return this.move(id, 'succeeded', { result, error: null }, tx);
  }

  fail(id: string, error: { code: string; message: string }, tx?: Tx): Promise<ResourceOperationDoc> {
    return this.move(id, 'failed', { error: { code: String(error.code).slice(0, 64), message: String(error.message).slice(0, DETAIL_MAX) } }, tx);
  }

  cancel(id: string, tx?: Tx): Promise<ResourceOperationDoc> {
    return this.move(id, 'cancelled', {}, tx);
  }

  async get(appId: string, id: string): Promise<ResourceOperationDoc | null> {
    if (typeof id !== 'string' || id.length > 64) return null;
    return this.col().findOne({ _id: id, app_id: appId });
  }

  async list(scope: BzScope, query: ListOperationsQuery): Promise<Page<BzOperationView>> {
    const limit = query.limit;
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) throw new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
    const filter: Record<string, unknown> = {
      app_id: scope.appId,
      ...tenantFilter(scope),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(query.workstationId ? { workstation_id: query.workstationId } : {}),
      ...afterCursor('created_at', cursor, -1),
    };
    const rows = await this.col()
      .find(filter)
      .sort({ created_at: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();
    return toPage(rows, limit, (d) => d.created_at, (d) => this.view(d));
  }

  view(doc: ResourceOperationDoc): BzOperationView {
    return {
      id: doc._id,
      kind: doc.kind,
      state: doc.state,
      resource: { type: doc.resource.type, id: doc.resource.id },
      workstationId: doc.workstation_id,
      steps: doc.steps.map((s) => ({ name: s.name, state: s.state, at: s.at.toISOString(), detail: s.detail })),
      result: doc.result,
      error: doc.error,
      createdAt: doc.created_at.toISOString(),
      updatedAt: doc.updated_at.toISOString(),
    };
  }
}

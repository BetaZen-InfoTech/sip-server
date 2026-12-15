import { randomUUID } from 'node:crypto';
import type { RequestMeta } from '../apps/application.service';
import type { Tx } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { BzDidView } from '../public-api/bizenly-int-contract';
import type { EndpointDoc, TrunkDoc } from '../telephony/sip.service';
import { FINAL_STATES } from '../telephony/call-model';
import type { BizenlyDeps } from './deps';
import { publishSipEndpointChanges } from './sip-endpoint-feed';
import {
  didVisible,
  nextVersion,
  quarantineUntil,
  RELEASE_MAX_WAIT_MS,
  type AppEntitlementsDoc,
  type BzDidAllocationDoc,
  type BzDidDoc,
  type DidAssignmentHistoryDoc,
  type DidQuarantineRecordDoc,
  type DidReleaseJobDoc,
  type ExternalWorkstationDoc,
  type ReleaseActiveCalls,
  type ReleaseDidInput,
  type ReleaseJobState,
} from './model';
import type { Actor, BzScope, DidReleaseService, OperationAccepted, ReleaseRequest } from './ports';

/**
 * D8: the DID release workflow. One idempotent, resumable step machine per release (`did_release_jobs`).
 *
 * Steps (recorded in `steps_done`, each one written in the same transaction as its effect, so a crash between any two steps
 * resumes at the next one and every effect is safe to repeat):
 *   validated -> release_pending -> calls_clear -> cleaned -> history_closed -> billing_reconciled -> quarantined
 * then, once `quarantine_until` has passed and the number is enabled with an `active` operator status, the job ends
 * `completed` and the number is `available` again. The operator subscription is never touched.
 *
 * Calls to advance() are serialised per job by a short database lease (`lease_until`), so the request path and the tick can
 * not run the same job at the same time. Nothing here starts a timer: `tick()` is scheduled by the integrator.
 */

type Job = DidReleaseJobDoc & { lease_until?: Date | null };

/** The allocation changed hands while the job was waiting: the job must not write anything for the new holder. */
class StaleJob extends Error {}

const S = {
  validated: 'validated',
  pending: 'release_pending',
  calls: 'calls_clear',
  cleaned: 'cleaned',
  history: 'history_closed',
  billing: 'billing_reconciled',
  quarantined: 'quarantined',
} as const;

/** Names of the steps the application sees in its operation (spec 11). */
const OP_STEPS = ['validate', 'release_pending', 'live_calls', 'routing_cleanup', 'outbound_cleanup', 'history', 'billing', 'quarantine'];

const OPEN_STATES: readonly ReleaseJobState[] = ['requested', 'waiting_calls', 'cleaning'];
const LEASE_MS = 60_000;
const TICK_BATCH = 100;

export class DidRelease implements DidReleaseService {
  /** Test hook: called after each step has been recorded (a test throws from it to simulate a crash at that step). */
  onStepDone?: (step: string, job: DidReleaseJobDoc) => void | Promise<void>;

  constructor(private readonly d: BizenlyDeps) {}

  private jobs() {
    return this.d.store.col<Job>('did_release_jobs');
  }
  private dids() {
    return this.d.store.col<BzDidDoc>('did_numbers');
  }
  private history() {
    return this.d.store.col<DidAssignmentHistoryDoc>('did_assignment_history');
  }
  private quarantine() {
    return this.d.store.col<DidQuarantineRecordDoc>('did_quarantine_records');
  }

  // ---------------------------------------------------------------------------- public entry points

  async request(scope: BzScope, didId: string, input: ReleaseDidInput): Promise<OperationAccepted> {
    const { did, allocation } = await this.d.access.didInScope(scope, didId);
    if (!allocation) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    if (input.expectedVersion !== undefined && (did.version ?? 0) !== input.expectedVersion) {
      throw new ApiError(409, 'version_conflict', `the number changed (version ${did.version ?? 0})`, { currentVersion: did.version ?? 0 });
    }
    const ent = await this.d.entitlements.get(scope.appId);
    const job = await this.start({
      appId: scope.appId,
      number: did._id,
      reason: 'released',
      activeCalls: input.activeCalls ?? ent.release_active_calls,
      actor: scope.actor,
      meta: scope.meta,
    });
    await this.advance(job._id).catch((err) => this.d.log('warn', `DID release ${job._id} could not advance now, the sweeper retries: ${errText(err)}`));
    const fresh = (await this.get(job._id)) ?? job;
    const op = fresh.operation_id ? await this.d.operations.get(scope.appId, fresh.operation_id) : null;
    if (!op) throw new ApiError(500, 'internal_error', 'release operation missing');
    return { operation: this.d.operations.view(op) };
  }

  async start(input: ReleaseRequest, tx?: Tx): Promise<DidReleaseJobDoc> {
    const body = (session: Tx) => this.startIn(input, session);
    const job = tx ? await body(tx) : await this.d.store.transaction(body);
    if (!tx) {
      this.d.didRoutes.invalidate();
      this.d.emitter.nudge(input.appId);
    }
    return job;
  }

  async get(jobId: string): Promise<DidReleaseJobDoc | null> {
    return this.jobs().findOne({ _id: jobId });
  }

  async advance(jobId: string): Promise<DidReleaseJobDoc> {
    if (!(await this.lease(jobId))) {
      const cur = await this.jobs().findOne({ _id: jobId });
      if (!cur) throw new ApiError(404, 'not_found', 'release job not found');
      return cur;
    }
    try {
      return await this.run(jobId);
    } finally {
      await this.jobs().updateOne({ _id: jobId }, { $set: { lease_until: null } }).catch(() => undefined);
    }
  }

  async tick(): Promise<void> {
    const open = await this.jobs()
      .find({ state: { $in: [...OPEN_STATES, 'quarantined'] } }, { sort: { updated_at: 1 }, limit: TICK_BATCH, projection: { _id: 1 } })
      .toArray();
    for (const j of open) {
      await this.advance(j._id).catch((err) => this.d.log('warn', `DID release ${j._id} step failed, retrying on the next tick: ${errText(err)}`));
    }
    // Numbers quarantined without a release job (replacement, owner action) leave quarantine by the same rules.
    const now = this.d.now();
    const due = await this.dids().find({ allocation_status: 'quarantined', quarantine_until: { $lte: now } }, { limit: TICK_BATCH }).toArray();
    for (const did of due) {
      const open2 = await this.jobs().findOne({ did: did._id, state: 'quarantined' }, { projection: { _id: 1 } });
      if (open2) continue; // handled above
      await this.leaveQuarantine(did, null).catch((err) => this.d.log('warn', `quarantine end of ${did._id} failed: ${errText(err)}`));
    }
  }

  async retry(jobId: string, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc> {
    const job = await this.mustLoad(jobId);
    if (job.state !== 'failed') throw new ApiError(409, 'conflict', `the release is ${job.state}, only a failed release can be retried`);
    await this.d.store.transaction(async (tx) => {
      const op = await this.d.operations.create({ appId: job.app_id, kind: 'did_release', resource: { type: 'did', id: job.did_id ?? job.did }, tenantId: job.tenant_id, workstationId: job.workstation_id, steps: OP_STEPS }, actor, tx);
      const r = await this.jobs().updateOne({ _id: job._id, state: 'failed' }, { $set: { state: 'requested', error: null, wait_deadline: null, operation_id: op._id, updated_at: this.d.now() }, $pull: { steps_done: S.validated } }, { session: tx });
      if (r.matchedCount !== 1) throw new ApiError(409, 'conflict', 'the release changed meanwhile');
      await this.audit('did.release.retried', job, actor, meta, {}, tx);
    });
    return this.advance(jobId);
  }

  async force(jobId: string, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc> {
    const job = await this.mustLoad(jobId);
    if (!['requested', 'waiting_calls', 'failed'].includes(job.state)) throw new ApiError(409, 'conflict', `the release is ${job.state}`);
    if (job.state === 'failed') await this.retry(jobId, actor, meta);
    await this.jobs().updateOne({ _id: jobId, state: { $in: ['requested', 'waiting_calls'] } }, { $set: { active_calls: 'terminate', wait_deadline: null, updated_at: this.d.now() } });
    await this.audit('did.release.forced', job, actor, meta, { activeCalls: 'terminate' });
    return this.advance(jobId);
  }

  async cancel(jobId: string, actor: Actor, meta: RequestMeta): Promise<DidReleaseJobDoc> {
    const job = await this.mustLoad(jobId);
    const stoppable = ['requested', 'waiting_calls', 'failed'].includes(job.state) && !job.steps_done.includes(S.cleaned);
    if (!stoppable) throw new ApiError(409, 'conflict', 'this release already removed the number routing and cannot be cancelled');
    // A leased job is being advanced right now: wait for the next call instead of racing it.
    if (!(await this.lease(jobId))) throw new ApiError(409, 'conflict', 'the release is being processed, try again in a moment');
    try {
      const ctx = await this.context(job);
      await this.d.store.transaction(async (tx) => {
        const r = await this.jobs().updateOne({ _id: jobId, state: { $in: ['requested', 'waiting_calls', 'failed'] }, steps_done: { $ne: S.cleaned } }, { $set: { state: 'cancelled', updated_at: this.d.now() } }, { session: tx });
        if (r.matchedCount !== 1) throw new ApiError(409, 'conflict', 'the release changed meanwhile');
        const upd = await this.dids().findOneAndUpdate(
          { _id: job.did, allocation_status: 'release_pending' },
          { $set: { allocation_status: 'assigned', updated_at: this.d.now() }, $inc: { version: 1 } },
          { returnDocument: 'after', session: tx },
        );
        if (upd) {
          await this.d.emitter.emit(tx, {
            appId: job.app_id,
            tenantId: job.tenant_id,
            workstationId: job.workstation_id,
            agencyId: ctx.agencyId,
            resource: { type: 'did', id: upd.did_id ?? upd._id, version: upd.version ?? nextVersion(0) },
            op: 'upsert',
            view: await this.didView(upd, job.app_id),
          });
        }
        await this.audit('did.release.cancelled', job, actor, meta, {}, tx);
      });
      if (job.operation_id) await this.d.operations.cancel(job.operation_id).catch(() => undefined);
      this.d.didRoutes.invalidate();
      this.d.emitter.nudge(job.app_id);
    } finally {
      await this.jobs().updateOne({ _id: jobId }, { $set: { lease_until: null } }).catch(() => undefined);
    }
    return this.mustLoad(jobId);
  }

  // ---------------------------------------------------------------------------- start (steps 1-5)

  private async startIn(input: ReleaseRequest, tx: Tx): Promise<DidReleaseJobDoc> {
    const now = this.d.now();
    const did = await this.dids().findOne({ _id: input.number }, { session: tx });
    if (!did) throw new ApiError(404, 'not_found', 'DID not found');
    // Idempotent per DID: an open job is returned as is. A failed one is revived with the new policy.
    const curAlloc = (await this.d.store.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: input.number }, { session: tx })) as BzDidAllocationDoc | null;
    const candidates = await this.jobs().find({ did: input.number, state: { $in: [...OPEN_STATES, 'failed'] } }, { session: tx }).toArray();
    let existing: Job | null = null;
    for (const j of candidates) {
      // A job of a previous holder (the allocation changed hands since) is superseded: it never blocks nor is revived for the new holder.
      if (j.state === 'failed' && (!curAlloc || curAlloc.app_id !== j.app_id || (curAlloc.tenant_id ?? null) !== j.tenant_id)) {
        await this.jobs().updateOne({ _id: j._id, state: 'failed' }, { $set: { state: 'cancelled', updated_at: now } }, { session: tx });
        continue;
      }
      existing = j;
      break;
    }
    if (existing) {
      if (existing.app_id !== input.appId) throw new ApiError(409, 'did_busy', 'the number is being released by another application');
      if (existing.state === 'failed') {
        // validate() runs again: the allocation may have changed since the job failed.
        await this.jobs().updateOne({ _id: existing._id, state: 'failed' }, { $set: { state: 'requested', error: null, wait_deadline: null, active_calls: input.activeCalls, updated_at: now }, $pull: { steps_done: S.validated } }, { session: tx });
        return (await this.jobs().findOne({ _id: existing._id }, { session: tx }))!;
      }
      return existing;
    }
    // Steps 1-2: the allocation proves the application owns the number and names the tenant (= workstation).
    const alloc = (await this.d.store.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: input.number }, { session: tx })) as BzDidAllocationDoc | null;
    if (!alloc || alloc.app_id !== input.appId) throw new ApiError(409, 'did_not_assigned', 'the number is not assigned to this application');
    const ws = alloc.tenant_id ? await this.d.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: input.appId, tenant_id: alloc.tenant_id }, { session: tx }) : null;
    const job: Job = {
      _id: randomUUID(),
      did: did._id,
      did_id: did.did_id ?? null,
      app_id: input.appId,
      tenant_id: alloc.tenant_id ?? null,
      workstation_id: ws?.workstation_id ?? null,
      state: 'requested',
      reason: input.reason,
      active_calls: input.activeCalls,
      operation_id: input.operationId ?? null,
      history_id: null,
      steps_done: [],
      wait_deadline: null,
      quarantine_until: null,
      error: null,
      attempts: 0,
      created_at: now,
      updated_at: now,
      created_by: { type: input.actor.type, id: input.actor.id },
      lease_until: null,
    };
    if (!job.operation_id) {
      const op = await this.d.operations.create({ appId: input.appId, kind: 'did_release', resource: { type: 'did', id: did.did_id ?? did._id }, tenantId: job.tenant_id, workstationId: job.workstation_id, steps: OP_STEPS }, input.actor, tx);
      job.operation_id = op._id;
    }
    await this.jobs().insertOne(job, { session: tx });
    // Steps 3-5 start here: the number stops taking new calls in the same transaction that creates the job.
    await this.markPending(job, ws?.agency_id ?? null, tx);
    await this.audit('did.release.requested', job, input.actor, input.meta, { reason: input.reason, activeCalls: input.activeCalls }, tx);
    return (await this.jobs().findOne({ _id: job._id }, { session: tx }))!;
  }

  /** Step "release_pending": allocation_status, change feed and `did.release.requested` (once). */
  private async markPending(job: Job, agencyId: string | null, tx: Tx): Promise<void> {
    const now = this.d.now();
    const cur = await this.dids().findOne({ _id: job.did }, { session: tx });
    if (!cur) throw new ApiError(404, 'not_found', 'DID not found');
    const already = cur.allocation_status === 'release_pending';
    // $set updated_at always: concurrent starts of the same DID conflict on this document and the loser sees the winner's job.
    const upd = await this.dids().findOneAndUpdate(
      { _id: job.did },
      { $set: { allocation_status: 'release_pending', updated_at: now }, ...(already ? {} : { $inc: { version: 1 } }) },
      { returnDocument: 'after', session: tx },
    );
    const didDoc = upd!;
    await this.d.emitter.emit(tx, {
      appId: job.app_id,
      tenantId: job.tenant_id,
      workstationId: job.workstation_id,
      agencyId,
      resource: { type: 'did', id: didDoc.did_id ?? didDoc._id, version: didDoc.version ?? 1 },
      op: 'upsert',
      view: await this.didView(didDoc, job.app_id),
      event: {
        type: 'did.release.requested',
        data: { number: job.did, didId: didDoc.did_id ?? null, workstationId: job.workstation_id, reason: job.reason, activeCalls: job.active_calls, operationId: job.operation_id, jobId: job._id },
        dedupeKey: `did.release.requested:${job._id}`,
      },
    });
    await this.mark(job._id, S.pending, tx);
  }

  // ---------------------------------------------------------------------------- the step machine

  private async run(jobId: string): Promise<Job> {
    let job = await this.mustLoad(jobId);
    if (job.state === 'failed' || job.state === 'cancelled' || job.state === 'completed') return job;
    this.d.didRoutes.invalidate(); // the gate caches 10 s: make sure a status written by another path is honoured now
    await this.jobs().updateOne({ _id: jobId }, { $inc: { attempts: 1 } });
    await this.syncOperation(job);
    if (job.state === 'quarantined') return this.endQuarantine(job);

    const ctx = await this.context(job);
    const done = (step: string) => job.steps_done.includes(step);
    const reload = async () => {
      job = await this.mustLoad(jobId);
    };
    const stop = async (): Promise<Job> => this.mustLoad(jobId);

    if (!done(S.validated)) {
      if (!(await this.validate(job, ctx.agencyId))) return stop();
      await reload();
    }
    if (!done(S.pending)) {
      await this.d.store.transaction((tx) => this.markPending(job, ctx.agencyId, tx));
      await this.afterStep(S.pending, jobId);
      await this.opStep(job, 'release_pending', 'done', null);
      await reload();
    }
    if (!done(S.calls)) {
      if (!(await this.callsStage(job, ctx.agencyId))) return stop();
      await reload();
    }
    if (job.state === 'requested' || job.state === 'waiting_calls') {
      await this.jobs().updateOne({ _id: jobId, state: { $in: ['requested', 'waiting_calls'] } }, { $set: { state: 'cleaning', updated_at: this.d.now() } });
      if (job.operation_id) await this.d.operations.setState(job.operation_id, 'running').catch(() => undefined);
      await reload();
    }
    if (!done(S.cleaned)) {
      try {
        await this.cleanup(job);
      } catch (err) {
        if (!(err instanceof StaleJob)) throw err;
        await this.fail(job, ctx.agencyId, 'allocation_changed', 'the number was released or assigned to someone else while the release was waiting');
        return stop();
      }
      await reload();
    }
    if (!done(S.history)) {
      await this.closeHistory(job);
      await reload();
    }
    if (!done(S.billing)) {
      await this.reconcileBilling(job, ctx.agencyId);
      await reload();
    }
    if (!done(S.quarantined)) {
      try {
        await this.finalize(job, ctx.agencyId);
      } catch (err) {
        if (!(err instanceof StaleJob)) throw err;
        await this.fail(job, ctx.agencyId, 'allocation_changed', 'the number was released or assigned to someone else while the release was waiting');
        return stop();
      }
      await reload();
    }
    if ((job.state as ReleaseJobState) === 'quarantined') return this.endQuarantine(job);
    return job;
  }

  /** Steps 1-2 again at run time: the allocation must still belong to the job's application and tenant. false = job failed. */
  private async validate(job: Job, agencyId: string | null): Promise<boolean> {
    const alloc = (await this.d.store.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: job.did })) as BzDidAllocationDoc | null;
    if (!alloc) {
      await this.fail(job, agencyId, 'not_allocated', 'the number is no longer assigned');
      return false;
    }
    if (alloc.app_id !== job.app_id || (alloc.tenant_id ?? null) !== job.tenant_id) {
      await this.fail(job, agencyId, 'allocation_changed', 'the number was assigned to someone else while the release was waiting');
      return false;
    }
    await this.mark(job._id, S.validated);
    await this.afterStep(S.validated, job._id);
    await this.opStep(job, 'validate', 'done', null);
    return true;
  }

  /** Step 3 + 6: live calls on the number. true = clear; false = waiting or failed (job stops here). */
  private async callsStage(job: Job, agencyId: string | null): Promise<boolean> {
    let live = await this.liveCalls(job.did);
    if (live.length > 0 && job.active_calls === 'terminate') {
      for (const sid of live) {
        try {
          await this.d.runtime().hangup(sid, { reason: 'normal' }, 'did-release', { requestId: job._id }, 'owner');
        } catch (err) {
          this.d.log('warn', `DID release ${job._id}: hangup of ${sid} failed: ${errText(err)}`);
        }
      }
      live = await this.liveCalls(job.did);
    }
    if (live.length === 0) {
      await this.mark(job._id, S.calls);
      await this.afterStep(S.calls, job._id);
      await this.opStep(job, 'live_calls', 'done', null);
      return true;
    }
    const now = this.d.now();
    const deadline = job.wait_deadline ?? new Date(now.getTime() + RELEASE_MAX_WAIT_MS);
    if (now.getTime() > deadline.getTime()) {
      await this.fail(job, agencyId, 'calls_still_active', `${live.length} call(s) are still active after the maximum wait`);
      return false;
    }
    await this.jobs().updateOne({ _id: job._id, state: { $in: ['requested', 'waiting_calls'] } }, { $set: { state: 'waiting_calls', wait_deadline: deadline, updated_at: now } });
    if (job.operation_id) {
      await this.d.operations.step(job.operation_id, 'live_calls', 'running', `${live.length} active call(s)`).catch(() => undefined);
      await this.d.operations.setState(job.operation_id, 'waiting').catch(() => undefined);
    }
    return false;
  }

  /** Steps 7-10 in ONE transaction: routing, schedule, caller-id presentations, pending call requests, workstation defaults. */
  private async cleanup(job: Job): Promise<void> {
    let touched = 0;
    await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      await this.assertStillMine(tx, job);
      const eps = await this.d.store.col<EndpointDoc>('sip_endpoints').find({ app_id: job.app_id, outbound_did: job.did }, { session: tx, projection: { _id: 1 } }).toArray();
      const epIds = eps.map((e) => e._id);
      await this.d.store.col('did_routes').deleteOne({ _id: job.did } as never, { session: tx });
      await this.d.store.col('did_routing').deleteOne({ _id: job.did } as never, { session: tx });
      await this.dids().updateOne({ _id: job.did }, { $set: { route_endpoint_id: null, updated_at: now } }, { session: tx });
      const up = await this.d.store.col<EndpointDoc>('sip_endpoints').updateMany({ app_id: job.app_id, outbound_did: job.did }, { $set: { outbound_did: null, updated_at: now } }, { session: tx });
      touched = up.modifiedCount;
      await this.d.store
        .col('call_requests')
        .updateMany(
          { app_id: job.app_id, state: 'originating', $or: [{ from: job.did }, ...(epIds.length ? [{ endpoint_id: { $in: epIds } }] : [])] } as never,
          { $set: { state: 'canceled', ended_at: now, fail_reason: 'canceled' } } as never,
          { session: tx },
        );
      if (job.did_id) await this.clearDefaults(tx, job);
      await this.mark(job._id, S.cleaned, tx);
    });
    this.d.didRoutes.invalidate();
    if (touched) {
      this.d.tenancy?.touchProvisioning?.();
      await publishSipEndpointChanges(this.d, job.app_id, job.tenant_id);
    }
    await this.afterStep(S.cleaned, job._id);
    await this.opStep(job, 'routing_cleanup', 'done', null);
    let detail: string | null = touched ? `${touched} caller ID presentation(s) removed` : null;
    if (touched) {
      const pending = await this.d.sip.hasPendingChanges().catch(() => false);
      if (pending) detail += '; the SIP configuration must be applied to take effect on Asterisk';
    }
    await this.opStep(job, 'outbound_cleanup', 'done', detail);
  }

  /** In the writing transaction: the number is still allocated to the job's application and tenant and still release_pending. */
  private async assertStillMine(tx: Tx, job: Job): Promise<void> {
    const alloc = await this.d.store.col<BzDidAllocationDoc>('did_allocations').findOne({ _id: job.did }, { session: tx });
    const did = await this.dids().findOne({ _id: job.did }, { session: tx, projection: { allocation_status: 1 } });
    if (!alloc || alloc.app_id !== job.app_id || (alloc.tenant_id ?? null) !== job.tenant_id || did?.allocation_status !== 'release_pending') throw new StaleJob();
  }

  private async clearDefaults(tx: Tx, job: Job): Promise<void> {
    try {
      await this.d.services().didLifecycle.clearDefaultsFor(tx, job.app_id, job.did_id!);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 501)) throw err;
      const now = this.d.now();
      const ws = this.d.store.col<ExternalWorkstationDoc>('external_workstations');
      for (const field of ['default_incoming_did_id', 'default_outgoing_did_id'] as const) {
        await ws.updateOne({ app_id: job.app_id, [field]: job.did_id } as never, { $set: { [field]: null, updated_at: now }, $inc: { version: 1 } } as never, { session: tx });
      }
    }
  }

  /** Step 11: the assignment period ends. CDR and recordings are untouched (they carry app and tenant). */
  private async closeHistory(job: Job): Promise<void> {
    const now = this.d.now();
    const row = job.history_id
      ? await this.history().findOne({ _id: job.history_id })
      : await this.history().findOne({ did: job.did, app_id: job.app_id, ended_at: null }, { sort: { started_at: -1 } });
    await this.d.store.transaction(async (tx) => {
      if (row) {
        await this.history().updateOne({ _id: row._id, ended_at: null }, { $set: { ended_at: now, ended_by: { type: job.created_by.type, id: job.created_by.id }, end_reason: job.reason, release_job_id: job._id } }, { session: tx });
        await this.jobs().updateOne({ _id: job._id }, { $set: { history_id: row._id } }, { session: tx });
      }
      await this.mark(job._id, S.history, tx);
    });
    await this.afterStep(S.history, job._id);
    await this.opStep(job, 'history', 'done', row ? null : 'no assignment history row existed');
  }

  /**
   * Step 12: DID rental is rated per day from `did_allocations` (billing/rater.service), so deleting the allocation in the next
   * step is what stops it; here the history row records that the period is reconciled and `billing.reconciled` is emitted once.
   */
  private async reconcileBilling(job: Job, agencyId: string | null): Promise<void> {
    await this.d.store.transaction(async (tx) => {
      const now = this.d.now();
      const hid = (await this.jobs().findOne({ _id: job._id }, { session: tx, projection: { history_id: 1 } }))?.history_id ?? null;
      if (hid) await this.history().updateOne({ _id: hid, billing_reconciled_at: null }, { $set: { billing_reconciled_at: now } }, { session: tx });
      await this.d.emitter.event(tx, {
        appId: job.app_id,
        tenantId: job.tenant_id,
        workstationId: job.workstation_id,
        agencyId,
        type: 'billing.reconciled',
        data: { number: job.did, didId: job.did_id, kind: 'did_rental', reason: job.reason, reconciledAt: now.toISOString() },
        dedupeKey: `billing.reconciled:${job._id}`,
        resource: job.did_id ? { type: 'did', id: job.did_id, version: 0 } : null,
      });
      await this.mark(job._id, S.billing, tx);
    });
    await this.afterStep(S.billing, job._id);
    await this.opStep(job, 'billing', 'done', null);
  }

  /** Step 13: allocation removed, number quarantined, events to the releasing application, operation succeeded. */
  private async finalize(job: Job, agencyId: string | null): Promise<void> {
    const ent = await this.d.entitlements.get(job.app_id);
    const now = this.d.now();
    const until = quarantineUntil(now, ent.quarantine_days);
    await this.d.store.transaction(async (tx) => {
      await this.assertStillMine(tx, job);
      await this.d.store.col<BzDidAllocationDoc>('did_allocations').deleteOne({ _id: job.did, app_id: job.app_id } as never, { session: tx });
      const upd = await this.dids().findOneAndUpdate(
        { _id: job.did, allocation_status: { $ne: 'retired' } },
        { $set: { allocation_status: 'quarantined', quarantine_until: until, reservation_id: null, updated_at: now }, $inc: { version: 1 } },
        { returnDocument: 'after', session: tx },
      );
      const didDoc = upd ?? (await this.dids().findOne({ _id: job.did }, { session: tx }))!;
      await this.quarantine().updateOne(
        { release_job_id: job._id },
        { $setOnInsert: { _id: randomUUID(), did: job.did, did_id: job.did_id, app_id: job.app_id, tenant_id: job.tenant_id, release_job_id: job._id, started_at: now, until, ended_at: null, outcome: null, reason: null } },
        { upsert: true, session: tx },
      );
      const data = { number: job.did, didId: job.did_id, workstationId: job.workstation_id, reason: job.reason, operationId: job.operation_id, jobId: job._id };
      const resource = { type: 'did' as const, id: didDoc.did_id ?? didDoc._id, version: didDoc.version ?? 1 };
      await this.d.emitter.emit(tx, {
        appId: job.app_id,
        tenantId: job.tenant_id,
        workstationId: job.workstation_id,
        agencyId,
        resource,
        op: 'delete',
        view: null,
        event: { type: 'did.release.completed', data: { ...data, quarantineUntil: until.toISOString() }, dedupeKey: `did.release.completed:${job._id}` },
      });
      await this.d.emitter.event(tx, {
        appId: job.app_id,
        tenantId: job.tenant_id,
        workstationId: job.workstation_id,
        agencyId,
        type: 'did.quarantined',
        data: { ...data, quarantineUntil: until.toISOString() },
        dedupeKey: `did.quarantined:${job._id}`,
        resource,
      });
      await this.jobs().updateOne({ _id: job._id, state: 'cleaning' }, { $set: { state: 'quarantined', quarantine_until: until, updated_at: now } }, { session: tx });
      await this.mark(job._id, S.quarantined, tx);
    });
    this.d.didRoutes.invalidate();
    this.d.emitter.nudge(job.app_id);
    await this.afterStep(S.quarantined, job._id);
    await this.opStep(job, 'quarantine', 'done', `quarantined until ${until.toISOString()}`);
    if (job.operation_id) {
      await this.d.operations.succeed(job.operation_id, { number: job.did, didId: job.did_id, allocationStatus: 'quarantined', quarantineUntil: until.toISOString() }).catch((err) => this.d.log('warn', `operation ${job.operation_id}: ${errText(err)}`));
    }
  }

  // ---------------------------------------------------------------------------- quarantine (steps 14-15)

  private async endQuarantine(job: Job): Promise<Job> {
    const did = await this.dids().findOne({ _id: job.did });
    if (!did) {
      await this.finishJob(job);
      return this.mustLoad(job._id);
    }
    const until = did.quarantine_until ?? job.quarantine_until;
    if (did.allocation_status === 'quarantined' && until && this.d.now().getTime() < until.getTime()) return this.mustLoad(job._id);
    if (did.allocation_status === 'quarantined') {
      await this.leaveQuarantine(did, job);
    } else {
      // retired, available again (owner action) or assigned elsewhere: the job has nothing left to do
      await this.finishJob(job, did.allocation_status === 'retired' ? 'retired' : 'available');
    }
    return this.mustLoad(job._id);
  }

  /** Quarantine over: back to `available` only when the number is enabled and the operator status is `active`; else held with a reason. */
  private async leaveQuarantine(did: BzDidDoc, job: Job | null): Promise<void> {
    const now = this.d.now();
    const until = did.quarantine_until ?? job?.quarantine_until ?? null;
    if (until && now.getTime() < until.getTime()) return;
    const hold = !did.enabled ? 'the number is disabled by the owner' : (did.provider_status ?? 'unknown') !== 'active' ? `the operator status is ${did.provider_status ?? 'unknown'}` : null;
    if (hold) {
      await this.quarantine().updateOne({ did: did._id, ended_at: null, ...(job ? { release_job_id: job._id } : {}) }, { $set: { reason: hold.slice(0, 300), outcome: null } });
      return;
    }
    const recipients = await this.availableFor(did);
    await this.d.store.transaction(async (tx) => {
      const upd = await this.dids().findOneAndUpdate(
        { _id: did._id, allocation_status: 'quarantined' },
        { $set: { allocation_status: 'available', quarantine_until: null, operational_status: did.owner_maintenance === true ? 'maintenance' : 'unknown', operational_status_at: now, updated_at: now }, $inc: { version: 1 } },
        { returnDocument: 'after', session: tx },
      );
      if (!upd) return; // another worker or the owner moved it already
      await this.quarantine().updateMany({ did: did._id, ended_at: null }, { $set: { ended_at: now, outcome: 'available', reason: null } }, { session: tx });
      for (const appId of recipients) {
        await this.d.emitter.event(tx, {
          appId,
          tenantId: null,
          workstationId: null,
          type: 'did.available',
          data: { number: did._id, didId: upd.did_id ?? null },
          dedupeKey: `did.available:${upd.did_id ?? upd._id}:${upd.version ?? 0}`,
          resource: { type: 'did', id: upd.did_id ?? upd._id, version: upd.version ?? 1 },
        });
      }
      if (job) await this.jobs().updateOne({ _id: job._id, state: 'quarantined' }, { $set: { state: 'completed', updated_at: now } }, { session: tx });
    });
    this.d.didRoutes.invalidate();
    for (const appId of recipients) this.d.emitter.nudge(appId);
  }

  /** Applications that can see the number once it is assignable (D4 visibility). */
  private async availableFor(did: BzDidDoc): Promise<string[]> {
    const trunk = await this.d.store.col<TrunkDoc>('sip_trunks').findOne({ _id: did.trunk_id }, { projection: { operator: 1 } });
    const rows = await this.d.store.col<AppEntitlementsDoc>('app_entitlements').find({}, { limit: 500 }).toArray();
    return rows.filter((e) => didVisible(did, e._id, e, trunk?.operator ?? null)).map((e) => e._id);
  }

  private async finishJob(job: Job, outcome: 'available' | 'retired' = 'available'): Promise<void> {
    const now = this.d.now();
    await this.d.store.transaction(async (tx) => {
      await this.jobs().updateOne({ _id: job._id, state: 'quarantined' }, { $set: { state: 'completed', updated_at: now } }, { session: tx });
      await this.quarantine().updateMany({ release_job_id: job._id, ended_at: null }, { $set: { ended_at: now, outcome, reason: null } }, { session: tx });
    });
  }

  // ---------------------------------------------------------------------------- helpers

  /** Live sessions on the number: inbound on it, or outbound presenting it. Final sessions never count. */
  private async liveCalls(did: string): Promise<string[]> {
    const rows = await this.d.store
      .col<{ _id: string }>('call_sessions')
      .find({ state: { $nin: [...FINAL_STATES] }, $or: [{ did }, { direction: 'outbound', from: did }] } as never, { projection: { _id: 1 }, limit: 500 })
      .toArray();
    return rows.map((r) => r._id);
  }

  private async fail(job: Job, agencyId: string | null, code: string, message: string): Promise<void> {
    const failed = await this.d.store.transaction(async (tx) => {
      const r = await this.jobs().updateOne({ _id: job._id, state: { $in: [...OPEN_STATES] } }, { $set: { state: 'failed', error: { code, message: message.slice(0, 300) }, updated_at: this.d.now() } }, { session: tx });
      if (r.matchedCount !== 1) return false;
      const did = await this.dids().findOne({ _id: job.did }, { session: tx, projection: { did_id: 1, version: 1 } });
      await this.d.emitter.event(tx, {
        appId: job.app_id,
        tenantId: job.tenant_id,
        workstationId: job.workstation_id,
        agencyId,
        type: 'did.release.failed',
        data: { number: job.did, didId: job.did_id, workstationId: job.workstation_id, operationId: job.operation_id, jobId: job._id, error: { code, message: message.slice(0, 300) } },
        resource: { type: 'did', id: did?.did_id ?? job.did, version: did?.version ?? 0 },
      });
      await this.audit('did.release.failed', job, { type: 'system', id: 'did-release' }, {}, { code }, tx);
      return true;
    });
    if (failed && job.operation_id) await this.d.operations.fail(job.operation_id, { code, message }).catch(() => undefined);
    this.d.emitter.nudge(job.app_id);
  }

  private async lease(jobId: string): Promise<boolean> {
    const now = this.d.now();
    const r = await this.jobs().updateOne(
      { _id: jobId, state: { $nin: ['completed', 'cancelled'] }, $or: [{ lease_until: null }, { lease_until: { $exists: false } }, { lease_until: { $lte: now } }] },
      { $set: { lease_until: new Date(now.getTime() + LEASE_MS) } },
    );
    return r.matchedCount === 1;
  }

  private async mark(jobId: string, step: string, tx?: Tx): Promise<void> {
    await this.jobs().updateOne({ _id: jobId }, { $addToSet: { steps_done: step }, $set: { updated_at: this.d.now() } }, tx ? { session: tx } : {});
  }

  private async afterStep(step: string, jobId: string): Promise<void> {
    if (!this.onStepDone) return;
    const job = await this.jobs().findOne({ _id: jobId });
    if (job) await this.onStepDone(step, job);
  }

  /**
   * After an interruption the operation may be behind the job (the job's step is written with its effect, the operation is
   * written after). Catches the operation up from `steps_done`; the details written by a normal run are not overwritten.
   */
  private async syncOperation(job: Job): Promise<void> {
    if (!job.operation_id) return;
    const op = await this.d.operations.get(job.app_id, job.operation_id);
    if (!op || ['succeeded', 'failed', 'cancelled'].includes(op.state)) return;
    const map: Record<string, string[]> = {
      [S.validated]: ['validate'],
      [S.pending]: ['release_pending'],
      [S.calls]: ['live_calls'],
      [S.cleaned]: ['routing_cleanup', 'outbound_cleanup'],
      [S.history]: ['history'],
      [S.billing]: ['billing'],
      [S.quarantined]: ['quarantine'],
    };
    for (const step of job.steps_done) {
      for (const name of map[step] ?? []) {
        if (!op.steps.some((x) => x.name === name && x.state === 'done')) await this.opStep(job, name, 'done', null);
      }
    }
    if (job.steps_done.includes(S.quarantined)) {
      await this.d.operations
        .succeed(job.operation_id, { number: job.did, didId: job.did_id, allocationStatus: 'quarantined', quarantineUntil: job.quarantine_until ? job.quarantine_until.toISOString() : null })
        .catch((err) => this.d.log('warn', `operation ${job.operation_id}: ${errText(err)}`));
    }
  }

  /** Operation step update; the operation is a progress report, so its failure never stops the release. */
  private async opStep(job: Job, name: string, state: 'running' | 'done' | 'failed' | 'skipped', detail: string | null): Promise<void> {
    if (!job.operation_id) return;
    await this.d.operations.step(job.operation_id, name, state, detail).catch((err) => this.d.log('warn', `operation ${job.operation_id}: ${errText(err)}`));
  }

  private async mustLoad(jobId: string): Promise<Job> {
    const job = await this.jobs().findOne({ _id: jobId });
    if (!job) throw new ApiError(404, 'not_found', 'release job not found');
    return job;
  }

  private async context(job: Job): Promise<{ agencyId: string | null }> {
    if (!job.tenant_id) return { agencyId: null };
    const ws = await this.d.store.col<ExternalWorkstationDoc>('external_workstations').findOne({ app_id: job.app_id, tenant_id: job.tenant_id }, { projection: { agency_id: 1 } });
    return { agencyId: ws?.agency_id ?? null };
  }

  /** The app-facing DID view; before the DID builder exists (501) a minimal view with the same key fields. */
  private async didView(did: BzDidDoc, appId: string): Promise<Record<string, unknown>> {
    try {
      return (await this.d.services().didInventory.view(did, { appId })) as unknown as Record<string, unknown>;
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 501)) throw err;
      const min: Partial<BzDidView> & Record<string, unknown> = { id: did.did_id ?? did._id, number: did._id, allocationStatus: did.allocation_status ?? 'assigned', version: did.version ?? 1 };
      return min;
    }
  }

  private async audit(action: string, job: Job, actor: Actor, meta: RequestMeta, details: Record<string, unknown>, tx?: Tx): Promise<void> {
    await this.d.audit.append(
      {
        actorType: actor.type,
        actorId: actor.id,
        action,
        targetType: 'did',
        targetId: job.did,
        result: action === 'did.release.failed' ? 'failure' : 'success',
        ip: meta.ip ?? null,
        requestId: meta.requestId ?? null,
        details: { appId: job.app_id, jobId: job._id, workstationId: job.workstation_id, ...details },
      },
      tx,
    );
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export type { ReleaseActiveCalls };

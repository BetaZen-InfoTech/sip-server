import { randomUUID } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { JobService } from '../../jobs/job.service';
import { JobError } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import { NetError, type NetActor, type NetChangeApi, type NetChangeKind, type NetChangeState, type NetChangeView, type NetPreview, type StageInput } from '../contracts';
import { containsIp, parseCidr } from './cidr';
import { SPEC_SCHEMAS, redactSpec, specDigest } from './net-specs';
import { readNetJson, runJob } from './net-status';

/**
 * Staged network changes (ADR-67). The API records the intent and starts the helper job; the helper
 * applies, verifies and arms its own timer. State is reconciled from the helper's status files, so
 * it stays correct across API restarts and when the timer rolls the change back on its own.
 */

export interface NetChangeDoc {
  _id: string;
  kind: NetChangeKind;
  state: NetChangeState;
  summary: string;
  preview: NetPreview;
  spec_redacted: unknown;
  spec_sha256: string;
  rollback_seconds: number;
  deadline: Date | null;
  requester_ip: string | null;
  job_ids: { stage: string | null; confirm: string | null; rollback: string | null };
  ref: { kind: string; id: string; revision: number } | null;
  rolled_back_by: 'timer' | 'owner' | 'verify_failed' | null;
  error: string | null;
  checks: { name: string; ok: boolean; detail: string }[];
  created_by: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
  active_lock?: true;
}

const StatusFile = z.object({
  v: z.literal(1),
  id: z.string(),
  kind: z.enum(['firewall', 'wireguard', 'admin_access']),
  state: z.enum(['staging', 'awaiting_confirmation', 'committed', 'rolled_back', 'failed']),
  deadline: z.string().nullable(),
  rolledBackBy: z.enum(['timer', 'owner', 'verify_failed']).nullable(),
  error: z.string().max(600).nullable(),
  checks: z.array(z.object({ name: z.string().max(120), ok: z.boolean(), detail: z.string().max(300) })).max(40).default([]),
});

export interface ChangesDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  dir: string;
  now: () => Date;
  waitMs: number;
  reconcileMs: number;
  log: (level: 'warn' | 'error', msg: string) => void;
}

const UNSETTLED: NetChangeState[] = ['staging', 'awaiting_confirmation'];
const STAGING_LOST_MS = 10 * 60_000;

export function requesterIpOf(ip: string | null): string | null {
  if (!ip) return null;
  const v = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return isIPv4(v) ? v : null;
}

export function viewOfChange(d: NetChangeDoc): NetChangeView {
  return {
    id: d._id,
    kind: d.kind,
    state: d.state,
    summary: d.summary,
    preview: d.preview,
    rollbackSeconds: d.rollback_seconds,
    deadline: d.deadline ? d.deadline.toISOString() : null,
    requesterIp: d.requester_ip,
    jobIds: d.job_ids,
    ref: d.ref,
    rolledBackBy: d.rolled_back_by,
    error: d.error,
    checks: d.checks ?? [],
    createdBy: d.created_by,
    createdAt: d.created_at.toISOString(),
    finishedAt: d.finished_at ? d.finished_at.toISOString() : null,
  };
}

export class ChangeService implements NetChangeApi {
  private readonly hooks = new Map<NetChangeKind, ((c: NetChangeView) => Promise<void>)[]>();
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly d: ChangesDeps) {}

  private col() {
    return this.d.store.col<NetChangeDoc>('net_changes');
  }

  onSettled(kind: NetChangeKind, fn: (c: NetChangeView) => Promise<void>): void {
    this.hooks.set(kind, [...(this.hooks.get(kind) ?? []), fn]);
  }

  async get(id: string): Promise<NetChangeView | null> {
    const d = await this.col().findOne({ _id: id });
    return d ? viewOfChange(d) : null;
  }
  async list(limit = 30): Promise<NetChangeView[]> {
    const docs = await this.col().find({}).sort({ created_at: -1 }).limit(Math.min(Math.max(1, limit), 50)).toArray();
    return docs.map(viewOfChange);
  }
  async pending(): Promise<NetChangeView | null> {
    const d = await this.col().find({ state: { $in: UNSETTLED } }).sort({ created_at: -1 }).limit(1).next();
    return d ? viewOfChange(d) : null;
  }

  async stage<S>(input: StageInput<S>, actor: NetActor): Promise<NetChangeView> {
    const secs = input.rollbackSeconds;
    if (!Number.isInteger(secs) || secs < 0 || secs > 1800 || (secs === 0 ? input.kind !== 'wireguard' : secs < 60)) {
      throw new NetError('validation_failed', 'the rollback window must be 60-1800 seconds (0 is allowed only for WireGuard peer changes)');
    }
    if (input.preview.blocks.length) {
      throw new NetError(/lock/i.test(input.preview.blocks.join(' ')) ? 'lockout_risk' : 'validation_failed', input.preview.blocks[0]!, { blocks: input.preview.blocks });
    }
    const spec = SPEC_SCHEMAS[input.kind].parse(input.spec);
    const sha256 = specDigest(spec);
    if (await this.pending()) throw new NetError('change_pending', 'another network change is waiting for confirmation or still being applied; confirm or roll it back first');
    const now = this.d.now();
    const id = randomUUID();
    const reqIp = requesterIpOf(actor.ip);
    const doc: NetChangeDoc = {
      _id: id,
      kind: input.kind,
      state: 'staging',
      summary: input.summary.slice(0, 200),
      preview: input.preview,
      spec_redacted: redactSpec(input.specRedacted),
      spec_sha256: sha256,
      rollback_seconds: secs,
      deadline: null,
      requester_ip: reqIp,
      job_ids: { stage: null, confirm: null, rollback: null },
      ref: input.ref ?? null,
      rolled_back_by: null,
      error: null,
      checks: [],
      created_by: actor.id,
      created_at: now,
      updated_at: now,
      finished_at: null,
      active_lock: true,
    };
    try {
      await this.col().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('change_pending', 'another network change is waiting for confirmation or still being applied');
      throw err;
    }
    try {
      const job = await this.d.jobs.start('net.stage', { changeId: id, kind: input.kind, rollbackSeconds: secs, sha256, requesterIp: reqIp }, actor.id, actor.meta, { spec });
      await this.col().updateOne({ _id: id }, { $set: { 'job_ids.stage': job._id, updated_at: this.d.now() } });
      doc.job_ids.stage = job._id;
    } catch (err) {
      await this.col().updateOne({ _id: id }, { $set: { state: 'failed', error: err instanceof Error ? err.message.slice(0, 400) : 'could not start the job', finished_at: this.d.now(), updated_at: this.d.now() }, $unset: { active_lock: '' } });
      if (err instanceof JobError) throw new NetError(err.code === 'busy' ? 'busy' : 'validation_failed', err.message);
      throw err;
    }
    await this.d.audit.append({
      actorType: 'owner',
      actorId: actor.id,
      action: 'network.change.staged',
      result: 'success',
      ip: actor.meta.ip,
      requestId: actor.meta.requestId,
      targetType: 'net_change',
      targetId: id,
      details: { kind: input.kind, summary: doc.summary, rollbackSeconds: secs, specSha256: sha256, spec: doc.spec_redacted },
    });
    return viewOfChange(doc);
  }

  async confirm(id: string, actor: NetActor): Promise<NetChangeView> {
    const doc = await this.col().findOne({ _id: id });
    if (!doc) throw new NetError('not_found', 'change not found');
    if (doc.state !== 'awaiting_confirmation') throw new NetError('change_not_pending', doc.state === 'rolled_back' ? 'this change was already rolled back' : `this change is ${doc.state}, it is not waiting for confirmation`);
    if (doc.deadline && this.d.now().getTime() >= doc.deadline.getTime()) {
      await this.reconcileOne(doc);
      throw new NetError('change_not_pending', 'the confirmation window has ended; the change is being rolled back');
    }
    const spec = doc.spec_redacted as { mode?: string; allow?: string[] } | null;
    if (doc.kind === 'admin_access' && spec?.mode === 'restricted') {
      const ip = requesterIpOf(actor.ip);
      const inside = ip !== null && (spec.allow ?? []).some((c) => {
        const p = parseCidr(c);
        return p !== null && containsIp(p, ip);
      });
      if (!inside) throw new NetError('confirm_not_allowed', 'confirm this change from an address inside the new allow list (for example through the management VPN); otherwise it rolls back by itself', { requesterIp: ip });
    }
    try {
      const job = await runJob(this.d.jobs, () => this.d.jobs.start('net.confirm', { changeId: id }, actor.id, actor.meta), this.d.waitMs);
      await this.col().updateOne({ _id: id }, { $set: { 'job_ids.confirm': job._id, updated_at: this.d.now() } });
    } catch (err) {
      if (err instanceof JobError) throw new NetError(err.code === 'busy' ? 'busy' : 'validation_failed', err.message);
      await this.reconcileOne((await this.col().findOne({ _id: id })) ?? doc);
      const after = await this.col().findOne({ _id: id });
      if (after && after.state === 'rolled_back') throw new NetError('change_not_pending', 'the change was already rolled back before the confirmation arrived');
      throw err;
    }
    await this.d.audit.append({ actorType: 'owner', actorId: actor.id, action: 'network.change.confirmed', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'net_change', targetId: id, details: { kind: doc.kind } });
    await this.reconcileOne((await this.col().findOne({ _id: id })) ?? doc);
    return (await this.get(id))!;
  }

  async rollback(id: string, actor: NetActor): Promise<NetChangeView> {
    const doc = await this.col().findOne({ _id: id });
    if (!doc) throw new NetError('not_found', 'change not found');
    if (doc.state !== 'awaiting_confirmation') throw new NetError('change_not_pending', `this change is ${doc.state}, it is not waiting for confirmation`);
    try {
      const job = await runJob(this.d.jobs, () => this.d.jobs.start('net.rollback', { changeId: id }, actor.id, actor.meta), this.d.waitMs);
      await this.col().updateOne({ _id: id }, { $set: { 'job_ids.rollback': job._id, updated_at: this.d.now() } });
    } catch (err) {
      if (err instanceof JobError) throw new NetError(err.code === 'busy' ? 'busy' : 'validation_failed', err.message);
      await this.reconcileOne((await this.col().findOne({ _id: id })) ?? doc);
      const after = await this.col().findOne({ _id: id });
      if (after && after.state !== 'awaiting_confirmation') throw new NetError('change_not_pending', `this change is already ${after.state}`);
      throw err;
    }
    await this.reconcileOne((await this.col().findOne({ _id: id })) ?? doc);
    return (await this.get(id))!;
  }

  // ------------------------------------------------------------------ reconciliation
  async reconcileOne(doc: NetChangeDoc): Promise<void> {
    if (!UNSETTLED.includes(doc.state)) return;
    const raw = await readNetJson(this.d.dir, `changes/${doc._id}.json`);
    const p = StatusFile.safeParse(raw);
    if (p.success && p.data.id === doc._id) {
      const s = p.data;
      const deadline = s.deadline ? new Date(s.deadline) : null;
      if (s.state === 'awaiting_confirmation') {
        await this.col().updateOne({ _id: doc._id, state: { $in: UNSETTLED } }, { $set: { state: 'awaiting_confirmation', deadline: deadline && !Number.isNaN(deadline.getTime()) ? deadline : doc.deadline, checks: s.checks, updated_at: this.d.now() } });
        return;
      }
      if (s.state === 'committed' || s.state === 'rolled_back' || s.state === 'failed') {
        await this.settle(doc, s.state, { error: s.error, rolledBackBy: s.rolledBackBy, checks: s.checks });
        return;
      }
      // Still "staging" in the status file: the stage job decides below.
    }
    // No (final) status: look at the stage job.
    if (doc.job_ids.stage) {
      const job = await this.d.jobs.get(doc.job_ids.stage);
      if (job && job.status === 'failed') {
        await this.settle(doc, 'failed', { error: job.error ?? 'the privileged job failed', rolledBackBy: null, checks: [] });
        return;
      }
      if (job && job.status === 'succeeded' && !p.success) {
        await this.settle(doc, 'failed', { error: 'the helper did not report a result for this change', rolledBackBy: null, checks: [] });
        return;
      }
    }
    if (doc.state === 'staging' && this.d.now().getTime() - doc.created_at.getTime() > STAGING_LOST_MS) {
      await this.settle(doc, 'failed', { error: 'the change was never reported by the helper', rolledBackBy: null, checks: [] });
    }
  }

  private async settle(doc: NetChangeDoc, state: 'committed' | 'rolled_back' | 'failed', info: { error: string | null; rolledBackBy: NetChangeDoc['rolled_back_by']; checks: NetChangeDoc['checks'] }): Promise<void> {
    const now = this.d.now();
    const r = await this.col().findOneAndUpdate(
      { _id: doc._id, state: { $in: UNSETTLED } },
      { $set: { state, error: info.error ? info.error.slice(0, 500) : null, rolled_back_by: info.rolledBackBy, checks: info.checks, finished_at: now, updated_at: now }, $unset: { active_lock: '' } },
      { returnDocument: 'after' },
    );
    if (!r) return; // someone else settled it first: hooks run exactly once
    await this.d.audit
      .append({ actorType: 'system', actorId: 'network', action: `network.change.${state}`, result: state === 'failed' ? 'failure' : 'success', targetType: 'net_change', targetId: doc._id, details: { kind: doc.kind, rolledBackBy: info.rolledBackBy, error: info.error } })
      .catch(() => undefined);
    const view = viewOfChange(r);
    for (const fn of this.hooks.get(doc.kind) ?? []) {
      try {
        await fn(view);
      } catch (err) {
        this.d.log('error', `network change hook for ${doc.kind} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async reconcile(): Promise<number> {
    const docs = await this.col().find({ state: { $in: UNSETTLED } }).toArray();
    for (const doc of docs) await this.reconcileOne(doc);
    return docs.length;
  }

  start(): void {
    if (this.timer) return;
    const tick = () => {
      if (this.busy) return;
      this.busy = true;
      this.reconcile()
        .catch((e) => this.d.log('warn', `network reconcile failed: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => {
          this.busy = false;
        });
    };
    this.timer = setInterval(tick, this.d.reconcileMs);
    this.timer.unref?.();
    tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
